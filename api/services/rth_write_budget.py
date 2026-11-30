"""One write budget for bars-api's BACKGROUND writers during the regular session (2026-11-30).

⚰️ WHY. On 2026-11-30 the leader's store write lock stalled live pushes for ~60 s at the open and made member reads
wait their full 750 ms derive deadline all morning. The /data volume is capped at 3,000 IOPS and 70 MB/s on every
Railway plan and size, WAL mode writes every page twice (the WAL, then the checkpoint), and background writers kept
the disk busy all session: a member-triggered deepfill wrote 23,942 ARES 15m bars in one transaction at 10:10 ET,
the 20-minute R2 merge held the SQLite write lock 76 s of a 141 s run, and 60m resample fills and repair catch-up
wrote between live pushes. Live pushes and member reads are the session's job; background work is not.

THE BUDGET (only during `in_session()`, 09:25-16:05 ET on a trading day; outside it, everything runs as before):
  * a background write of more than DEFER_ROWS rows is DEFERRED until after the session (`defer`), not dropped: it
    runs on one leader thread after 16:05 ET, deduplicated by key;
  * a smaller add-only write is split into ROW_CHUNK-row slices, each its own transaction, with `rest()` between them,
    so a live push or a member's derive waits at most one slice;
  * the R2 merge rests longer between its chunks (`merge_rest`) and holds each for less (`merge_chunk_budget_s`).
Kill switch: BARS_RTH_WRITE_BUDGET=0 (the session then never reads as "in session").
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime, time as dtime, timedelta
from typing import Callable, Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger("uvicorn.error")
_ET = ZoneInfo("America/New_York")

ENABLED = os.environ.get("BARS_RTH_WRITE_BUDGET", "1") != "0"
#: Rows per transaction for a chunked background write in session.
ROW_CHUNK = max(1, int(os.environ.get("BARS_RTH_ROW_CHUNK", "2000")))
#: A background write larger than this waits for the close (in session only).
DEFER_ROWS = max(1, int(os.environ.get("BARS_RTH_DEFER_ROWS", "5000")))
#: Rest between chunks, in session.
CHUNK_REST_S = float(os.environ.get("BARS_RTH_CHUNK_REST_S", "0.05"))
#: The R2 merge's per-chunk lock budget in session (outside: data_sync's own, 0.5 s).
MERGE_CHUNK_BUDGET_S = float(os.environ.get("BARS_RTH_MERGE_CHUNK_BUDGET_S", "0.2"))
#: The window: a little before the open (the open's own burst) to a little after the close.
WINDOW_START = dtime(9, 25)
WINDOW_END = dtime(16, 5)


def _now_et() -> datetime:
    return datetime.now(_ET)


#: ⛔ UNDER PYTEST THE SESSION IS WHAT A TEST SAYS, NEVER THE WALL CLOCK: a suite that writes through these paths
#: (deepfill, the merge) would otherwise pass at 08:00 and fail at 10:00 ET. None = "not in session" under pytest; a
#: rail sets True/False. Outside pytest it is ignored.
TEST_SESSION: Optional[bool] = None


def in_session(now: Optional[datetime] = None) -> bool:
    """09:25-16:05 ET on a trading day (an early close ends the window 5 minutes after it)."""
    if not ENABLED:
        return False
    if now is None and os.environ.get("PYTEST_CURRENT_TEST"):
        return bool(TEST_SESSION)
    now = (now or _now_et()).astimezone(_ET)
    try:
        from api.services import session_calendar
        if not session_calendar.is_trading_day(now.date()):
            return False
        close = session_calendar.close_time(now.date())
        end = ((close.astimezone(_ET) + timedelta(minutes=5)).time() if close is not None else WINDOW_END)
    except Exception:  # noqa: BLE001 - a calendar failure must not stop writers: weekdays, the regular window
        if now.weekday() >= 5:
            return False
        end = WINDOW_END
    return WINDOW_START <= now.time() < end


def should_defer(rows: int, now: Optional[datetime] = None) -> bool:
    return rows > DEFER_ROWS and in_session(now)


def chunks(rows: list, now: Optional[datetime] = None) -> list:
    """`rows` as one slice outside the session, ROW_CHUNK slices inside it."""
    if not rows:
        return []
    if not in_session(now) or len(rows) <= ROW_CHUNK:
        return [rows]
    return [rows[i:i + ROW_CHUNK] for i in range(0, len(rows), ROW_CHUNK)]


def rest(now: Optional[datetime] = None) -> None:
    """The pause between two chunks of a background write (in session only)."""
    if in_session(now) and CHUNK_REST_S > 0:
        time.sleep(CHUNK_REST_S)


def merge_chunk_budget_s(default: float, now: Optional[datetime] = None) -> float:
    return min(default, MERGE_CHUNK_BUDGET_S) if in_session(now) else default


def merge_rest(held_s: float, default_cap: float, now: Optional[datetime] = None) -> float:
    """Seconds the R2 merge rests after a chunk that held the write lock `held_s`: outside the session data_sync's own
    `min(held, cap)`; inside it three times the hold, at least 0.25 s and at most 1 s."""
    if not in_session(now):
        return min(held_s, default_cap)
    return min(max(3.0 * held_s, 0.25), 1.0)


# ── deferred work: PERSISTED, run after the session on one leader thread ───────────────────────────────────────────
# ⛔ NOT IN MEMORY (review of the plan, 2026-11-30): bars-api restarts several times a day, and a fill dropped on a
# restart would silently leave a hole that only comes back when someone views that chart. A deferred job is a ROW in
# its own small SQLite file beside the store (`rth_deferred.db`: it survives restarts AND a wholesale bars.db swap,
# and writing it never touches the store's write lock): (kind, ticker, tf) -> arg. The handler for a kind is registered
# by its module at import (`register`); a row whose kind has no handler yet stays queued.
_handlers: dict[str, Callable[[str, str, int], object]] = {}
_dlock = threading.Lock()
_runner: Optional[threading.Thread] = None
_stats = {"deferred": 0, "ran": 0, "failed": 0, "deduped": 0}
_DDL = ("CREATE TABLE IF NOT EXISTS rth_deferred (kind TEXT NOT NULL, ticker TEXT NOT NULL, tf TEXT NOT NULL, "
        "arg INTEGER NOT NULL, queued_at REAL NOT NULL, PRIMARY KEY (kind, ticker, tf))")


def _db_path() -> str:
    return os.environ.get("BARS_RTH_DEFERRED_DB") or os.path.join(os.environ.get("DATA_DIR", "/data"),
                                                                  "rth_deferred.db")


def _conn():
    import sqlite3
    c = sqlite3.connect(_db_path(), timeout=5)
    c.execute(_DDL)
    return c


def register(kind: str, handler: Callable[[str, str, int], object]) -> None:
    """`handler(ticker, tf, arg)` runs a deferred job of `kind` after the session."""
    _handlers[kind] = handler


def defer(kind: str, ticker: str, tf: str, arg: int) -> bool:
    """Queue (kind, ticker, tf) to run after the session, persisted; a second queue of the same key keeps the LARGER
    arg (a deeper fill covers a shallower one). Returns True when the key is new."""
    global _runner
    with _dlock:
        c = _conn()
        try:
            row = c.execute("SELECT arg FROM rth_deferred WHERE kind=? AND ticker=? AND tf=?",
                            (kind, ticker, tf)).fetchone()
            c.execute("INSERT INTO rth_deferred (kind, ticker, tf, arg, queued_at) VALUES (?, ?, ?, ?, ?) "
                      "ON CONFLICT (kind, ticker, tf) DO UPDATE SET arg = MAX(arg, excluded.arg)",
                      (kind, ticker, tf, int(arg), time.time()))
            c.commit()
        finally:
            c.close()
        _stats["deduped" if row else "deferred"] += 1
        _start_runner_locked()
    return row is None


def _start_runner_locked() -> None:
    global _runner
    if _runner is None or not _runner.is_alive():
        _runner = threading.Thread(target=_run_after_session, daemon=True, name="rth-deferred-writes")
        _runner.start()


def start() -> None:
    """At the leader's boot: drain what an earlier process deferred (after the session)."""
    with _dlock:
        if pending():
            _start_runner_locked()


def pending() -> int:
    try:
        c = _conn()
        try:
            return int(c.execute("SELECT COUNT(*) FROM rth_deferred").fetchone()[0])
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return 0


def _runnable() -> int:
    """Queued jobs whose kind has a handler in this process (the runner stops when there are none)."""
    try:
        c = _conn()
        try:
            kinds = [k for (k,) in c.execute("SELECT DISTINCT kind FROM rth_deferred")]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return 0
    return sum(1 for k in kinds if k in _handlers)


def status() -> dict:
    return {"enabled": ENABLED, "in_session": in_session(), "pending": pending(), **_stats,
            "row_chunk": ROW_CHUNK, "defer_rows": DEFER_ROWS}


def run_deferred_now() -> int:
    """Run every queued job whose kind has a handler, oldest first, each row deleted only after it ran (a failure
    leaves it queued for the next pass). The after-session thread's body; also a test seam. Returns how many ran."""
    c = _conn()
    try:
        jobs = c.execute("SELECT kind, ticker, tf, arg FROM rth_deferred ORDER BY queued_at").fetchall()
    finally:
        c.close()
    n = 0
    for kind, ticker, tf, arg in jobs:
        if in_session():
            break                      # the session came back (a restart near the open): wait for the next close
        fn = _handlers.get(kind)
        if fn is None:
            continue
        try:
            fn(ticker, tf, int(arg))
        except Exception as e:  # noqa: BLE001 - one job never stops the rest; it stays queued
            _stats["failed"] += 1
            _log.warning("[rth-budget] deferred %s %s tf=%s failed: %s", kind, ticker, tf, e)
            continue
        c = _conn()
        try:
            c.execute("DELETE FROM rth_deferred WHERE kind=? AND ticker=? AND tf=? AND arg<=?", (kind, ticker, tf, arg))
            c.commit()
        finally:
            c.close()
        _stats["ran"] += 1
        n += 1
    if n:
        _log.info("[rth-budget] ran %d deferred background write(s) after the session", n)
    return n


def _run_after_session() -> None:
    failures = 0
    while True:
        if not in_session():
            try:
                run_deferred_now()
            except Exception as e:  # noqa: BLE001
                failures += 1
                _log.warning("[rth-budget] deferred pass failed: %s", e)
            if not _runnable() or failures > 20:
                return
        time.sleep(30)

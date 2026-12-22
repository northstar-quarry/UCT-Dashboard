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
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import logging
import os
import sys
import threading
import time
from contextlib import contextmanager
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


# ── market hours: background writes in short transactions (2026-12-14) ─────────────────────────────────────────────
# ⚰️ WHY. bars-api production 2026-12-14: outside `in_session` (so written in ONE transaction each) a pre-market
# `_bg_delta` full re-fetch held the store write lock 9.4 s at 07:44 ET, `_put_fetched_intraday` 0.6-1.9 s through
# 08:15-08:30 ET while members opened charts, and in session `_bg_delta` 4.9-6.1 s and `_local_tail_repair` 5.3 s (those
# paths never went through this budget at all). The live store pushes from the pre-market on, and every member read
# that repairs a tail waits behind the lock. So in MARKET HOURS (a trading day, 04:00 ET to 20:05 ET) those writers go in
# slices sized to hold the lock about SLICE_TARGET_S each (`next_slice_rows`, adaptive: a slice's own measured hold sizes
# the next), with `market_rest()` between them. Deferral is untouched: only `in_session` defers.
MARKET_WINDOW_START = dtime(4, 0)
MARKET_WINDOW_END = dtime(20, 5)
#: The hold one slice aims for.
SLICE_TARGET_S = float(os.environ.get("BARS_WRITE_SLICE_TARGET_S", "0.2"))
#: The first slice's rows, and the bounds of every later one.
SLICE_FIRST_ROWS = max(1, int(os.environ.get("BARS_WRITE_SLICE_FIRST_ROWS", "500")))
SLICE_MIN_ROWS = 25
SLICE_MAX_ROWS = max(SLICE_MIN_ROWS, ROW_CHUNK)
#: Under pytest: market hours are what a test says (None = follow TEST_SESSION), never the wall clock.
TEST_MARKET_HOURS: Optional[bool] = None


def in_market_hours(now: Optional[datetime] = None) -> bool:
    """04:00-20:05 ET on a trading day: the extended session, when members read and the live store pushes."""
    if not ENABLED:
        return False
    if now is None and os.environ.get("PYTEST_CURRENT_TEST"):
        return bool(TEST_SESSION if TEST_MARKET_HOURS is None else TEST_MARKET_HOURS)
    now = (now or _now_et()).astimezone(_ET)
    try:
        from api.services import session_calendar
        if not session_calendar.is_trading_day(now.date()):
            return False
    except Exception:  # noqa: BLE001 - a calendar failure: weekdays
        if now.weekday() >= 5:
            return False
    return MARKET_WINDOW_START <= now.time() < MARKET_WINDOW_END


def next_slice_rows(rows: int, held_s: float) -> int:
    """The next slice's size after a slice of `rows` held the lock `held_s`: scaled toward SLICE_TARGET_S, at most
    doubling, within [SLICE_MIN_ROWS, SLICE_MAX_ROWS]."""
    rows = max(1, int(rows))
    if held_s <= 0:
        nxt = rows * 2
    else:
        nxt = min(rows * 2, int(rows * SLICE_TARGET_S / held_s))
    return max(SLICE_MIN_ROWS, min(SLICE_MAX_ROWS, nxt))


def market_rest(now: Optional[datetime] = None) -> None:
    """The pause between two slices of a background write in market hours."""
    if in_market_hours(now) and CHUNK_REST_S > 0:
        time.sleep(CHUNK_REST_S)


# ── every hour: a long write in slices (2026-12-22) ─────────────────────────────────────────────────────────────────
# ⚰️ WHY. bars-api production 2026-12-22 05:57-06:16Z (00:57-01:16 ET, a members' cold-ticker run OUTSIDE market hours):
# the store write lock was held 120.8 s in 19 min (100.8 s off the CPU), `_put_bars_bounded_now` 49 holds of up to 7.3 s
# (78 s in all: its write went in ONE transaction outside market hours), the live repairs' `_put_budgeted` 18 holds of
# up to 2.7 s (sliced only in the regular session), and the member's own `_heal_intraday_tail` waited 170 times. At
# 16:46Z the catch-up push after a restart (`put_bars_many`, one transaction for the whole batch) held it 28.6 s.
# Members read at every hour, so the hours no longer decide: a long background write goes in slices at EVERY hour
# (`slice_writes`), each sized by the last one's own hold toward SLICE_TARGET_S (`next_slice_rows`, at most
# SLICE_MAX_ROWS = ROW_CHUNK rows), and between two slices it rests in market hours (`market_rest`, as before) and at
# every hour gives the lock to a thread already waiting for it (`bars_sqlite.between_write_slices`). What a reader may
# see of a sliced write (`bars_fetch._adjacent_first`, every single-series writer): a series that grows forward or
# backward from its stored span and fills its holes newest first, never an island, a correction never half applied,
# ONE history bump.
# Kill switch: BARS_WRITE_SLICE_ALL_HOURS=0 (market hours only, as before).
SLICE_ALL_HOURS = os.environ.get("BARS_WRITE_SLICE_ALL_HOURS", "1").strip() != "0"


def slice_writes(now: Optional[datetime] = None) -> bool:
    """Does a long background write go in slices now? At every hour (SLICE_ALL_HOURS), else in market hours only.
    BARS_RTH_WRITE_BUDGET=0 turns every budget off, this one included."""
    if not ENABLED:
        return False
    return bool(SLICE_ALL_HOURS) or in_market_hours(now)


def hold_mark():
    """A reading to time ONE slice's hold of the store write lock from (`held_since`): this thread's cumulative hold
    (`bars_sqlite._WRITE_LOCK.thread_held_s`, a watched lock: BARS_WRITE_LOCK_WATCH_MS, default 500), and the clock.
    ⛔ (review of #6038, M1) A slice is sized by what it HELD, never by its wall time: the wall time also counts the wait
    for the lock and the give-way to a live push (up to PUSH_YIELD_MAX_S), so under contention a slice timed by the
    clock shrinks to SLICE_MIN_ROWS and a 4,500-row write turns into ~180 transactions, each with its rest."""
    held = None
    m = sys.modules.get("api.services.bars_sqlite")
    lk = getattr(m, "_WRITE_LOCK", None) if m is not None else None
    try:
        if lk is not None and lk.watched():
            held = lk.thread_held_s
    except Exception:  # noqa: BLE001 - the clock below
        held = None
    return (held, held() if held is not None else None, time.monotonic())


def held_since(mark) -> float:
    """The seconds this thread HELD the store write lock since `mark` (`hold_mark`); an unwatched lock: the wall time."""
    held, h0, t0 = mark
    if held is not None:
        try:
            return max(0.0, float(held()) - float(h0))
        except Exception:  # noqa: BLE001
            pass
    return time.monotonic() - t0


def paced_slices(rows: list, between: Optional[Callable[[], object]] = None):
    """`rows` in slices, in their order, for a writer that writes each one in its own transaction (the caller's loop
    body): the first SLICE_FIRST_ROWS rows, then each sized by what the last one HELD the store write lock
    (`next_slice_rows`, `held_since`: never the waits). Between two slices `between()` runs (default: `market_rest`).
    Not slicing now (`slice_writes`) or at most SLICE_FIRST_ROWS rows: one slice, `rows` itself."""
    if not rows:
        return
    if not slice_writes() or len(rows) <= SLICE_FIRST_ROWS:
        yield rows
        return
    size, i = SLICE_FIRST_ROWS, 0
    while i < len(rows):
        if i:
            (between or market_rest)()
        part = rows[i:i + size]
        mark = hold_mark()
        yield part
        size = next_slice_rows(len(part), held_since(mark))
        i += len(part)


def market_chunks(rows: list, now: Optional[datetime] = None) -> list:
    """`rows` as one slice outside market hours, ROW_CHUNK slices inside them (`in_market_hours`, which holds the
    session: in session exactly `chunks`). For an ADD-ONLY background write (a reader may see part of it; no row it
    holds is replaced), so the pre-market's live pushes wait at most one slice too (2026-12-17, the deep fill)."""
    if not rows:
        return []
    if not in_market_hours(now) or len(rows) <= ROW_CHUNK:
        return [rows]
    return [rows[i:i + ROW_CHUNK] for i in range(0, len(rows), ROW_CHUNK)]


# ── A LIVE PUSH FIRST: bulk writers give way at the store write lock (2026-12-17) ─────────────────────────────────────
# ⚰️ WHY. bars-api 2026-12-17 10:40-11:04Z (pre-market): the nightly one-writer install (575 s, 2,452 rows over 680
# symbols), the pre-market re-heal's undo log and background `_put_bars_bounded` writes took the store write lock back
# to back (each hold 520-1,800 ms on that disk), and a live push waited behind SEVERAL of them: `slow push: 1469ms
# (write-lock wait 1342ms)`, `waited 921ms for _put_bars_bounded (held by one_writer._write:710)`. A `threading.Lock` is
# not fair: a writer that releases it and takes it again at once (the next symbol's undo log, then its rows) wins it
# back before the waiting push thread even wakes (measured: a loop of 50 ms holds kept a waiter 633 ms on average and
# 2.3 s at worst; giving way, 18 ms and 25 ms).
# NOW: a thread inside `bulk_writes(what)` gives way to a live push being applied (`bars_live_store.push_in_flight`,
# #5321's signal) at EVERY store write-lock acquisition (`bars_sqlite._WRITE_LOCK`'s gate, `PUSH_FIRST`): before it, it
# waits while a push is in flight; and once it has the lock, a push that arrived while it waited for it (several bulk
# writers queue at once) gets it first: the bulk writer releases it at once and waits again. At most PUSH_YIELD_MAX_S
# an acquisition (then it writes anyway: never starved). So a push waits at most the ONE bulk hold already in progress
# when it arrived, never a chain of them. ONE authority: the derive queue's own wait
# (`bars_fetch._derive_yield`) is this same `give_way_to_push`. Only the bulk writers enter it (the one-writer install
# and re-read, the pack reconcile, the reseal backfill, the pre-market re-heal, the deep fill, the derive queue, the
# basis re-read, `_put_bars_bounded` for a background caller); a member's request never does, so it is never slowed.
# `bulk_writes(None)` pauses it, for a writer holding a lock a push also takes (the re-heal's 1m judgement under
# `_m1_write_lock`: it gives way BEFORE taking that lock instead). Counted per writer: `push_yield_stats()` (bars-api
# /api/health "push_yield"; the one-writer install's line `push_yield_ms`). Kill switch: BARS_PUSH_YIELD_MAX_S=0.
PUSH_YIELD_MAX_S = float(os.environ.get("BARS_PUSH_YIELD_MAX_S", "2.0"))
PUSH_YIELD_POLL_S = 0.01
_bulk = threading.local()
_yield_lock = threading.Lock()
_yield_stats: dict = {}
#: At most one "gave way to its cap" line per this many seconds (the next one counts what it stood for).
_CAP_LOG_MIN_S = 10.0
_cap_log = [-_CAP_LOG_MIN_S, 0]


@contextmanager
def bulk_writes(what: Optional[str]):
    """Inside it, every store write-lock acquisition on THIS thread gives way to a live push first (block above). The
    outermost name counts; `None` pauses it. Also a decorator (`@bulk_writes("one-writer")`)."""
    prev = getattr(_bulk, "what", None)
    _bulk.what = (prev or what) if what is not None else None
    try:
        yield
    finally:
        _bulk.what = prev


def bulk_writer() -> Optional[str]:
    """The bulk writer this thread writes for (`bulk_writes`), or None."""
    return getattr(_bulk, "what", None)


def _push_in_flight() -> bool:
    """`bars_live_store.push_in_flight()` where the live store is loaded (bars-api); elsewhere nothing to give way to.
    Never imports it (this runs before every bulk write-lock acquisition), never raises."""
    m = sys.modules.get("api.services.bars_live_store")
    if m is None:
        return False
    try:
        return bool(m.push_in_flight())
    except Exception:  # noqa: BLE001 - the write goes ahead
        return False


def give_way_to_push(what: Optional[str] = None, max_s: Optional[float] = None) -> float:
    """Wait while a live push is being applied, at most `max_s` (default PUSH_YIELD_MAX_S), for `what` (default: this
    thread's `bulk_writer()`; neither: no wait at all). Returns the seconds waited, counted in `push_yield_stats()`."""
    what = what or bulk_writer()
    if what is None or not _push_in_flight():
        return 0.0
    cap = PUSH_YIELD_MAX_S if max_s is None else float(max_s)
    if cap <= 0:
        return 0.0
    t0 = time.monotonic()
    while _push_in_flight():
        if time.monotonic() - t0 >= cap:
            break
        time.sleep(PUSH_YIELD_POLL_S)
    waited = time.monotonic() - t0
    capped = waited >= cap
    line = None
    with _yield_lock:
        s = _yield_stats.setdefault(what, {"yields": 0, "ms": 0.0, "max_ms": 0.0, "capped": 0, "handed": 0})
        s["yields"] += 1
        s["ms"] += waited * 1000.0
        s["max_ms"] = max(s["max_ms"], waited * 1000.0)
        s["capped"] += int(capped)
        if capped:
            now = time.monotonic()
            if now - _cap_log[0] >= _CAP_LOG_MIN_S:
                line, _cap_log[0], _cap_log[1] = _cap_log[1], now, 0
            else:
                _cap_log[1] += 1
    if line is not None:
        _log.warning("[bars-push-first] %s gave way %dms to a live push, its cap: wrote anyway%s", what,
                     waited * 1000.0, f" (+{line} suppressed)" if line else "")
    return waited


class _PushFirst:
    """The store write lock's gate (`bars_api_roles.LeaderOnlyLock(gate=)`, block above). `spent`: what the acquisition
    has given way so far; all of it gives way PUSH_YIELD_MAX_S at most (its own wait for the lock does not count). A
    thread outside `bulk_writes`: nothing, ever."""

    @staticmethod
    def wait(spent: float) -> float:
        what = bulk_writer()
        if what is None:
            return 0.0
        left = PUSH_YIELD_MAX_S - spent
        return give_way_to_push(what, left) if left > 0 else 0.0

    @staticmethod
    def pending(spent: float) -> bool:
        what = bulk_writer()
        if what is None or spent >= PUSH_YIELD_MAX_S or not _push_in_flight():
            return False
        with _yield_lock:
            s = _yield_stats.setdefault(what, {"yields": 0, "ms": 0.0, "max_ms": 0.0, "capped": 0, "handed": 0})
            s["handed"] = s.get("handed", 0) + 1
        return True


PUSH_FIRST = _PushFirst()


def push_yield_stats() -> dict:
    """{writer: {yields, ms, max_ms, capped, handed}} since the process started: how often and how long each bulk writer
    gave way (`handed`: the lock it had just taken, released to a push that arrived while it waited for it)."""
    with _yield_lock:
        return {k: {"yields": v["yields"], "ms": round(v["ms"], 1), "max_ms": round(v["max_ms"], 1),
                    "capped": v["capped"], "handed": v.get("handed", 0)} for k, v in _yield_stats.items()}


def push_yield_ms(what: str) -> float:
    """The milliseconds `what` has given way so far (a run reports the difference across itself)."""
    with _yield_lock:
        return float((_yield_stats.get(what) or {}).get("ms", 0.0))


def merge_chunk_budget_s(default: float, now: Optional[datetime] = None) -> float:
    return min(default, MERGE_CHUNK_BUDGET_S) if in_session(now) else default


#: In session, at most this much rest in all per merge run: past it the merge rests data_sync's own `min(held, cap)`.
MERGE_REST_BUDGET_S = float(os.environ.get("BARS_RTH_MERGE_REST_BUDGET_S", "120"))
#: A chunk that held the lock at least this long earns the 0.25 s floor; a quicker one rests in proportion only.
MERGE_REST_FLOOR_AFTER_S = 0.05


def merge_rest(held_s: float, default_cap: float, now: Optional[datetime] = None, rested_s: float = 0.0) -> float:
    """Seconds the R2 merge rests after a chunk that held the write lock `held_s`. Outside the session: data_sync's
    own `min(held, cap)`. Inside it: three times the hold, at most 1 s, at least 0.25 s only after a chunk that held
    more than MERGE_REST_FLOOR_AFTER_S (review of #3461, F1: a flat floor on every chunk made a 20k-pair merge rest
    ~83 min), and never more than MERGE_REST_BUDGET_S in one run (`rested_s` = what it has rested so far)."""
    if not in_session(now) or rested_s >= MERGE_REST_BUDGET_S:
        return min(held_s, default_cap)
    rest_s = min(3.0 * held_s, 1.0)
    if held_s > MERGE_REST_FLOOR_AFTER_S:
        rest_s = max(rest_s, 0.25)
    return min(rest_s, MERGE_REST_BUDGET_S - rested_s)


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
        "arg INTEGER NOT NULL, queued_at REAL NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_try REAL, "
        "parked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, ticker, tf))")
#: A failing job waits this long before its next try, by how many tries it has failed (review of #3461, F3: a
#: failing job retried every 30 s all night). After PARK_AFTER failures it is PARKED: kept, logged, never retried by
#: the drain and never deleted (`status()` counts it; clear it by hand once its cause is fixed).
BACKOFF_S = (30.0, 300.0, 3600.0)
PARK_AFTER = int(os.environ.get("BARS_RTH_DEFERRED_PARK_AFTER", "6"))


# ── the pending-history-bump marker (review of #3461, N1) ─────────────────────────────────────────────────────────
# A write that goes in slices bumps `history_rev` ONCE at the end (bars_sqlite.bump_history_once). A hard kill between
# the first slice and that bump would leave rows written that no client was told about. So BEFORE the first slice a
# marker row (kind BUMP_KIND, the series, arg = the oldest key being written: never newer than any key the write can
# change) goes in; `bump_history_once` deletes it after its bump; the leader applies any leftover at boot
# (`apply_pending_bumps`). A marker is not a deferred job: it has no drain handler and `pending()` does not count it.
BUMP_KIND = "history_bump"


def mark_pending_bump(acc: dict, ticker: str, tf: str, changed_from: int) -> None:
    """Record, before a sliced write's first slice, that (ticker, tf) owes a history bump from `changed_from`."""
    with _dlock:
        c = _conn()
        try:
            c.execute("INSERT INTO rth_deferred (kind, ticker, tf, arg, queued_at) VALUES (?, ?, ?, ?, ?) "
                      "ON CONFLICT (kind, ticker, tf) DO UPDATE SET arg = MIN(arg, excluded.arg)",
                      (BUMP_KIND, ticker.upper(), str(tf), int(changed_from), time.time()))
            c.commit()
        finally:
            c.close()
    acc["marker"] = (ticker.upper(), str(tf))


def mark_pending_bumps(items) -> None:
    """`mark_pending_bump` for many series in ONE transaction: [(ticker, tf, changed_from), ...] (the derived-bar
    queue's pass, `bars_fetch._derive_flush`, which bumps them all at its end)."""
    rows = [(BUMP_KIND, str(t).upper(), str(tf), int(k), time.time()) for t, tf, k in items]
    if not rows:
        return
    with _dlock:
        c = _conn()
        try:
            c.executemany("INSERT INTO rth_deferred (kind, ticker, tf, arg, queued_at) VALUES (?, ?, ?, ?, ?) "
                          "ON CONFLICT (kind, ticker, tf) DO UPDATE SET arg = MIN(arg, excluded.arg)", rows)
            c.commit()
        finally:
            c.close()


def clear_pending_bumps(keys) -> None:
    """`clear_pending_bump` for many (ticker, tf) in ONE transaction."""
    rows = [(BUMP_KIND, str(t).upper(), str(tf)) for t, tf in keys]
    if not rows:
        return
    with _dlock:
        c = _conn()
        try:
            c.executemany("DELETE FROM rth_deferred WHERE kind=? AND ticker=? AND tf=?", rows)
            c.commit()
        finally:
            c.close()


def clear_pending_bump(ticker: str, tf: str) -> None:
    with _dlock:
        c = _conn()
        try:
            c.execute("DELETE FROM rth_deferred WHERE kind=? AND ticker=? AND tf=?", (BUMP_KIND, ticker.upper(), str(tf)))
            c.commit()
        finally:
            c.close()


def pending_bumps() -> list:
    c = _conn()
    try:
        return [(t, tf, int(a)) for t, tf, a in
                c.execute("SELECT ticker, tf, arg FROM rth_deferred WHERE kind=?", (BUMP_KIND,))]
    finally:
        c.close()


def apply_pending_bumps() -> int:
    """At the leader's boot: every marker a killed process left becomes the history bump it owed (kind unknown, so a
    reset-style bump, never "additive"); `bump_history_once` deletes each marker after its bump. Returns how many."""
    from api.services import bars_sqlite
    n = 0
    for t, tf, frm in pending_bumps():
        try:
            n += bars_sqlite.bump_history_once({"hist": {(t, tf): frm}, "kinds": {}, "marker": (t, tf)})
            _log.warning("[rth-budget] applied a leftover history bump %s tf=%s from %s (a sliced write was cut short)",
                         t, tf, frm)
        except Exception as e:  # noqa: BLE001 - kept for the next boot
            _log.warning("[rth-budget] leftover history bump %s tf=%s failed (kept): %s", t, tf, e)
    return n


def _backoff_s(attempts: int) -> float:
    return BACKOFF_S[min(max(attempts, 1), len(BACKOFF_S)) - 1]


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
        _runner = threading.Thread(target=_cpu_pin.bg(_run_after_session), daemon=True, name="rth-deferred-writes")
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
            return int(c.execute("SELECT COUNT(*) FROM rth_deferred WHERE parked = 0 AND kind != ?",
                                 (BUMP_KIND,)).fetchone()[0])
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return 0


def _runnable() -> int:
    """Queued jobs whose kind has a handler in this process (the runner stops when there are none)."""
    try:
        c = _conn()
        try:
            kinds = [k for (k,) in c.execute("SELECT DISTINCT kind FROM rth_deferred WHERE parked = 0")]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return 0
    return sum(1 for k in kinds if k in _handlers)


def parked() -> int:
    try:
        c = _conn()
        try:
            return int(c.execute("SELECT COUNT(*) FROM rth_deferred WHERE parked = 1").fetchone()[0])
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return 0


def status() -> dict:
    return {"enabled": ENABLED, "in_session": in_session(), "pending": pending(), "parked": parked(), **_stats,
            "row_chunk": ROW_CHUNK, "defer_rows": DEFER_ROWS}


def run_deferred_now(now: Optional[float] = None) -> int:
    """Run every queued, unparked job whose kind has a handler and whose backoff has passed, oldest first. A job's row
    is deleted only after it ran; a failure counts an attempt and waits its backoff, and after PARK_AFTER failures the
    row is parked (kept, logged, never retried here). The after-session thread's body; also a test seam."""
    now = time.time() if now is None else now
    c = _conn()
    try:
        jobs = c.execute("SELECT kind, ticker, tf, arg, attempts, last_try FROM rth_deferred WHERE parked = 0 "
                         "ORDER BY queued_at").fetchall()
    finally:
        c.close()
    n = 0
    for kind, ticker, tf, arg, attempts, last_try in jobs:
        if in_session():
            break                      # the session came back (a restart near the open): wait for the next close
        fn = _handlers.get(kind)
        if fn is None:
            continue
        if attempts and last_try is not None and now < last_try + _backoff_s(attempts):
            continue
        try:
            fn(ticker, tf, int(arg))
        except Exception as e:  # noqa: BLE001 - one job never stops the rest; it stays queued
            _stats["failed"] += 1
            tries = int(attempts or 0) + 1
            park = tries >= PARK_AFTER
            c = _conn()
            try:
                c.execute("UPDATE rth_deferred SET attempts=?, last_try=?, parked=? WHERE kind=? AND ticker=? AND tf=?",
                          (tries, now, 1 if park else 0, kind, ticker, tf))
                c.commit()
            finally:
                c.close()
            if park:
                _log.warning("[rth-budget] deferred %s %s tf=%s PARKED after %d failed tries (kept, not retried): %s",
                             kind, ticker, tf, tries, e)
            else:
                _log.warning("[rth-budget] deferred %s %s tf=%s failed (try %d, next in %.0fs): %s",
                             kind, ticker, tf, tries, _backoff_s(tries), e)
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
    while True:
        if not in_session():
            try:
                run_deferred_now()
            except Exception as e:  # noqa: BLE001 - the store of the queue itself; try again next pass
                _log.warning("[rth-budget] deferred pass failed: %s", e)
            if not _runnable():
                return
        time.sleep(30)

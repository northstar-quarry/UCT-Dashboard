"""The one-off RESEAL BACKFILL: catch covered series' seals up from where they stopped (2026-11-29).

From the day live coverage was armed on bars-api (2026-11-17) a covered series was never healed from the provider on
the read path (`bars_fetch._needs_fresh`: the stream's proof keeps it current), and only a provider rewrite seals, so
every covered `sealed_through` stood still (SPY 11-14, AAPL/IWM 11-16): `complete_through` was null for every covered
intraday answer. The settle now advances a seal over each day it rewrites (bars_live_store, `_settle_advance_seal`),
but only from a seal that reaches the previous session: a seal two weeks behind never moves again. This walks each
covered series ONCE from its seal to the last closed session, the settle's way:

  * one provider read of [sealed_through, last closed session end) (`bars_live_store._fetch`: paginated, raising, so a
    failure never reads as an answer), paced by its OWN token bucket (`RATE_SHARE` of the Massive bucket, below the
    settle's half);
  * rows that differ MATERIALLY are replaced (`bars_live_store._material`, the settle's rule), written with this read's
    check instant; the 15m/30m/60m held for the series are re-derived from the corrected 5m (`_settle_rederive`);
  * the seal advances to that session end ONLY when the vendor holds every row we store in the range (a stream-only
    row never seals) and the read starts at the current seal (contiguity, `bars_sqlite._apply_seal`). A derived
    series advances on its own seal under the same rule. A series with no seal is not started.

ONCE, RESUMABLE, IDEMPOTENT. Each series' outcome is kept in `reseal_backfill_state` (bars.db); a run skips what is
recorded `sealed` or `stream-only`, so a restart continues where it stopped, and a second run finds nothing to do.
A failed read is recorded `failed` and retried by the next run.

NEVER IN THE WAY OF SERVING. The LEADER only (the process that fetches; `bars_api_roles.leader_only`), one run at a
time (a process lock), never while the settle runs, workers on the background CPU set (`bars_cpu_pin.bg`), a pause
between series, progress logged every `LOG_EVERY` series and readable at `status()`. `plan()` is READ-ONLY: it counts
what a run would do (series, provider requests, duration at the configured rate, a memory bound) and touches nothing.
Started only by `start()` (bars-api `POST /internal/reseal-backfill/start`, service bearer): nothing runs at boot.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from datetime import datetime, timedelta
from typing import Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

#: share of the Massive bucket this backfill may spend (the settle's own is 0.5; interactive keeps the rest)
RATE_SHARE = min(0.5, max(0.02, float(os.environ.get("RESEAL_RATE_SHARE", "0.25"))))
WORKERS = max(1, min(4, int(os.environ.get("RESEAL_WORKERS", "2"))))
PAUSE_S = max(0.0, float(os.environ.get("RESEAL_PAUSE_S", "0.05")))
LOG_EVERY = 100
#: memory bound per in-flight series, for `plan`: a 1m row as a dict + its stored tuple, generously
_BYTES_PER_ROW = 600
_ROWS_PER_PAGE = 50_000                  # bars_fetch._fetch_intraday_range's page

_STATE_DDL = ("CREATE TABLE IF NOT EXISTS reseal_backfill_state (sym TEXT NOT NULL, tf TEXT NOT NULL, "
              "status TEXT NOT NULL, sealed_from REAL, sealed_to REAL, at REAL NOT NULL, note TEXT, "
              "PRIMARY KEY (sym, tf)) WITHOUT ROWID")
#: a recorded outcome a run does not redo (`failed` is retried)
_FINAL = ("sealed", "stream-only", "current")

_run_lock = threading.Lock()
_stop = threading.Event()
_status: dict = {"running": False, "started_at": None, "finished_at": None, "done": 0, "total": 0,
                 "sealed": 0, "stream_only": 0, "failed": 0, "current": 0, "rows_replaced": 0, "derived_rows": 0,
                 "derived_sealed": 0, "requests": 0, "last": None}
_bucket = {"tokens": None, "at": None}
_bucket_lock = threading.Lock()


def _bls():
    from api.services import bars_live_store
    return bars_live_store


def _rate_per_min() -> float:
    from api.services import massive
    return max(1.0, float(massive._MASSIVE_RATE_LIMIT_PER_MIN) * RATE_SHARE)


def _take() -> None:
    """Block until one more vendor call is allowed (own bucket, one minute's burst), then take the settle's shared
    bucket too, so this never spends more than the settle's share plus its own."""
    rate = _rate_per_min()
    while True:
        with _bucket_lock:
            now = time.monotonic()
            if _bucket["tokens"] is None:
                _bucket["tokens"], _bucket["at"] = rate, now
            _bucket["tokens"] = min(rate, _bucket["tokens"] + (now - _bucket["at"]) * rate / 60.0)
            _bucket["at"] = now
            if _bucket["tokens"] >= 1.0:
                _bucket["tokens"] -= 1.0
                return
            wait = (1.0 - _bucket["tokens"]) * 60.0 / rate
        time.sleep(min(wait, 1.0))


def last_closed_session_end(now: Optional[datetime] = None) -> Optional[float]:
    """The end (unix s) of the newest extended session that has CLOSED by `now`, or None."""
    from api.services import bars_fetch
    d = (now or datetime.now(_ET)).astimezone(_ET)
    day = d
    for _ in range(15):
        if bars_fetch._is_trading_day_ymd(day):
            end = float(bars_fetch._session_window(day, "eth")[1])
            if end <= d.timestamp():
                return end
        day = day - timedelta(days=1)
    return None


def _read_state(c) -> dict:
    """{(sym, tf): status} recorded so far; READ-ONLY (no table yet = nothing done)."""
    try:
        return {(r[0], r[1]): r[2] for r in c.execute("SELECT sym, tf, status FROM reseal_backfill_state").fetchall()}
    except Exception:                        # noqa: BLE001 - no table yet
        return {}


def _record(sym: str, tf: str, status: str, sealed_from, sealed_to, note: str = "") -> None:
    from api.services import bars_sqlite
    with bars_sqlite._WRITE_LOCK:
        c = bars_sqlite._conn()
        c.execute(_STATE_DDL)
        c.execute("INSERT OR REPLACE INTO reseal_backfill_state VALUES (?, ?, ?, ?, ?, ?, ?)",
                  (sym, tf, status, sealed_from, sealed_to, time.time(), note[:200]))
        c.commit()


def candidates(now: Optional[datetime] = None, *, include_done: bool = False) -> list:
    """[(sym, tf, sealed_through)] of the covered series (5m, 1m) whose seal is behind the last closed session end.
    A series with no seal is not one (nothing below it was ever proven). Read-only."""
    from api.services import bars_sqlite
    end = last_closed_session_end(now)
    if end is None:
        return []
    bls = _bls()
    with bls._lock:
        work = [(s, "5") for s in sorted(bls._covered5)] + [(s, "1") for s in sorted(bls._covered1)]
    done = {} if include_done else _read_state(bars_sqlite._conn())
    out = []
    for sym, tf in work:
        if done.get((sym, tf)) in _FINAL:
            continue
        cur = bars_sqlite.series_meta(sym, tf).get("sealed_through")
        if cur is not None and float(cur) < end:
            out.append((sym, tf, float(cur)))
    return out


def plan(now: Optional[datetime] = None) -> dict:
    """What a run would do, READ-ONLY: series, provider requests, duration at the configured rate, a memory bound."""
    end = last_closed_session_end(now)
    work = candidates(now)
    step = {"1": 60, "5": 300}
    requests = 0
    rows_max = 0
    for _sym, tf, cur in work:
        n = int(max(0.0, (end or cur) - cur) // step[tf]) + 1          # an upper bound: every bucket of every day
        rows_max = max(rows_max, n)
        requests += max(1, -(-n // _ROWS_PER_PAGE))
    rate = _rate_per_min()
    by_tf = {}
    for _s, tf, _c in work:
        by_tf[tf] = by_tf.get(tf, 0) + 1
    oldest = min((c for _s, _t, c in work), default=None)
    return {
        "series": len(work), "by_tf": by_tf, "provider_requests": requests, "rate_per_min": round(rate, 1),
        "est_minutes": round(requests / rate + len(work) * PAUSE_S / 60.0, 1),
        "workers": WORKERS, "est_peak_mb": round(WORKERS * rows_max * _BYTES_PER_ROW * 2 / 1e6, 1),
        "to": end, "oldest_seal": oldest,
        "note": "derived 15m/30m/60m are re-derived locally (no provider call); a series with no seal is not counted",
    }


def _one(sym: str, tf: str, cur: float, end: float) -> dict:
    """Reseal one series (module doc). Returns its outcome."""
    from api.services import bars_sqlite
    from api.services.bar_contract import SEAL_LAG_S
    bls = _bls()
    lo, hi = int(cur), int(end)
    _take()
    bls._settle_take()                       # and the settle's shared pacing, never more than the bucket allows
    checked_at = time.time()
    got = [b for b in bls._fetch(sym, int(tf), lo * 1000, hi * 1000 - 1) if lo <= int(b["t"]) < hi]
    out = {"status": "failed", "replaced": 0, "derived": 0, "derived_sealed": 0, "requests": 1}
    if not got:
        out["status"], out["note"] = "failed", "the vendor answered nothing"
        return out
    stored = bls._stored_rows(sym, tf, lo, hi)
    diff = [b for b in got if bls._material(b, stored.get(int(b["t"])))]
    lacks = len(set(stored) - {int(b["t"]) for b in got})
    if diff:
        bars_sqlite.put_bars(sym, tf, diff, checked_at=checked_at)
    out["replaced"] = len(diff)
    clean = []
    if tf == "5":
        out["derived"], _held, clean = bls._settle_rederive(sym, lo, hi, checked_at)
    if lacks:
        out["status"], out["note"] = "stream-only", f"{lacks} stored row(s) the vendor lacks: not sealed"
        return out
    sealed = min(float(hi), checked_at - SEAL_LAG_S)
    bars_sqlite.record_sealed(sym, tf, sealed, float(lo), checked_at)
    now_sealed = bars_sqlite.series_meta(sym, tf).get("sealed_through")
    out["status"] = "sealed" if now_sealed is not None and float(now_sealed) > cur else "current"
    from api.services import bars_fetch
    for tf_ in clean:     # a derived series whose rows are all the base's: its own seal, the same contiguity rule
        dcur = bars_sqlite.series_meta(sym, tf_).get("sealed_through")
        if dcur is None:
            continue
        bars_sqlite.record_sealed(sym, tf_, sealed, float(bars_fetch._derived_bucket_start(tf_, lo)), checked_at)
        after = bars_sqlite.series_meta(sym, tf_).get("sealed_through")
        if after is not None and float(after) > float(dcur):
            out["derived_sealed"] += 1
    return out


def run(now: Optional[datetime] = None, limit: Optional[int] = None) -> dict:
    """One run over the candidates (resumable; see the module doc). Returns the final status."""
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("reseal backfill")
    if not _run_lock.acquire(blocking=False):
        return dict(_status, refused="already running")
    try:
        bls = _bls()
        if bls._settle.get("running"):
            return dict(_status, refused="the settle is running")
        end = last_closed_session_end(now)
        work = candidates(now)[: limit or None]
        _stop.clear()
        _status.update(running=True, started_at=time.time(), finished_at=None, done=0, total=len(work), sealed=0,
                       stream_only=0, failed=0, current=0, rows_replaced=0, derived_rows=0, derived_sealed=0,
                       requests=0, last=None)
        _log.info("[reseal] start: %d series to %s", len(work), end)
        pos = [0]
        guard = threading.Lock()

        def _worker():
            while not _stop.is_set():
                with guard:
                    if pos[0] >= len(work):
                        return
                    sym, tf, cur = work[pos[0]]
                    pos[0] += 1
                try:
                    o = _one(sym, tf, cur, end)
                except Exception as e:  # noqa: BLE001 - one series' failure is recorded and retried next run
                    o = {"status": "failed", "note": type(e).__name__, "replaced": 0, "derived": 0,
                         "derived_sealed": 0, "requests": 1}
                _record(sym, tf, o["status"], cur, end if o["status"] == "sealed" else None, o.get("note", ""))
                with guard:
                    key = o["status"].replace("-", "_")
                    _status[key] = _status.get(key, 0) + 1
                    _status["done"] += 1
                    _status["rows_replaced"] += o["replaced"]
                    _status["derived_rows"] += o["derived"]
                    _status["derived_sealed"] += o["derived_sealed"]
                    _status["requests"] += o["requests"]
                    _status["last"] = f"{sym}:{tf}"
                    if _status["done"] % LOG_EVERY == 0:
                        _log.info("[reseal] %d/%d: %s", _status["done"], _status["total"],
                                  {k: _status[k] for k in ("sealed", "stream_only", "failed", "current")})
                if PAUSE_S:
                    time.sleep(PAUSE_S)

        threads = [threading.Thread(target=_cpu_pin.bg(_worker), daemon=True, name=f"reseal-{i}")
                   for i in range(min(WORKERS, max(1, len(work))))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        _status.update(running=False, finished_at=time.time())
        _log.info("[reseal] end: %s", {k: v for k, v in _status.items() if k not in ("last",)})
        return dict(_status)
    finally:
        _status["running"] = False
        _run_lock.release()


def start(limit: Optional[int] = None) -> dict:
    """Run in the background (leader only); returns at once."""
    from api.services import bars_api_roles
    from api.services import bars_cpu_pin as _cpu_pin
    bars_api_roles.leader_only("reseal backfill")
    if _status.get("running"):
        return dict(_status, refused="already running")
    threading.Thread(target=_cpu_pin.bg(lambda: run(limit=limit)), daemon=True, name="reseal-run").start()
    return {"started": True}


def stop() -> dict:
    _stop.set()
    return {"stopping": True}


def status() -> dict:
    return dict(_status)


def _reset_for_tests() -> None:
    _stop.clear()
    _status.update(running=False, done=0, total=0, sealed=0, stream_only=0, failed=0, current=0, rows_replaced=0,
                   derived_rows=0, derived_sealed=0, requests=0, last=None)
    _bucket.update(tokens=None, at=None)

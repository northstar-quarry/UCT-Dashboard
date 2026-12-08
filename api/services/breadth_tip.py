"""The live tip: breadth every few seconds, between the minute points (owner 2026-12-04).

The intraday path keeps ONE point a minute (`breadth_intraday`), like candles. The tip is the forming end of every
line (UCT's, and since 2026-12-05 US / NYSE / Nasdaq's under `universes`): a scheduler job (`tick`, every
TICK_S in the regular session) re-reads breadth off the SHARED whole-market snapshot the live scanners already pull every ~2 s (`breadth_live.refresh_from_shared_snapshot`: no extra vendor
call while they run; the compute itself is ~3 ms for the universe), derives the same row the minute sampler records,
values every saved custom metric on the same snapshot, and publishes the result to a one-row table every worker
process reads (`read`). `GET /api/breadth-monitor/live/tip` serves it; the Today tab moves the end of each line.

It also makes the day start on time: the first tick of a live session records the session's first minute point at
once (~9:30:05), instead of waiting for the 9:31:00 sampler.

Gates (the minute path's own): a live, anchored, non-degraded, not-superseded read. Off with BREADTH_TIP_ENABLED=0.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Optional

_log = logging.getLogger(__name__)

ENV = "BREADTH_TIP_ENABLED"
#: The scheduler's cadence (seconds) and the page's poll.
TICK_S = 2   # owner 2026-12-04: every 2 s (was 5), the pace the shared snapshot itself refreshes at
#: A tip older than this is not served (the job stopped, the session ended).
STALE_AFTER_S = 30
#: Regular session in ET minutes: 9:30 → 16:00.
OPEN_MIN, CLOSE_MIN = 9 * 60 + 30, 16 * 60
#: How long a worker reuses the tip it last read (the job writes every TICK_S).
READ_MEMO_S = 1.0
#: Stored history is read for `superseded` and the derived fields; it changes once a day.
HISTORY_MEMO_S = 120.0

_lock = threading.Lock()
_read_memo: dict = {"at": 0.0, "tip": None}
_history_memo: dict = {"at": 0.0, "rows": None}
_first_point_done: set = set()


def enabled() -> bool:
    return (os.environ.get(ENV) or "").strip().lower() not in ("0", "off", "false", "no")


def _db_path() -> str:
    override = os.environ.get("BREADTH_TIP_DB")
    if override:
        return override
    data = os.environ.get("DATA_DIR") or ("/data" if os.path.exists("/data") else None)
    if data:
        return str(Path(data) / "breadth_tip.db")
    local = Path(__file__).parent.parent.parent / "data" / "breadth_tip.db"
    local.parent.mkdir(exist_ok=True)
    return str(local)


def _conn() -> sqlite3.Connection:
    c = sqlite3.connect(_db_path(), timeout=5)
    c.execute("CREATE TABLE IF NOT EXISTS tip (id INTEGER PRIMARY KEY CHECK (id = 1), at REAL, body TEXT)")
    return c


def in_session(now_et=None) -> bool:
    from api.services import breadth_live as live
    n = now_et or live._now_et()
    m = n.hour * 60 + n.minute
    return n.weekday() < 5 and OPEN_MIN <= m < CLOSE_MIN


def _recent() -> list:
    from api.services import breadth_monitor as svc
    now = time.time()
    if _history_memo["rows"] is None or now - _history_memo["at"] > HISTORY_MEMO_S:
        _history_memo["rows"] = svc.get_history(11)
        _history_memo["at"] = now
    return _history_memo["rows"] or []


def _numbers(row: dict) -> dict:
    out = {}
    for k, v in (row or {}).items():
        if k.startswith("_") or isinstance(v, bool) or not isinstance(v, (int, float)):
            continue
        if v != v:                                   # NaN
            continue
        out[k] = round(v, 4) if isinstance(v, float) else v
    return out


def build(payload: dict, recent: list, custom: Optional[dict] = None, now: Optional[float] = None) -> Optional[dict]:
    """A live read → the tip body, or None when the minute path would not record this read either."""
    from api.services import breadth_live as live
    from api.services import breadth_monitor as svc
    if not payload or not payload.get("ok") or not payload.get("session_live"):
        return None
    if not payload.get("anchored") or payload.get("degraded"):
        return None
    latest = recent[0] if recent else {}
    if latest.get("date") and latest["date"] >= payload["session_date"]:
        return None                                  # the collector has written the day: superseded
    carried = {k: latest[k] for k in live.NOT_LIVE if latest.get(k) is not None}
    row = svc.derive_live_row({**carried, **payload["metrics"], "date": payload["session_date"]}, recent)
    # Only what the minute path records (the cards draw those keys); carried fields never tick.
    row = {k: v for k, v in _numbers(row).items() if k not in carried}
    return {"ok": True, "session_date": payload["session_date"], "t": int(now if now is not None else time.time()),
            "as_of": payload.get("as_of"), "data_as_of": payload.get("data_as_of"), "row": row,
            "custom": custom or {}}


def write(tip: dict) -> None:
    with _lock, _conn() as c:
        c.execute("INSERT OR REPLACE INTO tip (id, at, body) VALUES (1, ?, ?)", (time.time(), json.dumps(tip)))
        c.commit()


def read(now: Optional[float] = None) -> Optional[dict]:
    """The newest tip, or None when there is none or it is stale. Memoized per worker for READ_MEMO_S."""
    now = now if now is not None else time.time()
    if now - _read_memo["at"] < READ_MEMO_S:
        tip = _read_memo["tip"]
    else:
        tip = None
        try:
            with _conn() as c:
                r = c.execute("SELECT at, body FROM tip WHERE id = 1").fetchone()
            if r:
                tip = dict(json.loads(r[1]), _written_at=r[0])
        except Exception as e:                       # noqa: BLE001 - no tip is an answer, not an error
            _log.debug("[breadth-tip] read failed: %s", e)
        _read_memo.update(at=now, tip=tip)
    if not tip or now - tip.get("_written_at", 0) > STALE_AFTER_S:
        return None
    return tip


def _custom_splits(session_date: Optional[str] = None) -> dict:
    """(owner 2026-12-06) each split metric's per-sector values on this tick's snapshot: {rule_key: {sector: v}}."""
    from api.services import breadth_custom as bc
    from api.services import breadth_live as live
    lf = live.LAST_FRAME
    if not lf or not lf.get("levels"):
        return {}
    rules = {k: r for k, r in bc.all_rules().items() if r.get("by")}
    if not rules:
        return {}
    frame, levels = bc.live_frame(lf)
    return bc.live_splits(rules, frame, levels, session_date=session_date)


def _custom_values(session_date: Optional[str] = None) -> dict:
    from api.services import breadth_custom as bc
    from api.services import breadth_live as live
    lf = live.LAST_FRAME
    if not lf or not lf.get("levels"):
        return {}
    rules = bc.all_rules()
    if not rules:
        return {}
    frame, levels = bc.live_frame(lf)              # (owner 2026-12-06) every universe, with VWAP and categories
    return {k: v for k, v in bc.live_values(rules, frame, levels, session_date=session_date).items() if v is not None}


def _first_point(session_date: str) -> None:
    """The session's first minute point as soon as the read is live (not at the next whole minute)."""
    if session_date in _first_point_done:
        return
    from api.services import breadth_intraday
    try:
        with breadth_intraday._conn() as c:
            have = breadth_intraday._last_sample_at(c, session_date)
    except Exception:                                # noqa: BLE001
        return
    if have is None:
        from api.routers.breadth_monitor import sample_live_for_scheduler
        sample_live_for_scheduler()                  # the read is seconds old: a cache hit, then the usual record
    _first_point_done.add(session_date)
    if len(_first_point_done) > 10:
        _first_point_done.clear()
        _first_point_done.add(session_date)


#: The last tick's cost in ms by stage (`uct` = the snapshot read + UCT compute, `universes` = US / NYSE / Nasdaq on
#: the same snapshot, `minute` = the candle write). Served by /api/breadth-monitor/live/minute-status.
LAST_TIMINGS: dict = {}


def _universe_rows(payload: dict) -> dict:
    """US / NYSE / Nasdaq anchored rows on THIS tick's snapshot (the frame `_compute_fresh` just kept), or {}."""
    from api.services import breadth_live as live
    from api.services import breadth_live_universes as blu
    lf = live.LAST_FRAME
    if not payload or not payload.get("ok") or not payload.get("session_live") or not lf:
        return {}
    return blu.tip_rows(lf["prices"], lf["vols"], lf["opens"], lf["highs"], lf["lows"])


def tick(now: Optional[float] = None) -> Optional[dict]:
    """One tip (the scheduler's job). Never raises; returns what it published, or None.

    (2026-12-04) Each tick also folds UCT's row and every reconciled US / NYSE / Nasdaq row into the forming minute
    candle (`breadth_minute_bars`). The universes are gated on their OWN reconciliation, not on UCT's: a degraded
    UCT read does not stop a US candle, and the other way round."""
    if not enabled() or not in_session():
        return None
    from api.services import breadth_live as live
    from api.services import breadth_minute_bars as bmb
    try:
        t0 = time.perf_counter()
        payload = live.refresh_from_shared_snapshot(now)
        tip = build(payload, _recent(), now=now)
        t1 = time.perf_counter()
        rows = {"uct": tip["row"]} if tip else {}
        try:
            rows.update(_universe_rows(payload))
        except Exception as e:                       # noqa: BLE001 - UCT's candle still records
            _log.warning("[breadth-tip] universe rows skipped: %s", e)
        t2 = time.perf_counter()
        if rows and payload.get("session_date"):
            bmb.observe(rows, payload["session_date"], now)
        t3 = time.perf_counter()
        LAST_TIMINGS.update(uct=round((t1 - t0) * 1000, 1), universes=round((t2 - t1) * 1000, 1),
                            minute=round((t3 - t2) * 1000, 1), total=round((t3 - t0) * 1000, 1),
                            recorded=sorted(rows), at=time.time())
        # (owner 2026-12-05: live updates for every universe) US / NYSE / Nasdaq ride the same tip, each gated on
        # its own reconciliation, so a universe line ticks even on a tick where UCT's read is withheld.
        universes = {u: r for u, r in rows.items() if u != "uct" and r}
        if not tip:
            if not universes or not payload.get("session_date"):
                return None
            tip = {"ok": True, "session_date": payload["session_date"],
                   "t": int(now if now is not None else time.time()), "as_of": payload.get("as_of"),
                   "data_as_of": payload.get("data_as_of"), "row": {}, "custom": {}, "universes": universes}
            write(tip)
            return tip
        tip["universes"] = universes
        try:
            tip["custom"] = _custom_values(tip["session_date"])
        except Exception as e:                       # noqa: BLE001 - the built-in tip still publishes
            _log.warning("[breadth-tip] custom values skipped: %s", e)
        try:
            tip["split"] = _custom_splits(tip["session_date"])
        except Exception as e:                       # noqa: BLE001 - the bars wait for their next tick
            _log.warning("[breadth-tip] custom splits skipped: %s", e)
        write(tip)
        _first_point(tip["session_date"])
        return tip
    except Exception as e:                           # noqa: BLE001 - a missed tick waits for the next one
        _log.warning("[breadth-tip] tick failed: %s", e)
        return None


# ── where the tip and the minute sample run (the jobs move-out, breadth_live.JOB_NAME, 2026-12-08) ───────────────
#: Both run in ONE process: the sampler records the tip's own read (`compute_live` is a cache hit; `LAST_FRAME` is the
#: tip's frame). The leader's two scheduler jobs ask `leader_runs` at every run, so a hand-back needs no restart.

def leader_tick() -> Optional[dict]:
    """The leader's 2-second job (api/main.py `breadth_live_tip`): the tip, unless the jobs process has it."""
    from api.services import breadth_live as live
    from api.services import jobs_split
    if not jobs_split.leader_runs(live.JOB_NAME):
        return None
    return tick()


def leader_sample() -> Optional[dict]:
    """The leader's minute job (api/main.py `breadth_live_intraday_sample`), unless the jobs process has it."""
    from api.services import breadth_live as live
    from api.services import jobs_split
    if not jobs_split.leader_runs(live.JOB_NAME):
        return None
    from api.routers.breadth_monitor import sample_live_for_scheduler
    return sample_live_for_scheduler()


def sample_hours(now_et=None) -> bool:
    """The minute sampler's window, the leader's cron (`day_of_week="mon-fri", hour="9-16", minute="*"`)."""
    from api.services import breadth_live as live
    n = now_et or live._now_et()
    return n.weekday() < 5 and 9 <= n.hour <= 16


def next_boundary(now: float, period_s: float) -> float:
    """The next whole multiple of `period_s` after `now` (epoch s): the cron's even second / whole minute, since ET
    is a whole number of hours from UTC."""
    return (now // period_s + 1) * period_s


def _every(period_s: float, body, name: str) -> threading.Thread:
    """`body` at every `period_s` boundary on its own thread. A run that overruns skips the boundaries it covered,
    like the leader's jobs (max_instances=1, coalesce)."""
    from api.services import bars_cpu_pin as _cpu_pin

    def _loop():
        while True:
            time.sleep(max(0.0, next_boundary(time.time(), period_s) - time.time()))
            try:
                body()
            except Exception as e:                   # noqa: BLE001 - the next boundary runs again
                _log.warning("[breadth-tip] %s failed: %s", name, e)

    t = threading.Thread(target=_cpu_pin.bg(_loop), name=name, daemon=True)
    t.start()
    return t


def _jobs_sample() -> None:
    if sample_hours():
        from api.routers.breadth_monitor import sample_live_for_scheduler
        try:
            sample_live_for_scheduler()
        except Exception as e:                       # noqa: BLE001 - the leader's job logs it at debug too
            _log.debug("[breadth-live] sample tick skipped: %s", e)


def start_in_jobs() -> list:
    """The jobs process's starter (jobs_split.MOVABLE["breadth_live_tip"]): the tip every TICK_S and the minute sample
    each minute, on their own threads (a slow minute never holds the tip up), at the leader's cadence."""
    return [_every(TICK_S, tick, "web-jobs-breadth-tip"), _every(60, _jobs_sample, "web-jobs-breadth-sample")]

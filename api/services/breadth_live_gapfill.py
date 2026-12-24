"""Rebuild the start of a session that live breadth sat out.

⭐ WHY (2026-12-23). Live breadth was hidden from the open for hours by a check that misread an ordinary
change in the stock list. Nothing was recorded while it was hidden, so the day's line would have started at
midday and its daily candle would have opened there for good. The per-stock prices were still kept every
minute (`breadth_custom.record_frame` does not wait for the headline read), so the minutes are recoverable:
the SAME `compute_metrics`, over the SAME levels, on the prices of that minute. Nothing is estimated.

⛔ THE CONTROL. Before it writes anything, the rebuild must reproduce a minute the site DID record, from that
minute's own frame. If it cannot, it writes nothing. It never replaces a recorded sample.

Runs once per session, on the sampler's process, on its own thread, only when the record starts late.
"""
from __future__ import annotations

import json
import logging
import threading
import time
from datetime import date, datetime
from typing import Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger("breadth_live_gapfill")
_ET = ZoneInfo("America/New_York")

#: A record that starts within this of 9:30 is an ordinary start.
LATE_START_S = 5 * 60
#: The rebuilt control minute may differ from the recorded one by this share of the stocks measured. A frame is
#: stored seconds after the snapshot it is compared with, so a handful of stocks may sit on the other side of a line.
CONTROL_TOLERANCE = 0.01
CONTROL_COUNTS = ("advancing", "declining")
CONTROL_PCTS = ("pct_above_50sma", "pct_above_200sma")
_PAUSE_S = 0.05                 # between minutes: this shares a process with member reads

_lock = threading.Lock()
_done: set = set()
_tries: dict = {}
MAX_TRIES = 3                   # a session that could not be rebuilt is asked again on a later minute, then left


def _open_ts(session: str) -> int:
    d = date.fromisoformat(session)
    return int(datetime(d.year, d.month, d.day, 9, 30, tzinfo=_ET).timestamp())


def maybe_start(session: str) -> bool:
    """Start the rebuild for `session` if its record began late. Cheap after the first call; never raises."""
    if not session or session in _done:
        return False
    with _lock:
        if session in _done:
            return False
        _done.add(session)
    try:
        from api.services import breadth_intraday as bi
        with bi._conn() as c:
            first = c.execute("SELECT MIN(as_of) FROM breadth_intraday WHERE session_date=?", (session,)).fetchone()[0]
        if first is None:
            _done.discard(session)                    # nothing recorded yet: ask again on the next minute
            return False
        if first - _open_ts(session) <= LATE_START_S:
            return False
        threading.Thread(target=_run, args=(session,), name="breadth-gapfill", daemon=True).start()
        return True
    except Exception as e:                            # noqa: BLE001
        _log.warning("[breadth-gapfill] not started: %s", e)
        return False


def _run(session: str) -> None:
    try:
        out = fill(session)
    except Exception as e:                            # noqa: BLE001
        out = {"ok": False, "reason": f"{type(e).__name__}: {e}"}
    print(f"[breadth-gapfill] {session}: {out}", flush=True)
    if not out.get("ok"):
        _tries[session] = _tries.get(session, 0) + 1
        if _tries[session] < MAX_TRIES:
            _done.discard(session)


def _row(session: str, frame: tuple, levels: dict, basis: Optional[dict], recent: list, carried: dict) -> dict:
    """The row the site would have recorded from this frame (`breadth_monitor._live_payload`'s own steps)."""
    from api.services import breadth_live as live
    from api.services import breadth_monitor as svc
    from api.services import breadth_nhnl_intraday as nhi
    tickers, arr = frame

    def col(key):
        from api.services.breadth_custom import FRAME_KEYS
        return {t: float(v) for t, v in zip(tickers, arr[FRAME_KEYS.index(key)]) if v == v and v > 0}
    prices, highs, lows = col("price"), col("day_high"), col("day_low")
    metrics = live.compute_metrics(levels, prices, col("volume"), opens=col("day_open"))
    metrics.update(live.compute_index_metrics(levels.get("index") or {}, prices))
    metrics = live.apply_anchor(metrics, basis)
    if nhi.active():
        # once the session has settled, `live_counts` answers with the DAY's value: never write that into a minute
        v = None if nhi.values("uct", session) is not None else nhi.live_counts(
            "uct", highs, lows, levels["tickers"], session)
        for k in nhi.SERVED:
            metrics[k] = (v or {}).get(k)
    row = svc.derive_live_row({**carried, **metrics, "date": session}, recent)
    return {k: v for k, v in row.items() if not str(k).startswith("_") and v is not None}


def _control_problem(built: dict, recorded: dict) -> Optional[str]:
    """Why the rebuilt minute does not stand for the recorded one, or None."""
    n = recorded.get("universe_count") or 0
    if not n:
        return "the recorded minute has no stock count"
    for k in CONTROL_COUNTS:
        a, b = built.get(k), recorded.get(k)
        if a is None or b is None or abs(a - b) > max(5, CONTROL_TOLERANCE * n):
            return f"{k}: rebuilt {a}, recorded {b}"
    for k in CONTROL_PCTS:
        a, b = built.get(k), recorded.get(k)
        if a is None or b is None or abs(a - b) > 100 * CONTROL_TOLERANCE:
            return f"{k}: rebuilt {a}, recorded {b}"
    return None


def fill(session: str) -> dict:
    """Write the minutes before the session's first recorded sample. Returns what it did."""
    from api.services import breadth_custom as bc
    from api.services import breadth_daily_ohlc as ohlc
    from api.services import breadth_intraday as bi
    from api.services import breadth_live as live
    from api.services import breadth_minute_bars as bmb
    from api.services import breadth_monitor as svc

    levels = live.reference_levels()
    if not levels or live._iso(levels["as_of_ts"]) >= session:
        return {"ok": False, "reason": "no reference levels for this session"}
    basis = live.anchor_basis(levels["as_of_ts"], levels["tickers"])
    if basis is None or live._basis_degraded(basis):
        return {"ok": False, "reason": "live breadth is hidden"}
    recent = [r for r in svc.get_history(12) if r.get("date", "") < session][:11]
    carried = {k: recent[0][k] for k in live.NOT_LIVE if recent and recent[0].get(k) is not None}

    with bi._conn() as c:
        have = c.execute("SELECT as_of, metrics FROM breadth_intraday WHERE session_date=? ORDER BY as_of LIMIT 5",
                         (session,)).fetchall()
    if not have:
        return {"ok": False, "reason": "nothing recorded to check against"}
    first = have[0][0]
    names: dict = {}

    def frames(lo: int, hi: int):
        with bc._conn() as c:
            stamps = c.execute("SELECT as_of, fp FROM frame WHERE session_date=? AND as_of>=? AND as_of<? ORDER BY as_of",
                               (session, lo, hi)).fetchall()
        for as_of, fp in stamps:                      # one minute in memory at a time
            with bc._conn() as c:
                if fp not in names:
                    lv = c.execute("SELECT tickers FROM session_levels WHERE session_date=? AND fp=?",
                                   (session, fp)).fetchone()
                    names[fp] = json.loads(lv[0]) if lv else None
                blob = c.execute("SELECT blob FROM frame WHERE session_date=? AND as_of=?", (session, as_of)).fetchone()
            if names[fp] and blob:
                yield as_of, (names[fp], bc._unpack(blob[0], len(bc.FRAME_KEYS), len(names[fp])))

    # the control: a minute the site recorded, rebuilt from its own frame
    checked = None
    for at, raw in have:
        near = min(frames(at - 20, at + 21), key=lambda f: abs(f[0] - at), default=None)
        if near is None:
            continue
        checked = _control_problem(_row(session, near[1], levels, basis, recent, carried), json.loads(raw)) or "ok"
        break
    if checked != "ok":
        return {"ok": False, "reason": f"control failed: {checked or 'no frame beside a recorded minute'}"}

    built: list = []
    for as_of, frame in frames(_open_ts(session), first - bi.MIN_SAMPLE_SECONDS):
        built.append((as_of, _row(session, frame, levels, basis, recent, carried)))
        time.sleep(_PAUSE_S)
    if not built:
        return {"ok": True, "minutes": 0}

    with bi._lock, bi._conn() as c:
        c.executemany("INSERT OR IGNORE INTO breadth_intraday (session_date, as_of, metrics) VALUES (?,?,?)",
                      [(session, t, json.dumps(r)) for t, r in built])
        c.commit()
    numbers = [(t, {k: x for k, v in r.items() if k not in carried and (x := bmb._finite(v)) is not None}) for t, r in built]
    with bmb._lock, bmb._conn() as c:
        c.executemany("INSERT OR IGNORE INTO breadth_minute_bar (universe, minute, session_date, bars, updated_at)"
                      " VALUES ('uct',?,?,?,?)",
                      [(bmb.minute_of(t), session, json.dumps({k: [v] * 4 for k, v in r.items()}, separators=(",", ":")), t)
                       for t, r in numbers])
        c.commit()
    with bmb._series_lock:
        bmb._series.clear()
    start: dict = {}                                  # metric -> (first, highest, lowest) over the rebuilt minutes
    for _t, r in numbers:
        for k, v in r.items():
            o, h, lo = start.get(k, (v, v, v))
            start[k] = (o, max(h, v), min(lo, v))
    return {"ok": True, "minutes": len(built), "control": checked, "daily": ohlc.extend_session_start(session, start)}

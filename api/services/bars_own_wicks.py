"""A 15m, 30m or 60m BAR THAT REACHES PAST OUR OWN 5m is put right (2026-12-10).

WHY. A 30m / 60m heal used to store the vendor's 15m of up to 14 days over ours (`bars_fetch._delta_intraday`), and with
it prints the vendor added days later: on 2026-12-07 the 11:15 ET 15m of SPY (724.02), META (644.385), CRWD and some 20
more, while our own 5m, read that evening, never had them. The vendor check cannot see it: the vendor's 5m has them too.

WHAT. In the last bars_night_fill.SESSIONS settled sessions, regular hours, a stored 15m / 30m / 60m bar whose OPEN and CLOSE are those
of our 5m bars inside it and whose high or low is beyond theirs by over MIN_WICK becomes the bar those 5m make. Only
where every 5m bar of it is stored: with one missing, the longer wick may be the missing bar's. Local reads only, no
vendor call. (Below MIN_WICK the eye sees nothing, and the device packs, which hold the same bars, would redraw for it.)

WHEN. Once a night after the night fill, the leader only, 20:00 to 04:00 ET, after the split check. At most MAX_BARS.
ONE SWITCH: BARS_OWN_WICKS = "dry" (default: logs each bar, as it is and as it would be) | "1" | "undo" (puts back, once,
every bar it wrote that is still as written) | "0" (off).
"""
from __future__ import annotations

import json
import logging
import os
import time
from datetime import datetime
from typing import Optional

_log = logging.getLogger(__name__)
MIN_WICK = 0.001
MAX_BARS = 1000                                # a night
LOG_BARS = 80
STEPS = {"15": 900, "30": 1800, "60": 3600}
_FILE, _LOG_FILE = "bars_own_wicks.json", "bars_own_wicks_log.jsonl"
_state: dict = {"night": None, "ended": None, "tickers": 0, "bars": 0, "written": 0}


def mode() -> str:
    """"dry" | "on" | "undo" | "off"."""
    v = os.environ.get("BARS_OWN_WICKS", "dry").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "undo": "undo", "0": "off", "off": "off", "false": "off"}.get(v, "dry")


def _path(name: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), name)


def found(sym: str, lo: int, hi: int) -> dict:
    """{tf: [(start, the stored (o, h, l, c, v), what our 5m make)]} of the bars in [lo, hi). READ-ONLY."""
    from api.services import bars_live_store as bls, bars_vendor_check as vc, rth_calendar as cal
    five = bls._stored_rows(sym, "5", lo, hi)
    out: dict = {}
    for tf, step in STEPS.items() if five else ():
        for t, r in bls._stored_rows(sym, tf, lo, hi).items():
            d = datetime.fromtimestamp(t, vc._ET)
            m, close = d.hour * 60 + d.minute, cal.rth_close_min(int(d.strftime("%Y%m%d")))
            if not cal.RTH_OPEN_MIN <= m < close:
                continue
            parts = [five.get(x) for x in range(t, t + min(step, (close - m) * 60), 300)]
            if None in parts or any(x is None for p in [r, *parts] for x in p[1:6]):
                continue
            made = (parts[0][1], max(p[2] for p in parts), min(p[3] for p in parts), parts[-1][4],
                    sum(int(p[5]) for p in parts))
            (o, h, l, c), (o2, h2, l2, c2) = ([round(float(x), 4) for x in b[:4]] for b in (r[1:6], made))
            if (o, c) == (o2, c2) and (h > h2 * (1 + MIN_WICK) or l < l2 * (1 - MIN_WICK)):
                out.setdefault(tf, []).append((t, tuple(r[1:6]), made))
    return out


def due(now: datetime) -> Optional[int]:
    """The settled day to look back from, or None."""
    from api.services import bars_live_store as bls, bars_night_fill as fill, bars_vendor_check as vc
    night = int(bls._settle.get("done_ymd") or 0)
    if mode() == "off" or not (night and bls.SETTLE_ENABLED and bls.enabled()) or vc._must_stop(now) or fill.due(now) is not None:
        return None
    try:
        with open(_path(_FILE), encoding="utf-8") as f:
            if json.load(f) == [night, mode()]:
                return None
    except (OSError, ValueError):
        pass
    return night


def run(night: int, clock=None) -> dict:
    from api.services import bars_night_fill as fill, bars_vendor_check as vc, intraday_split_heal as ish
    clock, how = clock or (lambda: datetime.now(vc._ET)), mode()
    _state.update(night=night, ended="done", tickers=0, bars=0, written=0)
    if how == "undo":
        _state.update(written=undo())
    wins = fill.windows(night)
    for sym in fill.tickers(wins[0][0]) if how != "undo" else ():
        if vc._must_stop(clock()):
            _state["ended"] = "out of time"
            break
        busy = time.thread_time()
        try:
            got = found(sym, wins[0][0], wins[-1][1])
            for tf, rows in got.items():
                for t, old, new in rows:
                    if _state["bars"] < LOG_BARS:
                        _log.warning("[own-wicks]%s %s %sm %s: %s -> %s", "" if how == "on" else " (dry)", sym, tf,
                                     datetime.fromtimestamp(t, vc._ET).strftime("%Y-%m-%d %H:%M ET"), vc._words(old), vc._words(new))
                    _state["bars"] += 1
                rows = rows[:max(0, MAX_BARS - _state["written"])]
                if how == "on" and rows:
                    with open(_path(_LOG_FILE), "a", encoding="utf-8") as f:       # first: what it may have to put back
                        f.write("".join(json.dumps([sym, tf, *x]) + "\n" for x in rows))
                    _state["written"] += vc._swap(sym, tf, rows)
            if got:
                _state["tickers"] += 1
                if how == "on":
                    ish._invalidate_served_caches(sym, sorted(got))
        except Exception as e:  # noqa: BLE001 - one ticker's failure leaves its bars as they are
            _log.info("[own-wicks] %s: %s", sym, type(e).__name__)
        time.sleep(vc.REST * (time.thread_time() - busy))
    if _state["ended"] == "done":
        tmp = _path(_FILE) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump([night, how], f)
        os.replace(tmp, _path(_FILE))
    _log.warning("[own-wicks] (%s) %s", how, _state)
    return dict(_state)


def undo() -> int:
    """Put back every bar the log names that is still exactly as written, once. How many."""
    from api.services import bars_vendor_check as vc, intraday_split_heal as ish
    try:
        with open(_path(_LOG_FILE), encoding="utf-8") as f:
            rows = [json.loads(x) for x in f]
    except OSError:
        return 0
    n = 0
    for sym, tf, t, old, new in reversed(rows):
        n += vc._swap(sym, tf, [(t, tuple(new), tuple(old))])
        ish._invalidate_served_caches(sym, [tf])
    os.replace(_path(_LOG_FILE), _path(_LOG_FILE) + ".undone")
    return n

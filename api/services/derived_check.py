"""A 15m, 30m or 60m BAR THAT LACKS ONE OF ITS OWN 5m BARS is found at night, not on a member's screen (2026-12-10).

WHY. On 2026-12-09 the feed lost the 10:20 ET bar. The 5m bar was put back later, but the bars built from it were not
built again: nothing rebuilds a derived bar behind the newest one except the nightly settle, and it reads only the
tickers covered at that moment. So PUMP's 09:30 hour held 307,705 shares where its own twelve 5m bars held 359,626, until
a member opened the chart: the first answer carried the short bar, started the vendor re-read that fixed it, and the next
answer was the right one. Two answers a moment apart, and the candle or its volume changed on screen.

WHAT. Once the night's settle (and fill, when on) is done: every ticker, the last SESSIONS sessions, from the store alone
(no vendor call). A stored bar is rewritten only when the difference between it and its own 5m bars IS a 5m bar:
  * its 5m bars hold more volume, materially (the settle's own measure), and reach at least as high and as low;
  * and the missing volume is that of one 5m bar, or of neighbouring ones, to VOLUME_TOL. Any other difference is left.
Each row is logged first in the reseal's undo log (`reseal_backfill.restore_changes` puts it back).

ONE SWITCH: BARS_LIVE_DERIVE_CHECK = "dry" (default: logs each bar it would rebuild, as it is and as it would be, and
writes nothing) | "1" | "0" (off).
"""
from __future__ import annotations

import logging
import os
import time
from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")
SESSIONS = 2
VOLUME_TOL, VOLUME_ABS = 0.01, 100
_state: dict = {"done": None, "tickers": 0, "rewritten": 0, "ended": None}


def mode() -> str:
    """"dry" | "on" | "off"."""
    v = os.environ.get("BARS_LIVE_DERIVE_CHECK", "dry").strip().lower()
    return "on" if v in ("1", "on", "true", "yes") else "off" if v in ("0", "off", "false", "no") else "dry"


def lost_bar(bar: dict, stored, five: list) -> bool:
    """Is `stored` (ts, o, h, l, c, v) its own 5m bars `five` (oldest first) less one of them, or neighbouring ones?
    `bar` is what they make together."""
    from api.services import bars_live_store as bls
    gap = int(bar["v"]) - int(stored[5] or 0)
    if gap <= 0 or not bls._material(bar, stored) or bar["h"] < stored[2] - 1e-4 or bar["l"] > stored[3] + 1e-4:
        return False
    vols = [int(r[5] or 0) for r in five]
    for i in range(len(vols)):
        held = 0
        for j in range(i, len(vols) - (1 if i == 0 else 0)):             # (never all of them)
            held += vols[j]
            if abs(held - gap) <= max(VOLUME_TOL * gap, VOLUME_ABS):
                return True
    return False


def _words(ohlcv) -> str:
    return "o %.8g h %.8g l %.8g c %.8g v %d" % tuple(ohlcv)


def check(sym: str, lo: int, hi: int) -> int:
    """Rebuild the stored derived bars of [lo, hi) that lack a 5m bar (dry: only say which); how many."""
    from api.services import bars_fetch, bars_live_store as bls, bars_sqlite, reseal_backfill
    five = sorted(bls._stored_rows(sym, "5", lo, hi).values())
    if not five:
        return 0

    def bars(rows):
        return [dict(zip("tohlcv", r)) for r in rows]
    base = bars(five)                                      # what the 15m are made of; then the 15m, rebuilt, for the rest
    n, dry = 0, mode() != "on"
    say = _log.warning if dry else _log.info               # (a dry night's log is the whole point of it)
    for tf in ("15", "30", "60"):
        stored = bls._stored_rows(sym, tf, lo, hi)
        if not stored:
            if tf == "15":
                return 0
            continue
        out = []
        for b in bars_fetch._resample_derived(tf, base):
            t = int(b["t"])
            end = min(hi, t + int(tf) * 60)
            if t >= hi or t not in stored:
                continue
            own = [r for r in five if t <= r[0] < end and bars_fetch._derived_bucket_start(tf, r[0]) == t]
            if lost_bar(b, stored[t], own):
                out.append({**b, **{k: bars_fetch._px(b[k]) for k in "ohlc"}})
        if out:
            for b in out:
                when = datetime.fromtimestamp(b["t"], _ET).strftime("%Y-%m-%d %H:%M ET")
                say("[derived-check]%s %s %sm %s: %s -> %s", " (dry)" if dry else "", sym, tf, when,
                    _words(stored[int(b["t"])][1:6]), _words([b[k] for k in "ohlcv"]))
            if not dry:
                reseal_backfill._log_changes(sym, tf, stored, [int(b["t"]) for b in out], "derive-check")
                bars_sqlite.put_bars(sym, tf, out, checked_at=time.time())
            n += len(out)
        if tf == "15":
            fixed = {int(b["t"]): b for b in out}
            base = [fixed.get(b["t"], b) for b in bars(sorted(stored.values()))]
    return n


def _key() -> Optional[list]:
    """What is to be checked now: the settled day, how many bars its fill has put in, and the mode; None before a settle."""
    from api.services import bars_live_store as bls, bars_night_fill as fill
    ymd = int(bls._settle.get("done_ymd") or 0)
    return [ymd, fill._load(ymd, fill.mode())["inserted"], mode()] if ymd else None


def due(now: datetime) -> Optional[list]:
    from api.services import bars_live_store as bls, bars_night_fill as fill
    if mode() == "off" or not (bls.SETTLE_ENABLED and bls.enabled()) or fill._must_stop(now) or fill.due(now) is not None:
        return None
    key = _key()
    return key if key is not None and key != _state["done"] else None


def run(key: list, clock=None) -> dict:
    """One pass over every ticker; left unfinished (and started again later) when the night or a settle cuts it."""
    from api.services import bars_night_fill as fill
    clock = clock or (lambda: datetime.now(_ET))
    wins = fill.windows(key[0])[-SESSIONS:]
    _state.update(tickers=0, rewritten=0, ended=None)
    ended = "done"
    for sym in fill.tickers(wins[0][0]):
        if fill._must_stop(clock()):
            ended = "out of time"
            break
        try:
            _state["rewritten"] += sum(check(sym, lo, hi) for lo, hi in wins)
        except Exception as e:  # noqa: BLE001 - one ticker's fault is never the pass's end
            _log.warning("[derived-check] %s: %s", sym, type(e).__name__)
        _state["tickers"] += 1
    if ended == "done":
        _state["done"] = key
    _state["ended"] = ended
    _log.warning("[derived-check]%s %s %s: %d tickers, %d bars%s rebuilt", "" if mode() == "on" else " (dry)", key[0],
                 ended, _state["tickers"], _state["rewritten"], "" if mode() == "on" else " would be")
    return status()


def status() -> dict:
    return dict(_state, mode=mode())


def _reset_for_tests() -> None:
    _state.update(done=None, tickers=0, rewritten=0, ended=None)

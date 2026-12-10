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
Each row is logged first in the reseal's undo log (`reseal_backfill.restore_changes` puts it back). Off:
BARS_LIVE_DERIVE_CHECK=0.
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


def enabled() -> bool:
    return os.environ.get("BARS_LIVE_DERIVE_CHECK", "1") != "0"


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


def check(sym: str, lo: int, hi: int) -> int:
    """Rewrite the stored derived bars of [lo, hi) that lack a 5m bar; how many were."""
    from api.services import bars_fetch, bars_live_store as bls, bars_sqlite, reseal_backfill
    five = sorted(bls._stored_rows(sym, "5", lo, hi).values())
    if not five:
        return 0
    n = 0
    for tf, base in (("15", "5"), ("30", "15"), ("60", "15")):
        stored = bls._stored_rows(sym, tf, lo, hi)
        if not stored:
            continue
        out = []
        for b in bars_fetch._derive_from_stored_base(sym, tf, lo, base):
            t = int(b["t"])
            end = min(hi, t + int(tf) * 60)
            if t >= hi or t not in stored:
                continue
            own = [r for r in five if t <= r[0] < end and bars_fetch._derived_bucket_start(tf, r[0]) == t]
            if lost_bar(b, stored[t], own):
                out.append({**b, **{k: bars_fetch._px(b[k]) for k in "ohlc"}})
        if out:
            reseal_backfill._log_changes(sym, tf, stored, [int(b["t"]) for b in out], "derive-check")
            bars_sqlite.put_bars(sym, tf, out, checked_at=time.time())
            _log.info("[derived-check] %s tf=%s: %d bar(s) rebuilt", sym, tf, len(out))
            n += len(out)
    return n


def _key() -> Optional[list]:
    """What is to be checked now: the settled day, and how many bars its fill has put in; None before any settle."""
    from api.services import bars_live_store as bls, bars_night_fill as fill
    ymd = int(bls._settle.get("done_ymd") or 0)
    return [ymd, fill._load(ymd, fill.mode())["inserted"]] if ymd else None


def due(now: datetime) -> Optional[list]:
    from api.services import bars_live_store as bls, bars_night_fill as fill
    if not (enabled() and bls.SETTLE_ENABLED and bls.enabled()) or fill._must_stop(now) or fill.due(now) is not None:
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
    _log.info("[derived-check] %s %s: %d tickers, %d bars rebuilt", key[0], ended, _state["tickers"], _state["rewritten"])
    return status()


def status() -> dict:
    return dict(_state, enabled=enabled())


def _reset_for_tests() -> None:
    _state.update(done=None, tickers=0, rewritten=0, ended=None)

"""crypto_days.py: a coin's UTC day worked out from the candles and prices this server already holds.

WHY (2026-12-25, measured on production at 01:00 UTC, all 204 coins of the board). A daily candle came from two vendor
numbers, and both are wrong at times:
  * THE DAY THAT JUST ENDED. FMP's end-of-day row is not final for hours after 00:00 UTC: 150 of 204 coins had yesterday's
    high too low and 152 its low too high, against our own hourly candles (BTC closed 49,257 on the daily chart, 49,153 on
    the hourly one). The older days agreed with the hours exactly (median difference 0).
  * TODAY. For some smaller coins the quote's `open` / `dayHigh` / `dayLow` are the last 24 HOURS', not the UTC day's (24
    coins that night: XCNUSD's candle for a day one hour old carried yesterday's whole range, its high 20% too high, and
    its header measured the day's move from the wrong price).
The hourly candles had both right. No vendor call is made here; every doubt answers None and the vendor's number stands.
"""
from __future__ import annotations

import threading
import time
from typing import Dict, List, Optional, Tuple

DAY_S = 86400
#: The candles a day is added up from: the fewest rows first; a finer one stands in while the hourly copy is older.
TFS = ("60", "30", "15", "5")
#: The quote's day is not the UTC day when one of its numbers is further than this from the day's own candles.
ROLLING_PCT = 0.5
#: With no unbroken price record (a coin outside the recorded list) a copy this old still describes today.
UNRECORDED_MAX_AGE_S = 360
#: A header or a list row reads the day again this often (its open never moves; the price is laid over its range).
MEMO_S = 10.0

_now = time.time
_lock = threading.Lock()
_memo: Dict[str, Tuple[float, Optional[dict]]] = {}
_closes: Dict[str, Tuple[int, Optional[float], float]] = {}      # pair -> (yesterday's start, its close, when read)


def _copy(pair: str, tf: str, rows: int) -> Optional[dict]:
    """The newest `rows` of the copy held of `pair` on `tf` ({saved_at, series}), or None. Never parses a whole
    history and never moves what members view out of memory (`crypto_bars._ientry` would)."""
    from api import crypto_bars as cb
    from api.services import crypto_mirror
    key = cb._ikey(pair, tf)
    if crypto_mirror.on_follower() and crypto_mirror._file_copy(key) is None:      # the leader rewrote it: read again
        return None
    with cb._lock:
        held = cb._held.get(key)
    if held:
        return {**held, "series": held["series"][-rows:]}
    got = cb._unpack(key, rows)
    if got is None and cb._load_packed_file(key):
        got = cb._unpack(key, rows)
    return got


def _sum(rows: List[dict]) -> dict:
    return {"o": rows[0]["o"], "h": max(b["h"] for b in rows), "l": min(b["l"] for b in rows), "c": rows[-1]["c"],
            "v": sum(float(b.get("v") or 0.0) for b in rows)}


def ended(pair: str, start: int) -> Optional[dict]:
    """The finished UTC day that began at `start` ({t, o, h, l, c, v}), when a held copy has EVERY candle of it and was
    stored after the vendor had the last one; else None."""
    from api import crypto_bars as cb
    for tf in TFS:
        step = cb.INTRADAY[tf][1]
        got = _copy(pair, tf, 2 * DAY_S // step + 2)
        saved = cb._num((got or {}).get("saved_at"))
        if saved is None or saved < start + DAY_S + cb.VENDOR_LAG_S:
            continue
        rows = [b for b in got["series"] if start <= b["t"] < start + DAY_S]
        if len(rows) == DAY_S // step:
            return {"t": start, **_sum(rows)}
    return None


def today(pair: str, now: float) -> Optional[dict]:
    """The UTC day under way ({o, h, l, c, v}) from its held candles and the prices recorded since, or None: a candle is
    missing, or there may be prices since the copy that nobody saw."""
    from api import crypto_bars as cb
    from api.services import crypto_live, crypto_recorder
    start = int(now) - int(now) % DAY_S
    for tf in TFS:
        step = cb.INTRADAY[tf][1]
        got = _copy(pair, tf, DAY_S // step + 2)
        saved = cb._num((got or {}).get("saved_at"))
        if saved is None:
            continue
        rows = [b for b in got["series"] if b["t"] >= start]
        if rows and (rows[0]["t"] != start or rows[-1]["t"] - start != (len(rows) - 1) * step):
            continue                              # a candle of the day is missing
        since = min(rows[-1]["t"] + step, saved - cb.VENDOR_LAG_S) if rows else start
        if not crypto_recorder.covered(pair, since, now=now) and not (rows and now - saved <= UNRECORDED_MAX_AGE_S):
            continue
        near = rows[-1]["c"] if rows else (got["series"][-1]["c"] if got["series"] else None)
        pxs = [px for _t, px in crypto_live.ticks(pair, float(since))
               if crypto_live._sane(px, near, crypto_live.STALE_REF_BAND)]
        if not rows and not pxs:
            continue
        day = _sum(rows) if rows else {"o": pxs[0], "h": pxs[0], "l": pxs[0], "c": pxs[0], "v": 0.0}
        if pxs:
            day.update(h=max(day["h"], *pxs), l=min(day["l"], *pxs), c=pxs[-1])
        # volume: the candles the vendor had finished, then the feed's own count from the end of the last of them (a
        # candle's boundary: every process holds the same sample there)
        whole = [b for b in rows if b["t"] + step <= saved - cb.VENDOR_LAG_S]
        more = crypto_live.volume_in(pair, float(whole[-1]["t"] + step if whole else start))
        if more is not None:
            day["v"] = max(day["v"], sum(float(b.get("v") or 0.0) for b in whole) + more)
        return day
    return None


def _off(a, b) -> bool:
    return a is not None and b is not None and b > 0 and abs(a / b - 1.0) * 100.0 > ROLLING_PCT


def rolling(own: dict, o, h, l) -> bool:          # noqa: E741
    """Are the quote's open / high / low another span than the day `own` (the last 24 hours)? A quote range INSIDE the
    day's own is not one: the quote is only older."""
    return _off(o, own["o"]) or (_off(h, own["h"]) and h > own["h"]) or (_off(l, own["l"]) and l < own["l"])


def _held_day(pair: str) -> Optional[dict]:
    now = _now()
    with _lock:
        got = _memo.get(pair)
    if got and 0 <= now - got[0] < MEMO_S and int(got[0]) // DAY_S == int(now) // DAY_S:
        return got[1]
    day = today(pair, now)
    with _lock:
        if len(_memo) > 5000:
            _memo.clear()
        _memo[pair] = (now, day)
    return day


def _held_close(pair: str) -> Optional[float]:
    """Where the daily chart's candle of yesterday closes (`ended`), or None while its candles are not all here. A day that
    is whole does not change, so it is read once."""
    now = _now()
    start = int(now) - int(now) % DAY_S - DAY_S
    with _lock:
        got = _closes.get(pair)
    if got and got[0] == start and (got[1] is not None or 0 <= now - got[2] < MEMO_S):
        return got[1]
    day = ended(pair, start)
    close = day["c"] if day else None
    with _lock:
        if len(_closes) > 5000:
            _closes.clear()
        _closes[pair] = (start, close, now)
    return close


def quote_day(pair: str, q: dict) -> dict:
    """The header / list quote `q` with its day fields the UTC day's, when the vendor's are not, and its move measured from
    where the chart's candle of yesterday closes. Never raises.
    (2026-12-27) FMP's previous close is its own day's open: ETH's header and its daily candle were 35 cents apart."""
    try:
        price, own = q.get("price"), _held_day(pair)
        if not price:
            return q
        if own and rolling(own, q.get("open"), q.get("day_high"), q.get("day_low")):
            q = {**q, "open": own["o"], "prev_close": own["o"], "day_high": max(own["h"], price),
                 "day_low": min(own["l"], price), "change": price - own["o"],
                 "change_pct": (price - own["o"]) / own["o"] * 100.0}
        close = _near_open(_held_close(pair), q.get("open"))
        if close:
            q = {**q, "prev_close": close, "change": price - close, "change_pct": (price - close) / close * 100.0}
        return q
    except Exception:                             # noqa: BLE001 - the vendor's fields stand
        return q


#: Yesterday's close and today's open are one moment of a market that never shuts: further apart, one is another span's.
NEAR_OPEN_PCT = 5.0


def _near_open(close: Optional[float], opened: Optional[float]) -> Optional[float]:
    return close if close and opened and abs(close / opened - 1.0) * 100.0 <= NEAR_OPEN_PCT else None


def open_of(pair: str, opened: Optional[float]) -> Optional[float]:
    """The price today's move is measured from: yesterday's close as the daily chart draws it, else `opened` (the vendor's)
    unless the day's own open is another."""
    try:
        own = _held_day(pair) if opened else None
        opened = own["o"] if own and _off(opened, own["o"]) else opened
        return _near_open(_held_close(pair), opened) or opened
    except Exception:                             # noqa: BLE001
        return opened


def _reset_for_tests() -> None:
    with _lock:
        _closes.clear()
        _memo.clear()

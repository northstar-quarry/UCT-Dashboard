"""WHERE A SLOPED LINE STANDS NOW (2026-12-29): the one place that turns clock time into the candles a chart draws.

A sloped line is drawn from candle to candle, and a night, a weekend or a holiday has none. Its alert was worked out in
plain clock time: a 5-minute line from 100 at 2 PM to 104 at 4 PM is drawn at about 104 at 9:30 the next morning, and its
alert stood at 139. A rising line's "below" alert went off by itself in the evening.

The page says where the line stands on its chart, a MARK: one candle, the line's price there, and what the line gains per
candle. The level is that price plus the candles that have come since. (The newest candle, so neither an end of the line
that is still to come nor a gap in the past matters.) The mark is one string:

    "<timeframe>:<hours> <regular %> <other %> <candle's time> <price> <gain per candle>"     "5:ext 100 31 1795012200 104.25 0.17"

  timeframe  minutes, or D W M with a count (240, D, 2W)
  hours      rth   9:30 to the close (13:00 on a half-day)
             ext   4:00 to 20:00, half-days too
             all   round the clock, days by UTC (coins)
  the two %  how many of the candles there could be this ticker draws, in the regular session and outside it: a five-minute
             candle nobody traded in is not drawn
Futures trade other hours: they get no mark, and an alert without one keeps the plain clock-time rule.

⛔ The days, half-days and hours come from ``session_calendar`` and nowhere else.
⛔ Stdlib only besides that: ``alert_taxonomy/price_level.py`` imports this and must not reach a module that delivers.
"""
from __future__ import annotations

import math
import os
import re
from bisect import bisect_left
from datetime import date, datetime, timedelta, timezone
from typing import NamedTuple

from api.services import session_calendar as sc

_MONDAY = date(1970, 1, 5)
_EPOCH = date(1970, 1, 1)
_MARK = re.compile(r"(?:(\d{1,4})|(\d{0,2})([DWM])):(rth|ext|all) (\d{1,3}) (\d{1,3}) (\S{1,24}) (\S{1,24}) (\S{1,24})")


class Mark(NamedTuple):
    step: int | None        # minutes a candle, or None: `count` of `unit`
    count: int
    unit: str
    hours: str
    regular: float          # the share of the candles there could be that is drawn
    other: float
    t: float
    price: float
    gain: float


def on() -> bool:
    """The switch, read at every check (``ALERT_CANDLE_COUNT_ENABLED``; unset is off)."""
    return os.environ.get("ALERT_CANDLE_COUNT_ENABLED", "").strip().lower() in ("1", "true", "on", "yes")


def parse(raw) -> Mark | None:
    """``raw`` as a mark, or None (never raises: it comes from a page)."""
    m = _MARK.fullmatch(raw) if isinstance(raw, str) else None
    if m is None:
        return None
    step, count, unit, hours = int(m[1]) if m[1] else None, int(m[2] or 1), m[3] or "", m[4]
    if step is not None and not 1 <= step <= 960 or count < 1 or (step is None and hours == "ext"):
        return None
    try:
        t, price, gain = (float(m[i]) for i in (7, 8, 9))
    except ValueError:
        return None
    if not (all(math.isfinite(x) for x in (t, price, gain)) and 0 < t < 4e9 and 1 <= int(m[5]) <= 100 and 1 <= int(m[6]) <= 100):
        return None
    return Mark(step, count, unit, hours, int(m[5]) / 100, int(m[6]) / 100, t, price, gain)


_cache: dict[str, list[date]] = {}


def _sorted(name: str) -> list[date]:
    if name not in _cache:
        _cache[name] = sorted(getattr(sc.calendar(), name))
    return _cache[name]


def _trading_days_before(d: date) -> int:
    n = (d - _MONDAY).days
    return n // 7 * 5 + min(n % 7, 5) - bisect_left(_sorted("holidays"), d)


def _ceil(a: int, b: int) -> int:
    return -(-a // b)


def _day_so_far(close: int, minute: int, m: Mark) -> float:
    """The candles drawn by ``minute`` of a trading day whose regular session ends at ``close``."""
    cal = sc.calendar()
    if m.hours == "rth":
        n = _ceil(close - cal.open_min, m.step)
        return m.regular * max(0, min(n, (minute - cal.open_min) // m.step + 1))
    first = cal.pre_start_min
    begun = max(0, min(_ceil(cal.post_end_min - first, m.step), (minute - first) // m.step + 1))
    before, until = (cal.open_min - first) // m.step, _ceil(close - first, m.step)
    regular = max(0, min(until - before, begun - before))
    return m.regular * regular + m.other * (begun - regular)


def _drawn_by(ts: float, m: Mark) -> float:
    """The candles of an intraday chart drawn by ``ts``, counted from a fixed day: only a difference means something."""
    if m.hours == "all":
        return ts // (m.step * 60)
    cal, et = sc.calendar(), datetime.fromtimestamp(ts, sc.ET)
    d, whole = et.date(), 24 * 60
    full = _day_so_far(cal.close_min, whole, m)
    n = _trading_days_before(d) * full
    halves = _sorted("early_closes")
    n -= sum(full - _day_so_far(cal.early_closes[h], whole, m) for h in halves[:bisect_left(halves, d)])
    if sc.is_trading_day(d):
        n += _day_so_far(cal.early_closes.get(d, cal.close_min), et.hour * 60 + et.minute, m)
    return n


def _newest_day(ts: float, m: Mark) -> date:
    """The day of the newest daily candle at ``ts``: a stock's comes with the open."""
    if m.hours == "all":
        return datetime.fromtimestamp(ts, timezone.utc).date()
    et = datetime.fromtimestamp(ts, sc.ET)
    d = et.date()
    if not (sc.is_trading_day(d) and et.hour * 60 + et.minute >= sc.calendar().open_min):
        d -= timedelta(days=1)
        while not sc.is_trading_day(d):
            d -= timedelta(days=1)
    return d


def _window(d: date, m: Mark) -> int:
    """The number of the candle that holds the day ``d``: the windows of ``app/src/utils/resampleBars.js``."""
    if m.unit == "W":
        return ((d - _MONDAY).days // 7 + 1) // m.count
    if m.unit == "M":
        return (d.year * 12 + d.month - 1) // m.count
    return (d - _EPOCH).days // m.count


def candles_since(ts: float, m: Mark) -> float:
    """The candles this chart has drawn since the mark's own, never fewer than none."""
    if m.step:
        return max(0.0, _drawn_by(ts, m) - _drawn_by(m.t, m))
    # (a daily, weekly or monthly candle carries a day of its own: it can be still to come, or a holiday)
    then, now = datetime.fromtimestamp(m.t, timezone.utc).date(), _newest_day(ts, m)
    if m.unit != "D" or m.hours == "all":
        return max(0, _window(now, m) - _window(then, m))
    if m.count == 1:
        return max(0, _trading_days_before(now) - _trading_days_before(then))
    days, seen = (now - then).days, set()             # (a window of days without a trading day has no candle)
    for i in range(1, min(days, 20_000) + 1):
        d = then + timedelta(days=i)
        if sc.is_trading_day(d):
            seen.add(_window(d, m))
    return len(seen - {_window(then, m)})


def level(t1: float, p1: float, t2: float, p2: float, now: float, mark=None) -> float:
    """A sloped line's price at ``now``: where its chart draws it, when the page has said (``mark``); else in plain clock
    time, as every alert was worked out before. ``t1 != t2`` is the caller's to check."""
    m = parse(mark)
    if m is not None:
        return m.price + m.gain * candles_since(now, m)
    return p1 + (p2 - p1) * ((now - t1) / (t2 - t1))

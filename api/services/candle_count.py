"""HOW MANY CANDLES A CHART DRAWS BETWEEN TWO MOMENTS (2026-12-29): the one place that turns clock time into candles.

A sloped line is drawn from candle to candle, and a night, a weekend or a holiday has none. Its alert was worked out in
plain clock time: a 5-minute line from 100 at 2 PM to 104 at 4 PM is drawn at about 104 at 9:30 the next morning, and its
alert stood at 139. A rising line's "below" alert went off by itself in the evening.

A CLOCK names the chart the line was drawn on: ``"<timeframe>:<hours>"``, e.g. ``"5:rth"``.
  timeframe  1 5 15 30 60 (minutes), D W M
  hours      rth   9:30 to the close (13:00 on a half-day)
             ext   4:00 to 20:00, half-days too
             all   round the clock, days by UTC (coins)
Futures trade other hours: they get no clock, and an alert without one keeps the plain clock-time rule.

⛔ The days, half-days and hours come from ``session_calendar`` and nowhere else.
⛔ Stdlib only besides that: ``alert_taxonomy/price_level.py`` imports this and must not reach a module that delivers.
"""
from __future__ import annotations

import os
from bisect import bisect_left
from datetime import date, datetime, timedelta, timezone

from api.services import session_calendar as sc

MINUTES = {"1": 1, "5": 5, "15": 15, "30": 30, "60": 60}
_DAYS = ("D", "W", "M")
_HOURS = ("rth", "ext", "all")
_MONDAY = date(1970, 1, 5)
#: The most candles a drawn line can span: a stored count beyond it is not a count.
MAX_BARS = 200_000


def on() -> bool:
    """The switch, read at every check (``ALERT_CANDLE_COUNT``; unset is off)."""
    return os.environ.get("ALERT_CANDLE_COUNT", "").strip().lower() in ("1", "true", "on", "yes")


def clock_of(raw) -> str | None:
    """``raw`` when it names a clock, else None (never raises: it comes from a page)."""
    tf, _, hours = str(raw or "").partition(":")
    return f"{tf}:{hours}" if (tf in MINUTES or tf in _DAYS) and hours in _HOURS else None


def bars_of(raw) -> int | None:
    """The number of candles between the two ends as the chart drew them; negative for a line drawn leftwards."""
    if isinstance(raw, bool) or not isinstance(raw, (int, float)) or raw != raw or not 0 < abs(raw) <= MAX_BARS:
        return None
    return int(raw)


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


def _numbers(d: date, minute: int, hours: str, step: int | None) -> tuple[int, bool]:
    """(the number of the candle last begun at ``minute`` of the New York day ``d``, whether that day has begun)."""
    cal = sc.calendar()
    start = cal.open_min if hours == "rth" else cal.pre_start_min
    begun = sc.is_trading_day(d) and minute >= start
    days = _trading_days_before(d)
    if not step:
        return (days if begun else days - 1), begun
    if hours == "ext":
        close = cal.post_end_min
        first = days * _ceil(close - start, step)
    else:
        full, halves = _ceil(cal.close_min - start, step), _sorted("early_closes")
        first = days * full - sum(full - _ceil(cal.early_closes[h] - start, step) for h in halves[:bisect_left(halves, d)])
        close = cal.early_closes.get(d, cal.close_min)
    if not begun:
        return first - 1, False
    return first + min((minute - start) // step, _ceil(close - start, step) - 1), True


def candle_at(ts: float, clock: str, *, end: bool = False) -> int:
    """The number of the candle a ``clock`` chart shows at ``ts``: the last one that has begun. Counted from a fixed
    day, so only a difference means something. ``end``: ``ts`` is an end of a line (a weekly or monthly candle carries
    a day of its week or month, which can be still to come, or a holiday)."""
    tf, hours = clock.split(":")
    step = MINUTES.get(tf)
    if hours == "all":
        if step:
            return int(ts // (step * 60))
        d = datetime.fromtimestamp(ts, timezone.utc).date()
        number, begun = d.toordinal(), True
    else:
        et = datetime.fromtimestamp(ts, sc.ET)
        d = et.date()
        number, begun = _numbers(d, et.hour * 60 + et.minute, hours, step)
    if step or tf == "D":
        return number
    if not begun and not end:                         # (no candle today yet: the week or month of the last trading day)
        d -= timedelta(days=1)
        while not sc.is_trading_day(d):
            d -= timedelta(days=1)
    return (d - _MONDAY).days // 7 if tf == "W" else d.year * 12 + d.month


def level(t1: float, p1: float, t2: float, p2: float, now: float, clock=None, bars=None) -> float:
    """A sloped line's price at ``now``: at the candle the chart shows then, when the line has a clock; else in plain
    clock time, as every alert was worked out before. ``t1 != t2`` is the caller's to check."""
    clock = clock_of(clock)
    if clock:
        at2 = candle_at(t2, clock, end=True)
        between = bars_of(bars) or at2 - candle_at(t1, clock, end=True)
        if between:
            return p2 + (p2 - p1) * (candle_at(now, clock) - at2) / between
    return p1 + (p2 - p1) * ((now - t1) / (t2 - t1))

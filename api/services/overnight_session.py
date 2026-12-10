"""THE OVERNIGHT SESSION RULE (2026-12-09).

US exchanges opened an overnight session on 2026-12-06: 21:00 to 04:00 New York, the nights of Sunday to Thursday.
The private overnight venues open at 20:00 and the consolidated tape (the feed this product reads) at 21:00, so the
session is MODELLED as [20:00, 04:00) and its data starts at 21:00. An hour that later gains a feed needs no new rule.

Two facts every reader needs, and only these:

    inside(ts)        is this instant (unix seconds) inside an overnight session
    trade_date(ts)    the trading day the instant belongs to

⭐ THE TRADING DAY ROLLS AT 20:00, NOT AT MIDNIGHT. An overnight session belongs to the trading day it ENDS in: Sunday
21:00 is Monday's session (exchanges, the tape, clearing and the vendor's own daily bar all date it that way). So an
overnight session exists exactly when the day it ends in is a trading day: none on a Friday or Saturday night, none on
the eve of a holiday, and one on the evening OF a holiday (Monday 21:00 after a Monday holiday is Tuesday's session).
A half day changes nothing here: its late session ends at 17:00 and the overnight session still opens that evening.

The regular and extended sessions are `extended_session` and `session_calendar`; this module adds the third and reads
the same calendar. LIGHT on purpose, like `extended_session`: the calendar and nothing heavier at import.
The rule's cases are one list, `tests/fixtures/overnight_session_cases.json`, written to be read from both languages:
the client's copy of this rule (it arrives with the chart's 24-hour view) must be held to the same file.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

_ET = ZoneInfo("America/New_York")
OPEN_MIN = 20 * 60                         # 20:00 ET: the modelled open, and the hour the trading day rolls
DATA_OPEN_MIN = 21 * 60                    # 21:00 ET: the first minute the consolidated tape carries
CLOSE_MIN = 4 * 60                         # 04:00 ET: the extended session takes over


def _session_day(at: datetime) -> date | None:
    """The trading day whose overnight session holds ET instant `at`, or None when none does."""
    from api.services import session_calendar as _sc
    m = at.hour * 60 + at.minute
    if m >= OPEN_MIN:
        d = at.date() + timedelta(days=1)
    elif m < CLOSE_MIN:
        d = at.date()
    else:
        return None
    return d if _sc.is_trading_day(d) else None


#: UTC hour index -> inside. Both boundaries are whole ET hours and ET's offset from UTC is a whole number of hours,
#: so a UTC hour is wholly inside or wholly outside (the property `extended_session._HOURS` rests on).
_HOURS: dict[int, bool] = {}


def inside(ts) -> bool:
    """`ts` (unix seconds) lies inside an overnight session. One calendar read per UTC hour, ever (cached)."""
    h = int(ts) // 3600
    v = _HOURS.get(h)
    if v is None:
        v = _session_day(datetime.fromtimestamp(h * 3600, _ET)) is not None
        if len(_HOURS) > 400_000:
            _HOURS.clear()
        _HOURS[h] = v
    return v


def on_tape(ts) -> bool:
    """`ts` lies inside an overnight session AND at or after its first tape minute (21:00 ET). The live stream's
    gate: a late print in the 20:00 hour (the consolidated tape is dark until 21:00) forms no live bar, exactly as
    before overnight trading, and every bar a chart draws live is one the tape will also serve as history."""
    if not inside(ts):
        return False
    return datetime.fromtimestamp(int(ts), _ET).hour != OPEN_MIN // 60


def trade_date(ts) -> date:
    """The trading day instant `ts` (unix seconds) belongs to: the day an overnight session ends in for an instant
    inside one, otherwise the instant's own New York calendar date (which may not be a trading day)."""
    at = datetime.fromtimestamp(int(ts), _ET)
    return _session_day(at) or at.date()


def bounds(day: date) -> tuple[int, int] | None:
    """[start, end) in unix seconds of the overnight session that ends in trading day `day` (20:00 the evening
    before to 04:00), or None when `day` is not a trading day."""
    from api.services import session_calendar as _sc
    if not _sc.is_trading_day(day):
        return None
    start = datetime.combine(day - timedelta(days=1), time(OPEN_MIN // 60, 0), tzinfo=_ET)
    end = datetime.combine(day, time(CLOSE_MIN // 60, 0), tzinfo=_ET)
    return int(start.timestamp()), int(end.timestamp())


def recent_days(now_ts, count: int) -> list[date]:
    """The `count` most recent trading days whose overnight session has begun by `now_ts`, oldest first."""
    from api.services import session_calendar as _sc
    out: list[date] = []
    d = datetime.fromtimestamp(int(now_ts), _ET).date() + timedelta(days=1)
    for _ in range(count * 3 + 14):        # weekends and holidays between sessions; bounded
        if len(out) >= count:
            break
        b = bounds(d) if _sc.is_trading_day(d) else None
        if b is not None and b[0] <= int(now_ts):
            out.append(d)
        d -= timedelta(days=1)
    return out[::-1]

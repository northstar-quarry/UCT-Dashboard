"""ET trading-day spine helpers.

Single source of truth for bucketing a stored j2 timestamp onto its ET
trading day and ET hour. Heterogeneous input forms (full UTC ISO, bare
date, naive ISO) are all handled; date-only intent (bare date or exact
UTC midnight) buckets to the literal typed day with a NULL hour.
"""
from __future__ import annotations

from datetime import datetime, time, timedelta, timezone

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover - py3.8 fallback, matches calendar.py
    from backports.zoneinfo import ZoneInfo

from api.services import session_calendar

ET = ZoneInfo("America/New_York")
UTC = timezone.utc


def _parse(iso: str | None) -> datetime | None:
    if not iso:
        return None
    try:
        dt = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt


def _is_date_only(iso: str, dt: datetime) -> bool:
    if "T" not in str(iso):
        return True
    # Date-only manual/CSV entries are normalized to exact UTC midnight (`T00:00:00Z` /
    # `T00:00:00+00:00`, never with a fraction). A server stamp (`datetime.now().isoformat()`)
    # carries microseconds, so one made in the first second of a UTC day (20:00:00.xxx ET) is a
    # real instant on the ET evening before, not a date-only entry (Task 10.7 fix round 1, m-4).
    utc_dt = dt.astimezone(UTC)
    return (utc_dt.hour == 0 and utc_dt.minute == 0 and utc_dt.second == 0
            and utc_dt.microsecond == 0)


def compute_trading_day_et(iso: str | None) -> str | None:
    if iso and "T" not in str(iso):
        try:
            return datetime.fromisoformat(str(iso).strip()).date().isoformat()    # a bare date, or one with its time after a blank
        except (ValueError, TypeError):
            return None
    dt = _parse(iso)
    if dt is None:
        return None
    if _is_date_only(iso, dt):
        return dt.astimezone(UTC).strftime("%Y-%m-%d")
    return dt.astimezone(ET).strftime("%Y-%m-%d")


def not_come_yet(day: str | None) -> bool:
    """Is this day later than tomorrow in New York? Tomorrow itself may be today where the member lives. Until 2027-01-02 a trade could be closed
    on any day, and a slip of the year put its result into a month to come."""
    return bool(day) and day > (datetime.now(ET) + timedelta(days=1)).strftime("%Y-%m-%d")


def compute_hour_et(iso: str | None) -> int | None:
    dt = _parse(iso)
    if dt is None or _is_date_only(iso, dt):
        return None
    return dt.astimezone(ET).hour


def instant(iso: str | None) -> float:
    """The moment a stored stamp names, for ordering (seconds since 1970): stamps carry mixed offsets, so their text is not time order.
    A missing or unreadable one is minus infinity: last under "newest first", as SQL's `julianday` NULL is."""
    dt = _parse(iso)
    return dt.timestamp() if dt is not None else float("-inf")


def day_span(iso: str | None) -> tuple[float, float]:
    """When the New York day of a stamp begins and when it is over (seconds since 1970); minus infinity, both, for one that cannot be read."""
    day = compute_trading_day_et(iso)
    if not day:
        return float("-inf"), float("-inf")
    start = datetime.fromisoformat(day).replace(tzinfo=ET)
    return start.timestamp(), (start + timedelta(days=1)).timestamp()


def place_in_day(iso: str | None, unknown: int) -> tuple[str, int, float]:
    """Where a broker's record stands when trades are built from all of them: its New York day, then its moment. A stamp of the day alone
    names no moment, and stands beside others of that day that do (the look for new fills saw them): `unknown` puts it before them (below
    0) or after them (above 0). Midnight in New York is no moment either: nothing trades then."""
    dt = _parse(iso)
    if dt is None:
        return str(iso or ""), unknown, 0.0
    no_moment = _is_date_only(iso, dt) or f"{dt.astimezone(ET):%H%M%S}" == "000000"
    return compute_trading_day_et(iso) or "", *((unknown, 0.0) if no_moment else (0, dt.timestamp()))


#: Options stop trading at 4:00 PM New York on their last day, those on some index funds at 4:15.
_OPTIONS_SHUT = time(16, 15)


def is_over(last_day: str | None) -> bool:
    """Is an option's last day over? Its trade stays 'open' until the member closes it as expired, or the broker's record does."""
    now, day = datetime.now(ET), str(last_day or "")[:10]
    today = now.date().isoformat()
    return bool(day) and (day < today or (day == today and now.time() >= _OPTIONS_SHUT))


# 09:30 ET, in minutes past ET midnight — the regular-session OPEN.
_OPEN_MINUTES_ET = 9 * 60 + 30


def session_day_et(iso: str | None) -> str | None:
    """The trading session a broker equity reading BELONGS to ('YYYY-MM-DD').

    NOT the same question as `compute_trading_day_et`, which buckets a stored
    timestamp onto its own ET calendar day. A balance sync runs ~03:40 ET,
    before the open, so the equity in that payload is the PREVIOUS session's
    close — filing it under the sync's own date puts Friday's close on
    Saturday and duplicates Thursday's (measured on prod 2026-08-29).

    The threshold is the OPEN, deliberately, not the close. Once a session has
    opened, a reading is that day's (intraday or final) and belongs to it;
    filing a 13:00 ET reading under the previous session would clobber a
    settled close with a live number. Before the open — or on a day without
    one, a weekend or a holiday — the only thing the broker can be reporting is
    the last closed session.

    (Until 2027-01-01 a holiday was a session of its own here. The first sync
    after 9:30 made the last close the PRIOR mark as well, and Today read 0.00
    until the next open.)

    Returns None when `iso` is absent or unparseable — callers must decide,
    never guess (history_backfill rows carry a `backfill:` marker, not a
    timestamp, and must be left where they are).
    """
    dt = _parse(iso)
    if dt is None:
        return None
    et = dt.astimezone(ET)
    day = et.date()
    if session_calendar.is_trading_day(day) and (et.hour * 60 + et.minute) >= _OPEN_MINUTES_ET:
        return day.isoformat()
    while True:
        day -= timedelta(days=1)
        if session_calendar.is_trading_day(day):
            return day.isoformat()

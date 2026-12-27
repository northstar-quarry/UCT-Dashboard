"""The words of a reported bar, for the owner's screen (Release 4, "Report this bar").

The Python twin of app/src/lib/barWords.js: the line the member read above the report's text box is the line
the owner reads in "What was sent" and in "Check this bar".

ONE RULE, TWO IMPLEMENTATIONS. docs/test-data/bar-report-words.json pins both: every row of it is read by
app/src/lib/barWords.test.js and by tests/test_bar_report.py. A change to a word, a rounding or a date form
here is a change to that file and to the twin.

  timeframe  digits are minutes ("5 minute"), hours from 60 up when they divide by 60 ("4 hour"); D, W, M
             with an optional count in front ("Daily", "2 day", "3 week", "6 month")
  price      1 or more (either sign): 2 decimals with thousands commas; 0.01 or more: 4; smaller: 6. Rounded
             half away from zero on the stored double, which is what JavaScript's toFixed does:
             Decimal(float).quantize(..., ROUND_HALF_UP). Never round() and never a float format: both
             round half to even, and 10.125 would read 10.12 here and 10.13 in the browser
  volume     under 1,000 a whole number; then one decimal with K, M or B; the unit steps up at 999,950 and
             at 999,950,000. The division is done on doubles first, as the browser does it
  time       New York time through the platform's zone data (zoneinfo). Never a hand-built offset
  bar end    when a bar's period ends (bar_end): minutes and hours at start plus the timeframe; days at 20:15
             New York time on the bar's date; weeks at 20:15 on the first Friday on or after it; months at
             20:15 on the last weekday of its month. Weekends are skipped, market holidays are NOT known here

Pure: no database, no network, no clock but the `now` it is given (seconds since 1970; the clock when None).
Every function takes the bar AS STORED (report_context.clean_bar) and none of them raises on another shape.
"""
from __future__ import annotations

import math
import re
import time
from datetime import date, datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Context, Decimal
from typing import Any
from zoneinfo import ZoneInfo

NEW_YORK = "America/New_York"
LEAD = "Bar: "
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
END_OF_DAY = (20, 15)                    # New York time: when a dated bar (days, weeks, months) is finished

_MINUTES = re.compile(r"\d+", re.ASCII)
_DATE_UNIT = re.compile(r"(\d*)([DWM])", re.ASCII)
_UTC_SECOND = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z", re.ASCII)
_DATE_LEAD = re.compile(r"(\d{4})-(\d{2})-(\d{2})", re.ASCII)
_UNIT_OF_LETTER = {"D": "days", "W": "weeks", "M": "months"}
_ROUNDING = Context(prec=60, rounding=ROUND_HALF_UP)


def _finite(n: Any) -> bool:
    if isinstance(n, bool) or not isinstance(n, (int, float)):
        return False
    try:
        return math.isfinite(n)
    except OverflowError:                # an int too large to be a double
        return False


def unit_of(tf: Any):
    """A code's unit and count, ("minutes", 5), ("hours", 4), ("days", 1), ("weeks", 3), ("months", 6), or None
    for anything else. The same reading as the chart's parseTf."""
    s = "" if tf is None else str(tf)
    if _MINUTES.fullmatch(s):
        m = int(s)
        return ("hours", m // 60) if m >= 60 and m % 60 == 0 else ("minutes", m)
    mm = _DATE_UNIT.fullmatch(s)
    if not mm:
        return None
    return _UNIT_OF_LETTER[mm.group(2)], int(mm.group(1)) if mm.group(1) else 1


def is_intraday(tf: Any) -> bool:
    """True for a code of digits only: its bars start at a time of day, and `start` is UTC to the second."""
    unit = unit_of(tf)
    return bool(unit) and unit[0] in ("minutes", "hours")


def tf_words(tf: Any) -> str:
    """'5' is "5 minute", '240' "4 hour", 'D' "Daily", '2D' "2 day", '3W' "3 week", '6M' "6 month"."""
    unit = unit_of(tf)
    if not unit:
        return "" if tf is None else str(tf)
    name, count = unit
    if name == "minutes":
        return f"{count} minute"
    if name == "hours":
        return f"{count} hour"
    single, many = {"days": ("Daily", "day"), "weeks": ("Weekly", "week"), "months": ("Monthly", "month")}[name]
    return single if count == 1 else f"{count} {many}"


def start_seconds(start: Any) -> int | None:
    """An intraday bar's start ("2026-12-22T15:30:00Z") as seconds since 1970, or None when it is not that form
    or not a real moment."""
    m = _UTC_SECOND.fullmatch(start) if isinstance(start, str) else None
    if not m:
        return None
    try:
        return int(datetime(*(int(part) for part in m.groups()), tzinfo=timezone.utc).timestamp())
    except (ValueError, OverflowError):
        return None


def bar_end(bar: Any) -> int | None:
    """When the bar's period ends, as seconds since 1970, or None for a bar it cannot read. From the bar's own
    start and timeframe, in New York time, never from a local clock:
      minutes, hours   the start plus the timeframe
      days             20:15 on the bar's date (a counted bar: on its last weekday, the bar's date being the first)
      weeks            20:15 on the first Friday on or after the bar's date (a counted bar: that many weeks on)
      months           20:15 on the last weekday of the bar's month (a counted bar: of its last month)
    Weekends are skipped. Market holidays are not known here: a week whose Friday is a holiday ends, by this
    rule, a day later than the market's. The twin is barEnd in app/src/lib/barWords.js; the fixture pins both."""
    bar = bar if isinstance(bar, dict) else {}
    unit, start = unit_of(bar.get("tf")), bar.get("start")
    if not unit or unit[1] < 1 or not isinstance(start, str):
        return None
    name, count = unit
    if name in ("minutes", "hours"):
        seconds = start_seconds(start)
        return None if seconds is None else seconds + count * (3600 if name == "hours" else 60)
    d = _DATE_LEAD.fullmatch(start)
    try:
        day = date(int(d.group(1)), int(d.group(2)), int(d.group(3)))
        if name == "days":
            weeks, left = divmod(count - 1, 5)
            day += timedelta(days=7 * weeks)
            while left > 0:
                day += timedelta(days=1)
                left -= 1 if day.weekday() < 5 else 0
        elif name == "weeks":
            day += timedelta(days=(4 - day.weekday()) % 7 + 7 * (count - 1))
        else:
            months = day.year * 12 + (day.month - 1) + count                 # the month after the bar's last one
            day = date(months // 12, months % 12 + 1, 1) - timedelta(days=1)
            while day.weekday() > 4:
                day -= timedelta(days=1)
        hour, minute = END_OF_DAY
        return int(datetime(day.year, day.month, day.day, hour, minute, tzinfo=ZoneInfo(NEW_YORK)).timestamp())
    except (AttributeError, ValueError, OverflowError):                       # not a date, or past any calendar
        return None


def _new_york(seconds: float):
    try:
        return datetime.fromtimestamp(seconds, ZoneInfo(NEW_YORK))
    except Exception:  # noqa: BLE001 -- no zone data, or a moment the platform cannot place: the caller says so
        return None


def when_words(bar: Any, now: float | None = None) -> str:
    """When the bar started, as the member read it. Intraday: "Dec 22 10:30 ET", New York time on a 24-hour
    clock, with the year only when it is not this year in New York ("Dec 22, 2025 10:30 ET"). Days and weeks:
    "Dec 22, 2026". Months: "Dec 2026". A start it cannot read is returned as it came."""
    bar = bar if isinstance(bar, dict) else {}
    start = "" if bar.get("start") is None else str(bar.get("start"))
    unit = unit_of(bar.get("tf"))
    if unit and unit[0] in ("minutes", "hours"):
        seconds = start_seconds(start)
        at = _new_york(seconds) if seconds is not None else None
        if at is None:
            return start
        today = _new_york(time.time() if now is None else now)
        year = "" if today is not None and today.year == at.year else f", {at.year}"
        return f"{MONTHS[at.month - 1]} {at.day}{year} {at.hour:02d}:{at.minute:02d} ET"
    d = _DATE_LEAD.match(start)
    if not d or not 1 <= int(d.group(2)) <= 12:
        return start
    month = MONTHS[int(d.group(2)) - 1]
    if unit and unit[0] == "months":
        return f"{month} {d.group(1)}"
    return f"{month} {int(d.group(3))}, {d.group(1)}"


def _fixed(n: float, places: int) -> str:
    """JavaScript's n.toFixed(places): the stored double, rounded half away from zero."""
    value = float(n)
    if value == 0:
        value = 0.0                                  # toFixed writes negative zero without its sign
    return str(Decimal(value).quantize(Decimal(1).scaleb(-places), context=_ROUNDING))


def price_step(n: Any) -> float:
    """One unit of the last decimal `price` prints for a number this size: 0.01, 0.0001 or 0.000001."""
    size = abs(n) if _finite(n) else 1
    return 0.01 if size >= 1 else 0.0001 if size >= 0.01 else 0.000001


def price(n: Any) -> str:
    """A price as the member read it: "1,234.50", "0.5231", "0.004512". "" for anything that is not a number."""
    if not _finite(n):
        return ""
    try:
        if abs(n) < 1:
            return _fixed(n, 4 if abs(n) >= 0.01 else 6)
        whole, cents = _fixed(n, 2).split(".")
        sign, digits = ("-", whole[1:]) if whole.startswith("-") else ("", whole)
        return f"{sign}{int(digits):,}.{cents}"
    except Exception:  # noqa: BLE001 -- a number past what a price can be: no words for it
        return ""


def volume(n: Any) -> str:
    """A volume as the member read it: "950", "1.2K", "48.3M", "2.5B". "" for anything that is not a count."""
    if not _finite(n) or n < 0:
        return ""
    try:
        if n < 1000:
            return _fixed(n, 0)
        if n < 999950:
            return _fixed(n / 1e3, 1) + "K"
        if n < 999950000:
            return _fixed(n / 1e6, 1) + "M"
        return _fixed(n / 1e9, 1) + "B"
    except Exception:  # noqa: BLE001
        return ""


def values_line(bar: Any) -> str:
    """"Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M". A line or area chart draws the close
    only ("Close 134.55, Volume 48.3M"), and the volume is left out when the chart had none for the bar. "" for
    a bar with no close."""
    bar = bar if isinstance(bar, dict) else {}
    if not _finite(bar.get("c")):
        return ""
    if all(_finite(bar.get(k)) for k in ("o", "h", "l")):
        said = [f"Open {price(bar['o'])}", f"High {price(bar['h'])}", f"Low {price(bar['l'])}", f"Close {price(bar['c'])}"]
    else:
        said = [f"Close {price(bar['c'])}"]
    if _finite(bar.get("vol")) and bar["vol"] >= 0:
        said.append(f"Volume {volume(bar['vol'])}")
    return ", ".join(said)


def caption(bar: Any, now: float | None = None) -> str:
    """Which bar: "NVDA, 5 minute, Dec 22 10:30 ET"."""
    bar = bar if isinstance(bar, dict) else {}
    sym = "" if bar.get("sym") is None else str(bar.get("sym"))
    return f"{sym}, {tf_words(bar.get('tf'))}, {when_words(bar, now)}"


def sentence(bar: Any, now: float | None = None) -> str:
    """The line the member read above the text box:
    "Bar: NVDA, 5 minute, Dec 22 10:30 ET. Open 134.20, High 134.80, Low 133.90, Close 134.55, Volume 1.2M."
    "" for a bar with no close."""
    values = values_line(bar)
    return f"{LEAD}{caption(bar, now)}. {values}." if values else ""

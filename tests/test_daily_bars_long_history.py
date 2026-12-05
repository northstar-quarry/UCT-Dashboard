"""A HISTORY OLDER THAN FORTY YEARS REACHES TODAY (2026-12-04, capability matrix value oracle).

`/api/econ/bars/ECON:USPRIME?tf=D&bars=1499` served 1981-04-29..1995-09-07: `fred_series.daily_bars` walked at most
40 * 366 days from the first value (1955-08-09), and the newest-1,499 window was then taken from what was left. Every
Treasury yield stopped in 2017 or 2021. The same cap stood in `member_series.daily_bars`.
"""
from __future__ import annotations

from datetime import date, timedelta

from api.services import fred_series, member_series

TODAY = date(2026, 12, 4)


def daily_points(first: date, last: date):
    out, d = [], first
    while d <= last:
        if d.weekday() < 5:
            out.append((d.isoformat(), 5.0 + (d.toordinal() % 7)))
        d += timedelta(days=1)
    return out


def test_THE_CASE_a_series_from_1955_reaches_this_week():
    bars = fred_series.daily_bars(daily_points(date(1955, 8, 9), date(2026, 12, 3)), 1, TODAY)
    assert bars and str(bars[-1]["t"]) >= "2026-12-01", bars[-1]


def test_THE_CASE_a_member_series_from_1955_reaches_this_week():
    bars = member_series.daily_bars(daily_points(date(1955, 8, 9), date(2026, 12, 3)), 1, through=TODAY)
    assert bars and str(bars[-1]["t"]) >= "2026-12-01", bars[-1]


def test_CONTROL_a_short_history_is_unchanged():
    bars = fred_series.daily_bars(daily_points(date(2020, 1, 2), date(2026, 12, 3)), 1, TODAY)
    assert str(bars[0]["t"]) <= "2020-01-03" and str(bars[-1]["t"]) >= "2026-12-01"

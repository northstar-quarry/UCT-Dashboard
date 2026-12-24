"""(2026-12-12) WHAT A DAILY BAR'S DATE IS, the Python lane (formulas in alerts and scans, the runtime's wire times) and the
sources. A cash index's daily, weekly and monthly bars are keyed by the MIDNIGHT UTC of their date; every other source's by
the ISO date. ``indicator_compute.bar_date_key`` is the one rule; the JS twin's rail is ``dailyBarDate.test.js``.

Run ONLY this file:  python -m pytest tests/test_daily_bar_date.py -q
"""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api import index_bars
from api.services import ast_interpret, indicator_compute as ic


def midnight(d: dt.date) -> int:
    return int(dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc).timestamp())


def weekdays(start: dt.date, n: int) -> list:
    out, d = [], start
    while len(out) < n:
        if d.weekday() < 5:
            out.append(d)
        d += dt.timedelta(days=1)
    return out


DAYS = weekdays(dt.date(2024, 12, 23), 300)
bar = lambda t, i: {"t": t, "o": 100.0 + i, "h": 102.0 + i, "l": 99.0 + i, "c": 101.0 + i, "v": 1000.0 + i}  # noqa: E731
SPX = [bar(midnight(d), i) for i, d in enumerate(DAYS)]
STOCK = [bar(d.isoformat(), i) for i, d in enumerate(DAYS)]
S = lambda n: {"type": "series", "name": n}  # noqa: E731


def run(name, bars):
    return ast_interpret.interpret(S(name), bars, {}, None, None, {"tf": "D"})


def test_friday_is_friday_and_the_year_turns_on_its_first_bar():
    dow, year, hour = run("dayofweek", SPX), run("year", SPX), run("hour", SPX)
    assert dow[DAYS.index(dt.date(2025, 1, 3))] == 6          # Pine's: 1 = Sunday
    assert [year[DAYS.index(dt.date(2024, 12, 31))], year[DAYS.index(dt.date(2025, 1, 1))]] == [2024, 2025]
    assert set(hour) == {9}


@pytest.mark.parametrize("name", ["year", "month", "dayofmonth", "dayofweek", "hour", "minute", "time"])
def test_every_date_field_is_what_the_same_dates_give_a_stock(name):
    assert list(run(name, SPX)) == list(run(name, STOCK))


@pytest.mark.parametrize("tf", ["D", "W", "M"])
def test_the_open_is_the_stocks_open(tf):
    for d in DAYS:
        assert ic.bar_open_instant(midnight(d), tf) == ic.bar_open_instant(d.isoformat(), tf) is not None


def test_before_1990_too_and_nothing_else_is_a_date():
    assert ic.bar_date_key(midnight(dt.date(1987, 10, 19)), "D") == "1987-10-19"
    evening = midnight(dt.date(2025, 1, 4))                    # 19:00 New York on an intraday chart
    assert ic.bar_date_key(evening, "60") is None and ic.bar_open_instant(evening, "60") == evening
    for hours in (14.5, 22):
        t = midnight(dt.date(2025, 1, 3)) + hours * 3600
        assert ic.bar_open_instant(t, "D") == t
    assert ic.bar_date_key(True, "D") is None and ic.bar_date_key(math.nan, "D") is None


def test_the_stores_own_key_is_the_date_it_spells():
    """(2026-12-23) a ``YYYYMMDD`` int: what an alert and the nightly scan are handed. It read as no date at all, so every
    calendar read was blank there and a comparison with it answered 0."""
    d = dt.date(1950, 1, 1)
    while d.year < 2050:
        n = d.year * 10000 + d.month * 100 + d.day
        for tf in ("D", "W", "M"):
            assert ic.bar_date_key(n, tf) == d.isoformat()
            assert ic.bar_open_instant(n, tf) == ic.bar_open_instant(d.isoformat(), tf) is not None
        assert ic.bar_date_key(n, "60") is None
        d += dt.timedelta(days=1)
    for n in (20250230, 20251301, 20250100, 19000100, 20250115.5, 1, 99999999):
        assert ic.bar_date_key(n, "D") is None, n
    every = [bar(int((dt.date(2025, 1, 1) + dt.timedelta(days=i)).strftime("%Y%m%d")), i) for i in range(30)]
    assert ic.keeps_midnight_instants(every, "D") is False
    # read as seconds, 2014 to 2021 is one Saturday of 1970 and 2022 to 2030 its Sunday: a long history looked round the clock
    years = [bar(int(f"{y}0601"), y) for y in range(2014, 2027)]
    assert ic.keeps_midnight_instants(years, "D") is False
    assert list(run("dayofmonth", every)) == [i + 1 for i in range(30)]


def test_a_market_that_trades_every_day_keeps_its_midnight_open():
    btc = [bar(midnight(dt.date(2025, 1, 1)) + i * 86400, i) for i in range(30)]
    assert list(run("time", btc)) == [b["t"] for b in btc]


def test_one_stray_weekend_row_never_speaks_for_a_series():
    sat = midnight(dt.date(2025, 4, 26))                       # RUT's history holds this row, a flat copy of Friday's
    rut = sorted(SPX + [bar(sat, 999)], key=lambda b: b["t"])
    at = {b["t"]: i for i, b in enumerate(rut)}
    dow = run("dayofweek", rut)
    assert [dow[at[sat - 86400]], dow[at[sat + 2 * 86400]]] == [6, 2]
    whole = sorted(rut + [bar(sat + 86400, 998)], key=lambda b: b["t"])
    assert not ic.keeps_midnight_instants(rut, "D") and not ic.keeps_midnight_instants(whole, "D")
    btc = [bar(midnight(dt.date(2025, 1, 1)) + i * 86400, i) for i in range(60) if i % 9 != 3]
    assert ic.keeps_midnight_instants(btc, "D")


def test_it_is_the_date_the_weekly_and_monthly_keying_reads():
    assert [ic.bar_date_key(b["t"], "D") for b in SPX] == ast_interpret._bar_days(SPX)


def test_the_index_source_keys_a_day_by_the_midnight_this_rule_reads(monkeypatch):
    """THE SOURCE HALF: if `index_bars` ever keys a daily bar another way, this is the rule that must move with it."""
    for d in DAYS[:20]:
        assert ic.bar_date_key(index_bars._utc_midnight(d), "D") == d.isoformat()

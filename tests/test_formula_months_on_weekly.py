"""⭐⭐ (2026-12-22) A FORMULA'S MONTH (``tf(x, 'M')``) ON A WEEKLY RUN IS THE CALENDAR MONTH, computed on the days inside each
week (``formulaMonthsOnWeekly.test.js``, the chart's twin): the engine, a weekly alert, and the build check's supply."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import alert_daily_supply as ads
from api.services import alert_user_series as aus
from api.services import door_self_verify as dsv
from api.services.ast_interpret import interpret

CLOSED = {"2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26"}
_FROM, _TO = dt.date(2026, 3, 30), dt.date(2026, 12, 9)
DAYS = [d.isoformat() for d in (_FROM + dt.timedelta(days=i) for i in range((_TO - _FROM).days + 1))
        if d.weekday() < 5 and d.isoformat() not in CLOSED]
FOLD = {"open": lambda m: m[0]["o"], "high": lambda m: max(b["h"] for b in m), "low": lambda m: min(b["l"] for b in m),
        "close": lambda m: m[-1]["c"], "volume": lambda m: sum(b["v"] for b in m)}


def daily(base):
    return [{"t": t, "o": base + j, "h": base + 3 + j * 7 % 31, "l": base - 2 - j * 5 % 23, "c": base + 1 + j * 1.25, "v": 5000 + j}
            for j, t in enumerate(DAYS)]


DAILY, SPY = daily(100), daily(400)


def monday(t):
    d = dt.date.fromisoformat(t)
    return (d - dt.timedelta(days=d.weekday())).isoformat()


def weekly(rows=DAILY, stamp=-1):
    weeks = {}
    for b in rows:
        weeks.setdefault(monday(b["t"]), []).append(b)
    return [{"t": w[stamp]["t"], "o": w[0]["o"], "h": max(b["h"] for b in w), "l": min(b["l"] for b in w), "c": w[-1]["c"],
             "v": sum(b["v"] for b in w)} for w in weeks.values()]


def last_day(t):
    return [d for d in DAYS if monday(d) == monday(t)][-1]


def by_hand(rows, day, src="close", k=0):
    months = sorted({b["t"][:7] for b in rows if b["t"][:7] < day[:7]})
    return FOLD[src]([b for b in rows if b["t"][:7] == months[-1 - k]]) if len(months) > k else None


def ser(name):
    return {"type": "series", "name": name}


def month(x):
    return {"type": "tf", "value": "M", "args": [x]}


CLOSE = month(ser("close"))
ABOVE = {"type": "op", "name": ">", "args": [ser("close"), CLOSE]}


def on_days(tree, rows, days=DAILY, **symbols):
    return interpret(tree, rows, opts={"tf": "W", "monthDays": {"bars": days, "symbols": symbols},
                                       **({"symbols": {t: weekly(s) for t, s in symbols.items()}} if symbols else {})})


@pytest.mark.parametrize("stamp", [-1, 0])
def test_THE_CASE_every_field_is_the_calendar_months(stamp):
    rows, read = weekly(stamp=stamp), 0
    for src in FOLD:
        day = interpret(month(ser(src)), DAILY, opts={"tf": "D"})
        for b, v in zip(rows, on_days(month(ser(src)), rows)):
            assert v == day[DAYS.index(last_day(b["t"]))], (b["t"], src)
            if v is not None:
                read += 1
                assert v == by_hand(DAILY, last_day(b["t"]), src), (b["t"], src)
    assert read > 140


def test_NO_DAYS_groups_the_weeks_and_LATER_DAYS_leave_older_weeks_blank():
    rows = weekly()
    at = [b["t"] for b in rows].index("2026-07-10")
    june = next(b["c"] for b in rows if b["t"] == "2026-06-26")
    for days in ([], None):
        assert on_days(CLOSE, rows, days)[at] == june != by_hand(DAILY, "2026-07-10")
    late = [b for b in DAILY if b["t"] >= "2026-07-06"]
    for tree in (CLOSE, ABOVE):
        assert all(v is None for b, v in zip(rows, on_days(tree, rows, late)) if b["t"] < "2026-08-03")
    assert on_days(CLOSE, rows, late)[-1] == by_hand(late, last_day(rows[-1]["t"])) and on_days(ABOVE, rows, late)[-1] == 1


def test_another_symbols_month_is_from_its_own_days():
    rows = weekly()
    got = on_days({"type": "sym", "value": "SPY", "args": [CLOSE]}, rows, SPY=SPY)
    assert [v for v in got if v is not None] == [by_hand(SPY, last_day(b["t"])) for b, v in zip(rows, got) if v is not None]
    assert sum(v is not None for v in got) > 25


@pytest.fixture()
def store(monkeypatch):
    held = {"rows": {"XOM": DAILY, "SPY": SPY}, "asked": "2026-12-10"}
    monkeypatch.setattr(ads, "_today", lambda: "2026-12-10")
    monkeypatch.setattr(ads, "daily_rows", lambda ticker, depth: [dict(r) for r in held["rows"].get(ticker, [])])
    monkeypatch.setattr(ads, "asked_on", lambda ticker: held["asked"])
    monkeypatch.setattr(aus, "_symbol_bars", lambda t, tf, want: weekly(held["rows"].get(t, [])))
    return held


def armed(tree):
    definition = {"id": "u_m", "name": "Months", "plots": [{"key": "v", "type": "line"}], "compute": {"kind": "ast", "ast": tree}}
    return aus._make_value_fn("u_m", "v", definition)


@pytest.mark.parametrize("tree,rows_of", [(CLOSE, DAILY), ({"type": "sym", "value": "SPY", "args": [CLOSE]}, SPY)])
def test_A_WEEKLY_ALERT_READS_WHAT_THE_CHART_DRAWS(store, tree, rows_of):
    fn, rows = armed(tree), weekly()
    got = aus.call_series(fn.column, rows, {}, tf="W", sym="XOM")
    at = [b["t"] for b in rows].index("2026-07-10")
    assert got[at] == by_hand(rows_of, "2026-07-10") and fn.withheld(rows, {}, "W", "XOM") is None
    assert fn.reads_months == (() if tree is CLOSE else ("SPY",))


def test_AN_UNCONFIRMED_WEEK_IS_NO_VALUE_and_is_said(store):
    store["rows"]["XOM"], store["asked"] = [b for b in DAILY if b["t"] < "2026-12-03"], "2026-12-03"
    fn, rows = armed(CLOSE), weekly()
    assert set(aus.call_series(fn.column, rows, {}, tf="W", sym="XOM")) == {None}
    assert "not yet confirmed" in fn.withheld(rows, {}, "W", "XOM")


def test_a_formula_with_no_month_and_an_alert_on_days_are_called_as_before(store):
    assert armed(ser("close")).reads_months is None
    fn = armed(CLOSE)
    assert aus.call_series(fn.column, DAILY, {}, tf="D", sym="XOM") == interpret(CLOSE, DAILY, opts={"tf": "D"})


def test_THE_BUILD_CHECK_reads_the_days_of_every_week_it_checks(monkeypatch):
    asked = []
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: asked.append((sym, tf, cap)) or list(DAILY))
    got = dsv.daily_supply(None, "XOM", ["XOM"], weekly(), "W")
    assert asked == [("XOM", "D", 2660)] and len(got["dailyBars"]["XOM"]) == len(DAILY)

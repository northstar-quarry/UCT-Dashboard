"""⭐⭐ (2026-12-22, found with set x X051) A MONTHLY READ ON A WEEKLY RUN IS THE CALENDAR MONTH, computed on the days inside each
week (``jsLaneMonthsOnWeekly.test.js``, the chart's twin). The door's own check and a weekly alert hand it the days
(``test_alert_days_inside.py``); where none are held it groups the weeks on every bar and its diagnostics say so."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import alert_user_series as aus
from api.services import ast_interpret
from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

CLOSED = {"2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26"}
_FROM, _TO = dt.date(2026, 3, 30), dt.date(2026, 12, 9)
DAYS = [d.isoformat() for d in (_FROM + dt.timedelta(days=i) for i in range((_TO - _FROM).days + 1))
        if d.weekday() < 5 and d.isoformat() not in CLOSED]
DAILY = [{"t": t, "o": 100 + j, "h": 103 + j * 7 % 31, "l": 98 - j * 5 % 23, "c": 101 + j * 1.25, "v": 5000 + j}
         for j, t in enumerate(DAYS)]
FOLD = {"open": lambda m: m[0]["o"], "high": lambda m: max(b["h"] for b in m), "low": lambda m: min(b["l"] for b in m),
        "close": lambda m: m[-1]["c"], "volume": lambda m: sum(b["v"] for b in m)}


def monday(t):
    d = dt.date.fromisoformat(t)
    return (d - dt.timedelta(days=d.weekday())).isoformat()


def weekly(stamp=-1):
    weeks = {}
    for b in DAILY:
        weeks.setdefault(monday(b["t"]), []).append(b)
    return [{"t": w[stamp]["t"], "o": w[0]["o"], "h": max(b["h"] for b in w), "l": min(b["l"] for b in w), "c": w[-1]["c"],
             "v": sum(b["v"] for b in w)} for w in weeks.values()]


def by_hand(day, src, k=0):
    months = sorted({b["t"][:7] for b in DAILY if b["t"][:7] < day[:7]})
    return FOLD[src]([b for b in DAILY if b["t"][:7] == months[-1 - k]]) if len(months) > k else None


def last_day(t):
    return [d for d in DAYS if monday(d) == monday(t)][-1]


SRC = """indicator({ name: 'Months', timeframes: ['M'], outputs: { c: { type: 'line' }, h: { type: 'line' }, two: { type: 'line' }, t0: { type: 'line' } },
  compute(bar) { return { c: bar.tf('M', 'close'), h: bar.tf('M', 'high'), two: bar.tf('M', 'close', 2), t0: bar.tf('M', 'time') } } })"""


@pytest.mark.parametrize("stamp", [-1, 0])
def test_THE_CASE_every_field_is_the_calendar_months(stamp):
    rows, read = weekly(stamp), 0
    daily = {(src, k): ast_interpret.interpret(ssl.read_tree("", "M", src, k), DAILY, opts={"tf": "D"}) for src in FOLD for k in (0, 2)}
    for src in FOLD:
        for k in (0, 2):
            for b, v in zip(rows, ssl.months_on_weeks(DAILY, rows)(src, k)):
                if v is not None:
                    read += 1
                    assert v == by_hand(last_day(b["t"]), src, k), (b["t"], src, k)
                    assert v == daily[src, k][DAYS.index(last_day(b["t"]))]
    assert read > 200


def test_the_start_of_the_month_and_a_week_whose_days_are_not_held():
    rows = weekly()
    starts = ssl.months_on_weeks(DAILY, rows)("close", 0, True)
    at = [b["t"] for b in rows].index("2026-07-10")
    assert starts[at] == dt.datetime(2026, 6, 1, tzinfo=dt.timezone.utc).timestamp() * 1000
    later = ssl.months_on_weeks([d for d in DAILY if d["t"] >= "2026-07-06"], rows)("close")
    assert all(v is None for b, v in zip(rows, later) if b["t"] < "2026-07-06") and later[-1] == by_hand(last_day(rows[-1]["t"]), "close")


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_DOORS_CHECK_RUNS_IT_ON_THE_DAYS(monkeypatch):
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(DAILY) if tf == "D" else [])
    rows = weekly()
    out = ssl.run(SRC, rows, **dsv.js_supply(SRC, "XOM", "W")(rows))["columns"]
    at = [b["t"] for b in rows].index("2026-07-10")
    assert (out["c"][at], out["h"][at], out["two"][at]) == tuple(by_hand("2026-07-10", s, k) for s, k in (("close", 0), ("high", 0), ("close", 2)))


def _alert(tf, rows):
    definition = {"id": "u_m", "compute": {"kind": "script", "source": SRC, "timeframes": ["M"]}}
    supply = aus._script_reads_supply(definition, aus._script_read_fns("u_m", definition), rows, tf, "XOM")
    return supply["read"]("|M|close")["v"], supply["notes"]


@pytest.fixture()
def no_days(monkeypatch):
    from api.services import alert_daily_supply
    monkeypatch.setattr(alert_daily_supply, "daily_rows", lambda ticker, depth: [])


def test_AN_ALERT_WITHOUT_THE_DAYS_keeps_its_weeks_on_every_bar_and_says_so(no_days):
    rows = weekly()
    got, notes = _alert("W", rows)
    at = [b["t"] for b in rows].index("2026-07-10")
    assert got[at] == next(b["c"] for b in rows if b["t"] == "2026-06-26") != by_hand("2026-07-10", "close")
    assert len(notes) == 1 and "XOM" in notes[0] and "whole weeks" in notes[0]
    assert _alert("D", DAILY)[1] == []          # a daily run is already the calendar month: nothing to say


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_the_alerts_diagnostics_carry_it(no_days):
    definition = {"id": "u_m", "name": "Months", "plots": [{"key": "c", "type": "line"}],
                  "compute": {"kind": "script", "source": SRC, "timeframes": ["M"]}}
    _fns, note = aus._admit_script_definition({}, "u_m", definition, weekly(), {}, tf="W", sym="XOM")
    assert "whole weeks" in note
    _fns, note = aus._admit_script_definition({}, "u_m", definition, DAILY, {}, tf="D", sym="XOM")
    assert "whole weeks" not in (note or "")


def test_a_monthly_run_asked_for_a_week_refuses_it_by_name():
    from api.services import script_js_conversation as sjc
    rows = [{"t": t, "o": 1, "h": 2, "l": 1, "c": 1 + i, "v": 1} for i, t in enumerate(("2026-08-31", "2026-09-30", "2026-10-30"))]
    src = SRC.replace("'M'", "'W'")
    definition = {"id": "u_w", "compute": {"kind": "script", "source": src, "timeframes": ["W"]}}
    got = aus._script_reads_supply(definition, aus._script_read_fns("u_w", definition), rows, "M", "XOM")["read"]("|W|close")
    assert "'W' is not above 'M'" in got["message"]
    assert "timeframes lists W, which is below this chart's own timeframe (M)" in sjc.timeframe_problem(src, {"tf": "M"})


def test_a_field_is_computed_once_however_many_months_back_are_read(monkeypatch):
    calls, real = [], ast_interpret.interpret
    monkeypatch.setattr(ast_interpret, "interpret", lambda *a, **k: (calls.append(1) if (k.get("opts") or {}).get("tf") == "D" else None) or real(*a, **k))
    read = ssl.months_on_weeks(DAILY, weekly())
    assert [read("close", k)[-1] for k in range(3)] == [by_hand(DAYS[-1], "close", k) for k in range(3)] and len(calls) == 1


def test_a_vwap_from_the_start_of_the_year_declares_the_days_it_needs():
    """(2027-01-01, multi_part-013) a 5 minute chart does not reach back to January: the days before it are daily bars"""
    from api.services import script_js_conversation as js
    src = "indicator({ outputs: { y: {} }, compute(bar) { return { y: bar.ta.%s } } })"
    for call in ("vwap('hlc3', 'Y')", 'vwap("close","Q")', "vwapBands('hlc3', 'M', 2).upper"):
        assert "timeframes: ['D']" in js.with_listed_reads(src % call), call
    for call in ("vwap('hlc3', 'D')", "vwap('hlc3', 'W')", "vwap()", "avwap(3)", "vwap('hlc3', 'RTH')"):
        assert js.with_listed_reads(src % call) == src % call, call
    listed = (src % "vwap('hlc3', 'Y')").replace("outputs", "timeframes: ['W'], outputs")
    assert "timeframes: ['W', 'D']" in js.with_listed_reads(listed)

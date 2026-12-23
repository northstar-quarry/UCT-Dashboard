"""(2026-12-23) An alert on a formula that reads the chart's clock, calendar or timeframe answers what the chart answers.

The alert lane is handed the store's bars: a daily one keyed by a ``YYYYMMDD`` int, and it did not say which timeframe they
are. So ``dayofweek`` was blank on every daily bar, ``hour`` and ``timeframe.isdaily`` too, and a comparison with a blank
answers 0: "not a Friday" fired on Fridays, "a Friday" never. Each is measured here through the lane's own functions, against
the same dates as the chart holds them.
"""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import alert_user_series as aus
from api.services import ast_interpret as ai

DEF_ID = "u_c10c10c10c10"


def s(name):
    return {"type": "series", "name": name}


def num(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def doc(tree) -> dict:
    return {"meta": {}, "compute": {"kind": "ast", "ast": tree}, "plots": [{"key": "value"}]}


def days(n=60, text=False) -> list:
    """`n` weekdays from Mon 2026-01-05, keyed as the store keys them (or as the chart does)."""
    day, out = dt.date(2026, 1, 5), []
    while len(out) < n:
        if day.weekday() < 5:
            c = 100.0 + len(out) % 9
            out.append({"t": day.isoformat() if text else int(day.strftime("%Y%m%d")), "o": c, "h": c + 1, "l": c - 1, "c": c,
                        "v": 1000.0})
        day += dt.timedelta(days=1)
    return out


NOT_FRIDAY = op("!", op("==", s("dayofweek"), num(6)))
TREES = {
    "day of the week": s("dayofweek"), "not a Friday": NOT_FRIDAY, "month": op(">=", s("month"), num(1)), "hour": s("hour"),
    "time": s("time"), "a daily chart": s("isdaily"), "close in January": op("?:", op("==", s("month"), num(1)), s("close"), num(0)),
}


@pytest.mark.parametrize("name", sorted(TREES))
def test_a_daily_alert_answers_what_the_daily_chart_does(name):
    fn = aus._make_value_fn(DEF_ID, "value", doc(TREES[name]))
    assert fn.reads_clock is True
    got = aus.call_series(fn.column, days(), {}, tf="D", sym="SPY")
    assert got == ai.interpret(TREES[name], days(text=True), {}, opts={"tf": "D"})
    assert all(v is not None for v in got)
    assert aus.call_series(fn, days(), {}, tf="D", sym="SPY") == got[-1]
    assert fn.withheld(days(), {}, "D", "SPY") is None


def test_todays_session_high_is_read_on_a_daily_alert():
    high = {"type": "call", "name": "sessionHigh", "args": []}
    fn, rows = aus._make_value_fn(DEF_ID, "value", doc(high)), days(1000)
    assert fn.reads_clock is True
    assert aus.call_series(fn, rows, {}, tf="D", sym="SPY") == rows[-1]["h"]


def test_not_a_friday_is_no_on_fridays():
    got = aus.call_series(aus._make_value_fn(DEF_ID, "value", doc(NOT_FRIDAY)).column, days(10), {}, tf="D", sym="SPY")
    assert got == [1.0, 1.0, 1.0, 1.0, 0.0] * 2


def test_weekly_and_monthly_alerts_read_their_own_dates():
    fn = aus._make_value_fn(DEF_ID, "value", doc(s("month")))
    rows = [dict(b, t=t) for b, t in zip(days(4), (20260202, 20260302, 20260401, 20260501))]
    # a week belongs to the month its first session is in: Mon 2026-03-30, Mon 2026-04-27
    for tf, months in (("W", [2.0, 3.0, 3.0, 4.0]), ("M", [2.0, 3.0, 4.0, 5.0])):
        assert aus.call_series(fn.column, rows, {}, tf=tf, sym="SPY") == months


def test_a_formula_that_reads_no_clock_is_called_as_it_was():
    fn = aus._make_value_fn(DEF_ID, "value", doc(op(">", s("close"), num(100))))
    seen = []

    def spy(bars, params, **kw):
        seen.append(kw)
        return []
    spy.reads_clock = fn.reads_clock
    assert fn.reads_clock is False
    aus.call_series(spy, [], {}, tf="D", sym="SPY")
    spy.reads_clock = True
    aus.call_series(spy, [], {}, tf="D", sym="SPY")
    assert seen == [{}, {"tf": "D"}]


def test_bars_that_hold_no_time_are_refused_by_name_before_the_alert_is_saved():
    blank = [dict(b, t=i + 1) for i, b in enumerate(days())]
    fn = aus._make_value_fn(DEF_ID, "value", doc(op(">=", s("hour"), num(9))))
    code, why = fn.daily_why(blank, {}, "D", "SPY")
    assert code == "time-clock:unreadable" and "this alert's bars" in why
    assert "time-clock:unreadable" in fn.withheld(blank, {}, "D", "SPY")


def test_both_lanes_are_proven_equal_on_the_stores_dates_and_timeframe(monkeypatch):
    """The arm-time proof reads what the plot will: the same bars, the same timeframe."""
    asked = []
    monkeypatch.setattr(aus, "cross_lane_report", lambda tree, bars, inputs=None, opts=None: asked.append(opts)
                        or {"compared": len(bars), "rel_tol": 1e-9})
    aus._gate_cross_lane(doc(NOT_FRIDAY), DEF_ID, days(), "D")
    aus._gate_cross_lane(doc(s("close")), DEF_ID, days(), "D")
    assert asked == [{"tf": "D"}, {}]


def test_the_two_real_lanes_agree_there():
    report = aus.cross_lane_report(op("+", s("dayofweek"), s("month")), days(20), {}, {"tf": "D"})
    assert report["compared"] == 20 and not report.get("differences")


# ═══ the two other server lanes that did not say which timeframe their bars are ═══

def test_a_screen_backtest_reads_the_day_of_the_week():
    from api.routers import screener_backtest as route
    rows = days(200, text=True)
    out = route._run_engine(op("==", s("dayofweek"), num(6)), ["AAA"], start=20260105, end=20261009, horizons=[1],
                            read_bars=lambda sym, want: rows, want=200, to_key=20261009)
    assert out["coverage"]["bars_answered"] == 200
    assert out["signals"] == 40                      # its forty Fridays; it was 0


@pytest.mark.parametrize("label, bars, said", [
    ("1D", days(20), 20),
    ("5m", [dict(b, t=1767623400 + 300 * i) for i, b in enumerate(days(20))], 20),
])
def test_the_rule_record_reads_the_month(label, bars, said, tmp_path, monkeypatch):
    from api.services import definition_record as dr
    from api.services.signature import ledger
    monkeypatch.setenv("SIGNAL_LEDGER_DB_PATH", str(tmp_path / "ledger.db"))
    monkeypatch.setattr(ledger, "_DB_PATH", str(tmp_path / "ledger.db"))
    out = dr.record_pass(1, label, "AAA", ast=op("==", s("month"), num(1)), bars=bars, at=1770000000.0)
    assert out["recorded"] is True and out["evaluated"] == 20 and out["true"] == said

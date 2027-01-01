"""`door_unfed_run`: a build whose reads the self-check cannot supply is still run, and a daily figure is held through the day."""
import datetime as dt
from types import SimpleNamespace as NS

import pytest

from api.services import door_self_verify as dsv
from api.services import door_unfed_run as du
from api.services import script_server_lane as ssl

NY = dsv._ET


def bar(y, m, d, hh=10, mm=0, c=100.0):
    t = int(dt.datetime(y, m, d, hh, mm, tzinfo=NY).timestamp())
    return {"t": t, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1000}


def day(y, m, d):
    return {"t": y * 10000 + m * 100 + d, "o": 1, "h": 2, "l": 0.5, "c": 1, "v": 1}


def test_an_intraday_bar_holds_the_last_finished_day_never_its_own():
    days = [day(2026, 12, 1), day(2026, 12, 2), day(2026, 12, 3)]
    rows = [bar(2026, 12, 1), bar(2026, 12, 2), bar(2026, 12, 2, 15), bar(2026, 12, 4)]
    assert du.place(rows, days, [10.0, 20.0, 30.0]) == [None, 10.0, 10.0, 30.0]


HEAVY = "indicator({data: ['EV-FSO-Q0'], compute(bar) { return {} }})"
CHART = {"sym": "SPY", "tf": "5"}


@pytest.fixture
def chart(monkeypatch):
    ran = []
    monkeypatch.delenv(du.ENV, raising=False)
    monkeypatch.setattr(ssl, "available", lambda: True)
    monkeypatch.setattr(dsv, "read_history", lambda *a: [bar(2026, 12, 2, 10, m % 60) for m in range(40)])

    def refuse(guard):
        def run(source, rows, **kw):
            ran.append(kw)
            if guard:
                raise ssl.ScriptRefused(guard, "stopped")
            return {}
        monkeypatch.setattr(ssl, "run", run)
    return NS(refuse=refuse, ran=ran)


def skipped(why):
    return dsv.Verdict(skipped=why)


@pytest.mark.parametrize("why", ["declares-reads", "supply-missing", "error", "ceiling"])
def test_a_skipped_build_the_chart_stops_is_a_finding_with_its_repair(chart, why):
    chart.refuse(ssl.GUARD_DEADLINE)
    v = du.with_stop(skipped(why), HEAVY, CHART)
    assert v.ran and [f.code for f in v.findings] == ["work-grows"] and v.findings[0].detail == dsv.WORK_GROWS_REPAIR
    assert chart.ran[0]["data_columns"] == {"EV-FSO-Q0": [None] * 40}


def test_a_drawing_cap_is_a_finding_and_a_throw_is_not(chart):
    chart.refuse(dsv.CAP_GUARDS[0])
    assert [f.code for f in du.with_stop(skipped("declares-reads"), HEAVY, CHART).findings] == ["runtime-error"]
    chart.refuse(ssl.GUARD_RUN)                        # it may rest on the value the chart does have
    v = du.with_stop(skipped("declares-reads"), HEAVY, CHART)
    assert not v.ran and v.skipped == "declares-reads" and not v.findings


def test_a_build_that_runs_keeps_its_skip_and_nothing_else_is_run(chart, monkeypatch):
    chart.refuse(None)
    assert du.with_stop(skipped("declares-reads"), HEAVY, CHART).skipped == "declares-reads"
    chart.refuse(ssl.GUARD_DEADLINE)
    n = len(chart.ran)
    assert du.with_stop(dsv.Verdict(ran=True), HEAVY, CHART).findings == []
    assert du.with_stop(skipped("no-chart"), HEAVY, CHART).skipped == "no-chart"
    monkeypatch.setenv(du.ENV, "off")
    assert not du.with_stop(skipped("declares-reads"), HEAVY, CHART).ran
    assert len(chart.ran) == n


def test_a_daily_figure_is_supplied_on_days_and_held_on_an_intraday_chart(monkeypatch):
    monkeypatch.delenv(du.ENV, raising=False)
    asked = []

    def reads(source, sym, tf):
        asked.append((tf, source))
        if tf == "D":
            return lambda rows: {"data_columns": {"EV-FSO-Q0": [float(i) for i in range(len(rows))]}}
        return lambda rows: {"reads": "kept"}
    monkeypatch.setattr(dsv, "_js_reads_supply", reads)
    monkeypatch.setattr(dsv, "read_history", lambda s, tf, n: [day(2026, 12, 1), day(2026, 12, 2)])
    src = "indicator({data: ['EV-FSO-Q0'], timeframes: ['60'], compute(bar) { return {} }})"
    got = du.daily_held(src, "SPY", "5")([bar(2026, 12, 2), bar(2026, 12, 3)])
    assert got == {"reads": "kept", "data_columns": {"EV-FSO-Q0": [0.0, 1.0]}}
    assert "data: []" in asked[0][1] and "timeframes: []" in asked[1][1]
    assert du.daily_held(src, "SPY", "D") is None and du.daily_held("indicator({})", "SPY", "5") is None


def test_reads_further_back_come_a_block_at_a_time(monkeypatch):
    from api.services import door_verify_engine as dve
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dsv, "daily_supply", lambda *a, **k: {"dailyBars": {"SPY": [1]}})
    runs = []

    def columns(trees, rows, sym, tf, other=None, extra=None):
        runs.append(len(trees))
        return [[t["args"][0].get("value", 0) if t["args"][0]["type"] == "offset" else 0] for t in trees]
    monkeypatch.setattr(dsv, "engine_columns", columns)
    read = dsv._with_minute_reads(lambda rows: {}, "SPY", "5", [], ["D"], ["D"])([bar(2026, 12, 2)])["reads"]["read"]
    first = len(runs)
    assert [read(f"|D|close|{k}")["v"][0] for k in range(1, 21)] == list(range(1, 21))
    assert len(runs) - first == 2


def test_an_intraday_read_of_a_day_names_its_symbol(monkeypatch):
    from api.services import alert_user_series as aus
    said = []
    monkeypatch.setattr(aus, "_script_read_fns", lambda *a: {"SPY|D|close": None})
    monkeypatch.setattr(aus, "_script_reads_supply", lambda *a, **k: said.append(k.get("sym")) or None)
    src = "indicator({symbols: ['SPY'], timeframes: ['D'], compute(bar) { return {} }})"
    for tf in ("5", "W"):
        supply = dsv._js_reads_supply(src, "AAPL", tf)
        supply([bar(2026, 12, 2)])
    assert said == ["AAPL", None]

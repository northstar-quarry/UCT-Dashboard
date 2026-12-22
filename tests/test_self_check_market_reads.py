"""(2026-12-19) A JAVASCRIPT BUILD THAT READS A MARKET'S BREADTH IS RUN BEFORE IT IS SHOWN.

`data: ['US:A200']` is, on the chart, the formula `sym('US:A200', close)` over the series the chart is served. The alert
lane answers no such read, so `js_supply` returned None and the check was skipped (`declares-reads`): 7 of the 26 skipped
checks in the master readings of 2026-12-18. `door_self_verify.market_columns` asks the chart's own engine for that formula
over the series this server holds.
"""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from api.services import script_server_lane as ssl

pytestmark = pytest.mark.skipif(not ssl.available(), reason="no JavaScript sandbox here")

T0 = 1_700_000_000
ROWS = [{"t": T0 + 86400 * i, "o": 100 + i * .1, "h": 101 + i * .1, "l": 99 + i * .1, "c": 100.5 + i * .1, "v": 1e6}
        for i in range(260)]
SERIES = [{"t": T0 + 86400 * (i - 30), "o": 40 + i % 50, "h": 40 + i % 50, "l": 40 + i % 50, "c": 40 + i % 50, "v": 0}
          for i in range(290)]
SRC = """indicator({ name: 'Breadth', pane: 'own', inputs: {}, data: ['US:A200'], symbols: [], timeframes: [],
  outputs: { a: { type: 'line', label: 'Above 200', color: '#2962ff' },
             lo: { type: 'marker', label: 'Washed out', position: 'below', shape: 'circle', color: '#ff9800' } },
  compute(bar) { const x = bar.data('US:A200'); return { a: x, lo: x !== null && x < 5 } } })"""
CHART = {"sym": "AAPL", "tf": "D"}


@pytest.fixture
def held(monkeypatch):
    asked = []

    def engine(request, **_kw):
        asked.append(request)
        by_t = {did: {b["t"]: b["c"] for b in bars} for did, bars in (request.get("otherBars") or {}).items()}
        outs = request["envelope"]["ops"][0]["outputs"]
        return {"ok": True, "columns": {o["key"]: [by_t.get(o["tree"]["value"], {}).get(b["t"]) for b in request["bars"]]
                                        for o in outs}}
    monkeypatch.delenv("DOOR_VERIFY_CHART_READS", raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", engine)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(ROWS))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(ROWS))
    monkeypatch.setattr(dsv, "read_other", lambda key, tf, cap: list(SERIES) if key == "US:A200" else [])
    return asked


def test_THE_FINDING_a_breadth_build_is_run_on_the_chart_s_own_read_and_its_silent_signal_is_found(held):
    v = dsv.verify_js(SRC, "plot the percent of stocks above the 200-day and mark washed out days", CHART)
    assert v.ran and not v.skipped
    assert [f.code for f in v.findings] == ["never-fires"]
    first = held[0]
    assert first["lane"] == "formula" and list(first["otherBars"]) == ["US:A200"]
    assert first["envelope"]["ops"][0]["outputs"][0]["tree"] == {"type": "sym", "value": "US:A200",
                                                                 "args": [{"type": "series", "name": "close"}]}


def test_CONTROL_the_value_the_script_reads_is_the_engine_s(held):
    fires = SRC.replace("x < 5", "x < 45")                 # the held series runs 40..89: under 45 on some sessions
    v = dsv.verify_js(fires, "plot the percent of stocks above the 200-day and mark washed out days", CHART)
    assert v.ran and "never-fires" not in [f.code for f in v.findings]
    assert v.facts["events"][0]["count"] > 0


def test_CONTROL_a_series_this_server_does_not_hold_is_skipped_by_name(held, monkeypatch):
    monkeypatch.setattr(dsv, "read_other", lambda key, tf, cap: [])
    v = dsv.verify_js(SRC, "x", CHART)
    assert not v.ran and v.skipped == "supply-missing"


def test_CONTROL_switched_off_it_is_skipped_as_before(held, monkeypatch):
    monkeypatch.setenv("DOOR_VERIFY_CHART_READS", "0")
    v = dsv.verify_js(SRC, "x", CHART)
    assert not v.ran and v.skipped == "declares-reads" and held == []


def test_which_reads_are_a_market_s():
    assert dsv.market_read("US:A200") and dsv.market_read("NYSE:NETHL")
    # (2026-12-20, c087df60ac) an economic series is one too: the chart computes it and the alert lane does not answer it,
    # so a build reading one is run before it is shown (`dsv.MARKET_FAMILIES`)
    assert dsv.market_read("FRED:DFF") and dsv.market_read("ECON:UST10Y2Y")
    for other in ("EV-FRL-D0", "SPY", "UCTA50", "", None):
        assert not dsv.market_read(other), other


def test_an_engine_that_does_not_answer_is_a_skip_never_a_blank_column(held, monkeypatch):
    monkeypatch.setattr(dve, "run", lambda request, **_kw: {"ok": False, "skip": "other-symbol:no-bars"})
    v = dsv.verify_js(SRC, "x", CHART)
    assert not v.ran and v.skipped == "supply-missing"


# ── a higher intraday timeframe on an intraday chart: the chart's engine resamples the chart's own bars ──────────────
MIN5 = [{"t": T0 + 300 * i, "o": 100 + i * .01, "h": 100.2 + i * .01, "l": 99.8 + i * .01, "c": 100.1 + i * .01, "v": 1000}
        for i in range(600)]
HOURLY = """indicator({ name: 'Hourly close', pane: 'price', inputs: {}, data: [], symbols: [], timeframes: ['60'],
  outputs: { h: { type: 'step', label: 'Hourly close', color: '#2962ff' },
             up: { type: 'marker', label: 'Above the hour', position: 'above', shape: 'circle', color: '#ff9800' } },
  compute(bar) { const x = bar.tf('60', 'close'); return { h: x, up: x !== null && bar.close > x * 5 } } })"""


@pytest.fixture
def intraday(monkeypatch):
    asked = []

    def engine(request, **_kw):
        asked.append(request)
        outs = request["envelope"]["ops"][0]["outputs"]
        bars = request["bars"]
        # each read: the field of the bar twelve 5-minute bars back (a stand-in for "the last closed hour")
        cols = {}
        for o in outs:
            node = o["tree"]["args"][0]
            field = (node["args"][0] if node["type"] == "offset" else node)["name"]
            cols[o["key"]] = [None if i < 12 else bars[i - 12][{"open": "o", "high": "h", "low": "l", "close": "c",
                                                               "volume": "v"}[field]] for i in range(len(bars))]
        return {"ok": True, "columns": cols}
    monkeypatch.delenv("DOOR_VERIFY_CHART_READS", raising=False)
    monkeypatch.setattr(dsv, "enabled", lambda: True)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dve, "run", engine)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(MIN5))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(MIN5))
    return asked


def test_THE_FINDING_an_hourly_read_on_a_five_minute_chart_is_run_on_the_engine_s_values(intraday):
    v = dsv.verify_js(HOURLY, "plot the hourly close as steps and mark bars above it", {"sym": "AAPL", "tf": "5"})
    assert v.ran and not v.skipped
    # the line holds the engine's values (blank for the first hour), and the mark's silence is read off this run
    assert v.record["outputs"]["h"]["finite"] == len(MIN5) - 12
    assert v.facts["events"][0]["count"] == 0 and "did not fire" in v.facts["quiet"]
    first = intraday[0]
    assert first["tf"] == "5" and "otherBars" not in first
    assert {"type": "tf", "value": "60", "args": [{"type": "series", "name": "close"}]} in [
        o["tree"] for o in first["envelope"]["ops"][0]["outputs"]]


def test_CONTROL_an_hourly_read_on_a_daily_chart_and_a_switch_off_are_skipped_as_before(intraday, monkeypatch):
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(ROWS))
    assert dsv.verify_js(HOURLY, "x", CHART).skipped == "declares-reads"
    monkeypatch.setenv("DOOR_VERIFY_CHART_READS", "0")
    assert dsv.verify_js(HOURLY, "x", {"sym": "AAPL", "tf": "5"}).skipped == "declares-reads"


def test_CONTROL_an_engine_refusal_of_the_timeframe_is_a_skip(intraday, monkeypatch):
    monkeypatch.setattr(dve, "run", lambda request, **_kw: {"ok": False, "skip": "patch-refused"})
    v = dsv.verify_js(HOURLY, "x", {"sym": "AAPL", "tf": "5"})
    assert not v.ran and v.skipped == "supply-missing"


def test_THE_FINDING_four_timeframes_are_asked_in_runs_the_patch_contract_admits(intraday):
    """(2026-12-19, paired drive MK3, multi_timeframe-D001: `timeframes: ['30', '60', '120', '240']` is 20 reads, and a
    patch creates at most 16 outputs: the one run was refused and the check skipped)"""
    four = HOURLY.replace("timeframes: ['60']", "timeframes: ['30', '60', '120', '240']")
    v = dsv.verify_js(four, "plot the hourly close as steps and mark bars above it", {"sym": "AAPL", "tf": "5"})
    assert v.ran and not v.skipped
    sizes = [len(r["envelope"]["ops"][0]["outputs"]) for r in intraday[:2]]
    assert sizes == [15, 5] and max(len(r["envelope"]["ops"][0]["outputs"]) for r in intraday) <= 16


def test_THE_FINDING_minutes_beside_a_day_or_week_are_read_off_the_symbol_s_daily_bars(intraday):
    """(2026-12-19, paired drive MK4, multi_timeframe-D001: `['60', '120', '240', 'D', 'W']`, a setting's choices)"""
    mixed = HOURLY.replace("timeframes: ['60']", "timeframes: ['60', 'D', 'W']")
    v = dsv.verify_js(mixed, "plot the hourly close as steps and mark bars above it", {"sym": "AAPL", "tf": "5"})
    assert v.ran and not v.skipped
    assert list(intraday[0]["dailyBars"]) == ["AAPL"]
    trees = [o["tree"] for o in intraday[0]["envelope"]["ops"][0]["outputs"]]
    assert {"type": "tf", "value": "W", "args": [{"type": "series", "name": "close"}]} in trees


def test_CONTROL_with_no_daily_bars_held_the_mixed_list_is_a_skip_and_a_minute_list_asks_for_none(intraday, monkeypatch):
    assert "dailyBars" not in dsv.verify_js(HOURLY, "x", {"sym": "AAPL", "tf": "5"}).__dict__ and "dailyBars" not in intraday[0]
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: [] if tf == "D" else list(MIN5))
    mixed = HOURLY.replace("timeframes: ['60']", "timeframes: ['60', 'D', 'W']")
    v = dsv.verify_js(mixed, "x", {"sym": "AAPL", "tf": "5"})
    assert not v.ran and v.skipped == "supply-missing"

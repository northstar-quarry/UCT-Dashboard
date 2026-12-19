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
    monkeypatch.delenv("DOOR_VERIFY_MARKET_READS", raising=False)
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
    monkeypatch.setenv("DOOR_VERIFY_MARKET_READS", "0")
    v = dsv.verify_js(SRC, "x", CHART)
    assert not v.ran and v.skipped == "declares-reads" and held == []


def test_which_reads_are_a_market_s():
    assert dsv.market_read("US:A200") and dsv.market_read("NYSE:NETHL")
    for other in ("EV-FRL-D0", "FRED:DFF", "SPY", "UCTA50", "", None):
        assert not dsv.market_read(other), other


def test_an_engine_that_does_not_answer_is_a_skip_never_a_blank_column(held, monkeypatch):
    monkeypatch.setattr(dve, "run", lambda request, **_kw: {"ok": False, "skip": "other-symbol:no-bars"})
    v = dsv.verify_js(SRC, "x", CHART)
    assert not v.ran and v.skipped == "supply-missing"

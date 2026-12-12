"""(2026-12-11) DATA-FED SELF-VERIFY, the formula / Pine half. A build that reads another symbol (`sym('SPY', close)`, a
breadth series, a served data series) refused `other-symbol:*` on the chart's bars alone and the check skipped it: 62 of
the 117 unverified formula patches in the 600 set A read only another symbol. The bundle names the keys the chart would
fetch (`needs`, `fetchableOtherSymbols`); the server reads their bars from its store and asks again (`otherBars`), and
the chart's own `computeHeadless` runs the build with that supply. A silence is confirmed with the supply too."""
from __future__ import annotations

from api.services import door_self_verify as dsv
from tests.test_door_verify_every_lane import _bars, engine, prod_bundle  # noqa: F401 -- fixtures

AAPL = {"sym": "AAPL", "tf": "D"}
RATIO = {"contract": "uct.authoring.patch/1", "baseRevision": 0, "ops": [{
    "op": "create", "name": "Ratio", "placement": "pane", "outputs": [{"key": "r", "label": "AAPL / SPY", "tree": {
        "type": "op", "name": "/", "args": [{"type": "series", "name": "close"},
                                            {"type": "sym", "value": "SPY", "args": [{"type": "series", "name": "close"}]}]}}]}]}


def test_IT_RUNS_a_formula_reading_another_symbol_is_checked_with_its_bars(engine, monkeypatch):
    asked = []

    def store(sym, tf, cap):
        asked.append(sym)
        return list(_bars(cap))
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(_bars(260)))
    monkeypatch.setattr(dsv, "read_history", store)
    monkeypatch.setattr(dsv, "read_other", store)
    v = dsv.verify_formula(RATIO, "plot the ratio of AAPL to SPY", AAPL)
    assert v.ran and not v.skipped and v.facts.get("lines") == 1, (v.skipped, v.findings)
    assert "SPY" in asked


def test_CONTROL_a_symbol_the_store_does_not_hold_stays_a_named_skip(engine, monkeypatch):
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(_bars(260)))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: [] if sym == "SPY" else list(_bars(cap)))
    monkeypatch.setattr(dsv, "read_other", lambda sym, tf, cap: [] if sym == "SPY" else list(_bars(cap)))
    v = dsv.verify_formula({**RATIO, "baseRevision": 0, "reply": "x"}, "plot the ratio to SPY please", AAPL)
    assert not v.ran and v.skipped == "supply-missing"


# ⭐⭐ (2026-12-11) A BARE `request.security("SPY", ...)` IS THE LISTING OUR STORE'S EXCHANGE SPELLING READS (C29), and the
# chart answers that spelling from `/api/ticker-meta` (`useOtherSymbolExchanges` -> the bind's `exchangeOf`). The
# headless run had no `exchangeOf`, so every such Pine build skipped `other-symbol:bare` even with SPY's bars supplied:
# the server now sends each supplied key's exchange (`read_exchange`), on both of the chart's lanes.
BARE_HOST = ('//@version=6\nindicator("Ratio to SPY")\ns = request.security("SPY", "D", close)\n'
             'plot(close / s, "Ratio")\n')
#: a `var` carried forward with no window: the chart draws it through the RUNTIME lane
BARE_RUNTIME = ('//@version=6\nindicator("SPY low since start")\ns = request.security("SPY", "D", low)\n'
                'var float m = na\nm := na(m) ? s : math.min(m, s)\nplot(m, "Low")\n')


def _store(monkeypatch, exchange):
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(_bars(260)))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(_bars(cap)))
    monkeypatch.setattr(dsv, "read_other", lambda sym, tf, cap: list(_bars(cap)))
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: exchange)


def test_IT_RUNS_a_bare_other_symbol_pine_read_is_checked_with_its_exchange(engine, monkeypatch):
    _store(monkeypatch, "NYSE Arca")
    v = dsv.verify_pine(BARE_HOST, "plot the ratio of the chart to SPY", AAPL)
    assert v.ran and not v.skipped, (v.skipped, v.findings)


def test_CONTROL_with_no_exchange_a_bare_read_stays_a_named_skip(engine, monkeypatch):
    _store(monkeypatch, None)
    v = dsv.verify_pine(BARE_HOST, "plot the ratio of the chart to SPY", AAPL)
    assert not v.ran and "other-symbol:bare" in str(v.skipped), v.skipped


def test_IT_RUNS_a_runtime_lane_script_reading_another_symbol_is_supplied_too(engine, monkeypatch):
    _store(monkeypatch, "NYSE Arca")
    v = dsv.verify_pine(BARE_RUNTIME, "the lowest SPY low since the chart starts", AAPL, runtime_permitted=True)
    assert v.ran and not v.skipped, (v.skipped, v.findings)
    assert v.facts.get("lines") == 1, v.facts


# ⭐⭐ (2026-12-11, gallery market-direction-ftd rebuilt on the #4846 engine) A DATA-FED PINE RUN KEEPS THE DRAWING FACTS. The
# supplied run (`suppliedAnswer`) answered columns only, so the chart door's own "`bgcolor` is not drawn" disclosure and
# the drawing-loss facts were never read: the FTD background (the whole build) went out "checked" with nothing tinted.
PAINTED = ('//@version=6\nindicator("SPY tint", overlay=true)\ns = request.security("SPY", "D", close)\n'
           'bgcolor(s > s[1] ? color.new(color.green, 85) : na)\nplot(close / s, "Ratio")\n')


def test_IT_RUNS_a_data_fed_pine_answer_carries_the_drawing_facts(engine, monkeypatch):
    from api.services import door_verify_engine as dve
    _store(monkeypatch, "NYSE Arca")
    rows = dve.chart_bars(list(_bars(260)))
    answer = dve.run({"lane": "pine", "source": PAINTED, "bars": rows, "sym": "AAPL", "tf": "D", "cut": 0,
                      "otherBars": {"SPY": rows}, "exchanges": {"SPY": "NYSE Arca"}})
    assert answer and answer.get("ok") and answer.get("supplied") == ["SPY"], answer
    assert isinstance(answer.get("drawings"), dict) and "withheld" in answer["drawings"], answer.get("drawings")


def test_a_withheld_paint_on_a_data_fed_run_is_a_finding(engine, monkeypatch):
    """the Python half reads the supplied answer's drawing facts as it reads a chart-only one's"""
    from api.services import door_verify_engine as dve
    _store(monkeypatch, "NYSE Arca")
    real = dve.run

    def withheld(request, **k):
        got = real(request, **k)
        if got and got.get("ok") and got.get("supplied"):
            got = {**got, "drawings": {**(got.get("drawings") or {}),
                                       "withheld": ["`bgcolor` (line 4): `bgcolor` (line 4) is not drawn: test"]}}
        return got
    monkeypatch.setattr(dve, "run", withheld)
    v = dsv.verify_pine(PAINTED, "tint the background when SPY rises", AAPL)
    assert dsv.PAINT_WITHHELD in [f.code for f in v.findings], (v.skipped, v.findings)

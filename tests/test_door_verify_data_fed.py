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
    v = dsv.verify_formula(RATIO, "plot the ratio of AAPL to SPY", AAPL)
    assert v.ran and not v.skipped and v.facts.get("lines") == 1, (v.skipped, v.findings)
    assert "SPY" in asked


def test_CONTROL_a_symbol_the_store_does_not_hold_stays_a_named_skip(engine, monkeypatch):
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(_bars(260)))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: [] if sym == "SPY" else list(_bars(cap)))
    v = dsv.verify_formula({**RATIO, "baseRevision": 0, "reply": "x"}, "plot the ratio to SPY please", AAPL)
    assert not v.ran and v.skipped == "supply-missing"

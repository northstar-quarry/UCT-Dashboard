"""(2026-12-11, house gallery market-direction-ftd) A PINE BUILD WHOSE PAINT THE CHART WITHHOLDS IS THE JAVASCRIPT LANE'S.

The FTD market-state background was written in Pine as a `var` state machine; the chart door withholds a `bgcolor`
whose colour reads such a state (`paint:colour`; the runtime lane draws no `bgcolor`), so the member saw no background
under a reply describing one. The same ask written for the JavaScript lane (`bar.state` + a `background` output) drew
it (oracle: paints=1, 20 follow-through markers on 1,499 AAPL bars).

* the chart door's own "is not drawn" disclosure is ONE finding (`paint-withheld`), said, never repaired in Pine;
* the door hands such a Pine build to the JavaScript lane; its build stands; CONTROL: a clean Pine build stays;
* a house gallery entry may carry the chart it is shown and checked on (`chart`)."""
from __future__ import annotations

import json

import pytest

from api.services import door_self_verify as dsv
from api.services import house_gallery
from tests.test_door_verify_every_lane import CHART, engine, prod_bundle  # noqa: F401 -- fixtures
from tests.test_p2_truth_server import conv, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


STATE_BG = ('//@version=5\nindicator("State background", overlay=true)\nvar int st = 0\n'
            'if close > close[1] * 1.01\n    st := 1\nelse if close < close[1] * 0.99\n    st := 2\n'
            'bgcolor(st == 1 ? color.new(color.green, 85) : st == 2 ? color.new(color.red, 85) : na)\n'
            'plot(close, "c", color=color.new(color.gray, 100))\n')
PLAIN_BG = ('//@version=5\nindicator("Plain background", overlay=true)\n'
            'bgcolor(close > open ? color.new(color.green, 85) : na)\nplot(close, "c", color=color.new(color.gray, 100))\n')


def test_THE_RULE_the_chart_doors_not_drawn_disclosure_is_one_finding():
    said = ["SPY: reads SPY.", "`bgcolor` (line 34): `bgcolor` (line 34) is not drawn: `bgcolor`'s colour is an "
                               "expression this door cannot carry yet."]
    found = dsv.check_withheld({"withheld": [s for s in said if "is not drawn" in s]})
    assert [f.code for f in found] == [dsv.PAINT_WITHHELD] and "cannot carry yet" in found[0].sentence
    assert dsv.check_withheld({"withheld": []}) == [] and dsv.check_withheld(None) == []          # CONTROL


#: a background the chart door withholds by name (a v4 `bgcolor` with no `transp` over a colour with its own alpha: no
#: capture, `paint:v4-default-transp`); its own disclosure says "is not drawn"
WITHHELD_BG = '//@version=4\nstudy("x", overlay=true)\nbgcolor(color.new(color.red, 50))\nplot(close, "c")\n'


def test_IT_RUNS_the_real_bundle_says_a_withheld_background(engine):
    v = dsv.verify_pine(WITHHELD_BG, "colour the background red", CHART, runtime_permitted=True)
    assert v.ran and dsv.PAINT_WITHHELD in [f.code for f in v.findings], (v.skipped, v.findings)
    ok = dsv.verify_pine(PLAIN_BG, "colour the background on up bars", CHART, runtime_permitted=True)   # CONTROL
    assert dsv.PAINT_WITHHELD not in [f.code for f in ok.findings]


def test_THE_RULE_a_gallery_entry_may_carry_its_chart(tmp_path):
    base = {"id": "x-entry", "title": "T", "summary": "S", "category": "levels", "prompt": "P", "approved": True}
    for chart, ok in (({"sym": "AAPL", "tf": "D"}, True), ({"sym": "aapl", "tf": "D"}, False),
                      ({"sym": "AAPL", "tf": "2h"}, False), ({"sym": "AAPL"}, False)):
        assert (house_gallery.schema_problems({"entries": [{**base, "chart": chart}]}) == []) is ok, chart
    assert house_gallery.schema_problems({"entries": [base]}) == []                               # CONTROL: optional
    p = tmp_path / "g.json"
    p.write_text(json.dumps({"entries": [{**base, "chart": {"sym": "AAPL", "tf": "D"}}]}), encoding="utf-8")
    assert house_gallery.approved_entries(p)[0]["chart"] == {"sym": "AAPL", "tf": "D"}


def test_THE_FILE_every_entry_names_a_chart_and_an_earnings_anchor_is_on_a_stock():
    doc = house_gallery.load()
    assert house_gallery.schema_problems(doc) == []
    charts = {e["id"]: e.get("chart") for e in doc["entries"]}
    assert all(charts.values())
    assert charts["anchored-vwap-earnings"] == {"sym": "AAPL", "tf": "D"}


ASK = "label every bar where the 10 EMA crosses the 30 EMA with the gap between them"
ACCEPTS_JS = ["note.by", "offer", "script", "js"]


def test_THE_RULE_what_the_pine_lanes_cannot_draw_whatever_the_rewrite():
    assert dsv.pine_cannot_draw([dsv.PAINT_WITHHELD]) and dsv.pine_cannot_draw(["chart-refuses:pine:state"])
    assert not dsv.pine_cannot_draw(["chart-refuses:budget:lookback", "plots-flat"])         # CONTROL: repairable
    f = dsv.Finding("chart-refuses", "pine:state", "x")
    assert dsv.finding_tag(f) == "chart-refuses:pine:state"


@pytest.mark.parametrize("code,key", [("paint-withheld", ""), ("chart-refuses", "pine:state"), (None, "")])
def test_THE_DOOR_hands_a_withheld_pine_build_to_the_javascript_lane(conv, clean_env, model, lane, monkeypatch,
                                                                     code, key):
    withheld = code is not None
    from api.services import script_conversation as sc
    from api.services import script_js_conversation as sjs
    from tests.test_door_pine_decline_to_js import js_writes, tools_called
    from tests.test_door_r6_lane_a import pine_writes
    found = [dsv.Finding(code, key, "the chart does not draw part of it")] if withheld else []
    monkeypatch.setattr(dsv, "verify_pine", lambda *a, **k: dsv.Verdict(ran=True, findings=list(found)))
    assert sc.wants_script(ASK)
    client = model([pine_writes(STATE_BG), js_writes()] if withheld else [pine_writes(PLAIN_BG)])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart={"sym": "AAPL", "tf": "D"}, admin=True,
                      accepts=ACCEPTS_JS)
    assert r["ok"] is True
    if withheld:
        assert tools_called(client) == [sc.TOOL_NAME, sjs.TOOL_NAME] and r["turn"] == "js"
    else:                                                                       # CONTROL: a clean Pine build stands
        assert tools_called(client) == [sc.TOOL_NAME] and r["turn"] != "js"


# ⭐⭐ (2026-12-11, 600 set A strategy-002, event_memory-005, house_gallery-004, fix lane G) THE HAND-OFF IS EVERY SCRIPT
# ROUTE'S, keyed on the script AS SHIPPED: a strategy ask (its own route) whose Pine the chart still refuses after the
# lane's one repair went out over an empty pane.
STRATEGY_ASK = "write a strategy that buys when the 20 EMA crosses above the 50 EMA and sells on the cross back"


def test_THE_RULE_what_the_members_chart_cannot_draw_as_shipped():
    for tags in (["chart-refuses:runtime:interpret:steps"], ["chart-refuses:budget:lookback"], ["drawings-lost"],
                 ["drawings-none"], ["runtime-error"], [dsv.PAINT_WITHHELD], ["plots-flat", "chart-refuses:pine:state"]):
        assert dsv.chart_cannot_draw(tags), tags
    for tags in ([], None, ["plots-flat"], ["never-fires", "lookahead"], ["part-offered"]):      # CONTROL: it draws
        assert not dsv.chart_cannot_draw(tags), tags


@pytest.mark.parametrize("code,key", [("chart-refuses", "runtime:interpret:bind-time-text"), ("drawings-lost", ""),
                                      (None, "")])
def test_THE_DOOR_hands_a_strategy_build_the_chart_cannot_draw_to_the_javascript_lane(conv, clean_env, model, lane,
                                                                                      monkeypatch, code, key):
    refused = code is not None
    from api.services import definition_conversation as dcv
    from api.services import script_conversation as sc
    from api.services import script_js_conversation as sjs
    from tests.test_door_pine_decline_to_js import js_writes, tools_called
    from tests.test_door_r6_lane_a import pine_writes
    found = [dsv.Finding(code, key, "the chart refuses to draw it")] if refused else []
    monkeypatch.setattr(dsv, "verify_pine", lambda *a, **k: dsv.Verdict(ran=True, findings=list(found)))
    assert dcv.asks_for_strategy(STRATEGY_ASK)
    writes = [pine_writes(PLAIN_BG), pine_writes(PLAIN_BG), js_writes()] if refused else [pine_writes(PLAIN_BG)]
    client = model(writes)
    r = conv.converse(STRATEGY_ASK, user_id="u1", view=empty_view(0), chart={"sym": "AAPL", "tf": "D"}, admin=True,
                      accepts=ACCEPTS_JS)
    assert r["ok"] is True
    if refused:
        # the Pine lane's one repair first (a refusal a rewrite may fix), then the JavaScript lane's build stands
        assert tools_called(client) == [sc.TOOL_NAME, sc.TOOL_NAME, sjs.TOOL_NAME] and r["turn"] == "js"
    else:                                                                       # CONTROL: a clean Pine build stands
        assert tools_called(client) == [sc.TOOL_NAME] and r["turn"] != "js"

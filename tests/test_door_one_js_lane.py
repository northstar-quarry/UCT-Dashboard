"""ONE JAVASCRIPT LANE (2026-12-12, plan "beat Deepvue" change A), on unless `DOOR_ONE_LANE=off`: a new indicator goes straight
to the JavaScript lane, with no formula attempt and no 30 s box before it. Pine only when pasted or named; the formula lane
only for what `one_lane_formula_reason` keeps (screener, alert, a formula named, the member's journal, a built-in by name,
a formula-only recipe). Switched off, the door routes exactly as before."""
from __future__ import annotations

import time

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import empty_view

DAILY = {"sym": "AAPL", "tf": "D"}
ASK = "plot the deepest drop from a peak close to a later close so far this year"
SCRIPT = {"ok": True, "turn": "script", "disposition": "answer", "reply": "A script.", "script": {"source": "x"}}
BUILT = {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}


@pytest.fixture
def lanes(monkeypatch):
    order = []
    monkeypatch.delenv(dc.ONE_LANE_ENV, raising=False)            # on as it ships
    monkeypatch.setenv(dc.FORMULA_BOX_ENV, "30")
    monkeypatch.setattr(sc, "lane_open", lambda accepts, admin: True)
    monkeypatch.setattr(sjs, "accepts_js", lambda accepts: "js" in accepts)
    monkeypatch.setattr(sc, "script_turn", lambda *a, **k: order.append("pine") or dict(SCRIPT))
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: order.append("js") or dict(SCRIPT))
    # the door's readers are pure; pinned here so the routing, not the catalogue, is under test
    monkeypatch.setattr(dc, "door_answers_by_name", lambda *a, **k: False)
    monkeypatch.setattr(dc, "formula_lane_holds_recipe", lambda *a, **k: False)
    token, last = dc._TURN_DEADLINE.set(time.monotonic() + 90), dc._TURN_LAST_CALL_S.set(0.0)
    yield order
    dc._TURN_LAST_CALL_S.reset(last)
    dc._TURN_DEADLINE.reset(token)


def route(order, message=ASK, accepts=("script", "js"), trace=None, carried=None, formula=None):
    def formula_turn():
        order.append("formula")
        return dict(formula or BUILT)
    return dc._with_script_lane(formula_turn, message, user_id="u1", view=empty_view(0), authoring=None, snippets=None,
                                chart=DAILY, cap_usd=1.0, calls=[], trace={} if trace is None else trace, admin=True,
                                accepts=list(accepts), script_refusal=None, cancelled=None, carried=carried)


@pytest.mark.parametrize("message", [
    ASK,
    "a table of the last 10 days' ATR and its % of price",          # (the owner's table: 30 s of formula, thrown away)
    "plot the 20 SMA and the 50 SMA with arrows on crosses",       # once a formula build
    "a backtest strategy that buys the 20/50 cross",               # once Pine first
    "draw the 2 standard deviation linear regression channel",     # a method word: once Pine first
])
def test_a_new_indicator_is_written_by_the_javascript_lane_first_and_only(lanes, message):
    trace = {}
    r = route(lanes, message, trace=trace)
    assert r["ok"] and lanes == ["js"], lanes
    assert trace["one_lane"] == "js" and "formula_boxed" not in trace


def test_a_failed_javascript_build_is_not_followed_by_another_lane(lanes, monkeypatch):
    refused = {"ok": False, "gate": "script:refused", "reason": "It could not be built."}
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: lanes.append("js") or dict(refused))
    assert route(lanes)["gate"] == "script:refused" and lanes == ["js"]


def test_an_answer_that_says_only_a_formula_reads_it_goes_to_the_formula_lane(lanes, monkeypatch):
    monkeypatch.setattr(dc, "says_formula_only", lambda r: r.get("turn") == "script")
    trace = {}
    assert route(lanes, trace=trace)["turn"] == "patch" and lanes == ["js", "formula"]
    assert trace["handed_to_formula"] is True


@pytest.mark.parametrize("message", ["write it in Pine: " + ASK, "a Pine script that " + ASK])
def test_pine_named_is_written_in_pine(lanes, message):
    trace = {}
    assert route(lanes, message, trace=trace)["ok"] and lanes == ["pine"] and trace["one_lane"] == "pine"


@pytest.mark.parametrize("message, why", [
    ("screen for stocks where the 20 SMA is above the 50 SMA", "screener"),
    ("alert me when RSI crosses above 70", "alert"),
    ("the 20 SMA with an alert when price closes under it", "alert"),
    ("as a simple formula only, no script: " + ASK, "named_formula"),
    ("plot my win rate over my last 20 trades", "own_data"),
])
def test_what_only_the_formula_lane_answers_stays_there_unboxed(lanes, monkeypatch, message, why):
    monkeypatch.setattr(sc, "wants_script", lambda words: False)
    monkeypatch.setattr(dc, "formula_box_s", lambda: pytest.fail("the formula call was boxed"))
    trace = {}
    assert route(lanes, message, trace=trace)["turn"] == "patch" and lanes == ["formula"]
    assert trace["one_lane_formula"] == why and "one_lane" not in trace


def test_a_kept_formula_that_declines_still_hands_on_to_javascript(lanes, monkeypatch):
    monkeypatch.setattr(sc, "wants_script", lambda words: False)
    declined = {"ok": True, "disposition": "unsupported", "reply": "A formula cannot hold that."}
    assert route(lanes, "alert me when " + ASK, formula=declined)["ok"] and lanes == ["formula", "js"]


def test_a_built_in_by_name_is_the_doors_offer(lanes, monkeypatch):
    monkeypatch.setattr(dc, "door_answers_by_name", lambda *a, **k: True)
    trace = {}
    route(lanes, "show vwap bands", trace=trace)
    assert lanes == ["formula"] and trace["one_lane_formula"] == "built_in"


def test_pasted_code_that_is_not_pine_is_translated_into_javascript(lanes, monkeypatch):
    from api.services import code_paste
    monkeypatch.setattr(code_paste, "kind_of", lambda words: "deepvue")
    assert route(lanes, "function compute(bar) { return bar.close }")["ok"] and lanes == ["js"]


def test_pasted_pine_the_first_look_refuses_stays_in_pine(lanes, monkeypatch):
    from api.services import code_paste
    monkeypatch.setattr(code_paste, "kind_of", lambda words: code_paste.PINE)
    monkeypatch.setattr(code_paste, "instructed", lambda words: False)
    monkeypatch.setattr(sc, "pasted_pine_turn", lambda *a, **k: None)          # the first look refused it
    trace = {}
    route(lanes, "// licence header\nindicator('x')\nplot(close)", trace=trace)
    assert lanes == ["pine"] and "one_lane" not in trace


def test_a_carried_javascript_script_is_edited_in_javascript(lanes):
    carried = {"lane": "js", "source": "indicator({name:'x'}); plot(bar.close)", "name": "x"}
    route(lanes, "make the line red", carried=carried)
    assert lanes == ["js"]


def test_a_browser_that_does_not_run_javascript_routes_as_before(lanes, monkeypatch):
    monkeypatch.setattr(sc, "wants_script", lambda words: False)
    trace = {}
    route(lanes, accepts=("script",), trace=trace)
    assert lanes == ["formula"] and "one_lane" not in trace


@pytest.mark.parametrize("value", ["off", "OFF ", "0", "false", "no"])
def test_switched_off_the_formula_is_tried_first_as_before(lanes, monkeypatch, value):
    monkeypatch.setenv(dc.ONE_LANE_ENV, value)
    monkeypatch.setattr(sc, "wants_script", lambda words: False)
    trace = {}
    route(lanes, trace=trace)
    assert lanes == ["formula"] and "one_lane" not in trace and not dc.one_js_lane()


@pytest.mark.parametrize("value", [None, "", "js", " JS "])
def test_it_is_on_unless_switched_off(monkeypatch, value):
    if value is None:
        monkeypatch.delenv(dc.ONE_LANE_ENV, raising=False)
    else:
        monkeypatch.setenv(dc.ONE_LANE_ENV, value)
    assert dc.one_js_lane() is True
    monkeypatch.setenv(dc.ONE_LANE_ENV, "off")                    # read per turn: the rollback needs no restart
    assert dc.one_js_lane() is False


@pytest.mark.parametrize("message", [
    "plot the 50 SMA on screen", "a full screen view of RSI", "an RSI with dots when it alerts above 70 (no, just color)",
    "scan the last 20 bars for the highest close",
])
def test_ordinary_words_are_not_read_as_screener_or_alert(message, monkeypatch):
    monkeypatch.setattr(dc, "door_answers_by_name", lambda *a, **k: False)
    monkeypatch.setattr(dc, "formula_lane_holds_recipe", lambda *a, **k: False)
    assert dc.one_lane_formula_reason(message, DAILY) is None


@pytest.mark.parametrize("message", [
    "let me place two prices on the chart and shade the zone between them, and alert me when price enters it",
    "a table with a sparkline for SPY and QQQ, and an alert when RSI crosses 70",
])
def test_what_only_a_program_can_do_is_the_program_lanes_first_though_it_asks_for_an_alert(lanes, message):
    """(2026-12-30) an ask with an alert in it is kept for the formula lane, and from there "let me place two prices on the
    chart" was written in Pine, which can only ask for the numbers in its settings."""
    trace = {}
    assert route(lanes, message, trace=trace)["ok"] and lanes == ["js"], lanes
    assert trace["only_js"] is True and trace["one_lane_formula"] == "alert"


def test_a_program_that_does_not_come_leaves_the_turn_to_the_lanes_it_always_had(lanes, monkeypatch):
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: lanes.append("js") or {"ok": False, "gate": "script:refused", "reason": "no"})
    message = "let me click a price on the chart, and alert me when price crosses it"
    assert route(lanes, message)["ok"] and lanes[0] == "js" and lanes[-1] in ("formula", "pine"), lanes


def test_CONTROL_pine_named_is_routed_as_before(lanes):
    trace = {}
    route(lanes, "write it in Pine: let me click a price on the chart, alert when price crosses it", trace=trace)
    assert "only_js" not in trace and "state_to_js" not in trace and lanes and lanes[0] != "js", lanes


def test_an_alert_that_needs_a_program_is_written_in_javascript_unless_pine_is_named(lanes, monkeypatch):
    """(2027-01-01, event_memory-018) an alert is kept from the JavaScript lane's first try for the formula lane; one that lane cannot
    hold went on to Pine, which nobody asked for."""
    message, trace = "alert me when price enters the zone between 100 and 110", {}
    assert route(lanes, message, trace=trace)["ok"] and lanes == ["js"], lanes
    assert trace["state_to_js"] is True and trace["one_lane_formula"] == "alert" and "only_js" not in trace
    lanes.clear()                                                # CONTROL: the switch off is the route as it was
    monkeypatch.setenv(dc.ONE_LANE_ENV, "off")
    route(lanes, message, trace={})
    assert lanes and lanes[0] != "js", lanes


def test_a_built_in_varied_beyond_itself_is_written_in_javascript_first(lanes, monkeypatch):
    """(2027-01-01, volatility_regime-002) a measure the window has a built-in for, asked with more than it holds, came back as Pine."""
    monkeypatch.setattr(dc, "door_answers_by_name", lambda *a, **k: True)        # as the door's own reader answers for it
    message, trace = "historical volatility over 15 and 40 days, with a triangle when the short one is under half the long one", {}
    assert dc.customised_built_in_read(message, {"sym": "AAPL", "tf": "D"})[0], "the built-in's own route"
    assert route(lanes, message, trace=trace)["ok"] and lanes == ["js"], (lanes, trace)
    assert trace["beyond_to_js"] is True
    for control in ("in Pine: " + message, "historical volatility over 15 days"):       # Pine named; a plain length of the built-in
        lanes.clear()
        route(lanes, control, trace=(seen := {}))
        assert "beyond_to_js" not in seen, (control, lanes)

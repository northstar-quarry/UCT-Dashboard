"""AN ASK TOO BIG FOR ONE TURN: the main part first, what is missing said, the rest one press away (2026-12-12, the 300 round:
wild-005 named 24 parts, spent its formula box, was cut while the script was being written, and got nothing)."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import output_budget as ob
from api.services import script_js_conversation as sjs
from tests.test_door_formula_time_box import ASK, lanes, route  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


BIG = ("Build one indicator with: 10 EMA, 20 EMA, 50 SMA, 100 SMA, 200 SMA, VWAP, bollinger 20 2, keltner 20 1.5, RSI 14, MACD, "
       "stochastic, ATR, ADX, OBV, a squeeze dot row, a 52 week high line and a gap marker")
OWNER = ("Lets make a table that shows ATR, ATR %, Position sizing for 100K account with LOD stop, % of ATR used on current candle, "
         "Price of next notable support level, and distance to 20EMA.")


def test_a_very_big_ask_starts_with_the_script_writer(monkeypatch, lanes):  # noqa: F811
    trace = {}
    r = route(lambda: lanes.append("formula"), BIG, trace=trace)
    assert r["ok"] and lanes == ["js"] and trace["big_ask_to_js"] is True


@pytest.mark.parametrize("words, accepts", [(ASK, ("script", "js")), (OWNER, ("script", "js")), (BIG, ("script",)),
                                            ("as a formula only, no script: " + BIG, ("script", "js"))])
def test_CONTROL_every_other_ask_keeps_its_route(monkeypatch, lanes, words, accepts):  # noqa: F811
    trace = {}
    route(lambda: lanes.append("formula") or {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}, words, accepts, trace)
    assert "big_ask_to_js" not in trace


def test_when_the_script_writer_builds_nothing_the_usual_routes_run(monkeypatch, lanes):  # noqa: F811
    monkeypatch.setattr(sjs, "js_turn", lambda *a, **k: lanes.append("js") or {"ok": False, "gate": sjs.DECLINED_GATE, "reason": "No."})
    r = route(lambda: lanes.append("formula") or {"ok": True, "turn": "patch", "disposition": "change", "reply": "Built."}, BIG)
    assert r["turn"] == "patch" and lanes == ["js", "formula"]


def test_the_model_is_told_to_build_the_main_part_only_on_a_big_ask():
    told = ob.budget_text(BIG)
    assert "MORE THAN ONE ANSWER" in told.upper() and f"ABOUT {ob.parts_asked(BIG)} PARTS" in told and "`later`" in told
    for words in (ASK, OWNER):
        assert "`later`" not in ob.budget_text(words)
    assert sjs.TOOL["input_schema"]["properties"]["later"] is ob.LATER_FIELD and "later" not in sjs.TOOL["input_schema"]["required"]


BUILT = {"ok": True, "turn": "js", "reply": "It draws the averages.", "envelope": {"reply": "It draws the averages.", "ops": []}}
JOIN = lambda reply, line: f"{reply} {line}"                                               # noqa: E731


def test_the_missing_parts_are_said_and_offered_as_one_press():
    out = ob.next_parts(dict(BUILT), {"later": ["OBV", " 52 week  high line. ", "obv", 7, ""]}, JOIN)
    assert out["reply"] == out["envelope"]["reply"] == "It draws the averages. Not added yet: OBV, 52 week high line."
    assert out["next_step"] == {"label": "Add the rest", "message": "Add these to it, keeping everything it has now: OBV, 52 week high line."}


@pytest.mark.parametrize("answer", [None, {}, {"later": []}, {"later": "OBV"}, {"later": [None, 3]}])
def test_CONTROL_nothing_left_for_later_changes_nothing(answer):
    built = dict(BUILT)
    out = ob.next_parts(built, answer, JOIN)
    assert out is built or (out["reply"] == built["reply"] and "next_step" not in out), out


def test_the_offer_fits_the_button_the_dock_draws():
    """`converseClient.NEXT_STEP_LIMITS`: a label of 80 characters and a message of 600, or no button at all."""
    out = ob.next_parts(dict(BUILT), {"later": [f"part number {k} " + "x" * 90 for k in range(40)]}, JOIN)
    assert len(out["next_step"]["message"]) <= 600 and len(out["next_step"]["label"]) <= 80
    assert len(ob.later_parts({"later": ["a%d" % k for k in range(40)]})) == ob.LATER_MAX


def test_the_press_is_an_edit_of_the_script_not_a_new_big_ask():
    """Pressing the button carries the working script, which routes by the script, never by the count of parts."""
    import inspect
    src = inspect.getsource(dc._with_script_lane)
    assert src.index("if prior is not None:") < src.index('trace["big_ask_to_js"]')


@pytest.mark.parametrize("asked, carried", [("... gap percent, relative volume and alerts on each", True),
                                            ("... and notify me on each cross", True), (BIG, False), ("", False)])
def test_an_ask_for_alerts_carries_into_the_press_and_an_alert_not_added_is_named(asked, carried):
    out = ob.next_parts(dict(BUILT), {"later": ["gap percent", "lunch shading"]}, JOIN, asked)
    msg = out["next_step"]["message"]
    assert msg.startswith("Add these to it, keeping everything it has now: gap percent, lunch shading.")
    assert (ob.NEXT_PARTS_ALERTS in msg) is carried and len(msg) <= ob.NEXT_PARTS_MAX_CHARS
    long = ob.next_parts(dict(BUILT), {"later": [f"{k}" + "x" * 78 for k in range(12)]}, JOIN, asked)["next_step"]["message"]
    assert len(long) <= ob.NEXT_PARTS_MAX_CHARS and long.endswith(ob.NEXT_PARTS_ALERTS) is carried


def test_THE_LANE_hands_the_members_words_to_the_press():
    import inspect
    assert "REPLY_MAX_CHARS), message)" in inspect.getsource(sjs.js_turn)

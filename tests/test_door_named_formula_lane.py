"""A FORMULA THE MEMBER NAMES IS THE FORMULA LANE'S FIRST (2026-12-11, 600-idea dev set A, lane L "lane not honoured":
lane_specific-001).

"Write me this as a simple formula only, no script: percent distance of close from the 21 EMA" went to the Pine lane:
"script" is a script word (`script_conversation.wants_script`), read with no regard for the "no". The Pine lane answered
with the formula as text and nothing was built. Held: a request naming the formula lane skips the script-first routes
and the formula lane builds it; CONTROLS: the same words without the naming go to the script lane as before, a negated
mention names nothing, and a formula decline is still handed on to the script lanes. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- `lane` is a fixture by name
from tests.test_door_pine_decline_to_js import ACCEPTS_JS, AAPL, js_writes, pine_declines, tools_called
from tests.test_p2_truth_server import RSI14, _B, conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


NAMED = "Write me this as a simple formula only, no script: percent distance of close from the 21 EMA"
#: (2026-12-13, set A lane_specific-010) the lane named by its name, at the head of the ask: it was built in JavaScript
NAMED_LANE = "Formula lane: (close - lowest(low, 52 weeks)) / (highest(high, 52 weeks) - lowest(low, 52 weeks)) * 100"
UNNAMED = "Write me a script: percent distance of close from the 21 EMA"


def built():
    return emits(env(0, [{"op": "add_output", "key": "d", "tree": RSI14, "label": "% from 21 EMA"}],
                     reply="Plots the percent distance of the close from its 21 EMA."))


@pytest.mark.parametrize("words", [NAMED, "give me RSI as a formula", "no script please, just the 20 EMA",
                                   "the 50 SMA as a plain formula", "formula only: close over the 200 SMA",
                                   NAMED_LANE, "use the formula lane for RSI", "formula: close over the 50 SMA"])
def test_THE_DETECTOR_names_the_formula_lane(words):
    assert dc.asks_for_formula(words), words


@pytest.mark.parametrize("words", [UNNAMED, "label each new high", "write a Pine script for RSI",
                                   "do it as a script, not as a formula", "what formula does RSI use", "", None,
                                   "not the formula lane, write a script", "which formula: RSI or MACD?"])
def test_CONTROL_no_naming_or_a_negation_names_nothing(words):
    assert not dc.asks_for_formula(words), words


def test_THE_CASE_a_named_formula_is_built_by_the_formula_lane_first(conv, clean_env, model, lane):
    assert sc.wants_script(NAMED)                       # the precondition: a script word sent it to the Pine lane
    client = model([built()])
    r = conv.converse(NAMED, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME], (r.get("gate"), r.get("reason"))
    assert r["ok"] is True and r["envelope"]["disposition"] == "change"


def test_CONTROL_without_the_naming_the_script_lane_is_first(conv, clean_env, model, lane):
    client = model([pine_declines(), js_writes()])
    conv.converse(UNNAMED, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client)[0] == sc.TOOL_NAME


def test_CONTROL_a_named_formula_decline_is_still_handed_on(conv, clean_env, model, lane):
    client = model([emits(env(0, [], disposition="unsupported", reply="A formula cannot hold that.")), js_writes()])
    r = conv.converse(NAMED, user_id="u1", view=empty_view(0), chart=AAPL, admin=True, accepts=ACCEPTS_JS)
    assert tools_called(client) == [dc.TOOL_NAME, sjs.TOOL_NAME]
    assert r["turn"] == "js"


def test_THE_CASE_one_js_lane_keeps_a_named_formula_lane_for_the_formula_lane(monkeypatch):
    """(2026-12-13, set A lane_specific-010) under the default one JavaScript lane, "Formula lane: ..." is the formula
    lane's (`one_lane_formula_reason`); CONTROL: the same maths unnamed is the JavaScript lane's."""
    monkeypatch.setenv("DOOR_ONE_LANE", "on")
    assert dc.one_lane_formula_reason(NAMED_LANE, None) == "named_formula"
    assert dc.one_lane_formula_reason(NAMED_LANE.split(": ", 1)[1], None) != "named_formula"

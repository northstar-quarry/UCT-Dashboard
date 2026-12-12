"""(2026-12-12, set A: ten replies called a green and red line "gold") the model is told the colour on the chart
(`definition_conversation.view_as_drawn`)."""
from __future__ import annotations

import copy
import json

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import call, conv, emits, env, model, num, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

GOLD, GREEN, RED = "#C9A84C", "#089981", "#F23645"
#: each rule as `colorRules.plotColorRule` writes it, and whether it colours every bar
RULES = [({"rule": "sign", "up": GREEN, "down": RED}, True), ({"rule": "rising", "up": GREEN, "down": RED}, True),
         ({"rule": "condition", "when": "x", "up": GREEN, "down": RED}, True),
         ({"rule": "ramp", "from": RED, "to": GREEN, "low": 0, "high": 100}, True), ({"rule": "imported"}, True),
         ({"rule": "states", "states": [{"color": GREEN}], "otherwise": RED}, True),
         ({"rule": "states", "states": [{"color": GREEN}]}, False)]


def _view(rule=None):
    v = view(2, [out("osc", call("sma", {"type": "series", "name": "close"}, num(20)), label="Stretch")])
    v["definition"]["outputs"][0]["presentation"] = {"style": "histogram", "color": GOLD, "width": 2, "hidden": False,
                                                     **({"colorRule": rule} if rule else {})}
    return v


def _look(v):
    return v["definition"]["outputs"][0]["presentation"]


@pytest.mark.parametrize("rule,every", RULES)
def test_THE_FINDING_a_ruled_line_is_never_told_as_its_base_colour(rule, every):
    given = _view(rule)
    before = copy.deepcopy(given)
    look = _look(dc.view_as_drawn(given))
    assert GOLD not in look["color"] and "colorRule" in look["color"] and look["colorRule"] == rule
    assert look["colorIfRuleRemoved" if every else "colorElsewhere"] == GOLD            # an edit can still read it
    assert ("every bar" in look["color"]) is every
    assert {k: look[k] for k in ("style", "width", "hidden")} == {"style": "histogram", "width": 2, "hidden": False}
    assert given == before                                                              # the door's own view stands


@pytest.mark.parametrize("v", [_view(), None, {}, {"empty": True}, {"definition": None}, {"definition": {"outputs": [None, 3]}}])
def test_CONTROL_a_plain_line_and_anything_odd_are_told_as_they_are(v):
    assert dc.view_as_drawn(v) == v


def test_a_plain_line_beside_a_ruled_one_keeps_its_colour_and_the_ruled_one_is_still_told_as_drawn():
    v = _view(RULES[0][0])
    plain = copy.deepcopy(_view()["definition"]["outputs"][0])
    v["definition"]["outputs"] = [plain, v["definition"]["outputs"][0]]
    told = dc.view_as_drawn(v)["definition"]["outputs"]
    assert told[0] == plain and "colorRule" in told[1]["presentation"]["color"]


def test_at_the_door_the_request_never_calls_a_ruled_line_by_its_base_colour(conv, clean_env, model):
    client = model([emits(env(2, [{"op": "set_style", "output": "osc", "width": 3}], reply="It is thicker."))] * 2)
    conv.converse("make it thicker", user_id="u1", view=_view(RULES[0][0]))
    sent = json.dumps(client.calls[0]["messages"])
    assert "its colorRule, on every bar" in sent and 'color\\\\": \\\\"' + GOLD not in sent and GREEN in sent

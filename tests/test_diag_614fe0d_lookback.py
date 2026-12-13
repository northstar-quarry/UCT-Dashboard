"""Grader diagnostics 614fe0d (2026-12-07), wrong refusal: the formula lane's lookback refusal is read off what produced
it (the lookback GATE, or the opening-range rule applying), never the wording. The model wrote "reaches back a whole
session" (no look-back / budget word), `_LANE_BUDGET_SENTENCE` missed it, and the member was told no.
Each rail below carries its own mutant in `ci/mutants/door-diag-614fe0d-lookback.json`.
"""
from __future__ import annotations

import httpx
import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_door_sweep_final2_classes_dec3 import provider, timed_out  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, empty_view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_script_conversation import lane  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


ASK = "15 min opening range breakout, mark only the first break each day"
#: phrasings with NO look-back / lookback / budget token: each must hand off all the same
PHRASINGS = ["The opening range already reaches back a whole session, so nothing can be wrapped around it.",
             "An opening range spans the entire session, so a first-break filter cannot be added on top of it.",
             "I can't keep only the first break here: the range itself covers the full day."]


@pytest.mark.parametrize("reply", PHRASINGS)
def test_LB_any_phrasing_of_the_opening_range_refusal_is_a_lookback_limit(reply):
    result = {"ok": True, "turn": "noop", "disposition": "unsupported", "reply": reply}
    assert dc.ok_with_lookback_limit(result, {}, ASK)
    assert dc.without_lookback_limit(result)["reply"] == dc.LOOKBACK_LIMIT_NOOP_REPLY


def test_LB_the_lookback_gate_refusing_an_attempt_is_a_lookback_limit_whatever_the_ask():
    trace = {"refusals": [{"gate": dc.LOOKBACK_GUARD, "reason": "x"}]}
    result = {"ok": True, "turn": "noop", "disposition": "answer", "reply": "That cannot be built."}
    assert dc.ok_with_lookback_limit(result, trace, "a 400 bar zscore of the 300 bar average")
    assert dc.ok_with_lookback_limit({"ok": False, "gate": dc.LOOKBACK_GUARD}, {}, "anything")


@pytest.mark.parametrize("result,ask", [
    ({"ok": True, "turn": "patch", "disposition": "change", "reply": "Built the opening range breakout."}, ASK),
    ({"ok": True, "turn": "noop", "disposition": "answer", "reply": "The opening range is the first 30 minutes."},
     "what is the opening range?"),
    ({"ok": True, "turn": "noop", "disposition": "unsupported", "reply": "UCT has no options data."}, "put call ratio"),
])
def test_LB_CONTROL_a_build_a_question_or_another_refusal_is_not_a_lookback_limit(result, ask):
    assert not dc.ok_with_lookback_limit(result, {}, ask)


def test_LB_the_reworded_refusal_goes_to_the_script_lane(conv, clean_env, provider, lane):
    client = provider([emits(env(0, [], disposition="answer", reply=PHRASINGS[0])),
                       timed_out(httpx.ReadTimeout("read"))])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), chart={"sym": "MSFT", "tf": "5m"}, admin=True,
                      accepts=["note.by", "offer", "script", "js"])
    names = [c["tools"][0]["name"] for c in client.calls]
    assert names == [dc.TOOL_NAME, sjs.TOOL_NAME], (names, r.get("gate"))
    assert "reaches back" not in str(r.get("reply") or r.get("reason") or "")

"""⛔ THE RULE ITSELF (2026-12-12): in a door turn of several calls, every later request of a conversation BEGINS with the
earlier request's messages exactly as sent, then the model's own answer exactly as it came.

Opus 5.5 ties a thinking block to the conversation that produced it (docs, Preserved thinking > prefix check): one earlier
word that differs can be a 400, or thinking about a conversation that never was. The local rig flattens a conversation to
text and can never show it, so it is held here, over the real code of every lane, with the call shape production runs.
Each case sends a first answer back for repair; a lane or a prompt that edits an earlier message fails its case."""
from types import SimpleNamespace as NS

import pytest

from api.services import door_call_shape as shape
from api.services import script_js_conversation as sjs
from tests.test_g1_picture_turn import PICTURE, vision_on  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, prose  # noqa: F401 -- fixture by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_picture_script_lanes import ACCEPTS, CHART, DECLINE, LINE_ONLY, PlanningClient, js_writes
from tests.test_p2_truth_server import empty_view
from tests.test_script_conversation import A_PATCH, TABLE_REQUEST, WRONG_VERSION, lane, writes  # noqa: F401 -- fixture by name


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


BAD_PATCH = env(7, A_PATCH["ops"])                         # written on a revision the view is not at: sent back


class Thinking(PlanningClient):
    """The scripted client, answering as Opus 5.5 does: a thinking block first, and an id no other answer has."""

    def __init__(self, answers):
        super().__init__(answers, LINE_ONLY)
        self.answered = []

    def create(self, **kwargs):
        n = len(self.calls)
        msg = super().create(**kwargs)
        if len(self.calls) == n:                            # the parts read or the compare: a conversation of its own
            return msg
        blocks = [NS(type="thinking", thinking="", signature=f"sig-{n}")]
        for b in msg.content:
            blocks.append(NS(**{**vars(b), **({"id": f"toolu_{n}"} if b.type == "tool_use" else {})}))
        self.answered.append([dict(vars(b)) for b in blocks])
        return NS(content=blocks, usage=msg.usage, stop_reason=msg.stop_reason)


@pytest.fixture
def door(monkeypatch, clean_env, lane):  # noqa: F811
    monkeypatch.setenv(shape.SHAPE_ENV, "auto")
    shape._REPLAY.clear()
    shape._FLOOR.clear()

    def arm(*answers):
        client = Thinking(list(answers))
        monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: client, raising=True)
        return client
    return arm


def held(client) -> int:
    """Assert the rule over every request; -> how many requests continued an earlier one."""
    went_on = 0
    for k, call in enumerate(client.calls):
        at = [i for i, m in enumerate(call["messages"]) if m["role"] == "assistant"]
        if not at:
            continue
        before = max((j for j in range(k) if client.calls[j]["tools"][0]["name"] == call["tools"][0]["name"]), default=None)
        assert before is not None, "an answer nobody gave"
        was = client.calls[before]["messages"]
        assert call["messages"][:len(was)] == was, f"request {k} changed what request {before} had said"
        answer = call["messages"][len(was)]
        assert answer["role"] == "assistant" and answer["content"][:len(client.answered[before])] == client.answered[before]
        assert call["system"] == client.calls[before]["system"] and call["tools"] == client.calls[before]["tools"]
        went_on += 1
    return went_on


def ask(conv, words, **kw):  # noqa: F811
    return conv.converse(words, user_id="u1", view=empty_view(0), chart=CHART, admin=True, accepts=ACCEPTS, **kw)


FORMULA = "Mark the days the close is above the 50 day average"


def test_the_formula_lane(conv, door):  # noqa: F811
    client = door(emits(BAD_PATCH), emits(A_PATCH))
    ask(conv, FORMULA)
    assert held(client) == 1


def test_the_formula_lane_after_a_reply_with_no_tool_call(conv, door):  # noqa: F811
    client = door(prose("I would build the average first."), emits(BAD_PATCH), emits(A_PATCH))
    ask(conv, FORMULA)
    assert held(client) == 2


def test_the_pine_lane(conv, door):  # noqa: F811
    client = door(writes(WRONG_VERSION), writes())
    ask(conv, TABLE_REQUEST)
    assert held(client) == 1


def test_the_javascript_lane(door, monkeypatch):
    from api.services import definition_concierge as dc
    from api.services.catalyst import cost_guard
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)     # called directly: no ledger was made
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    client = door(js_writes("var x = 1"), js_writes())
    sjs.js_turn("plot zones", user_id="u1", chart=CHART, cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1")
    assert held(client) == 1


def test_a_picture_in_the_formula_lane(conv, door, vision_on):  # noqa: F811
    client = door(emits(BAD_PATCH), emits(A_PATCH))
    ask(conv, "Recreate this indicator", image=PICTURE)
    assert held(client) >= 1
    assert any(b.get("type") == "image" for b in client.calls[-1]["messages"][0]["content"])      # still there, unchanged


def test_a_picture_in_the_javascript_lane(conv, door, vision_on):  # noqa: F811
    client = door(emits(DECLINE), js_writes("var x = 1"), js_writes())
    ask(conv, "Recreate this indicator", image=PICTURE)
    assert held(client) >= 1


def test_the_one_formula_door(door):
    """`/propose`: its own repair turns (`definition_concierge._repair_turns`)."""
    from api.services import definition_concierge as dc
    tool = dc.anthropic_tool()["name"]
    answer = NS(content=[NS(type="tool_use", id="x", name=tool, input={"ast": {}})], stop_reason="tool_use",
                usage=NS(input_tokens=1, output_tokens=1))
    client = door(answer, answer)
    messages = [{"role": "user", "content": "above the 50 day average"}]
    msg, *_ = dc._call_model(messages)
    dc._call_model(dc._repair_turns(messages, msg, {"ast": {}}, dc._Refused("model:no-tool", "again")))
    assert held(client) == 1


def test_CONTROL_the_rule_can_fail(conv, door, monkeypatch):  # noqa: F811
    """The fault this was written for: the lane's own copy of the conversation, sent as it is."""
    monkeypatch.setattr(shape, "replay", lambda messages: list(messages or []))
    client = door(emits(BAD_PATCH), emits(A_PATCH))
    ask(conv, FORMULA)
    with pytest.raises(AssertionError):
        held(client)

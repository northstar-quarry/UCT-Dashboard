"""AN EDIT OF NOTHING BUILT IS A BUILD (2026-12-11, 600-idea dev set A, lane L "unneeded question": style_heavy-024).

"Give the breakout markers ... a large upward triangle in gold" on an empty indicator was answered "there are no breakout
markers to restyle yet, tell me what a breakout should be", and nothing was built, though the reply itself named the
default it would use. Held: the formula lane is told (comprehension, no word list) to build the part at its common
default WITH the change asked, the default said; the door carries such a build. No paid calls.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import RSI14, conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name

ASK = "Give the breakout markers a rocket emoji style... ok no emoji, use a large upward triangle in gold"


def test_THE_RULE_is_in_what_the_turn_is_before_unsupported():
    p = dc.system_prompt()
    at, unsupported = p.find("AN EDIT OF NOTHING BUILT IS A BUILD"), p.find("* unsupported: the request")
    assert 0 < at < unsupported
    rule = dc.EDIT_OF_NOTHING_RULE
    assert "is a change: build that part at its common default" in rule
    assert "WITH the change asked" in rule and "`assumptions`" in rule
    assert "Never answer that there is nothing to change yet" in rule
    assert "kind or a judgement" in rule                 # the exception that keeps the clarifying question


def test_THE_DOOR_carries_the_build_of_a_style_asked_on_an_empty_indicator(conv, model):
    built = env(0, [{"op": "add_output", "key": "bo", "tree": RSI14, "label": "Breakout"}],
                reply="Gold triangles under each close above the prior 20-bar high.",
                assumptions=[{"text": "A breakout is the close crossing above the prior 20-bar high."}])
    client = model([emits(built)])
    r = conv.converse(ASK, user_id="u1", view=empty_view(0), authoring={"assumptions": [], "openQuestions": []})
    assert len(client.calls) == 1
    assert r["ok"] is True and r["envelope"]["disposition"] == "change"

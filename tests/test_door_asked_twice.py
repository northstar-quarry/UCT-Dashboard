"""2026-12-09 frontier run, "unneeded question" class (5 of 26 failures), reproduced with our OWN asks.

"Average the last 5 breakouts" was asked what a breakout is; the member answered "use median instead" and was asked
AGAIN; nothing was ever built. A question is asked once: a clarify while the last turn's question is still open is
repaired into a build with the first choice (`definition_conversation.check_asked_twice`).
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import (RSI14, conv, emits, empty_view, env, model)  # noqa: F401 -- fixtures by name

OPEN = {"assumptions": [], "openQuestions": [{"id": "breakout", "text": "What should count as a breakout?"}]}


def _clarify(text="What should count as a breakout?"):
    return {"disposition": "clarify", "ops": [], "questions": [{"id": "q", "text": text}]}


def test_a_second_question_while_one_is_open_is_refused_with_the_build_rule():
    with pytest.raises(dc._Refused) as e:
        dc.check_asked_twice(_clarify(), OPEN)
    assert e.value.gate == "envelope:asked-twice"
    assert "first choice" in e.value.detail and "do not ask again" in e.value.detail


@pytest.mark.parametrize("envelope,state", [
    (_clarify(), {"assumptions": [], "openQuestions": []}),          # the FIRST question stands
    (_clarify(), None),                                              # no state sent
    (_clarify(), {"openQuestions": "garbage"}),                      # malformed state: never raises
    (_clarify(), {"openQuestions": [{"id": "x"}]}),                  # an entry with no text
    ({"disposition": "change", "ops": [{"op": "x"}]}, OPEN),         # a build while a question is open
    ({"disposition": "answer", "ops": [], "reply": "r"}, OPEN)])     # an answer
def test_CONTROL_first_questions_builds_and_bad_state_stand(envelope, state):
    dc.check_asked_twice(envelope, state)


def test_the_turn_repairs_a_repeated_question_into_a_build(conv, model):
    built = env(0, [{"op": "add_output", "key": "rsi", "tree": RSI14, "label": "RSI"}])
    client = model([emits(env(0, questions=[{"id": "breakout", "text": "What counts as a breakout?"}])),
                    emits(built)])
    r = conv.converse("use median instead", user_id="u1", view=empty_view(0), authoring=OPEN)
    assert len(client.calls) == 2
    assert "do not ask again" in str(client.calls[1]["messages"])
    assert r["ok"] is True and r["envelope"]["disposition"] == "change"


def test_CONTROL_the_first_question_of_a_conversation_is_asked(conv, model):
    client = model([emits(env(0, questions=[{"id": "breakout", "text": "What counts as a breakout?"}]))])
    r = conv.converse("average the last 5 breakouts", user_id="u1", view=empty_view(0),
                      authoring={"assumptions": [], "openQuestions": []})
    assert len(client.calls) == 1
    assert r["ok"] is True and r["envelope"]["disposition"] == "clarify"

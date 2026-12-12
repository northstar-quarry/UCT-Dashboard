"""A KIND OR A QUALITY IS NOT AN INDICATOR (2026-12-11, 600-idea dev set A, lane L "no clarifying question").

"Make me a momentum indicator" was built as Momentum(10), "I want to see when a stock is tight" as three-weeks-tight,
"Show me the good breakouts" as a 52-week high on volume and "Give me a trend indicator for swing trading" as a
20/50/200 stack (ambiguous_clarify-001/-002/-003/-006): each a guess between builds that draw different things. The
member's answer then got a second question and was never built (-003, -006).

The model decides whether the words name an indicator (comprehension, never a word list): the formula lane's
instructions say a kind or a judgement with no rule is a question with a default first, and an answer is built. Held
here: the rule is in the MISSING INFORMATION part of the prompt (before the vocabulary), with its exceptions; the door
carries the model's first question to the member unchanged; and the member's answer to it is built, never asked again.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

from api.services import definition_conversation as dc
from tests.test_p2_truth_server import RSI14, conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name

QUESTION = {"id": "momentum_kind", "text": "Which momentum should it show?",
            "choices": ["ROC over 63 bars (default)", "RSI 14", "MACD 12/26/9"]}


def _prompt_section():
    p = dc.system_prompt()
    start, end = p.index("MISSING INFORMATION"), p.index("VOCABULARY")
    return p, start, end


def test_THE_RULE_is_in_the_missing_information_part_of_the_prompt():
    p, start, end = _prompt_section()
    at = p.find("A KIND OR A QUALITY IS NOT AN INDICATOR")
    assert start < at < end
    rule = dc.UNSETTLED_KIND_RULE
    assert rule in p
    # a question with a default first, never a guessed build
    assert "set disposition clarify" in rule and "ONE short question" in rule and "FIRST being the one" in rule
    assert "Do not pick one and build it" in rule


def test_THE_RULE_keeps_its_exceptions_so_it_never_asks_of_a_named_indicator_or_a_handed_over_choice():
    rule = dc.UNSETTLED_KIND_RULE
    assert "NOT for a named indicator or setup that has a standard definition" in rule
    assert "NOT for a number or a detail the words leave open" in rule
    assert "NOT for an edit of what is already built" in rule
    assert "leaves the choice to you" in rule and "build the first reading" in rule


def test_AN_ANSWER_is_built_with_defaults_for_what_it_leaves_open():
    rule = dc.UNSETTLED_KIND_RULE
    assert "AN ANSWER IS BUILT, NEVER ASKED AGAIN" in rule
    assert "Never answer a member's answer with another question" in rule
    assert "common default" in rule


def test_THE_DOOR_carries_the_models_question_with_its_choices_to_the_member(conv, model):
    client = model([emits(env(0, questions=[QUESTION],
                              reply="Say go and I'll build ROC over 63 bars."))])
    r = conv.converse("Make me a momentum indicator", user_id="u1", view=empty_view(0),
                      authoring={"assumptions": [], "openQuestions": []})
    assert len(client.calls) == 1
    assert r["ok"] is True and r["envelope"]["disposition"] == "clarify"
    asked = r["envelope"]["questions"][0]
    assert asked["choices"][0].startswith("ROC")
    assert not r["envelope"]["ops"]


def test_THE_ANSWER_to_the_open_question_is_built_not_asked_again(conv, model):
    built = env(0, [{"op": "add_output", "key": "rsi", "tree": RSI14, "label": "RSI"}])
    client = model([emits(env(0, questions=[{"id": "h", "text": "Which horizon?"}])), emits(built)])
    r = conv.converse("2-6 week holds", user_id="u1", view=empty_view(0),
                      authoring={"assumptions": [], "openQuestions": [QUESTION]})
    assert len(client.calls) == 2
    assert r["ok"] is True and r["envelope"]["disposition"] == "change"

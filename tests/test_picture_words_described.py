"""⭐⭐ (2026-12-10) A WORD THE VOCABULARY DECLINES IS A DESCRIPTION WHEN THE TURN SAYS WHAT IT MEANS.

A recreate-from-a-picture run sent a picture with the member's own summary of it. "A wider ribbon means a stronger
trend" listed "stronger" as not understood ("strong" could be RS, momentum or quality), "Market State
(Trending/Ranging)" as an unknown name, and the door asked "Which kind of moving average?" before any model call,
while the picture beside the words showed exactly what each draws. Held here:
  * on a picture turn a `concept:` word leaves `not_understood` and reaches the model as `picture_words`;
  * on a picture turn the door asks none of its own questions (the picture answers them; the choice is an assumption);
  * a request that DEFINES "strong" (or says a stronger trend) is not refused for it, on any turn;
  * a turn with no picture, and "strong" left undefined, are what they were.

The picture is the synthetic 8x4 PNG of `tests/fixtures/g1_picture_turn/`. No paid calls.
"""
from __future__ import annotations

import json

import pytest

from api.services import definition_conversation as dc
from tests.test_g1_picture_turn import PICTURE, SAID, ema_change, vision_on  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "SPY", "tf": "D"}
SUMMARY = ("A ribbon of moving averages that turns green above and red below. A wider ribbon means a stronger trend. "
           "A panel shows the Market State (Trending/Ranging).")


def notes_of(call):
    text = call["messages"][0]["content"][1]["text"]
    start = text.index("<uct_language_notes>") + len("<uct_language_notes>")
    return json.loads(text[start:text.index("</uct_language_notes>")])


def concept_gates(u):
    return [n.get("gate") for n in u.get("not_understood") or [] if str(n.get("gate") or "").startswith("concept:")]


def test_THE_FINDING_a_summary_beside_a_picture_lists_words_the_picture_answers():
    assert concept_gates(dc.understand_turn(SUMMARY, CHART, None))      # what the door reads without the picture


def test_on_a_picture_turn_those_words_reach_the_model_as_what_the_picture_draws(conv, clean_env, model, vision_on):
    client = model([emits(ema_change(SAID))])
    r = conv.converse(SUMMARY, user_id="u1", view=empty_view(0), chart=CHART, image=PICTURE)
    assert r["ok"] is True and r["turn"] == "patch" and len(client.calls) == 1, (r.get("gate"), r.get("asked"))
    assert not [n for n in r.get("not_understood") or [] if str(n.get("gate") or "").startswith("concept:")]
    words = notes_of(client.calls[0])["picture_words"]
    assert {w["phrase"] for w in words} >= {"Market State"} and all(w["rule"] == dc.PICTURE_WORD_RULE for w in words)


def test_on_a_picture_turn_the_door_asks_none_of_its_own_questions(conv, clean_env, model, vision_on):
    client = model([emits(ema_change(SAID))])
    r = conv.converse("Add ADL", user_id="u1", view=empty_view(0), chart=CHART,
                      image=PICTURE)
    assert r.get("asked_by") != "door" and len(client.calls) == 1, r.get("asked")


def test_CONTROL_the_same_words_with_NO_picture_are_asked_as_before(conv, clean_env, model):
    model([])
    r = conv.converse("Add ADL", user_id="u1", view=empty_view(0), chart=CHART)
    assert r.get("asked_by") == "door" and r.get("disposition") == "clarify"


@pytest.mark.parametrize("ask", ["A wider ribbon means a stronger trend",
                                 "colour it green when strong, strong when the RSI is above 60",
                                 "an RSI line where above 60 = strong"])
def test_a_request_that_defines_strong_is_not_refused_for_it(ask):
    u = dc.understand_turn(ask, CHART, None)
    assert u["refusal"] is None and "concept:ambiguous" not in concept_gates(u), (u["refusal"], u["not_understood"])


@pytest.mark.parametrize("ask", ["show strong stocks", "colour it green when strong", "buy strong names"])
def test_CONTROL_strong_left_undefined_is_still_asked(ask):
    u = dc.understand_turn(ask, CHART, None)
    gates = [(u.get("refusal") or {}).get("gate")] + concept_gates(u)
    assert "concept:ambiguous" in gates


def test_the_reading_is_untouched_without_concept_words_and_never_raises():
    plain = {"refusal": None, "not_understood": [{"phrase": "x", "gate": "unsupported:other"}], "notes": {}}
    assert dc.picture_words_described(plain) is plain
    refused = {"refusal": {"gate": "concept:ambiguous"}, "not_understood": []}
    assert dc.picture_words_described(refused) is refused
    assert dc.picture_words_described(None) is None


def test_on_a_picture_turn_a_setup_name_is_not_asked_either(conv, clean_env, model, vision_on):
    """Text alone: "mark a wedge drop" is asked with no call (`trader_terms`). Beside a picture, the picture shows it."""
    client = model([emits(ema_change(SAID))])
    r = conv.converse("mark a wedge drop", user_id="u1", view=empty_view(0), chart=CHART, image=PICTURE)
    assert r.get("asked_by") != "door" and len(client.calls) == 1, r.get("asked")

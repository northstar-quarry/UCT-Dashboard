"""A question about a SAVED indicator's value on a ticker, typed into Create Indicator (live check 2026-11-30).

"what does my saved indicator ATR Extension say on NVDA" reached the assistant, which can only build and explain the
indicator being made, and the member read an honest refusal. The H15 capability `definition.valueOn` answers it. The
door now RECOGNISES the question (`saved_value_ask`, a closed-form reader: the whole message, with "my") and hands the
member's two words to the browser, which answers with that capability's own path (`authoringSession.modelTurn` ->
`definitionValue.answerValue`): G11's server cells, its refusals, its proof line. Nothing is computed here.

CLAIMED:
  * the question's shapes are read, and every other request is left to the assistant (wrong one way only: by not
    answering): "on it", "my indicator", "make my RSI on SPY", a question with no "my";
  * a browser that answers one gets the door's answer, with NO model call and nothing spent; the reply only says
    what is being read; the envelope is a plain `answer` (nothing changes);
  * any other browser (no `saved_value` in `accepts`) gets exactly what it always got: the assistant's turn.
Mutation-proved: ci/mutants/labels-columns-ask.json.
"""
from __future__ import annotations

import pytest

from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

CHART = {"sym": "NVDA", "tf": "D"}
ACCEPTS = ["note.by", "offer", "saved_value"]


@pytest.mark.parametrize("words, indicator, ticker", [
    ("what does my saved indicator ATR Extension say on NVDA", "ATR Extension", "NVDA"),
    ("What's my Oops Reversal reading on $tsla?", "Oops Reversal", "TSLA"),
    ("what is my Tight Pullback on NVDA", "Tight Pullback", "NVDA"),
    ('what does my indicator called "Follow-Through Day" show for AAPL today?', "Follow-Through Day", "AAPL"),
    ("how does my Volume on Breakout look on NVDA", "Volume on Breakout", "NVDA"),
    ("what is my saved indicator Oops Reversal saying on amd?", "Oops Reversal", "AMD"),
    ("what does my ATR say on BRK.B", "ATR", "BRK.B"),
])
def test_the_question_is_read(conv, words, indicator, ticker):
    assert conv.saved_value_ask(words) == {"indicator": indicator, "ticker": ticker}


@pytest.mark.parametrize("words", [
    "what does my RSI say on it",                       # no ticker
    "what does my indicator show on SPY",               # the indicator being built, not a saved one
    "what does my formula look like on SPY",
    "make my RSI on SPY",                               # a build request
    "what does the ATR Extension say on NVDA",          # not "my"
    "plot RSI 14 and mark when it crosses 70",
    "what does my ATR Extension say on NVDA and also add a 20 EMA to it please",    # more than the question
    "",
    None,
    "what does my " + "x" * 200 + " say on NVDA",       # past the bound
])
def test_anything_else_is_left_to_the_assistant(conv, words):
    assert conv.saved_value_ask(words) is None


def test_THE_FINDING_a_browser_that_answers_one_gets_the_doors_hand_off_with_no_model_call(conv, clean_env, model):
    client = model([])
    r = conv.converse("what does my saved indicator ATR Extension say on NVDA", user_id="u1", view=empty_view(3),
                      chart=CHART, accepts=ACCEPTS)
    assert client.calls == [] and r["cost_usd"] == 0.0 and r["attempts"] == 0
    assert r["ok"] is True and r["disposition"] == "answer" and r["turn"] == "saved_value"
    assert r["saved_value"] == {"indicator": "ATR Extension", "ticker": "NVDA"}
    assert r["envelope"] == {"contract": conv.PATCH_CONTRACT, "baseRevision": 3, "ops": [], "disposition": "answer",
                             "reply": "Reading your saved indicator “ATR Extension” on NVDA."}
    assert "data_gap" not in r


def test_CONTROL_any_other_browser_gets_the_assistants_turn_as_before(conv, clean_env, model):
    client = model([emits(env(0, reply="I can only build the indicator in front of me."))])
    r = conv.converse("what does my saved indicator ATR Extension say on NVDA", user_id="u1", view=empty_view(0),
                      chart=CHART, accepts=["note.by", "offer"])
    assert len(client.calls) == 1
    assert "saved_value" not in r and r.get("turn") != "saved_value"


def test_a_view_that_cannot_carry_an_answer_is_left_to_the_door_as_before(conv):
    assert conv.saved_value_turn({"indicator": "ATR", "ticker": "NVDA"}, {"revision": -1}) is None
    assert conv.saved_value_turn({"indicator": "ATR", "ticker": "NVDA"}, None) is None

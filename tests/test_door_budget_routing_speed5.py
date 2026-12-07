"""speed5 (2026-12-07, diag a8476a4): a state-routed ask is heavy; a JavaScript call after another model call is a hand-off.

Mutants this file must kill:
  BR-1 drop `or needs_state(text)` from `output_budget.is_heavy`            -> test_a_state_ask_is_heavy
  BR-2 `spent_a_call` always False                                          -> test_spent_a_call_reads_the_ledger
  BR-3 drop the `trace["handed_off"] = True` guard from `js()`             -> test_js_marks_a_hand_off_after_a_call
"""
import inspect
import re

from api.services import definition_conversation as conv
from api.services import output_budget as ob

#: 2 parts, no heavy word, no structure: heavy ONLY because it needs running state (enter ... exit)
STATE_ASK = "mark an entry when RSI crosses above 30 and the exit when it crosses below 70"


def test_a_state_ask_is_heavy():
    assert ob.needs_state(STATE_ASK)
    assert not ob.structures(STATE_ASK) and ob.parts_asked(STATE_ASK) < ob.MANY_PARTS
    assert ob.is_heavy(STATE_ASK)
    assert ob.budget_text(STATE_ASK).strip().startswith("OUTPUT BUDGET")


def test_a_plain_ask_is_still_light():
    assert not ob.is_heavy("plot the 20 EMA")
    assert ob.budget_text("plot the 20 EMA") == ""


def test_spent_a_call_reads_the_ledger():
    assert conv.spent_a_call([{"input_tokens": 10, "output_tokens": 500}])
    assert not conv.spent_a_call([])
    assert not conv.spent_a_call(None)
    assert not conv.spent_a_call(["a quoted name", 3])


def test_js_marks_a_hand_off_after_a_call():
    src = inspect.getsource(conv)
    body = re.search(r"\n    def js\(refused_js=None.*?\n        return sjs\.js_turn\(", src, re.S)
    assert body, "the door's js() helper moved"
    assert re.search(r"if spent_a_call\(calls\):\s*\n\s*trace\[\"handed_off\"\] = True", body.group(0))


def test_a_hand_off_budgets_the_js_call_whatever_the_words():
    assert ob.budget_text("plot the 20 EMA", handoff=True).strip().startswith("OUTPUT BUDGET")

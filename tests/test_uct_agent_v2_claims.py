"""v2 arming blocker #4: a v2 reply that CLAIMS an action when no step ran is never shown as done.

turn_v2._final already runs the server's existing claim detector (turn._CLAIMS_WITHOUT_ACTION, the same rule v1
applies to a talk answer) on any turn in which nothing was applied, and replaces the claim with turn.NOTHING_DONE.
With #4110, a stepless turn whose reply was replaced is `unplanned` + `unplanned_said`, so the browser accounts it as
not-planned and adds no second sentence. No new word list: these pins reuse the existing claim class only.

KNOWN GAP (recorded so a change is seen, AUDIT decision pending): a bare past-tense word the claim class does not
cover ("Updated.") is served as the model wrote it and accounted `answered`. The only existing pattern that matches it
(turn._CLAIMS_DONE, applied to plans) also matches real information answers ("Updated guidance came out Tuesday.",
"Changed hands at 50."), which is why turn.py keeps it off answers (its measured 2026-10-11 over-match).
"""
from __future__ import annotations

import pytest

from api.services.uct_agent import turn, turn_v2 as v2
from tests.test_uct_agent_planner_v2 import _flags, resp, run, scripted, text, tool_use, waiter  # noqa: F401  (_flags: autouse)


def _stepless(reply):
    return run(scripted(resp(text(reply))), message="add aapl to my swing list")["envelope"]


@pytest.mark.parametrize("claim", ["All set.", "Done, I've added AAPL.", "Done — added it.", "I've added AAPL to Swing.",
                                   "Added AAPL to your Swing list."])
def test_a_stepless_claim_is_replaced_and_accounted_not_planned(claim):
    assert turn._CLAIMS_WITHOUT_ACTION.match(claim)                    # the EXISTING claim class decides (no new words)
    e = _stepless(claim)
    assert e["reply"] == turn.NOTHING_DONE                             # the member is told nothing changed, never the claim
    assert e["unplanned"] is True and e["unplanned_said"] is True      # not-planned in the browser, no second sentence
    assert "answered" not in e


@pytest.mark.parametrize("answer", ["AAPL is above its 50-day.", "Updated guidance came out Tuesday.", "Changed hands at 50 on the open."])
def test_an_information_answer_is_answered_and_kept(answer):
    e = _stepless(answer)
    assert e["reply"] == answer and e["answered"] is True and "unplanned" not in e


def test_a_claim_after_a_real_landed_step_is_unchanged():
    c = scripted(resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "s1")), resp(text("All set.")))
    e = run(c, waiter({"status": "done"}))["envelope"]
    assert e["reply"] == "All set."                                    # a step landed: its receipt backs the words
    assert "unplanned" not in e and "answered" not in e


def test_a_claim_after_a_refused_step_is_replaced_but_the_step_accounts_itself():
    c = scripted(resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}}, "s1")), resp(text("All set.")))
    e = run(c, waiter({"status": "refused", "refusal": "that chart is protected"}))["envelope"]
    assert e["reply"] == turn.NOTHING_DONE                             # nothing applied: never "All set."
    assert "unplanned" not in e and "answered" not in e                # a step ran: its own refusal accounts the turn


def test_KNOWN_GAP_a_bare_past_tense_word_outside_the_claim_class_is_served_and_answered():
    assert not turn._CLAIMS_WITHOUT_ACTION.match("Updated.") and turn._CLAIMS_DONE.match("Updated.")
    assert turn._CLAIMS_DONE.match("Updated guidance came out Tuesday.")   # why _CLAIMS_DONE stays off answers
    e = _stepless("Updated.")
    assert e["reply"] == "Updated." and e["answered"] is True

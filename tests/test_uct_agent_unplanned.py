"""PR-A (prose-only omission, design C:/w/DESIGN-PROSE-ONLY-OMISSION-1206.md, case (a)).

sanitize_envelope serves a plan the model itself made apply/propose with no op left as its reply, MARKED `unplanned`
(and `unplanned_said` when the reply already says nothing was done). The flag goes server -> browser only: no prompt
text changes, and the stored/replayed history never carries it. Planner v2 has no disposition, so it never sets it.
"""
from __future__ import annotations

import time

import pytest

from api.services.uct_agent import turn, turn_v2

OP = {"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}


def env(disposition, ops=(), reply="", question=None):
    return {"disposition": disposition, "reply": reply, "question": question, "ops": list(ops),
            "unsupported_category": None, "research": None}


@pytest.mark.parametrize("disp", ["apply", "propose"])
def test_empty_apply_or_propose_is_served_as_its_reply_marked_unplanned(disp):
    out = turn.sanitize_envelope(env(disp, reply="Sure."), {"c1"})
    assert out["disposition"] == "answer" and out["reply"] == "Sure." and out["ops"] == []
    assert out["unplanned"] is True and "unplanned_said" not in out


@pytest.mark.parametrize("e", [
    env("answer", reply="RSI is a momentum oscillator."),                                         # a genuine answer
    env("clarify", question={"text": "Which chart do you mean?", "choices": []}),                 # an ask
    env("unsupported", reply="I can't send email yet."),
    env("apply", ops=[OP]),                                                                         # a plan with an op
    env("propose", ops=[OP], reply=""),
])
def test_only_the_models_own_empty_plan_is_flagged(e):
    out = turn.sanitize_envelope(e, {"c1"})
    assert "unplanned" not in out and "unplanned_said" not in out


def test_a_claim_already_replaced_by_nothing_done_is_unplanned_said():
    out = turn.sanitize_envelope(env("apply", reply="I've added the 20 EMA to your chart."), {"c1"})
    assert out["reply"] == turn.NOTHING_DONE
    assert out["unplanned"] is True and out["unplanned_said"] is True


def test_an_announced_lookup_replaced_by_nothing_looked_up_is_unplanned_said():
    out = turn.sanitize_envelope(env("apply", reply="Checking NVDA's daily setup now."), {"c1"})
    assert out["reply"] == turn.NOTHING_LOOKED_UP
    assert out["unplanned"] is True and out["unplanned_said"] is True


def test_an_empty_plan_with_no_words_stays_the_unreadable_refusal():
    with pytest.raises(turn.TurnError):                    # already said by the browser's FAILED sentence (no envelope)
        turn.sanitize_envelope(env("apply"), {"c1"})


def test_v2_final_never_carries_the_flag():
    state = {"usage": {"citations": []}, "started": time.monotonic(), "round": 1, "steps": [], "spent": 0.0, "token": "t"}
    out = turn_v2._final(state, "Sure.")
    assert out["envelope"]["disposition"] == "answer"
    assert "unplanned" not in out["envelope"] and "unplanned_said" not in out["envelope"]


def test_the_flag_never_reaches_the_models_history():
    rows = [{"role": "member", "text": "tidy up my setup"},
            {"role": "agent", "text": "Sure.", "data": {"envelope": {"disposition": "answer", "unplanned": True}}}]
    msgs = turn.history_messages(rows)
    assert msgs[-1] == {"role": "assistant", "content": "Sure."}
    assert "unplanned" not in repr(msgs)

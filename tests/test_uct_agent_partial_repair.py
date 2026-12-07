"""PARTIAL-PLAN REPAIR (DESIGN-PARTIAL-PLAN-REPAIR-1207.md): a6_partial_plan in #4074's closed fault set.

The model DECLARED (#4095 `asked_for: "change"`, `changes: N`) more changes than it planned write ops, with none batched. It gets
#4074's ONE repair round with a numbers-only error. On only when UCT_AGENT_PARTIAL_REPAIR, UCT_AGENT_PLAN_REPAIR and
UCT_AGENT_ASKED_FOR are all "1". Under-fires (a batched op or an undeclared count is never repaired); the ref-shift door holds;
a repaired plan that writes a target the partial plan did not name is a card; still partial after the repair: #4095's line.
No paid call: every model response is a fake (tests.test_uct_agent.caller_of).
"""
from __future__ import annotations

import pytest

from api.services.uct_agent import turn
from tests.test_uct_agent import CAPS, CTX, _resp, caller_of, env

CTX_TWO = {**CTX, "charts": [{"ref": "c1", "label": "Chart (SPY)", "symbol": "SPY"}, {"ref": "c2", "label": "Chart (QQQ)", "symbol": "QQQ"}]}
BARS1 = {"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}
LINE1 = {"action": "chart.setType", "target": "c1", "args": {"type": "line"}}
BARS2 = {"action": "chart.setType", "target": "c2", "args": {"type": "bars"}}
FLAGS = (turn.PARTIAL_REPAIR_ENV, turn.PLAN_REPAIR_ENV, turn.ASKED_FOR_ENV)


def decl(e, asked_for="change", changes=None):
    return {**e, **({"asked_for": asked_for} if asked_for is not None else {}), **({"changes": changes} if changes is not None else {})}


@pytest.fixture(autouse=True)
def _base(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    monkeypatch.delenv(turn.NL1_ENV, raising=False)
    for f in FLAGS:
        monkeypatch.setenv(f, "1")


def run(c, message="make both charts bars", context=CTX_TWO):
    return turn.run_turn(message=message, context=context, history=[], capabilities=CAPS, caller=c)


def test_the_flag_needs_all_three(monkeypatch):
    assert turn.partial_repair_enabled() is True
    for f in FLAGS:
        monkeypatch.setenv(f, "true")
        assert turn.partial_repair_enabled() is False
        monkeypatch.setenv(f, "1")
    assert turn.partial_repair_enabled() is True


def test_a_declared_partial_plan_gets_one_repair_round_and_the_whole_plan_runs():
    c = caller_of(_resp(decl(env("apply", ops=[BARS1]), changes=2)), _resp(decl(env("apply", ops=[BARS1, LINE1]), changes=2)))
    out = run(c)
    assert len(c.calls) == 2 and out["usage"]["repair_cause"] == ["a6_partial_plan"]
    sent = c.calls[1]["messages"][-1]["content"]
    assert "validation_error" in sent and "declared 2 separate changes but planned 1" in sent
    assert "both charts" not in sent                       # numbers only: never the member's words
    assert out["envelope"]["disposition"] == "apply" and out["envelope"]["ops"] == [BARS1, LINE1]   # same target: applies
    assert "partial_planned" not in out["envelope"]


@pytest.mark.parametrize("off", FLAGS)
def test_each_flag_off_means_no_repair_and_4095_alone(monkeypatch, off):
    monkeypatch.delenv(off, raising=False)
    c = caller_of(_resp(decl(env("apply", ops=[BARS1]), changes=2)), _resp(decl(env("apply", ops=[BARS1, LINE1]), changes=2)))
    out = run(c)
    assert len(c.calls) == 1 and "repair_cause" not in out["usage"]
    # #4095's line still speaks whenever its own flag is on
    assert bool(out["envelope"].get("partial_planned")) is (off != turn.ASKED_FOR_ENV)


def test_under_fire_a_batched_write_or_an_undeclared_count_is_never_repaired():
    batched = {"action": "chart.setType", "target": "c1", "args": {"type": ["bars"]}}
    for first in (decl(env("apply", ops=[batched]), changes=3), decl(env("apply", ops=[BARS1])), decl(env("apply", ops=[BARS1]), asked_for=None, changes=2),
                  decl(env("apply", ops=[BARS1]), asked_for="information", changes=2)):
        c = caller_of(_resp(first), _resp(decl(env("apply", ops=[BARS1, LINE1]), changes=2)))
        out = run(c)
        # (the batched op here is also off its schema, so #4074's a4 may repair it; a6 itself never fires)
        assert "a6_partial_plan" not in (out["usage"].get("plan_fault") or [])
        assert "a6_partial_plan" not in (out["usage"].get("repair_cause") or [])
    # a schema-valid batched op, checked on the fault reader itself: no a6
    many = {"action": "chart.setType", "target": "c1", "args": {"type": "bars", "extra": ["x"]}}
    assert turn.certainly_partial([many], 3) is None and turn.certainly_partial([BARS1], 3) == 1


def test_a_count_met_is_not_repaired():
    c = caller_of(_resp(decl(env("apply", ops=[BARS1, BARS2]), changes=2)), _resp(env("apply", ops=[BARS1])))
    out = run(c)
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"]


def test_a_repaired_plan_that_adds_a_write_on_a_new_target_is_a_card_never_applied():
    c = caller_of(_resp(decl(env("apply", ops=[BARS1]), changes=2)), _resp(decl(env("apply", ops=[BARS1, BARS2]), changes=2)))
    out = run(c)
    assert out["usage"]["repair_cause"] == ["a6_partial_plan"]
    assert out["envelope"]["disposition"] == "propose" and out["envelope"]["ops"] == [BARS1, BARS2]


def test_still_partial_after_the_repair_the_4095_line_is_said_and_there_is_no_second_round():
    c = caller_of(_resp(decl(env("apply", ops=[BARS1]), changes=3)), _resp(decl(env("apply", ops=[BARS1, LINE1]), changes=3)),
                  _resp(env("apply", ops=[BARS1])))
    out = run(c)
    assert len(c.calls) == 2
    assert out["envelope"].get("partial_planned") is True


def test_the_ref_shift_door_a_partial_plan_with_an_unknown_ref_is_never_repaired():
    ghost = {"action": "chart.setType", "target": "c9", "args": {"type": "bars"}}
    c = caller_of(_resp(decl(env("apply", ops=[ghost]), changes=2)), _resp(decl(env("apply", ops=[BARS1, BARS2]), changes=2)))
    try:
        out = run(c)
        assert "a6_partial_plan" not in (out["usage"].get("plan_fault") or [])
    except turn.TurnError:
        pass
    assert len(c.calls) == 1


def test_plan_faults_is_unchanged_with_the_flag_off(monkeypatch):
    monkeypatch.delenv(turn.PARTIAL_REPAIR_ENV, raising=False)
    e = decl(env("apply", ops=[BARS1]), changes=2)
    assert turn.plan_faults(e, CAPS, {"c1", "c2"}) == ([], [])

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


def run(c, message="make both charts bars", context=CTX_TWO, capabilities=CAPS, **kw):
    return turn.run_turn(message=message, context=context, history=[], capabilities=capabilities, caller=c, **kw)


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
    # Q1 (joint review): a completed a6 repair ADDS a write, so it is a card the member confirms, even on the same target
    assert out["envelope"]["disposition"] == "propose" and out["envelope"]["ops"] == [BARS1, LINE1]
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


# ── AUDIT-2 (#4161): single-flag-off, unparseable counts, batched ops, one round total ──────────────────────────────────
PARTIAL = decl(env("apply", ops=[BARS1]), changes=2)


@pytest.mark.parametrize("off", FLAGS)
def test_each_single_flag_off_no_a6_and_plan_faults_is_byte_identical_to_a6_off(monkeypatch, off):
    monkeypatch.delenv(turn.PARTIAL_REPAIR_ENV, raising=False)
    baseline = turn.plan_faults(PARTIAL, CAPS, {"c1", "c2"})          # a6 off: the faults #4074 alone reads
    for f in FLAGS:
        monkeypatch.setenv(f, "1")
    assert turn.plan_faults(PARTIAL, CAPS, {"c1", "c2"})[0] == ["a6_partial_plan"]   # all three on: a6
    monkeypatch.delenv(off, raising=False)
    assert turn.partial_repair_enabled() is False
    assert turn.plan_faults(PARTIAL, CAPS, {"c1", "c2"}) == baseline


@pytest.mark.parametrize("changes", ["2", 2.5, True, 0, -1, turn.MAX_DECLARED_CHANGES + 1, None, [2], {"n": 2}])
def test_an_unparseable_changes_value_never_fires_a6(changes):
    e = {**env("apply", ops=[BARS1]), "asked_for": "change", "changes": changes}
    assert "a6_partial_plan" not in turn.plan_faults(e, CAPS, {"c1", "c2"})[0]
    c = caller_of(_resp(e), _resp(decl(env("apply", ops=[BARS1, LINE1]), changes=2)))
    out = run(c)
    assert len(c.calls) == 1 and "repair_cause" not in out["usage"]


WL_ADD = {"name": "watchlist.add", "domain": "watchlist", "target": "watchlist", "risk": "local", "reversible": True,
          "summary": "Add symbols to a watchlist.", "hints": None,
          "args": {"type": "object", "properties": {"symbols": {"type": "array", "items": {"type": "string"}}},
                   "required": ["symbols"], "additionalProperties": False}}


def test_a6_never_fires_on_a_schema_valid_batched_op():
    ctx = {**CTX_TWO, "watchlists": [{"ref": "w1", "label": "Swing"}]}
    batched = {"action": "watchlist.add", "target": "w1", "args": {"symbols": ["AAPL", "MSFT", "NVDA"]}}
    e = decl(env("apply", ops=[batched]), changes=3)
    assert turn.plan_faults(e, CAPS + [WL_ADD], {"c1", "c2", "w1"}) == ([], [])     # valid, batched: nothing to repair
    c = caller_of(_resp(e), _resp(env("apply", ops=[batched])))
    out = run(c, context=ctx, capabilities=CAPS + [WL_ADD])
    assert len(c.calls) == 1 and "plan_fault" not in out["usage"]


BAD_TYPE = {"action": "chart.setType", "target": "c1", "args": {"type": "squiggles"}}


def test_one_round_total_a6_beside_a4_is_one_shared_round_and_never_a_second():
    # the first reply has an a4 fault AND is partial: ONE round carries both causes; a still-faulted repair is never repaired again
    first = decl(env("apply", ops=[BAD_TYPE]), changes=2)
    c = caller_of(_resp(first), _resp(decl(env("apply", ops=[BARS1]), changes=2)), _resp(decl(env("apply", ops=[BARS1, LINE1]), changes=2)))
    out = run(c)
    assert len(c.calls) == 2                                              # one round, never a third call
    assert set(out["usage"]["repair_cause"]) == {"a4_args_schema", "a6_partial_plan"}
    assert out["envelope"].get("partial_planned") is True                # still partial after the round: said (#4095)


def test_a6_after_another_repair_round_never_adds_a_second_one():
    # #4074's a1 repair spends the round; a repaired reply that is partial is said (#4095), never repaired again
    c = caller_of(_resp(decl(env("apply", ops=[], reply="Sure."), changes=2)), _resp(decl(env("apply", ops=[BARS1]), changes=2)),
                  _resp(decl(env("apply", ops=[BARS1, LINE1]), changes=2)))
    out = run(c)
    assert len(c.calls) == 2 and out["usage"]["repair_cause"] == ["a1_empty_plan"]
    assert out["envelope"].get("partial_planned") is True


class _Meter:
    def __init__(self, left=2, affords=True):
        self.left, self.ok = left, affords

    def calls_left(self):
        return self.left

    def affords(self, *a):
        return self.ok

    def call(self, category, fn, **kw):
        return fn(**kw)


@pytest.mark.parametrize("meter,why", [(_Meter(left=0), "no_call"), (_Meter(left=1, affords=False), "turn_cap")])
def test_a6_obeys_the_same_ceilings_no_call_left_or_over_the_turn_cap(monkeypatch, meter, why):
    monkeypatch.setattr(turn, "_paid", lambda m, category, fn, **kw: fn(**kw))
    c = caller_of(_resp(PARTIAL), _resp(decl(env("apply", ops=[BARS1, LINE1]), changes=2)))
    out = run(c, meter=meter)
    assert len(c.calls) == 1 and out["usage"]["repair_skipped"] == why and "repaired" not in out["usage"]
    assert out["envelope"].get("partial_planned") is True                # said instead (#4095)


# ── blind review X9 (#4161 HOLD): a knowledge op is never counted as a write ─────────────────────────────────────────
KNOW = {"action": "playbook.lookup", "target": "c1", "args": {"query": "breakout"}}   # a knowledge action (frame.ACTION_PREFIX)


def test_a_knowledge_op_is_not_a_write_so_one_write_plus_one_knowledge_op_against_two_declared_changes_is_partial():
    """certainly_partial counts WRITES only: a knowledge op (playbook.*) is not one. 1 write + 1 knowledge op with changes=2 is
    certainly partial, so a6 fires and the #4095 line (partial_planned) is set. Killed mutant X9: dropping the knowledge filter
    counts the knowledge op as a second write, and the plan reads as complete."""
    from api.services.uct_agent.knowledge import frame
    assert frame.is_knowledge_action(KNOW["action"]) and turn.DATA_READ_ACTIONS.isdisjoint({KNOW["action"]})
    assert turn.certainly_partial([BARS1, KNOW], 2) == 1
    plan = decl(env("apply", ops=[BARS1, KNOW]), changes=2)
    assert "a6_partial_plan" in turn.plan_faults(plan, CAPS, {"c1", "c2"})[0]
    marked = turn.mark_intent({"disposition": "apply", "ops": [BARS1, KNOW], "reply": ""}, plan)
    assert marked.get("partial_planned") is True


# ── B1 (joint review of #4161): the model's ops are COMPACT by default ({action, target, args_json}) ───────────────────
import json as _json  # noqa: E402


def compact(o):
    return {"action": o["action"], "target": o["target"], "args_json": _json.dumps(o["args"])}


def test_compact_a_single_op_against_two_declared_changes_fires_a6():
    plan = decl(env("apply", ops=[compact(BARS1)]), changes=2)
    assert turn.certainly_partial(plan["ops"], 2) == 1
    assert "a6_partial_plan" in turn.plan_faults(plan, CAPS, {"c1", "c2"})[0]


def test_compact_a_two_op_plan_against_three_declared_changes_fires_a6():
    plan = decl(env("apply", ops=[compact(BARS1), compact(BARS2)]), changes=3)
    codes, errors = turn.plan_faults(plan, CAPS, {"c1", "c2"})
    assert "a6_partial_plan" in codes and any("declared 3 separate changes but planned 2" in e for e in errors)


@pytest.mark.parametrize("inner", [["bars", "line"], {"type": "bars"}])
def test_compact_a_batched_op_a_list_or_object_inside_args_json_never_fires_a6(inner):
    op = {"action": "chart.setType", "target": "c1", "args_json": _json.dumps({"type": inner})}
    plan = decl(env("apply", ops=[op]), changes=2)
    assert turn.certainly_partial(plan["ops"], 2) is None
    assert "a6_partial_plan" not in turn.plan_faults(plan, CAPS, {"c1", "c2"})[0]


def test_compact_the_repair_round_fires_and_the_completed_plan_is_a_card():
    c = caller_of(_resp(decl(env("apply", ops=[compact(BARS1)]), changes=2)),
                  _resp(decl(env("apply", ops=[compact(BARS1), compact(BARS2)]), changes=2)))
    out = run(c)
    assert len(c.calls) == 2 and out["usage"]["repair_cause"] == ["a6_partial_plan"]
    assert out["envelope"]["disposition"] == "propose"
    assert [(o["action"], o["target"]) for o in out["envelope"]["ops"]] == [("chart.setType", "c1"), ("chart.setType", "c2")]


# ── Q1 (joint review): every write an a6 repair ADDS is a card, compared as a MULTISET of (action, target) ─────────────
TF1 = {"action": "chart.setTimeframe", "target": "c1", "args": {"timeframe": "W"}}


def test_q1_a_new_action_on_a_target_the_partial_plan_named_is_a_card():
    usage = {"repair_cause": ["a6_partial_plan"]}
    env_ = {"disposition": "apply", "ops": [BARS1, TF1]}
    assert turn.clamp_repair(env_, usage, {"c1"}, [("chart.setType", "c1")])["disposition"] == "propose"


def test_q1_an_exact_duplicate_write_is_added_so_it_is_a_card():
    usage = {"repair_cause": ["a6_partial_plan"]}
    env_ = {"disposition": "apply", "ops": [BARS1, BARS1]}
    assert turn.clamp_repair(env_, usage, {"c1"}, [("chart.setType", "c1")])["disposition"] == "propose"


def test_q1_a_repair_that_adds_no_write_is_not_clamped_by_a6():
    usage = {"repair_cause": ["a6_partial_plan"]}
    env_ = {"disposition": "apply", "ops": [BARS1]}
    assert turn.clamp_repair(env_, usage, {"c1"}, [("chart.setType", "c1")])["disposition"] == "apply"


# ── blind review (#4161 ba16dcda HOLD): an a6 repair that ADDS no write stays APPLY, on BOTH return paths ───────────────
def test_main_path_an_a6_repair_whose_writes_equal_the_partial_plans_stays_apply():
    """The repaired plan's write multiset EQUALS the partial plan's (the model re-planned the same op): nothing was added, so
    the clamp leaves it APPLY (and #4095's line says it is still partial). Kills CS-main (the main path's clamp called
    without repair_writes) and RW-empty (repair_writes left empty)."""
    c = caller_of(_resp(decl(env("apply", ops=[BARS1]), changes=2)), _resp(decl(env("apply", ops=[BARS1]), changes=2)))
    out = run(c)
    assert len(c.calls) == 2 and out["usage"]["repair_cause"] == ["a6_partial_plan"]
    assert out["envelope"]["disposition"] == "apply" and out["envelope"]["ops"] == [BARS1]
    assert out["envelope"].get("partial_planned") is True


def test_pre_research_path_an_a6_repair_whose_writes_equal_the_partial_plans_stays_apply(monkeypatch):
    """The mixed research + change return path (the change planned before the research runs). With MAX_RESEARCH_CALLS = 1 a
    repaired plan cannot also research; MAX_RESEARCH_CALLS = 2 reaches the path: round 0 partial (a6 repair), round 1 the same
    write + research, round 2 the researched answer. Kills CS-pre (the pre-research clamp called without repair_writes) and
    RW-empty."""
    monkeypatch.setattr(turn, "MAX_RESEARCH_CALLS", 2)
    monkeypatch.setattr(turn, "_research", lambda q, r: {"answer": "SPY moved on a report.", "citations": ["https://x"]})
    ask = {"query": "why is SPY moving today", "recency": "day"}
    c = caller_of(_resp(decl(env("apply", ops=[BARS1], reply="Checking.", research=ask), changes=2)),
                  _resp(decl(env("apply", ops=[BARS1], reply="Checking.", research=ask), changes=2)),
                  _resp(decl(env("answer", reply="SPY moved on a report."), asked_for="information")))
    out = run(c, message="Why is SPY moving today? Also make both charts bars.")
    assert out["usage"]["research_calls"] == 1 and out["usage"]["repair_cause"] == ["a6_partial_plan"]
    assert out["envelope"]["disposition"] == "apply" and out["envelope"]["ops"] == [BARS1]


def test_a_repair_whose_only_extra_op_is_a_data_read_stays_apply():
    """A data read is not a write: a repaired plan that adds only a read adds no write. Kills WP-noread (_write_pairs without
    the DATA_READ_ACTIONS filter)."""
    read = {"action": "stock.quote", "target": "c1", "args": {}}
    assert read["action"] in turn.DATA_READ_ACTIONS
    usage = {"repair_cause": ["a6_partial_plan"]}
    out = turn.clamp_repair({"disposition": "apply", "ops": [BARS1, read]}, usage, {"c1"}, [("chart.setType", "c1")])
    assert out["disposition"] == "apply"


def test_a_repair_whose_only_extra_op_is_a_knowledge_op_stays_apply():
    """A knowledge op (playbook.*) is not a write: it can stay in a mutating plan (turn.py sanitize: only its reply is
    replaced), so it reaches clamp_repair; adding only one adds no write. Kills WP-nokn (_write_pairs without the
    knowledge filter)."""
    usage = {"repair_cause": ["a6_partial_plan"]}
    out = turn.clamp_repair({"disposition": "apply", "ops": [BARS1, KNOW]}, usage, {"c1"}, [("chart.setType", "c1")])
    assert out["disposition"] == "apply"

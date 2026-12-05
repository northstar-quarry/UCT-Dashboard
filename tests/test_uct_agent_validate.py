"""The COMMON pre-commit validator registry (validate.py; AGENT-COMMON-ARCHITECTURE §3.1/§3.2, 2026-12-05), tested
CAPABILITY-AGNOSTIC: an invented validator on a chart action and on study.run feed the SAME existing repair slot of
planner v1 (turn.run_turn) and the per-step check of planner v2 (turn_v2._prepare). Scripted model responses only.

  * one repair, with the validator's exact fix; whatever comes back is served (never a loop);
  * ⛔ a repair never repeats a mutation: v1 checks the envelope before anything runs; v2 offers a capability repair only
    while no change step of the turn has been sent;
  * a validator that breaks adds nothing (the turn goes on; the run-time check still refuses);
  * the module names no gateway and no study engine (isolation audit L6 / the study catalog rail).
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services.uct_agent import turn, turn_v2
from api.services.uct_agent import validate as V
from tests.test_uct_agent import CAPS, CTX, OP, _resp, caller_of, env

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(autouse=True)
def _isolated_registry(monkeypatch):
    monkeypatch.setattr(V, "_VALIDATORS", {k: list(v) for k, v in V._VALIDATORS.items()})
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)


def _bars_refused(args, ctx):
    """An invented capability check: chart.setType refuses 'bars' (stands in for any capability's own rule)."""
    if args.get("type") == "bars":
        return [V.Problem(None, "args.value", "chart.setType: type 'bars' is refused here; use candles or line.",
                          "That chart type is not available here")]
    return []


def _op(kind):
    return {**OP, "args": {"type": kind}}


# ── the registry ──────────────────────────────────────────────────────────────────────────────────────────────

def test_problem_as_error_is_step_code_fix_only():
    p = V.Problem("0", "plan.bad_args", "fix it", "member words")
    assert p.as_error() == {"step": "0", "code": "plan.bad_args", "fix": "fix it"}
    assert V.Problem(None, "args.value", "f").as_error() == {"code": "args.value", "fix": "f"}


def test_registering_twice_runs_a_check_once():
    V.register_validator("chart.setType", _bars_refused)
    V.register_validator("chart.setType", _bars_refused)
    assert len(V.validate_op("chart.setType", {"type": "bars"}, V.Ctx())) == 1


def test_a_star_validator_sees_every_action_and_step_ids_are_the_op_index():
    seen = []
    V.register_validator("*", lambda a, c: seen.append(a) or [])
    V.register_validator("chart.setType", _bars_refused)
    probs = V.validate_plan(env("apply", ops=[_op("line"), _op("bars")]), V.Ctx())
    assert [p.step for p in probs] == ["1"] and len(seen) == 2


def test_a_validator_that_breaks_adds_nothing():
    def boom(a, c):
        raise RuntimeError("x")
    V.register_validator("chart.setType", boom)
    assert V.validate_op("chart.setType", {"type": "bars"}, V.Ctx()) == []


def test_unreadable_args_are_left_to_the_schema_checks():
    V.register_validator("chart.setType", _bars_refused)
    assert V.validate_plan(env("apply", ops=[{"action": "chart.setType", "target": "c1", "args_json": "{"}]), V.Ctx()) == []


def test_the_module_imports_no_gateway_and_no_study_engine():
    src = (ROOT / "api/services/uct_agent/validate.py").read_text(encoding="utf-8")
    code = "\n".join(line for line in src.splitlines() if line.lstrip().startswith(("import ", "from ")))
    assert "marketdata" not in code and "uct_agent.study" not in code and "gateway" not in code


# ── planner v1: the ONE existing repair slot ─────────────────────────────────────────────────────────────────

def test_v1_a_refused_op_gets_the_one_repair_with_the_validators_fix():
    V.register_validator("chart.setType", _bars_refused)
    c = caller_of(_resp(env("apply", ops=[_op("bars")])), _resp(env("apply", ops=[_op("line")])))
    out = turn.run_turn(message="make it bars", context=CTX, history=[], capabilities=CAPS, caller=c)
    assert out["usage"]["model_calls"] == 2 and out["usage"]["repaired"] == "server"
    assert out["usage"]["validation"] == ["args.value"]
    repair = c.calls[1]["messages"][-1]["content"]
    assert "validation_error" in repair and "use candles or line" in repair
    assert json.loads(repair[len("<validation_error>"):-len("</validation_error>")])["errors"] == [
        {"step": "0", "code": "args.value", "fix": "chart.setType: type 'bars' is refused here; use candles or line."}]
    assert out["envelope"]["ops"][0]["args"] == {"type": "line"}


def test_v1_a_plan_still_refused_is_served_as_it_came_never_a_second_round():
    V.register_validator("chart.setType", _bars_refused)
    c = caller_of(_resp(env("apply", ops=[_op("bars")])), _resp(env("apply", ops=[_op("bars")])))
    out = turn.run_turn(message="make it bars", context=CTX, history=[], capabilities=CAPS, caller=c)
    assert out["usage"]["model_calls"] == 2
    assert out["usage"]["validation_unrepaired"] == ["args.value"]
    assert out["envelope"]["ops"][0]["args"] == {"type": "bars"}       # the run-time check refuses it, as before


def test_v1_no_problem_means_one_call():
    V.register_validator("chart.setType", _bars_refused)
    c = caller_of(_resp(env("apply", ops=[_op("line")])))
    out = turn.run_turn(message="make it a line", context=CTX, history=[], capabilities=CAPS, caller=c)
    assert out["usage"]["model_calls"] == 1 and "validation" not in out["usage"]


def test_v1_the_validators_see_the_member_words_and_this_turns_caller():
    seen = []
    V.register_validator("chart.setType", lambda a, ctx: seen.append((ctx.text, ctx.caller)) or [])
    c = caller_of(_resp(env("apply", ops=[_op("line")])))
    with turn.guide_caller({"user_id": "u1", "role": "admin"}):
        turn.run_turn(message="make it a line", context=CTX, history=[], capabilities=CAPS, caller=c)
    assert seen == [("make it a line", {"user_id": "u1", "role": "admin"})]


# ── planner v2: per step, once, and only before any change was sent ──────────────────────────────────────────

def _v2_state():
    return turn_v2._start("make it bars", CTX, [], CAPS, None, None, None, None, None)


def _use(kind, uid="tu1"):
    return {"id": uid, "name": turn_v2.tool_name("chart.setType"), "input": {"target": "c1", "args": {"type": kind}}}


def test_v2_a_refused_step_gets_one_tool_error_with_the_fix():
    V.register_validator("chart.setType", _bars_refused)
    state = _v2_state()
    got = turn_v2._prepare(state, _use("bars"), None)
    assert got[0] == "result" and got[1]["is_error"] is True and "use candles or line" in json.dumps(got[1])
    assert turn_v2._prepare(state, _use("bars", "tu2"), None)[0] == "step"     # once: the second attempt is served
    assert state["usage"]["rails"]["validation"] == 1


def test_v2_no_repair_once_a_change_step_was_sent():
    """⛔ the owner's rule: a repair never repeats a mutation. After a change step of this turn was sent, a refused step
    is served (refused at run time), never handed back for a replan."""
    V.register_validator("chart.setType", _bars_refused)
    state = _v2_state()
    state["steps"].append({"id": "s1", "action": "chart.setType", "target": "c1", "mode": "apply", "status": "done"})
    assert turn_v2._prepare(state, _use("bars"), None)[0] == "step"
    assert state["usage"]["rails"]["validation"] == 0


def test_v2_a_query_step_sent_earlier_does_not_block_the_repair():
    V.register_validator("chart.setType", _bars_refused)
    state = _v2_state()
    state["steps"].append({"id": "s1", "action": "study.run", "target": "stockData", "mode": "query", "status": "done"})
    assert turn_v2._prepare(state, _use("bars"), None)[0] == "result"


# ── "*" step.duplicate (AUDIT-2 A3): an identical mutation step is never applied twice ───────────────────────

def test_an_identical_mutation_step_in_one_plan_is_refused_and_a_repeated_query_is_not():
    ctx = V.Ctx(mutating=frozenset({"chart.setType"}))
    probs = V.validate_plan(env("apply", ops=[_op("line"), _op("line"), _op("bars")]), ctx)
    assert [(p.step, p.code) for p in probs] == [("1", V.STEP_DUPLICATE)]
    assert V.validate_plan(env("apply", ops=[_op("line"), _op("line")]), V.Ctx()) == []     # not a mutation: reads repeat


def test_v1_a_duplicated_change_gets_the_repair_round():
    c = caller_of(_resp(env("apply", ops=[_op("line"), _op("line")])), _resp(env("apply", ops=[_op("line")])))
    out = turn.run_turn(message="make it a line", context=CTX, history=[], capabilities=CAPS, caller=c)
    assert out["usage"]["validation"] == [V.STEP_DUPLICATE] and len(out["envelope"]["ops"]) == 1
    assert "step.duplicate" in c.calls[1]["messages"][-1]["content"]


def test_v2_a_change_already_sent_this_turn_is_refused_every_time():
    state = _v2_state()
    state["steps"].append({"id": "s1", "action": "chart.setType", "target": "c1", "args": {"type": "line"},
                           "mode": "apply", "status": "done"})
    for uid in ("tu1", "tu2"):
        got = turn_v2._prepare(state, _use("line", uid), None)
        assert got[0] == "result" and "step.duplicate" not in json.dumps(got[1]) and "applied once" in json.dumps(got[1])
    assert turn_v2._prepare(state, _use("candles", "tu3"), None)[0] == "step"


# ── the CLOSED code vocabulary (routing design: the browser's planOps refusals arrive as exec.*) ─────────────

def test_problem_codes_are_a_closed_list():
    with pytest.raises(ValueError):
        V.Problem(None, "made.up", "fix")
    assert {"exec.target_missing", "exec.kind", "exec.check", "step.duplicate", "dates.unbounded"} <= V.CODES


def test_a_validator_with_an_unlisted_code_adds_nothing():
    V.register_validator("chart.setType", lambda a, c: [V.Problem(None, "nope", "x")])
    assert V.validate_op("chart.setType", {"type": "bars"}, V.Ctx()) == []


def test_every_study_plan_refusal_code_is_listed():
    import re as _re
    src = (ROOT / "api/services/uct_agent/study/plan.py").read_text(encoding="utf-8")
    codes = set(_re.findall(r'_refusal\("([a-z_]+)"', src)) | set(_re.findall(r'"code": "([a-z_]+)"', src))
    assert codes and codes <= V.PLAN_CODES, codes - V.PLAN_CODES

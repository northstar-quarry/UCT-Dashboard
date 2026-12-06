"""#3997 server path: a LIST `as` (chartGrid.set's per-cell names, one per chart) declares every non-empty string in it as a
transaction-local alias, at every server site that reads `as`:
  - v1 sanitize_envelope's bad-target loop (a later op may target a cell),
  - v1 nl1_plan_problems (the repair error list),
  - v2 plan groups (`_alias_of`, a later step of the SAME response) and `_settle_step` (a LATER response).
Before: only a string `as` was read, so `chartGrid.set{as:["g1","g2"]}` + a step on "g1" became "Which one do you mean?"
with no ops, on both v1 schema paths and on v2. An empty string or a non-string entry is never an alias; a string `as`
reads exactly as before. Scripted model and browser; no call."""
from __future__ import annotations

import pytest

from api.services.uct_agent import turn, turn_v2 as v2
from tests.test_uct_agent import CAPS as CAPS1, caller_of, env, _resp
from tests.test_uct_agent_planner_v2 import ARGS, CAPS as CAPS2, CTX, resp, scripted, text, tool_use

GRID = {"name": "chartGrid.set", "domain": "chartGrid", "target": "board", "summary": "Several charts as a grid.", "hints": None,
        "risk": "local", "reversible": True, "undo": "exact",
        "args": {"type": "object", "properties": {"symbols": {"type": "array", "items": {"type": "string"}},
                                                    "as": {"type": ["array", "null"], "items": {"type": "string"}}},
                 "required": ["symbols", "as"], "additionalProperties": False}}
ADD = {"name": "widget.add", "domain": "widget", "target": "workspace", "summary": "Add a widget.", "hints": None,
       "risk": "local", "reversible": True, "undo": "exact",
       "args": {"type": "object", "properties": {"type": {"type": "string", "enum": ["chart"]}, "as": {"type": ["string", "null"]}},
                "required": ["type", "as"], "additionalProperties": False}}
CTX1 = {"surface": "charts", "workspace": [{"ref": "w1"}], "board": [{"ref": "b1"}], "charts": [{"ref": "c1"}]}


# ── v1: sanitize_envelope (both schema paths) ──

@pytest.fixture(params=["1", "0"], ids=["constant_schema", "routed_schema"])
def schema(request, monkeypatch):
    monkeypatch.setenv(turn.CONSTANT_SCHEMA_ENV, request.param)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)
    return request.param


def _v1(ops):
    c = caller_of(_resp(env("propose", ops=ops)))
    return turn.run_turn(message="four charts, the first weekly", context=CTX1, history=[], capabilities=CAPS1 + [GRID, ADD], caller=c)


def _grid(as_):
    return {"action": "chartGrid.set", "target": "b1", "args": {"symbols": ["AAA", "BBB"], "as": as_}}


def test_v1_a_cell_named_by_a_list_as_may_be_targeted_by_a_later_op(schema):
    ops = [_grid(["g1", "g2"]), {"action": "chart.setType", "target": "g2", "args": {"type": "bars"}}]
    out = _v1(ops)
    assert out["envelope"]["disposition"] == "propose" and out["envelope"]["ops"] == ops


def test_v1_an_empty_entry_is_never_an_alias(schema):
    out = _v1([_grid(["", "g2"]), {"action": "chart.setType", "target": "", "args": {"type": "bars"}}])
    assert out["envelope"]["disposition"] == "clarify" and not out["envelope"].get("ops")


@pytest.mark.parametrize("as_, target", [(["g1", 7], "7"), ([None, "g2"], "None")])
def test_v1_a_non_string_entry_never_reaches_a_plan(schema, as_, target):
    # the list's own schema (items: string) refuses it before any alias is read: no op ever targets it
    try:
        out = _v1([_grid(as_), {"action": "chart.setType", "target": target, "args": {"type": "bars"}}])
    except turn.TurnError:
        return
    assert not any(o.get("target") == target for o in (out["envelope"].get("ops") or []))


def test_v1_a_string_as_reads_as_before_and_before_it_is_declared_is_a_question(schema):
    ops = [{"action": "widget.add", "target": "w1", "args": {"type": "chart", "as": "new1"}},
           {"action": "chart.setType", "target": "new1", "args": {"type": "bars"}}]
    assert _v1(ops)["envelope"]["ops"] == ops
    assert _v1(list(reversed(ops)))["envelope"]["disposition"] == "clarify"
    # a list alias used BEFORE the grid that declares it is a question too
    assert _v1([{"action": "chart.setType", "target": "g1", "args": {"type": "bars"}}, _grid(["g1", "g2"])])["envelope"]["disposition"] == "clarify"


# ── v1: nl1_plan_problems (the repair error list) ──

def _problems(as_, target):
    import json
    plan = {"disposition": "propose", "ops": [
        {"action": "chartGrid.set", "target": "b1", "args_json": json.dumps({"symbols": ["AAA", "BBB"], "as": as_})},
        {"action": "chart.setType", "target": target, "args_json": json.dumps({"type": "bars"})}]}
    caps = turn.validate_manifest(CAPS1 + [GRID])
    return [p for p in turn.nl1_plan_problems(plan, caps, {"b1", "c1", "w1"}) if "targets" in p]


def test_repair_list_reads_every_name_of_a_list_as():
    assert _problems(["g1", "g2"], "g1") == []
    assert _problems(["g1", "g2"], "g2") == []
    assert len(_problems(["", "g2"], "")) == 1
    assert len(_problems("g1", "g1")) == 0          # a string alias, unchanged (args off schema is another error)


# ── v2: one response's plan group, and a later response ──

GRID2 = {**GRID, "args": ARGS({"symbols": {"type": "array", "items": {"type": "string"}}, "as": {"type": ["array", "null"], "items": {"type": "string"}}})}
CTX2 = {**CTX, "board": [{"ref": "b1", "label": "Board"}]}


@pytest.fixture
def v2_on(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    for k in (v2.ROUNDS_ENV, v2.TURN_USD_ENV, v2.TOOLS_ENV, "UCT_AGENT_EFFORT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)


def _browser(status="done"):
    def wait_step(step_id):
        return {"id": step_id, "status": status, "receipt": "ok"}
    return wait_step


def _go(c, ev):
    return v2.run_turn_v2(message="four charts, the first weekly", context=CTX2, history=[], capabilities=CAPS2 + [GRID2], caller=c,
                          on_event=ev.append, wait_step=_browser(), step_groups=True)


def _grid2(as_, uid="g"):
    return tool_use("chartGrid__set", {"target": "b1", "args": {"symbols": ["AAA", "BBB"], "as": as_}}, uid)


def test_v2_a_list_alias_is_targetable_inside_the_same_plan_group(v2_on):
    ev = []
    c = scripted(resp(_grid2(["g1", "g2"]), tool_use("chart__setTimeframe", {"target": "g1", "args": {"timeframe": "W"}}, "t1")), resp(text("")))
    _go(c, ev)
    steps = [e for e in ev if e["t"] == "step"]
    assert [s["target"] for s in steps] == ["b1", "g1"] and steps[1]["group"]["size"] == 2


def test_v2_a_list_alias_is_targetable_in_a_later_response(v2_on):
    ev = []
    c = scripted(resp(_grid2(["g1", "g2"])), resp(tool_use("chart__setTimeframe", {"target": "g2", "args": {"timeframe": "W"}}, "t1")), resp(text("")))
    _go(c, ev)
    assert [e["target"] for e in ev if e["t"] == "step"] == ["b1", "g2"]


def test_v2_an_empty_entry_is_never_an_alias(v2_on):
    ev = []
    c = scripted(resp(_grid2(["", "g2"])), resp(tool_use("chart__setTimeframe", {"target": "", "args": {"timeframe": "W"}}, "t1")), resp(text("")))
    _go(c, ev)
    assert [e["target"] for e in ev if e["t"] == "step"] == ["b1"]
    assert "unknown target" in c.calls[2]["messages"][-1]["content"][0]["content"]


def test_v2_a_non_string_entry_never_reaches_a_step(v2_on):
    ev = []
    c = scripted(resp(_grid2(["g1", 7])), resp(tool_use("chart__setTimeframe", {"target": "7", "args": {"timeframe": "W"}}, "t1")), resp(text("")))
    _go(c, ev)
    assert "7" not in [e["target"] for e in ev if e["t"] == "step"]


def test_alias_names_helper():
    assert turn.alias_names({"as": ["g1", "", 3, None, "g2"]}) == ["g1", "g2"]
    assert turn.alias_names({"as": "new1"}) == ["new1"]
    assert turn.alias_names({"as": ""}) == [] and turn.alias_names({"as": None}) == [] and turn.alias_names(None) == []

"""TARGET vs REFERENCE (C:/w/pl-notes/TARGET-VS-REFERENCE-1208.md): the browser's role check runs only while /api/agent/config
says `target_roles` (UCT_AGENT_TARGET_ROLES_ENABLED exactly "1"). Off, the key is ABSENT."""
from __future__ import annotations

import pytest

from api.routers import uct_agent as rx
from api.services.uct_agent import turn


@pytest.mark.parametrize("val", [None, "", "0", "true", "on", " 1", "yes"])
def test_off_unless_exactly_1(monkeypatch, val):
    if val is None:
        monkeypatch.delenv(turn.TARGET_ROLES_ENV, raising=False)
    else:
        monkeypatch.setenv(turn.TARGET_ROLES_ENV, val)
    assert turn.target_roles_enabled() is False
    assert "target_roles" not in rx.agent_config(user={"id": 1})


def test_on_at_exactly_1(monkeypatch):
    monkeypatch.setenv(turn.TARGET_ROLES_ENV, "1")
    assert turn.target_roles_enabled() is True
    assert rx.agent_config(user={"id": 1})["target_roles"] is True
    assert turn.TARGET_ROLES_ENV == "UCT_AGENT_TARGET_ROLES_ENABLED"


# ── DECLARED ROLES (option 3, the same flag): the model may declare the reference; off = master's bytes ─────────────────────
import json  # noqa: E402

from api.services.uct_agent import turn_v2 as v2  # noqa: E402
from tests.test_uct_agent_planner_v2 import CAPS, resp, run, scripted, text, tool_use, waiter  # noqa: E402

CHART_CAP = {"name": "chart.setTimeframe", "domain": "chart", "target": "chart", "summary": "Change the timeframe.", "hints": None,
             "risk": "local", "reversible": True, "undo": "exact",
             "args": {"type": "object", "properties": {"timeframe": {"type": "string"}}, "required": ["timeframe"], "additionalProperties": False}}


def _sys_text():
    caps = turn.validate_manifest(CAPS)
    return "".join(turn.system_parts(caps)) + turn.system_prompt(caps)


def test_flag_off_no_roles_anywhere(monkeypatch):
    monkeypatch.delenv(turn.TARGET_ROLES_ENV, raising=False)
    caps = turn.validate_manifest(CAPS)
    sch = turn.envelope_schema(caps)
    assert "roles" not in sch["properties"] and "roles" not in sch["required"]
    assert turn.ROLES_RULE not in _sys_text()
    for c in caps:
        assert "reference" not in json.dumps(v2.cap_tool({**c, "query": c.get("query", False)}))


def test_flag_on_schema_rule_and_v2_tools(monkeypatch):
    monkeypatch.setenv(turn.TARGET_ROLES_ENV, "1")
    caps = turn.validate_manifest(CAPS)
    sch = turn.envelope_schema(caps)
    assert sch["properties"]["roles"] == turn.ROLES_SCHEMA and "roles" in sch["required"]
    assert turn.ROLES_RULE in "".join(turn.system_parts(caps)) and turn.ROLES_RULE in turn.system_prompt(caps)
    chart = v2.cap_tool(turn.validate_manifest([CHART_CAP])[0])
    assert chart["input_schema"]["properties"]["reference"]["type"] == ["string", "null"]
    assert chart["input_schema"]["required"] == ["target", "args", "reference"]
    wl = next(c for c in caps if c["name"] == "watchlist.add")
    assert "reference" not in v2.cap_tool(wl)["input_schema"]["properties"]                      # not a chart kind
    q = {**turn.validate_manifest([CHART_CAP])[0], "query": True}
    assert "reference" not in v2.cap_tool(q)["input_schema"]["properties"]                       # never a query


@pytest.mark.parametrize("roles, disp, ops, kept", [
    ({"reference": "c1"}, "apply", True, True),
    ({"reference": "zz9"}, "apply", True, False),                  # not a context ref
    ({"reference": "c1"}, "answer", False, False),                 # not a plan
    ("c1", "apply", True, False),                                  # not the declared shape
])
def test_sanitize_keeps_only_a_valid_declared_ref_on_a_plan(roles, disp, ops, kept):
    env = {"disposition": disp, "reply": "" if ops else "Weekly is a good fit.", "question": None, "unsupported_category": None, "research": None, "title": None,
           "ops": [{"action": "chart.setTimeframe", "target": "c2", "args": {"timeframe": "W"}}] if ops else [], "roles": roles}
    out = turn.sanitize_envelope(env, {"c1", "c2"}, {"chart.setTimeframe"})
    assert ("roles" in out) is kept
    if kept:
        assert out["roles"] == {"reference": "c1"}


def test_v2_a_valid_declared_reference_rides_on_the_step_event_only(monkeypatch):
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    monkeypatch.setenv(turn.TARGET_ROLES_ENV, "1")
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)
    for ref, want in (("c1", "c1"), ("nope", None), (None, None)):
        events = []
        c = scripted(resp(tool_use("load_actions", {"names": ["chart__setTimeframe"]}, "t0")),
                     resp(tool_use("chart__setTimeframe", {"target": "c1", "args": {"timeframe": "W"}, "reference": ref}, "t1")),
                     resp(text("Done.")))
        run(c, wait_step=waiter({"status": "done", "receipt": "ok"}), events=events)
        step = next(e for e in events if e.get("t") == "step")
        assert step.get("reference") == want


def test_q12_indicators_and_drawing_targets_carry_reference_a_query_never(monkeypatch):
    monkeypatch.setenv(turn.TARGET_ROLES_ENV, "1")
    base = {k: v for k, v in CHART_CAP.items() if k not in ("name", "target")}
    for name, target in (("indicator.openCreate", "indicators"), ("drawing.addTrendline", "drawing"),
                         ("indicator.add", "indicatorEdits"), ("drawing.copyBoard", "drawingBoards"), ("chart.applyTemplate", "chartTemplates")):
        cap = turn.validate_manifest([{**base, "name": name, "target": target}])[0]
        assert "reference" in v2.cap_tool(cap)["input_schema"]["properties"], target
    q = turn.validate_manifest([{**base, "name": "indicator.list", "target": "indicators", "query": True}])[0]
    q["query"] = True
    assert "reference" not in v2.cap_tool(q)["input_schema"]["properties"]

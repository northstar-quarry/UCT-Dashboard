"""Research-to-execution's OWN server gate (#3779 review, 2026-12-03): study results feed chart / list WRITES
(study.openCharts, and every {from: <study>} reference) only while UCT_AGENT_DATA_KINDS ALSO lists `study.openCharts`.

The mechanism is the existing kind allowlist: /api/agent/config sends `data_kinds` (gateway.enabled_kinds), and the browser
registers each server-gated capability from it (app/src/agent/capabilities/study.js EXEC_KIND / studyExecArmed). Default OFF:
production's armed read-only study (2026-12-02: catalog.describe, study.run, study.explain listed for one admin) does NOT arm
it. `study.openCharts` is an activation marker, never a data read: the gateway has no such kind, so a read of it is refused.
The browser half: app/src/agent/agentStudyExecGate.test.jsx.
"""
from __future__ import annotations

import os
import re

import pytest

import api.routers.uct_agent  # noqa: F401 — as the app does
from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway as gw

UID = "00000000-0000-4000-8000-000000000001"
EXEC_KIND = "study.openCharts"
#: production's 2026-12-02 kinds (study armed for one admin): the gate is NOT among them
LIVE_KINDS = "catalog.describe,study.run,study.explain,bars.daily,fundamentals,cot.positioning,screen.run,instrument.resolve"
STUDY_JS = os.path.join(os.path.dirname(__file__), "..", "app", "src", "agent", "capabilities", "study.js")


@pytest.fixture()
def live_env(monkeypatch):
    """The production env of 2026-12-02 (non-secret config; a placeholder user id)."""
    for k, v in {
        "UCT_AGENT_STUDY": "1", "UCT_AGENT_STUDY_USERS": UID,
        "UCT_AGENT_DATA": "1", "UCT_AGENT_SCAN": "1", "UCT_AGENT_ISOLATED": "1", "UCT_AGENT_ISOLATED_KINDS": "study.run",
        "UCT_AGENT_DATA_KINDS": LIVE_KINDS, "UCT_AGENT_MEMBERS_ENABLED": "0",
    }.items():
        monkeypatch.setenv(k, v)
    gw._reset_for_test(None)
    yield
    gw._reset_for_test(None)


def _config():
    from api.routers import uct_agent as R
    return R.agent_config({"id": UID, "role": "admin"})


def test_armed_study_without_the_gate_does_not_send_it(live_env):
    cfg = _config()
    assert cfg.get("study") is True
    assert {"catalog.describe", "study.run", "study.explain"} <= set(cfg["data_kinds"])     # read-only study unaffected
    assert EXEC_KIND not in cfg["data_kinds"]


def test_listing_the_gate_sends_it(live_env, monkeypatch):
    monkeypatch.setenv(gw.KINDS_ENV, LIVE_KINDS + "," + EXEC_KIND)
    cfg = _config()
    assert cfg.get("study") is True and EXEC_KIND in cfg["data_kinds"]
    assert {"catalog.describe", "study.run", "study.explain"} <= set(cfg["data_kinds"])


@pytest.mark.parametrize("kinds", [None, "", "*", "all", "study.opencharts", "study.openCharts ;study.run", "study.*"])
def test_fails_closed_unless_named_exactly(live_env, monkeypatch, kinds):
    if kinds is None:
        monkeypatch.delenv(gw.KINDS_ENV, raising=False)
    else:
        monkeypatch.setenv(gw.KINDS_ENV, kinds)
    assert EXEC_KIND not in _config()["data_kinds"]


def test_gateway_off_sends_no_gate_even_when_listed(live_env, monkeypatch):
    monkeypatch.setenv(gw.KINDS_ENV, LIVE_KINDS + "," + EXEC_KIND)
    monkeypatch.setenv(gw.DATA_ENV, "0")
    assert EXEC_KIND not in _config()["data_kinds"]


def test_the_gate_is_never_a_readable_kind(live_env, monkeypatch):
    monkeypatch.setenv(gw.KINDS_ENV, LIVE_KINDS + "," + EXEC_KIND)
    assert EXEC_KIND not in gw.registry().names()
    out = gw.read(EXEC_KIND, {}, user_id=UID, turn_id="t-exec-gate", purpose="answer")
    assert out["status"] != "ok" and env.validate_envelope(out) == []


def test_the_browser_reads_the_same_name():
    src = open(STUDY_JS, encoding="utf-8").read()
    assert re.search(r"export const EXEC_KIND = '([^']+)'", src).group(1) == EXEC_KIND


# ── condition 1 (review, 12-03): the SERVER refuses a plan op `study.openCharts` that the request did not offer ──────────
# The general rails these specialise: v1 legacy turn.sanitize_envelope ("planned an action that doesn't exist"), NL-1
# turn.nl1_plan_problems (tests/test_uct_agent_nl1.py::test_legacy_guards_still_run_first) and v2 turn_v2._prepare
# (tests/test_uct_agent_planner_v2.py::test_an_UNKNOWN_action_is_refused_to_the_model_and_NO_step_is_sent). Here with the
# literal action: an armed read-only study's request (study.catalog + study.run, NO study.openCharts — the browser's gate
# off) whose model output names study.openCharts anyway is refused on every path; with it offered (gate on) v1 takes it.
import json  # noqa: E402

from api.services.uct_agent import turn  # noqa: E402
from tests.test_uct_agent import _resp, caller_of  # noqa: E402

_OBJ = lambda props: {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}  # noqa: E731
_STUDY_CAPS = [
    {"name": "chart.setTimeframe", "target": "chart", "summary": "Change the timeframe.", "risk": "local",
     "args": _OBJ({"timeframe": {"type": "string", "enum": ["D", "W", "M"]}})},
    {"name": "study.catalog", "target": "market", "summary": "UCT's research catalog.", "risk": "local", "query": True,
     "args": _OBJ({"ids": {"type": ["array", "null"], "items": {"type": "string"}}, "match": {"type": ["string", "null"]}})},
    {"name": "study.run", "target": "market", "summary": "Run a STUDY over UCT data.", "risk": "local", "query": True, "localOnly": True,
     "args": _OBJ({"plan": {"type": "string"}})},
]
_OPEN_CHARTS = {"name": EXEC_KIND, "target": "workspace", "summary": "Open one NEW chart per row of a study's result.", "risk": "local",
                "args": _OBJ({"rows": _OBJ({"from": {"type": "string"}, "top": {"type": ["integer", "null"]}}),
                              "symbol": {"type": ["string", "null"]}, "timeframe": {"type": ["string", "null"]}})}
_CTX = {"surface": "charts", "charts": [{"ref": "c1", "label": "Chart (ZQZ)", "symbol": "ZQZ"}],
        "workspace": [{"ref": "ws1", "label": "Workspace"}]}
_OP = {"action": EXEC_KIND, "target": "ws1", "args": {"rows": {"from": "lastStudy", "top": 2}, "symbol": None, "timeframe": "D"}}


def _env(ops, compact=False):
    o = [{"action": x["action"], "target": x["target"], "args_json": json.dumps(x["args"])} for x in ops] if compact else list(ops)
    return {"disposition": "apply", "reply": "", "question": None, "unsupported_category": None, "research": None, "title": None,
            "correction": None, "ops": o}


def _legacy_compact(caps):
    return turn.compact_ops(turn.validate_manifest(caps))


def test_v1_legacy_refuses_study_openCharts_not_in_the_request(monkeypatch):
    monkeypatch.delenv(turn.NL1_ENV, raising=False)
    assert EXEC_KIND not in {c["name"] for c in _STUDY_CAPS}
    # the op shape this request is planned in (compact args_json, or the strict embedded shape): refused either way
    with pytest.raises(turn.TurnError):
        turn.run_turn(message="open charts at those dates", context=_CTX, history=[], capabilities=_STUDY_CAPS,
                      caller=caller_of(_resp(_env([_OP], compact=_legacy_compact(_STUDY_CAPS)))))
    # compact: expand_compact_ops refuses an action the request did not offer (never passed through)
    with pytest.raises(turn.TurnError):
        turn.expand_compact_ops(_env([_OP], compact=True), turn.validate_manifest(_STUDY_CAPS))
    # strict: sanitize_envelope refuses it by name (cap_names = the request's validated manifest)
    names = {c["name"] for c in turn.validate_manifest(_STUDY_CAPS)}
    with pytest.raises(turn.TurnError, match="action that doesn't exist"):
        turn.sanitize_envelope(_env([_OP]), {"c1", "ws1"}, names)


def test_v1_legacy_control_takes_it_when_the_request_offers_it(monkeypatch):
    monkeypatch.delenv(turn.NL1_ENV, raising=False)
    caps = _STUDY_CAPS + [_OPEN_CHARTS]
    out = turn.run_turn(message="open charts at those dates", context=_CTX, history=[], capabilities=caps,
                        caller=caller_of(_resp(_env([_OP], compact=_legacy_compact(caps)))))
    assert [o["action"] for o in out["envelope"]["ops"]] == [EXEC_KIND]
    names = {c["name"] for c in turn.validate_manifest(caps)}
    assert [o["action"] for o in turn.expand_compact_ops(_env([_OP], compact=True), turn.validate_manifest(caps))["ops"]] == [EXEC_KIND]
    assert [o["action"] for o in turn.sanitize_envelope(_env([_OP]), {"c1", "ws1"}, names)["ops"]] == [EXEC_KIND]


def test_nl1_refuses_study_openCharts_not_in_the_request(monkeypatch):
    monkeypatch.setenv(turn.NL1_ENV, "1")
    caps = turn.validate_manifest(_STUDY_CAPS)
    problems = turn.nl1_plan_problems(_env([_OP], compact=True), caps, {"c1", "ws1"})
    assert problems == [f"An op used the action '{EXEC_KIND}', which is not in AVAILABLE ACTIONS."]
    assert turn.nl1_plan_problems(_env([_OP], compact=True), turn.validate_manifest(_STUDY_CAPS + [_OPEN_CHARTS]), {"c1", "ws1"}) == []
    bad = _resp(_env([_OP], compact=True))
    with pytest.raises(turn.TurnError):
        turn.run_turn(message="open charts at those dates", context=_CTX, history=[], capabilities=_STUDY_CAPS,
                      caller=caller_of(bad, bad), interpreter="nl1")


def test_v2_refuses_study_openCharts_not_in_the_request(monkeypatch):
    import types
    from api.services.uct_agent import turn_v2 as v2
    monkeypatch.setenv(v2.PLANNER_ENV, "v2")
    monkeypatch.setattr(turn, "_record_cost", lambda r: 0.0)

    def resp(*blocks):
        stop = "end_turn" if all(getattr(b, "type", None) == "text" for b in blocks) else "tool_use"
        return types.SimpleNamespace(content=list(blocks), stop_reason=stop, usage=types.SimpleNamespace(
            input_tokens=1000, output_tokens=50, cache_read_input_tokens=0, cache_creation_input_tokens=0))
    resps = [resp(types.SimpleNamespace(type="tool_use", id="tu1", name=v2.tool_name(EXEC_KIND), input={"target": "ws1", "args": _OP["args"]})),
             resp(types.SimpleNamespace(type="text", text="I can't do that."))]
    calls, seen = [], []

    def caller(**kw):
        calls.append(kw)
        return resps[min(len(calls), len(resps)) - 1]

    def wait_step(step_id):
        seen.append(step_id)
        return {"id": step_id, "status": "done"}
    events = []
    out = v2.run_turn_v2(message="open charts at those dates", context=_CTX, history=[], capabilities=_STUDY_CAPS, caller=caller,
                         meter=None, on_event=events.append, wait_step=wait_step)
    r = calls[1]["messages"][-1]["content"][0]
    assert v2.tool_name(EXEC_KIND) == "study__openCharts"
    assert r["is_error"] is True and "unknown action" in r["content"] and "study__openCharts" in r["content"]
    assert events == [] and seen == [] and out["envelope"]["steps"] == []

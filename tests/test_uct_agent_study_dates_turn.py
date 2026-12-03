"""The 2026-12-03 date leak, the TURN half: the member's request names a time bound ("since 2015") and the study plan the
model wrote must carry it (`plan.dates`), or the turn says so plainly. Checked where the member's words and the plan
meet: planner v1's one repair round (turn.run_turn, like the false-capability repair) and planner v2's per-step check
(turn_v2._prepare: a tool error the model can act on). No model is called: scripted responses only.
"""
from __future__ import annotations

import json

import pytest

from api.services.uct_agent import turn, turn_v2
from tests.test_uct_agent import _resp, caller_of, env
from tests.test_uct_agent_study_dates import INCIDENT, incident_plan

STUDY_RUN = {"name": "study.run", "domain": "study", "target": "stockData", "summary": "Run a STUDY over UCT data.",
             "hints": None, "risk": "local", "reversible": True, "query": True,
             "args": {"type": "object", "properties": {"plan": {"type": "string"}}, "required": ["plan"],
                      "additionalProperties": False}}
CTX = {"surface": "charts", "stockData": [{"ref": "stockData", "label": "Market data"}]}


@pytest.fixture(autouse=True)
def _no_cost(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)


def _study_env(plan):
    return env("apply", ops=[{"action": "study.run", "target": "stockData", "args": {"plan": json.dumps(plan)}}],
               reply="Running that study.")


def _served_plan(out):
    return json.loads(out["envelope"]["ops"][0]["args"]["plan"])


def test_v1_a_plan_without_the_stated_bound_gets_one_repair_round_and_the_bounded_plan_is_served():
    c = caller_of(_resp(_study_env(incident_plan())), _resp(_study_env(incident_plan({"from": "2015"}))))
    out = turn.run_turn(message=INCIDENT, context=CTX, history=[], capabilities=[STUDY_RUN], caller=c)
    assert out["usage"]["model_calls"] == 2 and out["usage"]["repaired"] == "server"
    assert out["usage"]["study_dates"] == "repaired"
    repair = c.calls[1]["messages"][-1]["content"]
    assert "validation_error" in repair and "since 2015" in repair and 'top-level \\"dates\\"' in repair
    assert _served_plan(out)["dates"] == {"from": "2015"}


def test_v1_a_plan_that_still_lacks_the_bound_is_said_plainly_never_silently_wider():
    c = caller_of(_resp(_study_env(incident_plan())), _resp(_study_env(incident_plan())))
    out = turn.run_turn(message=INCIDENT, context=CTX, history=[], capabilities=[STUDY_RUN], caller=c)
    assert out["usage"]["model_calls"] == 2 and out["usage"]["study_dates"] == "unbounded"
    reply = out["envelope"]["reply"]
    assert reply == turn.STUDY_DATES_NOT_DONE and out["envelope"].get("local_notice") is True
    assert "could not be limited" in reply and "dates it covers" in reply      # UCT's fixed words (replayable notice)


def test_v1_no_bound_in_the_request_means_no_repair():
    c = caller_of(_resp(_study_env(incident_plan())))
    out = turn.run_turn(message="How has breadth behaved in the 20 sessions after the S&P 500 fell 3% in a day?",
                        context=CTX, history=[], capabilities=[STUDY_RUN], caller=c)
    assert out["usage"]["model_calls"] == 1 and "study_dates" not in out["usage"]


def test_v1_a_bounded_plan_is_served_with_one_call():
    c = caller_of(_resp(_study_env(incident_plan({"from": "2015"}))))
    out = turn.run_turn(message=INCIDENT, context=CTX, history=[], capabilities=[STUDY_RUN], caller=c)
    assert out["usage"]["model_calls"] == 1 and "study_dates" not in out["usage"]


def _v2_state():
    return turn_v2._start(INCIDENT, CTX, [], [STUDY_RUN], None, None, None, None, None)


def _use(plan):
    return {"id": "tu1", "name": turn_v2.tool_name("study.run"),
            "input": {"target": "stockData", "args": {"plan": json.dumps(plan)}}}


def test_v2_a_step_without_the_stated_bound_gets_a_tool_error_once():
    state = _v2_state()
    got = turn_v2._prepare(state, _use(incident_plan()), None)
    assert got[0] == "result" and got[1]["is_error"] is True
    assert "since 2015" in json.dumps(got[1]) and '\\"dates\\"' in json.dumps(got[1])
    # the model may correct it; a second unbounded attempt is let through (the answer states the dates it covers)
    again = turn_v2._prepare(state, _use(incident_plan()), None)
    assert again[0] == "step"
    assert state["usage"]["rails"]["study_dates"] == 1


def test_v2_a_bounded_step_passes():
    got = turn_v2._prepare(_v2_state(), _use(incident_plan({"from": "2015"})), None)
    assert got[0] == "step"


@pytest.mark.parametrize("rel", ["-20Y", "-5Y"])
def test_v1_a_relative_stand_in_for_a_stated_year_gets_the_repair_round(rel):
    """AUDIT-2 F1: {"from": "-20Y"} for "since 2015" reported 2006-2014 with no repair and no notice."""
    c = caller_of(_resp(_study_env(incident_plan({"from": rel}))), _resp(_study_env(incident_plan({"from": rel}))))
    out = turn.run_turn(message=INCIDENT, context=CTX, history=[], capabilities=[STUDY_RUN], caller=c)
    assert out["usage"]["model_calls"] == 2 and out["usage"]["study_dates"] == "unbounded"
    assert "since 2015" in c.calls[1]["messages"][-1]["content"]
    assert out["envelope"]["reply"] == turn.STUDY_DATES_NOT_DONE


@pytest.mark.parametrize("rel", ["-20Y", "-5Y"])
def test_v2_a_relative_stand_in_for_a_stated_year_gets_the_tool_error(rel):
    got = turn_v2._prepare(_v2_state(), _use(incident_plan({"from": rel})), None)
    assert got[0] == "result" and got[1]["is_error"] is True and "since 2015" in json.dumps(got[1])

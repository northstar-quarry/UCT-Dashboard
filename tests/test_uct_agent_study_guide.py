"""LIVE 2026-12-02 (production web b2e1e0ec11, an armed admin, planner v1): the request offered study.catalog + study.run, but
the model never saw a dataset id, a field, an operator or the plan format (planner v1 is one call; study.catalog's answer
goes to the member). It could not write a study.run plan, so "How has breadth behaved in the 20 sessions after the S&P 500
fell 3% in a day, since 2015?" fell through to "can't answer from UCT's data yet", and "What data can you study?" got a
paraphrase of study.catalog's summary. study/guide.py puts what a plan needs into the SAME request, on every path that
renders the action catalog (turn._catalog_lines). The browser half: app/src/agent/qa/capabilityRegression/studyLiveRouting.test.jsx.

THE TEST THAT WOULD HAVE CAUGHT IT: `test_a_v1_request_offering_study_run_names_everything_a_plan_needs` — every other study
test scripts the model with a hand-written plan, so none ever asked whether the real model could have written one.
"""
from __future__ import annotations

import json
import os

import pytest

import api.routers.uct_agent  # noqa: F401 — as the app does: the router wires the gateway's planner guides into turn.py
from api.services.uct_agent import turn
from api.services.uct_agent.study import catalog, guide
from api.services.uct_agent.study import plan as P

UID = "00000000-0000-4000-8000-000000000001"
SIX = ["breadth.daily", "cot.positioning", "earnings.dates", "fundamentals.annual", "fundamentals.quarterly", "price.daily"]
_OBJ = {"type": "object", "properties": {}, "required": [], "additionalProperties": False}


@pytest.fixture()
def live_env(monkeypatch):
    """The production env of 2026-12-02 (non-secret config; a placeholder user id)."""
    for k, v in {
        "UCT_AGENT_STUDY": "1", "UCT_AGENT_STUDY_USERS": UID, "UCT_AGENT_STUDY_DATASETS": ",".join(SIX),
        "UCT_AGENT_DATA": "1", "UCT_AGENT_SCAN": "1", "UCT_AGENT_ISOLATED": "1", "UCT_AGENT_ISOLATED_KINDS": "study.run",
        "UCT_AGENT_DATA_KINDS": "catalog.describe,study.run,study.explain,bars.daily,fundamentals,cot.positioning,screen.run,instrument.resolve",
        "UCT_AGENT_MEMBERS_ENABLED": "0",
    }.items():
        monkeypatch.setenv(k, v)
    yield


def _cap(name: str, summary: str = "x", props: dict | None = None) -> dict:
    args = {"type": "object", "properties": props or {}, "required": list(props or {}), "additionalProperties": False}
    return {"name": name, "target": "market", "summary": summary, "risk": "local", "args": args}


STUDY = [_cap("study.catalog", "UCT's research catalog.", {"ids": {"type": ["array", "null"], "items": {"type": "string"}},
                                                          "match": {"type": ["string", "null"]}}),
         _cap("study.run", "Run a STUDY over UCT data.", {"plan": {"type": "string"}})]
ROUTED = [_cap("breadth.show", "UCT breadth."), _cap("agent.capabilities", "What UCT Agent can do.")]


def test_config_says_study_for_the_listed_admin(live_env):
    from api.routers import uct_agent as R
    assert R.agent_config({"id": UID, "role": "admin"}).get("study") is True
    assert "study" not in R.agent_config({"id": UID, "role": "member"})
    assert "study" not in R.agent_config({"id": "someone-else", "role": "admin"})


def test_the_armed_datasets_are_exactly_the_listed_six(live_env):
    assert guide.armed_ids() == SIX
    described = [d["id"] for d in catalog.describe(None, None)["datasets"] if d.get("available")]
    assert described == SIX


def test_every_worked_example_is_a_valid_plan(live_env):
    for what, plan in guide.EXAMPLES:
        norm, why = P.validate(plan)
        assert why is None, (what, why)


OWNER = {"user_id": UID, "role": "admin"}


def _prompt(caps, caller=OWNER) -> str:
    """The v1 system prompt as the router builds it for `caller` (turn.guide_caller around the turn)."""
    with turn.guide_caller(caller):
        return turn.system_prompt(caps)


def test_a_v1_request_offering_study_run_names_everything_a_plan_needs(live_env):
    text = _prompt(ROUTED + STUDY)
    assert guide.RULE in text
    for ds in SIX:
        assert f"  {ds} [" in text, ds                                   # each armed dataset, with its fields and ops
    for other in catalog.registry().ids():
        if other not in SIX:
            assert f"  {other} [" not in text, other                      # and no other dataset
    assert "STUDY PLAN FORMAT" in text and '"nodes"' in text and '"ds"' in text
    for op in ("find", "forward", "values_at", "stats", "read_periods", "period_change"):
        assert f"\n  {op}(" in text, op
    for _, plan in guide.EXAMPLES:
        assert json.dumps(plan, separators=(",", ":")) in text


def test_every_catalog_path_carries_it(live_env):
    with turn.guide_caller(OWNER):
        assert any("STUDY DATASETS" in p for p in turn.system_parts(ROUTED + STUDY))
        assert "STUDY DATASETS" in "".join(turn.nl1_system_texts(ROUTED + STUDY))
        assert "STUDY DATASETS" in "".join(turn.nl1_system_texts(ROUTED + STUDY, [{"id": "charts", "title": "Charts"}], {"breadth.show"}))


def test_absent_without_study_run_or_with_studies_off(live_env, monkeypatch):
    base = _prompt(ROUTED)
    assert "STUDY DATASETS" not in base and guide.RULE not in base
    monkeypatch.setenv("UCT_AGENT_STUDY", "0")
    assert "STUDY DATASETS" not in _prompt(ROUTED + STUDY)
    assert guide.guide_lines() == []


# ── 2026-12-02 review (PR #3757): the guide is the server's per-USER decision, never the client's capability list ──

@pytest.mark.parametrize("caller", [
    {"user_id": "11111111-1111-4111-8111-111111111111", "role": "admin"},   # an admin NOT on UCT_AGENT_STUDY_USERS
    {"user_id": UID, "role": "member"},                                       # the listed id, but not an admin
    {"user_id": "22222222-2222-4222-8222-222222222222", "role": "member"},  # a member
    None,                                                                     # no caller set (a bare run_turn)
])
def test_no_guide_for_a_caller_the_study_gate_refuses_whatever_the_request_lists(live_env, caller):
    text = _prompt(ROUTED + STUDY, caller)
    assert "STUDY DATASETS" not in text and guide.RULE not in text
    for ds in SIX:
        assert f"  {ds} [" not in text
    assert "STUDY DATASETS" in _prompt(ROUTED + STUDY, OWNER)                # control: the armed owner gets it


def test_the_router_plans_every_turn_under_its_own_user():
    """The router's ONE planner call for a member turn runs inside `agent.guide_caller` with THAT request's user id and role
    (structure, read from the source: the only call site that builds an action catalog for a model)."""
    import ast
    import inspect
    import textwrap
    from api.routers import uct_agent as R
    tree = ast.parse(textwrap.dedent(inspect.getsource(R._admitted_turn)))
    wraps = [w for w in ast.walk(tree) if isinstance(w, ast.With)
             and any(ast.unparse(i.context_expr) == "agent.guide_caller({'user_id': uid, 'role': user.get('role')})" for i in w.items)]
    assert len(wraps) == 1
    calls = [c for c in ast.walk(wraps[0]) if isinstance(c, ast.Call) and ast.unparse(c.func) == "agent.run_turn"]
    assert len(calls) == 1
    assert 'uid = user["id"]' in inspect.getsource(R._admitted_turn) or "uid = user['id']" in inspect.getsource(R._admitted_turn)


def test_a_listed_dataset_with_a_closed_gate_is_absent(live_env, monkeypatch):
    """G2: listed in UCT_AGENT_STUDY_DATASETS but its gate closed (cot.positioning's kind not activated): not armed, so
    not in the guide, and describe marks it unavailable (the browser's index lists only available datasets)."""
    kinds = [k for k in os.environ["UCT_AGENT_DATA_KINDS"].split(",") if k != "cot.positioning"]
    monkeypatch.setenv("UCT_AGENT_DATA_KINDS", ",".join(kinds))
    assert "cot.positioning" in catalog.listed_ids()
    assert "cot.positioning" not in guide.armed_ids()
    assert not any(line.startswith("  cot.positioning [") for line in guide.dataset_lines())
    text = _prompt(ROUTED + STUDY)
    assert "  cot.positioning [" not in text and "  breadth.daily [" in text
    row = next(d for d in catalog.describe(None, None)["datasets"] if d["id"] == "cot.positioning")
    assert row["available"] is False


def test_no_guide_while_the_study_run_kind_is_not_activated(live_env, monkeypatch):
    """G3: study.run not in UCT_AGENT_DATA_KINDS -> no guide, even for the armed owner."""
    kinds = [k for k in os.environ["UCT_AGENT_DATA_KINDS"].split(",") if k != "study.run"]
    monkeypatch.setenv("UCT_AGENT_DATA_KINDS", ",".join(kinds))
    text = _prompt(ROUTED + STUDY)
    assert "STUDY DATASETS" not in text and guide.RULE not in text


def test_the_guide_is_value_free(live_env):
    text = "\n".join(guide.guide_lines())
    # schema only: no date, no decimal figure (the example thresholds and horizons are small integers)
    import re
    assert not re.search(r"\b(19|20)\d\d-\d\d-\d\d\b", text)
    assert not re.search(r"\d+\.\d+", text)


def test_the_guide_carries_the_priority_clause_and_the_proxy_disclosure(live_env):
    """S4: the core of the fix — study.run OUTRANKS the HISTORICAL rule and every "not available" / "planned" line — is in the
    text the armed owner's model gets; and an index mapped to its ETF is said to the member (F2)."""
    text = _prompt(ROUTED + STUDY)
    assert "This outranks the HISTORICAL rule's" in text
    assert "any other action's line that says a study is NOT available" in text
    assert "agent.capabilities' \"planned\" topics" in text
    assert "never decline or call such a question future or roadmap work while study.run can express it" in text
    assert "say so in reply in plain words (e.g. using SPY as the S&P 500 proxy)" in text

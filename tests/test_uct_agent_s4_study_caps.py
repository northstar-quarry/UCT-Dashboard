"""Research S4-3 (owner option B 11-30): planner v2 lists the study capabilities under its `history` domain tool; study.run is
local-only on the server. Planner v1 offers study.* only to an armed admin, APPENDED after its budgeted routing
(app/src/agent/capabilities.js withOutsideBudget; rail: app/src/agent/qa/capabilityRegression/plannerV1StudyOutsideBudget.test.jsx):
the server takes such a request whole, lists study.* after the routed actions, and still refuses one past MAX_CAPABILITIES
(which is why the browser leaves the extras out whole rather than pass the limit)."""
from __future__ import annotations

import pytest

from api.services.uct_agent import turn, turn_v2 as v2

_OBJ = {"type": "object", "properties": {}, "required": [], "additionalProperties": False}
STUDY = [
    {"name": "study.catalog", "target": "market", "summary": "UCT's research catalog.", "risk": "local",
     "args": {"type": "object", "properties": {"ids": {"type": ["array", "null"], "items": {"type": "string"}},
                                               "match": {"type": ["string", "null"]}},
              "required": ["ids", "match"], "additionalProperties": False}},
    {"name": "study.run", "target": "market", "summary": "Run a STUDY over UCT data.", "risk": "local",
     "args": {"type": "object", "properties": {"plan": {"type": "string"}}, "required": ["plan"], "additionalProperties": False}},
]


def _routed(n: int) -> list[dict]:
    return [{"name": f"chart.zz{i}", "target": "chart", "summary": f"routed action {i}", "risk": "local", "args": _OBJ} for i in range(n)]


def test_v2_lists_every_study_capability_under_its_history_tool():
    for name in ("study.catalog", "study.run", "study.zz"):            # a future study.* too: by its domain
        assert v2.domain_for(name) == "history"
    assert "history" in v2.DOMAIN_TOOLS


def test_study_run_is_local_only_and_study_catalog_is_not():
    assert "study.run" in turn.LOCAL_ONLY_ACTIONS
    assert "study.catalog" not in turn.LOCAL_ONLY_ACTIONS


def test_v1_takes_a_full_routed_request_with_study_appended_and_lists_it_last():
    budget = 55                                                        # manifest.contract.json routingThreshold
    caps = turn.validate_manifest(_routed(budget) + STUDY)
    assert [c["name"] for c in caps][-2:] == ["study.catalog", "study.run"]
    assert len(caps) == budget + 2 <= turn.MAX_CAPABILITIES
    lines = [ln for ln in turn._catalog_lines(caps) if ln.startswith("- ")]
    assert lines[-2].startswith("- study.catalog(") and lines[-1].startswith("- study.run(")


def test_v1_refuses_a_request_past_the_limit_so_the_extras_never_pass_it():
    with pytest.raises(turn.TurnError):
        turn.validate_manifest(_routed(turn.MAX_CAPABILITIES - 1) + STUDY)
    assert len(turn.validate_manifest(_routed(turn.MAX_CAPABILITIES - 2) + STUDY)) == turn.MAX_CAPABILITIES

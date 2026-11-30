"""Research S4-3 (AUDIT: v2-only): planner v2 lists the study capabilities under its `history` domain tool; study.run is
local-only on the server. (Planner v1 never offers them: app/src/agent/qa/capabilityRegression/plannerV1StudyExclusion.test.jsx.)"""
from __future__ import annotations

from api.services.uct_agent import turn, turn_v2 as v2


def test_v2_lists_every_study_capability_under_its_history_tool():
    for name in ("study.catalog", "study.run", "study.zz"):            # a future study.* too: by its domain
        assert v2.domain_for(name) == "history"
    assert "history" in v2.DOMAIN_TOOLS


def test_study_run_is_local_only_and_study_catalog_is_not():
    assert "study.run" in turn.LOCAL_ONLY_ACTIONS
    assert "study.catalog" not in turn.LOCAL_ONLY_ACTIONS

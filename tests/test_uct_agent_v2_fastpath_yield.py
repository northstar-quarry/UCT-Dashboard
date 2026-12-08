"""V2 FAST-PATH YIELD, the server half (UCT_AGENT_V2_FASTPATH; DARK, default "all"). The config key `v2_fastpath` is
ABSENT unless the env says exactly "yield" AND the planner is v2, so the config body is master's whenever it is off or
the planner is v1. The browser half (which reader branches yield) is app/src/agent/agentPlannerV2FastpathYield.test.jsx."""
import pytest
from fastapi.testclient import TestClient

from api.services.uct_agent import turn_v2 as v2
from tests.test_uct_agent_planner_v2 import app  # noqa: F401  (the router app fixture)


@pytest.mark.parametrize("raw,mode", [(None, "all"), ("", "all"), ("yield", "yield"), (" YIELD ", "yield"), ("all", "all"),
                                      ("1", "all"), ("on", "all"), ("yields", "all")])
def test_fastpath_mode_reads_only_yield(monkeypatch, raw, mode):
    monkeypatch.delenv(v2.FASTPATH_ENV, raising=False)
    if raw is not None:
        monkeypatch.setenv(v2.FASTPATH_ENV, raw)
    assert v2.fastpath_mode() == mode


@pytest.mark.parametrize("planner,raw,present", [("v2", "yield", True), ("v2", None, False), ("v2", "all", False),
                                                 ("v1", "yield", False), (None, "yield", False)])
def test_config_names_the_yield_only_for_planner_v2(app, monkeypatch, planner, raw, present):  # noqa: F811
    for k, v in ((v2.PLANNER_ENV, planner), (v2.FASTPATH_ENV, raw)):
        monkeypatch.delenv(k, raising=False)
        if v is not None:
            monkeypatch.setenv(k, v)
    body = TestClient(app).get("/api/agent/config").json()
    assert ("v2_fastpath" in body) is present and (not present or body["v2_fastpath"] == "yield")

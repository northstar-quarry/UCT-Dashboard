"""V2 FAST-PATH YIELD, the server half (UCT_AGENT_V2_FASTPATH_YIELD_ENABLED; DARK, default off). The config key `v2_fastpath` is
ABSENT unless the env is exactly "1" AND the planner is v2 AND the structured ask is on (UCT_AGENT_V2_ASK_ENABLED=1), so the config body is master's whenever it is off or
the planner is v1. The browser half (which reader branches yield) is app/src/agent/agentPlannerV2FastpathYield.test.jsx."""
import pytest
from fastapi.testclient import TestClient

from api.services.uct_agent import turn_v2 as v2
from tests.test_uct_agent_planner_v2 import app  # noqa: F401  (the router app fixture)


@pytest.mark.parametrize("raw,mode", [(None, "all"), ("", "all"), ("1", "yield"), (" 1", "all"), ("yield", "all"),
                                      ("true", "all"), ("on", "all"), ("0", "all")])
def test_fastpath_mode_reads_exactly_1(monkeypatch, raw, mode):
    monkeypatch.delenv(v2.FASTPATH_ENV, raising=False)
    if raw is not None:
        monkeypatch.setenv(v2.FASTPATH_ENV, raw)
    assert v2.fastpath_mode() == mode


@pytest.mark.parametrize("planner,raw,ask,present", [("v2", "1", "1", True), ("v2", None, "1", False), ("v2", "yield", "1", False),
                                                     ("v1", "1", "1", False), (None, "1", "1", False),
                                                     # arming precondition: no structured ask, no yield
                                                     ("v2", "1", None, False), ("v2", "1", "0", False), ("v2", "1", "true", False)])
def test_config_names_the_yield_only_for_planner_v2_with_the_ask(app, monkeypatch, planner, raw, ask, present):  # noqa: F811
    for k, v in ((v2.PLANNER_ENV, planner), (v2.FASTPATH_ENV, raw), (v2.ASK_ENV, ask)):
        monkeypatch.delenv(k, raising=False)
        if v is not None:
            monkeypatch.setenv(k, v)
    body = TestClient(app).get("/api/agent/config").json()
    assert ("v2_fastpath" in body) is present and (not present or body["v2_fastpath"] == "yield")


def test_the_gate_is_on_the_flag_ledger():
    """The env name carries a gate marker (ENABLED), so the AST ledger index sees it and docs/feature_flags.json must
    declare it (tests/test_feature_flag_ledger.py fails by name otherwise)."""
    import json
    from pathlib import Path
    from api.services import feature_flag_index as idx
    assert idx.is_gate(v2.FASTPATH_ENV) and idx.needs_declaration(v2.FASTPATH_ENV, None)
    ledger = json.loads((Path(__file__).resolve().parents[1] / "docs" / "feature_flags.json").read_text(encoding="utf-8"))
    row = ledger["flags"][v2.FASTPATH_ENV]
    assert row["status"] in ("dark", "pending") and row["where"] == []          # DARK: armed nowhere

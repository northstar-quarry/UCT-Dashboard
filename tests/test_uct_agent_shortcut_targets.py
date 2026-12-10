"""SHORTCUT TARGETS (UCT_AGENT_SHORTCUT_TARGETS_ENABLED; DARK, default OFF): the flag is SERVER-delivered. With it unset (or anything
but exactly "1") the config payload carries NO `shortcut_targets` key at all, so the body is master's; set, the key is
present and true. The browser half (every legacy fast-path write behind the shared target gate) is
app/src/agent/agentShortcutTargets.test.jsx."""
import pytest
from fastapi.testclient import TestClient

from api.services.uct_agent import turn
from tests.test_uct_agent_planner_v2 import app  # noqa: F401  (the router app fixture)


@pytest.mark.parametrize("raw,present", [(None, False), ("", False), ("0", False), ("true", False), ("on", False), (" 1 ", True), ("1", True)])
def test_the_key_is_absent_unless_the_flag_is_exactly_1(app, monkeypatch, raw, present):  # noqa: F811
    monkeypatch.delenv(turn.SHORTCUT_TARGETS_ENV, raising=False)
    if raw is not None:
        monkeypatch.setenv(turn.SHORTCUT_TARGETS_ENV, raw)
    body = TestClient(app).get("/api/agent/config").json()
    assert ("shortcut_targets" in body) is present
    if present:
        assert body["shortcut_targets"] is True
    assert turn.shortcut_targets_enabled() is present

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

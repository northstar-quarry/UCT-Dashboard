"""V1 SUPPLEMENT (C:/w/pl-notes/V1MISS-1207.md): the browser's routing v1 offers v2's top-scored band only while
/api/agent/config says `v1_supplement` (UCT_AGENT_V1_SUPPLEMENT_ENABLED exactly "1"). Off, the key is ABSENT."""
from __future__ import annotations

from api.services.uct_agent import turn


def test_the_config_key_is_absent_while_off_and_true_only_at_exactly_1(monkeypatch):
    from api.routers import uct_agent as router
    for v in (None, "", "0", "true", "on", " 1"):
        if v is None:
            monkeypatch.delenv(turn.V1_SUPPLEMENT_ENV, raising=False)
        else:
            monkeypatch.setenv(turn.V1_SUPPLEMENT_ENV, v)
        assert turn.v1_supplement_enabled() is False, v
        assert "v1_supplement" not in router.agent_config(user={"id": 1}), v
    monkeypatch.setenv(turn.V1_SUPPLEMENT_ENV, "1")
    assert turn.v1_supplement_enabled() is True
    assert router.agent_config(user={"id": 1})["v1_supplement"] is True


def test_the_flag_name_carries_the_ledger_suffix():
    assert turn.V1_SUPPLEMENT_ENV == "UCT_AGENT_V1_SUPPLEMENT_ENABLED"

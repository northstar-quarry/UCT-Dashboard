"""V2 TARGET CHECK (C:/w/pl-notes/V2-WRONG-CHART-SAFETY-1208.md): the browser's per-step chart-target check for planner v2 runs
only while /api/agent/config carries `v2_target_check` ("apply" | "card"); UCT_AGENT_V2_TARGET_CHECK_ENABLED exactly "1" turns it
on, UCT_AGENT_V2_TARGET_CHECK_INSIST exactly "card" makes an insisted soft objection a card. Off: the key is ABSENT."""
from __future__ import annotations

import pytest

from api.routers import uct_agent as rx
from api.services.uct_agent import turn_v2 as v2


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv(v2.TARGET_CHECK_ENV, raising=False)
    monkeypatch.delenv(v2.TARGET_CHECK_INSIST_ENV, raising=False)


@pytest.mark.parametrize("val", [None, "", "0", "true", "on", " 1", "apply", "card"])
def test_off_unless_exactly_1_and_the_config_key_is_absent(monkeypatch, val):
    if val is not None:
        monkeypatch.setenv(v2.TARGET_CHECK_ENV, val)
    monkeypatch.setenv(v2.TARGET_CHECK_INSIST_ENV, "apply")            # the insist knob alone never turns it on
    assert v2.target_check_mode() is None
    assert "v2_target_check" not in rx.agent_config(user={"id": 1})


@pytest.mark.parametrize("insist, want", [(None, "card"), ("", "card"), ("card", "card"), ("APPLY", "card"), (" apply", "card"), ("apply", "apply")])
def test_on_the_mode_is_card_unless_insist_is_exactly_apply(monkeypatch, insist, want):
    monkeypatch.setenv(v2.TARGET_CHECK_ENV, "1")
    if insist is not None:
        monkeypatch.setenv(v2.TARGET_CHECK_INSIST_ENV, insist)
    assert v2.target_check_mode() == want
    assert rx.agent_config(user={"id": 1})["v2_target_check"] == want


def test_the_flag_names():
    assert v2.TARGET_CHECK_ENV == "UCT_AGENT_V2_TARGET_CHECK_ENABLED"
    assert v2.TARGET_CHECK_INSIST_ENV == "UCT_AGENT_V2_TARGET_CHECK_INSIST"

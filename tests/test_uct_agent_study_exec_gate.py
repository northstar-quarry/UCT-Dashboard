"""Research-to-execution's OWN server gate (#3779 review, 2026-12-03): study results feed chart / list WRITES
(study.openCharts, and every {from: <study>} reference) only while UCT_AGENT_DATA_KINDS ALSO lists `study.openCharts`.

The mechanism is the existing kind allowlist: /api/agent/config sends `data_kinds` (gateway.enabled_kinds), and the browser
registers each server-gated capability from it (app/src/agent/capabilities/study.js EXEC_KIND / studyExecArmed). Default OFF:
production's armed read-only study (2026-12-02: catalog.describe, study.run, study.explain listed for one admin) does NOT arm
it. `study.openCharts` is an activation marker, never a data read: the gateway has no such kind, so a read of it is refused.
The browser half: app/src/agent/agentStudyExecGate.test.jsx.
"""
from __future__ import annotations

import os
import re

import pytest

import api.routers.uct_agent  # noqa: F401 — as the app does
from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata import gateway as gw

UID = "00000000-0000-4000-8000-000000000001"
EXEC_KIND = "study.openCharts"
#: production's 2026-12-02 kinds (study armed for one admin): the gate is NOT among them
LIVE_KINDS = "catalog.describe,study.run,study.explain,bars.daily,fundamentals,cot.positioning,screen.run,instrument.resolve"
STUDY_JS = os.path.join(os.path.dirname(__file__), "..", "app", "src", "agent", "capabilities", "study.js")


@pytest.fixture()
def live_env(monkeypatch):
    """The production env of 2026-12-02 (non-secret config; a placeholder user id)."""
    for k, v in {
        "UCT_AGENT_STUDY": "1", "UCT_AGENT_STUDY_USERS": UID,
        "UCT_AGENT_DATA": "1", "UCT_AGENT_SCAN": "1", "UCT_AGENT_ISOLATED": "1", "UCT_AGENT_ISOLATED_KINDS": "study.run",
        "UCT_AGENT_DATA_KINDS": LIVE_KINDS, "UCT_AGENT_MEMBERS_ENABLED": "0",
    }.items():
        monkeypatch.setenv(k, v)
    gw._reset_for_test(None)
    yield
    gw._reset_for_test(None)


def _config():
    from api.routers import uct_agent as R
    return R.agent_config({"id": UID, "role": "admin"})


def test_armed_study_without_the_gate_does_not_send_it(live_env):
    cfg = _config()
    assert cfg.get("study") is True
    assert {"catalog.describe", "study.run", "study.explain"} <= set(cfg["data_kinds"])     # read-only study unaffected
    assert EXEC_KIND not in cfg["data_kinds"]


def test_listing_the_gate_sends_it(live_env, monkeypatch):
    monkeypatch.setenv(gw.KINDS_ENV, LIVE_KINDS + "," + EXEC_KIND)
    cfg = _config()
    assert cfg.get("study") is True and EXEC_KIND in cfg["data_kinds"]
    assert {"catalog.describe", "study.run", "study.explain"} <= set(cfg["data_kinds"])


@pytest.mark.parametrize("kinds", [None, "", "*", "all", "study.opencharts", "study.openCharts ;study.run", "study.*"])
def test_fails_closed_unless_named_exactly(live_env, monkeypatch, kinds):
    if kinds is None:
        monkeypatch.delenv(gw.KINDS_ENV, raising=False)
    else:
        monkeypatch.setenv(gw.KINDS_ENV, kinds)
    assert EXEC_KIND not in _config()["data_kinds"]


def test_gateway_off_sends_no_gate_even_when_listed(live_env, monkeypatch):
    monkeypatch.setenv(gw.KINDS_ENV, LIVE_KINDS + "," + EXEC_KIND)
    monkeypatch.setenv(gw.DATA_ENV, "0")
    assert EXEC_KIND not in _config()["data_kinds"]


def test_the_gate_is_never_a_readable_kind(live_env, monkeypatch):
    monkeypatch.setenv(gw.KINDS_ENV, LIVE_KINDS + "," + EXEC_KIND)
    assert EXEC_KIND not in gw.registry().names()
    out = gw.read(EXEC_KIND, {}, user_id=UID, turn_id="t-exec-gate", purpose="answer")
    assert out["status"] != "ok" and env.validate_envelope(out) == []


def test_the_browser_reads_the_same_name():
    src = open(STUDY_JS, encoding="utf-8").read()
    assert re.search(r"export const EXEC_KIND = '([^']+)'", src).group(1) == EXEC_KIND

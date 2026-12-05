"""FULFILMENT ACCOUNTING, REPORT-ONLY -- the server side (2026-12-05; AGENT-COMMON-ARCHITECTURE.md §3.5).

UCT_AGENT_ITEMS_REPORT (default OFF): with it on, every model turn asks the model for `items` (the declared steps, each
with `change`: did the member ask for a change?) and the config tells the browser `items_report: true`, so it reports a
declared change that did not happen (app/src/agent/fulfilment.js). It changes the prompt, the schema and the output tokens
of every turn: an owner decision, measured first. OFF: the turn and the config are byte for byte master's.
No paid call: every model call here is a scripted caller.
"""
from __future__ import annotations

import importlib

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.test_uct_agent_ledger_pr2b import BASE_KWARGS_SHA, MEMBER, OWNER, _run, _sha

turn = importlib.import_module("api.services.uct_agent.turn")
li = importlib.import_module("api.services.uct_agent.ledger_items")
ls = importlib.import_module("api.services.uct_agent.ledger_stats")
rx = importlib.import_module("api.routers.uct_agent")


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    for k in (ls.LEDGER_ENV, ls.LEDGER_USERS_ENV, rx.MEMBERS_ENV, li.ITEMS_REPORT_ENV, li.CLAUSE_REPORT_ENV):
        monkeypatch.delenv(k, raising=False)


@pytest.mark.parametrize("value,want", [(None, False), ("", False), ("0", False), ("off", False), ("shadow", False),
                                        ("1", True), ("on", True), ("ON", True), ("true", True)])
def test_the_flag_is_off_unless_set(monkeypatch, value, want):
    if value is not None:
        monkeypatch.setenv(li.ITEMS_REPORT_ENV, value)
    assert li.items_report_on() is want


@pytest.mark.parametrize("who", ["owner", "member"])
@pytest.mark.parametrize("requested", [None, "off", "on"])
def test_flag_on_every_turn_asks_for_items_off_master(monkeypatch, who, requested):
    user = OWNER if who == "owner" else MEMBER
    assert rx._ledger_items(user, requested) is False                       # off (and no ledger): master
    monkeypatch.setenv(li.ITEMS_REPORT_ENV, "1")
    assert rx._ledger_items(user, requested) is True                        # report-only: every turn, every caller


def test_the_config_says_items_report_only_with_the_flag(monkeypatch):
    assert rx._ledger_config(MEMBER) == {}                                  # off: the key is ABSENT (master's body)
    monkeypatch.setenv(li.ITEMS_REPORT_ENV, "1")
    assert rx._ledger_config(MEMBER) == {"items_report": True}
    # the ledger's own mode is unchanged by it (a member stays off; no ledger rows are accepted from them)
    assert ls.ledger_mode(MEMBER) == "off"


def test_flag_off_the_turn_is_byte_for_byte_master():
    out, sent = _run(None)
    assert _sha(sent) == BASE_KWARGS_SHA
    assert "items" not in out["envelope"]


def test_items_declare_change_as_a_required_boolean():
    s = li.items_schema()["items"]
    assert s["properties"]["change"] == {"type": "boolean"} and "change" in s["required"]
    assert "`change`" in li.ITEMS_RULE


def test_flag_on_a_turn_reaches_run_turn_with_items_for_a_member(monkeypatch):
    seen = {}

    def fake_run_turn(**kw):
        seen.update(kw)
        return {"envelope": {"disposition": "answer", "reply": "ok", "question": None, "ops": [], "unsupported_category": None},
                "usage": {"model": "m", "input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0, "stages": {}}, "title": None}
    monkeypatch.setattr(turn, "run_turn", fake_run_turn)
    monkeypatch.setattr(rx, "is_paid_user", lambda u: True)
    monkeypatch.setenv(rx.MEMBERS_ENV, "1")
    from api.middleware.auth_middleware import get_current_user_with_plan
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(MEMBER)
    client = TestClient(app, raise_server_exceptions=False)
    r = client.post("/api/agent/turn", json={"message": "hi", "capabilities": []})
    assert r.status_code == 200, r.text
    assert "items" not in seen                                              # off: master
    seen.clear()
    monkeypatch.setenv(li.ITEMS_REPORT_ENV, "1")
    r = client.post("/api/agent/turn", json={"message": "hi", "capabilities": []})
    assert r.status_code == 200, r.text
    assert seen.get("items") is True


# ── request coverage, plan-independent (owner 2026-12-05): UCT_AGENT_CLAUSE_REPORT off | log | show, default off ──
@pytest.mark.parametrize("value,want", [(None, "off"), ("", "off"), ("1", "off"), ("on", "off"), ("shadow", "off"),
                                        ("log", "log"), ("LOG", "log"), ("show", "log"), (" show ", "log")])
def test_the_clause_flag_is_off_unless_log_or_show(monkeypatch, value, want):
    if value is not None:
        monkeypatch.setenv(li.CLAUSE_REPORT_ENV, value)
    assert li.clause_report_mode() == want


def test_the_config_says_clause_report_only_with_its_flag(monkeypatch):
    assert rx._ledger_config(MEMBER) == {}                                  # off: the key is ABSENT (master's body)
    monkeypatch.setenv(li.CLAUSE_REPORT_ENV, "log")
    assert rx._ledger_config(MEMBER) == {"clause_report": "log"}
    monkeypatch.setenv(li.CLAUSE_REPORT_ENV, "show")
    monkeypatch.setenv(li.ITEMS_REPORT_ENV, "1")
    assert rx._ledger_config(MEMBER) == {"items_report": True, "clause_report": "log"}   # no recorded A7 pass: show → log


@pytest.mark.parametrize("who", ["owner", "member"])
def test_the_clause_flag_alone_asks_the_model_for_nothing(monkeypatch, who):
    """The clause check reads the member's words and what ran; it never changes the prompt (no items asked for)."""
    monkeypatch.setenv(li.CLAUSE_REPORT_ENV, "show")
    assert rx._ledger_items(OWNER if who == "owner" else MEMBER, None) is False


# ── AUDIT GO condition (A7, sealed corpus 2026-12-05: 76/100 turns with a split error): "show" is REFUSED until a recorded
# AUDIT re-measure passes. Only `log` is permitted; `show` falls back to `log` with a one-time warning.
def test_show_is_refused_without_a_recorded_a7_pass(monkeypatch, caplog):
    assert li.A7_PASS_RECORD is None                                        # nothing recorded: the shipped state
    monkeypatch.setattr(li, "_SHOW_REFUSED_WARNED", False)
    monkeypatch.setenv(li.CLAUSE_REPORT_ENV, "show")
    with caplog.at_level("WARNING"):
        assert li.clause_report_mode() == "log"
        assert li.clause_report_mode() == "log"
    warned = [r for r in caplog.records if "UCT_AGENT_CLAUSE_REPORT" in r.getMessage()]
    assert len(warned) == 1                                                 # once, not per turn


def test_show_is_allowed_only_with_a_named_a7_pass_record(monkeypatch):
    monkeypatch.setenv(li.CLAUSE_REPORT_ENV, "show")
    monkeypatch.setattr(li, "A7_PASS_RECORD", "AUDIT-2 re-measure <record id>")
    assert li.clause_report_mode() == "show"
    monkeypatch.setattr(li, "A7_PASS_RECORD", "")                           # an empty name is not a record
    assert li.clause_report_mode() == "log"

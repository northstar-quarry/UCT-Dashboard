"""M1 ON-2 -- the switch, server side (C:/w/M1-ON-CUTOVER-PLAN-2026-11-30.md §3 + REV 2 items 2, 3).

`on` (the wrong-chart checks enforce; the model is asked for step items) is reachable for exactly ONE kind of user: an ADMIN
on UCT_AGENT_LEDGER_USERS while UCT_AGENT_LEDGER=on. Everyone else is exactly as before.

  R-ON-1  member door: a member, env `on`, sending ledger:'on', EVEN listed and with the member door open -> ledger_mode
          'off', /config without `ledger`, no items in the model request. The role check is decisive, not the list.
  R-ON-2  allowlist: an admin not on UCT_AGENT_LEDGER_USERS -> off (and no items).
  R-ON-3  off identity: env unset or `shadow`, a browser asking `on` -> everything run_turn hands the model is the PR2b
          pin (BASE_KWARGS_SHA) byte for byte.
  R-ON-5  the member door (UCT_AGENT_MEMBERS_ENABLED) is untouched: still '1'-only, still 403s a member while closed,
          whatever the ledger says.
  R-ON-6  fail closed: env unset / empty / unknown -> off; an empty list -> nobody; the mode is read per request (late
          bound), never at import.
(R-ON-4, the browser cap, is app/src/agent/ledger/on2Switch.test.js.)  No paid call: every model call is scripted.
"""
from __future__ import annotations

import hashlib
import importlib
import json
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

turn = importlib.import_module("api.services.uct_agent.turn")
ls = importlib.import_module("api.services.uct_agent.ledger_stats")
rx = importlib.import_module("api.routers.uct_agent")
pr2b = importlib.import_module("tests.test_uct_agent_ledger_pr2b")

OWNER = {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a01", "plan": "pro", "role": "admin"}
ADMIN2 = {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a09", "plan": "pro", "role": "admin"}
MEMBER = {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a02", "plan": "pro", "role": "user"}
BOTH = f"{OWNER['id']},{MEMBER['id']}"
PLANNER_ENV = importlib.import_module("api.services.uct_agent.turn_v2").PLANNER_ENV


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for k in (ls.LEDGER_ENV, ls.LEDGER_USERS_ENV, rx.MEMBERS_ENV, PLANNER_ENV):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(rx, "is_paid_user", lambda u: u.get("plan") != "free")
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)


def _app(user):
    from api.middleware.auth_middleware import get_current_user_with_plan
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app, raise_server_exceptions=False)


def _turn_kwargs(monkeypatch, user, body_ledger="on"):
    """POST /api/agent/turn as `user` with ledger:<body_ledger>; returns (status, the kwargs the router gave run_turn)."""
    seen = {}

    def fake_run_turn(**kw):
        seen.update(kw)
        return {"envelope": {"disposition": "answer", "reply": "ok", "question": None, "ops": [], "unsupported_category": None},
                "usage": {"model": "m", "input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0, "stages": {}}, "title": None}
    monkeypatch.setattr(turn, "run_turn", fake_run_turn)
    r = _app(user).post("/api/agent/turn", json={"message": "hi", "capabilities": [], "ledger": body_ledger})
    return r.status_code, seen


# ── R-ON-1: the member door -- the role is decisive ─────────────────────────────────────────────────────────────────
def test_R_ON_1_a_member_never_gets_on_even_listed_with_the_door_open_and_asking(monkeypatch):
    monkeypatch.setenv(rx.MEMBERS_ENV, "1")                    # the door open (a member reaches the Agent at all)
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, BOTH)              # ...and the member "somehow" on the list
    assert ls.ledger_mode(MEMBER) == "off"
    assert "ledger" not in _app(MEMBER).get("/api/agent/config").json()
    assert rx._ledger_items(MEMBER, "on") is False
    status, seen = _turn_kwargs(monkeypatch, MEMBER, "on")     # the browser key `on` and ledger:'on' in the body
    assert status == 200 and seen and "items" not in seen
    # the same request from the listed admin DOES reach `on` -- so the member's `off` is the role, nothing else
    assert ls.ledger_mode(OWNER) == "on"
    assert _app(OWNER).get("/api/agent/config").json()["ledger"] == "on"
    status, seen = _turn_kwargs(monkeypatch, OWNER, "on")
    assert status == 200 and seen.get("items") is True


@pytest.mark.parametrize("role", ["user", "member", "Admin", "ADMIN", "", None, "admin "])
def test_R_ON_1_only_the_exact_admin_role_counts(monkeypatch, role):
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    who = {"id": OWNER["id"], "plan": "pro", "role": role}
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    assert ls.ledger_mode(who) == "off"
    assert rx._ledger_items(who, "on") is False


# ── R-ON-2: the allowlist ───────────────────────────────────────────────────────────────────────────────────────────
def test_R_ON_2_an_admin_not_on_the_list_is_off(monkeypatch):
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    assert ls.ledger_mode(ADMIN2) == "off"
    assert "ledger" not in _app(ADMIN2).get("/api/agent/config").json()
    status, seen = _turn_kwargs(monkeypatch, ADMIN2, "on")
    assert status == 200 and seen and "items" not in seen
    assert ls.ledger_mode(OWNER) == "on"                       # the listed admin, same env


# ── R-ON-3: off identity -- env unset / shadow, the browser asking `on`: the model sees the PR2b pin ────────────────
@pytest.mark.parametrize("env", [None, "shadow"])
@pytest.mark.parametrize("requested", [None, "off", "shadow", "on"])
def test_R_ON_3_off_and_shadow_hand_the_model_the_pinned_kwargs(monkeypatch, env, requested):
    if env:
        monkeypatch.setenv(ls.LEDGER_ENV, env)
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    calls = []

    def caller(**kw):
        calls.append(kw)
        return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text=json.dumps(
            {"disposition": "apply", "reply": "", "question": None, "ops": [pr2b.OPS[0]], "unsupported_category": None,
             "research": None, "title": None, "correction": None, "wants_explanation": False}))],
            stop_reason="end_turn", usage=types.SimpleNamespace(input_tokens=1, output_tokens=1))
    # the router's own decision, threaded exactly as _admitted_turn threads it
    turn.run_turn(message="switch SPY to bars and AMD to line", context=pr2b.CTX, history=[], capabilities=pr2b.CAPS,
                  caller=caller, **({"items": True} if rx._ledger_items(OWNER, requested) else {}))
    sent = {k: v for k, v in calls[0].items() if k != "messages"}
    assert hashlib.sha256(json.dumps(sent, sort_keys=True, default=str).encode()).hexdigest() == pr2b.BASE_KWARGS_SHA
    assert pr2b.BASE_KWARGS_SHA.startswith("a5fa39dab6")


# ── R-ON-5: the member door is untouched ───────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("ledger_env", [None, "shadow", "on"])
def test_R_ON_5_the_member_door_is_independent_of_the_ledger(monkeypatch, ledger_env):
    if ledger_env:
        monkeypatch.setenv(ls.LEDGER_ENV, ledger_env)
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, BOTH)
    assert rx.MEMBERS_ENV == "UCT_AGENT_MEMBERS_ENABLED"
    for v, want in ((None, False), ("0", False), ("on", False), ("true", False), ("1", True)):
        if v is None:
            monkeypatch.delenv(rx.MEMBERS_ENV, raising=False)
        else:
            monkeypatch.setenv(rx.MEMBERS_ENV, v)
        assert rx.members_enabled() is want
        assert _app(MEMBER).get("/api/agent/config").status_code == (200 if want else 403)
        assert _app(OWNER).get("/api/agent/config").json()["members"] is want


# ── R-ON-6: fail closed, read per request ──────────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("env", [None, "", "  ", "0", "off", "1", "true", "yes", "enforce", "on,shadow", "o n"])
def test_R_ON_6_unset_empty_or_unknown_env_is_off(monkeypatch, env):
    if env is not None:
        monkeypatch.setenv(ls.LEDGER_ENV, env)
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    assert ls.ledger_mode(OWNER) == "off"
    assert "ledger" not in _app(OWNER).get("/api/agent/config").json()
    assert rx._ledger_items(OWNER, "on") is False


@pytest.mark.parametrize("users", [None, "", " ", ",", " , ,"])
def test_R_ON_6_an_empty_list_is_nobody(monkeypatch, users):
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    if users is not None:
        monkeypatch.setenv(ls.LEDGER_USERS_ENV, users)
    for who in (OWNER, ADMIN2, {"id": "", "role": "admin"}, {"id": None, "role": "admin"}, {"role": "admin"}):
        assert ls.ledger_mode(who) == "off"
        assert rx._ledger_items(who, "on") is False


def test_R_ON_6_the_mode_is_read_per_request_never_at_import(monkeypatch):
    # import time had neither env set (the autouse fixture cleared them); every change below must show at the next call
    c = _app(OWNER)
    assert ls.ledger_mode(OWNER) == "off" and "ledger" not in c.get("/api/agent/config").json()
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    assert ls.ledger_mode(OWNER) == "off"                      # still no list
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    assert ls.ledger_mode(OWNER) == "on" and c.get("/api/agent/config").json()["ledger"] == "on"
    assert rx._ledger_items(OWNER, "on") is True
    monkeypatch.setenv(ls.LEDGER_ENV, "shadow")                # rollback lever 2: the next request is shadow
    assert c.get("/api/agent/config").json()["ledger"] == "shadow" and rx._ledger_items(OWNER, "on") is False
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, ADMIN2["id"])      # the list changes: the owner is off at the next call
    assert ls.ledger_mode(OWNER) == "off"
    monkeypatch.delenv(ls.LEDGER_ENV)
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    assert ls.ledger_mode(OWNER) == "off" and "ledger" not in c.get("/api/agent/config").json()


def test_R_ON_6_a_reloaded_module_does_not_freeze_the_env(monkeypatch):
    # an import-time read would capture the env as it is during (re)load; set it `on` for the load, then clear it
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    mod = importlib.reload(ls)
    try:
        monkeypatch.delenv(ls.LEDGER_ENV)
        assert mod.ledger_mode(OWNER) == "off"
        monkeypatch.setenv(ls.LEDGER_ENV, "on")
        monkeypatch.delenv(ls.LEDGER_USERS_ENV)
        assert mod.ledger_mode(OWNER) == "off"
    finally:
        monkeypatch.undo()
        importlib.reload(ls)


# ── the stats route takes an `on` row from the armed admin (the §6.3 `mode='on'` ledger stat) ──────────────────────
def test_an_on_stat_row_is_accepted_for_the_armed_admin_only(monkeypatch):
    pr1 = importlib.import_module("tests.test_uct_agent_ledger_pr1")
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    assert _app(OWNER).post("/api/agent/ledger", json=pr1._stats(mode="on")).status_code == 200
    assert _app(ADMIN2).post("/api/agent/ledger", json=pr1._stats(mode="on")).status_code == 404   # not listed: the route is off


# ── AUDIT-2 F2: planner v2 caps the server's mode at shadow (no items, no enforcement path under v2) ───────────────────
@pytest.mark.parametrize("planner", ["v2", "V2", " v2 "])
def test_F2_planner_v2_caps_the_armed_admin_at_shadow(monkeypatch, planner):
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    monkeypatch.setenv(PLANNER_ENV, planner)
    assert ls.ledger_mode(OWNER) == "shadow"
    body = _app(OWNER).get("/api/agent/config").json()
    assert body["ledger"] == "shadow" and body["planner"] == "v2"
    assert rx._ledger_items(OWNER, "on") is False
    status, seen = _turn_kwargs(monkeypatch, OWNER, "on")
    assert status == 200 and seen and "items" not in seen
    monkeypatch.setenv(PLANNER_ENV, "v1")                      # per request: back on v1, the same admin is `on` again
    assert ls.ledger_mode(OWNER) == "on" and rx._ledger_items(OWNER, "on") is True


def test_F2_planner_v2_leaves_shadow_and_off_as_they_are(monkeypatch):
    monkeypatch.setenv(PLANNER_ENV, "v2")
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    monkeypatch.setenv(ls.LEDGER_ENV, "shadow")
    assert ls.ledger_mode(OWNER) == "shadow" and ls.ledger_mode(ADMIN2) == "off" and ls.ledger_mode(MEMBER) == "off"
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    assert ls.ledger_mode(ADMIN2) == "off" and ls.ledger_mode(MEMBER) == "off"   # the cap never RAISES anyone


def test_F2_an_unreadable_planner_fails_closed_to_shadow(monkeypatch):
    monkeypatch.setenv(ls.LEDGER_ENV, "on")
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, OWNER["id"])
    tv2 = importlib.import_module("api.services.uct_agent.turn_v2")
    monkeypatch.setattr(tv2, "planner", lambda: (_ for _ in ()).throw(RuntimeError("boom")))
    assert ls.ledger_mode(OWNER) == "shadow"


# ── AUDIT-2 N1: an admin with no id never matches the list (not even an entry "None" or "") ──────────────────────────
@pytest.mark.parametrize("env", ["on", "shadow"])
@pytest.mark.parametrize("who", [{"role": "admin"}, {"id": None, "role": "admin"}, {"id": "", "role": "admin"},
                                 {"id": "  ", "role": "admin"}])
def test_N1_an_admin_without_an_id_is_off_whatever_the_list(monkeypatch, env, who):
    monkeypatch.setenv(ls.LEDGER_ENV, env)
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, f"None,null,{OWNER['id']}, ,")
    assert ls.ledger_mode(who) == "off"
    assert rx._ledger_items(who, "on") is False
    assert ls.ledger_mode(OWNER) == env                         # the listed owner, same env

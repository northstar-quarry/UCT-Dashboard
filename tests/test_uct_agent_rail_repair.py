"""R1 RAIL CHALLENGE (UCT_AGENT_RAIL_REPAIR_ENABLED, default OFF; pl-notes LANGUAGE-RULES-R1R3-DESIGN-1208): a browser
word-reading rail that would ask about the model's plan sends it back ONCE with the rail's finding as a repair (the reroute
call). The server's side, pinned here:
  • the flag is on only when set to exactly "1";
  • the config serves `rail_repair` to ADMINS only, and only while the flag is on (absent otherwise: the body is master's);
  • flag ON: a non-NL-1 repair request reaches the model as <validation_error> and the turn says usage.repaired = browser;
  • flag OFF: a non-NL-1 repair request is ignored exactly as before (no validation block).
No paid call: every model response is a fake (tests.test_uct_agent.caller_of)."""
from __future__ import annotations

import pytest

from api.services.uct_agent import turn
from tests.test_uct_agent import CAPS, CTX, _resp, caller_of, env

GOOD = {"action": "chart.setType", "target": "c1", "args": {"type": "bars"}}


@pytest.fixture(autouse=True)
def _no_cost(monkeypatch):
    monkeypatch.setattr(turn, "_record_cost", lambda resp: 0.001)
    monkeypatch.delenv(turn.NL1_ENV, raising=False)
    monkeypatch.delenv(turn.PLAN_REPAIR_ENV, raising=False)


def run(c, **kw):
    return turn.run_turn(message="make the chart across from SPY bars", context=CTX, history=[], capabilities=CAPS, caller=c, **kw)


def _sent(c) -> str:
    return repr(c.calls[0])


def test_the_flag_is_off_unless_set_to_1(monkeypatch):
    monkeypatch.delenv(turn.RAIL_REPAIR_ENV, raising=False)
    assert turn.rail_repair_enabled() is False
    for v in ("0", "true", "yes", "", "on"):
        monkeypatch.setenv(turn.RAIL_REPAIR_ENV, v)
        assert turn.rail_repair_enabled() is False
    monkeypatch.setenv(turn.RAIL_REPAIR_ENV, "1")
    assert turn.rail_repair_enabled() is True


def test_config_serves_rail_repair_to_admins_only_and_only_while_on(monkeypatch):
    from api.routers import uct_agent as router
    monkeypatch.delenv(turn.RAIL_REPAIR_ENV, raising=False)
    assert "rail_repair" not in router.agent_config(user={"id": 1, "role": "admin"})
    monkeypatch.setenv(turn.RAIL_REPAIR_ENV, "1")
    assert router.agent_config(user={"id": 1, "role": "admin"})["rail_repair"] is True
    assert "rail_repair" not in router.agent_config(user={"id": 2, "role": "member"})
    assert "rail_repair" not in router.agent_config(user={"id": 3})


def test_flag_on_a_default_path_repair_reaches_the_model_as_a_validation_error(monkeypatch):
    monkeypatch.setenv(turn.RAIL_REPAIR_ENV, "1")
    c = caller_of(_resp(env("apply", ops=[GOOD])))
    out = run(c, reroute=True, repair={"errors": ["UCT could not match a position the request states."], "plan": [GOOD]},
              repair_admin=True)
    assert "UCT could not match a position" in _sent(c)
    assert out["usage"]["repaired"] == "browser"
    assert len(c.calls) == 1                                         # the repair is the reroute call itself: never a further round


def test_flag_off_a_default_path_repair_is_ignored_exactly_as_before(monkeypatch):
    monkeypatch.delenv(turn.RAIL_REPAIR_ENV, raising=False)
    c = caller_of(_resp(env("apply", ops=[GOOD])))
    out = run(c, reroute=True, repair={"errors": ["UCT could not match a position the request states."], "plan": [GOOD]})
    assert "UCT could not match a position" not in _sent(c)
    assert out["usage"].get("repaired") is None


# ── GAP 2 (AUDIT ruling 12-09, T3): the exclusion gate's revert exception — its OWN flag, admin-only, absent while off ──
def test_revert_exception_flag_is_off_unless_set_to_1(monkeypatch):
    monkeypatch.delenv(turn.REVERT_EXCEPTION_ENV, raising=False)
    assert turn.revert_exception_enabled() is False
    for v in ("0", "true", "yes", "", "on"):
        monkeypatch.setenv(turn.REVERT_EXCEPTION_ENV, v)
        assert turn.revert_exception_enabled() is False
    monkeypatch.setenv(turn.REVERT_EXCEPTION_ENV, "1")
    assert turn.revert_exception_enabled() is True


def test_config_serves_revert_exception_to_admins_only_independent_of_rail_repair(monkeypatch):
    from api.routers import uct_agent as router
    monkeypatch.delenv(turn.REVERT_EXCEPTION_ENV, raising=False)
    monkeypatch.setenv(turn.RAIL_REPAIR_ENV, "1")
    assert "revert_exception" not in router.agent_config(user={"id": 1, "role": "admin"})
    monkeypatch.setenv(turn.REVERT_EXCEPTION_ENV, "1")
    monkeypatch.delenv(turn.RAIL_REPAIR_ENV, raising=False)
    cfg = router.agent_config(user={"id": 1, "role": "admin"})
    assert cfg["revert_exception"] is True and "rail_repair" not in cfg
    assert "revert_exception" not in router.agent_config(user={"id": 2, "role": "member"})


# ── AUDIT-2 N1 (12-09): the server enforces the admin-only serving: a member's hand-made repair is ignored ──
def test_flag_on_a_members_repair_is_ignored_exactly_as_with_the_flag_off(monkeypatch):
    monkeypatch.setenv(turn.RAIL_REPAIR_ENV, "1")
    for kw in ({}, {"repair_admin": False}):
        c = caller_of(_resp(env("apply", ops=[GOOD])))
        out = run(c, reroute=True, repair={"errors": ["UCT could not match a position the request states."], "plan": [GOOD]}, **kw)
        assert "UCT could not match a position" not in _sent(c)
        assert out["usage"].get("repaired") is None


def test_the_router_passes_repair_admin_from_the_users_role(monkeypatch):
    """the turn route (not the browser) decides who may repair: admin -> True, a paid member -> False"""
    from tests.test_uct_agent import ADMIN, MEMBER
    from api.routers import uct_agent as rx
    from api.services.uct_agent import store
    from api.services import daily_counters
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user_with_plan
    monkeypatch.setenv("UCT_AGENT_MEMBERS_ENABLED", "1")
    monkeypatch.setenv(turn.RAIL_REPAIR_ENV, "1")
    monkeypatch.setattr(rx, "is_paid_user", lambda u: True)
    monkeypatch.setattr(rx, "_et_day", lambda: "2026-10-07")
    seen = []

    def fake(**kw):
        seen.append(kw.get("repair_admin"))
        return {"envelope": env("answer", reply="hi"), "usage": {}, "title": None}
    monkeypatch.setattr(turn, "run_turn", fake)
    for user, want in ((ADMIN, True), (MEMBER, False)):
        daily_counters.clear()
        store._reset_for_tests()
        app = FastAPI()
        app.include_router(rx.router)
        app.dependency_overrides[get_current_user_with_plan] = lambda u=user: u
        r = TestClient(app).post("/api/agent/turn", json={"message": "hi", "context": CTX})
        assert r.status_code == 200, r.text
        assert seen[-1] is want
    daily_counters.clear()

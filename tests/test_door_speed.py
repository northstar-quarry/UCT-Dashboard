"""Fast mode on the door: the smoke test account only, armed only by DOOR_FAST_TEST=1, charged at the fast price."""
import threading
from types import SimpleNamespace

import pytest

from api.services import door_call_shape, door_call_times, door_speed
from api.services import definition_conversation as dconv
from api.services.catalyst import cost_guard

SMOKE = "smoke-id-for-tests"


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.setenv("SMOKE_USER_ID", SMOKE)
    monkeypatch.delenv(door_speed.ARM_ENV, raising=False)
    token = door_speed.begin(False)
    yield
    door_speed.end(token)


class _Refused(Exception):
    def __init__(self, status, message=""):
        super().__init__(message)
        self.status_code, self.message = status, message


def _msg(speed=None, model="claude-opus-5-5"):
    return SimpleNamespace(model=model, stop_reason="tool_use",
                           usage=SimpleNamespace(output_tokens=10, cache_read_input_tokens=0,
                                                 cache_creation_input_tokens=0, speed=speed))


# ------------------------------------------------------------------ who gets it
def test_unarmed_nobody_is_fast():
    assert door_speed.wanted("fast", SMOKE) is False


def test_armed_only_the_smoke_account_asking_by_name(monkeypatch):
    monkeypatch.setenv(door_speed.ARM_ENV, "1")
    assert door_speed.wanted("fast", SMOKE) is True
    assert door_speed.wanted("fast", "a-member") is False           # a member sending the field: normal speed
    assert door_speed.wanted(None, SMOKE) is False                  # not asked: normal speed
    assert door_speed.wanted("standard", SMOKE) is False
    assert door_speed.wanted("fast", None) is False


@pytest.mark.parametrize("value", ["", "0", "true", "yes", " 2"])
def test_only_exactly_1_arms(monkeypatch, value):
    monkeypatch.setenv(door_speed.ARM_ENV, value)
    assert door_speed.armed() is False


# ------------------------------------------------------------------ the request
def test_inactive_request_is_the_same_object():
    req = {"model": "m", "messages": []}
    assert door_speed.with_speed(req) is req


def test_active_request_carries_speed_and_keeps_other_extra_body():
    door_speed.begin(True)
    req = {"model": "m", "extra_body": {"other": 1}}
    out = door_speed.with_speed(req)
    assert out["extra_body"] == {"other": 1, "speed": "fast"} and "speed" not in req.get("extra_body")
    assert door_speed.without(out) == req
    assert "extra_body" not in door_speed.without(door_speed.with_speed({"model": "m"}))


def test_send_inactive_passes_through():
    seen = []
    door_speed.send(lambda **r: seen.append(r) or "ok", {"model": "m"})
    assert seen == [{"model": "m"}]


@pytest.mark.parametrize("exc", [_Refused(429, "rate limited"), _Refused(400, "speed is not supported for this model")])
def test_send_falls_back_to_normal_speed_when_the_api_declines_fast(exc):
    door_speed.begin(True)
    seen = []

    def once(**r):
        seen.append(r)
        if door_speed.is_fast(r):
            raise exc
        return "normal"

    assert door_speed.send(once, {"model": "m"}) == "normal"
    assert [door_speed.is_fast(r) for r in seen] == [True, False]


@pytest.mark.parametrize("exc", [_Refused(400, "messages: bad"), _Refused(500, "speed"), ValueError("speed")])
def test_send_reraises_anything_else(exc):
    door_speed.begin(True)

    def once(**r):
        raise exc

    with pytest.raises(type(exc)):
        door_speed.send(once, {"model": "m"})


# ------------------------------------------------------------------ the price
def test_fast_answer_is_charged_at_twice_the_price():
    assert door_call_shape.answered_by(_msg(), "claude-opus-5-5") == "claude-opus-5-5"
    assert door_call_shape.answered_by(_msg("fast"), "claude-opus-5-5") == "claude-opus-5-5-fast"
    args = (1000, 2000, 30000, 500)
    normal = cost_guard.estimate_cost("claude-opus-5-5", *args)
    assert cost_guard.estimate_cost("claude-opus-5-5-fast", *args) == pytest.approx(2 * normal)


def test_fast_answer_from_a_model_with_no_fast_row_is_charged_at_the_dearest_rate():
    name = door_speed.priced_as("claude-sonnet-5-5", _msg("fast", "claude-sonnet-5-5"))
    assert name == door_speed.UNPRICED_FAST
    dearest = max(r["output"] for r in cost_guard._PRICING.values())
    assert cost_guard.estimate_cost(name, 0, 1_000_000) == pytest.approx(dearest)


# ------------------------------------------------------------------ what is recorded
def test_call_times_row_names_the_speed():
    rows = []
    door_call_times.open_turn(rows)
    try:
        door_call_times.timed(lambda **r: _msg("fast"))(model="m")
        door_call_times.timed(lambda **r: _msg())(model="m")
    finally:
        door_call_times.open_turn(None)
    assert [r["speed"] for r in rows] == ["fast", None]


# ------------------------------------------------------------------ the turn's own thread
@pytest.mark.parametrize("on", [True, False])
def test_the_turn_thread_inherits_the_requests_choice(on):
    door_speed.begin(on)
    seen = {}

    def run():
        seen["active"] = door_speed.active()
        seen["thread"] = threading.current_thread().name
        return {"ok": True}

    assert dconv._bounded_turn(run, threading.Event()) == {"ok": True}
    assert seen == {"active": on, "thread": "converse-turn"}


def test_door_create_sends_fast_when_active(monkeypatch):
    sent = []
    monkeypatch.setattr(dconv, "_door_create_once", lambda shared, **r: sent.append(r) or _msg())
    monkeypatch.setattr(door_call_shape, "create", lambda call, request, left: call(**request))
    door_speed.begin(True)
    dconv.door_create(object(), model="claude-opus-5-5", messages=[])
    door_speed.begin(False)
    dconv.door_create(object(), model="claude-opus-5-5", messages=[])
    assert [door_speed.is_fast(r) for r in sent] == [True, False]


# ------------------------------------------------------------------ the request handler
@pytest.mark.parametrize("user_id,asked,armed,expected", [
    (SMOKE, "fast", "1", True), ("a-member", "fast", "1", False), (SMOKE, "fast", "", False), (SMOKE, None, "1", False)])
def test_converse_route_sets_fast_only_for_the_armed_smoke_account_and_resets_it(monkeypatch, user_id, asked, armed,
                                                                                   expected):
    from api.routers import user_definitions as ud
    monkeypatch.setenv(door_speed.ARM_ENV, armed)
    monkeypatch.setattr(ud, "_charge_propose", lambda uid: None)
    seen = {}
    monkeypatch.setattr(ud, "_converse_turn", lambda body, user: seen.setdefault("active", door_speed.active()) and {} or {})
    body = ud.ConverseIn(message="m", view={}, speed=asked)
    ud.converse_definition(body, user={"id": user_id}, _dark={})
    assert seen["active"] is expected
    assert door_speed.active() is False

"""Fast mode on the door for EVERY member (owner, 2026-12-12): on by default in code, off with DOOR_FAST=off, a 429 or a
400 naming `speed` sent again at normal speed, charged at the fast price, and never past a member's allowance."""
import threading
from types import SimpleNamespace

import pytest

from api.services import door_call_shape, door_call_times, door_speed
from api.services import definition_concierge as dc
from api.services import definition_conversation as dconv
from api.services.catalyst import cost_guard

OPUS = "claude-opus-5-5"
MEMBER = door_speed.member("a-member", 3.0)


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.delenv(door_speed.OFF_ENV, raising=False)
    token = door_speed.begin(True, MEMBER)
    door_speed._LAST_FAST.set(False)
    door_speed._REFUSED_MODELS.clear()
    ledger = {"total": 0.0, cost_guard.INTERACTIVE: 0.0, cost_guard.BACKGROUND: 0.0, "member": 0.0}
    monkeypatch.setattr(cost_guard, "spend_by_kind", lambda md: dict(ledger))
    monkeypatch.setattr(dc, "spend_for", lambda uid, md=None: ledger["member"])
    yield ledger
    door_speed.end(token)
    door_speed._REFUSED_MODELS.clear()


class _Refused(Exception):
    def __init__(self, status, message=""):
        super().__init__(message)
        self.status_code, self.message = status, message


def _msg(speed=None, model=OPUS, usage=True):
    return SimpleNamespace(model=model, stop_reason="tool_use", content=[],
                           usage=SimpleNamespace(input_tokens=100, output_tokens=10, cache_read_input_tokens=0,
                                                 cache_creation_input_tokens=0, speed=speed) if usage else None)


def _req(**kw):
    return {"model": OPUS, "max_tokens": 1000, "system": "s", "messages": [{"role": "user", "content": "hi"}], **kw}


def _sent(request=None, **kw):
    seen = []
    door_speed.send(lambda **r: seen.append(r) or _msg(), request or _req(), **kw)
    return seen


# ------------------------------------------------------------------ on by default, off by the switch
def test_fast_is_the_default_with_nothing_set():
    assert door_speed.enabled() is True
    assert [door_speed.is_fast(r) for r in _sent()] == [True]
    assert door_speed.STATS["fast_calls"] >= 1


@pytest.mark.parametrize("value", ["off", "OFF", " off ", "0", "false", "no", "normal"])
def test_the_off_switch_sends_normal_speed(monkeypatch, value):
    monkeypatch.setenv(door_speed.OFF_ENV, value)
    assert door_speed.enabled() is False
    assert [door_speed.is_fast(r) for r in _sent()] == [False]


@pytest.mark.parametrize("value", ["", "on", "1", "fast"])
def test_anything_but_an_off_value_stays_fast(monkeypatch, value):
    monkeypatch.setenv(door_speed.OFF_ENV, value)
    assert [door_speed.is_fast(r) for r in _sent()] == [True]


def test_the_switch_is_read_on_every_call_mid_turn(monkeypatch):
    first = _sent()
    monkeypatch.setenv(door_speed.OFF_ENV, "off")
    second = _sent()
    assert [door_speed.is_fast(r) for r in first + second] == [True, False]


def test_a_request_may_ask_for_normal_speed():
    assert door_speed.wanted(None) is True and door_speed.wanted("fast") is True
    assert door_speed.wanted("normal") is False
    door_speed.begin(door_speed.wanted("normal"), MEMBER)
    assert [door_speed.is_fast(r) for r in _sent()] == [False]


def test_a_model_with_no_fast_price_is_never_asked_fast():
    assert [door_speed.is_fast(r) for r in _sent(_req(model="claude-opus-5"))] == [False]
    assert [door_speed.is_fast(r) for r in _sent(_req(model="claude-sonnet-5-5"))] == [False]


def test_a_request_never_carries_a_stale_speed_when_it_should_be_normal(monkeypatch):
    monkeypatch.setenv(door_speed.OFF_ENV, "off")
    seen = _sent(door_speed.fast(_req()))
    assert [door_speed.is_fast(r) for r in seen] == [False] and "extra_body" not in seen[0]


def test_fast_keeps_other_extra_body_fields():
    req = _req(extra_body={"other": 1})
    out = door_speed.fast(req)
    assert out["extra_body"] == {"other": 1, "speed": "fast"} and "speed" not in req["extra_body"]
    assert door_speed.without(out) == req
    assert "extra_body" not in door_speed.without(door_speed.fast(_req()))


# ------------------------------------------------------------------ the fallback
@pytest.mark.parametrize("exc", [_Refused(429, "rate limited"), _Refused(400, "speed is not supported for this model")])
def test_send_falls_back_to_normal_speed_when_the_api_declines_fast(exc):
    seen = []

    def once(**r):
        seen.append(r)
        if door_speed.is_fast(r):
            raise exc
        return "normal"

    assert door_speed.send(once, _req()) == "normal"
    assert [door_speed.is_fast(r) for r in seen] == [True, False]
    assert door_speed.unreported_as(OPUS) == OPUS          # the answer that counts was the normal one


def test_a_400_naming_speed_stops_asking_that_model_fast_but_a_429_does_not():
    def once_429(**r):
        if door_speed.is_fast(r):
            raise _Refused(429, "busy")
        return "ok"
    door_speed.send(once_429, _req())
    assert [door_speed.is_fast(r) for r in _sent()] == [True]

    def once_400(**r):
        if door_speed.is_fast(r):
            raise _Refused(400, "speed: not available")
        return "ok"
    door_speed.send(once_400, _req())
    assert [door_speed.is_fast(r) for r in _sent()] == [False]


@pytest.mark.parametrize("exc", [_Refused(400, "messages: bad"), _Refused(500, "speed"), ValueError("speed")])
def test_send_reraises_anything_else(exc):
    def once(**r):
        raise exc

    with pytest.raises(type(exc)):
        door_speed.send(once, _req())
    assert door_speed.unreported_as(OPUS) == "claude-opus-5-5-fast"   # it may have generated at the fast price


# ------------------------------------------------------------------ the price
def test_fast_answer_is_charged_at_twice_the_price():
    assert door_call_shape.answered_by(_msg(), OPUS) == OPUS
    assert door_call_shape.answered_by(_msg("fast"), OPUS) == "claude-opus-5-5-fast"
    args = (1000, 2000, 30000, 500)
    normal = cost_guard.estimate_cost(OPUS, *args)
    assert cost_guard.estimate_cost("claude-opus-5-5-fast", *args) == pytest.approx(2 * normal)


def test_fast_answer_from_a_model_with_no_fast_row_is_charged_at_the_dearest_rate():
    name = door_speed.priced_as("claude-sonnet-5-5", _msg("fast", "claude-sonnet-5-5"))
    assert name == door_speed.UNPRICED_FAST
    dearest = max(r["output"] for r in cost_guard._PRICING.values())
    assert cost_guard.estimate_cost(name, 0, 1_000_000) == pytest.approx(dearest)


def test_an_unreported_fast_call_is_charged_its_worst_case_at_the_fast_price(monkeypatch):
    charged = []
    monkeypatch.setattr(cost_guard, "record", lambda md, t, model, i, o, **k: charged.append(model) or 0.5)
    monkeypatch.setattr(dc, "_record_spend", lambda *a: None)
    _sent()                                                 # the last call was sent fast
    dc.charge_unreported(None, "a-member", "2026-12-12", OPUS, 100, _req())
    door_speed.begin(False, MEMBER)
    _sent()                                                 # and now at normal speed
    dc.charge_unreported(None, "a-member", "2026-12-12", OPUS, 100, _req())
    assert charged == ["claude-opus-5-5-fast", OPUS]


# ------------------------------------------------------------------ the member's allowance holds
def test_worst_case_is_at_the_fast_price_and_counts_a_picture_as_its_tokens_not_its_bytes():
    small = door_speed.worst_usd(_req())
    picture = {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "x" * 5_000_000}}
    with_picture = door_speed.worst_usd(_req(messages=[{"role": "user", "content": [picture]}]))
    from api.services import indicator_from_image as vision
    assert with_picture - small < (vision.IMAGE_TOKENS_WORST + 100) * 10 / 1e6        # not 5 MB of base64
    assert small >= 1000 * 40 / 1e6                                                   # max_tokens at $40 / M


def test_a_call_whose_fast_worst_case_would_pass_the_members_cap_runs_at_normal_speed(_env):
    worst = door_speed.worst_usd(_req())
    _env["member"] = 3.0 - worst + 1e-6
    assert [door_speed.is_fast(r) for r in _sent()] == [False]
    _env["member"] = 3.0 - worst - 1e-6
    assert [door_speed.is_fast(r) for r in _sent()] == [True]


def test_the_interactive_reservation_and_the_hard_ceiling_hold_too(_env):
    worst = door_speed.worst_usd(_req())
    _env[cost_guard.INTERACTIVE] = cost_guard.interactive_limit_usd() - worst / 2
    assert [door_speed.is_fast(r) for r in _sent()] == [False]
    _env[cost_guard.INTERACTIVE] = 0.0
    _env["total"] = cost_guard.hard_cap_usd() - worst / 2
    assert [door_speed.is_fast(r) for r in _sent()] == [False]


def test_the_house_spec_call_is_held_to_the_background_limit(_env):
    worst = door_speed.worst_usd(_req())
    _env[cost_guard.BACKGROUND] = cost_guard.background_limit_usd() - worst / 2
    assert [door_speed.is_fast(r) for r in _sent(room=door_speed.HOUSE)] == [False]
    _env[cost_guard.BACKGROUND] = 0.0
    _env["member"] = 999.0                                   # a member's spend is not the house's
    assert [door_speed.is_fast(r) for r in _sent(room=door_speed.HOUSE)] == [True]


def test_no_room_or_an_unreadable_ledger_means_normal_speed(monkeypatch):
    door_speed.begin(True, None)
    assert [door_speed.is_fast(r) for r in _sent()] == [False]
    assert door_speed.member("u", 0) is None and door_speed.member(None, 3) is None
    door_speed.begin(True, MEMBER)

    def broken(md):
        raise RuntimeError("ledger")
    monkeypatch.setattr(cost_guard, "spend_by_kind", broken)
    assert [door_speed.is_fast(r) for r in _sent()] == [False]


def test_a_fast_call_that_fits_ends_inside_the_cap_even_at_its_worst(_env):
    """The guarantee itself: admitted fast => spend + the most that call can cost <= the cap."""
    req = _req(max_tokens=8192)
    worst = door_speed.worst_usd(req)
    for spent in [0.0, 1.0, 2.0, 3.0 - worst, 3.0 - worst / 3, 2.9]:
        _env["member"] = spent
        fast = door_speed.is_fast(_sent(req)[0])
        assert fast == (spent + worst <= 3.0)
        if fast:
            assert spent + worst <= 3.0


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


# ------------------------------------------------------------------ every door call site
@pytest.mark.parametrize("on", [True, False])
def test_the_turn_thread_inherits_the_requests_choice_and_room(on):
    door_speed.begin(on, MEMBER)
    seen = {}

    def run():
        seen["state"] = door_speed.snapshot()
        seen["thread"] = threading.current_thread().name
        return {"ok": True}

    assert dconv._bounded_turn(run, threading.Event()) == {"ok": True}
    assert seen == {"state": (on, MEMBER), "thread": "converse-turn"}


def test_door_create_sends_fast(monkeypatch):
    sent = []
    monkeypatch.setattr(dconv, "_door_create_once", lambda shared, **r: sent.append(r) or _msg())
    monkeypatch.setattr(door_call_shape, "create", lambda call, request, left=None: call(**request))
    dconv.door_create(object(), **_req())
    door_speed.begin(False, MEMBER)
    dconv.door_create(object(), **_req())
    assert [door_speed.is_fast(r) for r in sent] == [True, False]


class _Client:
    def __init__(self, sent, msg):
        self.sent, self.msg = sent, msg
        self.messages = self

    def with_options(self, **kw):
        return self

    def create(self, **r):
        self.sent.append(r)
        return self.msg


def test_the_picture_parts_call_runs_fast_and_is_charged_fast(monkeypatch):
    from api.services import engine, picture_parts
    sent, charged = [], []
    monkeypatch.setattr(dc, "MODEL", OPUS)                  # production's door model (the auto call shape's default)
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: _Client(sent, _msg("fast")))
    monkeypatch.setattr(door_call_shape, "create", lambda call, request, left=None: call(**request))
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda md: True)
    monkeypatch.setattr(cost_guard, "record", lambda md, t, model, i, o, **k: charged.append(model) or 0.01)
    monkeypatch.setattr(dc, "_record_spend", lambda *a: None)
    monkeypatch.setattr(dconv, "picture_content", lambda picture, ask: [{"type": "text", "text": ask}])
    picture_parts.read_parts({"data": "x", "media_type": "image/png"}, user_id="a-member", cap_usd=3.0, calls=[])
    assert [door_speed.is_fast(r) for r in sent] == [True] and charged == ["claude-opus-5-5-fast"]


def test_the_picture_compare_call_goes_through_door_speed():
    import inspect
    from api.services import picture_compare
    assert "door_speed.send(send, r)" in inspect.getsource(picture_compare.compare)


def test_the_house_spec_call_runs_fast_against_the_house_limits(monkeypatch):
    from api.services import door_spec, engine
    sent, charged = [], []
    monkeypatch.setattr(dc, "MODEL", OPUS)                  # production's door model (the auto call shape's default)
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: _Client(sent, _msg("fast")))
    monkeypatch.setattr(door_call_shape, "create", lambda call, request, left=None: call(**request))
    monkeypatch.setattr(cost_guard, "may_synthesize", lambda md: True)
    monkeypatch.setattr(cost_guard, "record", lambda md, t, model, i, o, **k: charged.append((t, model)) or 0.01)
    door_speed.begin(True, None)                             # the spec's own thread has no member room
    door_spec.compute("a moving average")
    assert [door_speed.is_fast(r) for r in sent] == [True]
    assert charged == [(door_spec.HOUSE_TICKER, "claude-opus-5-5-fast")]


# ------------------------------------------------------------------ the request handler
@pytest.mark.parametrize("role,asked,off,expected_on,expected_cap", [
    ("member", None, "", True, 3.0), ("member", "normal", "", False, 3.0), ("admin", None, "", True, 30.0),
    ("member", None, "off", True, 3.0)])
def test_converse_route_sets_fast_and_the_members_room_and_resets_it(monkeypatch, role, asked, off, expected_on,
                                                                       expected_cap):
    from api.routers import user_definitions as ud
    monkeypatch.setenv(door_speed.OFF_ENV, off)
    monkeypatch.setattr(dconv, "conversation_cap_usd", lambda admin=False: 30.0 if admin else 3.0)
    monkeypatch.setattr(ud, "_charge_propose", lambda uid: None)
    seen = {}
    monkeypatch.setattr(ud, "_converse_turn", lambda body, user: seen.setdefault("state", door_speed.snapshot()) and {})
    before = door_speed.snapshot()
    body = ud.ConverseIn(message="m", view={}, speed=asked)
    ud.converse_definition(body, user={"id": "u1", "role": role}, _dark={})
    assert seen["state"] == (expected_on, door_speed.Room(door_speed.MEMBER, "u1", expected_cap))
    assert door_speed.snapshot() == before


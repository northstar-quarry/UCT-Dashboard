"""THE REPLY CALLS RUN IN FAST MODE LIKE EVERY OTHER DOOR CALL (2026-12-25, owner's yes on the spend).

`script_reply._reply_call` (the reply check and the empty-reply call) sends through `door_speed.send`: fast when the
door's own conditions hold, sent again at normal speed when the API declines fast, and at normal speed under
DOOR_FAST=off. DOOR_REPLY_FAST=off sends it directly, as before. The texts below are written for this file.
"""
from __future__ import annotations

from types import SimpleNamespace as _B

import pytest

from api.services import definition_conversation as dconv
from api.services import door_call_times
from api.services import door_speed
from api.services import reply_rule_notes
from api.services import script_reply as sr

CODE = "indicator({ name: 'Close line', pane: 'price', inputs: {}, outputs: { c: { type: 'line', label: 'Close' } } })"
DRAFT = "A line follows the close on the price chart, drawn on every bar."
CHECKED = "A line follows each close on the price chart."


class _Declined(Exception):
    status_code = 429


class _Client:
    def __init__(self, decline_fast=False):
        self.calls, self.decline_fast = [], decline_fast
        self.messages = self

    def with_options(self, **kw):
        return self

    def create(self, **kw):
        self.calls.append(kw)
        fast = (kw.get("extra_body") or {}).get("speed") == door_speed.FAST
        if fast and self.decline_fast:
            raise _Declined("fast rate limit")
        return _B(content=[_B(type="text", text=f"<reply>{CHECKED}</reply>")], stop_reason="end_turn",
                  usage=_B(input_tokens=400, output_tokens=30, cache_read_input_tokens=0, cache_creation_input_tokens=0,
                           speed=door_speed.FAST if fast else None))


@pytest.fixture
def room(monkeypatch):
    from api.services.catalyst import cost_guard
    from api.services import definition_concierge as dc
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda *a, **k: True)
    monkeypatch.setattr(dc, "spend_for", lambda *a, **k: 0.0)
    charged = []
    monkeypatch.setattr(cost_guard, "record", lambda md, who, model, *a, **k: charged.append(model) or 0.001)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *_, **__: True)
    monkeypatch.setattr(door_speed, "runs_fast", lambda model: True)
    monkeypatch.setattr(door_speed, "fits", lambda room, request: True)
    for env in (sr.REPLY_CHECK_ENV, sr.REPLY_FAST_ENV, door_speed.OFF_ENV):
        monkeypatch.delenv(env, raising=False)
    sent = []
    real = door_speed.send
    monkeypatch.setattr(door_speed, "send", lambda once, request, **kw: sent.append(1) or real(once, request, **kw))
    token = door_speed.begin(True, door_speed.member("u5", 3.0))
    yield {"sent": sent, "charged": charged}
    door_speed.end(token)


def client_of(monkeypatch, c):
    monkeypatch.setattr("api.services.engine._get_anthropic_client", lambda: c, raising=True)
    return c


def check():
    rows = []
    door_call_times.open_turn(rows)
    try:
        got = sr.checked_reply("a line of the close", CODE, DRAFT, "js", last_call_s=8.0, user_id="u5",
                               market_date="2026-12-24", cap_usd=3.0, calls=[])
    finally:
        door_call_times.open_turn(None)
    return got, rows


def test_THE_CASE_the_reply_check_goes_through_door_speed_and_runs_fast(room, monkeypatch):
    c = client_of(monkeypatch, _Client())
    got, rows = check()
    assert got["reply"] == CHECKED and room["sent"] == [1]
    assert len(c.calls) == 1 and c.calls[0]["extra_body"]["speed"] == door_speed.FAST
    assert rows and rows[-1]["speed"] == door_speed.FAST                  # the call's row says the speed it ran at
    assert room["charged"] == [door_speed.priced_as(c.calls[0]["model"], _B(usage=_B(speed=door_speed.FAST)))]
    # everything else in the request is as before: model, prompt, tokens
    assert c.calls[0]["system"] == reply_rule_notes.system(sr.check_system()) and c.calls[0]["max_tokens"] == sr.REPLY_CALL_MAX_TOKENS


def test_a_declined_fast_call_is_sent_again_at_normal_speed(room, monkeypatch):
    c = client_of(monkeypatch, _Client(decline_fast=True))
    got, _rows = check()
    assert got["reply"] == CHECKED and len(c.calls) == 2
    assert c.calls[0]["extra_body"]["speed"] == door_speed.FAST and "extra_body" not in c.calls[1]


def test_CONTROL_the_door_off_switch_sends_it_at_normal_speed(room, monkeypatch):
    monkeypatch.setenv(door_speed.OFF_ENV, "off")
    c = client_of(monkeypatch, _Client())
    got, rows = check()
    assert got["reply"] == CHECKED and room["sent"] == [1] and "extra_body" not in c.calls[0]
    assert rows[-1]["speed"] is None


def test_CONTROL_DOOR_REPLY_FAST_off_is_the_direct_call_as_before(room, monkeypatch):
    monkeypatch.setenv(sr.REPLY_FAST_ENV, "off")
    c = client_of(monkeypatch, _Client())
    got, _rows = check()
    assert got["reply"] == CHECKED and room["sent"] == [] and "extra_body" not in c.calls[0]


def test_the_empty_reply_call_goes_fast_too(room, monkeypatch):
    c = client_of(monkeypatch, _Client())
    sr.model_reply("a line of the close", CODE, "js", last_call_s=8.0, user_id="u5", market_date="2026-12-24",
                   cap_usd=3.0, calls=[])
    assert room["sent"] and c.calls[0]["extra_body"]["speed"] == door_speed.FAST

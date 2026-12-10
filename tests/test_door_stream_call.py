"""A door model call is streamed inside a bounded turn: its bound is the TURN, not the client's flat read minute.

Class A (12-06 to 12-08 scorecards): a generation-heavy answer still being written when the client's 60 s read bound cut
it; the member got nothing while a third of the 90 s turn was unused. Streamed, the read bound only limits a SILENCE,
and the call may write until `STREAM_RESERVE_S` before the turn's ceiling, where a timer closes it.

Timings are scaled down (a client "minute" of 0.3 s, a turn of a few seconds) so the rails run in about a second.
"""
import threading
import time
from types import SimpleNamespace

import anthropic
import httpx
import pytest

from api.services import definition_conversation as dconv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs

ANSWER = SimpleNamespace(content=[], usage=SimpleNamespace(input_tokens=3, output_tokens=5))


class _Live:
    """A stream: `events` events, `gap` seconds apart (a silence past `read` raises httpx.ReadTimeout, as httpx does)."""

    def __init__(self, events, gap, read):
        self.events, self.gap, self.read = events, gap, read
        self.closed = threading.Event()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.closed.set()
        return False

    def close(self):
        self.closed.set()

    def __iter__(self):
        for _ in range(self.events):
            if self.closed.wait(min(self.gap, self.read)):
                raise httpx.ReadError("stream closed")
            if self.gap > self.read:
                raise httpx.ReadTimeout("silence")
            yield SimpleNamespace(type="content_block_delta")

    def get_final_message(self):
        return ANSWER


class _Client:
    def __init__(self, read=0.3, events=5, gap=0.1, streams=True):
        self.timeout = httpx.Timeout(read)
        self.events, self.gap = events, gap
        self.options, self.created, self.streamed = [], [], []
        outer = self

        class _Messages:
            def create(self, **kw):
                outer.created.append(kw)
                return ANSWER

            def stream(self, **kw):
                read = outer.options[-1]["timeout"].read
                outer.streamed.append(kw)
                return _Live(outer.events, outer.gap, read)

        if not streams:
            del _Messages.stream
        self.messages = _Messages()

    def with_options(self, **opts):
        self.options.append(opts)
        return self


@pytest.fixture
def turn(monkeypatch):
    monkeypatch.setattr(dconv, "STREAM_RESERVE_S", 0.0)
    monkeypatch.setattr(dconv, "TURN_MARGIN_S", 0.0)
    tokens = []

    def left(seconds):
        tokens.append(dconv._TURN_DEADLINE.set(time.monotonic() + seconds))
    yield left
    for t in reversed(tokens):
        dconv._TURN_DEADLINE.reset(t)


def test_THE_FINDING_a_call_longer_than_the_client_minute_answers_inside_the_turn(turn):
    """1.0 s of steady writing against a 0.3 s client 'minute', with 3 s of turn left: the answer arrives."""
    turn(3.0)
    c = _Client(read=0.3, events=10, gap=0.1)
    assert dconv.door_create(c, model="m", messages=[]) is ANSWER
    assert c.streamed and not c.created


def test_CONTROL_unstreamed_the_same_call_is_bounded_by_the_client_minute(turn, monkeypatch):
    """The rail can fail: with the kill switch, the call is the unstreamed one, read-bounded by the client's minute."""
    monkeypatch.setenv(dconv.DOOR_STREAM_ENV, "0")
    turn(3.0)
    c = _Client(read=0.3, events=10, gap=0.1)
    dconv.door_create(c, model="m", messages=[])
    assert c.created and not c.streamed
    assert c.options[-1]["timeout"].read <= 1.0, "unstreamed, the client's minute (floored at 1 s) bounds the call"


def test_the_turns_bound_cuts_a_call_still_writing(turn):
    turn(0.5)
    c = _Client(read=5.0, events=100, gap=0.05)
    started = time.monotonic()
    with pytest.raises(anthropic.APITimeoutError):
        dconv.door_create(c, model="m", messages=[])
    assert time.monotonic() - started < 1.5
    assert dconv._TURN_BOUND_CALL.get() is True, "a turn-bound cut must read as the turn's timeout"
    assert not dconv.dc.transport_retryable(anthropic.APITimeoutError(request=httpx.Request("POST", "https://x")))


def test_the_turns_bound_cuts_a_silent_call_by_the_timer(turn):
    """A stream silent past the turn's end: the timer closes it, so the reader never waits out the client's bound."""
    turn(0.4)
    c = _Client(read=30.0, events=2, gap=10.0)
    started = time.monotonic()
    with pytest.raises(anthropic.APITimeoutError):
        dconv.door_create(c, model="m", messages=[])
    assert time.monotonic() - started < 2.0
    assert dconv._TURN_BOUND_CALL.get() is True


def test_a_silence_past_the_client_bound_is_a_read_timeout_not_the_turns(turn):
    turn(10.0)
    c = _Client(read=0.2, events=3, gap=1.5)       # the silence bound is floored at 1 s
    with pytest.raises(anthropic.APITimeoutError) as err:
        dconv.door_create(c, model="m", messages=[])
    assert isinstance(err.value.__cause__, httpx.ReadTimeout)
    assert dconv._TURN_BOUND_CALL.get() is False
    assert dconv._timed_out(err.value)
    assert c.options[-1]["timeout"].read == pytest.approx(1.0)


def test_the_silence_bound_never_outlasts_the_turn(turn):
    turn(1.0)
    c = _Client(read=60.0, events=1, gap=0.0)
    dconv.door_create(c, model="m", messages=[])
    assert c.options[-1]["timeout"].read <= 1.0
    assert c.options[-1]["max_retries"] == dconv.dc.MAX_HTTP_RETRIES


def test_CONTROL_outside_a_bounded_turn_nothing_changes():
    c = _Client(read=60.0)
    dconv.door_create(c, model="m", messages=[])
    assert c.created and not c.streamed


def test_CONTROL_a_client_with_no_stream_is_called_unstreamed(turn):
    turn(5.0)
    c = _Client(streams=False)
    assert dconv.door_create(c, model="m", messages=[]) is ANSWER
    assert c.created


def test_the_reserve_is_kept_for_the_doors_own_checks(monkeypatch):
    monkeypatch.setattr(dconv, "STREAM_RESERVE_S", 8.0)
    token = dconv._TURN_DEADLINE.set(time.monotonic() + 20.0)
    try:
        c = _Client(read=60.0, events=1, gap=0.0)
        dconv.door_create(c, model="m", messages=[])
        assert c.options[-1]["timeout"].read <= 20.0 - 8.0 + 0.01
    finally:
        dconv._TURN_DEADLINE.reset(token)


@pytest.mark.parametrize("lane", [dconv, sjs, sc], ids=["formula", "js", "pine"])
def test_every_lane_calls_through_door_create(lane, monkeypatch):
    seen = []

    def fake(shared, **request):
        seen.append(request)
        return ANSWER
    monkeypatch.setattr(dconv, "door_create", fake)
    from api.services import engine
    monkeypatch.setattr(engine, "_get_anthropic_client", lambda: object())
    lane._call_model([{"role": "user", "content": "x"}])
    assert seen and seen[0]["messages"] == [{"role": "user", "content": "x"}]


# ---- the REAL SDK, against a server that streams slowly (httpx MockTransport with a paced body) ----------------------

def _sse(tool_input_parts, gap):
    import json as _json

    def ev(kind, data):
        return f"event: {kind}\ndata: {_json.dumps(data)}\n\n".encode()

    def body():
        yield ev("message_start", {"type": "message_start", "message": {
            "id": "msg_1", "type": "message", "role": "assistant", "model": "m", "content": [], "stop_reason": None,
            "stop_sequence": None, "usage": {"input_tokens": 7, "output_tokens": 1}}})
        yield ev("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {
            "type": "tool_use", "id": "toolu_1", "name": "emit_patch", "input": {}}})
        for part in tool_input_parts:
            time.sleep(gap)
            yield ev("content_block_delta", {"type": "content_block_delta", "index": 0,
                                             "delta": {"type": "input_json_delta", "partial_json": part}})
        yield ev("content_block_stop", {"type": "content_block_stop", "index": 0})
        yield ev("message_delta", {"type": "message_delta", "delta": {"stop_reason": "tool_use", "stop_sequence": None},
                                   "usage": {"output_tokens": 42}})
        yield ev("message_stop", {"type": "message_stop"})
    return body


def _sdk_client(parts, gap, read):
    def handler(request):
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, stream=_Paced(_sse(parts, gap)()))
    http = httpx.Client(transport=httpx.MockTransport(handler))
    return anthropic.Anthropic(api_key="test", http_client=http, timeout=httpx.Timeout(read), max_retries=0)


class _Paced(httpx.SyncByteStream):
    def __init__(self, it):
        self.it = it

    def __iter__(self):
        yield from self.it


def test_REAL_SDK_a_streamed_tool_answer_arrives_whole(turn):
    turn(10.0)
    parts = ['{"reply": "built', ' it", "ops": ', '[1, 2]}']
    msg = dconv.door_create(_sdk_client(parts, 0.05, 30.0), model="m", max_tokens=100, messages=[
        {"role": "user", "content": "x"}], tools=[{"name": "emit_patch", "input_schema": {"type": "object"}}],
        tool_choice={"type": "tool", "name": "emit_patch"})
    block = msg.content[0]
    assert block.type == "tool_use" and block.input == {"reply": "built it", "ops": [1, 2]}
    assert msg.usage.input_tokens == 7 and msg.usage.output_tokens == 42


def test_REAL_SDK_the_turns_bound_cuts_a_stream_still_writing(turn):
    turn(0.6)
    parts = ['{"reply": "x', *(['y'] * 60), '"}']
    started = time.monotonic()
    with pytest.raises(anthropic.APITimeoutError):
        dconv.door_create(_sdk_client(parts, 0.05, 30.0), model="m", max_tokens=100,
                          messages=[{"role": "user", "content": "x"}])
    assert time.monotonic() - started < 2.0
    assert dconv._TURN_BOUND_CALL.get() is True

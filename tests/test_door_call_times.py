"""EVERY REQUEST OF A DOOR TURN LEAVES ITS SECONDS IN THE USAGE LINE, the cut ones too (`door_call_times`, 2026-12-12)."""
from __future__ import annotations

import json
import logging
from types import SimpleNamespace as NS

import pytest

from api.services import door_call_shape as shape
from api.services import door_call_times as times
from api.services import definition_conversation as dc

TOOL = {"name": "emit_x", "description": "d", "input_schema": {"type": "object", "properties": {"a": {"type": "string"}}, "required": ["a"]}}
KEYS = {"tool", "s", "first_s", "out", "cache_read", "cache_new", "cut", "end", "speed"}   # speed: 2026-12-12, door_speed


def request():
    return {"model": "m", "max_tokens": 9000, "system": "s", "tools": [TOOL], "tool_choice": {"type": "tool", "name": "emit_x"},
            "messages": [{"role": "user", "content": "SECRET member words"}]}


def answer(tool=True, out=20):
    block = NS(type="tool_use", id="t1", name="emit_x", input={"a": "SECRET answer"}) if tool else NS(type="text", text="SECRET prose")
    return NS(content=[block], stop_reason="tool_use" if tool else "end_turn",
              usage=NS(input_tokens=1, output_tokens=out, cache_read_input_tokens=300, cache_creation_input_tokens=7))


@pytest.fixture
def rows(monkeypatch):
    monkeypatch.setenv(shape.SHAPE_ENV, "auto")
    kept = []
    token = times._ROWS.set(kept)
    yield kept
    times._ROWS.reset(token)


def test_an_answered_call_leaves_one_row_of_codes_and_numbers(rows):
    shape.create(lambda **r: answer(), request())
    assert len(rows) == 1 and set(rows[0]) == KEYS
    row = rows[0]
    assert (row["tool"], row["out"], row["cache_read"], row["cache_new"], row["cut"], row["end"]) == ("emit_x", 20, 300, 7, False, "tool_use")
    assert "SECRET" not in json.dumps(rows)


def test_a_re_ask_is_a_row_of_its_own_with_its_own_tokens(rows):
    answers = iter([answer(tool=False, out=5), answer(out=20)])
    shape.create(lambda **r: next(answers), request())
    assert [(r["out"], r["end"]) for r in rows] == [(5, "end_turn"), (20, "tool_use")]      # the billed row holds both


def test_the_boxed_formula_call_is_in_the_list_and_says_why_it_ended(rows, monkeypatch):
    """Live on 2026-12-12 the 30 s formula call was missing from the usage line altogether."""
    def cut(**_request):
        times.streaming()
        times.first_event()
        dc._CALL_CAP_FIRED.set(True)
        raise type("APITimeoutError", (Exception,), {})("cut")
    with pytest.raises(Exception):
        shape.create(cut, request())
    assert rows[0]["cut"] is True and rows[0]["end"] == "box" and rows[0]["first_s"] is not None and rows[0]["out"] == 0


@pytest.mark.parametrize("capped, bound, streamed, end", [(False, True, True, "turn"), (False, False, True, "APITimeoutError"),
                                                          (True, True, False, "APITimeoutError")])
def test_the_other_ways_a_call_can_end(rows, capped, bound, streamed, end):
    """The last case: a compare (never streamed) that times out after a boxed formula is not called boxed."""
    dc._CALL_CAP_FIRED.set(capped)
    dc._TURN_BOUND_CALL.set(bound)

    def cut(**_request):
        if streamed:
            times.streaming()
        raise type("APITimeoutError", (Exception,), {})("cut")
    with pytest.raises(Exception):
        shape.create(cut, request())
    assert rows[0]["end"] == end


def test_the_error_is_the_callers_untouched_and_a_broken_measurement_breaks_nothing(rows, monkeypatch):
    class Odd(Exception):
        status_code = 500
    with pytest.raises(Odd):
        shape.create(lambda **r: (_ for _ in ()).throw(Odd("SECRET")), request())
    assert rows[0]["end"] == "Odd" and "SECRET" not in json.dumps(rows)
    monkeypatch.setattr(times, "_tool", lambda r: 1 / 0)
    assert shape.called(shape.create(lambda **r: answer(), request()), "emit_x")


def test_outside_a_turn_nothing_is_kept(monkeypatch):
    monkeypatch.setenv(shape.SHAPE_ENV, "auto")
    token = times._ROWS.set(None)
    try:
        assert shape.called(shape.create(lambda **r: answer(), request()), "emit_x")
    finally:
        times._ROWS.reset(token)


def test_the_streamed_call_says_when_its_first_event_came():
    import inspect
    src = inspect.getsource(dc._door_create_once)
    assert "door_call_times.streaming()" in src.split("client.messages.stream(")[0] and "door_call_times.first_event()" in src


def test_the_usage_line_and_the_answer_carry_them(caplog):
    row = {"tool": "emit_x", "s": 30.1, "first_s": 4.2, "out": 0, "cache_read": 0, "cache_new": 0, "cut": True, "end": "box"}
    with caplog.at_level(logging.INFO):
        usage = dc._account("u1", None, [], outcome="patch", admin=False, cap_usd=1.0, times=[row])
    assert usage["call_times"] == [row] and '"end": "box"' in caplog.text
    assert dc._account("u1", None, [], outcome="patch", admin=False, cap_usd=1.0)["call_times"] == []


def test_a_whole_turn_lists_its_calls():
    import threading
    rows = []

    def run():
        shape.create(lambda **r: answer(), request())
        return {"ok": True}
    assert dc._bounded_turn(run, threading.Event(), None, rows) == {"ok": True}
    assert [r["tool"] for r in rows] == ["emit_x"]

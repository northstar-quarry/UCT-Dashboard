"""(2026-12-12) a model call cut off at its token cap is asked once more with room (`capped_call`)."""
from __future__ import annotations

from types import SimpleNamespace as NS

import pytest

from api.services import capped_call as cc


def _msg(stop, text="x", ins=10, outs=5):
    return NS(stop_reason=stop, content=[NS(type="text", text=text)],
              usage=NS(input_tokens=ins, output_tokens=outs, cache_read_input_tokens=1, cache_creation_input_tokens=0))


def _call(*answers):
    sent, queue = [], list(answers)

    def call(**kw):
        sent.append(kw)
        a = queue.pop(0)
        if isinstance(a, Exception):
            raise a
        return a
    return call, sent


REQ = {"model": "m", "max_tokens": 100, "messages": [{"role": "user", "content": "q"}]}


def test_THE_FINDING_a_cut_off_answer_is_asked_again_with_room_and_both_are_charged():
    call, sent = _call(_msg("max_tokens"), _msg("end_turn", "whole", 11, 40))
    got = cc.call(call, REQ, lambda: 60.0, cap=900)
    assert got.content[0].text == "whole" and [k["max_tokens"] for k in sent] == [100, 900]
    assert sent[1]["messages"] == REQ["messages"]                    # the half answer is never sent back
    assert (got.usage.input_tokens, got.usage.output_tokens, got.usage.cache_read_input_tokens) == (21, 45, 2)


def test_CONTROL_a_finished_answer_is_one_call():
    call, sent = _call(_msg("end_turn"))
    assert cc.call(call, REQ, cap=900).stop_reason == "end_turn" and len(sent) == 1


@pytest.mark.parametrize("left", [0.0, cc.MIN_LEFT_S - 1])
def test_CONTROL_no_second_call_when_the_turn_has_no_time(left):
    call, sent = _call(_msg("max_tokens"))
    assert cc.is_cut(cc.call(call, REQ, lambda: left, cap=900)) and len(sent) == 1


def test_it_asks_again_once_only_and_a_failed_second_call_keeps_the_first():
    call, sent = _call(_msg("max_tokens"), _msg("max_tokens", "more"))
    assert cc.is_cut(cc.call(call, REQ, cap=900)) and len(sent) == 2
    call, sent = _call(_msg("max_tokens", "half"), RuntimeError("down"))
    assert cc.call(call, REQ, cap=900).content[0].text == "half" and len(sent) == 2


def test_the_second_ask_may_think_less_and_touches_nothing_else():
    req = {**REQ, "tools": [{"name": "t"}], "tool_choice": {"type": "auto"}, "thinking": {"type": "adaptive"},
           "output_config": {"effort": "high", "other": 1}}
    call, sent = _call(_msg("max_tokens"), _msg("end_turn"))
    cc.call(call, req, effort="low")
    assert sent[1] == {**req, "output_config": {"effort": "low", "other": 1}} and req["output_config"]["effort"] == "high"


def test_CONTROL_an_unchanged_second_ask_is_not_made_and_only_a_cap_is_a_cut():
    call, sent = _call(_msg("max_tokens"))
    cc.call(call, REQ)
    assert len(sent) == 1
    assert [cc.is_cut(_msg(x)) for x in ("max_tokens", "end_turn", "tool_use", "refusal", None)] == [True] + [False] * 4

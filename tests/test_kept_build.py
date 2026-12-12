"""⭐⭐ (2026-12-12) A FINISHED BUILD IS NEVER LOST TO A LATER CALL (`api/services/kept_build.py`).

Held here, for every lane a member's build comes from:
  * a program that runs, sent back only for its REPLY, ships when the call fixing the reply fails;
  * ...and when that call runs past the turn's ceiling, before the late answer arrives;
  * a formula held before a later step ships when that step fails;
  * a build whose run on the chart's bars failed is never held, and a ruling on the request is never replaced;
  * the turn's trace is as it was before the held answer was written."""
from __future__ import annotations

import threading
import time

import pytest

from api.services import definition_conversation as dc
from api.services import door_self_verify as dsv
from api.services import kept_build as kb
from api.services import script_js_conversation as sjs
from tests.test_ai_edit_script_indicators import (ACCEPTS_JS, RANGE_JS, ask, lane, writes_js)  # noqa: F401
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

BUILT = {"ok": True, "reply": "A line.", "turn": "patch"}
RAN = dsv.Verdict(ran=True)
FAILS = dsv.Verdict(ran=True, findings=[dsv.Finding("runtime-error", "It stops on your chart.", "it raised")])
#: the program declares a pane of its own; this reply says it draws a line it does not: sent back once, for the reply
UNFAITHFUL = "Draws the range as a histogram with a dashed line at 70."


@pytest.fixture
def box():
    b = {}
    kb.open_turn(b)
    yield b
    kb.open_turn(None)


# ── the box ──

@pytest.mark.parametrize("gate", sorted(kb.FAILED_GATES))
def test_a_turn_whose_last_call_failed_is_answered_with_the_held_build(box, gate):
    kb.hold(lambda: BUILT, "js", RAN)
    trace = {}
    assert kb.answer({"ok": False, "gate": gate}, box, trace) == BUILT
    assert trace["kept_build"] == {"lane": "js", "after": gate}


def test_a_turn_cut_at_its_ceiling_is_answered_with_the_held_build(box):
    kb.hold(lambda: BUILT, "pine", RAN)
    trace = {}
    assert kb.answer(None, box, trace) == BUILT and trace["kept_build"]["after"] == "ceiling"


@pytest.mark.parametrize("result", [
    {"ok": True, "reply": "another build"}, {"ok": True, "disposition": "clarify"},
    {"ok": False, "gate": "unsupported:symbol-unasked"}, {"ok": False, "gate": "script:unsupported"}])
def test_an_answer_or_a_ruling_on_the_request_stands(box, result):
    kb.hold(lambda: BUILT, "js", RAN)
    assert kb.answer(result, box) is result


def test_nothing_held_leaves_the_failure_as_it_is(box):
    failed = {"ok": False, "gate": "internal:timeout"}
    assert kb.answer(failed, box) is failed and kb.answer(None, {}) is None


def test_the_newest_build_that_ran_wins_and_one_that_failed_never_replaces_it(box):
    kb.hold(lambda: {**BUILT, "reply": "first"}, "js", RAN)
    kb.hold(lambda: {**BUILT, "reply": "broken"}, "js", FAILS)
    assert box["kept"][0]["reply"] == "first"
    kb.hold(lambda: {**BUILT, "reply": "second"}, "js", RAN)
    assert box["kept"][0]["reply"] == "second"


def test_a_stand_in_is_held_as_it_is_told(box):
    kb.hold_again({**BUILT, "reply": "told"}, "formula")
    assert "kept" not in box                                                      # nothing held: nothing to tell
    kb.hold(lambda: BUILT, "formula", RAN)
    kb.hold_again({**BUILT, "reply": "A line. It stands in for the labels."}, "formula")
    assert "stands in" in kb.answer(None, box)["reply"]


def test_the_switch_turns_it_off(box, monkeypatch):
    monkeypatch.setenv(kb.SWITCH, "0")
    kb.hold(lambda: BUILT, "js", RAN)
    assert "kept" not in box and kb.answer(None, box) is None


def test_a_refusal_or_a_crash_is_never_held(box):
    kb.hold(lambda: {"ok": False}, "js", RAN)
    kb.hold(lambda: 1 / 0, "js", RAN)
    assert "kept" not in box


def test_a_closed_turn_holds_nothing_more(box):
    kb.close(box)                                   # what the ceiling does with `cancelled`
    kb.hold(lambda: BUILT, "js", RAN)
    kb.hold_again(BUILT, "js")
    assert "kept" not in box


def test_the_trace_is_as_it_was_after_a_held_answer_is_written():
    trace = {"a": 1, "js": {"chars": 5}}

    def make():
        trace["softened"] = "x"
        trace["js"].update(chars=9, legend=True)
        return "said"

    assert kb.restored(trace, "js", make) == "said" and trace == {"a": 1, "js": {"chars": 5}}


@pytest.mark.parametrize("code, fails", [("runtime-error", True), ("chart-refuses", True), ("never-fires", False)])
def test_only_a_failed_run_says_a_build_does_not_run(code, fails):
    assert kb.does_not_run(dsv.Verdict(ran=True, findings=[dsv.Finding(code, "s", "m")])) is fails


# ── through the door ──

class Raises:
    """An armed answer that is a failure, or a wait past the ceiling."""


def arm_then(model, monkeypatch, first, second):
    client = model([first, Raises()])
    plain = client.create

    def create(**kwargs):
        got = plain(**kwargs)
        return second() if isinstance(got, Raises) else got

    client.create = create
    return client


def out_of_time():
    import httpx
    raise httpx.ReadTimeout("the turn's time ran out")


def test_a_program_sent_back_for_its_reply_ships_when_that_call_fails(conv, clean_env, model, lane, monkeypatch):
    assert sjs.reply_fidelity_problems(UNFAITHFUL, RANGE_JS)                      # the reply IS sent back
    client = arm_then(model, monkeypatch, writes_js(RANGE_JS, reply=UNFAITHFUL), out_of_time)
    r = ask(conv, "the bar's range as a percent, in javascript", accepts=ACCEPTS_JS)
    assert len(client.calls) == 2
    assert r["ok"] is True and r["script"]["source"] == RANGE_JS, (r.get("gate"), r.get("reason"))
    assert "histogram" not in r["reply"]                                          # what it does not draw is not claimed


def test_a_turn_past_its_ceiling_answers_with_the_program_it_had(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dc, "TURN_CEILING_S", 6.0)
    monkeypatch.setattr(dc, "another_call_fits", lambda: True)
    late = threading.Event()

    def slow():
        late.wait(20)
        return writes_js(RANGE_JS, reply="Late.")

    arm_then(model, monkeypatch, writes_js(RANGE_JS, reply=UNFAITHFUL), slow)
    started = time.monotonic()
    r = ask(conv, "the bar's range as a percent, in javascript", accepts=ACCEPTS_JS)
    took = time.monotonic() - started
    late.set()
    assert r["ok"] is True and r["script"]["source"] == RANGE_JS, (r.get("gate"), r.get("reason"))
    assert "Late." not in r["reply"] and took < 12


def test_CONTROL_a_first_call_that_fails_still_refuses(conv, clean_env, model, lane, monkeypatch):
    client = model([Raises()])
    client.create = lambda **kw: out_of_time()
    r = ask(conv, "the bar's range as a percent, in javascript", accepts=ACCEPTS_JS)
    assert r["ok"] is False


def test_a_program_that_fails_on_the_charts_bars_is_not_kept(conv, clean_env, model, lane, monkeypatch):
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: FAILS)
    arm_then(model, monkeypatch, writes_js(RANGE_JS, reply=UNFAITHFUL), out_of_time)
    r = ask(conv, "the bar's range as a percent, in javascript", accepts=ACCEPTS_JS)
    assert r["ok"] is False


def test_an_edit_handed_back_unchanged_is_not_held_as_the_edit(conv, clean_env, model, lane, monkeypatch):
    held = []
    real = kb.hold
    monkeypatch.setattr(kb, "hold", lambda make, lane, checked: (held.append(lane), real(make, lane, checked))[1])
    model([writes_js(RANGE_JS, reply="Nothing to change.")])
    ask(conv, "make the line thicker", accepts=ACCEPTS_JS, script={"lane": "js", "source": RANGE_JS, "name": "Range %"})
    assert held == []


def test_a_finished_formula_outlives_a_later_step(conv, clean_env, model, lane, monkeypatch):
    """Any step after the formula lane (a second indicator's writer, here) that runs past the ceiling."""
    from tests.test_door_verify_bundle import EMA_PATCH
    from tests.test_p2_truth_server import emits
    monkeypatch.setattr(dc, "TURN_CEILING_S", 6.0)
    real, late = dc._with_script_lane, threading.Event()

    def then_waits(*a, **k):
        out = real(*a, **k)
        late.wait(20)
        return out

    monkeypatch.setattr(dc, "_with_script_lane", then_waits)
    model([emits(EMA_PATCH)])
    r = ask(conv, "a 10 bar ema")
    late.set()
    assert r["ok"] is True and r["envelope"]["ops"], (r.get("gate"), r.get("reason"))


def test_a_pine_script_sent_back_over_a_hint_ships_when_that_call_fails(conv, clean_env, model, lane, monkeypatch):
    from tests import test_ai_edit_script_indicators as ew
    from tests.test_exam_classes_dec6b import EMA_WITH_QQQ
    client = arm_then(model, monkeypatch, ew.writes(EMA_WITH_QQQ, reply="The 20 EMA.", name="EMA 20"), out_of_time)
    r = ew.ask(conv, "write a pine script that plots the 20 EMA")
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert r["script"]["pine"] == EMA_WITH_QQQ and r["script"]["name"] == "EMA 20"

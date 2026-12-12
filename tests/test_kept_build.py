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
    kb.hold(lambda: BUILT, "js")
    trace = {}
    assert kb.answer({"ok": False, "gate": gate}, box, trace) == BUILT
    assert trace["kept_build"] == {"lane": "js", "after": gate}


def test_a_turn_cut_at_its_ceiling_is_answered_with_the_held_build(box):
    kb.hold(lambda: BUILT, "pine")
    trace = {}
    assert kb.answer(None, box, trace) == BUILT and trace["kept_build"]["after"] == "ceiling"


@pytest.mark.parametrize("result", [
    {"ok": True, "reply": "another build"}, {"ok": True, "disposition": "clarify"},
    {"ok": False, "gate": "unsupported:symbol-unasked"}, {"ok": False, "gate": "script:unsupported"}])
def test_an_answer_or_a_ruling_on_the_request_stands(box, result):
    kb.hold(lambda: BUILT, "js")
    assert kb.answer(result, box) is result


def test_nothing_held_leaves_the_failure_as_it_is(box):
    failed = {"ok": False, "gate": "internal:timeout"}
    assert kb.answer(failed, box) is failed and kb.answer(None, {}) is None


def test_the_newest_hold_wins_and_a_lane_lets_go_of_its_own_only(box):
    kb.hold(lambda: {**BUILT, "reply": "first"}, "js")
    kb.hold(lambda: {**BUILT, "reply": "second"}, "js")
    assert box["kept"][0]["reply"] == "second"
    kb.let_go("formula")
    assert box["kept"][1] == "js"
    kb.let_go("js")
    assert "kept" not in box


def test_a_refusal_or_a_crash_is_never_held(box):
    kb.hold(lambda: {"ok": False}, "js")
    kb.hold(lambda: 1 / 0, "js")
    assert "kept" not in box


def test_a_closed_turn_holds_nothing_more(box):
    kb.answer(None, box)
    kb.hold(lambda: BUILT, "js")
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
    bad = dsv.Verdict(ran=True, findings=[dsv.Finding("runtime-error", "It stops on your chart.", "it raised")])
    monkeypatch.setattr(dsv, "verify_js", lambda *a, **k: bad)
    held = []
    real = kb.let_go
    monkeypatch.setattr(kb, "let_go", lambda lane: (held.append(lane), real(lane))[1])
    arm_then(model, monkeypatch, writes_js(RANGE_JS, reply="The bar's range as a percent."), out_of_time)
    ask(conv, "the bar's range as a percent, in javascript", accepts=ACCEPTS_JS)
    assert held == ["js"]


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

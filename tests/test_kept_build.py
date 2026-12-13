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


@pytest.fixture(autouse=True)
def the_older_picture_steps(monkeypatch):
    """This file holds the older picture steps, kept behind `DOOR_PICTURE_SIMPLE=0`."""
    from api.services import picture_parts
    monkeypatch.setattr(picture_parts, "SIMPLE", False)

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
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: True)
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


# ── a repair that is compared with the build it repairs (review point 1) ──

def test_until_the_choice_is_made_the_first_build_is_the_answer(box):
    kb.hold(lambda: {**BUILT, "reply": "first"}, "js", RAN)
    kb.judge()
    kb.hold(lambda: {**BUILT, "reply": "repaired"}, "js", RAN)
    assert kb.answer(None, box)["reply"] == "first"


@pytest.mark.parametrize("chosen, want", [(True, "repaired"), (False, "first")])
def test_the_chosen_build_is_the_held_one(box, chosen, want):
    kb.hold(lambda: {**BUILT, "reply": "first"}, "js", RAN)
    kb.judge()
    kb.hold(lambda: {**BUILT, "reply": "repaired"}, "js", RAN)
    kb.settle(chosen)
    assert kb.answer(None, box)["reply"] == want


def test_a_build_nobody_judged_still_beats_none(box):
    kb.judge()
    kb.hold(lambda: BUILT, "js", RAN)
    assert kb.answer(None, box) == BUILT


def _review(monkeypatch, box, scores, first_run=RAN):
    """`picture_review` with a repair that builds; ``scores`` are the comparer's, one per build. Returns its answer and
    what a turn cut DURING the second compare would have been answered with."""
    from api.services import picture_compare as pc
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: True)
    monkeypatch.setattr(pc, "recheck_enabled", lambda: True)
    program = lambda n: {"ok": True, "turn": "js", "script": {"source": n, "name": n}, "reply": n, "parts": []}   # noqa: E731
    first, during, left = program("first"), [], list(scores)
    kb.hold(lambda: first, "js", first_run)

    def redo(note, prior):
        kb.hold(lambda: program("repaired"), "js", RAN)
        return program("repaired")

    def compare(built):
        if built["script"]["source"] == "repaired":
            during.append((box.get("kept") or box.get("pending"))[0]["script"]["source"])
        return {"differences": ["no zones"], "score": left.pop(0)}

    plan = {"parts": [{"part": "zones", "kind": "box"}]}
    return dc.picture_review(first, "recreate this", redo, trace={}, plan=plan, compare=compare), during


def test_a_picture_turn_cut_while_the_repair_is_compared_ships_the_first(monkeypatch, box):
    answer, during = _review(monkeypatch, box, [30, 10])
    assert during == ["first"] and answer["script"]["source"] == "first"
    assert box["kept"][0]["script"]["source"] == "first"                        # the worse repair is not held either


def test_a_better_repair_is_the_held_build(monkeypatch, box):
    answer, during = _review(monkeypatch, box, [30, 60])
    assert during == ["first"] and answer["script"]["source"] == "repaired"
    assert box["kept"][0]["script"]["source"] == "repaired"


def test_a_repair_chosen_over_a_build_that_failed_on_the_chart_is_held(monkeypatch, box):
    """The first build was never held (it stopped on the chart's bars), so only the choice itself can hold the repair."""
    answer, during = _review(monkeypatch, box, [30, 60], first_run=FAILS)
    assert answer["script"]["source"] == "repaired" and during == ["repaired"]
    assert box["kept"][0]["script"]["source"] == "repaired"


# ── what is still open is said (review point 2) ──

def test_a_turn_cut_while_the_second_indicator_is_written_says_how_to_add_it(monkeypatch, box):
    change = {"ok": True, "disposition": "change", "turn": "patch", "reply": "A 50 SMA.", "envelope": {"reply": "A 50 SMA."}}
    kb.hold(lambda: change, "formula", RAN)
    monkeypatch.setattr(dc, "second_indicator_ask", lambda r: "a 14 RSI")
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: True)
    cut = []
    monkeypatch.setattr(dc, "second_indicator_script", lambda *a, **k: (cut.append(box["kept"][0]), {"ok": False})[1])
    dc.with_second_indicator(change, script_open=True)
    assert "a 14 RSI" in cut[0]["reply"] and cut[0]["envelope"]["reply"] == cut[0]["reply"]


# ── a streamed picture formula call leaves the script its room ──

class _Live:
    def __init__(self):
        self.closed = threading.Event()

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def __iter__(self):
        self.closed.wait(10)
        return iter(())

    def close(self):
        self.closed.set()


@pytest.mark.parametrize("picture, least, most", [(True, 0.9, 2.5), (False, 3.0, 6.0)])
def test_a_streamed_picture_formula_call_is_cut_for_the_script(monkeypatch, picture, least, most):
    from types import SimpleNamespace
    shared = SimpleNamespace(messages=SimpleNamespace(stream=lambda **k: _Live()), timeout=60.0)
    shared.with_options = lambda **k: shared
    monkeypatch.setattr(dc, "door_streaming", lambda: True)
    monkeypatch.setattr(dc, "TURN_MARGIN_S", 0.5)
    monkeypatch.setattr(dc, "STREAM_RESERVE_S", 0.5)
    monkeypatch.setattr(dc, "PICTURE_SCRIPT_RESERVE_S", 3.0)
    monkeypatch.setattr(dc, "PICTURE_FORMULA_MIN_S", 0.2)
    monkeypatch.setattr(dc, "turn_seconds_left", lambda: 5.0)
    token = dc._PICTURE_FORMULA.set(picture)
    began = time.monotonic()
    try:
        with pytest.raises(Exception):
            dc._door_create_once(shared, model="m", max_tokens=1, messages=[])
    finally:
        dc._PICTURE_FORMULA.reset(token)
    assert least <= time.monotonic() - began <= most
    assert dc._CALL_CAP_FIRED.get() is False                                     # the box did not cut it: the reserve did

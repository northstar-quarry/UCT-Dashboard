"""Grader diagnostics 262168a (2026-12-07), class A: the heavy reader is STRUCTURAL and the budget is tighter.

Six of nine class-A turns were not flagged by the word lists. Read off the shape of the ask: a set of drawing objects,
a per-session / group-by accumulation, memory of a prior event or extreme, a last-N set, a follow-up on a build a failed
turn left empty; and a formula-to-script hand-off is budgeted whatever its words. The stateful structures start on the
script lane (`needs_state`). The budget is a hard ~2.5k with no comments, no blank lines, no restated inputs.
Mutants: `ci/mutants/door-diag-262168a-budget.json`.
"""
from __future__ import annotations

import pytest

from api.services import output_budget as ob
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs

STRUCTURAL = {
    "drawing_set": "draw boxes around every inside bar and keep them on the chart",
    "group_accum": "plot the average path of each year of the presidential cycle",
    "prior_event": "mark when price breaks the previous swing high within 10 bars",
    "last_n": "connect the last 5 pivot highs",
}
SESSIONS = "shade the Asia, London and New York sessions in three colours with their own start and end times"
LIGHT = ["plot the 20 EMA", "make it blue", "rsi 14", "shade the background when close is above the 50 SMA",
         "add a label on crossovers", "plot RSI 14 and its 9 bar signal", "highest high of the last 20 bars"]
FAILED = [{"role": "member", "text": "draw the opening range each day"},
          {"role": "assistant", "text": "That took too long on our side and nothing was changed. Try again."}]


@pytest.mark.parametrize("kind", sorted(STRUCTURAL))
def test_B_a_structural_ask_is_heavy_and_needs_state(kind):
    words = STRUCTURAL[kind]
    assert kind in ob.structures(words)
    assert ob.is_heavy(words) and ob.needs_state(words)


def test_B_per_session_boxes_are_heavy():
    assert ob.is_heavy(SESSIONS) and "group_accum" in ob.structures(SESSIONS)


@pytest.mark.parametrize("words", LIGHT)
def test_B_CONTROL_a_light_ask_has_no_structure(words):
    assert ob.structures(words) == [] and not ob.is_heavy(words) and not ob.needs_state(words)


def test_B_a_follow_up_on_a_build_a_failed_turn_left_empty_is_heavy():
    assert ob.is_heavy("ok try again but only the first break", turns=FAILED)
    # (2026-12-09, audit D10) the first-person timeout sentence is the door's own failure too
    from api.services import definition_conversation as dconv
    now = [FAILED[0], {"role": "assistant", "text": dconv.TOOK_TOO_LONG}]
    assert ob.is_heavy("ok try again but only the first break", turns=now)
    assert not ob.is_heavy("ok try again but only the first break", turns=FAILED[:1])          # CONTROL: no failure
    assert not ob.is_heavy("make it blue", {"source": "//@version=6\nplot(close)"}, turns=FAILED)   # CONTROL: a build


@pytest.mark.parametrize("lane_messages", [
    lambda w, **k: sc._messages(w, {"sym": "AAPL", "tf": "D"}, None, **k),
    lambda w, **k: sjs._messages(w, {"sym": "AAPL", "tf": "D"}, None, **k)])
def test_B_a_hand_off_carries_the_budget_whatever_its_words(lane_messages):
    assert ob.budget_note() in lane_messages("plot the 20 EMA", handoff=True)[0]["content"]
    assert ob.budget_note() not in lane_messages("plot the 20 EMA")[0]["content"]


def test_B_the_hand_off_is_marked_before_the_script_lanes_run():
    import inspect
    from api.services import definition_conversation as dconv
    src = inspect.getsource(dconv._with_script_lane)
    # (speed5) plus the js() helper's own mark: a JavaScript call after any earlier model call is a hand-off
    # (2026-12-10, #4674 picture round 3) plus the picture-parts route: a script call after the parts call is a hand-off
    # (2026-12-12) + a need only Pine holds; a refused Pine edit; the time box's own hand-over to a Pine the member named
    assert src.count('trace["handed_off"] = True') == 8


def test_B_the_budget_is_hard_and_compact():
    assert ob.TARGET_OUTPUT_TOKENS <= 2500
    note = ob.budget_note()
    for part in ("2,500", "HARD", "NO comments", "NO blank lines", "Never restate", "helper reused", "CORE first",
                 "offer to add them next turn"):
        assert part in note, part


def test_B_the_budget_builds_every_part_it_can():
    """⭐⭐ (2026-12-20, set N N148 x4, N116: "a requested dashboard/table is left out and offered as a next step") the
    note told every ask of 3+ parts to build "the CORE only"; since door calls stream to the turn's own bound (12-09)
    a cheap part is built, and core-first is only for an ask that truly cannot fit."""
    note = ob.budget_note()
    assert "Build EVERY part the member named" in note and "never left for later" in note
    assert "Build the CORE only" not in note

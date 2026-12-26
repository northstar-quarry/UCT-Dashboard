"""(2026-12-22, a read of the saved builds behind the pictures set) A PICTURE'S MARKER COUNT IS WEIGHED WHERE THE PICTURE IS.

One marker in a picture and four on the same bars went unsaid because the writer read 155 candles where a read of 160
would have said it: the picture's own mark sat one bar outside the quarter-shorter stretch the count was weighed on.
`door_picture_facts.read_gap` weighs "more" on the stretch the writer read (less `READ_MARGIN`) and holds it with the
quarter-shorter one. Every shape below is this file's own.
"""
from __future__ import annotations

import pytest

from api.services import door_picture_facts as facts
from api.services import door_picture_fit as fit
from api.services import picture_reads as pr
from tests.test_door_picture_facts import CHART, CLOSES, MARKS, answer, diffs, kinds, verdict

#: a build that marks four times where the picture shows one, and once more just past where the picture begins
FOUR = [35, 96, 117, 118, 150]


@pytest.mark.parametrize("picture, fewest, seen, most, way", [
    (1, 2, 4, 5, "more"), (1, 4, 4, 5, "more"), (0, 1, 3, 3, "more"), (2, 3, 6, 6, "more"),
    (1, 1, 4, 5, None),          # every extra mark is past the quarter-shorter stretch: the read may be too long
    (1, 0, 4, 4, None), (1, 2, 3, 6, None), (2, 3, 4, 9, None), (3, 4, 5, 5, None), (1, 1, 1, 1, None),
    (4, 1, 1, 1, "fewer"), (6, 2, 3, 3, "fewer"), (4, 1, 2, 3, None),
])
def test_THE_RULE_more_is_weighed_on_the_read_stretch_and_held_by_the_shorter_one(picture, fewest, seen, most, way):
    assert facts.read_gap(picture, fewest, seen, most) == way


def test_THE_FINDING_the_pictures_own_mark_one_bar_past_the_shorter_stretch():
    """A read of 155 candles: the quarter-shorter stretch is 116 bars, the marks at 117 and 118 back are outside it."""
    ans, v = answer(markers={"spike": 1}, bars=155), verdict(recent=FOUR)
    assert pr.differences(ans, MARKS, v, CHART, CLOSES) == []
    found = diffs(ans, v)
    assert kinds(found) == [("count", "spike")] and (found[0]["picture"], found[0]["build"], found[0]["way"]) == (1, 4, "more")
    assert "marks 4 times" in facts.findings(found)[0].sentence
    assert kinds(diffs(answer(markers={"spike": 1}, bars=160), v)) == [("count", "spike")]      # and at the other read


def test_CONTROL_a_build_that_is_the_pictures_rule_is_never_found():
    one = answer(markers={"spike": 1}, bars=155)
    assert diffs(one, verdict(recent=[117])) == []                     # the picture's one mark, where the picture has it
    assert diffs(one, verdict(recent=[117, 300, 420])) == []           # and its marks on older bars
    # the writer read 200 candles of a picture that shows 150: the rule's three older marks are past the picture's edge
    assert diffs(answer(markers={"spike": 1}, bars=200), verdict(recent=[60, 155, 170, 185])) == []


def test_CONTROL_marks_at_the_far_edge_of_the_read_are_not_counted():
    """155 read: the last 8 bars of the stretch (5%, rounded up) are left off, so three marks there are not "in the
    picture"; the same three a few bars nearer are."""
    assert diffs(answer(markers={"spike": 1}, bars=155), verdict(recent=[35, 96, 148, 150, 152])) == []
    assert kinds(diffs(answer(markers={"spike": 1}, bars=155), verdict(recent=[35, 96, 140, 142, 144]))) == [("count", "spike")]
    assert facts.READ_MARGIN == 0.05


def test_CONTROL_a_count_that_is_near_fewer_or_of_another_chart():
    assert diffs(answer(markers={"spike": 1}, bars=155), verdict(recent=[35, 96, 117])) == []            # three against one
    assert diffs(answer(markers={"spike": 2}, bars=155), verdict(recent=FOUR)) == []                    # four against two
    assert diffs(answer(markers={"spike": 1}, bars=155, symbol="MSFT"), verdict(recent=FOUR)) == []
    six = answer(markers={"spike": 6}, bars=155)            # six in the picture, three in the build: not a rare draw,
    assert pr.differences(six, MARKS, verdict(recent=[35, 96, 117]), CHART, CLOSES) == []       # so only the gap finds it
    assert [(d["way"], d["build"]) for d in diffs(six, verdict(recent=[35, 96, 117]))] == [("fewer", 3)]


def _inside(ans, v):
    return fit.items(ans, "indicator({})", MARKS, v, "AAPL", CLOSES)[("count", "spike")]["inside"]


def test_THE_MIRROR_the_fit_reads_the_count_the_check_found():
    """(2026-12-26, rig P6469p picture-P015) The check found the count and the fit, weighing it by the older rule alone,
    called it "agrees here" and never ran: the turn spent a late model call on what a setting could fix."""
    ans, v = answer(markers={"spike": 1}, bars=155), verdict(recent=FOUR)
    assert kinds(diffs(ans, v)) == [("count", "spike")]
    assert facts.count_differs(1, 2, 5) is None                         # the older rule alone: nothing
    assert _inside(ans, v) is False


@pytest.mark.parametrize("recent, bars, markers", [
    ([117], 155, 1), ([117, 300, 420], 155, 1), ([35, 96, 117], 155, 1), ([35, 96, 148, 150, 152], 155, 1),
    (FOUR, 155, 2), (FOUR, 160, 1), ([35, 96, 140, 142, 144], 155, 1), ([35, 96, 117], 155, 6), ([], 155, 1),
])
def test_CONTROL_the_fit_and_the_check_agree_on_every_count(recent, bars, markers):
    ans, v = answer(markers={"spike": markers}, bars=bars), verdict(recent=recent)
    assert _inside(ans, v) is (diffs(ans, v) == [])

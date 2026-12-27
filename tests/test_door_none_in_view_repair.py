"""(2026-12-25) `door_in_view_repair.MANY`: a run that made many drawings, often enough that some would be on the first
view, and has none there, gets ONE repair note; a rare rule never does; a repaired build still empty keeps #5987's
"scroll back" sentence.

Every program and bar series here is this file's own (the series and the turn harness are `test_door_in_view_repair`'s)."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import door_in_view_repair as R
from tests.test_door_in_view_repair import (CHART, N, RISING, _checked, _program, _told, _turn, bars,  # noqa: F401
                                            model, sandbox)
from tests.test_member_words_are_plain import not_plain

#: a line at the high of every 20th bar, but only on the first 500 bars: 25 made, none of them recent
GONE = _program("if (bar.index % 20 === 0 && bar.index < 500) bar.line('r' + bar.index, bar.index, bar.high, "
                "bar.index + 5, bar.high, {}); return { v: bar.close }")
#: its repair: the same rule on every bar, so the newest ones are drawn too
KEPT = GONE.replace(" && bar.index < 500", "")
#: the same program written once more: the repair that changed nothing
GONE_AGAIN = GONE.replace("return { v: bar.close }", "return { v: bar.close  }")
#: a rare rule: 5 made, long ago
FEW = GONE.replace("bar.index % 20 === 0", "bar.index % 100 === 0")
ASK = "Draw a short line at the high of every 20th bar"
#: #5987's words, in the check line the reply carries today
SCROLL_BACK = "scroll back on the chart to see it"


def _found(source, ask=ASK, earlier=()):
    return [f["code"] for f in R.findings(_checked(source, ask=ask).facts, source, ask, earlier)]


def _facts(made, in_view=0, bars=1500, first=126):
    return {R.FACT: {"made": made, "alive": made, "in_view": in_view, "first": first, "bars": bars, "tf": "D",
                     "to": "2026-12-11", "view_lo": 1.0, "view_hi": 2.0, "latched": []}}


# ------------------------------------------------------------------------------------------- the threshold, on facts
@pytest.mark.parametrize("made, in_view, bars, fires", [
    (62, 0, 1500, True), (50, 0, 1500, True), (24, 0, 1500, True),   # the failing ask's counts, and the bar's edge
    (20, 0, 1500, False),                                            # 20 made, 1.68 expected in view: too few
    (19, 0, 400, False),                                             # under the count
    (5, 0, 1500, False), (16, 0, 11592, False), (8, 0, 11592, False),  # the rare rules of the saved builds
    (62, 1, 1500, False), (62, 3, 1500, False),                      # some in view
])
def test_the_count_and_the_share_expected_in_view(made, in_view, bars, fires):
    got = R.findings(_facts(made, in_view, bars), "indicator({})", ASK)
    assert ([f["code"] for f in got] == [R.MANY]) is fires


def test_CONTROL_what_it_cannot_read_and_an_asked_removal_are_no_finding():
    assert R.findings({R.FACT: {"made": 60, "in_view": 0}}, "x", ASK) == []      # no bars, no first view
    assert R.findings({}, "x", ASK) == [] and R.findings(None, "x", ASK) == []
    assert R.findings(_facts(62), "x", "remove each line once price closes above it") == []


def test_the_kill_switch_is_this_finding_alone(monkeypatch):
    monkeypatch.setenv(R.MANY_ENV, "off")
    assert R.findings(_facts(62), "x", ASK) == []
    assert R.on() and not R.many_on()


def test_the_repair_note_is_plain_and_names_the_count():
    found = R.findings(_facts(62), "x", ASK)
    note = R.repair_note(_facts(62), found)
    assert note.startswith("[js:in-view] The run on the chart's bars made 62 drawings and none of them is on the newest "
                           "126 daily bars")
    assert "must still be drawn (ending at the bar where price crossed it), never skipped or thrown away" in note
    assert R.said_line(_facts(62), found) is None            # the sentence the member reads stays #5987's own


# ------------------------------------------------------------------------------------------------------- on a run
@sandbox
def test_ON_A_RUN_many_made_none_in_view_is_found(bars):
    check = _checked(GONE).facts[R.FACT]
    assert check["made"] == 25 and check["in_view"] == 0 and check["bars"] == N
    assert _found(GONE) == [R.MANY]


@sandbox
@pytest.mark.parametrize("source, why", [(FEW, "5 made: a rare rule"), (KEPT, "the newest ones are in view")])
def test_ON_A_RUN_CONTROL_a_rare_rule_and_one_in_view_are_not_found(bars, source, why):
    assert _found(source) == [], why


# ------------------------------------------------------------------------------------------------------- the turn
@sandbox
def test_THE_TURN_one_repair_and_the_fixed_build_ships_tagged(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [GONE, KEPT], ask=ASK, trace=trace)
    assert out["ok"] and out["script"]["source"] == KEPT and len(model["messages"]) == 2
    assert trace["js"]["in_view_repaired"] == [R.MANY] and trace["js"]["none_in_view_repaired"] is True
    assert "made 25 drawings and none of them is on" in _told(model["messages"][1])
    assert "none_in_view_said" not in trace["js"] and "js:none_in_view_repaired" in dconv.routes_of(trace)


@sandbox
def test_THE_TURN_a_repair_still_empty_keeps_the_scroll_back_sentence_and_takes_no_second_call(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [GONE, GONE_AGAIN, KEPT], ask=ASK, trace=trace)
    assert len(model["messages"]) == 2 and out["script"]["source"] == GONE_AGAIN     # never a second repair
    assert trace["js"]["none_in_view_said"] is True and "none_in_view_repaired" not in trace["js"]
    assert out["reply"].count(SCROLL_BACK) == 1 and not not_plain(out["reply"])


@sandbox
def test_THE_TURN_with_no_call_left_there_is_no_repair_and_the_sentence_stays(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setattr(dconv, "soft_repair_fits", lambda *a, **k: False)
    monkeypatch.setattr(dconv, "another_call_fits", lambda *a, **k: False)
    trace = {}
    out = _turn(model, monkeypatch, [GONE, KEPT], ask=ASK, trace=trace)
    assert len(model["messages"]) == 1 and out["script"]["source"] == GONE
    assert trace["js"]["none_in_view_said"] is True and "in_view_repaired" not in trace["js"]
    assert out["reply"].count(SCROLL_BACK) == 1


@sandbox
def test_THE_TURN_CONTROL_a_rare_rule_takes_no_repair(model, bars, monkeypatch):  # noqa: F811
    trace = {}
    out = _turn(model, monkeypatch, [FEW, KEPT], ask=ASK, trace=trace)
    assert out["script"]["source"] == FEW and len(model["messages"]) == 1
    assert not {"in_view_repaired", "none_in_view_said", "none_in_view_repaired"} & set(trace["js"])


@sandbox
def test_THE_TURN_KILL_SWITCH_off_is_the_turn_as_it_was(model, bars, monkeypatch):  # noqa: F811
    monkeypatch.setenv(R.MANY_ENV, "off")
    trace = {}
    out = _turn(model, monkeypatch, [GONE, KEPT], ask=ASK, trace=trace)
    assert out["script"]["source"] == GONE and len(model["messages"]) == 1
    assert not {"in_view_repaired", "none_in_view_said", "none_in_view_repaired"} & set(trace["js"])
    assert out["reply"].count(SCROLL_BACK) == 1


def test_the_tags_are_route_names():
    assert {"none_in_view_repaired", "none_in_view_said"} <= set(dconv.JS_STEP_FLAGS)
    assert dconv.JS_STEP_FLAGS[-1] == "title_kept"
    assert dconv.routes_of({"js": {"none_in_view_said": True}}) == "js:none_in_view_said"

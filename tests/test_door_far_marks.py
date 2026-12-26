"""(2026-12-24, shortfall rank class MARK_OUT_OF_VIEW) one kind of mark in view and another far back: the far one is named.

`api/services/door_far_marks.py` holds the rule; `door_self_verify.verified_line` calls it once. Fixtures are this file's
own: a build with two kinds of mark on a daily chart, one 13 bars back and one 171 bars back (the shape the rank read)."""
from __future__ import annotations

import pytest

from api.services import door_far_marks as far
from api.services import door_self_verify as v

FIRST_D = v.FIRST_VIEW_BARS["D"]


def _ev(label, count, last, back, **kw):
    return {"key": label.lower().replace(" ", "_"), "label": label, "count": count, "on": count, "last": last,
            "back": back, **kw}


def _facts(events, tf="D", bars=1500):
    return {"sym": "QQQ", "tf": tf, "bars": bars, "from": "2021-01-04", "to": "2026-12-11", "events": events}


NEAR = _ev("Pocket pivot", 31, "23 Nov", 13)
FAR = _ev("Breakaway gap", 9, "10 Apr", 171)
MASTER_SHAPE = ("On the last 1500 daily bars, ending 11 Dec, `Pocket pivot` fired 31 times, most recently 23 Nov; "
                "`Breakaway gap` fired 9 times, most recently 10 Apr")


@pytest.fixture(autouse=True)
def _switch_on(monkeypatch):
    monkeypatch.delenv(far.ENV, raising=False)


def test_one_kind_in_view_and_one_far_back_names_the_far_kind_and_its_date():
    line = v.verified_line(_facts([NEAR, FAR]))
    assert line == (MASTER_SHAPE + "; the newest `Breakaway gap`, on 10 Apr, is further back than the chart first shows: "
                    "scroll back on the chart to see it.")
    assert "`Pocket pivot`, on" not in line                          # the kind in view is said as before, never sent back


def test_the_far_kind_is_named_when_it_is_not_one_of_the_two_said():
    third = _ev("Shakeout", 4, "2 Mar 2025", 400)
    line = v.verified_line(_facts([NEAR, _ev("Inside day", 50, "5 Dec", 4), third]))
    assert line.endswith("; the newest `Shakeout`, on 2 Mar 2025, is further back than the chart first shows: "
                         "scroll back on the chart to see it."), line


def test_exactly_the_first_view_is_far_and_one_bar_short_of_it_is_not():
    at = v.verified_line(_facts([NEAR, _ev("Breakaway gap", 9, "10 Apr", FIRST_D)]))
    short = v.verified_line(_facts([NEAR, _ev("Breakaway gap", 9, "10 Apr", FIRST_D - 1)]))
    assert "further back than the chart first shows" in at
    assert short == "On the last 1500 daily bars, ending 11 Dec, `Pocket pivot` fired 31 times, most recently 23 Nov; " \
                    "`Breakaway gap` fired 9 times, most recently 10 Apr."


def test_control_every_kind_in_view_is_said_as_before():
    line = v.verified_line(_facts([NEAR, _ev("Breakaway gap", 9, "1 Dec", 8)]))
    assert line == ("On the last 1500 daily bars, ending 11 Dec, `Pocket pivot` fired 31 times, most recently 23 Nov; "
                    "`Breakaway gap` fired 9 times, most recently 1 Dec.")


def test_control_every_kind_out_of_view_keeps_the_line_s_own_clause(monkeypatch):
    events = [_ev("Pocket pivot", 31, "3 Jun", 130), FAR]
    on = v.verified_line(_facts(events))
    monkeypatch.setenv(far.ENV, "off")
    assert on == v.verified_line(_facts(events))
    assert on.endswith("most recently 10 Apr; scroll back on the chart to see them.") and "further back" not in on


def test_intraday_uses_its_own_first_view_depth():
    first = v.FIRST_VIEW_BARS["5"]
    assert first != FIRST_D
    near = _ev("Opening drive", 12, "11 Dec", 20)
    beyond = v.verified_line(_facts([near, _ev("Gap fill", 3, "9 Dec", first)], tf="5", bars=4000))
    within = v.verified_line(_facts([near, _ev("Gap fill", 3, "9 Dec", first - 1)], tf="5", bars=4000))
    assert "the newest `Gap fill`, on 9 Dec, is further back than the chart first shows" in beyond
    assert "further back" not in within                              # 77 bars back is far on a daily view, not on 5m


def test_three_far_kinds_name_two_and_count_the_rest():
    events = [NEAR, FAR, _ev("Shakeout", 4, "2 Mar", 190), _ev("New 52-week high", 6, "1 Feb", 210),
              _ev("Climax run", 2, "5 Jan", 230)]
    line = v.verified_line(_facts(events))
    assert line.endswith("; the newest `Breakaway gap`, on 10 Apr, the newest `Shakeout`, on 2 Mar, and 2 more are "
                         "further back than the chart first shows: scroll back on the chart to see them."), line
    two = v.verified_line(_facts(events[:3]))
    assert two.endswith("; the newest `Breakaway gap`, on 10 Apr, and the newest `Shakeout`, on 2 Mar, are further "
                        "back than the chart first shows: scroll back on the chart to see them."), two


def test_a_label_opening_with_new_reads_as_the_latest_signal():
    line = v.verified_line(_facts([NEAR, _ev("New 52-week high", 6, "1 Feb", 210)]))
    assert "; the latest `New 52-week high` signal, on 1 Feb, is further back" in line


def test_an_alert_a_silent_mark_and_a_mark_each_session_are_never_sent_back():
    alert = _ev("Alert", 3, "1 Feb", 300, unmarked=True)
    silent = _ev("Stop out", 0, None, None)
    each = _ev("Last hour", 40, "1 Feb", 300, each_session=True)
    for odd in (alert, each):
        assert "further back" not in v.verified_line(_facts([NEAR, odd])), odd
    line = v.verified_line(_facts([NEAR, FAR, silent]))
    assert line.endswith("scroll back on the chart to see it; `Stop out` has not fired."), line


def test_control_no_kind_that_fired_is_in_view_names_nothing_of_its_own():
    # two marks that never fired, then a far one: nothing that fired is in view, so this rule says nothing (the line's own
    # clause, or the nothing-in-view sentence, is what speaks there)
    events = [_ev("Stop out", 0, None, None), _ev("Target", 0, None, None), FAR]
    assert "further back" not in (v.verified_line(_facts(events)) or "")
    assert far.said(events, FIRST_D) == ""


def test_a_state_on_most_bars_is_not_a_kind_that_is_named():
    state = {**FAR, "label": "Correction", "count": 3, "on": 900}       # on more than STATE_SHARE of the bars
    assert "further back" not in (v.verified_line(_facts([NEAR, state])) or "")


def test_kill_switch_restores_master_s_line(monkeypatch):
    monkeypatch.setenv(far.ENV, "off")
    assert v.verified_line(_facts([NEAR, FAR])) == MASTER_SHAPE + "."
    assert far.said([NEAR, FAR], FIRST_D) == ""


def test_said_never_raises_and_says_nothing_on_doubt():
    assert far.said(None, FIRST_D) == ""
    assert far.said([NEAR, FAR], None) == ""
    assert far.said([{"label": "x"}], FIRST_D) == ""
    assert far.said([NEAR, {**FAR, "back": "171"}], FIRST_D) == ""      # a depth that is not a bar count is not read

"""(2026-12-25) Two statements of the check line the member reads, made true. Fixtures are this file's own.

1. A COLOUR A DRAWING WEARS SHOWED (`unseen_states`, `drawn_rgbs`, `script_server_lane.drawn_colors`): a colour setting
   used only by a line, label or box the run drew is never said to be a state that "never showed".
2. A MARK IS DATED WHERE IT IS DRAWN (`_facts`, `drawn_bar`): a marker declared with a leftward offset is dated, and
   counted back, from the bar the chart draws it on, not the bar that computed it."""
from __future__ import annotations

import datetime as dt

import pytest

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

ASK = "Shade the base and the uptrend stages in their own colours and draw the pivot as a dashed line"
SETTINGS = {"baseCol": ("Base colour", "#2962ff"), "upCol": ("Uptrend colour", "#26a69a"),
            "pivotCol": ("Pivot colour", "#ef4444")}
META = {"inputs": {k: {"type": "color", "label": lab, "default": hx} for k, (lab, hx) in SETTINGS.items()},
        "outputs": {"bg": {"type": "background", "label": "Stage"}}}
FACTS = {"bars": 1200, "sym": "TEST", "tf": "D", "to": "2026-12-03"}


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    for env in (dsv.UNSEEN_DRAWN_ENV, dsv.OFFSET_DATE_ENV, dsv.STATE_REACH_ENV):
        monkeypatch.delenv(env, raising=False)


def _word(hx: str, opacity: int = 0x33) -> float:
    r, g, b = (int(hx[i:i + 2], 16) for i in (1, 3, 5))
    return float((255 - opacity) << 24 | b << 16 | g << 8 | r)


def _bg(keys, bars=1200):
    """A background column walking through these settings' colours, unpainted while it warms up."""
    words = [_word(SETTINGS[k][1]) for k in keys]
    return [0.0] * 100 + [words[(i // 60) % len(words)] for i in range(bars - 100)]


def _with(extra):
    """META with more colour settings."""
    return {**META, "inputs": {**META["inputs"], **{k: {"type": "color", "label": lab, "default": hx}
                                                     for k, (lab, hx) in extra.items()}}}


# ------------------------------------------------------------------------------------- 1. a drawn colour showed

def test_THE_FALSE_STATEMENT_a_colour_only_a_drawn_line_wears_was_said_never_to_show():
    """Without the run's drawings (as before) the pivot line's colour reads as a state on no bar."""
    got = dsv.unseen_states(META, {"bg": _bg(["baseCol", "upCol"])}, ASK)
    assert got == {"unseen": ["Pivot"], "seen": 2}
    said = dsv.verified_line({**FACTS, "unseen": got["unseen"], "seen_states": got["seen"]})
    assert said == "On the last 1200 daily bars, ending 3 Dec, `Pivot` never showed; the other two did."


def test_THE_FIX_a_colour_a_drawn_line_wears_is_not_a_state_that_never_showed():
    drawn = {"count": 1, "kinds": ["line"], "colors": ["#EF4444"]}
    assert dsv.unseen_states(META, {"bg": _bg(["baseCol", "upCol"])}, ASK, drawn) is None


@pytest.mark.parametrize("worn", ["#ef4444", "#EF4444CC", " #EF4444 "])
def test_the_colour_is_read_at_any_case_and_any_opacity_but_clear(worn):
    assert dsv.unseen_states(META, {"bg": _bg(["baseCol", "upCol"])}, ASK, {"colors": [worn]}) is None


def test_CONTROL_a_fully_clear_drawing_shows_nothing_so_the_state_is_still_said():
    got = dsv.unseen_states(META, {"bg": _bg(["baseCol", "upCol"])}, ASK, {"colors": ["#EF444400"]})
    assert got == {"unseen": ["Pivot"], "seen": 2}


def test_CONTROL_a_background_state_that_never_showed_is_still_said_beside_drawings():
    """A real state on no bar, while the run drew a line in another colour: said, word for word as before."""
    meta = _with({"downCol": ("Downtrend colour", "#ff9800")})
    ask = ASK + ", and the downtrend stage"
    drawn = {"colors": ["#EF4444", "#FFFFFF"]}
    got = dsv.unseen_states(meta, {"bg": _bg(["baseCol", "upCol"])}, ask, drawn)
    assert got == {"unseen": ["Downtrend"], "seen": 2}
    # (without the drawings the drawn pivot was said too: the fix takes it out and leaves the true one)
    assert dsv.unseen_states(meta, {"bg": _bg(["baseCol", "upCol"])}, ask) == {"unseen": ["Pivot", "Downtrend"], "seen": 2}
    said = dsv.verified_line({**FACTS, "unseen": got["unseen"], "seen_states": got["seen"]})
    assert said == "On the last 1200 daily bars, ending 3 Dec, `Downtrend` never showed; the other two did."


def test_CONTROL_a_colour_both_drawn_and_painted_counts_as_painted_as_before():
    meta = _with({"downCol": ("Downtrend colour", "#ff9800")})
    ask = ASK + ", and the downtrend stage"
    cols = {"bg": _bg(["baseCol", "upCol", "pivotCol"])}
    before = dsv.unseen_states(meta, cols, ask)
    assert before == {"unseen": ["Downtrend"], "seen": 3}
    assert dsv.unseen_states(meta, cols, ask, {"colors": ["#EF4444"]}) == before


def test_CONTROL_a_drawn_colour_is_never_counted_toward_the_states_that_did():
    """One painted state, one drawn, one on no bar: too few painted to say anything, before and after."""
    meta = _with({"downCol": ("Downtrend colour", "#ff9800")})
    ask = ASK + ", and the downtrend stage"
    cols = {"bg": _bg(["baseCol"])}
    assert dsv.unseen_states(meta, cols, ask) is None
    assert dsv.unseen_states(meta, cols, ask, {"colors": ["#EF4444"]}) is None


def test_CONTROL_the_marker_states_are_untouched_by_drawings():
    meta = {"outputs": {f"m{i}": {"type": "marker", "label": lab} for i, lab in
                        enumerate(["Base", "Uptrend", "Pivot"])}}
    cols = {"m0": [0.0] * 1200, "m1": [1.0 if i == 300 else 0.0 for i in range(1200)],
            "m2": [1.0 if i == 900 else 0.0 for i in range(1200)]}
    assert dsv.unseen_states(meta, cols, ASK, {"colors": ["#2962FF"]}) == {"unseen": ["Base"], "seen": 2}


@pytest.mark.parametrize("off", ["0", "false", "off", "no"])
def test_KILL_SWITCH_the_drawn_colour_is_not_read(monkeypatch, off):
    monkeypatch.setenv(dsv.UNSEEN_DRAWN_ENV, off)
    assert dsv.UNSEEN_DRAWN_ENV == "DOOR_UNSEEN_DRAWN"
    assert dsv.drawn_rgbs({"colors": ["#EF4444"]}) == set()
    assert dsv.unseen_states(META, {"bg": _bg(["baseCol", "upCol"])}, ASK, {"colors": ["#EF4444"]}) == \
        {"unseen": ["Pivot"], "seen": 2}


@pytest.mark.parametrize("bad", [None, [], "x", {"colors": None}, {"colors": ["red", 7, None]}])
def test_no_known_colours_is_no_drawn_colour(bad):
    assert dsv.drawn_rgbs(bad) == set()


def test_the_lane_lists_the_colours_of_its_labels_boxes_and_lines_and_not_its_tables():
    drawings = [
        {"kind": "line", "props": {"color": "#ef4444", "x1": 1, "x2": 2}},
        {"kind": "label", "props": {"color": "#112233", "textcolor": "#FFFFFF", "text": "Pivot"}},
        {"kind": "label", "props": {"style": "none", "color": "#445566", "textcolor": "#778899", "text": "x"}},
        {"kind": "box", "props": {"border_color": "#AABBCC", "bgcolor": "#AABBCC33", "text_color": "#000001"}},
        {"kind": "table", "props": {"bgcolor": "#0000FF"}, "cells": [{"props": {"text_color": "#00FF00"}}]},
        "not a drawing", {"kind": "line"},
    ]
    assert ssl.drawn_colors(drawings) == ["#000001", "#112233", "#778899", "#AABBCC", "#AABBCC33", "#EF4444", "#FFFFFF"]
    assert ssl.drawn_colors(None) == [] and ssl.drawn_colors("x") == []


DAY = 86400
T0 = int(dt.datetime(2024, 1, 2, tzinfo=dt.timezone.utc).timestamp())


def _bars(n):
    return [{"t": T0 + i * DAY, "o": 10 + (i % 7), "h": 12 + (i % 7), "l": 9 + (i % 7), "c": 11 + (i % 7), "v": 100}
            for i in range(n)]


PIVOT_JS = """indicator({
  name: 'Base and pivot',
  pane: 'price',
  inputs: {
    baseCol: { type: 'color', default: '#2962ff', label: 'Base colour' },
    upCol: { type: 'color', default: '#26a69a', label: 'Uptrend colour' },
    pivotCol: { type: 'color', default: '#ef4444', label: 'Pivot colour' },
  },
  outputs: {
    bg: { type: 'background', label: 'Stage' },
  },
  compute(bar) {
    const i = bar.input
    if (bar.index > 10) bar.line('pivot', bar.index - 10, bar.close, bar.index, bar.close, { color: i.pivotCol, style: 'dashed' })
    return { bg: bar.index < 100 ? null : ((Math.floor(bar.index / 60) % 2) ? i.baseCol : i.upCol) }
  },
})
"""


def test_ON_A_REAL_RUN_the_lane_hands_over_the_drawn_colour_and_the_check_reads_it():
    run = ssl.run(PIVOT_JS, _bars(1200))
    assert "#EF4444" in run["drawings"]["colors"]
    meta, cols = run["meta"], run["columns"]
    assert dsv.unseen_states(meta, cols, ASK) == {"unseen": ["Pivot"], "seen": 2}       # the colour alone, as before
    assert dsv.unseen_states(meta, cols, ASK, run["drawings"]) is None


def test_ON_A_REAL_CHECK_the_line_no_longer_says_the_drawn_pivot_never_showed():
    v = dsv.verify_js(PIVOT_JS, ASK, {"sym": "TEST", "tf": "D"}, bars=_bars(1200))
    assert "unseen" not in v.facts, v.facts
    assert "never showed" not in (dsv.verified_line(v.facts) or "")


# --------------------------------------------------------------------------- 2. a mark dated where it is drawn

def _marker_meta(offset=None, inputs=None):
    spec = {"type": "marker", "label": "Gap day"}
    if offset is not None:
        spec["offset"] = offset
    return {"inputs": inputs or {}, "outputs": {"gap": spec}}


def _fires(n, at):
    return [1.0 if i in at else 0.0 for i in range(n)]


def _event(meta, at, n=300):
    facts = dsv._facts("TEST", "D", _bars(n), meta, {"gap": _fires(n, at)}, False)
    return facts["events"][0]


def _day(i):
    return dsv._said_on(dsv.session_date(_bars(300), i), _bars(300))


def test_THE_FIX_a_marker_drawn_one_bar_back_is_dated_on_that_bar():
    before = _event(_marker_meta(), (100, 250))
    after = _event(_marker_meta(-1), (100, 250))
    assert (before["last"], before["back"]) == (_day(250), 49)
    assert (after["last"], after["back"]) == (_day(249), 50)
    assert after["count"] == before["count"] == 2 and after["on"] == 2          # how many fired is unchanged


def test_the_line_says_the_bar_the_member_sees():
    ev = _event(_marker_meta(-3), (296,))
    line = dsv.verified_line({"sym": "TEST", "tf": "D", "bars": 300, "to": "2024-10-27", "events": [ev]})
    assert f"`Gap day` fired once, on {_day(293)}" in line, line


@pytest.mark.parametrize("offset,default,drawn", [("-shift", 4, 246), ("shift", 4, 250), ("-shift", 0, 250)])
def test_a_setting_offset_is_read_at_its_default(offset, default, drawn):
    meta = _marker_meta(offset, {"shift": {"type": "int", "default": default, "label": "Shift"}})
    assert _event(meta, (250,))["back"] == 299 - drawn


@pytest.mark.parametrize("offset,inputs", [
    ("-shift", {}),                                                            # no such setting
    ("-shift", {"shift": {"type": "float", "default": 2.5}}),                  # not a whole number of bars
    ("-shift", {"shift": {"type": "float", "default": 2}}),                    # not an int setting
    ("-shift", {"shift": {"type": "int", "default": True}}),
    (2, {}),                                                                    # rightward: the column already moved
    ("bad", None), (True, None), (-1.5, None),
])
def test_CONTROL_any_other_offset_keeps_the_bar_it_fired_on(offset, inputs):
    assert _event(_marker_meta(offset, inputs), (250,))["back"] == 49


def test_a_mark_drawn_before_the_first_bar_is_dated_at_the_first_bar():
    assert _event(_marker_meta(-5), (2,))["back"] == 299


def test_CONTROL_a_marker_with_no_offset_and_one_that_never_fired_are_as_before():
    assert _event(_marker_meta(), (10,))["back"] == 289
    never = _event(_marker_meta(-1), ())
    assert never["count"] == 0 and never["last"] is None and "back" not in never


@pytest.mark.parametrize("off", ["0", "false", "off", "no"])
def test_KILL_SWITCH_the_bar_it_fired_on(monkeypatch, off):
    monkeypatch.setenv(dsv.OFFSET_DATE_ENV, off)
    assert dsv.OFFSET_DATE_ENV == "DOOR_OFFSET_DATE"
    assert _event(_marker_meta(-1), (250,))["back"] == 49


GAP_JS = """indicator({
  name: 'Gap day',
  pane: 'price',
  inputs: {},
  outputs: {
    gap: { type: 'marker', label: 'Gap day', position: 'below', offset: -1 },
  },
  compute(bar) {
    return { gap: bar.index === 250 }
  },
})
"""


def test_ON_A_REAL_RUN_the_offset_the_prelude_keeps_dates_the_drawn_bar():
    run = ssl.run(GAP_JS, _bars(300))
    assert run["meta"]["outputs"]["gap"]["offset"] == -1
    facts = dsv._facts("TEST", "D", _bars(300), run["meta"], run["columns"], False)
    assert facts["events"][0]["back"] == 50 and facts["events"][0]["last"] == _day(249)

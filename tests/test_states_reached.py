"""(2026-12-19, dev asks M035, M036) Two checks of a build with states.

`unseen_states` (a FACT, never a repair): the ask named stages, the build has at least three that can be named, and on the
chart's longer history one of them was on no bar. `check_rearms` (a FINDING): a cancel after which the setup's first
marker fires again on the very next bar, so the cancelled setup is live again at once."""
from __future__ import annotations

import pytest

from api.services import door_self_verify as dsv

ASK = ("A stage indicator: accumulation when price is flat above a rising 30-week average, markup when it trends above "
       "it, distribution when it flattens on top, decline below a falling average, as background colours")
COLOURS = {"c1": ("Accumulation colour", "#26a69a"), "c2": ("Markup colour", "#2962ff"),
           "c3": ("Distribution colour", "#ff9800"), "c4": ("Decline colour", "#ef5350"),
           "tc": ("Label text colour", "#ffffff")}
META = {"inputs": {k: {"type": "color", "label": lab, "default": hx} for k, (lab, hx) in COLOURS.items()},
        "outputs": {"bg": {"type": "background", "label": "Stage"}, "stage": {"type": "value", "label": "Stage"}}}
FACTS = {"bars": 1499, "sym": "AAPL", "tf": "D", "to": "2026-12-03"}


def _word(hx: str, opacity: int = 0x33) -> float:
    """The packed word ``0xTTBBGGRR`` of ``#rrggbb`` at an opacity (``TT`` = 255 - opacity), as the run's column holds it."""
    r, g, b = (int(hx[i:i + 2], 16) for i in (1, 3, 5))
    return float((255 - opacity) << 24 | b << 16 | g << 8 | r)


def _column(keys, bars=1499):
    """A background column of ``bars`` bars that walks through the colours of these settings, 0 while it warms up."""
    words = [_word(COLOURS[k][1]) for k in keys]
    return [0.0] * 150 + [words[(i // 50) % len(words)] for i in range(bars - 150)]


def _markers(labels):
    return {"outputs": {f"m{i}": {"type": "marker", "label": lab} for i, lab in enumerate(labels)}}


def _fires(size, at):
    return [1.0 if i in at else 0.0 for i in range(size)]


# ------------------------------------------------------------------------------------------------- a state never showed

def test_THE_FACT_a_stage_the_ask_named_that_was_on_no_bar_is_named():
    got = dsv.unseen_states(META, {"bg": _column(["c2", "c3", "c4"])}, ASK)
    assert got == {"unseen": ["Accumulation"], "seen": 3}
    said = dsv.verified_line({**FACTS, "unseen": got["unseen"], "seen_states": got["seen"]})
    assert said == "On the last 1499 daily bars, ending 3 Dec, `Accumulation` never showed; the other three did."
    assert dsv.member_safe(said) and "—" not in said


def test_the_line_is_one_of_ucts_own_and_is_never_judged_as_the_assistants():
    from api.services import reply_claims
    said = dsv.verified_line({**FACTS, "unseen": ["Accumulation"], "seen_states": 3})
    assert reply_claims.DOOR_LINE.search(said)


def test_CONTROL_every_stage_showed_and_nothing_is_said():
    assert dsv.unseen_states(META, {"bg": _column(["c1", "c2", "c3", "c4"])}, ASK) is None
    assert dsv.verified_line(dict(FACTS)) is None


def test_a_short_run_says_nothing_a_year_can_be_one_stage():
    assert dsv.unseen_states(META, {"bg": _column(["c2", "c3", "c4"], bars=260)}, ASK) is None


def test_an_ask_that_names_no_states_says_nothing():
    ask = "Shade accumulation, markup, distribution and decline"
    assert dsv.unseen_states(META, {"bg": _column(["c2", "c3", "c4"])}, ask) is None
    assert dsv.unseen_states(META, {"bg": _column(["c2", "c3", "c4"])}, ask + " as four phases") is not None


def test_a_colour_setting_that_is_not_a_state_is_never_called_one():
    """`Label text colour` is white and on no bar of the background: it is a label's colour, and the ask names no such state."""
    got = dsv.unseen_states(META, {"bg": _column(["c2", "c3", "c4"])}, ASK)
    assert "Label text" not in got["unseen"]
    two = {**META, "inputs": {k: META["inputs"][k] for k in ("c1", "c2", "tc")}}
    assert dsv.unseen_states(two, {"bg": _column(["c2"])}, ASK) is None            # two states that can be named: too few


def test_two_states_in_one_colour_cannot_be_told_apart_so_nothing_is_said():
    same = {**META, "inputs": {**META["inputs"], "c1": {"type": "color", "label": "Accumulation colour", "default": "#2962ff"}}}
    assert dsv.unseen_states(same, {"bg": _column(["c2", "c3", "c4"])}, ASK) is None


def test_a_state_painted_on_the_candles_or_a_markers_own_colour_counts_as_seen():
    cols = {"bg": _column(["c2", "c3", "c4"]), "dots__color": [None] * 1400 + [_word("#26a69a", 0xFF)] * 99}
    assert dsv.unseen_states(META, cols, ASK) is None


def test_one_marker_per_state_names_the_one_that_never_fired():
    meta = _markers(["Accumulation", "Markup", "Distribution", "Decline"])
    cols = {"m0": _fires(1499, ()), "m1": _fires(1499, (300, 900)), "m2": _fires(1499, (500,)), "m3": _fires(1499, (700,))}
    assert dsv.unseen_states(meta, cols, ASK) == {"unseen": ["Accumulation"], "seen": 3}
    assert dsv.unseen_states(meta, {**cols, "m0": _fires(1499, (200,))}, ASK) is None
    assert dsv.unseen_states(meta, {k: c[:260] for k, c in cols.items()}, ASK) is None


def test_a_marker_the_line_already_says_has_not_fired_is_not_said_twice():
    facts = {**FACTS, "events": [{"key": "m0", "label": "Accumulation", "count": 0, "on": 0, "last": None}],
             "unseen": ["Accumulation"], "seen_states": 3}
    said = dsv.verified_line(facts)
    assert said.count("Accumulation") == 1 and "has not fired" in said and "never showed" not in said


# -------------------------------------------------------------------------------------------- a cancel that re-arms

REARM = _markers(["Correction", "Rally day 1", "Follow-through", "Cancelled"])


def _rearm_cols(cancels, starts, size=1499):
    return {"m0": _fires(size, starts), "m1": _fires(size, ()), "m2": _fires(size, ()), "m3": _fires(size, cancels)}


def test_THE_FINDING_the_first_stage_fires_on_the_bar_after_the_cancel():
    found = dsv.check_rearms(REARM, _rearm_cols(cancels=(400, 900), starts=(100, 401, 901)))
    assert [(f.code, f.key, f.bars) for f in found] == [("state-rearms", "m3", [401, 901])]
    assert found[0].sentence == ("`Correction` fired on the bar after `Cancelled` on 2 of 2 cancels, so a cancelled setup "
                                 "starts again at once")
    assert dsv.member_sentence(found[0]) == found[0].sentence and "—" not in found[0].sentence
    note = dsv.repair_note(FACTS, found)
    assert "has been false on a bar since the cancel" in note and "say in `reply` that it re-arms at once" in note


def test_half_of_the_cancels_is_enough_and_fewer_is_not():
    assert dsv.check_rearms(REARM, _rearm_cols(cancels=(400, 900), starts=(401,)))
    assert dsv.check_rearms(REARM, _rearm_cols(cancels=(400, 700, 900), starts=(401,))) == []
    assert dsv.check_rearms(REARM, _rearm_cols(cancels=(), starts=(401,))) == []


def test_CONTROL_a_gap_of_two_bars_or_more_is_a_new_setup():
    assert dsv.check_rearms(REARM, _rearm_cols(cancels=(400, 900), starts=(402, 905))) == []
    assert dsv.check_rearms(REARM, _rearm_cols(cancels=(400, 900), starts=(400, 900))) == []   # the same bar: not after


def test_a_cancel_on_the_newest_bar_has_no_next_bar_to_judge():
    assert dsv.check_rearms(REARM, _rearm_cols(cancels=(1498,), starts=(100,))) == []


@pytest.mark.parametrize("label", ["Exit", "Stop hit", "Sell", "Take profit"])
def test_an_exit_is_not_a_cancel_the_next_trade_may_start_at_once(label):
    meta = _markers(["Entry", "Breakeven", "Trail", label])
    assert dsv.check_rearms(meta, _rearm_cols(cancels=(400, 900), starts=(401, 901))) == []


@pytest.mark.parametrize("label", ["Cancelled (rally low undercut)", "Setup invalidated", "Failed", "Reset", "Canceled"])
def test_the_words_that_say_a_setup_is_off(label):
    meta = _markers(["Drop reached", "Rally attempt day 1", "Follow-through day", label])
    assert [f.code for f in dsv.check_rearms(meta, _rearm_cols(cancels=(400,), starts=(401,)))] == ["state-rearms"]


def test_the_first_marker_is_never_its_own_cancel():
    meta = _markers(["Failed breakout", "Breakout"])
    assert dsv.check_rearms(meta, {"m0": _fires(500, (100, 101)), "m1": _fires(500, (102,))}) == []


def test_the_javascript_lane_runs_it_and_the_longer_history_decides():
    cols = _rearm_cols(cancels=(100,), starts=(50, 101), size=260)
    bars = [{"t": 20250101 + i, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1.0} for i in range(260)]
    short = dsv.js_checks("", REARM, cols, bars, dsv.Intent(), None, None)
    assert "state-rearms" in [f.code for f in short]
    long_run = dsv.check_rearms(REARM, _rearm_cols(cancels=(400, 900), starts=(401, 901)))
    assert dsv.with_long_rearms(short, long_run)[-1].sentence.count("2 of 2 cancels") == 1   # the longer run's numbers
    assert "state-rearms" not in [f.code for f in dsv.with_long_rearms(short, [])]         # ...and its silence
    assert dsv.with_long_rearms(short, None) == short                                      # no longer run: the year stands


def test_the_code_is_registered_with_its_member_words():
    assert "state-rearms" in dsv.MEMBER_FACTS and dsv.MEMBER_FACTS["state-rearms"] is None
    assert "state-rearms" not in dsv.SILENCE_CODES       # never dropped for want of a longer run


@pytest.mark.parametrize("off", ["0", "false", "off", "no"])
def test_KILL_SWITCH_one_setting_turns_both_off(monkeypatch, off):
    cols = _rearm_cols(cancels=(400, 900), starts=(401, 901))
    assert dsv.check_rearms(REARM, cols) and dsv.unseen_states(META, {"bg": _column(["c2", "c3", "c4"])}, ASK)
    monkeypatch.setenv(dsv.STATE_REACH_ENV, off)
    assert dsv.STATE_REACH_ENV == "DOOR_STATE_REACH"
    assert dsv.check_rearms(REARM, cols) == [] and dsv.unseen_states(META, {"bg": _column(["c2", "c3", "c4"])}, ASK) is None

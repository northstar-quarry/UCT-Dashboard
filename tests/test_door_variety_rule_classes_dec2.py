"""(2026-12-02 variety set) the Create Indicator door: four rule shapes that drew a wrong number under a right sentence.

Found by grading a variety set on prod; each is held as a rule about the SHAPE of a change, never one request:

  1. A BREAKOUT TESTED AGAINST A WINDOW THAT HOLDS ITS OWN BAR. "Close above the 20-bar high" written as
     close > highest(high, 20) never fires (no close is above its own high), and a drawn breakout level that reads the
     window with this bar in it jumps to the breakout bar's own high. ``check_breakout_windows``, HARD.
  2. AN EVENT BUILT AS A STATE (dev V066). "Mark when it turns up from below zero" built as "below zero and higher than
     the bar before": every rising bar, not the turn, though the reply said so. ``check_event_words``, SOFT (the
     trigger is the member's words; the last attempt ships with the door's sentence).
  3. "WITHIN THE LAST N BARS" OVER N + 1 BARS (dev V149). offset 1 of barssince(X, n) <= 5 is the six bars before
     this one, under a reply that said five. ``check_within_windows``, HARD.
  4. A BAR COUNT OF THE WRONG SIGN. barsAgo(close, -3, 10) reads no bar at all (``_refuse_negative_bars_back``), and
     in the script lane bar.past(close, -3) read the bar three AHEAD (the columns hold every bar): ``prelude.js``
     refuses it by name (``script:past-ahead``) and the lane's shape check refuses a literal one. HARD.

Every tree and sentence below is written here by hand in the shape the grading recorded (no prod reply is stored in
this repository). Each rail has its CONTROL. No paid calls: the door test's model is the scripted stub of
``test_p2_truth_server``.
"""
from __future__ import annotations

import json
import pathlib
import shutil
import subprocess

import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl
from tests.test_door_data_catalogue_dec1 import _js, js_model  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, empty_view, env, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ROOT = pathlib.Path(__file__).resolve().parents[1]


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def back(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def neg(x):
    return {"type": "op", "name": "u-", "args": [x]}


def create(outputs, placement="price", name="X", inputs=None):
    out = {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}
    if inputs:
        out["inputs"] = inputs
    return out


def patch(*ops, reply="Built it.", assumptions=()):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": list(assumptions)}


def marker(key):
    return {"op": "set_marker", "output": key, "shape": "arrowUp", "position": "belowBar", "color": "#089981"}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


def one(label, tree, key="sig"):
    return patch(create([{"key": key, "label": label, "tree": tree}]))


# ── 1. a breakout's window holds its own bar ─────────────────────────────────

HH20 = call("highest", S("high"), N(20))
LL10 = call("lowest", S("low"), N(10))
BREAKOUT_GATE = "envelope:breakout-includes-bar"


@pytest.mark.parametrize("tree", [
    op(">", S("close"), HH20),                                   # the finding
    op(">", S("high"), HH20),                                    # a value is never above itself
    op("<", HH20, S("close")),                                   # written the other way round
    call("crossOver", S("close"), HH20),                         # a cross needs close > the window now
    op(">", S("close"), call("donchianUpper", S("high"), S("low"), N(20))),
    op(">", S("volume"), call("highest", S("volume"), N(10))),   # "volume above the highest of the last 10"
    op("&&", op(">", S("volume"), call("sma", S("volume"), N(50))), op(">", S("close"), HH20)),   # inside a chain
])
def test_THE_FINDING_a_break_above_a_window_holding_this_bar_never_fires_and_is_refused(tree):
    got = refused_by(dc.check_breakout_windows, one("Breakout", tree))
    assert got is not None and got.gate == BREAKOUT_GATE, tree
    assert "INCLUDES this bar" in got.detail and "offset 1 of highest(" in got.detail
    assert "never above it" in got.detail


@pytest.mark.parametrize("tree", [
    op("<", S("close"), LL10), call("crossUnder", S("close"), LL10), op(">", LL10, S("low")),
    op("<", S("close"), call("donchianLower", S("high"), S("low"), N(10))),
])
def test_THE_MIRROR_a_break_below_a_window_holding_this_bar_is_refused(tree):
    got = refused_by(dc.check_breakout_windows, one("Breakdown", tree))
    assert got is not None and got.gate == BREAKOUT_GATE and "offset 1 of lowest(" in got.detail


def test_THE_REPAIR_names_the_window_before_this_bar_and_the_at_a_new_high_form():
    got = refused_by(dc.check_breakout_windows, one("Breakout", op(">", S("close"), HH20)))
    assert "close > offset 1 of highest(high, 20)" in got.detail
    assert "high >= highest(high, 20)" in got.detail             # the member's other reading, said, never forced


@pytest.mark.parametrize("tree", [
    op(">", S("close"), back(1, HH20)),                                   # the right form
    op(">", S("close"), call("highest", back(1, S("high")), N(20))),      # the same window, offset inside
    op(">=", S("high"), HH20),                                            # "AT a new 20-bar high": can be true
    op(">=", S("close"), HH20),                                           # a member's choice, never refused
    op("<=", S("low"), LL10),
    op(">", S("high"), back(1, HH20)),                                    # the high through the level before
    op("<", S("close"), HH20),                                            # below the high: can be true
    op(">", S("low"), LL10),                                              # above the low: can be true
    op(">", S("close"), op("*", HH20, N(0.95))),                          # a level under the window: not this rule
    op(">", S("close"), {"type": "tf", "value": "D", "args": [HH20]}),    # the last finished day's window
])
def test_CONTROL_a_window_before_this_bar_or_a_test_that_can_be_true_passes(tree):
    assert refused_by(dc.check_breakout_windows, one("Breakout", tree)) is None, tree


def test_CONTROL_a_value_against_another_values_window_is_not_this_rule():
    # the close against the highest OPEN of 20 bars can be above it (a close above every open)
    assert refused_by(dc.check_breakout_windows, one("x", op(">", S("close"), call("highest", S("open"), N(20))))) is None


# the drawn level

TEST = {"key": "bo", "label": "Breakout", "tree": op(">", S("close"), back(1, HH20))}


def test_THE_FINDING_a_drawn_breakout_level_must_be_the_window_the_test_reads():
    got = refused_by(dc.check_breakout_windows,
                     patch(create([{"key": "lvl", "label": "Breakout level", "tree": HH20}, TEST])))
    assert got is not None and got.gate == BREAKOUT_GATE
    assert "jumps to that bar's own high" in got.detail and "Draw the level the test reads: offset 1 of highest(high, 20)" in got.detail


@pytest.mark.parametrize("label", ["Base high", "Resistance", "Pivot", "Buy point", "20-bar breakout line"])
def test_THE_FINDING_each_word_that_calls_a_line_the_breakouts_level_is_held(label):
    got = refused_by(dc.check_breakout_windows, patch(create([{"key": "lvl", "label": label, "tree": HH20}, TEST])))
    assert got is not None and got.gate == BREAKOUT_GATE, label


def test_THE_MIRROR_a_drawn_support_line_against_a_breakdown_test():
    t = {"key": "bd", "label": "Breakdown", "tree": op("<", S("close"), back(1, LL10))}
    got = refused_by(dc.check_breakout_windows, patch(create([{"key": "s", "label": "Support", "tree": LL10}, t])))
    assert got is not None and "offset 1 of lowest(low, 10)" in got.detail


@pytest.mark.parametrize("outputs", [
    [{"key": "lvl", "label": "Breakout level", "tree": back(1, HH20)}, TEST],           # the same window: right
    [{"key": "up", "label": "Donchian upper", "tree": HH20}, TEST],                    # a channel, not the level
    [{"key": "hi", "label": "20-day high", "tree": HH20}, TEST],                       # named as the high it is
    [{"key": "lvl", "label": "Breakout level", "tree": call("highest", S("high"), N(50))}, TEST],  # another window
    [{"key": "lvl", "label": "Resistance", "tree": HH20}],                             # no breakout tested
])
def test_CONTROL_a_line_that_is_the_tested_level_or_not_called_it_passes(outputs):
    assert refused_by(dc.check_breakout_windows, patch(create(outputs))) is None


def test_THE_GATE_breakout_is_hard_never_softened_on_the_last_attempt():
    assert BREAKOUT_GATE in dc.GUARD_REFUSALS and BREAKOUT_GATE not in dc.SOFT_GATES
    with pytest.raises(dc._Refused):
        dc.fail_soft(one("Breakout", op(">", S("close"), HH20)), dc.check_breakout_windows, final=True, softened=[])


# ── 2. an event asked for, a state built (V066) ──────────────────────────────

V066 = "mark when it turns up from below zero"
COPPOCK = call("wma", op("+", call("roc", S("close"), N(14)), call("roc", S("close"), N(11))), N(10))
STATE = op("&&", op("<", COPPOCK, N(0)), op(">", COPPOCK, back(1, COPPOCK)))
TURN = op("&&", STATE, op("<=", back(1, COPPOCK), back(2, COPPOCK)))
EVENT_GATE = "envelope:event-as-state"


def turn_patch(tree, label="Turns up below zero", key="turnUp", marked=True, reply="Marked."):
    ops = [{"op": "add_output", "key": key, "label": label, "tree": tree}] + ([marker(key)] if marked else [])
    return patch(*ops, reply=reply)


def test_THE_FINDING_V066_every_rising_bar_below_zero_is_not_the_turn():
    said = ("I added a yes/no output that is true on every week the Coppock is below zero and higher than the week "
            "before, shown as an arrow.")
    got = refused_by(dc.check_event_words, turn_patch(STATE, reply=said), V066)
    assert got is not None and got.gate == EVENT_GATE
    assert "X && !(offset 1 of X)" in got.detail and "does not make it the event" in got.detail


def test_THE_PROBE_a_transition_never_holds_on_two_bars_in_a_row_and_a_state_does():
    assert dc.holds_on_two_bars_in_a_row(STATE) is True
    assert dc.holds_on_two_bars_in_a_row(TURN) is False
    assert dc.holds_on_two_bars_in_a_row(call("crossOver", S("close"), call("sma", S("close"), N(20)))) is False
    assert dc.holds_on_two_bars_in_a_row(call("barssince", {"type": "sym", "value": "SPY", "args": [S("close")]},
                                              N(5))) is None      # a tree the probe cannot read is not held


def test_THE_PROBE_a_state_of_no_shape_read_here_is_read_by_its_runs():
    # (re-review U1 kept the probe as the fallback) one comparison, "rising", is no && of a level: only its runs say
    rising = op(">", COPPOCK, back(1, COPPOCK))
    assert not dc._is_state_by_shape(rising) and dc.reads_as_state(rising) is True
    assert refused_by(dc.check_event_words, turn_patch(rising, label="Starts rising"),
                      "mark when the coppock starts rising").gate == EVENT_GATE


@pytest.mark.parametrize("message, tree", [
    (V066, TURN),
    ("arrow when price crosses above the 50 sma", call("crossOver", S("close"), call("sma", S("close"), N(50)))),
    ("mark when the rsi starts rising", op("&&", op(">", call("rsi", S("close"), N(14)), back(1, call("rsi", S("close"), N(14)))),
                                         op("<=", back(1, call("rsi", S("close"), N(14))), back(2, call("rsi", S("close"), N(14)))))),
])
def test_CONTROL_the_transition_passes(message, tree):
    assert refused_by(dc.check_event_words, turn_patch(tree), message) is None


@pytest.mark.parametrize("message", [
    "arrow when price crosses above the 50 sma",
    "mark when macd flips positive",
    "signal when the 10 ema starts rising",
    "dot when momentum turns down",
])
def test_THE_FINDING_each_event_word_holds_a_marked_state(message):
    state = op(">", S("close"), call("sma", S("close"), N(50)))
    assert refused_by(dc.check_event_words, turn_patch(state, label="Signal"), message).gate == EVENT_GATE


@pytest.mark.parametrize("message", [
    "mark every bar while it is rising below zero",            # every bar asked for, in the same clause
    "mark the bars where it is below zero and rising",         # no event word at all
    "turn the line green when it is above zero",               # a colour, never an event word here
    "anchored vwap that restarts every monday",                # restarts is not "starts rising"
    "flip the colours of the arrows",                          # flip as a request, not an event
    "show an arrow while price stays above the sma after it crosses",   # stays: the state, asked for
])
def test_CONTROL_words_that_ask_for_a_state_or_name_no_event_hold_nothing(message):
    assert refused_by(dc.check_event_words, turn_patch(STATE), message) is None
    assert dc.event_clauses(message) == [] or "stays" in message


def test_CONTROL_an_unmarked_helper_with_its_own_name_is_not_held():
    # a hidden yes/no the build uses elsewhere, neither marked nor named for the event
    assert refused_by(dc.check_event_words, turn_patch(STATE, label="Below zero rising", key="helper",
                                                       marked=False), V066) is None


def test_CONTROL_only_the_event_clause_is_read():
    # "colour it green while rising" is a state clause; the arrow's clause asks for the turn
    msg = "colour it green while rising, and put an arrow when it turns up"
    assert dc.event_clauses(msg) == ["put an arrow when it turns up"]
    assert refused_by(dc.check_event_words, turn_patch(STATE), msg).gate == EVENT_GATE


def test_THE_GATE_is_soft_the_last_attempt_ships_with_the_doors_sentence():
    assert EVENT_GATE in dc.SOFT_GATES
    softened = []
    out = dc.fail_soft(turn_patch(STATE), dc.check_event_words, V066, final=True, softened=softened)
    assert softened == [EVENT_GATE]
    assert out["ops"] == turn_patch(STATE)["ops"]
    assert "not only the bar it turns, crosses or flips" in out["reply"]
    with pytest.raises(dc._Refused):                            # every attempt before the last is refused
        dc.fail_soft(turn_patch(STATE), dc.check_event_words, V066, final=False)


# ── review of 2026-12-02: class 2 over-reached (H1, H2, M1, M2) ──────────────

MACD = op("-", call("ema", S("close"), N(12)), call("ema", S("close"), N(26)))
SIGNAL = call("ema", MACD, N(9))
UP = op(">", S("close"), call("sma", S("close"), N(20)))


@pytest.mark.parametrize("message, tree", [
    # H1: a cross up followed by a cross down is true on two bars in a row; it is still every cross, each a transition
    ("every time MACD crosses its signal", op("||", call("crossOver", MACD, SIGNAL), call("crossUnder", MACD, SIGNAL))),
    # H1: the bar the trend flips, either way
    ("mark when the trend flips", op("!=", UP, back(1, UP))),
    # the same, where flips come on bars in a row most of the time (the bar's direction): read by shape, not by runs
    ("mark when the candle flips", op("!=", op(">", S("close"), S("open")), back(1, op(">", S("close"), S("open"))))),
    ("every time the close crosses the open", op("||", call("crossOver", S("close"), S("open")),
                                                call("crossUnder", S("close"), S("open")))),
    # a transition of no shape read here (MACD minus its signal changes sign): by its runs, the odd pair allowed
    ("mark when macd crosses its signal", op("<", op("*", op("-", MACD, SIGNAL), back(1, op("-", MACD, SIGNAL))), N(0))),
])
def test_REVIEW_H1_a_two_way_event_is_a_transition_not_a_state(message, tree):
    assert dc.reads_as_state(tree) is False
    assert refused_by(dc.check_event_words, turn_patch(tree, label="Signal"), message) is None


def test_REVIEW_H1_an_or_with_one_state_branch_is_a_state():
    tree = op("||", call("crossOver", MACD, SIGNAL), op(">", MACD, SIGNAL))
    assert dc.reads_as_state(tree) is True
    assert refused_by(dc.check_event_words, turn_patch(tree, label="Signal"), "mark when macd crosses").gate == EVENT_GATE


def two_outputs(first, second, marked=("a", "b")):
    ops = [create([dict(first, key="a"), dict(second, key="b")])] + [marker(k) for k in marked]
    return patch(*ops)


def test_REVIEW_H2_a_marked_state_the_event_clause_does_not_name_is_not_held():
    # "RSI above 70" beside a cross clause: the clause names the cross, not the overbought dots
    rsi = call("rsi", S("close"), N(14))
    env_ = two_outputs({"label": "RSI cross 50", "tree": call("crossOver", rsi, N(50))},
                       {"label": "RSI above 70", "tree": op(">", rsi, N(70))})
    assert refused_by(dc.check_event_words, env_, "arrow when rsi crosses 50, dots when rsi is above 70") is None
    # the cross named for the event, built as a state, is still held
    env_ = two_outputs({"label": "RSI cross 50", "tree": op(">", rsi, N(50))},
                       {"label": "RSI above 70", "tree": op(">", rsi, N(70))})
    assert refused_by(dc.check_event_words, env_, "arrow when rsi crosses 50").gate == EVENT_GATE


def test_REVIEW_H2_an_unmarked_helper_the_event_clause_happens_to_say_is_not_held():
    # "trend" is the helper the marked cross reads; the clause says the word, and the helper is still no event output
    env_ = patch(create([{"key": "trend", "label": "Trend", "tree": UP, "hidden": True},
                         {"key": "sig", "label": "Signal", "tree": call("crossOver", S("close"), call("sma", S("close"), N(20)))}]),
                 marker("sig"))
    assert refused_by(dc.check_event_words, env_, "mark when price crosses above the trend") is None


def test_REVIEW_H2_a_method_named_for_an_event_is_no_ask_for_its_bar():
    # the capability sweep's "triple ema crossover system ... buy when all stacked": a stacked state, asked for as one
    assert dc.event_clauses("triple ema crossover system 5 13 34 with buy when all stacked") == []
    assert dc.event_clauses("a macd crossover strategy") == []
    assert dc.event_clauses("mark the crossover") == ["mark the crossover"]

def test_REVIEW_H2_a_checked_library_output_is_never_held():
    from api.services import named_indicators as ni
    pp = ni.entry("pocket_pivot")["outputs"][0]["tree"]
    env_ = turn_patch(pp, label="Pocket pivot", key="pocket_pivot")
    assert refused_by(dc.check_event_words, env_, "mark pocket pivots, and mark when price crosses the 50 sma") is None


@pytest.mark.parametrize("message", [
    "Return positive",                                        # re-TURN
    "mark high turnover days",                                # TURN-over
    "anchored vwap that restarts each session",               # re-START
    "RSI crossed above 50 in the last 5 bars",                # a past event in a window: a state
    "price turned up within the last 10 bars",
    "mark where the 50 crossed the 200 since the open",
    "shade golden cross periods",                             # the stretch: a state
    "colour the crossover zones",
    "make the dots flip to red when rsi drops",               # a colour wish
])
def test_REVIEW_H2_words_that_are_not_an_event_ask_hold_nothing(message):
    assert dc.event_clauses(message) == []
    assert refused_by(dc.check_event_words, turn_patch(STATE, label="Signal"), message) is None


def test_REVIEW_H2_an_output_label_names_an_event_by_whole_words_only():
    assert dc._EVENT_LABEL.search("Return positive") is None
    assert dc._EVENT_LABEL.search("Turnover") is None and dc._EVENT_LABEL.search("Restart") is None
    assert dc._EVENT_LABEL.search("MACD cross") and dc._EVENT_LABEL.search("Turns up")
    # a camelCase key is read word by word
    assert dc._event_rows(turn_patch(STATE, label=None, key="turnUp"))[0][2] == "turn Up"


def test_REVIEW_M1_another_timeframe_is_not_probed():
    weekly = {"type": "tf", "value": "W", "args": [call("crossOver", S("close"), call("sma", S("close"), N(10)))]}
    assert dc.reads_as_state(op("!=", weekly, N(0))) is None
    assert refused_by(dc.check_event_words, turn_patch(op("!=", weekly, N(0))), "mark when the weekly crosses") is None


def test_REVIEW_M2_a_setting_and_a_sibling_output_are_read_before_probing():
    above = op(">", S("close"), call("sma", S("close"), S("len")))
    env_ = patch(create([{"key": "sig", "label": "Signal", "tree": above}],
                        inputs=[{"key": "len", "default": 20, "label": "Length"}]), marker("sig"))
    assert refused_by(dc.check_event_words, env_, "mark when price crosses the sma").gate == EVENT_GATE
    env_ = patch(create([{"key": "trend", "label": "Trend", "tree": UP, "hidden": True},
                         {"key": "sig", "label": "Signal", "tree": op("&&", S("trend"), N(1))}]), marker("sig"))
    assert refused_by(dc.check_event_words, env_, "mark when price crosses the sma").gate == EVENT_GATE


# ── 3. "within the last N bars" (V149) ───────────────────────────────────────

V149 = ("add an alert when price closes back inside the 1 sd band after being outside the 2 sd band within the last "
        "5 bars")
OUTSIDE = op(">", S("close"), op("+", call("sma", S("close"), N(20)), op("*", N(2), call("stdev", S("close"), N(20)))))
SINCE = call("barssince", OUTSIDE, N(300))
HOURLY = {"sym": "SPY", "tf": "60"}
WITHIN_GATE = "envelope:within-off-by-one"


def within(tree, inputs=None, reply="Built the alert."):
    return patch(create([{"key": "alert", "label": "Back inside", "tree": tree}], inputs=inputs), reply=reply)


def test_THE_FINDING_V149_the_bar_before_and_five_more_is_six_bars():
    got = refused_by(dc.check_within_windows, within(op("<=", back(1, SINCE), N(5))), V149, HOURLY)
    assert got is not None and got.gate == WITHIN_GATE
    assert "spans 6 bars (the 6 bars before this one), and the request says 5" in got.detail
    assert "offset 1 of barssince(X, n) < 5" in got.detail and "barssince(X, n) < 5" in got.detail


@pytest.mark.parametrize("tree", [
    op("<=", SINCE, N(5)),                         # this bar and the 5 before: 6
    op(">=", N(5), back(1, SINCE)),                # written the other way round
    op("<=", call("barssince", back(1, OUTSIDE), N(300)), N(5)),   # the offset inside the condition
    op(">", SINCE, N(5)),                          # "none in the last 5" over 6
])
def test_THE_FINDING_each_spelling_of_one_bar_too_many_is_refused(tree):
    assert refused_by(dc.check_within_windows, within(tree), V149, HOURLY).gate == WITHIN_GATE


@pytest.mark.parametrize("tree", [
    op("<", back(1, SINCE), N(5)),                 # the 5 bars before this one
    op("<", SINCE, N(5)),                          # this bar and the 4 before
    op("<=", SINCE, N(4)),                         # the same window, written with <=
    op(">=", SINCE, N(5)),                         # none in the last 5
    op("<=", SINCE, N(10)),                        # a number the words do not say: not tied to them
])
def test_CONTROL_a_window_of_the_number_said_passes(tree):
    assert refused_by(dc.check_within_windows, within(tree), V149, HOURLY) is None


def test_THE_WORDS_number_words_count_and_a_unit_that_is_not_the_charts_bars_does_not():
    six = within(op("<=", back(1, SINCE), N(5)))
    assert refused_by(dc.check_within_windows, six, "alert after a close outside within the last five bars", HOURLY)
    # 5 DAYS on an hourly chart is not 5 bars: not held by this rule
    assert refused_by(dc.check_within_windows, six, "within the last 5 days", HOURLY) is None
    # but 5 days on a daily chart is
    assert refused_by(dc.check_within_windows, six, "within the last 5 days", {"tf": "D"}) is not None
    # a member who said 6 bars gets 6
    assert refused_by(dc.check_within_windows, six, "within the last 6 bars", HOURLY) is None


def test_THE_SETTING_a_window_number_held_by_a_setting_is_read_at_its_default():
    tree = op("<=", back(1, SINCE), S("win"))
    got = refused_by(dc.check_within_windows, within(tree, inputs=[{"key": "win", "default": 5, "label": "Window"}]),
                     V149, HOURLY)
    assert got is not None and got.gate == WITHIN_GATE
    assert refused_by(dc.check_within_windows, within(op("<", back(1, SINCE), S("win")),
                                                      inputs=[{"key": "win", "default": 5}]), V149, HOURLY) is None


def test_THE_GATE_within_is_hard_never_softened_on_the_last_attempt():
    assert WITHIN_GATE in dc.GUARD_REFUSALS and WITHIN_GATE not in dc.SOFT_GATES
    with pytest.raises(dc._Refused):
        dc.fail_soft(within(op("<=", back(1, SINCE), N(5))), dc.check_within_windows, V149, HOURLY, final=True,
                     softened=[])


# ── review of 2026-12-02: class 3 over-reached (H3) ──────────────────────────

def hikkake_patch(reply="Built the Hikkake."):
    from api.services import named_indicators as ni
    e = ni.entry("hikkake_pattern")
    return patch(create([{"key": o["key"], "label": o.get("label") or o["key"], "tree": o["tree"]}
                         for o in e["outputs"]]), reply=reply)


def test_REVIEW_H3_a_checked_library_recipe_is_not_held():
    # Hikkake is barssince(setup, 4) <= 3, "confirmed within three periods": the checked recipe, never refused
    assert refused_by(dc.check_within_windows, hikkake_patch(), "Hikkake, confirmed within three bars", CHART) is None
    assert refused_by(dc.check_within_windows, hikkake_patch(reply="It fires within 3 bars of the setup."),
                      "add the hikkake pattern", CHART) is None


def test_REVIEW_H3_only_the_members_words_are_the_trigger():
    replied = within(op("<=", back(1, SINCE), N(5)), reply="It fires when the close was outside within the previous 5 bars.")
    assert refused_by(dc.check_within_windows, replied, "alert when it comes back inside", HOURLY) is None
    said = patch(create([{"key": "alert", "label": "Back inside", "tree": op("<=", back(1, SINCE), N(5))}]),
                 assumptions=["Outside within the last 5 bars."])
    assert refused_by(dc.check_within_windows, said, "alert when it comes back inside", HOURLY) is None


@pytest.mark.parametrize("message", [
    "alert when it was outside no more than 5 bars ago",
    "alert when it was outside at most 5 bars ago",
    "alert when it was outside up to 5 bars ago",
    "alert when it was outside within 5 bars ago",
])
def test_REVIEW_H3_a_bound_on_how_long_ago_is_the_members_own_count(message):
    assert refused_by(dc.check_within_windows, within(op("<=", SINCE, N(5))), message, HOURLY) is None


def test_REVIEW_H3_the_span_is_compared_so_the_number_plus_one_escape_is_closed():
    got = refused_by(dc.check_within_windows, within(op("<", back(1, SINCE), N(6))), V149, HOURLY)
    assert got is not None and got.gate == WITHIN_GATE and "spans 6 bars" in got.detail
    assert refused_by(dc.check_within_windows, within(op("<", SINCE, N(6))), V149, HOURLY).gate == WITHIN_GATE


# ── 4. a bar count of the wrong sign ─────────────────────────────────────────

@pytest.mark.parametrize("count", [N(-3), neg(N(3)), neg(S("n")), neg(call("barssince", OUTSIDE, N(50)))])
def test_THE_FINDING_a_bars_ago_count_below_zero_reads_no_bar_and_is_refused(count):
    got = refused_by(dc._refuse_negative_bars_back, [("ops[0].tree", call("barsAgo", S("close"), count, N(10)))])
    assert got is not None and got.gate == "envelope:bars-back-sign"
    assert "never negative" in got.detail and "bars ago\" is barsAgo(x, " in got.detail


@pytest.mark.parametrize("count", [N(3), N(0), call("barssince", OUTSIDE, N(9)), neg(N(-3)), S("n")])
def test_CONTROL_a_count_back_of_zero_or_more_passes(count):
    assert refused_by(dc._refuse_negative_bars_back, [("t", call("barsAgo", S("close"), count, N(10)))]) is None


def test_CONTROL_the_bars_back_comparison_rule_still_holds():
    got = refused_by(dc._refuse_negative_bars_back, [("t", op(">=", call("lowestbars", S("low"), N(50)), N(-3)))])
    assert got is not None and "`lowestbars` is compared with a negative number" in got.detail


SCRIPT = """indicator({
  name: 'Past', pane: 'own', inputs: {}, data: [],
  outputs: { p: { type: 'line', label: 'P', color: '#2962ff' } },
  compute(bar) { return { p: bar.past('close', K) } },
})"""


def test_THE_SHAPE_a_literal_count_ahead_is_refused_before_the_sandbox():
    problem = js.shape_problem(SCRIPT.replace("K", "-3"))
    assert problem and "counts 3 bars AHEAD" in problem and "bar.past(source, 3)" in problem
    assert js.shape_problem(SCRIPT.replace("K", "3")) is None
    assert js.shape_problem(SCRIPT.replace("K", "1")) is None


_NODE_RUN = r"""
const vm = require('vm'); const fs = require('fs');
const [prelude, source, payload] = JSON.parse(fs.readFileSync(0, 'utf8'));
const ctx = vm.createContext({});
try {
  vm.runInContext(prelude, ctx); vm.runInContext(source, ctx);
  process.stdout.write(JSON.stringify({ ok: true, out: JSON.parse(vm.runInContext('__run(' + payload + ')', ctx)) }));
} catch (e) { process.stdout.write(JSON.stringify({ ok: false, message: String(e && e.message) })); }
"""
BARS = [[10 + i, 11 + i, 9 + i, 10 + i, 1000, 1_600_000_000_000 + i * 86_400_000] for i in range(12)]


def run_prelude(source):
    """The chart's own prelude (``prelude.js``, read verbatim) run in node's vm, as the sandbox runs it."""
    if shutil.which("node") is None:
        pytest.skip("node is not on this host")
    payload = json.dumps({"bars": BARS, "inputs": {}, "caps": ssl.drawing_caps(), "data": {}})
    done = subprocess.run(["node", "-e", _NODE_RUN], input=json.dumps([ssl.prelude(), source, payload]),
                          capture_output=True, text=True, encoding="utf-8", timeout=60)
    return json.loads(done.stdout)


def test_THE_RUNTIME_a_count_ahead_is_refused_by_name_and_a_count_back_reads_back():
    ahead = run_prelude(SCRIPT.replace("K", "-3"))
    assert ahead["ok"] is False and ahead["message"].startswith("UCT-REFUSED[script:past-ahead]")
    assert ssl.prelude_refusal("Error: " + ahead["message"])[0] == "script:past-ahead"
    behind = run_prelude(SCRIPT.replace("K", "3"))
    assert behind["ok"] is True and behind["out"]["columns"]["p"][:5] == [None, None, None, 10, 11]


def test_THE_RUNTIME_a_count_worked_out_below_zero_is_refused_where_the_shape_check_cannot_see_it():
    computed = SCRIPT.replace("K", "2 - 5")
    assert js.shape_problem(computed) is None                   # no literal to read
    got = run_prelude(computed)
    assert got["ok"] is False and "script:past-ahead" in got["message"]


def test_THE_RUNTIME_on_the_server_lane_too():
    pytest.importorskip("quickjs")
    with pytest.raises(ssl.ScriptRefused) as exc:
        ssl.run(SCRIPT.replace("K", "-3"), [{"o": b[0], "h": b[1], "l": b[2], "c": b[3], "v": b[4], "t": b[5] // 1000}
                                            for b in BARS])
    assert exc.value.guard == "script:past-ahead"


def test_THE_CODE_is_on_the_closed_refusal_vocabulary():
    codes = json.loads((ROOT / "app/src/components/chart/supportLoop/refusalCodes.json").read_text(encoding="utf-8"))
    flat = json.dumps(codes)
    assert '"script:past-ahead"' in flat


# ── review of 2026-12-02: L1, L2, and the script lane's breakout (M2) ────────

def test_REVIEW_L1_a_tree_the_printer_refuses_is_read_as_a_formula_never_raw_json():
    said = dc._formula_said({"type": "call", "name": "notAFunction", "args": [back(1, S("close")), N(3)]})
    assert "{" not in said and "notAFunction" in said and "close[1]" in said


def test_REVIEW_L2_a_count_of_minus_zero_is_this_bar():
    assert refused_by(dc._refuse_negative_bars_back, [("t", call("barsAgo", S("close"), neg(N(0)), N(10)))]) is None


@pytest.mark.parametrize("line", [
    "// bar.past('close', -3) would read ahead",
    "/* bar.past('close', -3) */",
    "const note = \"bar.past('close', -3)\"",
])
def test_REVIEW_L2_a_count_ahead_in_a_comment_or_a_string_is_no_read(line):
    assert js.shape_problem(SCRIPT.replace("K", "1").replace("compute(bar)", line + "\n  compute(bar)")) is None


BREAK_SCRIPT = """indicator({
  name: 'Break', pane: 'price', inputs: {}, data: [],
  outputs: { b: { type: 'line', label: 'B', color: '#2962ff' } },
  compute(bar) { return { b: TEST ? 1 : 0 } },
})"""


@pytest.mark.parametrize("test", [
    "bar.close > bar.ta.highest('high', 20)",
    "bar.high > bar.ta.highest('high', 20)",
    "bar.volume > bar.ta.highest('volume', 10)",
    "bar.close < bar.ta.lowest('low', 20)",
])
def test_REVIEW_M2_the_script_lane_refuses_a_break_against_a_window_holding_this_bar(test):
    problem = js.shape_problem(BREAK_SCRIPT.replace("TEST", test))
    assert problem and "INCLUDES this bar" in problem and "bar.past('lvl', 1)" in problem


@pytest.mark.parametrize("test", [
    "bar.close >= bar.ta.highest('high', 20)",                # AT a new high: can be true
    "bar.close > bar.past('hi20', 1)",                        # the window before this bar
    "bar.close > bar.ta.highest('open', 20)",                 # a close can be above the highest open
    "bar.close > bar.ta.lowest('low', 20)",                   # above a low: no break
])
def test_REVIEW_M2_CONTROL_the_script_lanes_window_before_or_a_test_that_can_be_true_passes(test):
    assert js.shape_problem(BREAK_SCRIPT.replace("TEST", test)) is None


def test_REVIEW_M2_the_script_lanes_contract_says_the_breakout_rule():
    text = (ROOT / "api/data/script_lane_contract.md").read_text(encoding="utf-8")
    assert "bar.past('hi20', 1)" in text and "can never be true" in text


# ── re-review of 2026-12-02: three narrow over-reaches (N1, N2, N3) and a rare state (U1) ──

CROSS20 = call("crossOver", S("close"), call("sma", S("close"), N(20)))


@pytest.mark.parametrize("message, n", [
    ("up over the last 2 days and it crossed the 20 SMA within the last 3 bars", 3),
    ("crossed within the last 10 bars, and closed higher in the last 9 days", 10),
])
def test_REREVIEW_N1_a_span_the_member_said_is_that_window_not_another_plus_one(message, n):
    # two counts said, one of them one less than the other: the build of the larger one is right
    assert dc.within_counts_said([message], CHART) == {n - 1, n}
    right = within(op("<", call("barssince", CROSS20, N(50)), N(n)))
    assert refused_by(dc.check_within_windows, right, message, CHART) is None
    # CONTROL: one bar too many over the larger count is still refused
    wrong = within(op("<=", call("barssince", CROSS20, N(50)), N(n)))
    assert refused_by(dc.check_within_windows, wrong, message, CHART).gate == WITHIN_GATE


@pytest.mark.parametrize("test", [
    "bar.close > bar.ta.highest('high', 20) * 0.9",
    "bar.close > bar.ta.highest('high', 20) - 2 * bar.ta.atr(14)",
    "bar.close > bar.ta.highest('high', 20) - 0.5",
    "bar.close > bar.ta.highest('high', 20) / 1.02",
    "1 + bar.close > bar.ta.highest('high', 20)",
])
def test_REREVIEW_N2_a_level_scaled_off_the_window_can_be_crossed_and_passes(test):
    assert js.shape_problem(BREAK_SCRIPT.replace("TEST", test)) is None


@pytest.mark.parametrize("test", [
    "bar.close > bar.ta.highest('high', 20) && bar.volume > 0",
    "(bar.close > bar.ta.highest('high', 20))",
])
def test_REREVIEW_N2_CONTROL_the_bare_window_beside_other_code_is_still_refused(test):
    assert "INCLUDES this bar" in (js.shape_problem(BREAK_SCRIPT.replace("TEST", test)) or "")


@pytest.mark.parametrize("test", [
    "bar.close > bar.past(bar.ta.highest('high', 20), 1)",
    "bar.close > bar.past(bar.close, 1)",
    "bar.close > bar.past(bar.close + bar.open, 1)",
])
def test_REREVIEW_N2_bar_past_of_a_value_worked_out_now_is_refused_with_the_bar_set_repair(test):
    problem = js.shape_problem(BREAK_SCRIPT.replace("TEST", test))
    assert problem and "by its NAME" in problem and "bar.set('lvl'," in problem


@pytest.mark.parametrize("test", [
    "bar.close > bar.past('hi20', 1)",
    "bar.close > bar.past(close, 1)",
    "bar.close > bar.past(bar.input.src, 2)",
    "bar.close > 1 // bar.past(bar.ta.highest('high', 20), 1)",
])
def test_REREVIEW_N2_CONTROL_bar_past_of_a_series_name_passes(test):
    assert js.shape_problem(BREAK_SCRIPT.replace("TEST", test)) is None


def test_REREVIEW_N2_the_contract_says_bar_past_reads_a_name():
    text = (ROOT / "api/data/script_lane_contract.md").read_text(encoding="utf-8")
    assert "`bar.past` reads a series by its NAME" in text


def _one_back(node):
    """``node`` with every read one bar back (an offset per price read, deeper offsets one more)."""
    if node.get("type") == "series":
        return back(1, node)
    if node.get("type") == "offset":
        return dict(node, value=node["value"] + 1)
    return dict(node, args=[_one_back(a) for a in node.get("args") or []]) if node.get("args") else node


@pytest.mark.parametrize("tree", [
    op(">", S("close"), call("ema", S("close"), N(3))),
    op(">", S("close"), call("ema", S("close"), N(5))),
    op(">", S("close"), call("ema", S("close"), N(8))),
    op(">", S("close"), call("sma", S("close"), N(10))),
    op(">", S("close"), call("sma", S("close"), N(20))),
    op(">", S("close"), back(1, S("close"))),
])
def test_REREVIEW_N3_a_flip_written_with_every_read_one_bar_back_is_a_transition(tree):
    flip = op("!=", tree, _one_back(tree))
    assert dc._is_flip(flip) and dc._is_flip(op("!=", _one_back(tree), tree))
    assert dc.reads_as_state(flip) is False
    assert refused_by(dc.check_event_words, turn_patch(flip, label="Flip"), "mark when it flips") is None


def test_REREVIEW_N3_CONTROL_a_side_with_a_read_left_on_this_bar_is_no_flip():
    above = op(">", S("close"), call("ema", S("close"), N(3)))
    half = op(">", back(1, S("close")), call("ema", S("close"), N(3)))       # the average was NOT put back
    assert not dc._is_flip(op("!=", above, half))
    assert not dc._is_flip(op("!=", above, above))                            # never true: no flip


RSI = call("rsi", S("close"), N(14))


@pytest.mark.parametrize("message, tree", [
    ("mark when rsi turns up from below 30", op("&&", op("<", RSI, N(30)), op(">", RSI, back(1, RSI)))),
    ("mark when it turns up below the 20 sma",
     op("&&", op(">", S("close"), back(1, S("close"))), op("<", S("close"), call("sma", S("close"), N(20))))),
])
def test_REREVIEW_U1_a_rare_state_is_still_a_state(message, tree):
    assert dc.reads_as_state(tree) is True
    assert refused_by(dc.check_event_words, turn_patch(tree), message).gate == EVENT_GATE


@pytest.mark.parametrize("tree", [
    # the turn: rising now and not rising the bar before (a read of earlier bars only)
    op("&&", op("&&", op("<", RSI, N(30)), op(">", RSI, back(1, RSI))), op("<=", back(1, RSI), back(2, RSI))),
    # a crossing beside a level
    op("&&", CROSS20, op(">", S("volume"), call("sma", S("volume"), N(50)))),
    # X && !(X a bar back)
    op("&&", op("<", RSI, N(30)), op("!", back(1, op("<", RSI, N(30))))),
    # a break of the window held a bar back, beside a level
    op("&&", op(">", S("close"), back(1, call("highest", S("high"), N(20)))),
       op(">", S("volume"), call("sma", S("volume"), N(50)))),
])
def test_REREVIEW_U1_CONTROL_a_conjunct_that_pins_the_change_is_no_state_by_shape(tree):
    assert not dc._is_state_by_shape(tree)
    assert dc.reads_as_state(tree) is not True

# ── at the door ───────────────────────────────────────────────────────────────

CHART = {"sym": "AAPL", "tf": "D"}


def test_AT_THE_DOOR_a_breakout_against_its_own_bar_is_repaired_to_the_window_before(conv, clean_env, model):
    first = env(0, [create([{"key": "bo", "label": "Breakout", "tree": op(">", S("close"), HH20)}])],
                reply="Marks a close above the 20-bar high.")
    second = env(0, [create([{"key": "bo", "label": "Breakout", "tree": op(">", S("close"), back(1, HH20))}])],
                 reply="Marks a close above the high of the 20 bars before.")
    client = model([emits(first), emits(second)])
    r = conv.converse("mark a close above the 20 bar high", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, r
    assert r["usage"]["repair_gate"] == BREAKOUT_GATE


def test_AT_THE_DOOR_a_breakout_against_its_own_bar_twice_builds_nothing(conv, clean_env, model):
    bad = env(0, [create([{"key": "bo", "label": "Breakout", "tree": op(">", S("close"), HH20)}])],
              reply="Marks a close above the 20-bar high.")
    model([emits(bad), emits(bad)])
    r = conv.converse("mark a close above the 20 bar high", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is False and r.get("gate") == BREAKOUT_GATE, r


# ── follow-up review of #3799: bar.past's names, and a window kept in a const ──

@pytest.mark.parametrize("test", [
    "bar.close > bar.past(bar.input['src'], 1)",
    'bar.close > bar.past(bar.input["src"], 2)',
    "bar.close > bar.past(bar.close > bar.open ? 'high' : 'low', 1)",
])
def test_FOLLOWUP_bar_past_of_a_setting_in_brackets_or_an_either_or_of_names_passes(test):
    """Before: each was refused as "a value worked out on THIS bar". Each names a series."""
    assert js.shape_problem(BREAK_SCRIPT.replace("TEST", test)) is None


@pytest.mark.parametrize("test", [
    "bar.close > bar.past(bar.input['src'] + 1, 1)",
    "bar.close > bar.past(bar.close > bar.open ? bar.high : 'low', 1)",
    "bar.close > bar.past(bar.close > bar.open ? bar.high : bar.low, 1)",
])
def test_FOLLOWUP_CONTROL_bar_past_of_a_sum_or_an_either_or_of_values_is_still_refused(test):
    problem = js.shape_problem(BREAK_SCRIPT.replace("TEST", test))
    assert problem and "by its NAME" in problem


CONST_BREAK = """indicator({
  name: 'Break', pane: 'price', inputs: {}, data: [],
  outputs: { b: { type: 'line', label: 'B', color: '#2962ff' } },
  compute(bar) {
    const hh = WINDOW
    if (TEST) return { b: 1 }
    return { b: 0 }
  },
})"""


@pytest.mark.parametrize("window, test", [
    ("bar.ta.highest('high', 20)", "bar.close > hh"),
    ("bar.ta.highest('high', 20);", "bar.high > hh && bar.volume > 0"),
    ("bar.ta.lowest('low', 10)", "bar.close < hh"),
])
def test_FOLLOWUP_a_window_kept_in_a_const_is_read_as_the_call(window, test):
    """Before: a window stored first in a const was not read (only the literal comparison was)."""
    problem = js.shape_problem(CONST_BREAK.replace("WINDOW", window).replace("TEST", test))
    assert problem and "INCLUDES this bar" in problem and "`hh` is `bar.ta." in problem


@pytest.mark.parametrize("window, test", [
    ("bar.ta.highest('high', 20) * 0.98", "bar.close > hh"),      # a level below the window: can be crossed
    ("bar.ta.highest('high', 20)", "bar.close >= hh"),             # AT a new high
    ("bar.ta.highest('open', 20)", "bar.close > hh"),              # a close can be above the highest open
    ("bar.ta.highest('high', 20)", "bar.close > hh - 1"),          # scaled off the window
    ("bar.ta.highest('high', 20)", "bar.close > hhx"),             # another name
])
def test_FOLLOWUP_CONTROL_a_const_that_can_be_crossed_or_is_not_the_window_passes(window, test):
    source = CONST_BREAK.replace("WINDOW", window).replace("TEST", test)
    assert js.shape_problem(source) is None


def test_FOLLOWUP_CONTROL_a_parameter_of_the_same_name_or_a_let_is_not_read_as_the_window():
    let_twice = CONST_BREAK.replace("WINDOW", "bar.ta.highest('high', 20)").replace("TEST", "bar.close > hh")
    shadow = let_twice.replace("if (bar.close > hh)", "const f = (hh) => bar.close > hh\n    if (f(1))")
    assert js.shape_problem(shadow) is None
    assert js.shape_problem(let_twice.replace("const hh", "let hh")) is None
    assert "INCLUDES this bar" in (js.shape_problem(let_twice) or "")


def test_FOLLOWUP_CONTROL_a_name_declared_twice_is_not_read_as_either_window():
    """One `hh` keeps the window in its own block; the `hh` compared is the window a bar back: a right breakout."""
    source = CONST_BREAK.replace("const hh = WINDOW", "{ const hh = bar.ta.highest('high', 20); bar.set('hi', hh) }\n"
                                 "    const hh = bar.past('hi', 1)").replace("TEST", "bar.close > hh")
    assert js.shape_problem(source) is None


# ── 2026-12-03 regression re-check, T096: the same shape k bars back ─────────
# "a bullish harami after a downtrend" was built with the downtrend as offset 1 of close < offset 1 of lowest(close, 10):
# the window ending on the prior bar holds the prior bar's own close, so the test never fired and nothing was marked.
# `check_breakout_windows` reads it now, on the tree: the price on the bar k back against a window whose newest bar is
# that same bar. (Paraphrased; the tree is written here by hand in the recorded shape.)

LLC10 = call("lowest", S("close"), N(10))
HHC20 = call("highest", S("close"), N(20))


@pytest.mark.parametrize("tree, fn", [
    (op("<", back(1, S("close")), back(1, LLC10)), "lowest"),                          # the finding
    (op("&&", op(">", S("close"), S("open")), op("<", back(1, S("close")), back(1, LLC10))), "lowest"),   # in a chain
    (op(">", back(1, LLC10), back(1, S("close"))), "lowest"),                          # written the other way round
    (op("<", back(1, S("close")), call("lowest", back(1, S("close")), N(10))), "lowest"),   # the offset inside
    (op(">", back(2, S("close")), back(2, HHC20)), "highest"),                         # two bars back, the mirror
    (op("<", back(1, S("low")), back(1, call("lowest", S("low"), N(5)))), "lowest"),
    (op(">", back(1, S("close")), back(1, call("highest", S("high"), N(20)))), "highest"),   # no close above its high
    (call("crossUnder", back(1, S("close")), back(1, LLC10)), "lowest"),
])
def test_RECHECK3_T096_a_bar_k_back_against_a_window_ending_on_it_never_fires_and_is_refused(tree, fn):
    got = refused_by(dc.check_breakout_windows, one("Harami after a downtrend", tree))
    assert got is not None and got.gate == BREAKOUT_GATE, tree
    assert "ENDS ON that same bar" in got.detail and "the test never fires" in got.detail
    assert f"of {fn}(" in got.detail


def test_RECHECK3_T096_THE_REPAIR_is_the_window_that_ends_one_bar_earlier():
    got = refused_by(dc.check_breakout_windows, one("x", op("<", back(1, S("close")), back(1, LLC10))))
    assert "offset 1 of close < offset 2 of lowest(close, 10)" in got.detail
    assert "offset 1 of close <= offset 1 of lowest(close, 10)" in got.detail     # "AT the low": said, never forced
    got = refused_by(dc.check_breakout_windows, one("x", op(">", back(2, S("close")), back(2, HHC20))))
    assert "offset 2 of close > offset 3 of highest(close, 20)" in got.detail


@pytest.mark.parametrize("tree", [
    op("<", back(1, S("close")), back(2, LLC10)),                     # the right form: the window one bar earlier
    op("<", S("close"), back(1, call("lowest", S("low"), N(10)))),     # this bar against the window before it
    op(">", S("close"), back(1, HHC20)),
    op("<", back(1, S("close")), back(1, call("lowest", S("open"), N(10)))),   # another price's window: can be below
    op("<", back(1, S("close")), back(1, call("lowest", S("high"), N(10)))),
    op("<=", back(1, S("close")), back(1, LLC10)),                    # "AT the 10-bar low": can be true
    op(">=", back(1, S("close")), back(1, HHC20)),
    op(">", back(1, S("close")), back(1, LLC10)),                     # above the low: can be true
    op("<", back(1, S("close")), back(1, call("sma", S("close"), N(20)))),   # the last run's form: an average
])
def test_RECHECK3_T096_CONTROL_another_window_another_price_or_a_test_that_can_be_true_passes(tree):
    assert refused_by(dc.check_breakout_windows, one("Harami after a downtrend", tree)) is None, tree


@pytest.mark.parametrize("tree", [
    op("<", back(1, S("close")), LLC10),                                # lowest(close, 10) holds the bars 0..9 back
    op("<", back(2, S("close")), back(1, LLC10)),                       # the window ending a bar back holds bar 2
    op("<", back(9, S("close")), LLC10),                                # the oldest bar the window holds
    op(">", back(3, S("close")), back(1, call("highest", S("high"), N(20)))),
], ids=["k1-in-window", "k2-ends-1", "k9-oldest", "close-under-high-window"])
def test_RECHECK3_REVIEW_a_bar_inside_a_window_ending_later_never_fires_and_is_refused(tree):
    """(review of #3838, 5) A window ending AFTER the bar still holds it when its whole-number length reaches back."""
    got = refused_by(dc.check_breakout_windows, one("Harami after a downtrend", tree))
    assert got is not None and got.gate == BREAKOUT_GATE, tree
    assert "HOLDS that same bar" in got.detail and "the test never fires" in got.detail


def test_RECHECK3_REVIEW_THE_REPAIR_for_a_bar_inside_a_later_window_is_the_window_before_it():
    got = refused_by(dc.check_breakout_windows, one("x", op("<", back(1, S("close")), LLC10)))
    assert "offset 1 of close < offset 2 of lowest(close, 10)" in got.detail
    got = refused_by(dc.check_breakout_windows, one("x", op("<", back(2, S("close")), back(1, LLC10))))
    assert "offset 2 of close < offset 3 of lowest(close, 10)" in got.detail


@pytest.mark.parametrize("tree", [
    op("<", back(10, S("close")), LLC10),                               # one bar older than the window reaches
    op("<", back(3, S("close")), back(1, call("lowest", S("close"), N(2)))),   # a window too short to reach it
    op("<", back(1, S("close")), call("lowest", S("close"), op("*", N(2), N(5)))),   # a length worked out: never assumed
    op("<", back(1, S("close")), call("lowest", S("close"), S("len"))),  # a length read from a value: never assumed
    op("<=", back(1, S("close")), LLC10),                               # "at the low": can be true
    op("<", back(1, S("close")), call("lowest", S("open"), N(10))),      # another price's window
])
def test_RECHECK3_REVIEW_CONTROL_a_bar_outside_the_window_or_an_unknown_length_passes(tree):
    assert refused_by(dc.check_breakout_windows, one("Harami after a downtrend", tree)) is None, tree


def test_RECHECK3_T096_ONE_AUTHORITY_the_k_0_finding_and_its_words_are_unchanged():
    """The k = 0 form keeps its own sentence (the rails above it read it), and a drawn level is still judged against a
    break read on THIS bar only: a k-back comparison is never taken for a breakout test."""
    got = refused_by(dc.check_breakout_windows, one("Breakout", op(">", S("close"), HH20)))
    assert "INCLUDES this bar" in got.detail and "close > offset 1 of highest(high, 20)" in got.detail
    assert dc._breakout_tests(op(">", back(1, S("close")), back(2, HH20))) == []
    assert dc._window_extreme(back(1, HH20))[3] is False and dc._window_read(back(1, HH20))[3] == 1


def test_RECHECK3_T096_AT_THE_DOOR_the_harami_is_repaired_to_the_window_before(conv, clean_env, model):
    body = op(">", S("close"), S("open"))
    first = env(0, [create([{"key": "h", "label": "Bullish harami",
                             "tree": op("&&", body, op("<", back(1, S("close")), back(1, LLC10)))}])], reply="Marked.")
    second = env(0, [create([{"key": "h", "label": "Bullish harami",
                              "tree": op("&&", body, op("<", back(1, S("close")), back(2, LLC10)))}])], reply="Marked.")
    client = model([emits(first), emits(second)])
    r = conv.converse("bullish harami after a downtrend", user_id="u1", view=empty_view(0), chart=CHART)
    assert r["ok"] is True and len(client.calls) == 2, r
    assert r["usage"]["repair_gate"] == BREAKOUT_GATE


# ── 2026-12-03 regression re-check, T042: a flag tested but never set (the script lane) ──
# Three anchored VWAPs: each anchor was seeded with its bars up to and including the confirmation bar, then every anchor
# was rolled forward "unless it was just made", a property only ever written false: the confirmation bar counted twice.
# A HINT, never a refusal (`constant_flag_problem`). The program below is written here in that shape, paraphrased.

FLAG_SCRIPT = """indicator({
  name: 'Anchored lines', pane: 'price', inputs: {}, data: [],
  outputs: { a1: { type: 'line', label: 'A1', color: '#2962ff' } },
  compute(bar) {
    const st = bar.state
    if (!st.list) st.list = []
    if (bar.index % 25 === 0) {
      let pv = bar.close * bar.volume, vol = bar.volume
      st.list.unshift({ at: bar.index, pv, vol MADE })
    }
    for (let i = 0; i < st.list.length; i++) {
      const a = st.list[i]
      if (a.at < bar.index && !a.fresh) { a.pv += bar.close * bar.volume; a.vol += bar.volume }
      a.fresh = false
    }
    return { a1: st.list.length ? st.list[0].pv / st.list[0].vol : null }
  },
})"""
FLAG_BAD = FLAG_SCRIPT.replace(" MADE", "")


def test_RECHECK3_T042_a_property_tested_but_only_ever_set_false_gets_the_hint():
    problem = js.constant_flag_problem(FLAG_BAD)
    assert problem and "`.fresh` is tested as a condition but is only ever set to false" in problem
    assert "`fresh: true` in the object as it is made" in problem
    assert js.shape_problem(FLAG_BAD) is None                                  # never a refusal


@pytest.mark.parametrize("source", [
    FLAG_SCRIPT.replace(" MADE", ", fresh: true"),                           # made true where the object is made
    FLAG_BAD.replace("a.fresh = false", "a.fresh = a.at === bar.index"),     # set from a test
    FLAG_BAD.replace("a.fresh = false", "a.fresh = false\n      if (a.at === bar.index) a.fresh = true"),
    FLAG_BAD.replace("a.fresh = false", "a['fresh'] = false"),               # named some other way
    FLAG_BAD.replace("&& !a.fresh", ""),                                     # never tested
    FLAG_BAD.replace("!a.fresh", "!bar.isLast"),                             # a runtime property nothing writes
    FLAG_BAD.replace("if (a.at < bar.index && !a.fresh)", "// skipped while !a.fresh\n      if (a.at < bar.index)"),
], ids=["made-true", "set-from-a-test", "set-true-later", "bracket-name", "never-tested", "runtime-property",
        "commented"])
def test_RECHECK3_T042_CONTROL_a_flag_that_is_set_or_never_tested_gets_no_hint(source):
    assert js.constant_flag_problem(source) is None


LET_FLAG = """indicator({
  name: 'Once', pane: 'price', inputs: {}, data: [],
  outputs: { s: { type: 'line', label: 'S', color: '#2962ff' } },
  compute(bar) {
    let fired = false
    const n = bar.input.len
    if (!fired && bar.close > bar.open && n > 0) { BODY }
    return { s: bar.close }
  },
})"""


def test_RECHECK3_T042_a_let_flag_never_reassigned_gets_the_hint_and_its_controls_do_not():
    problem = js.constant_flag_problem(LET_FLAG.replace("BODY", "bar.label('x', bar.index, bar.low, 'up')"))
    assert problem and "`fired` is declared with let as a flag" in problem
    assert js.constant_flag_problem(LET_FLAG.replace("BODY", "fired = true")) is None          # reassigned
    assert js.constant_flag_problem(LET_FLAG.replace("let fired = false", "let fired = bar.close > 0")
                                    .replace("BODY", "")) is None                               # not a flag literal
    assert js.constant_flag_problem(LET_FLAG.replace("!fired &&", "").replace("BODY", "")) is None   # never tested


def test_RECHECK3_T042_AT_THE_LANE_the_hint_is_sent_once_and_the_program_ships_either_way(js_model):
    good = FLAG_SCRIPT.replace(" MADE", ", fresh: true")
    js_model["answers"] += [{"disposition": "script", "source": FLAG_BAD, "reply": "Anchored lines."},
                            {"disposition": "script", "source": good, "reply": "Anchored lines."}]
    r = _js("anchored lines every 25 bars")
    assert r["ok"] and r["script"]["source"] == good and len(js_model["messages"]) == 2
    assert js_model["messages"][1][-1]["content"][0]["content"].startswith("[js:constant-flag]")
    # the repair keeps the flag as it was (meant constant): it ships, never refused
    js_model["messages"].clear()
    js_model["answers"] += [{"disposition": "script", "source": FLAG_BAD, "reply": "x"},
                            {"disposition": "script", "source": FLAG_BAD, "reply": "x"}]
    r = _js("anchored lines every 25 bars")
    assert r["ok"] and r["script"]["source"] == FLAG_BAD and len(js_model["messages"]) == 2
    # a repair that declines ships the program as first written
    js_model["messages"].clear()
    js_model["answers"] += [{"disposition": "script", "source": FLAG_BAD, "reply": "x"},
                            {"disposition": "unsupported", "reply": "cannot"}]
    r = _js("anchored lines every 25 bars")
    assert r["ok"] and r["script"]["source"] == FLAG_BAD


@pytest.mark.parametrize("source", [
    FLAG_BAD.replace("!a.fresh", "!bar.fresh"),                                   # another object's flag
    FLAG_BAD.replace("a.fresh = false", "a.fresh = false\n      const key = 'k'\n      a[key] = a.at === bar.index"),
    FLAG_BAD.replace("a.fresh = false", "a.fresh = false\n      Object.assign(a, st.extra)"),
    FLAG_BAD.replace("a.fresh = false", "a.fresh = false\n      ;[a.fresh] = [a.at === bar.index]"),   # destructuring
], ids=["other-object", "computed-key", "object-assign", "destructuring"])
def test_RECHECK3_REVIEW_CONTROL_a_flag_another_object_holds_or_one_set_another_way_gets_no_hint(source):
    """(review of #3838, 3) the flag is matched on the object it is written to; a computed key, Object.assign or a
    destructuring assignment may set it."""
    assert js.constant_flag_problem(source) is None


def test_RECHECK3_REVIEW_CONTROL_a_let_flag_set_by_destructuring_gets_no_hint():
    source = LET_FLAG.replace("BODY", ";[fired] = [bar.close > bar.open]")
    assert js.constant_flag_problem(source) is None


def test_RECHECK3_REVIEW_the_hint_waits_for_room_in_the_turn(js_model, monkeypatch):
    """(review of #3838, 3) never past the turn's ceiling where the program would have shipped as it stands."""
    monkeypatch.setattr(dc, "another_call_fits", lambda *_, **__: False)
    js_model["answers"] += [{"disposition": "script", "source": FLAG_BAD, "reply": "Anchored lines."}]
    r = _js("anchored lines every 25 bars")
    assert r["ok"] and r["script"]["source"] == FLAG_BAD and len(js_model["messages"]) == 1

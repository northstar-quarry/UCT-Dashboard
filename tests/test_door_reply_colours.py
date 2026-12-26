"""(2026-12-26) `door_reply_colours`: a colour word in a JavaScript reply is a colour the program draws, and a drawn
colour is never said to be fixed. A word no colour of the program bears out becomes the colour it draws (or goes); a
"cannot be changed" clause about a drawn output goes. A fair word at a family border (green for a teal), a word that is
no drawn thing's colour, an offer, a label's own text, and a program whose colours are built in code are left alone.

Every program and reply here is this file's own."""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import door_reply_colours as drc
from tests.test_door_events_parts import model  # noqa: F401 -- fixture by name


def _program(outputs, inputs="len: { type: 'int', default: 20, label: 'Length' }", body="return {}"):
    return ("indicator({ name: 'Marks', pane: 'price', inputs: { " + inputs + " }, outputs: { " + outputs + " }, "
            "compute(bar) { " + body + " } })")


#: one teal triangle, one yellow step line
ONE_MARK = _program("lvl: { type: 'step', label: 'Level', color: '#f0b90b' }, "
                    "brk: { type: 'marker', label: 'Break', position: 'below', shape: 'triangleUp', color: '#26a69a' }",
                    body="bar.set('h', bar.ta.highest('high', bar.input.len)); "
                         "return { lvl: bar.past('h', 1), brk: bar.close > bar.past('h', 1) }")
#: amber boxes only
BOXES = _program("v: { type: 'value', label: 'Count' }",
                 body="bar.box('b', bar.index - 3, bar.high, bar.index, bar.low, { border: '#f0b90b', bg: '#f0b90b33' }); "
                      "return { v: 1 }")
#: two markers, teal and red
TWO_MARKS = _program("up: { type: 'marker', label: 'Up', position: 'below', shape: 'circle', color: '#26a69a' }, "
                     "dn: { type: 'marker', label: 'Down', position: 'above', shape: 'circle', color: '#ef5350' }",
                     body="return { up: false, dn: false }")
#: a purple line, an orange signal, a trend line in two colour settings (teal and red)
OSC = _program("r: { type: 'line', label: '%R', color: '#7e57c2' }, sig: { type: 'line', label: 'Signal', color: "
               "'#ff9800' }, tr: { type: 'line', label: 'Trend', color: '#26a69a', barColor: true }",
               inputs="upC: { type: 'color', default: '#26a69a', label: 'Rising colour' }, "
                      "dnC: { type: 'color', default: '#ef5350', label: 'Falling colour' }",
               body="const e = bar.ta.ema('close', 9); return { r: e, sig: e, tr: { value: e, color: e > 0 ? "
                    "bar.input.upC : bar.input.dnC } }")
#: a blue triangle drawn in a literal colour, no colour setting
BLUE_MARK = _program("sig: { type: 'marker', label: 'Spike', position: 'below', shape: 'triangleUp', color: '#2962ff' }",
                     body="return { sig: bar.volume > 2 * bar.ta.sma('volume', bar.input.len) }")
#: colours made in code: nothing is read
BUILT = _program("m: { type: 'line', label: 'RSI', color: '#787b86', barColor: true }",
                 body="const r = bar.ta.rsi('close', 14); const k = Math.round(r * 2.55); "
                      "return { m: { value: r, color: 'rgb(' + k + ', 40, ' + (255 - k) + ')' } }")


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    monkeypatch.delenv(drc.ENV, raising=False)


# ── 1 and 2: the colour words ──────────────────────────────────────────────────────────────────────────────────────
def test_a_word_no_colour_of_the_program_is_becomes_the_one_family_it_draws():
    t = {}
    out = drc.mended("Each finished base gets three blue boxes over the candles.", BOXES, t)
    assert out == "Each finished base gets three yellow boxes over the candles."
    assert t == {drc.WORDS_KEY: 1}


def test_the_one_marker_is_read_for_its_own_colour_even_when_the_word_is_drawn_elsewhere():
    out = drc.mended("The step line is the level, and a yellow triangle under a bar marks the first close above it.",
                     ONE_MARK)
    assert out == "The step line is the level, and a teal triangle under a bar marks the first close above it."


def test_lime_for_a_teal_is_no_fair_word_and_two_families_drop_the_word_with_its_article():
    out = drc.mended("A lime circle under the bar marks a cross up. Lime circles mark each cross.", TWO_MARKS)
    assert out == "A circle under the bar marks a cross up. Circles mark each cross."


@pytest.mark.parametrize("reply", [
    "The thicker trend line turns green while it rises and red while it falls.",      # not an adjective of a thing
    "The trend is a green line while it rises.",                                        # green for teal: fair
    "A teal line while it rises and a red line while it falls.",
    "The purple line is %R and the orange line its signal.",
    "In the red the signal is weak.",
    "It skips green bars and counts red bars.",                                         # the chart's own candles
    "Want the signal as a blue line instead?",                                          # an offer
    'A label on each cross reads "lime line".',                                         # a label's own text
    "Each cross gets a LIME line tag.",                                                 # in capitals: label text
    "No lime line is drawn.",                                                           # a denial
])
def test_CONTROL_a_fair_word_or_one_about_no_drawn_thing_is_left_as_written(reply):
    t = {}
    assert drc.mended(reply, OSC, t) == reply and t == {}


def test_CONTROL_a_program_that_builds_its_colours_in_code_is_not_read():
    reply = "The line runs from deep blue at 30 to hot orange at 70, a blue line when weak."
    assert drc.mended(reply, BUILT) == reply


def test_fair_is_generous_at_family_borders_and_strict_across_them():
    assert drc.fair("green", "#26a69a") and drc.fair("teal", "#26a69a") and drc.fair("purple", "#2962ff")
    assert drc.fair("grey", "#787b86") and drc.fair("white", "#d1d4dc") and drc.fair("gold", "#facc15")
    assert not drc.fair("red", "#26a69a") and not drc.fair("lime", "#26a69a") and not drc.fair("blue", "#f0b90b")
    assert not drc.fair("grey", "#f0b90b") and not drc.fair("yellow", "#787b86")


# ── 3: "cannot be changed" ─────────────────────────────────────────────────────────────────────────────────────────
def test_a_drawn_outputs_colour_said_to_be_fixed_goes():
    t = {}
    reply = "The multiple and the average can be changed in the settings. The triangle colour cannot. Want an alert?"
    assert drc.mended(reply, BLUE_MARK, t) == "The multiple and the average can be changed in the settings. Want an alert?"
    assert t == {drc.FIXED_KEY: 1}


def test_an_exception_for_a_drawn_line_goes_and_the_rest_of_the_sentence_stays():
    reply = "The lengths and every colour except the orange signal line can be changed in the settings."
    assert drc.mended(reply, OSC) == "The lengths and every colour can be changed in the settings."


def test_a_fixed_clause_goes_and_its_sentence_keeps_the_rest():
    reply = "The length is a setting; the signal line's colour cannot be changed."
    assert drc.mended(reply, OSC) == "The length is a setting."


@pytest.mark.parametrize("reply", [
    "The candle colour cannot be changed.",                         # the chart's own candles: not this program's
    "The settings cannot be changed; the table colour cannot.",     # no table drawn by an output
    "A line's width cannot change bar by bar, so the colour deepens instead.",
    "Every colour except the table's can be changed.",               # no drawn output named
    "The colours can be changed in the settings.",
])
def test_CONTROL_what_names_no_drawn_output_or_is_true_is_left_as_written(reply):
    assert drc.mended(reply, OSC) == reply


# ── the switch, the inputs, the turn ───────────────────────────────────────────────────────────────────────────────
def test_the_kill_switch(monkeypatch):
    monkeypatch.setenv(drc.ENV, "off")
    reply = "Each finished base gets three blue boxes over the candles."
    assert drc.mended(reply, BOXES) == reply


@pytest.mark.parametrize("reply, source", [(None, BOXES), ("A blue box.", None), (7, BOXES), ("", BOXES)])
def test_CONTROL_nothing_to_read_is_returned_as_given(reply, source):
    assert drc.mended(reply, source) == reply


def test_the_tags_are_route_names():
    assert {drc.WORDS_KEY, drc.FIXED_KEY} <= set(dconv.JS_STEP_FLAGS)
    flags = list(dconv.JS_STEP_FLAGS)
    assert flags.index(drc.FIXED_KEY) == flags.index("alpha_mended") - 1


def test_THE_TURN_the_shipped_reply_says_the_colour_drawn_and_the_offer_stays_last(model, monkeypatch):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setenv("DOOR_REPLY_CHECK", "off")
    offer = "Want an alert on the first close above the level?"
    model["answers"] += [{"disposition": "script", "name": "Marks", "source": ONE_MARK,
                          "reply": f"The step line is the level, and a yellow triangle marks the first close above it. "
                                   f"The triangle colour cannot be changed. {offer}"}]
    trace = {}
    out = sjs.js_turn("Mark the first close above the 20-bar high", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                      cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=trace)
    assert out["ok"] and out["script"]["source"] == ONE_MARK
    assert "a teal triangle marks" in out["reply"] and "yellow triangle" not in out["reply"]
    assert "cannot be changed" not in out["reply"] and out["reply"].endswith(offer)
    assert trace["js"][drc.WORDS_KEY] == 1 and trace["js"][drc.FIXED_KEY] == 1
    assert "js:reply_colour_words" in dconv.routes_of(trace)


def test_THE_TURN_CONTROL_switched_off_the_reply_ships_as_written(model, monkeypatch):  # noqa: F811
    from api.services import script_js_conversation as sjs
    monkeypatch.setenv("DOOR_REPLY_CHECK", "off")
    monkeypatch.setenv(drc.ENV, "off")
    model["answers"] += [{"disposition": "script", "name": "Marks", "source": ONE_MARK,
                          "reply": "The step line is the level, and a yellow triangle marks the first close above it."}]
    trace = {}
    out = sjs.js_turn("Mark the first close above the 20-bar high", user_id="u1", chart={"sym": "AAPL", "tf": "D"},
                      cap_usd=3.0, calls=[], revision=0, contract_id="uct.authoring.patch/1", trace=trace)
    assert "a yellow triangle marks" in out["reply"] and drc.WORDS_KEY not in trace["js"]

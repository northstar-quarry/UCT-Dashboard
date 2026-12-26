"""⭐⭐ (2026-12-21, rig grades "asked colour not honoured": capability-M032, M024) A COLOUR THE MEMBER NAMES IS IN THE
BUILD (`asked_colours`).

"a small green triangle" kept the house teal, which the settings read-back names "teal". The house teal standing in for
an asked green is put right with no call; any other asked colour the build holds no colour for goes back once. Positives
and controls: a colour that only points at a part, is taken away, or names what the market did is never "asked"."""
from __future__ import annotations

import pytest

from api.services import asked_colours as ac
from tests.test_ai_edit_script_indicators import ACCEPTS_JS, ask, lane, writes_js  # noqa: F401 -- fixtures by name
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

BUY = """indicator({
  name: 'MACD buy',
  pane: 'price',
  inputs: { fast: { type: 'int', default: 12, min: 1, max: 200, label: 'MACD fast' } },
  outputs: {
    buy: { type: 'marker', label: 'Buy', position: 'below', shape: 'triangleUp', color: '#26a69a' },
    zone: { type: 'background', label: 'Trend', color: '#26A69A33' },
  },
  compute(bar) {
    const m = bar.ta.macd('close', bar.input.fast, 26, 9)
    const up = m !== null && m.macd > m.signal
    return { buy: up && bar.close > bar.open, zone: up }
  },
})
"""
SMALL = BUY.replace("shape: 'triangleUp',", "shape: 'triangleUp', size: 'small',")
GREEN = ac.authority_value("green")


def test_the_authority_names_the_two_values_apart():
    assert GREEN == "#089981" and ac.families_in("x: '#089981'") == {"green"}     # the word "green" writes a green
    assert ac.families_in("x: '#26a69a'") == {"teal"} and ac.families_in("x: '#26A69A33'") == {"teal"}


@pytest.mark.parametrize("words, got", [
    ("put the signal as a small green triangle under the bar", [("green", "green", "triangle")]),
    ("red arrows on sell signals and a blue line for the 50 day", [("red", "red", "arrows"), ("blue", "blue", "line")]),
    ("make the line green", [("green", "green", "")]),
    ("plot it in red", [("red", "red", "")]),
    ("change the histogram to purple", [("purple", "purple", "")]),
    ("shade the background light green when RSI is above 50", [("green", "green", "")]),
])
def test_THE_RULE_a_colour_given_to_something_is_asked(words, got):
    assert ac.asked(words) == got


@pytest.mark.parametrize("words", [
    "make the green line thicker",                    # points at a part
    "make the small green triangle bigger",
    "make the red and green lines thicker",
    "when the blue line crosses the red line alert me",
    "alert me when a candle closes red",              # what the market did
    "after three green candles mark it",
    "mark the days it closes red",
    "when it turns green, alert",
    "not red",                                        # taken away
    "use something other than green", "",
])
def test_CONTROL_a_colour_that_points_or_names_a_state_is_not_asked(words):
    assert ac.asked(words) == []


def test_THE_FINDING_an_asked_colour_the_build_holds_no_colour_for_is_missing():
    assert ac.missing(BUY, "put the signal as a small green triangle under the bar") == [("green", "green", "triangle")]
    assert ac.missing(BUY, "make the buy marker red") == [("red", "red", "")]
    red = BUY.replace("#26a69a", "#ef5350")
    assert ac.missing(red, "make the buy marker red") == []                      # CONTROL: it is red
    assert ac.missing(BUY.replace("#26a69a", GREEN), "a small green triangle") == []


@pytest.mark.parametrize("words, value", [
    ("make the buy marker red", "#e91e63"),           # a rose is a red
    ("make it blue", "#3f51b5"),                      # an indigo is a blue
    ("make it yellow", "#ffc107"),                    # an amber is a yellow
    ("make it green", "#1aab8a"),                     # a jade is a green: only a named teal, or one well past it, is not
    ("make it grey", "#d1d4dc"),
])
def test_CONTROL_a_neighbouring_shade_is_the_asked_colour(words, value):
    assert ac.missing(BUY.replace("#26a69a", value), words) == []


def test_CONTROL_a_program_whose_colours_cannot_be_read_is_not_judged():
    assert ac.missing(BUY.replace("'#26a69a'", "hsl(120, 50%, 50%)"), "make the buy marker red") == []
    assert ac.missing(BUY.replace("color: '#26a69a'", "").replace(", color: '#26A69A33'", ""), "make it red") == []
    assert ac.missing(None, "make it red") == [] and ac.missing(BUY, None) == []


def test_a_colour_in_a_comment_is_not_in_the_build():
    assert ac.missing(BUY + "// was '#ef5350'\n", "make the buy marker red") == [("red", "red", "")]


def test_THE_MEND_the_house_teal_standing_in_for_an_asked_green_becomes_the_authoritys_green():
    words = "put the signal as a small green triangle under the bar"
    mended = ac.mended(SMALL, words)
    assert f"color: '{GREEN}'" in mended and f"color: '{GREEN}33'" in mended and "26a69a" not in mended.lower()
    assert ac.missing(mended, words) == []
    assert mended.replace(GREEN, "#26a69a", 1).replace(GREEN + "33", "#26A69A33") == SMALL    # nothing else moved


@pytest.mark.parametrize("words", [
    "make the triangle small",                        # no colour asked
    "make the green triangle small",                  # points at it
    "a green triangle and keep the teal background",  # the teal is theirs
    "make the buy marker red",                        # another colour: the repair's, never this swap
])
def test_CONTROL_the_mend_leaves_everything_else_alone(words):
    assert ac.mended(SMALL, words) == SMALL


def test_CONTROL_a_build_that_already_holds_a_green_is_not_mended():
    both = SMALL.replace("#26A69A33", "#4caf5033")
    assert ac.mended(both, "a small green triangle") == both


def test_the_switch_off_does_nothing(monkeypatch):
    monkeypatch.setenv(ac.ENV, "off")
    assert ac.missing(BUY, "make the buy marker red") == []
    assert ac.mended(SMALL, "a small green triangle") == SMALL


def test_the_note_names_the_colour_the_part_and_the_value_to_write():
    note = ac.repair_note([("red", "red", "arrows")], "js")
    assert note.startswith("[js:asked-colour]") and "red arrows (write #f23645)" in note and "change nothing else" in note


# ------------------------------------------------------------------------------------------------------ the turn
CARRIED = {"lane": "js", "source": BUY, "name": "MACD buy"}


def test_THE_TURN_an_asked_green_ships_green_with_no_second_call(conv, clean_env, model, lane):
    client = model([writes_js(SMALL, reply="The buy signal is now a small green triangle under the bar.", name="MACD buy")])
    r = ask(conv, "put the signal as a small green triangle under the bar", accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 1 and r["ok"] is True
    assert r["script"]["source"] == ac.mended(SMALL, "a small green triangle") and GREEN in r["script"]["source"]


def test_THE_TURN_another_asked_colour_that_is_missing_goes_back_once(conv, clean_env, model, lane):
    red = SMALL.replace("#26a69a", "#ef5350")
    client = model([writes_js(SMALL, reply="The buy marker is now red.", name="MACD buy"),
                    writes_js(red, reply="The buy marker is now red.", name="MACD buy")])
    r = ask(conv, "make the buy marker red", accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 2
    repair = client.calls[1]["messages"][-1]["content"][0]["content"]
    assert repair.startswith("[js:asked-colour]") and "red" in repair
    assert r["ok"] is True and r["script"]["source"] == red


def test_CONTROL_THE_TURN_a_build_in_the_asked_colour_is_one_call(conv, clean_env, model, lane):
    red = SMALL.replace("#26a69a", "#ef5350")
    client = model([writes_js(red, reply="The buy marker is now red.", name="MACD buy")])
    r = ask(conv, "make the buy marker red", accepts=ACCEPTS_JS, script=CARRIED)
    assert len(client.calls) == 1 and r["script"]["source"] == red

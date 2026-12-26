"""(2026-12-23, set d pine_edit-D002) A candle's colour is not a colour the script draws.

A reply explaining why a line jumped ("it was worked out only on green bars, so it skipped every red bar") talks about up
and down candles: the script's `close > open`. The colour rail read "green bars" / "red bar" as a claim that the script
draws green and red, found only orange in the code, and cut the sentence that answered the member's question.
`api/services/reply_claims.py::_is_candle_colour`. Fixtures are written for this test.
"""
import pytest

from api.services import reply_claims as rc
from api.services import script_js_conversation as sjs

#: a line that updates only on up candles and is drawn orange: it draws no green and no red
HOLD = ('//@version=5\nindicator("Up-bar EMA", overlay=true)\nlen = input.int(20, "Length")\nvar float e = na\n'
        'if close > open\n    e := ta.ema(close, len)\nplot(e, "EMA", color.orange)\n')
#: the same rule, but the script paints the candles itself (orange and purple)
PAINTED = HOLD + 'barcolor(close > open ? color.orange : color.purple)\n'

WHY = ("The line jumped because the average was only updated on green bars, so it skipped every red bar and lost "
       "track of the real 20-bar average.")
STILL = "The orange line still takes its value only on green bars and holds flat after a red bar."
CANDLE_SAID = [
    WHY, STILL,
    "Each red bar leaves the line where it was.",
    "On bars that are green the line moves; between green bars it waits.",
    "It holds over three red bars in a row.",
]


def whys(claims):
    return " | ".join(c["why"] for c in claims)


@pytest.mark.parametrize("said", CANDLE_SAID)
def test_THE_FINDING_a_candle_colour_is_no_colour_claim(said):
    assert rc.unbacked_claims(said, HOLD) == [], said
    assert rc.corrected(said, HOLD) == said
    assert rc.colour_claims(said, HOLD) == [], said            # nor renamed to the line's orange


def test_THE_FINDING_the_answer_to_why_survives_the_pine_lane():
    reply = f"{WHY} It is now worked out on every bar. {STILL} Want it to follow down closes instead?"
    assert rc.corrected(reply, HOLD) == reply


def test_THE_FINDING_the_js_lane_sends_nothing_back_for_a_candle_colour():
    src = ("indicator({ name: 'Up-bar EMA', pane: 'price', inputs: { len: { type: 'int', default: 20 } },\n"
           "  outputs: { e: { type: 'line', label: 'EMA', color: 'orange' } },\n"
           "  compute(bar) { return { e: bar.close > bar.open ? bar.ema(bar.close, 20) : null } } })")
    assert sjs.code_claim_problems(WHY, src) == []
    assert sjs.code_claim_problems("A red line marks the stop.", src)              # CONTROL: a drawn colour


@pytest.mark.parametrize("said", [
    "The script paints red bars when the close falls.",
    "It colours the bars red on a breakdown.",
    "Bars turn red below the average.",
    "Red bars are painted when the close falls.",
])
def test_CONTROL_a_script_said_to_paint_bars_a_colour_it_never_sets_is_still_caught(said):
    assert "sets no red colour" in whys(rc.unbacked_claims(said, HOLD)), said
    assert "red" not in rc.corrected(said, HOLD).lower(), said


def test_CONTROL_a_script_that_paints_bars_has_bar_colours_judged():
    """When the script colours the candles, "green bars" names a colour it draws, so a wrong one is still caught."""
    assert "sets no green colour" in whys(rc.unbacked_claims(STILL, PAINTED))
    assert rc.unbacked_claims(STILL.replace("green", "orange").replace("a red", "a purple"), PAINTED) == []


def test_CONTROL_a_condition_word_does_not_hide_a_non_bar_colour():
    assert "sets no green colour" in whys(rc.unbacked_claims("On every bar a green line marks the average.", HOLD))


def test_an_unbacked_adjective_colour_loses_its_word_not_its_sentence():
    assert rc.corrected("A red line marks the stop.", HOLD) == "A line marks the stop."
    assert rc.corrected("Green and red arrows mark each cross, and it updates on every bar.", HOLD) == \
        "Arrows mark each cross, and it updates on every bar."
    assert rc.corrected("It draws an orange line and a blue fill.", HOLD) == "It draws an orange line and a fill."
    # CONTROL: a colour said as a verb's complement is still cut by its clause; a backed colour stays
    assert rc.corrected("The line is orange; the fill turns red below it.", HOLD) == "The line is orange."
    assert rc.corrected("An orange line marks the average.", HOLD) == "An orange line marks the average."


def test_the_kill_switch_restores_the_old_reading(monkeypatch):
    monkeypatch.setenv(rc.CANDLE_COLOUR_WORDS_ENV, "off")
    assert "sets no red colour" in whys(rc.unbacked_claims(WHY, HOLD))
    assert rc.corrected("A red line marks the stop.", HOLD) == ""
    monkeypatch.setenv(rc.CANDLE_COLOUR_WORDS_ENV, "on")
    assert rc.unbacked_claims(WHY, HOLD) == []

"""(2026-12-21, shortfall triage theme #7) the lines the door adds to a reply that misfired.

* "Numbers I chose" listed numbers the MEMBER wrote with a unit (1R, 2R / 3R / 6R, 9M, 9 million) as the assistant's.
* "Numbers I chose" came back on follow-ups with numbers the conversation had already said.
* "A choice for you: Volume runs to about 3,090,000; its axis can read in K / M / B" was noise nobody asked for.
"""
import pytest

from api.services import door_self_verify as dsv
from api.services import reply_voice

R_SRC = """indicator({ name: 'x', pane: 'price',
  inputs: {
    brk: { type: 'int', default: 20, label: 'Entry breakout lookback' },
    rMult: { type: 'float', default: 1, label: 'Gain to breakeven (R)' },
    t3: { type: 'float', default: 6, label: 'Target 3 (R)' },
  },
  outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.close } } })"""

VOL_SRC = """indicator({ name: 'x', pane: 'own',
  inputs: {
    vol: { type: 'float', default: 9000000, label: 'Heavy volume (shares)' },
    len: { type: 'int', default: 14, label: 'Average length' },
  },
  outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.close } } })"""

MILLIONS_SRC = """indicator({ name: 'x', pane: 'own',
  inputs: { vol: { type: 'float', default: 9, label: 'Heavy volume (millions)' } },
  outputs: { a: { type: 'line' } }, compute(bar) { return { a: bar.close } } })"""


# ---- (a) a number the member wrote with a unit is theirs ----

@pytest.mark.parametrize("words", ["moves to breakeven after a 1R gain, 6R target",
                                   "breakeven at 1 R and the last target at 6R",
                                   "breakeven after 1r, targets 2r, 3r and 6r"])
def test_an_R_multiple_the_member_gave_is_not_one_i_chose(words):
    assert reply_voice.unstated_settings(R_SRC, words, "", "js") == ["Entry breakout lookback 20"]


@pytest.mark.parametrize("words", ["a mark for days over 9M shares", "days that trade over 9 million shares",
                                   "volume above 9,000,000", "volume above $9mm", "over 9000000 shares"])
def test_a_size_the_member_gave_is_not_one_i_chose_at_full_size(words):
    assert reply_voice.unstated_settings(VOL_SRC, words, "", "js") == ["Average length 14"]


@pytest.mark.parametrize("words", ["a mark for days over 9M shares", "over 9 million shares"])
def test_a_size_the_member_gave_is_not_one_i_chose_as_written(words):
    assert reply_voice.unstated_settings(MILLIONS_SRC, words, "", "js") == []


def test_the_settings_line_of_M037_names_only_the_assistants_numbers(monkeypatch):
    monkeypatch.setenv("DOOR_REPLY_BRIEF", "off")   # (2026-12-25) the line is said only with the switch off (`reply_brief`)
    line = reply_voice.settings_line(R_SRC, "breakeven after a 1R gain, then a 6R target", "", "js")
    assert line == "Numbers I chose, all changeable in the indicator's settings: Entry breakout lookback 20."


@pytest.mark.parametrize("words", ["days over 10M shares", "volume above 90 million", "over 9 thousand shares",
                                   "over 9,500,000 shares", "the 3rd bar after a 2R move"])
def test_CONTROL_a_different_size_still_leaves_the_setting_listed(words):
    assert "Heavy volume (shares) 9000000" in reply_voice.unstated_settings(VOL_SRC, words, "", "js")


def test_CONTROL_a_unit_glued_to_a_word_is_not_a_number_with_a_unit():
    # "9Mar" and "6Rs" are not 9 million and 6R: only a unit that ends the word counts
    assert reply_voice.unstated_settings(R_SRC, "from 9Mar, about 6Rs", "", "js") == [
        "Entry breakout lookback 20", "Gain to breakeven (R) 1", "Target 3 (R) 6"]


# ---- (b) on a follow-up, a number the conversation already said is not chosen again ----

FIRST_REPLY = ("The panel marks each day over 9 million shares in yellow. Numbers I chose, all changeable in the "
               "indicator's settings: Heavy volume (shares) 9000000, Average length 14.")


def test_a_follow_up_whose_numbers_were_said_already_says_no_settings_line():
    turns = [{"role": "member", "text": "mark days over a heavy volume level"},
             {"role": "assistant", "text": FIRST_REPLY}]
    assert reply_voice.settings_line(VOL_SRC, "make the colour blue", "Now blue.", "js", turns) == ""


def test_a_number_the_first_reply_said_in_prose_is_not_listed_on_the_follow_up():
    # state_machine-D006: the first reply said "only the newest 50 labels are kept"; the follow-up listed "Labels kept 50"
    src = ("indicator({ name: 'x', inputs: { maxLbl: { type: 'int', default: 50, label: 'Labels kept' }, "
           "len: { type: 'int', default: 14, label: 'RSI length' } }, outputs: { a: {} }, "
           "compute(bar) { return { a: bar.close } } })")
    turns = [{"role": "member", "text": "Cardwell ranges on the RSI 14"},
             {"role": "assistant", "text": "A label marks each range start; only the newest 50 labels are kept."}]
    assert reply_voice.unstated_settings(src, "show the range name on the last bar", "", "js", turns) == []


def test_CONTROL_a_setting_new_on_the_follow_up_is_still_named(monkeypatch):
    monkeypatch.setenv("DOOR_REPLY_BRIEF", "off")
    turns = [{"role": "member", "text": "mark days over 9M shares"},
             {"role": "assistant", "text": "Yellow marks each day over 9 million shares, against a 20-day average."}]
    line = reply_voice.settings_line(VOL_SRC, "make the colour blue", "Now blue.", "js", turns)
    assert line == "Numbers I chose, all changeable in the indicator's settings: Average length 14."


def test_CONTROL_a_number_in_no_turn_is_still_named_on_a_first_build():
    assert reply_voice.unstated_settings(VOL_SRC, "mark heavy volume days", "", "js", []) == [
        "Heavy volume (shares) 9000000", "Average length 14"]


# ---- (c) the axis-format offer is not said; every other offer still is ----

RAW = dsv.Finding("raw-digits", "v", "`Volume` runs to about 3.09e+06; its axis can read in K / M / B "
                                     "(the output's Format setting: Volume)")
CROWDED = dsv.Finding("marks-crowded", "m", "`Up` marks 120 of 260 bars")


def test_the_axis_format_offer_is_never_said():
    assert dsv.advice_line(dsv.Verdict(ran=True, advice=[RAW])) is None


def test_CONTROL_the_next_offer_is_said_in_its_place():
    assert dsv.advice_line(dsv.Verdict(ran=True, advice=[RAW, CROWDED])).startswith("A choice for you: `Up` marks")
    assert dsv.advice_line(dsv.Verdict(ran=True, advice=[CROWDED])).startswith("A choice for you: `Up` marks")

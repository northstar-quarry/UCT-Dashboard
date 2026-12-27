"""⭐⭐ (2026-12-21, set m ask M024) A finding is said to a member in the member's terms, never as code
(`door_finding_words`). The scripts below are written for this file."""
import pytest

from api.services import door_finding_words as words
from api.services import door_lints
from api.services import door_self_verify as dsv


def program(compute: str) -> str:
    return ("indicator({ name: 'Check', pane: 'price', inputs: {}, outputs: { v: { type: 'line', label: 'Value' } },\n"
            "  compute(bar) {\n" + compute + "\n    return { v }\n  },\n})\n")


THREE_AVERAGES = program("    const v = bar.ta.sma('close', 50)\n    const mid = bar.ta.sma('close', 150)\n"
                         "    const slow = bar.ta.sma('close', 200)")
ONE_RSI = program("    const v = bar.ta.rsi('close', 14)")
MIXED = program("    const v = bar.ta.ema('close', 21)\n    const r = bar.ta.atr(10)\n    const top = bar.ta.highest('high', 252)")
UNNAMED_HELPER = program("    const v = bar.ta.percentrank('close', 100)")
AS_SETTINGS = program("    const v = bar.ta.sma('close', bar.input.fast)")


def said_to_member(source: str) -> str:
    found = [x for x in door_lints.lints("js", source, "a trend filter") if x.code == "hardcoded-length"]
    assert len(found) == 1
    return dsv.member_sentence(dsv.Finding(found[0].code, "", found[0].sentence))


@pytest.mark.parametrize("source, expected", [
    (THREE_AVERAGES, "the 50, 150 and 200-bar average lengths are fixed in the script, not settings"),
    (ONE_RSI, "the 14-bar RSI length is fixed in the script, not a setting"),
    (MIXED, "the 21-bar EMA, 10-bar ATR and 252-bar high lengths are fixed in the script, not settings"),
    (UNNAMED_HELPER, "the 100-bar lookback is fixed in the script, not a setting"),
])
def test_a_fixed_length_is_named_by_its_number_and_what_it_measures(source, expected):
    said = said_to_member(source)
    assert said == expected
    assert not words.reads_as_code(said) and "`" not in said and "bar.ta" not in said
    assert dsv.member_safe(said)


def test_the_repair_call_still_reads_the_code():
    """The sentence the model is sent keeps the calls: they say exactly which lines to change."""
    found = [x for x in door_lints.lints("js", THREE_AVERAGES, "a trend filter") if x.code == "hardcoded-length"]
    assert "`bar.ta.sma('close', 50)`" in found[0].sentence and words.reads_as_code(found[0].sentence)
    note = dsv.repair_note({"bars": 1500, "symbol": "AAPL", "tf": "D"}, [dsv.Finding(found[0].code, "", found[0].sentence)])
    assert "bar.ta.sma('close', 150)" in note


def test_the_check_line_of_a_reply_holds_no_code():
    found = door_lints.lints("js", THREE_AVERAGES, "a trend filter")
    line = dsv.off_line({"bars": 1500, "symbol": "AAPL", "tf": "D"}, [dsv.Finding(x.code, "", x.sentence) for x in found])
    assert "50, 150 and 200-bar average lengths" in line
    assert not words.reads_as_code(line) and "`" not in line


def test_CONTROL_lengths_that_are_settings_are_no_finding():
    assert not [x for x in door_lints.lints("js", AS_SETTINGS, "a trend filter") if x.code == "hardcoded-length"]


def test_a_sentence_that_cannot_be_read_is_said_in_general_never_as_found():
    for sentence in ("its length `someNewShape(of, 30)` is fixed in the code, not a setting", "", None):
        said = dsv.member_sentence(dsv.Finding("hardcoded-length", "", sentence))
        assert said == words.HARDCODED_GENERAL


def test_the_length_is_the_calls_first_whole_number_and_a_call_is_said_once():
    # Bollinger Bands take (source, length, multiplier): 3 is the multiplier
    f = dsv.Finding("hardcoded-length", "", "its length `bar.ta.bb('close', 20, 3)` is fixed in the code, not a setting")
    assert words.fixed_lengths(f.sentence) == [("20", "Bollinger Bands")]
    assert dsv.member_sentence(f) == "the 20-bar Bollinger Bands length is fixed in the script, not a setting"
    # the same call named twice is said once
    twice = "its lengths `bar.ta.atr(14)`, `bar.ta.atr(14)` are fixed in the code, not a setting"
    assert words.fixed_lengths(twice) == [("14", "ATR")]


def test_the_distance_from_high_finding_is_said_without_the_index():
    lint = "it reads the window high one bar back ([1]), so a bar at the high does not read 0 as asked"
    assert words.reads_as_code(lint)
    said = dsv.member_sentence(dsv.Finding("from-high-lagged", "", lint))
    assert said == words.FROM_HIGH_SAID and "[1]" not in said and not words.reads_as_code(said)
    assert "does not read 0 as asked" in said


@pytest.mark.parametrize("reason, part", [
    ("`bgcolor`'s colour is an expression this door cannot carry yet", "the background shading"),
    ("`barcolor` reads a series this door cannot carry", "the candle colouring"),
    ("`label.new` is called inside a loop", "a label"),
    ("`plotshape`'s text is not a constant", "a marker"),
])
def test_a_part_the_chart_does_not_draw_is_named_by_what_the_member_would_see(reason, part):
    f = dsv.check_withheld({"withheld": [f"`{reason.split('`')[1]}` (line 34) is not drawn: {reason}"]})[0]
    assert "this door" in f.sentence or "`" in f.sentence                      # (the finding itself holds the door's text)
    said = dsv.member_sentence(f)
    assert said == f"the chart does not draw part of it: {part}"
    assert "door" not in said and "`" not in said


def test_CONTROL_a_withheld_part_with_no_known_name_is_said_in_general():
    for sentence in ("the chart does not draw part of it", "the chart does not draw part of it (`strategy.entry` is not a drawing)"):
        assert dsv.member_sentence(dsv.Finding(dsv.PAINT_WITHHELD, "", sentence)) == words.WITHHELD_GENERAL


def test_CONTROL_other_findings_are_said_as_found():
    """Only the three whose sentence holds code are reworded: a marker's name in a finding is the member's own label."""
    for code, sentence in (("plots-empty", "`Trailing stop` has no value on any bar"),
                           ("never-fires", "`Follow-through day` never fired"),
                           ("inert-setting", "its setting Bandwidth changes nothing on the chart")):
        assert dsv.member_sentence(dsv.Finding(code, "", sentence)) == sentence
    # (2026-12-22) ...and the six whose sentence holds the check's own vocabulary (`tests/test_member_words_are_plain.py`)
    assert set(words.MEMBER_WORDS) == {"hardcoded-length", "from-high-lagged", "paint-withheld", "day-from-one-bar",
                                       "each-reads-latest", "fallback-early", "candle-handwritten", "hardcoded-asked",
                                       "lookahead",
                                       # (2026-12-22) the two offers about the look (`tests/test_polish_cheap_wins.py`)
                                       "marks-crowded", "level-off-view"}
    assert all(code in dsv.MEMBER_FACTS for code in words.MEMBER_WORDS)

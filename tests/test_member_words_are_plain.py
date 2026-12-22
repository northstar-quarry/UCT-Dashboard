"""(2026-12-22, rig grades: "jargon") WHAT THE CHECK SAYS TO A MEMBER HOLDS NONE OF THE CHECK'S OWN VOCABULARY.

Two sentences reached members of the Create an Indicator tab in the check's words: the finding `day-from-one-bar`
("it takes the day's low or high from one bar ...") and the table's placement ("the corner that hides the fewest
bars"). Both are said plainly now (`door_finding_words`, `tablePlace.js`), and this file fails when a member's
sentence holds a finding's code, "self-check", "lint", "bar index", NaN, undefined, null or "fewest bars".

The sentence the repair call reads is not a member's and stays technical (the control below)."""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from api.services import door_finding_words as words
from api.services import door_lints
from api.services import door_self_verify as dsv

ROOT = Path(__file__).resolve().parents[1]
AUTHORING = ROOT / "app" / "src" / "components" / "chart" / "builder" / "authoring"
FACTS = {"bars": 390, "sym": "AAPL", "tf": "5"}
#: a finding's code, anywhere a member could read it (every code a check can raise, and every lint's)
CODES = sorted(set(dsv.MEMBER_FACTS) | set(door_lints.REPAIRS) | set(words.MEMBER_WORDS))
CODE_SAID = re.compile(r"(?<![\w-])(?:" + "|".join(re.escape(c) for c in CODES) + r")(?![\w-])")

#: each reworded finding with a sentence of the kind its check writes (the repair call's own words)
AS_FOUND = {
    "hardcoded-length": "its lengths `bar.ta.sma('close', 50)`, `bar.ta.sma('close', 200)` are fixed in the code, not a setting",
    "from-high-lagged": "it reads the window high one bar back ([1]), so a bar at the high does not read 0 as asked",
    "paint-withheld": "the chart does not draw part of it (`bgcolor`'s colour is an expression this door cannot carry yet)",
    "day-from-one-bar": "it takes the day's low or high from one bar, so on an intraday chart it shows that bar's and not the day's",
    "each-reads-latest": "it reads the LATEST-only earnings read, which marks one report, though every report was asked",
    "fallback-early": ("its fallback anchor fires before the latest report is known (a bar count or the read still empty), "
                       "so it draws for years and then restarts"),
    "candle-handwritten": ("it tests the candlestick pattern with its own open/close rule and not UCT's catalogue, so it "
                           "can count bars that are not the pattern"),
    "hardcoded-asked": "the number 20 you named is fixed in the code, not a setting",
    "lookahead": ("`Trend` changes its past values when newer bars arrive (look-ahead: bar 212 reads None with the newer "
                  "bars and 101.5 without them)"),
    # (2026-12-22) the two offers about the look (`door_self_verify.check_crowded`, `check_level_view`)
    "marks-crowded": ("`Up` marks 90 of 260 bars, in runs; if the chart reads as crowded, it can mark only the first bar "
                      "of each run instead (ask for one mark per occurrence)"),
    "level-off-view": ("`Pivot` at 512.4 sits above the bars in view (480.1 to 495.6), so it is off the chart; turn off "
                       "Scale price chart only in Chart Settings, or zoom out, to see it"),
}


def not_plain(text) -> list:
    """What in this text is the check's vocabulary: its words (`MACHINE_WORDS`), a finding's code, or code."""
    found = list(words.machine_words(text)) + CODE_SAID.findall(text if isinstance(text, str) else "")
    return found + (["<code>"] if words.reads_as_code(text) else [])


def said_to_member(code: str, sentence) -> str:
    return dsv.member_sentence(dsv.Finding(code, "", sentence))


# ── the rail can fail: it reads each word it names, and passes a plain sentence ──
@pytest.mark.parametrize("text, hit", [
    ("the day-from-one-bar finding stands", "day-from-one-bar"), ("UCT's self-check found it", "self-check"),
    ("a lint found it", "lint"), ("two lints found it", "lints"), ("the bar index is wrong", "bar index"),
    ("its value is NaN on the first bars", "NaN"), ("the level is undefined there", "undefined"),
    ("the value is null there", "null"), ("the corner that hides the fewest bars", "fewest bars"),
    ("bar 212 reads None with the newer bars", "None"), ("it reads the LATEST-only earnings read", "LATEST"),
    ("its fallback anchor fires early", "fallback"), ("fixed in the code, not a setting", "the code"),
    ("the hardcoded-length finding", "hardcoded-length"), ("it is a look-ahead", "look-ahead"),
])
def test_the_rail_reads_each_machine_word(text, hit):
    assert hit in not_plain(text)


@pytest.mark.parametrize("text", [
    "so none of it shows on the chart",                                  # "none" is a word; `None` is a value
    "it marks only the latest earnings report, though every report was asked",
    "the 50, 150 and 200-bar average lengths are fixed in the script, not settings",   # "200-bar" is no code
    "the splint held, and the flint did not",                            # "lint" inside a word
    "it measures from the high of the bars before the current one",
])
def test_CONTROL_plain_words_pass_the_rail(text):
    assert not_plain(text) == []


def test_CONTROL_the_sentences_the_checks_write_would_fail_the_rail():
    """What was said before: seven of the eleven hold the check's vocabulary or code, so the rail below is not vacuous."""
    failing = {code for code, sentence in AS_FOUND.items() if not_plain(sentence)}
    assert failing == set(AS_FOUND) - {"day-from-one-bar", "paint-withheld", "marks-crowded", "level-off-view"}
    # (2026-12-22) the two offers about the look held no listed word either ("in runs", "one mark per occurrence", a
    # chart setting named and not explained): their sentences are pinned in `tests/test_polish_cheap_wins.py`
    assert "in runs" in AS_FOUND["marks-crowded"] and "bars in view" in AS_FOUND["level-off-view"]
    # these two held no listed word ("one bar", "this door"): each has its sentence pinned (the next test,
    # `tests/test_door_finding_words.py`)
    assert "one bar" in AS_FOUND["day-from-one-bar"] and "this door" in AS_FOUND["paint-withheld"]


# ── the findings ──
def test_THE_CASE_the_days_low_from_one_candle_is_said_plainly():
    lint = [x for x in door_lints.lints("js", "compute(bar) { const r = bar.close - bar.low; return { r } }",
                                        "position size with a stop at today's low", "5") if x.code == "day-from-one-bar"]
    assert len(lint) == 1 and lint[0].sentence == AS_FOUND["day-from-one-bar"]
    said = said_to_member(lint[0].code, lint[0].sentence)
    assert said == ("it takes the day's low or high from a single candle, so on an intraday chart it shows that one "
                    "candle's low or high and not the whole day's")
    assert said == words.DAY_FROM_ONE_CANDLE_SAID and "one bar" not in said and "bar's" not in said
    line = dsv.off_line(FACTS, [dsv.Finding(lint[0].code, "", lint[0].sentence)])
    assert line.startswith("UCT's check on ") and line.endswith(f": {said}.")
    assert not_plain(line) == []


def test_every_reworded_finding_has_a_sentence_here():
    assert set(AS_FOUND) == set(words.MEMBER_WORDS)
    assert all(code in dsv.MEMBER_FACTS and dsv.MEMBER_FACTS[code] is words.MEMBER_WORDS[code] for code in words.MEMBER_WORDS)


@pytest.mark.parametrize("code", sorted(words.MEMBER_WORDS))
@pytest.mark.parametrize("shape", ["found", "empty", "none", "code"])
def test_THE_RAIL_no_member_sentence_holds_the_checks_vocabulary(code, shape):
    """Each reworded finding, for the sentence its check writes and for one it cannot read (the general form)."""
    sentence = {"found": AS_FOUND[code], "empty": "", "none": None,
                "code": f"{code}: bar.ta.sma('close', 50) is NaN at bar index 3 (self-check lint)"}[shape]
    said = said_to_member(code, sentence)
    assert said and said != dsv.NOT_AS_EXPECTED and dsv.member_safe(said)
    assert not_plain(said) == [], said
    assert not_plain(dsv.off_line(FACTS, [dsv.Finding(code, "", sentence)])) == []


@pytest.mark.parametrize("code, sentence, said", [
    ("each-reads-latest", AS_FOUND["each-reads-latest"], "it marks only the latest earnings report, though every report was asked"),
    ("fallback-early", AS_FOUND["fallback-early"],
     "it starts its line before the latest earnings report is known, so the line runs for years and then starts over"),
    ("candle-handwritten", AS_FOUND["candle-handwritten"],
     "it uses its own rule for the candlestick pattern and not UCT's definition of it, so it can count candles that are not the pattern"),
    ("hardcoded-asked", AS_FOUND["hardcoded-asked"], "the number 20 you named is fixed in the script, not a setting"),
    ("hardcoded-asked", "the numbers 10, 20 and 30 you named are fixed in the code, not settings",
     "the numbers 10, 20 and 30 you named are fixed in the script, not settings"),
    ("hardcoded-asked", "something else entirely", "a number you named is fixed in the script, not a setting"),
    ("lookahead", AS_FOUND["lookahead"], "`Trend` changes its past values when newer candles arrive"),
    ("lookahead", "something else entirely", "a line changes its past values when newer candles arrive"),
])
def test_the_other_findings_said_in_the_checks_words_are_plain_too(code, sentence, said):
    assert said_to_member(code, sentence) == said


def test_the_asked_number_is_the_one_the_lint_found():
    lint = [x for x in door_lints.lints("js", "compute(bar) { const v = bar.close > bar.ta.highest('high', 20) ? 1 : 0; return { v } }",
                                        "mark a close above the 20 day high") if x.code == "hardcoded-asked"]
    for x in lint:                                     # (when the lint fires on this build, its number is the one said)
        assert said_to_member(x.code, x.sentence) == x.sentence.replace("fixed in the code", "fixed in the script")


def test_CONTROL_the_repair_call_still_reads_the_checks_own_sentence():
    f = dsv.Finding("day-from-one-bar", "", AS_FOUND["day-from-one-bar"])
    note = dsv.repair_note(FACTS, [f], lane="js")
    assert AS_FOUND["day-from-one-bar"] in note and door_lints.REPAIRS["day-from-one-bar"] in note
    assert words.DAY_FROM_ONE_CANDLE_SAID not in note


def test_CONTROL_a_finding_with_no_entry_is_said_as_found():
    for code, sentence in (("first-event-latch", "it anchors on the FIRST event and never moves to a newer one, though the latest one was asked"),
                           ("inert-setting", "its setting Bandwidth changes nothing on the chart")):
        assert code not in words.MEMBER_WORDS and said_to_member(code, sentence) == sentence


# ── the table's corner ──
def _js_strings(name: str) -> dict:
    """The exported string constants of an authoring module, with `${NAME}` filled from the same file."""
    text = (AUTHORING / name).read_text(encoding="utf-8")
    found = {m.group(1): m.group(3) for m in re.finditer(r"(?m)^export const ([A-Z_]+) = (['`])(.*)\2\s*$", text)}
    return {k: re.sub(r"\$\{([A-Z_]+)\}", lambda m: found[m.group(1)], v) for k, v in found.items()}


def test_THE_CASE_the_tables_corner_is_said_plainly():
    said = _js_strings("tablePlace.js")
    assert said["MOVED_CORNER_LINE"] == ("The table sits in whichever corner covers the least of your chart, so it may not "
                                         "be the corner named here.")
    assert said["FREE_CORNER_LINE"].startswith("The table sits in whichever corner covers the least of your chart. ")
    for name in ("MOVED_CORNER_LINE", "FREE_CORNER_LINE", "KEPT_CORNER_LINE", "LEAST_COVERED"):
        assert not_plain(said[name]) == [] and "hides" not in said[name] and "bars" not in said[name], name


def test_THE_RAIL_no_table_sentence_a_member_or_the_writer_reads_says_fewest_bars():
    """The reply's two lines, the read-back's word for a table nobody placed, and the script contract the writer copies."""
    tables = (AUTHORING / "tables.js").read_text(encoding="utf-8")
    auto = re.search(r"(?m)^\s*auto: '([^']+)',\s*$", tables)
    assert auto and auto.group(1) == "corner that covers the least"
    contract = (ROOT / "api" / "data" / "script_lane_contract.md").read_text(encoding="utf-8")
    row = next(line for line in contract.splitlines() if "moves it as the chart pans" in line)
    assert "whichever corner covers the least of the chart" in row
    code_only = lambda text: "\n".join(line.split("//", 1)[0] for line in text.splitlines())   # noqa: E731 -- a comment is no member's
    for text in (code_only((AUTHORING / "tablePlace.js").read_text(encoding="utf-8")), code_only(tables), contract):
        assert not re.search(r"fewest\s+bars|hides\s+the\s+fewest", text, re.I)

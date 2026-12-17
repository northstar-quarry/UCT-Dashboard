"""(2026-12-16, capability J004) A candlestick pattern the catalogue names is read from the catalogue."""
import json
from pathlib import Path

from api.services import door_lints
from api.services import door_self_verify as dsv

HAND = """indicator({ name: 'Morning star', pane: 'price', outputs: { s: { type: 'marker' } },
  compute(bar) { const a = bar.past(bar.close, 2) < bar.past(bar.open, 2), up = bar.close > bar.open
    return { s: a && up } } })"""
CATALOGUE = """indicator({ name: 'Morning star', pane: 'price', outputs: { s: { type: 'marker' } },
  compute(bar) { const c = bar.ta.candles()   // open: bar.open
    return { s: c.matches.includes('morning-star') } } })"""
ASK = "After a morning star, how often is the stock higher 5 days later? Mark each one and show the hit rate"


def codes(built, words, lane="js"):
    return [x.code for x in door_lints.lints(lane, built, words)]


def test_a_named_pattern_written_by_hand_is_sent_back_and_the_catalogue_read_is_not():
    assert "candle-handwritten" in codes(HAND, ASK)
    assert "candle-handwritten" not in codes(CATALOGUE, ASK)
    # the call inside a comment is not the call
    assert "candle-handwritten" in codes(HAND + "\n// bar.ta.candles() would do it", ASK)


def test_the_members_own_definition_a_general_word_or_another_lane_is_left_alone():
    assert "candle-handwritten" not in codes(HAND, "Mark a hammer: lower wick at least 2x the body")
    assert "candle-handwritten" not in codes(HAND, "Heikin Ashi candlesticks coloured by trend")
    assert "candle-handwritten" not in codes(HAND, "mark bars closing above the open")
    assert "candle-handwritten" not in codes(HAND, ASK, lane="pine")


def test_the_names_are_the_tools_own_trigger_less_its_general_words():
    path = Path(door_lints.__file__).resolve().parents[2] / "app/src/components/chart/engine/jsLane/helperTable.json"
    when = json.loads(path.read_text(encoding="utf-8"))["gated"]["candles"]["when"]
    assert when.startswith(door_lints._CANDLE_GENERAL)                 # moved: this lint would go silent
    assert door_lints._NAMED_CANDLE.search("a bullish engulfing bar") and not door_lints._NAMED_CANDLE.search("candlestick chart")


def test_the_finding_is_repaired_once_and_said_to_the_member_in_plain_words():
    lint = next(x for x in door_lints.lints("js", HAND, ASK) if x.code == "candle-handwritten")
    found = dsv.Finding(lint.code, "", lint.sentence)
    assert door_lints.CANDLE_CATALOGUE_REPAIR in dsv.repair_note({}, [found])
    said = dsv.member_sentence(found)
    assert dsv.member_safe(said) and "bar.ta" not in said

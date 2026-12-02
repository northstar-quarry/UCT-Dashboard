"""⭐⭐ Leftovers of #3743 (review, 2026-12-02): questions the stated-reading gate still refused that are the model's.

  * A current level: a recorded word that is not the recorded LINE ("saved as a template", "saved to your alerts",
    "shaded each day it holds", "stored with your layout ... nightly") is the model's. Refused only on an either/or
    between the current level and the recorded line, choices that split them, the current level beside a recorded
    LINE, or "which read".
  * A ratio: one ticker "on top of the chart" is where it is drawn; "the ratio's colour" is the colour's.
  * The McClellan Summation: one universe named in passing ("NYSE-hours session", "US-wide market breadth") and
    "which index line" are the model's; TWO universes named, or "which universe/market/exchange", is the alternatives.
  * The double bottom: "the second low's arrow" and "how many bars ... should the shading cover" are the drawing's.
Every probe text below is the reviewer's, word for word; the refused controls prove each narrowed rule still fires.
"""
from __future__ import annotations

import pytest

from api.services import door_readings
from tests.test_door_sweep_themes_b_e import clarify, refused_by


def q(text, choices=(), reply="Quick question."):
    return clarify(text, list(choices), reply)


PASSES = [
    ("dark pool level", q("Should today's dark pool level be saved as a template?")),
    ("max pain level", q("Do you want an alert on the latest max pain, saved to your alerts?")),
    ("dark pool level", q("Should the latest dark pool zone be shaded each day it holds?")),
    ("max pain level", q("Should the current max pain line be stored with your layout so it reloads nightly?")),
    ("aapl/spy", q("Do you want AAPL on top of the chart as an overlay with the ratio in a pane?")),
    ("mstr/ibit", q("Should I flip the ratio's colour when it falls below its average?")),
    ("mcclellan summation", q("Should the summation line be drawn on the NYSE-hours session only, or full day?")),
    ("mcclellan summation",
     q("Do you want the summation index from the whole US-wide market breadth, plotted with a zero line?")),
    ("mcclellan summation crossing its 10-day",
     q("Which index line should the 10-day average follow, the summation itself or its oscillator?")),
    ("double bottom undercut", q("Should the second low's arrow sit below the first low's arrow?")),
    ("double bottom undercut", q("How many bars between the two lows should the shading cover?")),
    # one guard each (no guard is proved by a probe another guard also saves)
    ("double bottom undercut", q("Should the second low's label sit below the first low?")),
    ("double bottom undercut", q("Should the arrow for the second low sit below the first low's arrow?")),
    ("mstr/ibit", q("Should the label go at the top of the ratio's pane?")),
    ("max pain level", q("Should the current max pain line be dashed?",
                         ["Today's level, saved with your layout", "Plain"])),
]


@pytest.mark.parametrize("words,question", PASSES, ids=[
    "saved-as-template", "saved-to-alerts", "shaded-each-day", "stored-with-layout", "ticker-on-top-of-chart",
    "ratios-colour", "nyse-hours", "us-wide-breadth", "which-index-line", "second-lows-arrow", "shading-cover",
    "second-lows-label", "first-lows-arrow", "top-of-ratios-pane", "one-choice-both-words"])
def test_THE_FIX_a_question_that_is_not_the_reading_passes(words, question):
    assert door_readings.readings(words), words                       # the word IS read: the gate is in play
    assert refused_by(door_readings.check_questions, question, words) is None


REFUSED = [
    ("max pain level", q("Should max pain be today's value or its history?")),
    ("max pain level", q("Should I draw the current max pain, the recorded max pain line, or both?")),
    ("max pain level", q("Should I draw the current max pain, the line UCT saved, or both?")),
    ("max pain level", q("Which max pain should I draw?", ["Today's strike", "The strike each session"])),
    ("mstr/ibit", q("Should I flip the ratio so IBIT is divided by MSTR?")),
    ("mcclellan summation", q("Should the summation follow the NYSE or Nasdaq breadth?")),
    ("mcclellan summation", q("Which universe should the summation cover?")),
    ("double bottom undercut", q("Must the second low sit below the first low?")),
    ("double bottom undercut", q("How many bars between the two lows?")),
    ("double bottom undercut", q("How many bars should separate the two lows?")),
]


@pytest.mark.parametrize("words,question", REFUSED, ids=[
    "today-or-history", "current-beside-recorded-line", "current-beside-line-uct-saved", "choices-split",
    "flip-the-ratio", "nyse-or-nasdaq", "which-universe", "second-below-first", "bars-between-lows",
    "bars-separate-lows"])
def test_CONTROL_the_narrowed_rules_still_refuse_the_alternatives(words, question):
    got = refused_by(door_readings.check_questions, question, words)
    assert got is not None and got.gate == door_readings.GATE


def test_the_choices_split_only_when_one_names_today_and_ANOTHER_the_recorded_line():
    assert door_readings._split(["Today's strike", "The strike each session"])
    assert not door_readings._split(["Today's level, saved with your layout", "Plain"])
    assert not door_readings._split([])
    assert not door_readings._split(["The strike each session", "Plain"])        # no choice names today

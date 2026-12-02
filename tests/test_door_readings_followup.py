"""⭐⭐ Follow-up of #3712 (re-review, 2026-12-02): the stated-reading gate after the coordinator's rulings.

  1. FAIL SOFT: envelope:asked-a-stated-reading may refuse attempts 1..n-1; on the LAST attempt the question ships as
     asked, never a dead end (the ruling for every wording gate; #3701 brings the door's shared helper).
  2. A question asks what a word MEANS only when the word is its subject (the define word on the term).
  3. Ordinary questions that name the word pass: invert the colours, "which way" for shading, arrows spaced, a stop
     below the second low, a look-back mentioned in passing, "widest-looking candles".
  4. The clear ways of offering the alternatives are refused: on top of the ratio, beat the prior 7 or the largest of 7,
     a year of 250 or 260 bars, how big an undercut, today's or the saved line, US-wide or the NYSE.
  5. The morning star's star has a range (the detector skips a bar with none), and the detector's confidence floor is
     said as not built.
Every text below is the reviewer's probe, word for word.
"""
from __future__ import annotations

import json
import random

import pytest

from api.services import ast_interpret
from api.services import definition_conversation as dc
from api.services import door_readings
from api.services import trader_terms
from tests.test_door_sweep_themes_b_e import (DAILY, T143_Q, bar, clarify, create, fires, op, patch, refused_by,
                                              sym)
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name


def q(text, choices=(), reply="Quick question."):
    return clarify(text, list(choices), reply)


# ═══ 1. fail soft on the last attempt ════════════════════════════════════════════════════════════════════════════════

def test_FAIL_SOFT_the_gate_refuses_before_the_last_attempt_and_ships_the_question_on_it():
    assert refused_by(door_readings.check_questions, T143_Q, "mstr/ibit") is not None
    assert refused_by(lambda e, m: door_readings.check_questions(e, m, final=True), T143_Q, "mstr/ibit") is None
    assert door_readings.asked_about(T143_Q, "mstr/ibit")["id"] == "ratio"


def test_FAIL_SOFT_AT_THE_DOOR_a_question_asked_twice_ships_on_the_last_attempt(conv, clean_env, model):
    """The model asks about the ratio on both attempts: the first is refused (a repair), the last ships the question."""
    client = model([emits(T143_Q), emits(T143_Q)])
    r = conv.converse("mstr/ibit", user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert r["ok"] is True and r["disposition"] == "clarify", (r.get("gate"), r.get("diagnostic"))
    repair = json.dumps(client.calls[1]["messages"], default=str)
    assert "ONE stated reading" in repair                                   # attempt 1 WAS refused, with the build


def test_FAIL_SOFT_CONTROL_a_build_on_the_repair_still_wins(conv, clean_env, model):
    built = patch(create([{"key": "ratio", "label": "MSTR / IBIT", "tree": op("/", sym("MSTR"), sym("IBIT"))}],
                         placement="pane", name="MSTR / IBIT"),
                  reply="MSTR's close divided by IBIT's close, each read by name. Ask for IBIT / MSTR to flip it.")
    client = model([emits(T143_Q), emits(built)])
    r = conv.converse("mstr/ibit", user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 2


# ═══ 2 + 3. ordinary questions that name the word are the model's ════════════════════════════════════════════════════

PASSES = [
    ("HVE and pocket pivots", q("What does pocket pivot mean to you here, alongside HVE?")),
    ("wr7 bars and a trailing stop", q("For the stop beside WR7, which rule: 2 ATR or 3 ATR?")),
    ("HVE markers with an alert", q("Which version of the HVE alert do you want, once or every bar?")),
    ("double bottom with undercut and a target",
     q("What should the target for the double bottom mean: the neckline or a 2R move?")),
    ("mstr/ibit", q("Should I invert the colours of the MSTR/IBIT line when it falls?")),
    ("mstr/ibit", q("Do you want MSTR/IBIT plotted against its 50-day average, which way: above or below shading?")),
    ("double bottom with undercut on spy",
     q("Do you want the double bottom drawn on SPY's chart and how many bars apart should the arrows be spaced?")),
    ("double bottom undercut with a stop",
     q("For the double bottom undercut, should the stop go 1% below the second low?", ["1% below", "At the low"])),
    ("HVE HVY markers with an alert", q("Alert on HVE only, or on HVY too? Note HVY looks back 252 bars.", ["HVE", "Both"])),
    ("wr7 bars", q("Should WR7 bars be the widest-looking candles, coloured orange?", ["Orange", "Default"])),
    ("double bottom undercut and RSI divergence",
     q("For the RSI divergence, should it compare the RSI at the two pivot lows?", ["Yes", "No"])),
    ("mcclellan summation index above zero",
     q("Should the summation index line be shaded above zero for all listed stocks view or kept plain?")),
    ("mcclellan summation with a 10 day ma", q("Which moving average type for the summation index: SMA or EMA?", ["SMA", "EMA"])),
    ("max pain level", q("Should the current max pain level be a dashed line?")),
]


@pytest.mark.parametrize("words,question", PASSES, ids=[
    "pocket-pivot-mean", "stop-which-rule", "alert-version", "target-mean", "invert-colours", "which-way-shading",
    "arrows-spaced", "stop-below-second-low", "hvy-looks-back", "widest-looking", "rsi-pivot-lows", "all-listed-shading",
    "summation-ma-type", "current-dashed"])
def test_THE_FIX_a_question_about_something_else_that_names_the_word_passes(words, question):
    assert door_readings.readings(words), words                       # the word IS read: the gate is in play
    assert refused_by(door_readings.check_questions, question, words) is None


# ═══ 4. the clear ways of offering the alternatives are refused ═════════════════════════════════════════════════════

REFUSED = [
    ("mstr/ibit", q("Do you want MSTR/IBIT or IBIT/MSTR?", ["MSTR/IBIT", "IBIT/MSTR"])),
    ("mstr/ibit", q("Should MSTR be on top or bottom of the ratio?", ["MSTR on top", "IBIT on top"])),
    ("wr7 bars", q("For WR7, should the range beat the prior 7 bars or be the largest of the 7 including today?")),
    ("HVE HVY HVQ markers", q("For HVY, a year of 250 or 260 bars?", ["250", "260"])),
    ("mcclellen summation", q("US-wide or just the NYSE summation?", ["US", "NYSE"])),
    ("max pain lvl", q("Should max pain be today's value only, or the line UCT saved each night?")),
    ("double bottom where the 2nd low undercuts the 1st a little", q("How big an undercut counts: 1%, 2% or 3%?", ["1%", "2%", "3%"])),
    ("mstr/ibit", q("Which goes on top?", ["MSTR on top", "IBIT on top"])),
    ("max pain lvl", q("Should max pain be the current strike, or the one UCT stored after the close?")),
]


@pytest.mark.parametrize("words,question", REFUSED, ids=[
    "both-orders", "on-top", "wr7-beat-or-largest", "hvy-250-or-260", "us-or-nyse", "today-or-saved", "how-big-undercut",
    "ticker-on-top", "current-or-stored"])
def test_THE_FIX_a_question_offering_the_readings_alternatives_is_refused(words, question):
    got = refused_by(door_readings.check_questions, question, words)
    assert got is not None and got.gate == door_readings.GATE


@pytest.mark.parametrize("term,said", [
    (r"\bwr\s?7s?\b", "What should a WR7 bar mean here?"),
    (r"\bhv[eyq]s?\b", "What should HVE, HVY and HVQ mark?"),
    (r"\bhv[eyq]s?\b", "What does HVE mean to you?"),
    (r"\bwr\s?7s?\b", "Tell me which reading of WR7 you use."),
    (r"\bwr\s?7s?\b", "Please define WR7."),
])
def test_THE_RULE_a_define_word_ON_the_term_still_asks_what_it_means(term, said):
    assert door_readings.defines(term, said)


# ═══ 5. the morning star's star has a range ═════════════════════════════════════════════════════════════════════════

def _random_bars(n, seed):
    rnd = random.Random(seed)
    out = []
    for _ in range(n):
        o = round(rnd.uniform(90, 110), 1)
        c = round(o + rnd.choice([-1, 1]) * rnd.choice([0, 0.1, 0.5, 1, 2, 4]), 1)
        h = max(o, c) + rnd.choice([0, 0, 0.2, 1, 3])
        lo = min(o, c) - rnd.choice([0, 0, 0.2, 1, 3])
        out.append({"o": o, "h": h, "l": lo, "c": c, "v": 1000})
    return out


def test_THE_FIX_the_morning_star_fires_exactly_where_the_house_detector_extracts_one():
    """On 20,000 random bars (zero-range stars, o = h = l = c, included) the tree and the detector's own extraction
    agree on every bar. CONTROL: without the star's range test they do not (the reviewer's 436 disagreements)."""
    from api.services.pattern_engine.detectors.candlestick import morning_star as det
    tree = trader_terms.firm_tree(trader_terms.term("morning_star"))
    bars = _random_bars(20000, 1)
    got = fires(tree, bars)
    want = [i >= 2 and det._try_extract(bars, i) is not None for i in range(len(bars))]
    assert sum(want) > 50 and got == want
    star_range = {"type": "op", "name": ">", "args": [{"type": "offset", "value": 1, "args": [{"type": "series", "name": "high"}]},
                                                      {"type": "offset", "value": 1, "args": [{"type": "series", "name": "low"}]}]}
    def drop(n):
        if isinstance(n, dict) and n.get("type") == "op" and n.get("name") == "&&":
            a, b = n["args"]
            if b == star_range:
                return drop(a)
            return {**n, "args": [drop(a), drop(b)]}
        return n
    without = drop(tree)
    assert without != tree
    assert [bool(x) for x in ast_interpret.interpret(without, bars)] != want


def test_THE_FIX_the_detectors_confidence_floor_is_said_as_not_built():
    from api.services.pattern_engine.detectors.candlestick import morning_star as det
    t = trader_terms.term("morning_star")
    assert det._CONFIDENCE_FLOOR == 50.0 and "confidence is at least 50" in t["not_built"]
    assert "high above its low" in t["definition"]
    zero_star = [bar(12, 12.1, 9.9, 10), bar(10.2, 10.2, 10.2, 10.2), bar(10.0, 11.6, 9.9, 11.5)]
    assert fires(trader_terms.firm_tree(t), zero_star)[-1] is False and det._try_extract(zero_star, 2) is None

"""2026-12-09 frontier run (509 own ideas): named states and remembered events go to the script lane first.

Nine of 26 graded failures were built on the formula lane, which cannot hold ordered transitions or an event kept until
something ends it. `output_budget.needs_state` reads them off their SHAPE (`_ORDERED_STATES`, `_REMEMBERED_UNTIL`).
Our own phrasings, written for this test.
"""
from __future__ import annotations

import pytest

from api.services import output_budget as ob

ROUTED = [
    "a pullback state: Trending, Pulling back (under the 10 EMA), Reset (touches the 21 EMA), Resumed",
    "consolidation detector with states: Trending, Coiling, Breakout up, Breakout down",
    "Mean reversion state: Oversold when RSI(2) under 10, Bounce when close is back above the 5 SMA, Exit when above the 20",
    "mark a climax when it is up 25% in 3 weeks, then switch to Sell watch for 10 bars",
    "a market direction state (Confirmed uptrend, Under pressure, Correction)",
    "track the last gap down that never filled and show it until it fills",
    "plot the opening gap as a zone until it is filled",
    "count distribution days and expire each one after 25 sessions",
    "the largest daily gain since the run began",
    "after a 52 week high breakout, track whether it gains 20% within 3 weeks",
    "keep a running list of the last 5 breakout prices and average them",
    "the median of the last 3 gaps up",
]
NEAR_MISSES = [
    "Mark options expiration Fridays and show the average OpEx week return",   # a calendar day, nothing kept
    "plot the 10, 20 and 50 day moving averages",
    "RSI 14 with a line at 70 and 30",
    "show the state of the market breadth as a line",                         # "state" as a plain noun
    "colour bars green when close is above the 21 EMA",
    "the 52 week high and how far price is from it",
    "the average range of the last 5 bars",                                    # last N BARS is a window, not a set
    "highest close of the last 20 days",
]


@pytest.mark.parametrize("ask", ROUTED)
def test_named_states_and_remembered_events_need_state(ask):
    assert ob.needs_state(ask) is True


@pytest.mark.parametrize("ask", NEAR_MISSES)
def test_CONTROL_plain_asks_and_near_misses_stay_on_the_formula_lane(ask):
    assert ob.needs_state(ask) is False


def test_never_raises():
    assert ob.needs_state(None) is False and ob.needs_state(12) is False


# ── a follow-up after a script build is its edit (the dock asked "change or new?" on these) ────────────────────────
MEAN_REV = """//@version=5
indicator("Mean reversion state", overlay=false)
th = input.float(10, "RSI(2) threshold")
r = ta.rsi(close, 2)
basis = ta.sma(close, 20)
dev = 2 * ta.stdev(close, 20)
oversold = close < basis - dev and r < th
plot(oversold ? 1 : 0, "State")
"""
COIL = """//@version=5
indicator("Consolidation states", overlay=true)
n = input.int(5, "Inside bars")
inside = high <= high[1] and low >= low[1]
plotshape(inside, "Inside bar", shape.circle)
"""
CHART = {"sym": "AAPL", "tf": "D"}


@pytest.mark.parametrize("prior,words", [
    (MEAN_REV, "change RSI(2) threshold to 5"), (COIL, "change to 7 bars"), (MEAN_REV, "allow 2%"),
    (COIL, "stop at 50%"), (MEAN_REV, "split by up and down days"), (COIL, "allow 8-25%"),
    (COIL, "require two inside bars in a row")])
def test_a_tuning_follow_up_after_a_script_is_its_edit(prior, words):
    from api.services import definition_conversation as dc
    carried = {"lane": "pine", "source": prior, "name": "x"}
    assert dc.carried_intent(words, carried, CHART) == dc.CARRIED_EDIT


@pytest.mark.parametrize("words", ["hmm", "draw something cool"])
def test_CONTROL_words_nothing_recognises_are_still_asked(words):
    from api.services import definition_conversation as dc
    assert dc.carried_intent(words, {"lane": "pine", "source": MEAN_REV, "name": "x"}, CHART) == dc.CARRIED_ASK


@pytest.mark.parametrize("words", ["show the 14 day RSI", "plot a vwap"])
def test_CONTROL_another_indicator_is_not_an_edit(words):
    from api.services import definition_conversation as dc
    assert dc.carried_intent(words, {"lane": "pine", "source": COIL, "name": "x"}, CHART) in (dc.CARRIED_ASK, dc.CARRIED_NEW)

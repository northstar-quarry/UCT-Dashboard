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
]
NEAR_MISSES = [
    "Mark options expiration Fridays and show the average OpEx week return",   # a calendar day, nothing kept
    "plot the 10, 20 and 50 day moving averages",
    "RSI 14 with a line at 70 and 30",
    "show the state of the market breadth as a line",                         # "state" as a plain noun
    "colour bars green when close is above the 21 EMA",
    "the 52 week high and how far price is from it",
]


@pytest.mark.parametrize("ask", ROUTED)
def test_named_states_and_remembered_events_need_state(ask):
    assert ob.needs_state(ask) is True


@pytest.mark.parametrize("ask", NEAR_MISSES)
def test_CONTROL_plain_asks_and_near_misses_stay_on_the_formula_lane(ask):
    assert ob.needs_state(ask) is False


def test_never_raises():
    assert ob.needs_state(None) is False and ob.needs_state(12) is False

"""#3751 follow-up (R1 / R2): a house reading or term yields to the member's words only on its OWN dimension.

R1: the double bottom, wr7 and HV readings are dropped only by a number set on what the reading itself measures (the
double bottom's undercut, rally, spacing, pivots and look-back; wr7's bar window; HV's look-back), never by another
indicator's "<N> day" (a moving average, a VWAP, an RSI, an ATR stop, an N-day low), and never by the reading's own
default (3% undercut, 5% rally, 60 bars, 5-bar pivots, 7, 252 / 63).
R2: the inside-day breakout's `unless` binds to the inside day; a break below something else (an exit under the
10 EMA) leaves the breakout.
"""
from __future__ import annotations

import pytest

from api.services import door_readings
from api.services import trader_terms

OTHER_INDICATORS = [
    "above the 50-day simple moving average", "50 day exponential moving average", "20 day vwap", "10 day wma",
    "with 14 day RSI above 30", "a 14 day ATR stop", "near a 20 day low",
    "only above the 200 day moving average", "with volume above its 50 day average", "when price is above the 200 day",
    "above the 50 day sma"]
LEAD = {"double_bottom_undercut": "double bottom undercut, ", "wide_range_7": "wr7 bars, ", "highest_volume": "hvq markers, "}


def ids(words):
    return [r["id"] for r in door_readings.readings(words)]


@pytest.mark.parametrize("rid", sorted(LEAD))
@pytest.mark.parametrize("other", OTHER_INDICATORS)
def test_R1_another_indicators_day_count_keeps_the_reading(rid, other):
    assert rid in ids(LEAD[rid] + other)


@pytest.mark.parametrize("words, rid", [
    ("double bottom undercut by up to 3%", "double_bottom_undercut"),            # the default undercut
    ("double bottom undercut with a 5% rally between", "double_bottom_undercut"),  # the default rally
    ("double bottom undercut with pivots of 5 bars", "double_bottom_undercut"),  # the default pivots
    ("double bottom undercut, lows within 60 bars", "double_bottom_undercut"),   # the default spacing
    ("double bottom undercut", "double_bottom_undercut"),
    ("wr7 over the last 7 bars", "wide_range_7"),
    ("wr7 wide range bars", "wide_range_7"),
    ("HVY over 252 bars", "highest_volume"),
    ("hvq markers when price is over the 200 day", "highest_volume"),
    ("highest volume in a year", "highest_volume"),
])
def test_R1_the_readings_own_default_keeps_it(words, rid):
    assert rid in ids(words)


@pytest.mark.parametrize("words, rid", [
    # the previous CONTROLs: the member's own numbers on the reading's own dimension
    ("double bottom undercut, lows within 30 bars and a 10% rally between", "double_bottom_undercut"),
    ("double bottom that undercuts the first by up to 1%, lows at most 20 bars apart", "double_bottom_undercut"),
    ("double bottom undercut on 3-bar pivots", "double_bottom_undercut"),
    ("double bottom undercut on 10 bar pivots", "double_bottom_undercut"),
    ("double bottom undercut with pivots of 3", "double_bottom_undercut"),
    ("double bottom undercut, lows within 40 bars", "double_bottom_undercut"),
    ("wr7 over the last 10 bars", "wide_range_7"),
    ("wr7 over the last 10 days", "wide_range_7"),
    ("Show HVY over 250 or 500 bars", "highest_volume"),
    ("hvq over the last 100 days", "highest_volume"),
    ("HVY over 200 days", "highest_volume"),
    # each dimension alone
    ("double bottom undercut of 2%", "double_bottom_undercut"),
    ("double bottom, 2% undercut", "double_bottom_undercut"),
    ("double bottom undercut with a rally of 8%", "double_bottom_undercut"),
    ("double bottom undercut with an 8% rally", "double_bottom_undercut"),
    ("double bottom undercut, lows 30 bars apart", "double_bottom_undercut"),
    ("double bottom undercut, spacing of 30", "double_bottom_undercut"),
    ("double bottom undercut, 3 bars either side", "double_bottom_undercut"),
    ("double bottom undercut over the last 120 bars", "double_bottom_undercut"),
    ("wr7 with a 10 bar window", "wide_range_7"),
    ("HVY with a 200 day lookback", "highest_volume"),
])
def test_R1_CONTROL_a_number_on_the_readings_own_dimension_drops_it(words, rid):
    assert rid not in ids(words)


def tids(words):
    return [h["id"] for h in trader_terms.found(words)]


@pytest.mark.parametrize("words", [
    "inside day breakout; exit if it breaks below the 10 ema",
    "inside day breakout, exit on a break below the 20 day moving average",
    "inside day breakout, stop below the inside day low",
    "inside day breakout with the inside day low as the stop",
    "go long on an inside day breakout, short the failure",
    "inside day breakout, only when not below the open",
    "price breaks the inside day to the upside",
])
def test_R2_a_break_below_something_else_keeps_the_breakout(words):
    assert "inside_day_breakout" in tids(words)


@pytest.mark.parametrize("words", [
    "inside day breakout, or a break below the inside day low",
    "short when price breaks the inside day low",
    "alert on a break of the inside day low",
    "price breaks the inside day to the downside",
    "inside day break of the low",
    "inside day breakdown",
])
def test_R2_CONTROL_a_break_of_the_inside_day_down_is_not_the_breakout(words):
    assert "inside_day_breakout" not in tids(words)

"""The conversation pre-flight never refuses a TIMEFRAME by word match (lane L, 2026-12-11).

Root cause: ``conversation_preflight.check`` (and the browser's copy, ``preflight.js``) refused any request whose words
named a timeframe LOWER than the chart's, or one off the calculation ladder, with no model call ("This asks for the
daily timeframe, which is finer than this weekly chart ..."). Word matching cannot tell the ask from its context, so it
refused servable work: marking where the weekly bar was an inside week on a weekly chart, a 120-minute ``tf`` read on a
5-minute chart, a lower-timeframe idea whose nearest build the model can name. A named timeframe is the model's to
read (the prompt's "A TIMEFRAME THE REQUEST NAMES WINS OVER THE CHART'S" rule); the post-call scope gates bound what a
BUILT tree may read. The refusal that blocks something truly unservable (an ambiguous index / commodity spelling) stays.

Synthetic phrasings only.
"""
from __future__ import annotations

import pytest

from api.services import conversation_preflight as cp
from api.services import data_registry


@pytest.mark.parametrize("message,chart", [
    # a finer timeframe named on a higher chart: the model marks it on this chart's bars, or says what it can build
    ("Flag the daily candles where the weekly bar was an inside week", {"sym": "SPY", "tf": "W"}),
    ("I want to use daily bars for the RSI", {"sym": "SPY", "tf": "W"}),
    ("sum the 5 minute up volume minus down volume for each daily bar", {"sym": "AAPL", "tf": "D"}),
    ("use the 1 minute bars", {"sym": "AAPL", "tf": "5m"}),
    ("switch to the 15 minute bars", {"sym": "AAPL", "tf": "D"}),
    ("use weekly RSI", {"sym": "AAPL", "tf": "M"}),
    # off the calculation ladder but servable as a `tf` read (tfIntradayCodes 120 / 240)
    ("use the 2 hour bars", {"sym": "AAPL", "tf": "5m"}),
    ("plot the 4 hour close using 4 hour bars", {"sym": "AAPL", "tf": "15m"}),
])
def test_a_named_timeframe_is_never_refused_before_the_model(message, chart):
    assert cp.check(message, chart) is None


def test_THE_CASE_inside_week_on_a_weekly_chart_reaches_the_model():
    assert cp.check("Mark the daily bars where the weekly chart printed an inside week", {"sym": "QQQ", "tf": "W"}) is None


@pytest.mark.parametrize("words", ["use XSP", "RS vs DJI", "the NYSE TICK under the chart", "GOLD against SILVER"])
def test_a_market_name_reaches_the_model_told_what_it_is_here(words):
    """(2027-01-01) It was refused before any reading, with no way on: now the assistant is told the nearest UCT reads."""
    assert cp.check(words, {"sym": "AAPL", "tf": "D"}) is None
    names = data_registry.market_names_in(words)
    assert names and all("The nearest UCT reads is" in data_registry.market_name_rule(n) for n in names)


def test_every_market_name_has_its_rule_or_is_read_under_its_own_letters():
    for t in cp.cross_context()["ambiguousBare"]:
        # ("ADD" is a word first, "ADD a 20 EMA", and UCT's advance-decline read under its own name)
        assert t == "ADD" or data_registry.market_name_rule(t) or cp.served_index_read(t), t
    # CONTROL: a ticker, a plain word and a lower-case one are no market's name
    assert data_registry.market_names_in("AAPL on a gold background, tick by tick, and SPX") == []


def test_a_market_name_with_a_lower_timeframe_reaches_the_model_too():
    assert cp.check("use XSP on the 5 minute bars", {"sym": "AAPL", "tf": "D"}) is None


def test_the_shared_case_table_holds_no_timeframe_refusal():
    """Both languages assert one case table; no row may pin a timeframe refusal again."""
    import json
    cases = json.loads((cp.AUTHORING / "preflightCases.json").read_text(encoding="utf-8"))["cases"]
    assert not [c for c in cases if c.get("gate") == cp.GATE_TIMEFRAME]
    assert any(c.get("dec11") for c in cases)
    for c in cases:
        got = cp.check(c["message"], c["chart"])
        assert (got["gate"] if got else None) == c["gate"], c

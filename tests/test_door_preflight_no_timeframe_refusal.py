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


def test_KEEP_an_ambiguous_index_spelling_is_still_refused():
    """The refusal of something nothing can settle stays: XSP names an index option product and a ticker."""
    got = cp.check("use XSP", {"sym": "AAPL", "tf": "D"})
    assert got is not None and got["gate"] == cp.GATE_SYMBOL_AMBIGUOUS
    assert "XSP" in got["reason"]


def test_KEEP_an_ambiguous_spelling_with_a_lower_timeframe_is_still_the_symbol_refusal():
    got = cp.check("use XSP on the 5 minute bars", {"sym": "AAPL", "tf": "D"})
    assert got is not None and got["gate"] == cp.GATE_SYMBOL_AMBIGUOUS


def test_the_shared_case_table_holds_no_timeframe_refusal():
    """Both languages assert one case table; no row may pin a timeframe refusal again."""
    import json
    cases = json.loads((cp.AUTHORING / "preflightCases.json").read_text(encoding="utf-8"))["cases"]
    assert not [c for c in cases if c.get("gate") == cp.GATE_TIMEFRAME]
    assert any(c.get("dec11") for c in cases)
    for c in cases:
        got = cp.check(c["message"], c["chart"])
        assert (got["gate"] if got else None) == c["gate"], c

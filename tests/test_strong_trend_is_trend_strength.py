""""STRONG" DESCRIBING A TREND IS TREND STRENGTH (2026-12-04, capability matrix Set F F0084).

"show me if the trend is strong or weak" was refused: "strong" could mean RS rank, momentum or quality. A trend that is
strong or weak is trend strength (ADX, an average's slope), which the model builds and says which it chose. "Strong
stocks" stays refused with its reason. No paid calls.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as conv

CHART = {"sym": "SPY", "tf": "15"}


@pytest.mark.parametrize("ask", ["show me if the trend is strong or weak", "is it in a strong uptrend",
                                 "mark trend strength"])
def test_THE_CASE_a_trend_that_is_strong_reaches_the_model(ask):
    u = conv.understand_turn(ask, CHART, None)
    assert u["refusal"] is None and not u["not_understood"], (u["refusal"], u["not_understood"])


def test_CONTROL_strong_stocks_are_still_refused_by_name():
    u = conv.understand_turn("show strong stocks", CHART, None)
    gates = [(u.get("refusal") or {}).get("gate")] + [n.get("gate") for n in u.get("not_understood") or []]
    assert "concept:ambiguous" in gates

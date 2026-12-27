"""ENGINE 151 in the Python lane: a FINISHED newest daily bar reads the last completed week and month (``hist-check-423``), and
its own where the exchange's next session stands in another one. The twin of ``ast/sessionAfterNewest.test.js``, over the same
hand-written cases (``tests/fixtures/ast/session_after_newest.json``)."""
from __future__ import annotations

import json
import math
import pathlib

import pytest

from api.services import ast_interpret as ai

FIX = json.loads((pathlib.Path(__file__).parent / "fixtures" / "ast" / "session_after_newest.json").read_text(encoding="utf-8"))
NEWEST = "request:htf-newest-unconfirmed"


def _bars(days, k=1):
    return [{"t": t, "o": i + 1, "h": i + 1.5, "l": i + 0.5, "c": (i + 1) * k, "v": 100} for i, t in enumerate(days)]


def _merge(code):
    return {"type": "tf_merge", "value": code, "args": [{"type": "series", "name": "close"}]}


def _read(tree, bars, **opts):
    sink = {}
    col = ai.interpret(tree, bars, {}, opts=dict({"historyFromListing": True, "chartClockSink": sink}, **opts))
    v = col[-1]
    return (None if v is None or math.isnan(v) else v), NEWEST in sink


@pytest.mark.parametrize("case", FIX["cases"], ids=[c["name"] for c in FIX["cases"]])
def test_the_session_after_a_finished_newest_bar(case):
    bars = _bars(case["days"])
    opts = {"tf": case["tf"], "newest_bar_is_forming": case["forming"]}
    assert ai.session_after_newest(bars, opts) == case["next"]
    for code in ("W", "M"):
        assert _read(_merge(code), bars, **opts) == (case[code], case[code] is None), code


def test_a_forming_bar_an_intraday_chart_and_an_empty_one_have_no_next_session():
    bars = _bars(FIX["cases"][0]["days"])
    assert ai.session_after_newest(bars, {"tf": "D", "newest_bar_is_forming": True}) is None
    assert ai.session_after_newest(bars, {"tf": "60", "newest_bar_is_forming": False}) is None
    assert ai.session_after_newest([], {"tf": "D", "newest_bar_is_forming": False}) is None
    assert ai.session_after_newest(bars, None) is None


@pytest.mark.parametrize("case", FIX["other"], ids=[c["name"] for c in FIX["other"]])
def test_another_symbol_is_known_only_to_the_charts_own_newest_day(case):
    tree = {"type": "sym", "value": "SPY", "args": [_merge("W")]}
    got = _read(tree, _bars(FIX["cases"][0]["days"]), tf="D", newest_bar_is_forming=False, symbols={"SPY": _bars(case["days"], 10)})
    assert got == (case["W"], case["W"] is None)

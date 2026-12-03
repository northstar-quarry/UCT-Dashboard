"""⭐⭐ E1b (2026-12-02) — THE REACH CLASS ON THE SERVER LANE: right where its lookback is met, blank before,
the same at the newest bar on the alert window, and at a bounded multiple of today's cost.

``ast_budget.LOOKBACK_CAP`` lets a tree with no running value and no superlinear reducer read 4,600 bars back
(the recurrence class keeps 960). The alert arm and the sweep compute those trees here, over
``indicator_alert_evaluator.bars_wanted(lookback)`` bars, so this lane is held to the same two promises the
browser's ``lookbackClassValues.test.js`` / ``lookbackClassCost.test.js`` hold:

  * values: an INDEPENDENT reference (plain loops from the definition) on every bar past the tree's lookback,
    blank or that same value before it, and the newest bar's value the same over the alert window as over
    the whole 5,000-bar history;
  * cost: a typical reach-class tree on the alert window at the reach cap costs at most 8x what it costs at
    960 (the window is 4.8x deeper; one pass over the window a bar is linear in it). Wall-clock, so each
    reading is the fastest of three and a floor absorbs timer noise.
"""
from __future__ import annotations

import io
import json
import math
import pathlib
import time

import pytest

from api.services import ast_budget, ast_interpret
from api.services.indicator_alert_evaluator import bars_wanted

_ROOT = pathlib.Path(__file__).resolve().parent.parent
_SERIES = _ROOT / "tests" / "fixtures" / "vendor" / "harness" / "vw-deadband-ticks-aapl-1d-2026-09-28.json"
with io.open(_SERIES, encoding="utf-8") as _fh:
    _ROWS = json.load(_fh)["bars"]["rows"][-ast_budget.HISTORY_WINDOW_BARS:]
BARS = [{"t": t, "o": o, "h": h, "l": l, "c": c, "v": v} for t, o, h, l, c, v in _ROWS]
REACH = ast_budget.LOOKBACK_CAP[ast_budget.LOOKBACK_REACH]
RECURRENCE = ast_budget.LOOKBACK_CAP[ast_budget.LOOKBACK_RECURRENCE]

NUM = lambda v: {"type": "num", "value": v}                       # noqa: E731
SER = lambda n: {"type": "series", "name": n}                     # noqa: E731
CALL = lambda n, *a: {"type": "call", "name": n, "args": list(a)}  # noqa: E731
OP = lambda n, *a: {"type": "op", "name": n, "args": list(a)}     # noqa: E731
BACK = lambda k, t: {"type": "offset", "value": k, "args": [t]}    # noqa: E731

_COL = {k: [b[k] for b in BARS] for k in "ohlcv"}


def _windowed(xs, n, f):
    return [math.nan if i < n - 1 else f(xs[i - n + 1:i + 1]) for i in range(len(xs))]


def _mean(w):
    return sum(w) / len(w)


def _stdev(w):
    m = _mean(w)
    return math.sqrt(_mean([(x - m) ** 2 for x in w]))


def _back(xs, k):
    return [math.nan if i < k else xs[i - k] for i in range(len(xs))]


CASES = [
    ("sma(close, REACH)", CALL("sma", SER("close"), NUM(REACH)), lambda: _windowed(_COL["c"], REACH, _mean)),
    ("highest(high, 2000)", CALL("highest", SER("high"), NUM(2000)), lambda: _windowed(_COL["h"], 2000, max)),
    ("lowest(low, REACH)", CALL("lowest", SER("low"), NUM(REACH)), lambda: _windowed(_COL["l"], REACH, min)),
    ("sum(volume, 2500)", CALL("sum", SER("volume"), NUM(2500)), lambda: _windowed(_COL["v"], 2500, sum)),
    ("stdev(close, 1500)", CALL("stdev", SER("close"), NUM(1500)), lambda: _windowed(_COL["c"], 1500, _stdev)),
    ("close - close[REACH]", OP("-", SER("close"), BACK(REACH, SER("close"))),
     lambda: [a - b for a, b in zip(_COL["c"], _back(_COL["c"], REACH))]),
    ("highest(high, 1000)[3000]", BACK(3000, CALL("highest", SER("high"), NUM(1000))),
     lambda: _back(_windowed(_COL["h"], 1000, max), 3000)),
]


def _close(a, b):
    return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))


def _run(tree, bars):
    return ast_interpret.interpret(tree, bars, None, None, None, {"tf": "D"})


@pytest.mark.parametrize("label, tree, ref", CASES, ids=[c[0] for c in CASES])
def test_a_reach_class_tree_equals_the_reference_where_its_lookback_is_met_and_is_blank_before(label, tree, ref):
    lookback = ast_interpret.max_lookback(tree)
    assert RECURRENCE < lookback <= REACH, (label, lookback)
    assert ast_budget.lookback_class(tree) == ast_budget.LOOKBACK_REACH
    assert ast_budget.budget_result(tree, None)["ok"]
    got = _run(tree, BARS)
    want = ref()
    assert len(got) == len(BARS)
    for i, value in enumerate(got):
        if i >= lookback:
            assert value is not None and math.isfinite(value), (label, i, value)
            assert _close(value, want[i]), (label, i, value, want[i])
        elif value is not None and not math.isnan(value):
            assert math.isfinite(want[i]) and _close(value, want[i]), (label, i, value, want[i])
    # the alert arm's window: the newest bar is the newest bar of the whole history
    window = BARS[-bars_wanted(lookback):]
    assert len(window) == lookback + ast_budget.WINDOW_PREFIX_BARS
    assert _close(_run(tree, window)[-1], got[-1]), label


def test_one_bar_past_the_reach_cap_is_refused_at_compute():
    tree = CALL("sma", SER("close"), NUM(REACH + 1))
    with pytest.raises(ast_interpret.TableRefusal) as caught:
        _run(tree, BARS)
    assert caught.value.guard == "budget:lookback"


def _fastest(tree, bars, runs=3):
    best = math.inf
    for _ in range(runs):
        t0 = time.perf_counter()
        _run(tree, bars)
        best = min(best, time.perf_counter() - t0)
    return best


@pytest.mark.parametrize("shape", [
    lambda w: CALL("sma", SER("close"), NUM(w)),
    lambda w: CALL("highest", SER("high"), NUM(w)),
    lambda w: CALL("stdev", SER("close"), NUM(w)),
    lambda w: OP("-", SER("close"), BACK(w, SER("close"))),
    lambda w: CALL("percentrank", SER("close"), NUM(w)),
], ids=["sma", "highest", "stdev", "offset", "percentrank"])
def test_the_alert_window_at_the_reach_cap_costs_a_bounded_multiple_of_960(shape):
    """The sweep and the alert arm compute a tree over ``bars_wanted(lookback)`` bars: at 4,600 that is 5,000
    bars against 1,360 at 960, and for one pass over the window a bar the work grows with the window (4.8x).
    Bounded at 8x, so a window-squared walk (~23x) fails here by name."""
    small = shape(RECURRENCE)
    deep = shape(REACH)
    t_small = _fastest(small, BARS[-bars_wanted(ast_interpret.max_lookback(small)):])
    t_deep = _fastest(deep, BARS[-bars_wanted(ast_interpret.max_lookback(deep)):])
    print(f"[lookback reach] {deep['name'] if deep['type'] == 'call' else 'offset'}: "
          f"{t_small * 1e3:.1f} ms at {RECURRENCE}, {t_deep * 1e3:.1f} ms at {REACH}")
    assert t_deep <= 8 * max(t_small, 0.005), (t_small, t_deep)

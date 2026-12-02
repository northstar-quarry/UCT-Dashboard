"""E1 item 1 (2026-12-02): running extremes and the anchored running total, the Python lane and the door.

`cummax(x)` / `cummin(x)` (the highest / lowest so far over the loaded history) and `cumSince(x, cond)` (the running
total since the last bar `cond` was true) read no window, so "the all-time high", "the highest volume ever" and "the
anchored VWAP from the all-time high" build on any history length; the lookback cap is unchanged. The JS twin and the
cross-lane digests: `engine/__tests__/runningExtremes.test.js`, `tests/fixtures/ast/corpus.json`.

Run ONLY this file:  python -m pytest tests/test_running_extremes.py -q
"""
from __future__ import annotations

import math

import pytest

from api.services import ast_budget, ast_interpret
from api.services import definition_conversation as dcv

N = 120
BARS = [{"t": 1_704_153_600 + i * 86400, "o": 100 + 10 * math.sin(i / 8) - 0.3, "h": 101 + 10 * math.sin(i / 8) + (i % 4) * 0.25,
         "l": 99 + 10 * math.sin(i / 8) - (i % 3) * 0.2, "c": 100 + 10 * math.sin(i / 8), "v": 1000.0 + (i * 7919) % 613}
        for i in range(N)]
HOLED = [dict(b, h=float("nan")) if i in (0, 1, 37, 90) else b for i, b in enumerate(BARS)]

S = lambda n: {"type": "series", "name": n}  # noqa: E731
call = lambda name, *a: {"type": "call", "name": name, "args": list(a)}  # noqa: E731
op = lambda name, *a: {"type": "op", "name": name, "args": list(a)}  # noqa: E731
NEW_HIGH = op(">=", S("high"), call("cummax", S("high")))


def run(tree, bars=BARS):
    """The Python lane answers None where nothing is computable: read as NaN here."""
    return [float("nan") if x is None else x for x in ast_interpret.interpret(tree, bars, {})]


def same(a, b):
    return (isinstance(a, float) and math.isnan(a) and isinstance(b, float) and math.isnan(b)) or a == b


def by_hand(xs, higher):
    out, best = [], float("nan")
    for v in xs:
        if not math.isfinite(v):
            out.append(float("nan"))
            continue
        if math.isnan(best) or (v > best if higher else v < best):
            best = v
        out.append(best)
    return out


def incremental_equals_whole(tree, bars=BARS):
    """NO LOOK-AHEAD: the value at bar i from the history up to bar i alone is the whole-series value."""
    whole = run(tree, bars)
    for i in range(len(bars)):
        upto = run(tree, bars[: i + 1])
        assert same(upto[i], whole[i]), (i, upto[i], whole[i])
    return whole


def test_cummax_and_cummin_are_the_running_extremes():
    assert all(same(a, b) for a, b in zip(run(call("cummax", S("high"))), by_hand([b["h"] for b in BARS], True)))
    assert all(same(a, b) for a, b in zip(run(call("cummin", S("low"))), by_hand([b["l"] for b in BARS], False)))


def test_the_warm_up_is_honest_on_holes():
    got = run(call("cummax", S("high")), HOLED)
    assert math.isnan(got[0]) and math.isnan(got[1])          # no finite high yet: blank, never 0
    assert got[2] == HOLED[2]["h"]
    assert math.isnan(got[37]) and math.isnan(got[90])        # a hole draws nothing, and the extreme is held
    assert all(same(a, b) for a, b in zip(got, by_hand([b["h"] for b in HOLED], True)))


def test_cumsince_restarts_on_each_anchor_and_is_blank_before_the_first():
    got = run(call("cumSince", S("close"), op(">", S("close"), {"type": "num", "value": 108})))
    first = next(i for i, b in enumerate(BARS) if b["c"] > 108)
    assert first > 0 and all(math.isnan(x) for x in got[:first])
    assert got[first] == BARS[first]["c"]
    # the kernel itself (no withholding mask over it): a total from no anchor is not known, never a sum from bar 0
    kernel = ast_interpret._cum_since_col([b["c"] for b in BARS], [1.0 if b["c"] > 108 else 0.0 for b in BARS])
    assert all(math.isnan(x) for x in kernel[:first]) and kernel[first] == BARS[first]["c"]
    cond = run(NEW_HIGH)
    total, want = float("nan"), []
    for i, b in enumerate(BARS):
        if math.isfinite(cond[i]) and cond[i] != 0:
            total = 0.0
        if not math.isnan(total):
            total += b["v"]
        want.append(total)
    assert all(same(a, b) for a, b in zip(run(call("cumSince", S("volume"), NEW_HIGH)), want))


@pytest.mark.parametrize("tree", [
    call("cummax", S("high")),
    call("cummin", S("low")),
    call("cumSince", S("volume"), NEW_HIGH),
    call("vwapAnchor", op("/", op("+", op("+", S("high"), S("low")), S("close")), {"type": "num", "value": 3}),
         NEW_HIGH, S("volume")),
], ids=["cummax", "cummin", "cumSince", "avwap-from-ath"])
def test_no_look_ahead_and_no_window(tree):
    col = incremental_equals_whole(tree)
    assert any(math.isfinite(x) for x in col)
    assert ast_interpret.max_lookback(tree) == 0
    ast_budget.check_budget(tree, None)                     # inside the budget (raises when it is not)


def test_an_extreme_is_never_a_running_total_under_pines_meaning():
    """`barIndexShift.js` twin: off the listing `cum(x) - cum(x)[n]` cancels its unseen constant; an extreme does not,
    so a tree reading one is unprovable (withheld whole), never served by the additive-constant algebra."""
    from api.services import ast_bar_index_shift as bis
    assert bis.RUNNING_TOTAL_CALLS == ("cum",) and bis.RUNNING_EXTREME_CALLS == ("cummax", "cummin")
    lag = lambda tree: {"type": "offset", "value": 5, "args": [tree]}  # noqa: E731
    assert bis.bar_index_class(op("-", call("cum", S("close")), lag(call("cum", S("close"))))) == "inv"
    assert bis.bar_index_class(op("-", call("cummax", S("close")), lag(call("cummax", S("close"))))) == "dep"
    assert bis.bar_index_class(call("cummin", S("low"))) == "dep"


def test_a_window_of_the_whole_history_still_refuses():
    with pytest.raises((ast_budget.BudgetExceeded, ast_interpret.TableRefusal)):
        ast_budget.check_budget(call("highest", S("high"), {"type": "num", "value": 5000}), None)


def test_the_door_says_all_time_is_never_a_window():
    text = dcv.system_prompt()
    assert dcv.RUNNING_EXTREME_RULE in text and "cummax(high)" in text
    assert text.index(dcv.RUNNING_EXTREME_RULE) < text.index("VOCABULARY\n")
    assert dcv.RUNNING_EXTREME_RULE in dcv.lookback_repair()
    # and the door's own gates take what it says: the anchored VWAP from the all-time high is a clean tree
    dcv._check_tree("probe", call("vwapAnchor", S("close"), NEW_HIGH, S("volume")))
    dcv._check_tree("probe", call("cumSince", S("volume"), NEW_HIGH))

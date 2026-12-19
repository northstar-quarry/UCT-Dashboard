"""(2026-12-12, canary session_seasonal-020) `cummaxSince(x, cond)` / `cumminSince(x, cond)`, the Python lane and the door:
the highest / lowest since the last bar a condition was true, no window, nestable. The JS twin:
`engine/__tests__/runningExtremesSince.test.js`; the cross-lane digests: `tests/fixtures/ast/corpus.json`.

Run ONLY this file:  python -m pytest tests/test_running_extremes_since.py -q
"""
from __future__ import annotations

import datetime as dt
import math

from api.services import ast_budget, ast_interpret
from api.services import definition_conversation as dcv

NAN = float("nan")
BARS = []
for _i in range(900):
    _c = 100 + 20 * math.sin(_i / 37) + _i * 0.02
    BARS.append({"t": (dt.date(2022, 11, 1) + dt.timedelta(days=_i)).isoformat(), "o": _c - 0.3, "h": _c + 1, "l": _c - 1,
                 "c": _c, "v": 1000.0})
RESET = [i > 0 and BARS[i]["t"][:4] != BARS[i - 1]["t"][:4] for i in range(len(BARS))]

S = lambda n: {"type": "series", "name": n}  # noqa: E731
op = lambda n, *a: {"type": "op", "name": n, "args": list(a)}  # noqa: E731
call = lambda n, *a: {"type": "call", "name": n, "args": list(a)}  # noqa: E731
NEW_YEAR = op("!=", S("year"), {"type": "offset", "value": 1, "args": [S("year")]})
DRAWDOWN = call("cumminSince", op("-", op("/", S("close"), call("cummaxSince", S("close"), NEW_YEAR)),
                                  {"type": "num", "value": 1}), NEW_YEAR)


def run(tree):
    return [NAN if x is None else x for x in ast_interpret.interpret(tree, BARS, {}, None, None, {"tf": "D"})]


def by_hand(xs, pick):
    out, on, best = [], False, NAN
    for v, reset in zip(xs, RESET):
        if reset:
            on, best = True, NAN
        if on and math.isfinite(v):
            best = v if math.isnan(best) else pick(best, v)
            out.append(best)
        else:
            out.append(NAN)
    return out


def same(a, b):
    return all((math.isnan(x) and math.isnan(y)) or abs(x - y) < 1e-12 for x, y in zip(a, b)) and len(a) == len(b)


def test_the_years_high_and_low_so_far():
    assert same(run(call("cummaxSince", S("high"), NEW_YEAR)), by_hand([b["h"] for b in BARS], max))
    assert same(run(call("cumminSince", S("low"), NEW_YEAR)), by_hand([b["l"] for b in BARS], min))


def test_one_stands_inside_another_the_years_worst_drawdown():
    peak = by_hand([b["c"] for b in BARS], max)
    assert same(run(DRAWDOWN), by_hand([b["c"] / p - 1 for b, p in zip(BARS, peak)], min))


def test_a_gap_ends_only_where_it_is_known_to():
    inner = call("cummaxSince", S("close"), NEW_YEAR)
    first = RESET.index(True)
    second = RESET.index(True, first + 1)
    seen = lambda tree: next((i for i, v in enumerate(run(tree)) if math.isfinite(v)), -1)  # noqa: E731
    assert seen(call("cumSince", inner, NEW_YEAR)) == first
    assert seen(call("cumminSince", {"type": "offset", "value": 5, "args": [inner]}, NEW_YEAR)) == second
    assert seen(call("cum", inner)) == -1 and seen(call("cumSince", S("close"), op(">=", S("close"), inner))) == -1


def test_the_kernel_holds_over_a_hole_and_an_unknown_condition_is_no_restart():
    # the unknown condition stands on a LOWER value (2 under a held 3): a restart there would answer 2
    col = ast_interpret._cum_extreme_since_col([5.0, 3.0, NAN, 2.0, 1.0, 9.0], [0.0, 1.0, 0.0, NAN, 0.0, 1.0], True)
    assert math.isnan(col[0]) and math.isnan(col[2]) and [col[1], col[3], col[4], col[5]] == [3.0, 3.0, 3.0, 9.0]


def test_the_door_takes_it_and_it_is_inside_the_budget():
    ast_budget.check_budget(DRAWDOWN, None)
    dcv._check_tree("probe", DRAWDOWN)


# ── (2026-12-19, dev ask M009) a windowed line BESIDE the anchored value never read it ─────────────────────────────
HIGH = call("cummaxSince", S("close"), NEW_YEAR)
SMA14 = call("sma", S("close"), {"type": "num", "value": 14})
FIRST = RESET.index(True)


def test_THE_FINDING_an_anchored_value_less_a_windowed_one_is_drawn_from_the_anchor_s_first_bar():
    got = run(op("-", HIGH, op("*", {"type": "num", "value": 3}, SMA14)))
    high = by_hand([b["c"] for b in BARS], max)
    assert FIRST > 14 and math.isfinite(got[FIRST])          # (before: withheld for the 14 bars after the anchor)
    for i in range(len(BARS)):
        want = NAN if i < 13 or math.isnan(high[i]) else high[i] - 3 * sum(b["c"] for b in BARS[i - 13:i + 1]) / 14
        assert (math.isnan(got[i]) and math.isnan(want)) or abs(got[i] - want) < 1e-9, i


def test_CONTROL_a_window_over_the_anchored_value_still_waits_for_its_own_bars():
    got = run(op("-", call("sma", HIGH, {"type": "num", "value": 5}), SMA14))
    assert all(math.isnan(got[i]) for i in range(FIRST + 4)) and math.isfinite(got[FIRST + 30])


def test_the_reach_through_an_operator_is_the_site_s_own_path():
    atr = call("sma", S("close"), {"type": "num", "value": 50})
    assert ast_interpret._reach_over(op("-", HIGH, atr), HIGH) == ast_interpret.max_lookback(HIGH)
    over = call("sma", op("-", HIGH, atr), {"type": "num", "value": 3})          # any other node counts whole
    assert ast_interpret._reach_over(over, HIGH) == ast_interpret.max_lookback(over)
    assert ast_interpret._reach_over(atr, HIGH) == ast_interpret.max_lookback(atr)   # a site not in the tree


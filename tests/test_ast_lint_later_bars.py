"""(2026-12-30) How far past its own bar a tree reads (`ast_lint.later_bars`), and that it is a fact about the engine:
a tree it names answers differently on a past bar than it did that day, and one it clears never does."""
from __future__ import annotations

import datetime
import random

import pytest

from api.services import ast_interpret
from api.services.ast_lint import later_bars

CLOSE = {"type": "series", "name": "close"}
LOW = {"type": "series", "name": "low"}


def pivot(right, left=2):
    return {"type": "call", "name": "pivotlow", "args": [LOW, {"type": "num", "value": left}, {"type": "num", "value": right}]}


def week(kind):
    return {"type": kind, "value": "W", "args": [CLOSE]}


def _bars(n=110):
    rng, p, rows = random.Random(3), 100.0, []
    days = (datetime.date(2025, 6, 2) + datetime.timedelta(days=i) for i in range(n * 2))
    for d in [d for d in days if d.weekday() < 5][:n]:
        o, p = p, p * (1 + rng.gauss(0, 0.02))
        rows.append({"t": d.year * 10_000 + d.month * 100 + d.day, "o": o, "h": max(o, p) * 1.01, "l": min(o, p) * 0.99, "c": p, "v": 1000})
    return rows


@pytest.mark.parametrize("tree,says", [
    (pivot(2), "up to 2 bars after it"), (pivot(1), "the bar after it"), (week("tf_live"), "up to 4 bars after it"),
    ({"type": "offset", "value": 2, "args": [pivot(2)]}, None), ({"type": "offset", "value": 1, "args": [pivot(2)]}, "the bar after it"),
    (week("tf"), None), (CLOSE, None),
], ids=["two_bars", "one_bar", "forming_week", "shifted", "shifted_short", "closed_week", "plain"])
def test_how_far_past_its_own_bar_a_tree_reads(tree, says):
    assert later_bars(tree) == says


@pytest.mark.parametrize("tree,moves", [(pivot(2), True), (week("tf_live"), True), (week("tf"), False),
                                        ({"type": "offset", "value": 2, "args": [pivot(2)]}, False)],
                         ids=["pivot", "forming_week", "closed_week", "shifted"])
def test_it_names_exactly_the_trees_whose_past_bars_change(tree, moves):
    rows = _bars()

    def at(bars):
        return [None if v is None or v != v else round(v, 9) for v in ast_interpret.interpret(tree, bars, {}, None, {}, {"tf": "D"})]
    whole = at(rows)
    changed = sum(at(rows[:i + 1])[-1] != whole[i] for i in range(40, len(rows)))
    assert (changed > 0) is moves and (later_bars(tree) is not None) is moves

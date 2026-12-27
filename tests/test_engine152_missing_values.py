"""Engine 152 -- the built-ins over a source with missing values, the PYTHON lane held to TradingView's own columns.

hist-check-456, -457 and -458 (v5, NYSE:RDDT 1D from the listing, 693 bars). The JS lane is held to the same columns by
``runtime/__tests__/engine152.vendor.test.js``."""
import json
import math
from pathlib import Path

import pytest

from api.services import ast_interpret as ai

HARNESS = Path(__file__).resolve().parent / "fixtures" / "vendor" / "harness"
NAN = math.nan


def _read(n):
    c = json.loads((HARNESS / f"hist-check-{n}-rddt-1d-2026-12-24.json").read_text(encoding="utf-8"))
    at = {r[0]: r for r in c["plotValues"]["rows"]}
    titles = [p["title"] for p in c["study"]["plots"]]
    rows = c["bars"]["rows"]

    def line(title):
        k = 1 + titles.index(title)
        got = [(at.get(r[0]) or [None] * (len(titles) + 1))[k] for r in rows]
        return [v if isinstance(v, (int, float)) else None for v in got]
    return line, lambda k: [float(r[k]) for r in rows]


def _off(ours, theirs):
    bad = []
    for i, v in enumerate(theirs):
        o = ours[i] if ours[i] is not None and math.isfinite(ours[i]) else None
        if (v is None) != (o is None) or (v is not None and abs(o - v) > 1e-7 * max(1, abs(v))):
            bad.append((i, v, o))
    return bad


def _later(col, k):
    return [col[i - k] if i >= k else NAN for i in range(len(col))]


A, A_OF = _read(456)
B, B_OF = _read(457)
C, C_OF = _read(458)
X = [NAN if i % 7 == 3 else v for i, v in enumerate(A_OF(4))]
Y = [NAN if i % 7 == 3 or i % 11 == 5 else v for i, v in enumerate(B_OF(4))]
Z = [NAN if i < 6 else v for i, v in enumerate(Y)]
FN = {**ai.FN, **ai.FN_PINE}


@pytest.mark.parametrize("theirs, ours", [
    (A("B1"), lambda: FN["percentileNearestRank"](X, 4, 60)),
    (A("B2"), lambda: FN["percentileLinearInterpolation"](X, 4, 60)),
    (B("A9"), lambda: FN["percentileNearestRank"](Y, 12, 50)),
    (B("B1"), lambda: FN["percentileLinearInterpolation"](Z, 12, 80)),
    (B("B2"), lambda: FN["percentileNearestRank"](Z, 3, 50)),
    (B("A1"), lambda: FN["percentrank"](Y, 5)),
    (A("C1"), lambda: FN["pivothigh"](A_OF(2), 0, 0)),
    (A("C7"), lambda: _later(FN["pivothigh"](X, 0, 2), 2)),
    (A("C8"), lambda: FN["pivothigh"](X, 2, 0)),
    (B("A6"), lambda: _later(FN["pivothigh"](Y, 3, 2), 2)),
    (B("A7"), lambda: _later(FN["pivotlow"](Y, 2, 3), 3)),
    (B("A5"), lambda: FN["stochPine"](B_OF(2), B_OF(3), Y, 5)),
], ids=["456 B1", "456 B2", "457 A9", "457 B1", "457 B2", "457 A1", "456 C1", "456 C7", "456 C8", "457 A6", "457 A7", "457 A5"])
def test_every_bar(theirs, ours):
    assert sum(v is not None for v in theirs) > 50
    assert _off(ours(), theirs) == []


def test_off_the_listing_a_percentile_waits_for_a_window_with_nothing_missing():
    assert ai.percentile_left_edge([NAN, 1, 2, NAN, 3, 4, 5, NAN, 6], 3) == [0, 0, 1, 1, 1, 1, 0, 0, 0]
    bars = [{"t": 1700000000 + 86400 * i, "o": 1, "h": 1, "l": 1, "c": float(i % 5), "v": 1} for i in range(30)]
    tree = {"type": "call", "name": "percentileNearestRank", "args": [
        {"type": "call", "name": "sma", "args": [{"type": "series", "name": "close"}, {"type": "num", "value": 5}]},
        {"type": "num", "value": 3}, {"type": "num", "value": 50}]}
    for listed, first in ((True, 5), (False, 6)):
        sink = {}
        col = ai.interpret(tree, bars, opts={"historyFromListing": listed, "chartClockSink": sink})
        assert next(i for i, v in enumerate(col) if v is not None and v == v) == first
        assert list(sink) == ([] if listed else [ai.PERCENTILE_LEFT_EDGE])


def test_458_a_flat_range_with_the_source_off_its_level_is_withheld():
    close = C_OF(4)
    stair = [math.floor(v / 15 + 0.5) * 15.0 for v in close]
    for title, n, src, over in (("A1", 3, close, stair), ("A2", 1, close, stair),
                                ("A3", 2, close, [NAN if i % 9 == 4 else v for i, v in enumerate(stair)]),
                                ("A4", 4, [v + 1 for v in stair], stair)):
        out, flags, _ = ai._stoch_pine_scan(over, over, src, n)
        theirs = C(title)
        assert _off([NAN if f else v for v, f in zip(out, flags)], theirs) == [], title
        assert sum(flags) == sum(v is None for v in theirs[n - 1:]), title

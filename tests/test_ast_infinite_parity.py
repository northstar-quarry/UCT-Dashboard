"""Dividing by zero in a Pine script, in the server's lane: the page's own trees of ``hist-check-963`` (NYSE:RDDT 1D)
answer what TradingView drew, bar for bar. The fixture is written and held by the browser's rail
(``app/src/components/chart/engine/runtime/__tests__/infiniteValues.test.js``)."""
from __future__ import annotations

import json
import math
import pathlib

import pytest

from api.services import ast_interpret as A

DOC = json.loads((pathlib.Path(__file__).parent / "fixtures" / "ast" / "infinite_values_parity.json").read_text("utf-8"))


@pytest.mark.parametrize("case", DOC["cases"], ids=[c["plot"] for c in DOC["cases"]])
def test_the_server_draws_what_tradingview_drew(case):
    got = list(A.interpret(case["ast"], DOC["bars"], {}, None, None, DOC["opts"]))
    # this lane does not say a crossing on its first bar, nor a running value whose start it cannot see: it never guesses
    named = json.dumps(case["ast"])
    quiet = len(got) if '"accum"' in named else 1 if '"cross' in named else 0
    for i, (g, w) in enumerate(zip(got, case["expected"])):
        if w == "unseen" or (i < quiet and g is None):
            continue
        if w is None:
            assert g is None or not math.isfinite(g), i
        else:
            assert g is not None and abs(g - w) <= 1e-9 * max(1.0, abs(w)), (i, g, w)


def test_a_formula_of_our_own_keeps_its_rule():
    close = {"type": "series", "name": "close"}
    inf = {"type": "op", "name": "/", "args": [close, {"type": "op", "name": "-", "args": [close, close]}]}
    capped = {"type": "call", "name": "min", "args": [{"type": "num", "value": 5}, inf]}
    bars = DOC["bars"][:4]
    assert all(v is None or math.isnan(v) for v in A.interpret(capped, bars, {}))
    assert list(A.interpret(capped, bars, {}, None, None, DOC["opts"])) == [5.0] * 4


@pytest.mark.parametrize("x,y,want", [
    (0.0, -1.0, math.inf), (-0.0, -1.0, -math.inf), (-0.0, -2.0, math.inf), (2.0, 5000.0, math.inf), (-2.0, 5001.0, -math.inf),
    (-8.0, 0.5, None), (1.0, math.inf, None), (0.5, math.inf, 0.0), (0.0, -math.inf, math.inf), (math.inf, 0.0, 1.0),
    (math.inf, -1.0, 0.0), (-math.inf, 3.0, -math.inf), (2.0, 10.0, 1024.0),
])
def test_a_power_answers_as_javascripts_does(x, y, want):
    got = A._pine_pow(x, y)
    assert math.isnan(got) if want is None else got == want


def test_the_functions_python_would_raise_on_answer_a_blank_or_the_infinite_value():
    pw = A._POINTWISE_PINE
    assert pw["ln"](0.0) == -math.inf and pw["log10"](0.0) == -math.inf and pw["exp"](1000.0) == math.inf
    assert pw["exp"](-math.inf) == 0.0 and pw["ln"](math.inf) == math.inf and math.isnan(pw["ln"](-1.0))
    for name in ("sin", "cos", "tan", "round", "floor", "ceil"):
        assert math.isnan(pw[name](math.inf)), name

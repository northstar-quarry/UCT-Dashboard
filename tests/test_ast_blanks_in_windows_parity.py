"""What a blank in the source does to a built-in, in the server's lane: the page's own trees of ``hist-check-960``
(NYSE:RDDT 1D: no value for thirty bars, one missing later) answer what TradingView drew. The fixture is written and
held by the browser's rail (``app/src/components/chart/engine/runtime/__tests__/blanksInWindows.test.js``)."""
from __future__ import annotations

import json
import math
import pathlib

import pytest

from api.services import ast_interpret as A

DOC = json.loads((pathlib.Path(__file__).parent / "fixtures" / "ast" / "blanks_in_windows_parity.json").read_text("utf-8"))
#: this lane is not told the chart starts at the listing, so it does not say a percent rank before the source begins
STARTS = {"a1": 30, "a3": 30, "b4": 59}


@pytest.mark.parametrize("case", DOC["cases"], ids=[c["plot"] for c in DOC["cases"]])
def test_the_server_draws_what_tradingview_drew(case):
    got = list(A.interpret(case["ast"], DOC["bars"], {}, None, None, DOC["opts"]))
    said = 0
    for i, (g, w) in enumerate(zip(got, case["expected"])):
        if w == "unseen" or (g is None and w == 0 and i < STARTS.get(case["plot"], 0)):
            continue
        if w is None:
            assert g is None or not math.isfinite(g), i
        else:
            assert g is not None and abs(g - w) <= 1e-9 * max(1.0, abs(w)), (i, g, w)
            said += 1
    assert said > 100

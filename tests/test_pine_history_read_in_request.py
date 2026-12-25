"""ENGINE 152 in the Python lane: ``x[count]`` inside a request, the count changing from bar to bar (``hist-check-444``). A count
proved readable is read on the requested bars; any other still withholds the line. The twin of ``ast/historyReadInRequest.test.js``,
over the same hand-written cases (``tests/fixtures/ast/history_read_in_request.json``)."""
from __future__ import annotations

import json
import math
import pathlib

import pytest

from api.services import ast_interpret as ai

FIX = json.loads((pathlib.Path(__file__).parent / "fixtures" / "ast" / "history_read_in_request.json").read_text(encoding="utf-8"))
BARS = [{"t": t, "o": i + 0.5, "h": i + 1.5, "l": i, "c": i + 1, "v": 100} for i, t in enumerate(FIX["days"])]


@pytest.mark.parametrize("case", FIX["cases"], ids=[c["name"] for c in FIX["cases"]])
def test_a_changing_count_inside_a_request(case):
    col = ai.interpret(case["tree"], BARS, {}, opts={"tf": "D", "newest_bar_is_forming": False, "historyFromListing": case["fromListing"]})
    assert [None if v is None or math.isnan(v) else v for v in col] == case["want"]

"""The Python lane answers the formulas of ``app/src/components/chart/engine/ast/formulaBlanks.test.js`` as the JavaScript one
does: the shared fixture's hand-worked values, wherever it draws, from the same bar (2026-12-12)."""
import json
import math
from pathlib import Path

import pytest

from api.services import ast_interpret

_DOC = json.loads((Path(__file__).parent / "fixtures" / "ast" / "formula_blanks.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", _DOC["cases"], ids=lambda c: c["name"])
def test_a_formula_whose_values_are_known_answers_them(case):
    got = ast_interpret.interpret(case["tree"], _DOC["bars"], {}, None, None,
                                  {"tf": case["tf"], "newestBarIsForming": False, "newest_bar_is_forming": False})
    vals = [None if v is None or math.isnan(v) else v for v in got]
    first = next(i for i, v in enumerate(vals) if v is not None)
    assert next(i for i, v in enumerate(case["want"]) if v is not None) <= first < 100
    for i, v in enumerate(vals[first:], first):
        assert v == pytest.approx(case["want"][i], abs=1e-9), (case["name"], i)


def test_control_a_running_total_over_the_same_count_stays_blank():
    tree = {"type": "call", "name": "cum", "args": [_DOC["cases"][1]["tree"]["args"][0]]}
    got = ast_interpret.interpret(tree, _DOC["bars"], {}, None, None, {"tf": "W"})
    assert all(v is None or math.isnan(v) for v in got)

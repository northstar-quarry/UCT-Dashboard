"""``crossAny`` (Pine's ``ta.cross``) on the server equals TradingView on every bar of our own probe, ties included.

The capture holds ``a - b`` for five whole-number pairs (``D01``..``D05``) and TradingView's answer (``C01``..``C05``); the browser's
column and the runtime kernel are held to the same files by ``runtime/__tests__/crossTie.test.js``."""
import json
import math
import re
from pathlib import Path

import pytest

from api.services import ast_interpret

FILES = sorted((Path(__file__).parent / "fixtures" / "vendor" / "cross-tie").glob("vw-cross-whole-*.json"))


def test_the_six_captures_are_here():
    assert len(FILES) == 6


@pytest.mark.parametrize("path", FILES, ids=lambda p: p.stem)
def test_cross_any_equals_tradingview(path):
    cap = json.loads(path.read_text(encoding="utf-8"))
    titles = re.findall(r'(?m)^plot\(.*"([A-Z]\d\d)_[^"]*"\)', cap["source"]["text"])
    rows = cap["plotValues"]["rows"]
    for k in range(1, 6):
        diff = [r[titles.index(f"D{k:02d}") + 1] for r in rows]
        want = [r[titles.index(f"C{k:02d}") + 1] or 0 for r in rows]
        got = ast_interpret._crossing_any([math.nan if x is None else float(x) for x in diff], [0.0] * len(diff))
        bad = [i for i, (g, w) in enumerate(zip(got, want)) if (0 if math.isnan(g) else g) != w]
        assert bad == [], (path.stem, k, bad[:5])


def test_a_tie_is_not_a_side():
    a = [1.0, 0.0, 1.0, 0.0, -1.0, 0.0, -1.0, 1.0]
    assert ast_interpret._crossing_any(a, [0.0] * 8)[1:] == [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0]

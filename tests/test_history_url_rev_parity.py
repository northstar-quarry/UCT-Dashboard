"""The chart and the edge pre-warm sweep ask for the SAME /api/bars-history URL (2026-11-29: the URL carries a revision,
raised when a serve-time rule changes sealed rows, so a year-immutable copy is never served after the rule)."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_the_chart_and_the_sweep_carry_the_same_history_url_revision():
    js = (ROOT / "app/src/data/barStore/network.js").read_text(encoding="utf-8")
    m = re.search(r"export const HISTORY_URL_REV = '([^']+)'", js)
    assert m, "network.js names its history URL revision"
    from api.services import history_prewarm as H
    assert H.URL_REV == m.group(1)


def test_both_builders_append_it_the_same_way():
    js = (ROOT / "app/src/data/barStore/network.js").read_text(encoding="utf-8")
    py = (ROOT / "api/services/history_prewarm.py").read_text(encoding="utf-8")
    assert "&r=${HISTORY_URL_REV}`" in js
    assert '&d={d}&r={URL_REV}"' in py

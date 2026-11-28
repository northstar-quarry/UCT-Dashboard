"""⭐⭐ E106 Unit 2 (2026-11-28) -- UCT'S OWN BREADTH, REGIME AND SENTIMENT SERIES IN THE FORMULA DATA VOCABULARY.

The 45 UCT breadth pseudo-tickers (``breadth_symbols.SYMBOLS``: % of stocks above each moving average, new highs and
lows, momentum counts, up/down ratios, the McClellan oscillator, the A/D line, Stage 2 / 4 counts, the UCT Breadth Health
Score, the UCT Exposure Rating, CNN Fear & Greed, the CBOE put/call ratio, the AAII spread) are already served as daily
bars by ``/api/bars/<symbol>`` (``api/routers/bars.py``'s interception branch), one value per session (the 4:30pm ET
snapshot). A formula reads one exactly as it reads another symbol (``sym(<symbol>, close)``, the same bars path), on a
daily chart, the value of each session on that session's bar.

This module writes them into ``app/src/components/chart/engine/ast/formulaDataReadsUct.json``, the half of the formula
data vocabulary whose authority is on the server (the other half, ``formulaDataReads.json``, is generated from the
browser engine's own served lists). ⛔ NEVER HAND-TYPED:

    python -m api.services.formula_data_reads_uct --write     # regenerate from breadth_symbols.SYMBOLS
    python -m api.services.formula_data_reads_uct --check     # exit 1 when the committed file and the registry disagree

``tests/test_formula_data_reads_uct.py`` re-derives it both ways.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List

from api.services import breadth_symbols

ROOT = Path(__file__).resolve().parents[2]
PATH = ROOT / "app" / "src" / "components" / "chart" / "engine" / "ast" / "formulaDataReadsUct.json"
DOC = ("E106 Unit 2 (2026-11-28): UCT's own breadth, regime and sentiment series a FORMULA may read, each a daily "
       "series served by /api/bars/<symbol> (one value per session, the 4:30pm ET snapshot) and read as "
       "sym(<symbol>, close) on a daily chart. GENERATED from api/services/breadth_symbols.py (SYMBOLS) by "
       "api/services/formula_data_reads_uct.py (--write / --check); never hand-typed.")
_SOURCE_WORDS = {
    "cnn_fear_greed": "CNN's index as UCT records it",
    "cboe_putcall": "Cboe's ratio as UCT records it",
    "aaii_spread": "the AAII survey as UCT records it",
    "rsp_spy_ratio": "UCT's calculation from the two funds' closes",
    "iwm_qqq_ratio": "UCT's calculation from the two funds' closes",
}


def derive() -> List[Dict[str, Any]]:
    reads = []
    for symbol, spec in sorted(breadth_symbols.SYMBOLS.items()):
        metric = spec.get("metric")
        name = spec.get("name") or symbol
        source = _SOURCE_WORDS.get(metric, "UCT's own breadth calculation")
        reads.append({
            "ticker": symbol, "family": "uct_breadth", "field": metric, "period": None, "venue": "bars",
            "words": f"{name} ({source}, the value of each session as of its 4:30pm ET snapshot)",
            "charts": ["D"],
        })
    return reads


def render(reads: List[Dict[str, Any]]) -> str:
    return json.dumps({"_": DOC, "reads": reads}, indent=2, ensure_ascii=False) + "\n"


def main(argv: List[str]) -> int:
    want = render(derive())
    if "--write" in argv:
        tmp = PATH.with_suffix(".json.tmp")
        tmp.write_text(want, encoding="utf-8", newline="\n")
        os.replace(tmp, PATH)
        print(f"formula_data_reads_uct: wrote {PATH.name} ({len(derive())} reads)")
        return 0
    have = PATH.read_text(encoding="utf-8") if PATH.exists() else ""
    if have != want:
        print("formula_data_reads_uct: the committed file and breadth_symbols.SYMBOLS disagree; run --write")
        return 1
    print("formula_data_reads_uct: agrees")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

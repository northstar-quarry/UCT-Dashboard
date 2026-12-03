"""The starter library's INDEPENDENT reference values on real bars, for the chart's own lane to be held to.

    python tools/house_starter_reference.py            # print a summary
    python tools/house_starter_reference.py --write    # rewrite tests/fixtures/house/starter_reference_values.json

Every value is `tests/test_house_indicators_values.references` (plain Python written from what each indicator says it
does, no engine code) over the last bars of the real NVDA fixture (`tests/fixtures/house/starter_real_bars.json`).
⭐ (2026-11-30) An indicator that reads company filings (starter L20) is valued on NVIDIA's REAL SEC filings, the
document the financial door serves for the fixture issuer (`tests/fundamentals_pit/fixtures/depth_nvda.json` through the
store's own derivation, `tests/fundamentals_pit/_depth.py`); that document is written here too (`filings`), so the chart's
lane is handed the very document the server's was. A JavaScript document's (starter L14) drawings are written as the
reference's boxes (`drawings`).
`tests/test_house_starter_library.py` recomputes the file, so it cannot go stale; `IndicatorHouseTab.starters.test.jsx`
holds the chart's lane (`computeHeadless`) to it bar by bar.
"""
from __future__ import annotations

import io
import json
import math
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, ROOT)
OUT = os.path.join(ROOT, "tests", "fixtures", "house", "starter_reference_values.json")
TAIL = 200
#: the filing fields a starter reads (diluted EPS and revenue, each quarter)
FILING_FIELDS = ("EARNINGS_PER_SHARE_DILUTED:FQ", "TOTAL_REVENUE:FQ")


def filings_document(sym: str = "NVDA") -> dict:
    """What `pine_financial.read` hands for the fixture issuer: the door's own fields (`build_fields` over the store's
    derivation of the real filings), the ones a starter reads. The same shape `tests/test_ast_data_supply_filings.py`
    hands the server lanes."""
    from tests.fundamentals_pit import _depth as D
    served = D.served(sym)
    return {"schema": "uct.pine-financial/v1", "symbol": sym, "family": "financial", "familyState": "ok",
            "state": "ready", "refreshedAt": 1, "fields": {k: served[k] for k in FILING_FIELDS}}


def _plain(col):
    return [None if not (isinstance(x, (int, float)) and math.isfinite(x)) else float(x) for x in col]


def build() -> dict:
    from tests.test_house_indicators_values import flat_base_boxes, outputs_of, references
    house = json.load(io.open(os.path.join(ROOT, "app/src/components/chart/house/houseIndicators.json"), encoding="utf-8"))
    real = json.load(io.open(os.path.join(ROOT, "tests/fixtures/house/starter_real_bars.json"), encoding="utf-8"))
    nv, spy = real["bars"]["NVDA"], real["bars"]["SPY"]
    filings = filings_document("NVDA")
    values, drawings = {}, {}
    for it in house["indicators"]:
        if not it.get("starter"):
            continue
        ref = references(it["slug"], nv, spy, filings)
        values[it["slug"]] = {k: _plain(ref[k][-TAIL:]) for k in outputs_of(it["definition"])}
        if it["slug"] == "flat_base_box":
            drawings[it["slug"]] = flat_base_boxes(nv)[1]
    return {"why": "tools/house_starter_reference.py: the independent reference over the last %d real NVDA sessions" % TAIL,
            "symbol": "NVDA", "first": nv[-TAIL]["t"], "last": nv[-1]["t"], "tail": TAIL, "values": values,
            "drawings": drawings, "filings": {"NVDA": filings}}


def main(argv) -> int:
    doc = build()
    if "--write" in argv:
        tmp = OUT + ".tmp"
        with io.open(tmp, "w", encoding="utf-8", newline="\n") as f:
            json.dump(doc, f, separators=(",", ":"))
            f.write("\n")
        os.replace(tmp, OUT)
    print(doc["first"], doc["last"], sum(len(v) for v in doc["values"].values()), "outputs")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

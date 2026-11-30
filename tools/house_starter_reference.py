"""The starter library's INDEPENDENT reference values on real bars, for the chart's own lane to be held to.

    python tools/house_starter_reference.py            # print a summary
    python tools/house_starter_reference.py --write    # rewrite tests/fixtures/house/starter_reference_values.json

Every value is `tests/test_house_indicators_values.references` (plain Python written from what each indicator says it
does, no engine code) over the last bars of the real NVDA fixture (`tests/fixtures/house/starter_real_bars.json`).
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


def build() -> dict:
    from tests.test_house_indicators_values import _is_helper, _trees, references
    house = json.load(io.open(os.path.join(ROOT, "app/src/components/chart/house/houseIndicators.json"), encoding="utf-8"))
    real = json.load(io.open(os.path.join(ROOT, "tests/fixtures/house/starter_real_bars.json"), encoding="utf-8"))
    nv, spy = real["bars"]["NVDA"], real["bars"]["SPY"]
    values = {}
    for it in house["indicators"]:
        if not it.get("starter"):
            continue
        ref = references(it["slug"], nv, spy)
        values[it["slug"]] = {
            k: [None if not (isinstance(x, (int, float)) and math.isfinite(x)) else float(x) for x in ref[k][-TAIL:]]
            for k in _trees(it["definition"]) if not _is_helper(k)}
    return {"why": "tools/house_starter_reference.py: the independent reference over the last %d real NVDA sessions" % TAIL,
            "symbol": "NVDA", "first": nv[-TAIL]["t"], "last": nv[-1]["t"], "tail": TAIL, "values": values}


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

"""Write api/data/bars_symbol_since.json: the first day of each symbol's CURRENT run (2026-12-17).

From the vendor's ticker events (`ref/ticker_events.jsonl`, the lake's identity input: identity.py), per record whose
newest event names its own ticker (identity.plan's rule: anything else is noise), the first event of the run of events
on that ticker that reaches today. A renamed company's run starts at its rename (ENOV 2022-03-21, MAGN 2024-11-05), a
listing's at its listing.

Read by api/services/bars_symbol_since.py: a dated intraday window before that day asks the vendor once whether it holds
anything before it, instead of 20 s of warming. The table only says WHEN to ask; the vendor's answer decides.

    python tools/history_lake/symbol_since.py D:/uct-history/ref/ticker_events.jsonl
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.history_lake.identity import MIN_SINCE, current_since, load_records  # noqa: E402,F401

OUT = Path(__file__).resolve().parents[2] / "api" / "data" / "bars_symbol_since.json"
# (`current_since` and `MIN_SINCE` are identity.py's: one rule for the run's first day, here and in the lake's cuts)


def build(records) -> dict:
    by_day: dict = {}
    for r in records:
        s = current_since(r)
        if s and s >= MIN_SINCE:
            by_day.setdefault(s, set()).add(str(r["ticker"]).upper())
    return {d: " ".join(sorted(v)) for d, v in sorted(by_day.items())}


def main(argv) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    since = build(load_records(Path(argv[1])))
    doc = {"version": 1, "generated": _dt.date.today().isoformat(),
           "how": "tools/history_lake/symbol_since.py over the vendor's ticker events: the first day of each "
                  "symbol's current run, keyed by day (symbols space-separated). Read by api/services/bars_symbol_since.py.",
           "since": since}
    tmp = OUT.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(doc, indent=0, separators=(",", ":")) + "\n", encoding="utf-8")
    os.replace(tmp, OUT)
    print(f"{sum(len(v.split()) for v in since.values())} symbols over {len(since)} days -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

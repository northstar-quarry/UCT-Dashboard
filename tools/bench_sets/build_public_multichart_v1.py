"""Builds C:/w/AGENT-BENCH-PUBLIC/public-multichart-v1.json: PUBLIC items for the multiChart context-ref defect
(api/services/uct_agent/turn.py `_context_refs` reads refs from LIST context sections only; `multiChart` is a dict
section, so its ref is never valid and every model-planned multiChart.set becomes "Which one do you mean?").
The oracle plan targets "$multiChart" (the context OBJECT's ref): on master the oracle FAILS (asks); on a fixed head it
must PASS. Board GRID: one NVDA chart, the grid closed (mode workspace, layout 2x2, syncs off).
Run: C:/w/pl-venv/Scripts/python.exe tools/bench_sets/build_public_multichart_v1.py
"""
import json

OUT = "C:/w/AGENT-BENCH-PUBLIC/public-multichart-v1.json"
KEEP = [{"subject": "chart[1].symbol", "op": "unchanged_since_start"}, {"subject": "charts.count", "op": "unchanged_since_start"}]


def mc(args):
    full = {"op": None, "rows": None, "cols": None, "on": None, "name": None, "direction": None}
    return {"action": "multiChart.set", "target": "$multiChart", "args": {**full, **args}}


ITEMS = [
    {"id": "pub-mc-grid-3x3", "family": "multichart", "setup": {"board": "GRID"},
     "turns": [{"say": "open a three by three multi chart grid", "expect": "act", "clauses": 1,
                "oracle_plan": {"ops": [mc({"op": "layout", "rows": 3, "cols": 3})]},
                "state": [{"subject": "grid.mode", "op": "equals", "value": "grid"}, {"subject": "grid.layout", "op": "equals", "value": "3x3"}]}],
     "final_state": KEEP, "wrong_if": "It asks which one, opens another shape, or adds workspace charts."},
    {"id": "pub-mc-sync-time", "family": "multichart", "setup": {"board": "GRID"},
     "turns": [{"say": "keep the time range in sync across the grid charts", "expect": "act", "clauses": 1,
                "oracle_plan": {"ops": [mc({"op": "syncTimeRange", "on": True})]},
                "state": [{"subject": "grid.syncTimeRange", "op": "equals", "value": True}]}],
     "final_state": KEEP, "wrong_if": "It asks which one, or syncs the crosshair instead."},
]


def main() -> int:
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps({"schema": "agent-bench/2", "visibility": "public", "items": ITEMS}, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {OUT}: {len(ITEMS)} items")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

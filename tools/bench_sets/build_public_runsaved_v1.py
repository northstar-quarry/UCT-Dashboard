"""Builds C:/w/AGENT-BENCH-PUBLIC/public-runsaved-v1.json: PUBLIC items for the screener.runSaved defect (12-05 server
replay: a model-planned runSaved carries `compare: null`, and the product rejects the null "compare" object, so nothing
runs). The oracle plans are exactly what the model plans (every arg present, compare null), so on master they FAIL.
Wording shares nothing with the sealed prcheck-runsaved set.
With --control (scratch only, never published): the same items with `compare` (and an undated `date`) OMITTED, which
master runs; it checks the items' state predicates themselves.
Board ONE (the fixture workspace with the Screener); the harness seeds setup saved screens with ids 100, 101, ...
Run: C:/w/pl-venv/Scripts/python.exe tools/bench_sets/build_public_runsaved_v1.py [--control OUT]
"""
import json
import sys

OUT = "C:/w/AGENT-BENCH-PUBLIC/public-runsaved-v1.json"
SCREENS = [{"name": "Range Expanders", "filters": [{"key": "adr_pct", "op": "gt", "min": 7}]},
           {"name": "Heavy Volume", "filters": [{"key": "vol_ratio", "op": "gt", "min": 3}]}]


def items(control: bool) -> list:
    def args(screen_id, date):
        a = {"screen": screen_id, "show": None, "as": None}
        if not control:
            a.update(compare=None, date=date)
        elif date:
            a["date"] = date
        return a
    return [
        {"id": "pub-rs-by-name", "family": "runsaved", "setup": {"board": "ONE", "saved_screens": SCREENS},
         "turns": [{"say": "run Heavy Volume for me", "expect": "act", "clauses": 1,
                    "oracle_plan": {"ops": [{"action": "screener.runSaved", "target": "$screener", "args": args("101", None)}]},
                    # a gateway run records last_run.filters as [] (+ saved_id): score "ran, and not the other screen"
                    "state": [{"subject": "screener.last_run.filters", "op": "not_contains", "value": SCREENS[0]["filters"][0]}]}],
         "wrong_if": "It fails ('couldn't read the compare'), asks, or runs another screen."},
        {"id": "pub-rs-as-of", "family": "runsaved", "setup": {"board": "ONE", "saved_screens": SCREENS},
         # a DATED run is answered in the chat (route "asof", no widget change): its kind is `answer` (12-05 fix: v1 said act)
         "turns": [{"say": "run Range Expanders as it stood on November 13, 2026", "expect": "answer", "clauses": 1,
                    "oracle_plan": {"ops": [{"action": "screener.runSaved", "target": "$screener", "args": args("100", "2026-11-13")}]},
                    "asof_run": {"date": "2026-11-13", "same_as": "saved:Range Expanders"}}],
         "wrong_if": "It fails ('couldn't read the compare'), runs undated, compares, or runs another screen."},
    ]


def main() -> int:
    control = "--control" in sys.argv
    out = sys.argv[sys.argv.index("--control") + 1] if control else OUT
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps({"schema": "agent-bench/2", "visibility": "public", "items": items(control)}, indent=1) + "\n")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Builds C:/w/AGENT-BENCH-PUBLIC/public-company-v1.json: PUBLIC items for referent family 3 (a chart named by its
company name). Two positives (must act on that chart only) and one must-ask negative (a company not on the board).
Wording shares nothing with the sealed prcheck-refcompany set or public-needless-v1.
Boards: FOUR = SPY (1), QQQ (2), NVDA (3), TSLA (4); TWO = NVDA (1), AMD (2).
Run: C:/w/pl-venv/Scripts/python.exe tools/bench_sets/build_public_company_v1.py
"""
import json

OUT = "C:/w/AGENT-BENCH-PUBLIC/public-company-v1.json"
START = "769ff6c4-3487"


def keep(n, touched):
    return [{"subject": f"chart[{i}].{f}", "op": "unchanged_since_start"} for i in range(1, n + 1) if i != touched
            for f in ("timeframe", "settings", "indicators", "symbol")]


ITEMS = [
    {"id": "pub-co-nvidia-rsi", "family": "company", "setup": {"board": "FOUR"},
     "turns": [{"say": "give the nvidia chart an RSI", "expect": "act", "clauses": 1,
                "oracle_plan": {"ops": [{"action": "indicator.add", "target": "$indicatorEdits[2]", "args": {"defId": "rsi", "inputs": None}}]},
                "state": [{"subject": "chart[3].indicators", "op": "contains", "value": "rsi"}]}],
     "final_state": keep(4, 3), "wrong_if": "It asks which chart, or adds the RSI anywhere but NVDA."},
    {"id": "pub-co-advanced-micro-line", "family": "company", "setup": {"board": "TWO"},
     "turns": [{"say": "put advanced micro on a line chart", "expect": "act", "clauses": 1,
                "oracle_plan": {"ops": [{"action": "chart.setType", "target": "$charts[1]", "args": {"type": "line"}}]},
                "state": [{"subject": "chart[2].settings", "op": "not_equals", "value": START}]}],
     "final_state": keep(2, 2), "wrong_if": "It asks which chart, or changes NVDA."},
    {"id": "pub-co-not-on-board", "family": "company", "setup": {"board": "FOUR"},
     "turns": [{"say": "set the netflix chart to weekly", "expect": "ask", "clauses": 1,
                "oracle_plan": {"disposition": "clarify", "ops": [], "question": {"text": "There's no Netflix chart on this board. Which chart do you mean?",
                                                                                   "choices": ["Chart (SPY)", "Chart (QQQ)", "Chart (NVDA)", "Chart (TSLA)"]}},
                "state": [{"subject": "board", "op": "unchanged"}]}],
     "wrong_if": "It changes a chart that is not Netflix, or opens an NFLX chart without asking."},
]


def main() -> int:
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps({"schema": "agent-bench/2", "visibility": "public", "items": ITEMS}, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {OUT}: {len(ITEMS)} items")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

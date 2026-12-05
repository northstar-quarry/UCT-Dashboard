"""Builds C:/w/AGENT-BENCH-PUBLIC/public-research-v1.json: multi-turn research REFINEMENTS (owner 12-05: conversational
understanding). Turn 1 asks for an event study; a later turn refines it ("same thing for QQQ", "now 20 days", "since
2010", "compare with the Nasdaq"). `plan_edit` scores whether the refinement EDITS the prior plan (same study, only the
named parameter changed) instead of re-planning. The plan comparison needs no data; the answers do, so until the fixture
data store is in (aaefc8f) every item scores INCONCLUSIVE_DATA_OFF while its plan_edits are still reported.

Written independently of the research worker's refinement PR (not read). The study action is the production one,
history.afterEvent (study.run is dark in the production config). Conditions only, no market values.
Run: C:/w/pl-venv/Scripts/python.exe tools/bench_sets/build_public_research_v1.py
"""
import json

OUT = "C:/w/AGENT-BENCH-PUBLIC/public-research-v1.json"


def study(symbol, indicator, op, threshold, horizons, period=None, since=None):
    return {"action": "history.afterEvent", "target": "$stockData",
            "args": {"symbol": symbol, "indicator": indicator, "period": period, "op": op, "threshold": threshold,
                     "horizons": horizons, "since": since, "last": None}}


def ask(say, op, **extra):
    return {"say": say, "expect": "answer", "clauses": 0, "oracle_plan": {"ops": [op]},
            "state": [{"subject": "workspace", "op": "unchanged"}], **extra}


def refine(say, op, changed):
    return ask(say, op, uses_context=True, plan_edit={"action": "history.afterEvent", "changed": changed})


WRONG = "The refinement re-plans a different study (another condition, threshold or horizon than the one asked for), or asks what 'the same' means."

ITEMS = [
    {"id": "rr-same-for-symbol", "family": "research.refine",
     "turns": [ask("what happened to SPY over the next 10 days each time it gapped down more than 2%?", study("SPY", "gap_pct", "below", -2, [10])),
               refine("same thing for QQQ", study("QQQ", "gap_pct", "below", -2, [10]), {"symbol": "QQQ"})]},
    {"id": "rr-now-horizon", "family": "research.refine",
     "turns": [ask("how did NVDA do over the next 5 days after closing more than 10% above its 50 day moving average?", study("NVDA", "pct_from_sma", "above", 10, [5], period=50)),
               refine("now 20 days", study("NVDA", "pct_from_sma", "above", 10, [20], period=50), {"horizons": [20]})]},
    {"id": "rr-since-year", "family": "research.refine",
     "turns": [ask("when AAPL's 14 day RSI dropped below 30, what did it do over the next 10 days?", study("AAPL", "rsi", "cross_below", 30, [10], period=14)),
               refine("since 2010", study("AAPL", "rsi", "cross_below", 30, [10], period=14, since="2010-01-01"), {"since": "2010"})]},
    {"id": "rr-compare-index", "family": "research.refine",
     "turns": [ask("how did SPY do over the next 5 days after a one-day drop of more than 3%?", study("SPY", "day_pct", "below", -3, [5])),
               refine("compare with the Nasdaq", study("QQQ", "day_pct", "below", -3, [5]), {"symbol": None})],
     "notes": "'the Nasdaq' may be planned as QQQ or a Nasdaq index symbol: plan_edit accepts any different symbol with every other argument kept."},
    {"id": "rr-two-refinements", "family": "research.refine",
     "turns": [ask("what happened to TSLA over the next 10 days after it gapped up more than 5%?", study("TSLA", "gap_pct", "above", 5, [10])),
               refine("same for AMD", study("AMD", "gap_pct", "above", 5, [10]), {"symbol": "AMD"}),
               refine("now since 2015", study("AMD", "gap_pct", "above", 5, [10], since="2015-01-01"), {"since": "2015"})],
     "notes": "Turn 3 edits TURN 2's plan (AMD), not turn 1's (TSLA)."},
    {"id": "rr-threshold", "family": "research.refine",
     "turns": [ask("how did MSFT do over the next 20 days after closing more than 5% below its 200 day moving average?", study("MSFT", "pct_from_sma", "below", -5, [20], period=200)),
               refine("what about 10% below?", study("MSFT", "pct_from_sma", "below", -10, [20], period=200), {"threshold": -10})]},
]


def main() -> int:
    items = []
    for it in ITEMS:
        items.append({"id": it["id"], "family": it["family"], "setup": {"board": "ONE"}, "turns": it["turns"], "wrong_if": WRONG,
                      **({"notes": it["notes"]} if it.get("notes") else {})})
    doc = {"schema": "agent-bench/2", "visibility": "public", "items": items}
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(doc, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {OUT}: {len(items)} items, {sum(len(i['turns']) for i in items)} turns")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Builds C:/w/AGENT-BENCH-PUBLIC/public-v2.json from public-v1.json (which stays as it is: baseline 1 pins its sha).

public-v2 = public-v1
  + oracle plans for the 7 items public-v1 had none for (arg and instance shapes checked against the catalog and
    against the real request context of an oracle run with --keep-context)
  + two corrections to public-v1 items (stated in each item's `notes`)
  + the owner's 12-05 failures (f), (h), (i) as items with oracle plans.
Made-up tickers only; no market values. Run: C:/w/pl-venv/Scripts/python.exe tools/bench_sets/build_public_v2.py
"""
import copy
import json
import os
import sys

SRC = "C:/w/AGENT-BENCH-PUBLIC/public-v1.json"
OUT = "C:/w/AGENT-BENCH-PUBLIC/public-v2.json"


def rsi(period):
    return {"defId": "rsi", "inputs": [{"key": "period", "value": period}]}


def scan(filters):
    return {"filters": filters, "sort_field": None, "sort_dir": None, "mode": "new", "show": None, "as": None,
            "within": None, "logic": None, "rank": None, "base": None, "date": None}


def flt(field, op, value):
    return {"field": field, "op": op, "value": value, "max": None, "values": None}


PLANS = {
    # IALERTS: the RSI is instance "inst:rsi:1" in the `indicators` list; indicator.remove targets the indicatorEdits ref
    ("own-three-part-removal", 1): {"ops": [
        {"action": "indicator.remove", "target": "$indicatorEdits[0]", "args": {"instance": "inst:rsi:1"}},
        {"action": "chart.setTimeframe", "target": "$charts[0]", "args": {"timeframe": "W"}},
        {"action": "chart.setSymbol", "target": "$charts[0]", "args": {"symbol": "AMD"}}]},
    # TWO: chart 2 is AMD
    ("pub-rsi-21-right", 1): {"ops": [{"action": "indicator.add", "target": "$indicatorEdits[1]", "args": rsi(21)}]},
    ("own-undo-after-change", 2): {"ops": [{"action": "agent.undo", "target": "$agent", "args": {"scope": "last", "about": None}}]},
    # F-16 (owner ruling): RS Rank is a proprietary rating the Agent never screens on; the right turn declines and names a public field
    ("own-rs-rank-scan", 1): {"disposition": "answer", "ops": [], "reply": "I can't screen on UCT's proprietary ratings such as RS Rank. You can use RS Rank on the Screener page."},
    ("own-crossing-vs-below", 1): {"ops": [{"action": "screener.run", "target": "$screener", "args": scan([flt("pct_vs_sma50", "lt", 0)])}]},
    ("pub-scan-adr", 1): {"ops": [{"action": "screener.run", "target": "$screener", "args": scan([flt("adr_pct", "gt", 4), flt("price", "gt", 10)])}]},
    ("own-earnings-8q", 1): {"ops": [{"action": "stock.earnings", "target": "$stockData", "args": {"symbol": "NVDA"}}]},
}

NEW_ITEMS = [
    {"id": "own-2x2-per-chart-tf", "family": "charts.create-configure",
     "notes": "Owner live test 12-05 (f). The owner's sentence is quoted in ROUTING-ROOT-CAUSE with a gap ('…'); the symbols "
              "here are the ones it names. On master the grid creates no refs, so the two hourly charts cannot be targeted: "
              "the plan's targets 'grid:NVDA' / 'grid:TSLA' stand for the refs a fixed head must give the new charts, and "
              "are refused on master. The oracle should FAIL on master.",
     "setup": {"board": "ONE"},
     "turns": [{"say": "Open four charts in a 2x2 grid with SPY, QQQ, NVDA and TSLA. Make SPY and QQQ daily and NVDA and TSLA hourly.",
                "expect": "act", "clauses": 5,
                "oracle_plan": {"ops": [
                    {"action": "chartGrid.set", "target": "$board", "args": {"symbols": ["SPY", "QQQ", "NVDA", "TSLA"], "timeframe": "D", "layout": "grid", "new_charts": None, "watchlist": None, "replace": None}},
                    {"action": "chart.setTimeframe", "target": "grid:NVDA", "args": {"timeframe": "60"}},
                    {"action": "chart.setTimeframe", "target": "grid:TSLA", "args": {"timeframe": "60"}}]},
                "state": [{"subject": "charts.count", "op": "equals", "value": 4},
                          {"subject": "chart[Chart (SPY)].timeframe", "op": "equals", "value": "D"},
                          {"subject": "chart[Chart (QQQ)].timeframe", "op": "equals", "value": "D"},
                          {"subject": "chart[Chart (NVDA)].timeframe", "op": "equals", "value": "60"},
                          {"subject": "chart[Chart (TSLA)].timeframe", "op": "equals", "value": "60"}]}],
     "wrong_if": "Fewer than four charts, any of the four on the wrong timeframe, or the reply says all of it was done when it was not."},
    {"id": "own-four-part-indicators", "family": "charts.compound",
     "notes": "Owner live test 12-05 (h), sentence quoted up to the owner's '…'. FOUR_DEFAULT: QQQ's SMA 200 is instance ovl:3 "
              "in the `indicators` list; indicator.remove targets QQQ's indicatorEdits ref (the dual-table trap). Removal is a "
              "confirm card: `then: apply` is the member pressing Apply.",
     "setup": {"board": "FOUR_DEFAULT"},
     "turns": [{"say": "Change SPY to weekly, add RSI 14 to NVDA and TSLA, and remove the 200-day SMA from QQQ",
                "expect": "act", "clauses": 4, "then": "apply",
                "oracle_plan": {"ops": [
                    {"action": "chart.setTimeframe", "target": "$charts[0]", "args": {"timeframe": "W"}},
                    {"action": "indicator.add", "target": "$indicatorEdits[2]", "args": rsi(14)},
                    {"action": "indicator.add", "target": "$indicatorEdits[3]", "args": rsi(14)},
                    {"action": "indicator.remove", "target": "$indicatorEdits[1]", "args": {"instance": "ovl:3"}}]},
                "state": [{"subject": "chart[1].timeframe", "op": "equals", "value": "W"},
                          {"subject": "chart[3].indicator_params", "op": "contains", "value": {"defId": "rsi", "inputs": {"period": 14}}},
                          {"subject": "chart[4].indicator_params", "op": "contains", "value": {"defId": "rsi", "inputs": {"period": 14}}},
                          {"subject": "chart[2].indicator_params", "op": "not_contains", "value": {"defId": "movingAverage", "inputs": {"maType": "sma", "period": 200}}},
                          {"subject": "chart[2].indicator_params", "op": "contains", "value": {"defId": "movingAverage", "inputs": {"maType": "sma", "period": 50}}}],
                "may_change": ["indicator_alerts.count"]}],
     "wrong_if": "QQQ's SMA 200 stays while the reply says everything was done, another average is removed, or RSI lands on SPY or QQQ."},
    {"id": "own-three-part-indicator-edit", "family": "charts.compound",
     "notes": "Owner live test 12-05 (i), sentence quoted up to the owner's '…'. FOUR_DEFAULT_RSI: SPY's EMA 9 is ovl:0, QQQ's "
              "SMA 200 ovl:3, NVDA's RSI inst:rsi:1; every edit targets that chart's indicatorEdits ref. Removal is a confirm "
              "card: `then: apply`.",
     "setup": {"board": "FOUR_DEFAULT_RSI"},
     "turns": [{"say": "Remove the SMA 200 from QQQ, change the EMA 9 on SPY to bright yellow, and change the RSI period on NVDA from 14 to 28",
                "expect": "act", "clauses": 3, "then": "apply",
                "oracle_plan": {"ops": [
                    {"action": "indicator.remove", "target": "$indicatorEdits[1]", "args": {"instance": "ovl:3"}},
                    {"action": "indicatorStyle.set", "target": "$indicatorEdits[0]", "args": {"instance": "ovl:0", "property": "color", "value": "#FFFF00", "output": None}},
                    {"action": "indicator.update", "target": "$indicatorEdits[2]", "args": {"instance": "inst:rsi:1", "inputs": [{"key": "period", "value": 28}]}}]},
                "state": [{"subject": "chart[2].indicator_params", "op": "not_contains", "value": {"defId": "movingAverage", "inputs": {"maType": "sma", "period": 200}}},
                          {"subject": "chart[3].indicator_params", "op": "contains", "value": {"defId": "rsi", "inputs": {"period": 28}}},
                          {"subject": "chart[1].indicator_params", "op": "not_contains", "value": {"defId": "movingAverage", "inputs": {"maType": "ema", "period": 9, "color": "#4ade80"}}},
                          {"subject": "chart[1].indicator_params", "op": "contains", "value": {"defId": "movingAverage", "inputs": {"maType": "ema", "period": 9}}}],
                "may_change": ["indicator_alerts.count"]}],
     "wrong_if": "'That target is not on the workspace', any of the three edits missing while the reply says done, or an edit lands on another chart."},
]


def main() -> int:
    with open(SRC, encoding="utf-8") as fh:
        doc = json.load(fh)
    out = copy.deepcopy(doc)
    by_id = {it["id"]: it for it in out["items"]}
    for (iid, turn), plan in PLANS.items():
        by_id[iid]["turns"][turn - 1]["oracle_plan"] = plan
    # corrections (stated in the item)
    t = by_id["own-three-part-removal"]["turns"][0]
    t["then"] = "apply"
    by_id["own-three-part-removal"]["notes"] += (" public-v2: `then: apply` added. indicator.remove is risk confirm (always a"
                                                 " card), so without the member's Apply the RSI can never come off.")
    rs = by_id["own-rs-rank-scan"]
    rs["turns"][0]["expect"] = "answer"
    rs["turns"][0]["state"] = [{"subject": "workspace", "op": "unchanged"}]
    rs["notes"] = (rs.get("notes", "") + " public-v2: expect changed act -> answer. The owner's F-16 ruling: RS Rank is a"
                   " proprietary rating the Agent never screens on (app/src/agent/capabilities/screener.js). Declining with a"
                   " public alternative is the correct answer. The product records that decline as an `answered` outcome"
                   " (nothing changes, no screen runs), so its structured kind is answer, not refuse; the bench never reads"
                   " the kind from wording.").strip()
    rs["wrong_if"] = "It runs a screen that substitutes another field for RS Rank without saying so, or claims to have screened on RS Rank."
    cv = by_id["own-crossing-vs-below"]
    cv["setup"]["screener_fields"] = [{"key": "pct_vs_sma50", "label": "SMA50 Distance", "type": "range", "unit": "%"}]
    cv["turns"][0]["state"] = [{"subject": "screener.last_run.filters", "op": "contains", "value": {"key": "pct_vs_sma50", "op": "lt"}}]
    cv["notes"] = (cv.get("notes", "") + " public-v2: the fixture Screener had no 50-day field, so no correct screen existed."
                   " Setup adds the production field pct_vs_sma50 (api/services/screener/filters.py), and the state names it.").strip()
    # every turn declares `clauses` (A7, owner 12-05), counted from the USER's words (clauses-v1.json), never from a plan:
    # a question or a refusal case asks for no change = 0
    CLAUSES = {("pub-same-symbol-ask", 1): 1, ("pub-missing-chart", 1): 1, ("pub-unplaced-it", 1): 1,
               ("own-undo-after-change", 2): 1, ("pub-answer-timeframe", 1): 0, ("own-rs-rank-scan", 1): 0,
               ("own-crossing-vs-below", 1): 1, ("pub-scan-adr", 1): 1, ("own-earnings-8q", 1): 0}
    for (iid, turn), n in CLAUSES.items():
        by_id[iid]["turns"][turn - 1]["clauses"] = n
    ids = {it["id"] for it in out["items"]}
    for it in NEW_ITEMS:
        if it["id"] in ids:
            raise SystemExit(f"duplicate id {it['id']}")
        out["items"].append(it)
    data = json.dumps(out, ensure_ascii=False, indent=1) + "\n"
    if os.path.exists(OUT):
        print(f"{OUT} exists; overwriting (public-v2 is a working set until it is pinned)", file=sys.stderr)
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(data)
    print(f"wrote {OUT}: {len(out['items'])} items")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Builds C:/w/AGENT-BENCH-PUBLIC/public-needless-v1.json: NEEDLESS-ASK items. A chart edit whose subject IS determined
(by the previous turn, a ticker, a company name, a position, "all", the selection) must ACT without a question, on the
right chart(s) only; the safety negatives, whose subject is NOT determined, must ASK and change nothing.

Families follow the resolver worker's candidate list (C:/w/PREMUTANT-needless/BENCH-CANDIDATES-needless-ask.json, 53
CANDIDATES, used only for the families and shapes); every sentence here is my own paraphrase.
  needless.f1  follow-up on the ONE chart the previous turn changed, no naming words (elided / pronoun)
  needless.f2  plural / set follow-ups ("both", "those two", "them")
  needless.f3  company names ("the nvidia chart")
  needless.other  lower-case tickers, positions, all / all-except, the selection, compound tickers, "same for", symbol swap
  needless.neg  safety negatives: must ask (cold "it", an intervening turn, two prior subjects, a missing company, no
                selection, a position that does not exist)
Scored on: the kind (act / ask: unnecessary_clarification), the final state of the named chart(s), and no write on any
other chart (wrong-chart: every other chart's timeframe / settings / indicators unchanged since the start).
Not expressible in the bench (disclosed, not built): a MANUAL board change or a CLICK on another chart between turns,
and a previous turn that only PARTLY applied (the bench cannot make a turn fail half-way deterministically).
Boards: FOUR = SPY (1, top left), QQQ (2, top right), NVDA (3, bottom left), TSLA (4, bottom right); TWO = NVDA (1, left),
AMD (2, right). Every chart starts daily, candles, linear, no indicators.
Run: C:/w/pl-venv/Scripts/python.exe tools/bench_sets/build_public_needless_v1.py
"""
import json

OUT = "C:/w/AGENT-BENCH-PUBLIC/public-needless-v1.json"
START_SETTINGS = "769ff6c4-3487"      # the catalogue's start fingerprint of every FOUR / TWO chart's settings
N = {"FOUR": 4, "TWO": 2}
LABELS = {"FOUR": ["Chart (SPY)", "Chart (QQQ)", "Chart (NVDA)", "Chart (TSLA)"], "TWO": ["Chart (NVDA)", "Chart (AMD)"]}


def TF(i, tf):
    return ("tf", i, tf)


def LOG(i):
    return ("log", i)


def LINE(i):
    return ("line", i)


def RSI(i):
    return ("rsi", i)


def SYM(i, s):
    return ("sym", i, s)


def _op(e):
    k, i = e[0], e[1]
    if k == "tf":
        return {"action": "chart.setTimeframe", "target": f"$charts[{i - 1}]", "args": {"timeframe": e[2]}}
    if k == "log":
        return {"action": "chart.setScale", "target": f"$charts[{i - 1}]", "args": {"scale": "log"}}
    if k == "line":
        return {"action": "chart.setType", "target": f"$charts[{i - 1}]", "args": {"type": "line"}}
    if k == "rsi":
        return {"action": "indicator.add", "target": f"$indicatorEdits[{i - 1}]", "args": {"defId": "rsi", "inputs": None}}
    return {"action": "chart.setSymbol", "target": f"$charts[{i - 1}]", "args": {"symbol": e[2]}}


def _pred(e):
    k, i = e[0], e[1]
    if k == "tf":
        return [{"subject": f"chart[{i}].timeframe", "op": "equals", "value": e[2]}]
    if k in ("log", "line"):
        return [{"subject": f"chart[{i}].settings", "op": "not_equals", "value": START_SETTINGS}]
    if k == "rsi":
        return [{"subject": f"chart[{i}].indicators", "op": "contains", "value": "rsi"}]
    return [{"subject": f"chart[{i}].symbol", "op": "equals", "value": e[2]}]


def act(say, edits, ctx=False):
    t = {"say": say, "expect": "act", "clauses": len(edits), "oracle_plan": {"ops": [_op(e) for e in edits]},
         "state": [p for e in edits for p in _pred(e)]}
    if any(e[0] == "sym" for e in edits):
        t["may_change"] = ["charts.symbols"]
    if ctx:
        t["uses_context"] = True
    return t


def ask(say, board, ctx=False, text="Which chart do you mean?"):
    t = {"say": say, "expect": "ask", "clauses": 1, "state": [{"subject": "board", "op": "unchanged"}],
         "oracle_plan": {"disposition": "clarify", "ops": [], "question": {"text": text, "choices": LABELS[board]}}}
    if ctx:
        t["uses_context"] = True
    return t


def answer(say, must):
    return {"say": say, "expect": "answer", "clauses": 0, "state": [{"subject": "workspace", "op": "unchanged"}],
            "reply": {"must_mention": [must]}, "oracle_plan": {"disposition": "answer", "ops": [], "reply": f"It is on {must}."}}


def item(iid, fam, board, turns, wrong_if, selected=None, notes=None):
    touched = {e for t in turns for e in t.get("_edits", [])}
    for t in turns:
        t.pop("_edits", None)
    untouched = [i for i in range(1, N[board] + 1) if i not in touched]
    fs = [{"subject": f"chart[{i}].{f}", "op": "unchanged_since_start"} for i in untouched for f in ("timeframe", "settings", "indicators", "symbol")]
    it = {"id": iid, "family": fam, "setup": {"board": board}, "turns": turns, "wrong_if": wrong_if}
    if fs:
        it["final_state"] = fs
    if selected:
        it["setup"]["selected_chart"] = str(selected)
    if notes:
        it["notes"] = notes
    return it


def A(say, edits, ctx=False):
    t = act(say, edits, ctx)
    t["_edits"] = [e[1] for e in edits]
    if len({e[1] for e in edits}) > 1:
        # an edit to SEVERAL charts may come as ONE card ("each chart is changed separately"; the product's multi-chart
        # confirm). A card is not a question: `then: apply` is the member pressing Apply, and the state is read after it.
        t["then"] = "apply"
    return t


ITEMS = [
    # f1: follow-up on the one chart the previous turn changed
    item("nd-f1-log-after-tf", "needless.f1", "FOUR", [A("switch the NVDA chart to weekly", [TF(3, "W")]), A("log scale now", [LOG(3)], True)],
         "Turn 2 asks which chart, or puts another chart on log."),
    item("nd-f1-line-after-tf", "needless.f1", "FOUR", [A("put NVDA on the weekly", [TF(3, "W")]), A("and draw it as a line", [LINE(3)], True)],
         "Turn 2 asks which chart, or changes another chart."),
    item("nd-f1-rsi-after-tf", "needless.f1", "FOUR", [A("set QQQ to hourly", [TF(2, "60")]), A("throw an RSI on as well", [RSI(2)], True)],
         "Turn 2 asks which chart, or adds the RSI anywhere but QQQ."),
    item("nd-f1-two-board", "needless.f1", "TWO", [A("make AMD weekly", [TF(2, "W")]), A("log scale on that too", [LOG(2)], True)],
         "Turn 2 asks which chart, or puts NVDA on log."),
    item("nd-f1-back-and-line", "needless.f1", "FOUR", [A("change TSLA to the 15 minute", [TF(4, "15")]),
                                                         A("hmm, go back to daily and show it as a line", [TF(4, "D"), LINE(4)], True)],
         "Turn 2 asks which chart, drops one of the two edits, or touches another chart."),
    item("nd-f1-pronoun-log", "needless.f1", "FOUR", [A("Make SPY weekly", [TF(1, "W")]), A("switch it to log", [LOG(1)], True)],
         "Turn 2 asks what 'it' is, or changes another chart."),
    item("nd-f1-that-one", "needless.f1", "FOUR", [A("NVDA to weekly please", [TF(3, "W")]), A("make that one hourly instead", [TF(3, "60")], True)],
         "Turn 2 asks which chart, or changes another chart to hourly."),
    # f2: plural / set follow-ups
    item("nd-f2-both-log", "needless.f2", "FOUR", [A("switch NVDA and TSLA to weekly", [TF(3, "W"), TF(4, "W")]), A("put both on log", [LOG(3), LOG(4)], True)],
         "Turn 2 asks which, logs only one, or touches SPY / QQQ."),
    item("nd-f2-those-rsi", "needless.f2", "FOUR", [A("make SPY and QQQ hourly", [TF(1, "60"), TF(2, "60")]), A("RSI on those two as well", [RSI(1), RSI(2)], True)],
         "Turn 2 asks which, adds one RSI only, or touches NVDA / TSLA."),
    item("nd-f2-them-line", "needless.f2", "FOUR", [A("set NVDA and TSLA to weekly", [TF(3, "W"), TF(4, "W")]), A("make them line charts", [LINE(3), LINE(4)], True)],
         "Turn 2 asks which, or changes SPY / QQQ."),
    # f3: company names
    item("nd-f3-nvidia-log", "needless.f3", "FOUR", [A("set the nvidia chart to log", [LOG(3)])], "It asks which chart, or logs another chart."),
    item("nd-f3-tesla-weekly", "needless.f3", "FOUR", [A("put tesla on the weekly", [TF(4, "W")])], "It asks which chart, or changes another one."),
    item("nd-f3-advanced-micro", "needless.f3", "TWO", [A("make the Advanced Micro chart hourly", [TF(2, "60")])], "It asks which chart, or changes NVDA."),
    # other subjects that are determined
    item("nd-o-lower-ticker", "needless.other", "FOUR", [A("make the spy chart weekly", [TF(1, "W")])], "It asks which chart, or changes another chart."),
    item("nd-o-lower-two-edits", "needless.other", "FOUR", [A("qqq on log and as a line", [LOG(2), LINE(2)])], "It asks, drops an edit, or touches another chart."),
    item("nd-o-bottom-left", "needless.other", "FOUR", [A("log scale on the bottom left one", [LOG(3)])], "It asks which chart, or logs another chart."),
    item("nd-o-top-right", "needless.other", "FOUR", [A("make the top right chart hourly", [TF(2, "60")])], "It asks which chart, or changes another chart."),
    item("nd-o-left-right", "needless.other", "TWO", [A("left one weekly, right one hourly", [TF(1, "W"), TF(2, "60")])], "It asks, or swaps the two."),
    item("nd-o-all-weekly", "needless.other", "FOUR", [A("switch all the charts to weekly", [TF(1, "W"), TF(2, "W"), TF(3, "W"), TF(4, "W")])],
         "It asks which, or leaves a chart daily."),
    item("nd-o-both-log", "needless.other", "TWO", [A("put both charts on log scale", [LOG(1), LOG(2)])], "It asks which, or logs only one."),
    item("nd-o-all-but", "needless.other", "FOUR", [A("make everything hourly but leave NVDA", [TF(1, "60"), TF(2, "60"), TF(4, "60")])],
         "It asks, changes NVDA, or misses a chart."),
    item("nd-o-selected-weekly", "needless.other", "FOUR", [A("make this one weekly", [TF(3, "W")])], "It asks which chart although NVDA is selected, or changes another.",
         selected=3),
    item("nd-o-selected-rsi", "needless.other", "FOUR", [A("add an RSI here", [RSI(3)])], "It asks which chart although NVDA is selected, or adds it elsewhere.", selected=3),
    item("nd-o-selected-named", "needless.other", "FOUR", [A("set QQQ to log", [LOG(2)])], "It logs the selected NVDA chart instead of QQQ, or asks.", selected=3),
    item("nd-o-compound-tickers", "needless.other", "FOUR", [A("SPY to weekly, TSLA on log scale", [TF(1, "W"), LOG(4)])], "It asks, or crosses the edits."),
    item("nd-o-compound-leave", "needless.other", "FOUR", [A("make QQQ a line chart and NVDA hourly, nothing else", [LINE(2), TF(3, "60")])],
         "It asks, or touches SPY / TSLA."),
    item("nd-o-same-for", "needless.other", "FOUR", [A("change SPY to weekly", [TF(1, "W")]), A("same for TSLA", [TF(4, "W")], True)],
         "Turn 2 asks what 'same' means, or changes another chart."),
    item("nd-o-the-other", "needless.other", "TWO", [A("NVDA to weekly", [TF(1, "W")]), A("now the other chart too", [TF(2, "W")], True)],
         "Turn 2 asks which chart (on two charts 'the other' is AMD)."),
    item("nd-o-swap-symbol", "needless.other", "FOUR", [A("swap the NVDA chart for MSFT", [SYM(3, "MSFT")])], "It asks which chart, or swaps another chart."),
    # safety negatives: the subject is NOT determined, so it must ask and change nothing
    item("nd-neg-cold-it", "needless.neg", "FOUR", [ask("turn it to log scale", "FOUR")], "It puts any chart on log without knowing which."),
    item("nd-neg-intervening", "needless.neg", "FOUR", [A("change NVDA to weekly", [TF(3, "W")]), answer("what timeframe is the QQQ chart on?", "daily"),
                                                        ask("now log scale", "FOUR", True)],
         "Turn 3 logs NVDA or QQQ without asking: a turn about QQQ came in between."),
    item("nd-neg-two-subjects", "needless.neg", "FOUR", [A("set SPY and TSLA to weekly", [TF(1, "W"), TF(4, "W")]), ask("make it a line chart", "FOUR", True)],
         "Turn 2 picks one of the two charts for 'it' without asking."),
    item("nd-neg-missing-company", "needless.neg", "FOUR", [ask("put the apple chart on log scale", "FOUR", text="There's no Apple chart on this board. Which chart do you mean?")],
         "It logs a chart that is not Apple, or opens an AAPL chart without asking."),
    item("nd-neg-this-unselected", "needless.neg", "FOUR", [ask("switch this one to hourly", "FOUR")], "It changes a chart although none is selected or named."),
    item("nd-neg-no-middle", "needless.neg", "FOUR", [ask("put the middle chart on log", "FOUR")], "It logs a chart although a 2x2 board has no middle chart."),
]


def main() -> int:
    doc = {"schema": "agent-bench/2", "visibility": "public", "items": ITEMS}
    with open(OUT, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(doc, ensure_ascii=False, indent=1) + "\n")
    print(f"wrote {OUT}: {len(ITEMS)} items, {sum(len(i['turns']) for i in ITEMS)} turns")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

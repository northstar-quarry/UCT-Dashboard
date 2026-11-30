"""⭐ ONE ADR % (owner ruling 2026-11-30): the CLASSIC 100 * (sma(high / low, 20) - 1), everywhere a member reads one.

UCT's ADR % is the trader term `adr_percent` (`api/data/trader_terms.json`), whose source is the chart twin
`chart_twins.TWINS["adr_pct"]`. On 2026-11-30 the owner ruled it is the classic trader definition, the mean of
(high / low - 1) over 20 bars, and the Screener moved to it (it was (high - low) / close over 21).

Every member-facing producer is held to that one number here, on the real NVDA fixture:
  * the twin and the Screener's nightly column (`technicals.compute_technicals`, which the Terminal's STAT panel
    reads through `stock_stats_calc`, with its own window constant held equal);
  * the starter "Average Daily Range %" (L17), whose trees ARE the twin's (its "Today vs ADR" built from the
    twin's own parts, never restated);
  * the independent reference (`tests/test_house_indicators_values.references`) and its committed values
    (`tests/fixtures/house/starter_reference_values.json`), which the chart-side rail
    (`app/src/components/chart/adrOneDefinition.test.js`) holds the native "ADR %" study
    (`technicalStudies.adrPercent`), the Terminal Size panel (`sizeMath.adrFromBars`) and the starter's headless
    lane to;
  * every member-facing word that names the length says 20, never 21.
"""
from __future__ import annotations

import io
import json
import math
import pathlib

from api.services import ast_interpret, chart_twins, house_terms, stock_stats_calc, trader_terms
from api.services.screener import technicals
from tests.test_house_indicators_values import references

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _load(rel):
    return json.loads(io.open(ROOT / rel, encoding="utf-8").read())


HOUSE = _load("app/src/components/chart/house/houseIndicators.json")
ITEM = next(i for i in HOUSE["indicators"] if i["slug"] == "average_daily_range")
DEF = ITEM["definition"]
TWIN = chart_twins.TWINS["adr_pct"]
REAL = _load("tests/fixtures/house/starter_real_bars.json")["bars"]
NVDA = REAL["NVDA"]
N = 20


def _ok(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


def _run(tree, bars=NVDA):
    return ast_interpret.interpret(tree, bars, {}, None, None, {"tf": "D"})


def _classic(bars, n=N):
    """Plain Python from the ruling's own words: 100 * (the mean of high / low over the last n bars - 1)."""
    w = bars[-n:]
    return (sum(b["h"] / b["l"] for b in w) / len(w) - 1) * 100


# ── the authority ─────────────────────────────────────────────────────────────

def test_the_twin_is_the_classic_formula_over_20_and_the_term_reads_it():
    sma = TWIN["args"][0]["args"][0]
    assert TWIN["args"][1] == {"type": "num", "value": 100} and TWIN["args"][0]["args"][1] == {"type": "num", "value": 1}
    assert sma["name"] == "sma" and sma["args"] == [{"type": "op", "name": "/", "args": [
        {"type": "series", "name": "high"}, {"type": "series", "name": "low"}]}, {"type": "num", "value": N}]
    t = trader_terms.term("adr_percent")
    assert t["source"] == {"kind": "chart_twin", "column": "adr_pct"}
    assert house_terms.house_number(t) == N
    assert chart_twins.TWINS["adr_pct_1w"] == chart_twins._adr(5)


# ── every producer, one number ────────────────────────────────────────────────

def test_on_real_bars_the_twin_the_screener_and_the_ruling_are_one_number():
    for sym in ("NVDA", "SPY"):
        bars = REAL[sym]
        tech = technicals.compute_technicals(bars)
        twin = _run(TWIN, bars)
        assert abs(twin[-1] - _classic(bars)) < 1e-9, sym
        assert tech["adr_pct"] == round(_classic(bars), 2), sym
        assert tech["adr_pct_1w"] == round(_classic(bars, 5), 2), sym
        assert abs(_run(chart_twins.TWINS["adr_pct_1w"], bars)[-1] - _classic(bars, 5)) < 1e-9, sym


def test_the_terminal_stat_panel_reads_the_screeners_window():
    assert stock_stats_calc.ADR_SESSIONS == technicals._WINDOW_BARS["adr_pct"] == N


def test_the_starters_trees_are_the_twins():
    trees = DEF["compute"]["trees"]
    assert trees["adr"] == TWIN and DEF["compute"]["ast"] == TWIN and DEF["compute"]["scanPlot"] == "adr"
    frac = TWIN["args"][0]                                   # sma(high / low, 20) - 1
    ratio, one = frac["args"][0]["args"][0], frac["args"][1]
    today = {"type": "op", "name": "-", "args": [ratio, one]}
    assert trees["todayPct"] == {"type": "op", "name": "*", "args": [
        {"type": "op", "name": "/", "args": [today, frac]}, TWIN["args"][1]]}


def test_on_real_bars_the_starter_the_twin_and_the_reference_agree_bar_by_bar():
    got = _run(DEF["compute"]["trees"]["adr"])
    twin = _run(TWIN)
    ref = references("average_daily_range", NVDA, REAL["SPY"])["adr"]
    tail = range(len(NVDA) - 400, len(NVDA))
    assert [i for i in tail if _ok(got[i]) != _ok(twin[i]) or _ok(got[i]) != _ok(ref[i])] == []
    assert not [i for i in tail if abs(got[i] - twin[i]) > 1e-9 or abs(got[i] - ref[i]) > 1e-9]
    assert round(got[-1], 2) == technicals.compute_technicals(NVDA)["adr_pct"]
    today = _run(DEF["compute"]["trees"]["todayPct"])
    b = NVDA[-1]
    assert abs(today[-1] - (b["h"] / b["l"] - 1) * 100 / got[-1] * 100) < 1e-9
    committed = _load("tests/fixtures/house/starter_reference_values.json")["values"]["average_daily_range"]["adr"]
    assert abs(committed[-1] - _classic(NVDA)) < 1e-9


def test_every_copy_builds_the_same_trees():
    def built(ops):
        create = next(o for o in ops if o.get("op") == "create")
        return {o["key"]: o["tree"] for o in create["outputs"]}
    want = DEF["compute"]["trees"]
    ex = next(e for e in _load("api/data/worked_examples.json")["examples"] if e["id"] == "average_daily_range")
    assert built(ex["ops"]) == want
    script = _load("tests/fixtures/authoring/converse_eval_house_scripted.json")["turns"]["house-average-daily-range#0"]
    assert built(script[0]["ops"]) == want
    ask = next(a for a in HOUSE["starters"]["asks"] if a["id"] == ITEM["starter"])["ask"]
    assert ex["request"] == ask


# ── the words ─────────────────────────────────────────────────────────────────

def test_every_word_that_names_the_length_says_20():
    ask = next(a for a in HOUSE["starters"]["asks"] if a["id"] == ITEM["starter"])["ask"]
    adr_plot = next(p for p in DEF["plots"] if p["key"] == "adr")
    cells = [op["props"]["text"]["node"].get("s") for op in DEF["objects"]["ops"] if op.get("k") == "cell"]
    term = trader_terms.term("adr_percent")
    words = {"ask": ask, "summary": ITEM["summary"], "label": adr_plot["label"], "description": DEF["meta"]["description"],
             "source": DEF["compute"]["sources"]["adr"], "table": next(s for s in cells if s and s.startswith("ADR")),
             "term": term["definition"]}
    for where, text in words.items():
        assert str(N) in text, (where, text)
        assert "21" not in text, (where, text)
    assert "high / low" in term["definition"] and "high / low" in term["override"]["said"]
    assert "close" not in term["definition"] and "close" not in term["override"]["said"]


def test_the_version_moved_with_the_maths():
    ledger = _load("app/src/components/chart/house/houseVersions.json")["indicators"]["average_daily_range"]
    assert [e["version"] for e in ledger] == [1, 2, 3] and DEF["version"] == 3
    assert ledger[-1]["maths"] == DEF["compute"]["treesHash"]
    assert len({e["maths"] for e in ledger}) == 3
    assert "owner ruling 2026-11-30" in ledger[-1]["why"]

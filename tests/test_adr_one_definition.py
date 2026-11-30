"""⭐ ONE ADR % (2026-11-30): the starter "Average Daily Range %" (L17) computes the house ADR %, the Screener's.

UCT's house ADR % is the trader term `adr_percent` (`api/data/trader_terms.json`), whose source is the chart twin
`chart_twins.TWINS["adr_pct"]`: the mean of (high - low) / close over 21 bars, x100, held equal to the Screener's nightly
column by `tests/test_chart_twins_parity.py`. Until version 2 the starter averaged high / low - 1 over 20 bars and
labelled it "ADR % (20)": a member saw two ADR % numbers for one stock.

This file holds the starter to the ONE authority, so the two cannot drift apart again:
  1. THE TREES: the starter's `adr` IS the twin's tree, and its "Today vs ADR" divides today's range, read the same way,
     by that same ADR (both parts taken from the twin, never restated here).
  2. THE NUMBERS: on the real NVDA fixture, the starter's `adr` and the twin agree bar by bar, and the newest bar equals
     the Screener's own column.
  3. EVERY COPY: the worked example, the converse-eval case and its scripted answer build the same trees.
  4. THE WORDS: every member-facing word that names the length says 21, never 20.
"""
from __future__ import annotations

import io
import json
import math
import pathlib

from api.services import ast_interpret, chart_twins
from api.services.screener import technicals

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _load(rel):
    return json.loads(io.open(ROOT / rel, encoding="utf-8").read())


HOUSE = _load("app/src/components/chart/house/houseIndicators.json")
ITEM = next(i for i in HOUSE["indicators"] if i["slug"] == "average_daily_range")
DEF = ITEM["definition"]
TWIN = chart_twins.TWINS["adr_pct"]
REAL = _load("tests/fixtures/house/starter_real_bars.json")["bars"]["NVDA"]


def _today_vs(twin):
    """Today's range read the twin's way, as a percent of the twin's ADR: both parts lifted out of the twin itself."""
    sma = twin["args"][0]
    assert sma["type"] == "call" and sma["name"] == "sma"
    day_range = sma["args"][0]
    return {"type": "op", "name": "*", "args": [{"type": "op", "name": "/", "args": [day_range, sma]},
                                                 {"type": "num", "value": 100}]}


def _ok(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


def _length(twin):
    return twin["args"][0]["args"][1]["value"]


# ── 1. the trees ──────────────────────────────────────────────────────────────

def test_the_house_term_is_the_twin():
    terms = _load("api/data/trader_terms.json")
    term = next(t for t in (terms.get("terms") or terms) if isinstance(t, dict) and t.get("id") == "adr_percent")
    assert term["source"] == {"kind": "chart_twin", "column": "adr_pct"}


def test_the_starters_adr_is_the_twin_and_today_vs_adr_reads_the_same_adr():
    trees = DEF["compute"]["trees"]
    assert trees["adr"] == TWIN
    assert trees["todayPct"] == _today_vs(TWIN)
    assert DEF["compute"]["scanPlot"] == "adr" and DEF["compute"]["ast"] == TWIN


# ── 2. the numbers ────────────────────────────────────────────────────────────

def test_on_real_bars_the_starter_and_the_twin_are_one_number_and_it_is_the_screeners():
    got = ast_interpret.interpret(DEF["compute"]["trees"]["adr"], REAL, {}, None, None, {"tf": "D"})
    twin = ast_interpret.interpret(TWIN, REAL, {}, None, None, {"tf": "D"})
    both = [i for i in range(len(REAL)) if _ok(got[i]) and _ok(twin[i])]
    assert len(both) > 1000
    assert [i for i in range(len(REAL)) if _ok(got[i]) != _ok(twin[i])] == []
    assert not [i for i in both if abs(got[i] - twin[i]) > 1e-9]
    assert round(got[-1], 2) == technicals.compute_technicals(REAL)["adr_pct"]
    today = ast_interpret.interpret(DEF["compute"]["trees"]["todayPct"], REAL, {}, None, None, {"tf": "D"})
    b = REAL[-1]
    assert abs(today[-1] - (b["h"] - b["l"]) / b["c"] * 100 / got[-1] * 100) < 1e-9


# ── 3. every copy ─────────────────────────────────────────────────────────────

def _built(ops):
    create = next(o for o in ops if o.get("op") == "create")
    return {o["key"]: o["tree"] for o in create["outputs"]}


def test_every_copy_builds_the_same_trees():
    want = DEF["compute"]["trees"]
    ex = next(e for e in _load("api/data/worked_examples.json")["examples"] if e["id"] == "average_daily_range")
    assert _built(ex["ops"]) == want
    script = _load("tests/fixtures/authoring/converse_eval_house_scripted.json")["turns"]["house-average-daily-range#0"]
    assert _built(script[0]["ops"]) == want
    ask = next(a for a in HOUSE["starters"]["asks"] if a["id"] == ITEM["starter"])["ask"]
    assert ex["request"] == ask


# ── 4. the words ──────────────────────────────────────────────────────────────

def test_every_word_that_names_the_length_says_the_twins_length():
    n = _length(TWIN)
    assert n == 21
    ask = next(a for a in HOUSE["starters"]["asks"] if a["id"] == ITEM["starter"])["ask"]
    adr_plot = next(p for p in DEF["plots"] if p["key"] == "adr")
    cells = [op["props"]["text"]["node"].get("s") for op in DEF["objects"]["ops"] if op.get("k") == "cell"]
    words = {"ask": ask, "summary": ITEM["summary"], "label": adr_plot["label"], "description": DEF["meta"]["description"],
             "source": DEF["compute"]["sources"]["adr"], "table": next(s for s in cells if s and s.startswith("ADR"))}
    for where, text in words.items():
        assert str(n) in text, (where, text)
        assert "20" not in text, (where, text)


def test_the_version_moved_with_the_maths():
    ledger = _load("app/src/components/chart/house/houseVersions.json")["indicators"]["average_daily_range"]
    assert ledger[-1]["version"] == DEF["version"] == 2
    assert ledger[-1]["maths"] == DEF["compute"]["treesHash"] != ledger[0]["maths"]

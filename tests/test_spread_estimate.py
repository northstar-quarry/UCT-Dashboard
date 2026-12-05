"""THE BID-ASK SPREAD STAND-IN IS ONE CHECKED FORMULA, HANDED WHOLE (2026-12-05, capability matrix Set E speed + stability).

UCT holds no quotes, so "the spread between the bid and ask" is answered with an ESTIMATE from each bar's high and low
(`data_catalogue.IMPOSSIBLE_FAMILIES`, F044). The lanes were told only the estimator's name and derived it: a
Corwin-Schultz tree of 8-10k characters, 60-144 s on the local rig (past the door's 90 s ceiling) and different numbers
run to run. Now every lane is handed `api/data/spread_estimate.json` (Abdi-Ranaldo 2017): the formula lane its tree to
copy, a script lane its text. Here: the tree's values equal a plain-Python calculation of the paper's estimator, and the
note carries it. `spreadEstimate.test.js` holds the text equal to the tree by the shipped parser. No paid calls.
"""
from __future__ import annotations

import math

from api.services import ast_interpret, call_expansions
from api.services import data_catalogue as cat
from tests.test_house_indicators_values import _walk


def chl_spread_pct(bars, n):
    """Abdi and Ranaldo (2017), two-day corrected, one bar back: sqrt(max(4 * (c[1] - eta[1]) * (c[1] - eta), 0)), averaged."""
    c = [math.log(b["c"]) for b in bars]
    eta = [(math.log(b["h"]) + math.log(b["l"])) / 2 for b in bars]
    per = [None] + [math.sqrt(max(4 * (c[i - 1] - eta[i - 1]) * (c[i - 1] - eta[i]), 0.0)) for i in range(1, len(bars))]
    out = []
    for i in range(len(bars)):
        win = per[i - n + 1:i + 1] if i >= n - 1 else []
        out.append(None if len(win) < n or None in win else 100 * sum(win) / n)
    return out


def test_THE_FORMULA_its_values_are_the_papers_estimator():
    est = cat.spread_estimate()
    bars = _walk(7, n=400)
    got = ast_interpret.interpret(call_expansions.expand_calls(est["tree"]), bars)
    want = chl_spread_pct(bars, est["length"])
    compared = 0
    for g, w in zip(got, want):
        if w is None:
            continue
        assert g is not None and math.isfinite(g) and abs(g - w) <= 1e-9 * max(1.0, abs(w)), (g, w)
        compared += 1
    assert compared > 300
    assert all(w is None or w > 0 for w in want)   # an estimate in percent: the two-day correction keeps it above 0


def test_CONTROL_another_length_moves_the_values():
    bars = _walk(7, n=400)
    a, b = chl_spread_pct(bars, 21), chl_spread_pct(bars, 10)
    assert sum(1 for x, y in zip(a, b) if x is not None and y is not None and abs(x - y) > 1e-6) > 100


def test_THE_NOTE_every_lane_is_handed_the_formula():
    est = cat.spread_estimate()
    [note] = cat.impossible_notes("the spread between the bid and ask each minute")
    assert note["family"] == "quote_spread" and note["tree"] == est["tree"] and note["formula"] == est["formula"]
    assert "Abdi-Ranaldo" in note["stand_in"] and "never another estimator" in note["stand_in"]
    assert est["formula"] in cat.script_lane_facts("plot the bid/ask spread")
    assert "Abdi-Ranaldo" in cat.STAND_IN_RULE and "Corwin" not in cat.STAND_IN_RULE


def test_CONTROL_another_family_carries_no_formula():
    [note] = cat.impossible_notes("cumulative delta from the bid and ask")
    assert note["family"] == "order_flow" and "tree" not in note and "formula" not in note
    assert "100 * sqrt" not in cat.script_lane_facts("cumulative delta from the bid and ask")

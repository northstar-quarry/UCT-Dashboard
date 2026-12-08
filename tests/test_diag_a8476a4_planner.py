"""Diag a8476a4 (2026-12-07), planner classes: rails for the chart door's pre-model reading.

1a. a TradingView built-in's name is never refused as an unknown NAME before the model is asked;
1b. a person's possessive name before a lowercase concept is no unknown name;
2.  the named library's longer reading wins ("slow stochastic RSI" is the Stochastic RSI);
3.  a named library OUTPUT is looked up before the vernacular word inside it.
Each rail was seen red against the code before its fix (mutant noted per test)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.services import definition_concierge as dc
from api.services import definition_conversation as conv
from api.services import named_indicators

ROOT = Path(__file__).resolve().parent.parent
CHART = {"symbol": "SPY", "timeframe": "1D"}


def _gate(message):
    got = conv.understand_turn(message, CHART)
    return (got.get("refusal") or {}).get("gate"), got


def _inventory_names():
    rows = json.loads((ROOT / "docs/indicators/builtin-parity-inventory.json").read_text(encoding="utf-8"))["builtins"]
    return {r["slug"] for r in rows if r["status"] != "needs-data"}


def _census_builtins():
    rows = json.loads((ROOT / "docs/pine/census-full/population.json").read_text(encoding="utf-8"))["rows"]
    return {r["key"].split(":", 1)[1].split("__")[0] for r in rows if r.get("population") == "builtin"}


def test_the_builtin_names_file_covers_every_census_builtin():
    """(2026-12-08 maint1, 7) every census built-in, those on data UCT does not serve included: the model says what
    it cannot read, never the door's unknown-name refusal."""
    held = json.loads((ROOT / "api/data/tradingview_builtin_names.json").read_text(encoding="utf-8"))["names"]
    assert {n["slug"] for n in held} == _census_builtins()
    assert _inventory_names() <= _census_builtins()


def _library_spellings():
    out = set()
    for e in named_indicators.entries() + named_indicators.held_names():
        for n in [e.get("name"), *(e.get("aliases") or [])]:
            out.add(dc._builtin_key(n))
    return out


@pytest.mark.parametrize("lead", ["", "can you add ", "I want ", "add "])
def test_no_tradingview_builtin_name_is_refused_as_an_unknown_name(lead):
    """(mutant: `_tradingview_builtin` returning False refuses e.g. "Rob Booker Ziv Ghost Pivots")"""
    held = json.loads((ROOT / "api/data/tradingview_builtin_names.json").read_text(encoding="utf-8"))["names"]
    known = _library_spellings()
    refused = []
    for n in held:
        if dc._builtin_key(n["name"]) in known:
            continue                                   # the library answers for it (checked, or held by name)
        gate, got = _gate(lead + n["name"])
        if any(x.get("reason") == conv.UNKNOWN_NAME_REASON.format(name=x.get("phrase"))
               for x in (got.get("refusal") or {}).get("not_understood") or got.get("not_understood") or []):
            refused.append(n["name"])
    assert refused == []


def test_a_name_nobody_publishes_is_still_refused():
    gate, _ = _gate("add Brannock Wave Oscillator")
    assert gate == "concept:ungrounded"


def test_a_persons_possessive_before_a_concept_is_no_unknown_name():
    """(mutant: `_possessive_before_a_concept` returning False refuses "Mark Minervini's")"""
    for ask in ["mark Mark Minervini's volatility contraction", "draw Peter Brandt's ascending triangle"]:
        gate, _ = _gate(ask)
        assert gate is None, ask


def test_a_possessive_inside_a_title_case_name_stays_a_name():
    assert dc._possessive_before_a_concept("add Wilder's Smoothing", list(dc._WORD_TOKEN.finditer("add Wilder's Smoothing")), 2,
                                           conv.CHART_LEXICON) is False
    gate, _ = _gate("add Brannock's Wave Oscillator")
    assert gate == "concept:ungrounded"


@pytest.mark.parametrize("ask", ["add the slow stochastic RSI", "add a fast stochastic RSI", "add the full stochastic rsi"])
def test_the_longer_library_reading_wins(ask):
    """(mutant: dropping the overlap skip in `_matches` names `stochastic_oscillator`)"""
    _, got = _gate(ask)
    assert [e["id"] for e in got.get("named") or []] == ["stochastic_rsi"]


def test_a_plain_slow_stochastic_is_still_the_oscillator():
    _, got = _gate("add the slow stochastic")
    assert [e["id"] for e in got.get("named") or []] == ["stochastic_oscillator"]


def test_a_named_output_is_looked_up_before_the_vernacular_word():
    """(mutant: removing the `_inside_a_named_output` skip refuses "Strong" as concept:ambiguous)"""
    gate, got = _gate("show the Strong bull HA bars from heikin ashi trend")
    assert gate is None
    assert not [n for n in got.get("not_understood") or [] if n.get("gate") == "concept:ambiguous"]


def test_the_vernacular_word_alone_is_still_declined():
    plan = dc.plan("show strong stocks", dc.INDICATOR_KIND, lexicon=conv.CHART_LEXICON, strict_names=True)
    assert any(n["gate"] == "concept:ambiguous" for n in plan["not_understood"])

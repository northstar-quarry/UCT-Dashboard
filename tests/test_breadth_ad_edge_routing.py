"""⛔⛔ THE CONVENTIONAL A/D TICKERS REACH THE BREADTH POD (2026-12-06, owner on production).

`USAD` / `NSAD` / `NYAD` charts painted blank while `UCTAD` drew: the edge router sends a bare word to the
stock-bars tier unless it starts with `UCT` or carries a colon, and the tier answered the aliases `bars: []`
(`no_data`, a valid 200). Two guards, both pinned here:

1. the edge's `BREADTH_AD_ALIASES` equals every bare-word A/D alias the server resolves (`library_aliases`);
2. the server resolves each of them to the canonical breadth id (so web answers them when they arrive).

The chart itself fetches the canonical id (`app/src/hooks/useBreadthSymbols.js::canonicalBreadthSymbol`,
pinned by `breadthAliasCanonical.test.js`).
"""
from __future__ import annotations

import os
import re

from api.services import breadth_symbols as bs

WORKER = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                      "edge", "bars-edge-router", "worker.js")


def _worker_ad_aliases() -> set[str]:
    src = open(WORKER, encoding="utf-8").read()
    m = re.search(r"BREADTH_AD_ALIASES\s*=\s*new Set\(\[(.*?)\]\)", src, re.S)
    assert m, "the worker must declare BREADTH_AD_ALIASES"
    return set(re.findall(r'"([^"]+)"', m.group(1)))


def _bare_ad_aliases() -> dict[str, str]:
    """`{alias: canonical}` for the A/D aliases the edge cannot recognise by syntax."""
    canon = {c for c, t in bs.AD_TICKERS.items() if t != c}
    return {a: c for a, c in bs.library_aliases().items()
            if c in canon and ":" not in a and not a.upper().lstrip("$").startswith("UCT")}


def test_the_edge_routes_every_bare_word_ad_alias_to_the_web_pod():
    """A new A/D alias missing from the edge list is answered `bars: []` by the tier: a blank chart, no error."""
    assert _worker_ad_aliases() == set(_bare_ad_aliases())


def test_every_ad_alias_the_edge_sends_to_web_resolves_there():
    aliases = _bare_ad_aliases()
    assert {"USAD", "NSAD", "NYAD"} <= set(aliases)
    for alias, canon in aliases.items():
        assert canon in bs.AD_TICKERS
        assert ":" in canon, f"{alias} must resolve to a colon id the edge routes by syntax, got {canon}"


def test_the_edge_list_holds_no_identity_the_syntax_rule_already_routes():
    for sym in _worker_ad_aliases():
        assert ":" not in sym and not sym.lstrip("$").upper().startswith("UCT")

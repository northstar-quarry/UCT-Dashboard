"""A saved indicator stored as a shared graph can be used by another indicator, like any other.

A large indicator is stored as one graph its outputs share (`user_definitions.materialize`). Each output is still one
formula. CLAIMED: the copy taken of an output is the SAME copy its inlined twin gives (tree, hash, what it reads);
the numbers a program is handed are the same; the row reads the same in its compact form; and an output whose formula
is larger than one copy may hold is refused with its size.
Mutation-proved: ci/mutants/house-columns.json (HGC).
"""
from __future__ import annotations

import pytest

from api.services import compute_graph
from api.services import definition_uses as du
from api.services import user_definitions as ud
from tests.test_script_uses import store  # noqa: F401 - the fixture: a store with alert tables

USER = "member-uses"
GRAPH_ID, INLINE_ID = "u_5100aa0000a1", "u_5100aa0000a2"
GRAPH = {"graphVersion": compute_graph.GRAPH_VERSION, "parameters": {},
         "nodes": [{"type": "series", "name": "close"}, {"type": "num", "value": 4},
                   {"type": "call", "name": "sma", "args": [0, 1]}, {"type": "series", "name": "mult"},
                   {"type": "op", "name": "*", "args": [2, 3]}, {"type": "op", "name": "-", "args": [0, 4]}],
         "outputRoots": {"avg": 4, "gap": 5}}
SOURCES = {"avg": "sma(close, 4) * mult", "gap": "close - sma(close, 4) * mult"}
INPUTS = [{"key": "mult", "type": "float", "label": "Times", "default": 2, "min": 1, "max": 50}]


def _doc(def_id, name, *, graph):
    trees = compute_graph.expand_graph(GRAPH)
    compute = {"kind": "ast", "scanPlot": "avg", "treesHash": ud.trees_hash(trees), "fn": ud.ast_hash(trees["avg"])}
    compute.update({"graph": GRAPH} if graph else {"trees": trees, "ast": trees["avg"], "source": SOURCES["avg"],
                                                  "sources": SOURCES})
    return {"schemaVersion": 1, "id": def_id, "version": 1, "meta": {"name": name}, "placement": {"target": "pane"},
            "compute": compute, "inputs": INPUTS,
            "plots": [{"key": "avg", "style": "line", "role": "primary"}, {"key": "gap", "style": "line"}]}


@pytest.fixture
def both(store):  # noqa: F811
    ud.save(USER, GRAPH_ID, _doc(GRAPH_ID, "Stored as a graph", graph=True))
    ud.save(USER, INLINE_ID, _doc(INLINE_ID, "Stored inline", graph=False))
    return ud.get(USER, GRAPH_ID), ud.get(USER, INLINE_ID)


@pytest.mark.parametrize("output", ["avg", "gap"])
def test_the_copy_is_its_inlined_twins(both, output):
    graph, inline = both
    assert compute_graph.declares_graph(graph["definition"]["compute"])          # the control: it is stored as one
    assert not compute_graph.declares_graph(inline["definition"]["compute"])
    pair = [du.copy_for_script(row, output) for row in (graph, inline)]
    same = [{k: v for k, v in c.items() if k not in ("def_id", "name", "version")} for c in pair]
    assert same[0] == same[1]
    assert same[0]["tree"] == du.source_tree(ud.compact_row(graph), output)      # and from the form without its forest


def test_a_program_that_names_it_is_given_its_copy_and_the_list_offers_it(both):
    got = du.resolve_for_script(USER, [{"alias": "g", "name": "Stored as a graph", "output": "gap"}])
    assert got["refused"] == [] and got["uses"][0]["output"] == "gap"
    listed = {r["def_id"]: r for r in du.usable_for_script(USER)}
    assert listed[GRAPH_ID]["usable"] is True, listed[GRAPH_ID]


def test_an_output_larger_than_a_copy_may_be_is_refused_with_its_size(both, monkeypatch):
    monkeypatch.setattr(du, "MAX_COPY_BYTES", 100)
    with pytest.raises(du.UseRefused, match="a copy may hold at most"):
        du.source_tree(both[0], "gap")

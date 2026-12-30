"""(2026-12-30) "Find more" says how a signal's past fires did. One whose value is settled by later bars has no such answer."""
from __future__ import annotations

import pytest

from api.services import definition_find_more as fm
from api.services import definition_uses as du
from api.services import user_definitions

PIVOT = {"type": "call", "name": "pivotlow",
         "args": [{"type": "series", "name": "low"}, {"type": "num", "value": 2}, {"type": "num", "value": 2}]}
KNOWN = {"type": "offset", "value": 2, "args": [PIVOT]}
PLAIN = {"type": "series", "name": "close"}


def _signal(tree):
    return {"type": "op", "name": ">", "args": [tree, {"type": "num", "value": 0}]}


def _formula(tree):
    # the scan alias is clean: the OUTPUT's own tree is what is asked
    return {"compute": {"kind": "ast", "ast": _signal(PLAIN), "trees": {"hit": _signal(tree)}}, "inputs": [],
            "plots": [{"key": "hit", "style": "markers"}]}


def _program(tree):
    use = {"alias": "Swing", "name": "Swing", "def_id": "u_00000000f4a1", "version": 1, "output": "value",
           du.COPY_TREE: tree, "tree_hash": user_definitions.ast_hash(tree), "semantics": 2}
    return {"compute": {"kind": "script", "source": "indicator({ uses: ['Swing'], outputs: { hit: {} }, compute(bar) "
                                                    "{ return { hit: bar.use('Swing') !== null } } })", "uses": [use]},
            "inputs": [], "plots": [{"key": "hit", "style": "markers"}]}


class Reached(Exception):
    pass


@pytest.mark.parametrize("build", [_formula, _program])
def test_a_signal_settled_by_later_bars_is_not_graded(monkeypatch, build):
    from api.services import indicator_columns as ic

    def columns(*a, **k):
        raise Reached
    monkeypatch.setattr(ic, "user_columns", columns)
    said = fm.context_for({"definition": build(PIVOT)}, "hit", "AAA", now=0.0, reader=None)
    assert "up to 2 bars after it" in said["refused"] and "not graded" in said["refused"]
    for clean in (KNOWN, PLAIN):                                      # CONTROL: these go on to read the history
        with pytest.raises(Reached):
            fm.context_for({"definition": build(clean)}, "hit", "AAA", now=0.0, reader=None)

"""⭐⭐ (2026-12-12, fix lane G) A TABLE'S CELLS ARE CHECKED: a cell that never has a value is a fault, one blank today is a fact.

Canary stats_table-008: 7 of 16 turns on the shipping model drew a "Longest recovery" row with nothing beside it while the reply
described the number, and the check said "0 lines plot with values and no look-ahead". The cells and the part at fault come from
the engine (`doorVerifyDrawings.cells.test.js`); here the engine is played and the words are checked. Synthetic columns."""
import json

import pytest

from api.services import door_self_verify as dsv
from api.services import door_verify_engine as dve
from tests.test_door_verify_every_lane import _bars

CHART = {"sym": "AAPL", "tf": "D"}
CELLS = [{"key": "now", "label": "Current"}, {"key": "rec", "label": "Longest recovery"}]


def _run(monkeypatch, rec, cells=CELLS, lines=0):
    """The check, where the recovery column is `rec(bar count)`; the engine names the part only when asked."""
    sent = []

    def run(req, **_kw):
        sent.append(req)
        n = len(req["bars"])
        outs = {"now": {"type": "line", "label": "now", "hidden": True}, "rec": {"type": "line", "label": "rec", "hidden": True},
                **{f"l{i}": {"type": "line", "label": f"l{i}"} for i in range(lines)}}
        cols = {"now": [1.0 * i for i in range(n)], "rec": rec(n), **{f"l{i}": [1.0 * j for j in range(n)] for i in range(lines)}}
        named = [dict(c, part="cummax(x)", code=dsv.UNKNOWN_START) if req.get("parts") and c["key"] == "rec" else c for c in cells or []]
        return {"ok": True, "meta": {"outputs": outs}, "columns": cols, **({"cells": named} if cells else {})}
    monkeypatch.setattr(dve, "run", run)
    monkeypatch.setattr(dve, "available", lambda: True)
    monkeypatch.setattr(dsv, "read_exchange", lambda sym: None)
    monkeypatch.setattr(dsv, "read_bars", lambda sym, tf: list(_bars(260)))
    monkeypatch.setattr(dsv, "read_history", lambda sym, tf, cap: list(_bars(cap)))
    dsv._FORMULA_RUNS.clear()
    return sent, dsv.verify_formula({"ops": [{"op": "create"}]}, "a table of drawdown stats", CHART)


def test_A_CELL_THAT_NEVER_HAS_A_VALUE_is_found_and_its_repair_is_told_the_part(monkeypatch):
    _, v = _run(monkeypatch, lambda n: [None] * n)
    assert [f.code for f in v.findings] == ["cell-empty"]
    assert "the table cell `Longest recovery` has no value on any bar" in dsv.line_for(v)
    assert "cummax" not in dsv.line_for(v)               # the member is not told the formula
    note = dsv.repair_note(v.facts, v.findings, "definition")
    assert "`cummax(x)` has no value although everything it reads has one" in note and "Use a window instead" in note


def test_A_WARM_UP_IS_NOT_A_FAULT_the_longer_history_decides(monkeypatch):
    _, v = _run(monkeypatch, lambda n: [None] * min(n, 600) + [1.0] * max(0, n - 600))
    assert v.findings == []
    assert v.ok and dsv.line_for(v) is None                      # (2026-12-12) a table that works is not reported on


def test_BLANK_ONLY_NOW_IS_SAID_and_not_repaired(monkeypatch):
    _, v = _run(monkeypatch, lambda n: [1.0] * (n - 5) + [None] * 5)
    assert v.findings == []
    assert dsv.line_for(v) == "On the newest bar, `Longest recovery` in the table is blank."


def test_A_BLANK_CELL_IS_SAID_beside_the_signals_too():
    facts = {"sym": "AAPL", "tf": "D", "bars": 260, "cells": 2, "blank": ["Avg up move"],
             "events": [{"key": "e", "label": "Inside day", "count": 3, "last": "22 Jan"}]}
    assert dsv.verified_line(facts) == ("On the last 260 daily bars, `Inside day` fired 3 times, most recently 22 Jan. "
                                        "On the newest bar, `Avg up move` in the table is blank.")


def test_THE_LINE_says_nothing_of_lines_and_table_values_that_show(monkeypatch):
    full = lambda n: [1.0] * n                           # noqa: E731
    _, v = _run(monkeypatch, full, lines=2)
    assert v.ok and v.facts["cells"] == 2 and dsv.line_for(v) is None
    _, none = _run(monkeypatch, full, cells=None, lines=2)
    assert none.ok and dsv.line_for(none) is None


def test_THE_PARTS_are_asked_for_on_the_longer_run_only(monkeypatch):
    sent, _ = _run(monkeypatch, lambda n: [None] * n)
    assert ["parts" in r for r in sent] == [False, True]
    sent, _ = _run(monkeypatch, lambda n: [1.0] * n)
    assert len(sent) == 1                                # nothing blank: no second run


@pytest.mark.parametrize("cells", [None, "x", [None], [{"key": "nope"}], [{}]])
def test_AN_ODD_ANSWER_says_nothing(cells):
    assert dsv.check_cells(cells, {"a": [None]}) == []
    json.dumps(dsv._cell_facts({}, cells, {"a": [None]}))

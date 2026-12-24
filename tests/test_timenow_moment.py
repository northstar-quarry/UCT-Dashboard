"""Pine's ``timenow`` in the server's clock: the moment of the calculation where one is handed in, the newest bar's own time
where none is, which is every alert, scan and backtest. The chart lane's clock is held to the same file by
``timenowMoment.test.js``."""
import json
from pathlib import Path

import pytest

from api.services import ast_interpret
from api.services import indicator_compute as ic

ROOT = Path(__file__).resolve().parents[1]
DOC = json.loads((ROOT / "tests/fixtures/ast/clock_moment_parity.json").read_text())
MOMENT = 1798064177401           # 2026-12-23 17:16:17.401 in New York
BARS = DOC["bars"]["daily"]


@pytest.mark.parametrize("case", DOC["cases"], ids=lambda c: c["_"])
def test_both_clocks_answer_the_same(case):
    got = ic.compute_clock(DOC["bars"][case["bars"]], case["tf"], False, moment_ms=case["momentMs"])
    assert {k: got[k] for k in case["expected"]} == case["expected"]


def test_the_moment_stands_on_every_bar_and_nothing_else_moves():
    was, now = ic.compute_clock(BARS, "D", False), ic.compute_clock(BARS, "D", False, moment_ms=MOMENT)
    assert {k for k in was if was[k] != now[k]} <= set(ic.CLOCK_NOW)
    assert [set(now[k]) for k in ic.CLOCK_NOW] == [{MOMENT / 1000}, {2026}, {12}, {23}, {17}, {16}]
    assert now["nowtime"][0] * 1000 == MOMENT


def test_told_nothing_it_is_the_newest_bars_own_time():
    for moment in (None, 0, True, float("nan"), "1798064177401", MOMENT / 1000):
        got = ic.compute_clock(BARS, "D", False, moment_ms=moment)
        assert [got[k] for k in ic.CLOCK_NOW] == [got[k] for k in ic.CLOCK_LASTBAR_TIME]


def _run(tree, **opts):
    return ast_interpret.interpret(tree, BARS, opts={"tf": "D", "newest_bar_is_forming": False, **opts})


def test_the_python_interpreter_takes_it_for_the_charts_own_bars_only():
    leaf = {"type": "series", "name": "nowtime"}
    newest = ic.compute_clock(BARS, "D")["time"][-1]
    assert (_run(leaf)[0], _run(leaf, moment_ms=MOMENT)[0]) == (newest, MOMENT / 1000)
    for tree in ({"type": "tf_live", "value": "W", "args": [leaf]}, {"type": "sym", "value": "SPY", "args": [leaf]}):
        a, b = (_run(tree, symbols={"SPY": BARS}, **o) for o in ({}, {"moment_ms": MOMENT}))
        # the newest bar of the set that is read: another symbol's own, or the week the chart's newest bar is in
        assert str(a) == str(b) and a[-1] in (newest, ic.compute_clock(BARS[3:], "D")["time"][0])

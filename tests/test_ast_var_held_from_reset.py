"""Engine 131 -- a Pine ``var`` whose last reset lies on the loaded bars is known, however far back that is, in the
Python lane, held to the JS lane's own output (``ast/varHeldFromReset.test.js`` writes the fixture and grades every served
bar against the same script run from the listing; this file asks only that the two lanes give one answer).
"""
from __future__ import annotations

import io
import json
import pathlib

import pytest

from api.services import ast_interpret as ai

DOC = json.load(io.open(pathlib.Path(__file__).parent / "fixtures" / "ast" / "var_held_from_reset_parity.json", encoding="utf-8"))


@pytest.mark.parametrize("cut", ["800", "450"])
@pytest.mark.parametrize("case", DOC["cases"], ids=lambda c: c["name"])
def test_the_python_lane_reproduces_the_js_lane(case, cut):
    want = case["runs"][cut]
    sink: dict = {}
    got = ai.interpret(case["ast"], DOC["bars"][-int(cut):], {}, opts=dict(DOC["opts"], chartClockSink=sink))
    assert [v is None for v in got] == [v is None for v in want["expected"]]
    for a, b in zip(got, want["expected"]):
        if b is not None:
            assert a == pytest.approx(b, rel=1e-9, abs=1e-9)
    assert sorted(sink) == want["codes"]


def test_the_cases_hold_both_answers():
    newest = [c["runs"]["800"]["expected"][-1] is not None for c in DOC["cases"]]
    assert newest.count(True) >= 8 and newest.count(False) >= 6

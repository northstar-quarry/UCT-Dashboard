"""⭐⭐ (2026-12-13) A HELPER COMPUTED ON A HIGHER TIMEFRAME, ON THE SERVER: ``bar.tfTa(code, name, src, len)``.

The chart computes it as the formula lane's ``tf(<fn>(src, len), code)`` (``app/.../jsLaneTfTa.test.js``); the server's
lanes (the alert lane and the door's self-check) build the SAME tree from the SAME table (``crossContext.json``), so a
script the chart draws is armed and checked on the same values."""
from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import ast_interpret
from api.services import script_server_lane as ssl

ROOT = Path(__file__).resolve().parents[1]
FX = json.loads((ROOT / "tests/fixtures/ast/p5_cross_context_parity.json").read_text("utf-8"))
DEF_ID = "u_c3c3c3c3c3c3"
S = lambda n: {"type": "series", "name": n}                       # noqa: E731


def test_the_key_and_the_tree_are_the_charts_spelling():
    assert ssl.parse_read_key("|W|atr(14)") == {"base": "|W|close", "sym": "", "tf": "W", "field": "atr(14)", "back": 0,
                                                "helper": True}
    assert ssl.read_tree("", "W", "atr(14)") == {"type": "tf", "value": "W", "args": [
        {"type": "call", "name": "atrPine", "args": [S("high"), S("low"), S("close"), {"type": "num", "value": 14}]}]}
    hl2 = {"type": "op", "name": "/", "args": [{"type": "op", "name": "+", "args": [S("high"), S("low")]}, {"type": "num", "value": 2}]}
    assert ssl.read_tree("", "D", "ema(hl2,10)") == {"type": "tf", "value": "D", "args": [
        {"type": "call", "name": "ema", "args": [hl2, {"type": "num", "value": 10}]}]}
    for bad in ("macd(close,12)", "atr(close,14)", "ema(14)", "sma(close,501)", "ema(foo,5)"):
        assert ssl.read_helper(bad) is None, bad
    assert ssl.parse_read_key("||atr(14)")["base"] == "||atr(14)"     # no timeframe: an undeclared read, never a helper


@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


SRC = ("indicator({ timeframes: ['W'], outputs: { atr: {}, ema: {} }, compute(bar) { "
       "return { atr: bar.tfTa('W', 'atr', 3), ema: bar.tfTa('W', 'ema', 'hlc3', 3) } } })")


def test_the_alert_lane_computes_the_formula_lanes_value(qjs):
    d = {"id": DEF_ID, "compute": {"kind": "script", "source": SRC, "timeframes": ["W"]},
         "plots": [{"key": k, "style": "line"} for k in ("atr", "ema")], "inputs": []}
    supply = aus._script_reads_supply(d, aus._script_read_fns(DEF_ID, d), FX["bars"], FX["tf"])
    r = ssl.run(SRC, FX["bars"], {}, supply)
    for key, field in (("atr", "atr(3)"), ("ema", "ema(hlc3,3)")):
        want = [None if (v is None or (isinstance(v, float) and math.isnan(v))) else v
                for v in ast_interpret.interpret(ssl.read_tree("", "W", field), FX["bars"])]
        got = r["columns"][key]
        assert any(v is not None for v in want), key
        assert len(got) == len(want)
        for g, w in zip(got, want):
            assert (g is None) if w is None else (g is not None and abs(g - w) < 1e-9), key

"""⭐⭐ (2026-12-13, path 69-99 M3) A JAVASCRIPT READ k CLOSED PERIODS BACK, ON THE SERVER: ``bar.tf(code, src, k)``.

The chart reads it as the formula lane's ``tf(src[k], code)`` (``app/.../jsLaneTfBack.test.js``); the server's lanes (the
alert lane and the door's self-check) read the very same tree, so a script the chart draws is armed and checked on the
same values. A run gathers every read it needs in ONE round (a key not held yet reads as an empty column), so a script
reading 45 daily values is never refused for running out of rounds.
"""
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
CROSS = json.loads((ROOT / "app/src/components/chart/builder/authoring/crossContext.json").read_text("utf-8"))
DEF_ID = "u_b2b2b2b2b2b2"


def _same(got, want):
    assert len(got) == len(want)
    for i, (g, w) in enumerate(zip(got, want)):
        if w is None or (isinstance(w, float) and math.isnan(w)):
            assert g is None, i
        else:
            assert g is not None and abs(g - w) < 1e-9, i


def _formula(tree):
    return [None if (v is None or (isinstance(v, float) and math.isnan(v))) else v
            for v in ast_interpret.interpret(tree, FX["bars"])]


def test_the_key_and_the_tree_are_the_charts_spelling_from_the_one_bounds_file():
    assert ssl.read_back_max() == CROSS["scriptReadBackMax"]
    assert ssl.read_key("", "D", "close", 3) == "|D|close|3" and ssl.read_key("", "D", "close") == "|D|close"
    assert ssl.parse_read_key("|D|close|3") == {"base": "|D|close", "sym": "", "tf": "D", "field": "close", "back": 3}
    assert ssl.parse_read_key("|D|close|0") is None
    assert ssl.parse_read_key(f"|D|close|{CROSS['scriptReadBackMax'] + 1}") is None
    assert ssl.read_tree("", "D", "high", 2) == {"type": "tf", "value": "D", "args": [
        {"type": "offset", "value": 2, "args": [{"type": "series", "name": "high"}]}]}


@pytest.fixture
def qjs():
    return pytest.importorskip("quickjs")


SRC = ("indicator({ timeframes: ['W'], outputs: { w0: {}, w1: {}, w3: {} }, compute(bar) { "
       "return { w0: bar.tf('W', 'close'), w1: bar.tf('W', 'close', 1), w3: bar.tf('W', 'close', 3) } } })")


def test_a_read_k_weeks_back_is_the_formula_lanes_and_one_round_gathers_every_read(qjs):
    d = {"id": DEF_ID, "compute": {"kind": "script", "source": SRC, "timeframes": ["W"]},
         "plots": [{"key": k, "style": "line"} for k in ("w0", "w1", "w3")], "inputs": []}
    supply = aus._script_reads_supply(d, aus._script_read_fns(DEF_ID, d), FX["bars"], FX["tf"])
    asked = []
    read = supply["read"]
    supply = {**supply, "read": lambda key: asked.append(key) or read(key)}
    r = ssl.run(SRC, FX["bars"], {}, supply)
    for key, k in (("w0", 0), ("w1", 1), ("w3", 3)):
        want = _formula(ssl.read_tree("", "W", "close", k))
        assert any(v is not None for v in want)
        _same(r["columns"][key], want)
    assert sorted(asked) == sorted(["|W|close", "|W|close|1", "|W|close|3"])       # each once: one round asked all three


def test_k_out_of_range_is_refused_by_name(qjs):
    src = "indicator({ timeframes: ['W'], outputs: { a: {} }, compute(bar) { return { a: bar.tf('W', 'close', -1) } } })"
    d = {"id": DEF_ID, "compute": {"kind": "script", "source": src, "timeframes": ["W"]}, "plots": [{"key": "a"}], "inputs": []}
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(src, FX["bars"], {}, aus._script_reads_supply(d, aus._script_read_fns(DEF_ID, d), FX["bars"], FX["tf"]))
    assert e.value.guard == "script:tf-back"


def test_a_read_back_of_an_undeclared_timeframe_is_still_undeclared(qjs):
    src = ("indicator({ timeframes: ['W'], outputs: { a: {} }, compute(bar) { "
           "return { a: JSON.parse(__hostRead('|M|close|2')).v ? 1 : 0 } } })")
    with pytest.raises(ssl.ScriptRefused) as e:
        ssl.run(src, FX["bars"], {}, {"symbols": [], "timeframes": ["W"], "read": lambda k: {"v": [1.0] * len(FX["bars"])}})
    assert e.value.guard == ssl.GUARD_READS_UNDECLARED


def test_the_picture_the_door_checks_draws_a_shifted_line_and_a_marker_at_its_price():
    """The self-check's picture (``picture_render``) draws the two new outputs as the chart does, never crashes on them."""
    pytest.importorskip("matplotlib")
    from api.services import picture_render as pr
    bars = [{"o": 10 + i, "h": 11 + i, "l": 9 + i, "c": 10.5 + i, "v": 1} for i in range(40)]
    meta = {"pane": "own", "outputs": {"lag": {"type": "line", "color": "#7e57c2", "offset": -5},
                                       "on": {"type": "marker", "position": "value", "shape": "square", "size": 1.5}}}
    cols = {"lag": [b["c"] for b in bars], "on": [1 if i % 3 == 0 else None for i in range(40)],
            "on__at": [0.0 if i % 3 == 0 else None for i in range(40)]}
    png = pr.render_png(bars, meta, cols, [])
    assert isinstance(png, (bytes, bytearray)) and png[:4] == b"\x89PNG"


def test_the_inside_read_key_and_tree_are_the_charts_spelling():
    """(2026-12-20, SEC-15 measured on Deepvue) ``|D|<field>|now``: a Deepvue daily read of the day the bar is inside, a
    daily read only, allowed where the declared read is (``scriptReads.js::parseReadKey`` / ``readTree``, the same rules:
    ``jsLaneDeepvueDailyInside.test.js``)."""
    assert ssl.read_key("", "D", "sma(close,50)", 0, True) == "|D|sma(close,50)|now"
    assert ssl.parse_read_key("|D|sma(close,50)|now") == {"base": "|D|close", "sym": "", "tf": "D", "field": "sma(close,50)",
                                                          "back": 0, "inside": True, "helper": True}
    assert ssl.parse_read_key("|D|close|now") == {"base": "|D|close", "sym": "", "tf": "D", "field": "close", "back": 0,
                                                  "inside": True}
    assert ssl.parse_read_key("|W|close|now") is None
    assert "inside" not in ssl.parse_read_key("|D|close|3")
    assert ssl.read_tree("", "D", "close", 0, True) == {"type": "tf", "value": "D", "inside": True,
                                                        "args": [{"type": "series", "name": "close"}]}
    assert "inside" not in ssl.read_tree("", "D", "close")


def test_the_owners_atr_cloud_ports_with_no_difference_to_name():
    """(2026-12-20) its daily read on an intraday chart is now Deepvue's own (the day the bar is inside), so the reply
    lists no difference for it; a weekly read would still be said (the last completed week)."""
    atr = (Path(__file__).resolve().parent / "fixtures" / "authoring" / "deepvue_atr_cloud.js").read_text(encoding="utf-8")
    assert ssl.port_deepvue(atr)["notes"] == []
    weekly = atr.replace("timeframe: '1D'", "timeframe: '1W'")
    assert weekly != atr
    assert any("last completed period" in n for n in ssl.port_deepvue(weekly)["notes"])

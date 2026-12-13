"""⭐⭐ (2026-12-13, ranks 4 and 5 of path-69-to-99) TYPED SETTINGS, NARROWLY, AND THE PINE v6 LINT.

Rank 4 (set A state_machine-031 / relative_strength-021): a first JavaScript build read its benchmark as a literal
(`symbols: ['QQQ']`, `bar.symbol('QQQ')`), so the member could not change it without a chat turn. Held: the ONE literal
other symbol of a first build becomes a "Benchmark" symbol setting with no call, and the server's own run and reads follow
the member's choice; CONTROLS: two symbols, a program that already has a symbol setting, an edit, nothing to read.
(Colours and toggles are taught by the contract's worked examples; the browser half is
`app/src/components/chart/engine/jsLaneSymbolColourSettings.test.js`.)

Rank 5b (set A pine_edit-006): "Convert this old v4 script to v6" kept `len = input(20)`, so the settings row read "len".
Held: a v6 script's untyped `input()` is typed with a readable title, with no call; CONTROLS: v5, a colour, a comment, a
string. (lane_specific-024): "Pine: make a table that only redraws on the last bar" dropped `barstate.islast` with a
false reason. Held: such an ask is told to keep it, and a build that drops it gets one repair; CONTROL: an ask that does
not name it costs one call. Rank 5a (a named formula lane) is in `tests/test_door_named_formula_lane.py`. Stubs only.
"""
from __future__ import annotations

import pytest

from api.services import alert_user_series as aus
from api.services import pine_authoring as pa
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from tests.test_capability_registry import _js, _pine, js_model, pine_model  # noqa: F401 -- fixtures by name

# ── rank 4: the benchmark is a setting ────────────────────────────────────────────────────────────────────────────────
RS_QQQ = """indicator({
  name: 'RS vs QQQ',
  pane: 'own',
  inputs: { len: { type: 'int', default: 50, min: 2, max: 500, label: 'RS average' } },
  data: [],
  symbols: ['QQQ'],
  timeframes: [],
  outputs: { rs: { type: 'line', label: 'RS vs QQQ', color: '#2962ff' } },
  compute(bar) {
    const q = bar.symbol('QQQ', 'close')
    const rs = q === null ? null : bar.close / q
    return { rs }
  },
})"""


def _bars(n=60):
    return [{"o": 100 + i, "h": 101 + i, "l": 99 + i, "c": 100 + i, "v": 1000, "t": 20240101 + i} for i in range(n)]


def test_THE_CASE_the_one_literal_benchmark_becomes_a_benchmark_setting():
    out = sjs.with_benchmark_setting(RS_QQQ)
    assert "bar.symbol('QQQ'" not in out and "bar.symbol(bar.input.benchmark, 'close')" in out
    assert "benchmark: { type: 'symbol', default: 'QQQ', label: 'Benchmark' }" in out and "symbols: []" in out
    assert sjs.declared_symbols(out) == ["QQQ"]                     # the self-check still fetches the default
    assert sjs.program_check(out)[0] is None
    assert sjs.with_benchmark_setting(out) == out                   # idempotent


def test_THE_CASE_the_servers_run_and_reads_follow_the_members_benchmark():
    """The stored document (as `jsScriptAnswer.definitionFromScript` writes it) at the member's SPY: the reads include SPY
    (`alert_user_series.script_document_at`) and the run reads SPY, never the default."""
    src = sjs.with_benchmark_setting(RS_QQQ)
    definition = {"compute": {"kind": "script", "source": src, "symbols": ["QQQ"]},
                  "inputs": [{"key": "len", "type": "int", "default": 50},
                             {"key": "benchmark", "type": "string", "default": "QQQ", "case": "upper",
                              "pattern": "^[A-Z]{1,5}(\\.[A-Z])?$", "scriptRead": "symbol"}]}
    at = aus.script_document_at(definition, {"benchmark": "spy"})
    symbols, _ = ssl.script_reads(at)
    assert symbols == ["QQQ", "SPY"]
    bars = _bars()
    asked = []

    def read(key):
        asked.append(key)
        return {"v": [2.0] * len(bars)}
    r = ssl.run(src, bars, aus.script_inputs_for(definition, {"benchmark": "spy"}),
                reads={"symbols": symbols, "timeframes": [], "read": read})
    assert any(k.startswith("SPY|") for k in asked) and not any(k.startswith("QQQ|") for k in asked)
    assert r["columns"]["rs"][-1] == pytest.approx(bars[-1]["c"] / 2.0)


@pytest.mark.parametrize("src", [
    RS_QQQ.replace("symbols: ['QQQ']", "symbols: ['QQQ', 'SPY']").replace(
        "const q = bar.symbol('QQQ', 'close')", "const q = bar.symbol('QQQ', 'close') / bar.symbol('SPY', 'close')"),
    sjs.with_benchmark_setting(RS_QQQ),
    RS_QQQ.replace("bar.symbol('QQQ', 'close')", "bar.close").replace("symbols: ['QQQ']", "symbols: []"),
    RS_QQQ.replace("const q = bar.symbol('QQQ', 'close')", "const t = 'QQQ'; const q = bar.symbol(t, 'close')"),
])
def test_CONTROL_two_symbols_a_setting_already_none_or_a_computed_ticker_is_left_as_written(src):
    assert sjs.with_benchmark_setting(src) == src


def test_CONTROL_a_symbol_the_program_is_not_relative_to_is_named_symbol():
    src = RS_QQQ.replace("bar.close / q", "q * 2")
    assert "symbol: { type: 'symbol', default: 'QQQ', label: 'Symbol' }" in sjs.with_benchmark_setting(src)


def test_THE_CASE_a_first_build_ships_with_the_benchmark_setting(js_model):        # noqa: F811
    js_model["answers"] += [{"disposition": "script", "name": "RS vs QQQ", "source": RS_QQQ,
                             "reply": "A blue line of the stock's strength against QQQ.", "data": [], "not_built": []}]
    trace: dict = {}
    r = _js("RS line against QQQ", trace)
    assert r["ok"] is True and trace["js"]["benchmark_setting"] is True
    assert "bar.symbol(bar.input.benchmark" in r["script"]["source"] and len(js_model["messages"]) == 1


# ── rank 5b: the Pine v6 lint ─────────────────────────────────────────────────────────────────────────────────────────
V6 = """//@version=6
indicator("Simple Bands", overlay=true)
len = input(20)
m = ta.sma(close, len)
d = ta.stdev(close, len)
plot(m, color=color.blue)
p1 = plot(m + 2*d, "Upper", color=color.gray)
p2 = plot(m - 2*d, "Lower", color=color.gray)
fill(p1, p2, color=color.new(color.gray, 85), title="Band fill")
"""


def test_THE_CASE_a_v6_untyped_input_is_typed_with_a_readable_title():
    out = pa.type_untyped_inputs(V6)
    assert 'len = input.int(20, "Length")' in out and "input(" not in out.replace("input.int(", "")
    assert pa.type_untyped_inputs(out) == out


@pytest.mark.parametrize("line, want", [
    ('mult = input(2.0, title="Band width")', 'mult = input.float(2.0, "Band width")'),
    ("src = input(close)", 'src = input.source(close, "Source")'),
    ('show = input(true, "Show fill")', 'show = input.bool(true, "Show fill")'),
    ('fastLen = input(title="", defval=12, type=input.integer, minval=1)', 'fastLen = input.int(12, "Fast length", minval = 1)'),
    ('atr_mult = input(1.5, "", input.float, 0.1)', 'atr_mult = input.float(1.5, "ATR multiplier", minval = 0.1)'),
    ('mode = input("EMA", options=["EMA", "SMA"])', 'mode = input.string("EMA", "Mode", options = ["EMA", "SMA"])'),
])
def test_THE_RULE_each_readable_type(line, want):
    assert pa.type_untyped_inputs(V6.replace("len = input(20)", line)).splitlines()[2] == want


@pytest.mark.parametrize("script", [
    V6.replace("//@version=6", "//@version=5"),                                  # v5: left alone
    V6.replace("len = input(20)", "c = input(color.red)\nlen = 20"),           # a colour: the engine has no input.color
    V6.replace("len = input(20)", "// len = input(20)\nlen = 20"),             # a comment
    V6.replace("len = input(20)", 's = "input(20)"\nlen = 20'),                # a string
    V6.replace("input(20)", "input.int(20, \"Length\")"),                      # already typed
])
def test_CONTROL_left_as_written(script):
    assert pa.type_untyped_inputs(script) == script


def test_THE_CASE_the_pine_turn_ships_the_typed_input(pine_model):                 # noqa: F811
    pine_model["answers"] += [{"disposition": "script", "name": "Simple Bands", "pine": V6, "reply": "Bands with a fill.",
                               "not_built": []}]
    trace: dict = {}
    r = _pine("Convert this old v4 script to v6 and add a fill between the bands", trace)
    assert r["ok"] is True and 'input.int(20, "Length")' in r["script"]["pine"] and trace["script"]["typed_inputs"]


# ── rank 5b: a last-bar table the member asks for is kept ──────────────────────────────────────────────────────────────
ASK = "Pine: make a table that only redraws on the last bar for performance"
EVERY_BAR = """//@version=5
indicator("Summary table", overlay=true)
var table t = table.new(position.top_right, 2, 1)
table.cell(t, 0, 0, "Close", text_color=color.white, bgcolor=color.gray)
table.cell(t, 1, 0, str.tostring(close), text_color=color.white, bgcolor=color.gray)
plot(close, "Close", color=color.new(color.gray, 100))
"""
LAST_BAR = EVERY_BAR.replace('table.cell(t, 0, 0', 'if barstate.islast\n    table.cell(t, 0, 0').replace(
    'table.cell(t, 1, 0', '    table.cell(t, 1, 0')


@pytest.mark.parametrize("words", [ASK, "use barstate.islast for the table", "update the labels on the last bar only"])
def test_THE_DETECTOR_names_a_last_bar_drawing(words):
    assert pa.asks_last_bar_only(words)


@pytest.mark.parametrize("words", ["a table of RSI and ATR", "mark the last bar of each week", "", None])
def test_CONTROL_other_asks_name_none(words):
    assert not pa.asks_last_bar_only(words)


def test_keeps_last_bar_reads_the_code_only():
    assert pa.keeps_last_bar(LAST_BAR) and not pa.keeps_last_bar(EVERY_BAR)
    assert not pa.keeps_last_bar(EVERY_BAR + "// barstate.islast\n")


def test_THE_CASE_the_ask_is_told_and_a_dropped_last_bar_redraw_is_repaired_once(pine_model):  # noqa: F811
    pine_model["answers"] += [
        {"disposition": "script", "name": "Summary table", "pine": EVERY_BAR, "reply": "A table.",
         "not_built": ["Redrawing only on the last bar, because that would leave the table blank on a live chart"]},
        {"disposition": "script", "name": "Summary table", "pine": LAST_BAR, "reply": "A table redrawn on the last bar.",
         "not_built": []}]
    trace: dict = {}
    r = _pine(ASK, trace)
    first, second = pine_model["messages"]
    assert pa.LAST_BAR_ASKED_LINE in first[0]["content"]
    assert second[-1]["content"][0]["content"] == pa.LAST_BAR_ASKED_REPAIR
    assert r["ok"] is True and pa.keeps_last_bar(r["script"]["pine"]) and trace["script"]["last_bar_repaired"]


def test_CONTROL_an_ask_that_does_not_name_it_is_not_told_and_costs_one_call(pine_model):  # noqa: F811
    pine_model["answers"] += [{"disposition": "script", "name": "Summary table", "pine": EVERY_BAR, "reply": "A table.",
                               "not_built": []}]
    trace: dict = {}
    r = _pine("Pine: a summary table of the close", trace)
    assert len(pine_model["messages"]) == 1 and r["ok"] is True
    assert pa.LAST_BAR_ASKED_LINE not in pine_model["messages"][0][0]["content"]
    assert "last_bar_repaired" not in trace["script"]

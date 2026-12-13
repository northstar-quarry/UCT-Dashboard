"""⭐⭐ (2026-12-12, plan-beat-deepvue S1-S4) THE JAVASCRIPT LANE'S SETTINGS, ON THE SERVER.

* S1: the writer's table of setting types IS the one schema (``jsLane/inputSchema.json``); a new build's check holds its
  settings to it by name (``script:input``); a session setting saves on a JavaScript document.
* S2 / S3: after every build each tunable constant is a named setting with the same default, a colour per state is a
  setting per state, the names read like a person's, the values never change (the two programs RUN the same), and the pass
  never refuses a program.
* S4: an edit keeps every setting the ask does not remove (a renamed one gets its key back; a lost one is one repair).
* Saved indicators: every proven program of the bank computes exactly what it computed before these changes
  (``tests/fixtures/js_bank_saved_digests.json``, made on the prelude of 5697ae78e7).
The browser twin: app/src/components/chart/engine/jsLaneTypedInputs.test.js.
"""
from __future__ import annotations

import hashlib
import json
import math
import pathlib
import re

import pytest

from api.services import script_js_conversation as sjc
from api.services import script_server_lane as ssl
from api.services import script_settings_pass as sp

ROOT = pathlib.Path(__file__).resolve().parents[1]
BANK = json.loads((ROOT / "api/data/js_example_bank.json").read_text(encoding="utf-8"))["programs"]
DIGESTS = ROOT / "tests/fixtures/js_bank_saved_digests.json"
needs_quickjs = pytest.mark.skipif(not ssl.available(), reason="the quickjs binding is not installed")


# ── helpers the fixture was made with (tests/fixtures/js_bank_saved_digests.json) ──────────────────────────────────────

def _bars(n: int = 300):
    return sjc._probe_bars(n)


def run_digest(source: str, inputs) -> str:
    """sha256 of one run's columns (to 9 significant digits) and drawings, or of its refusal's guard."""
    bars = _bars()
    cols = sjc._probe_data_columns(sjc.declared_data(source), len(bars))
    try:
        r = ssl.run(source, bars, inputs=inputs, data_columns=cols or None, raw_drawings=True)
        body = {"columns": {k: [None if v is None or (isinstance(v, float) and math.isnan(v)) else float(f"{v:.9g}")
                                for v in col] for k, col in sorted((r.get("columns") or {}).items())},
                "drawings": r.get("drawings")}
    except ssl.ScriptRefused as refused:
        body = {"refused": refused.guard}
    return hashlib.sha256(json.dumps(body, sort_keys=True, default=str).encode()).hexdigest()


def member_inputs(source: str) -> dict:
    """Each number setting moved one step and each switch flipped, as a member would (within its min and max)."""
    try:
        meta = ssl.run(source, _bars(40)).get("meta") or {}
    except ssl.ScriptRefused:
        return {}
    out = {}
    for key, spec in (meta.get("inputs") or {}).items():
        d = spec.get("default") if isinstance(spec, dict) else None
        if isinstance(d, bool):
            out[key] = not d
        elif isinstance(d, (int, float)):
            v = d + 1 if spec.get("type") == "int" else round(d * 1.1, 6) if d else 1.0
            if isinstance(spec.get("max"), (int, float)) and v > spec["max"]:
                v = spec["max"]
            out[key] = v
    return out


# ── saved indicators ───────────────────────────────────────────────────────────────────────────────────────────────────

@needs_quickjs
def test_every_saved_bank_program_computes_exactly_as_before_at_its_defaults_and_at_member_values():
    fixture = json.loads(DIGESTS.read_text(encoding="utf-8"))
    assert fixture["base"] == "5697ae78e7" and len(fixture["digests"]) == len(BANK)
    changed = [p["id"] for p in BANK
               if fixture["digests"][p["id"]] != {"defaults": run_digest(p["source"], {}),
                                                  "member": run_digest(p["source"], member_inputs(p["source"]))}]
    assert changed == []


# ── S1 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_writers_table_is_the_one_schema_and_no_prose():
    doc = ssl.input_schema_doc()
    table = sjc.input_table()
    rows = [r for r in table.splitlines()[2:]]
    assert [re.match(r"\| `(\w+)`", r).group(1) for r in rows] == [t for t, _, _ in doc["types"]]
    assert [t for t, _, _ in doc["types"]] == ["int", "float", "bool", "source", "select", "color", "symbol", "timeframe",
                                               "session", "text"]
    assert table in sjc.contract() and "{{" not in sjc.contract()
    # every example row is itself a setting the schema admits (the table never teaches what the check refuses)
    if ssl.available():
        decls = ", ".join(d for _, d, _ in doc["types"])
        src = f"indicator({{ inputs: {{ {decls} }}, outputs: {{ v: {{}} }}, compute(bar) {{ return {{ v: bar.close }} }} }})"
        ssl.run(src, _bars(30), strict=True)


def test_the_strict_schema_reads_the_one_bounds_file():
    cc = json.loads((ssl.PRELUDE_PATH.parents[2] / "builder/authoring/crossContext.json").read_text(encoding="utf-8"))
    s = ssl.strict_input_schema()
    assert s["tickerPattern"] == cc["tickerPattern"] and s["timeframes"] == cc["scriptTimeframes"]
    assert set(s) == {"types", "aliases", "fields", "sources", "textMaxLength", "tickerPattern", "timeframes"}
    # the browser hands the prelude the same keys (jsLane/inputSchema.js::strictInputSchema)
    js = (ssl.PRELUDE_PATH.parent / "inputSchema.js").read_text(encoding="utf-8")
    body = js[js.index("export function strictInputSchema"):]
    body = body[:body.index("\n}\n")]
    assert set(re.findall(r"(\w+):", body)) == set(s)


@needs_quickjs
def test_a_new_build_with_a_setting_outside_the_schema_is_sent_back_by_name():
    bad = "indicator({ inputs: { k: { type: 'dropdown', default: 'a' } }, outputs: { v: {} }, compute(bar) { return { v: bar.close } } })"
    problem, _ = sjc.program_check(bad)
    assert problem and "outside UCT's settings table" in problem and "inputs.k.type is one of int" in problem
    ok = bad.replace("type: 'dropdown', default: 'a'", "type: 'select', default: 'a', options: ['a', 'b']")
    assert sjc.program_check(ok) == (None, None)
    # ⛔ a saved indicator's run is never held to it (no schema handed)
    assert ssl.run(bad, _bars(20))["columns"]["v"]


def test_a_session_setting_saves_on_a_javascript_document_and_still_not_on_a_formula():
    from api.services import user_definitions as ud
    js = {"compute": {"kind": "script"}, "inputs": [{"key": "rth", "type": "session", "default": "0930-1600"}]}
    ud.validate_input_specs(js)
    with pytest.raises(ValueError, match="session"):
        ud.validate_input_specs({**js, "inputs": [{"key": "rth", "type": "session", "default": "9:30"}]})
    with pytest.raises(ValueError, match="runtime document"):
        ud.validate_input_specs({**js, "compute": {"kind": "ast"}})
    with pytest.raises(ValueError, match="runtime document"):
        ud.validate_input_specs({**js, "inputs": [{"key": "t", "type": "time", "default": 0}]})


# ── S2 / S3 ────────────────────────────────────────────────────────────────────────────────────────────────────────────

RSI = """indicator({
  name: 'RSI bands',
  pane: 'own',
  outputs: {
    rsi: { type: 'line', label: 'RSI', color: '#7e57c2', barColor: true },
    hist: { type: 'histogram', label: 'Momentum', color: '#26a69a', barColor: true },
    ob: { type: 'hline', label: 'Overbought', price: 70 },
    os: { type: 'hline', label: 'Oversold', price: 30 },
    zero: { type: 'hline', label: 'Zero', price: 0 },
    hot: { type: 'marker', label: 'Hot', position: 'above' },
  },
  compute(bar) {
    const r = bar.ta.rsi('close', 14)
    const fastEma = bar.ta.ema('close', 12)
    const b = bar.ta.bb('close', 20, 2)
    const dev = bar.ta.stdev('close', 20)
    const atr = bar.ta.atr(10)
    bar.set('m', b.basis === null ? null : bar.close - b.basis)
    const m = bar.past('m', 0)
    const prev = bar.past('m', 3)
    const up = r !== null && r > 50
    if (bar.isLast) bar.label('l', bar.index, bar.high, 'x', { color: '#ff9800', textColor: '#ffffff' })
    return {
      rsi: { value: r, color: up ? '#26a69a' : '#ef5350' },
      hist: { value: m, color: m !== null && prev !== null && m > prev ? '#26a69a' : '#ef5350' },
      hot: r !== null && r > 70 && atr !== null && bar.high - bar.low > atr * 1.5 && dev !== null && fastEma !== null,
    }
  },
})
"""


def test_every_tunable_constant_becomes_a_named_setting_with_the_same_default():
    out, added = sp.expose(RSI)
    by = {a["label"]: a for a in added}
    assert by["RSI length"]["default"] == "14" and by["RSI length"]["type"] == "int"
    assert by["Fast EMA length"]["default"] == "12"
    # ⭐ one length used twice (the band's average and its deviation, both on the close) is ONE setting
    assert by["Bollinger length"]["default"] == "20" and "Deviation length" not in by
    assert out.count("bar.input.bollingerLength") == 2
    assert by["Bollinger multiplier"]["default"] == "2" and by["ATR length"]["default"] == "10"
    assert by["ATR multiple"]["default"] == "1.5" and by["ATR multiple"]["type"] == "float"
    assert by["Bars back"]["default"] == "3" and by["Bars back"]["role"] == "lookback"      # (a series named 'm')
    # an hline's fixed price names its new setting (the contract's own shape), and a comparison at that price reads it
    assert "price: 'ob'" in out and "price: 'os'" in out and "price: 0" in out      # a zero line is structural
    assert by["Overbought"]["default"] == "70" and "r > bar.input.ob" in out
    assert by["RSI level"]["default"] == "50"
    # colours per state (S3), named for the state
    assert by["RSI up colour"]["default"] == "'#26a69a'" and by["RSI down colour"]["default"] == "'#ef5350'"
    assert by["Momentum rising colour"]["default"] == "'#26a69a'" and by["Momentum falling colour"]["default"] == "'#ef5350'"
    assert by["Label colour"]["default"] == "'#ff9800'" and by["Label text colour"]["default"] == "'#ffffff'"
    # structural numbers stay: bar.past('m', 0), bar.index, the zero check
    assert "bar.past('m', 0)" in out
    # it is idempotent: a second pass finds nothing
    assert sp.expose(out) == (out, [])
    # every key is declared once, in inputs
    keys = re.findall(r"bar\.input\.(\w+)", out)
    for k in set(keys):
        assert re.search(rf"\b{k}: {{ type:", out), k


@needs_quickjs
def test_the_exposed_program_computes_exactly_what_the_written_one_does_and_passes_the_new_build_check():
    out = sp.exposed(RSI)
    assert out != RSI
    assert sp._run_record(out) == sp._run_record(RSI)
    assert sjc.program_check(out)[0] is None
    # and a member's change moves it: the RSI length setting really feeds the line
    a = ssl.run(out, _bars(120))["columns"]["rsi"]
    b = ssl.run(out, _bars(120), inputs={"rsiLength": 7})["columns"]["rsi"]
    assert a != b


@needs_quickjs
def test_the_whole_bank_values_never_change_and_names_read_like_a_persons():
    exposed_count = 0
    for p in BANK:
        trace: dict = {}
        out = sp.exposed(p["source"], trace)
        assert trace.get("settings_pass") not in ("differs", "unproven"), (p["id"], trace)
        if out == p["source"]:
            continue
        exposed_count += 1
        assert sp.expose(out) == (out, []), p["id"]                               # idempotent
        _, added = sp.expose(p["source"])
        for a in added:
            label = a["label"]
            assert sp._plain_name(label, a["role"]), (p["id"], label)
            assert not re.search(r"#[0-9a-fA-F]{3}", label), (p["id"], label)       # never a colour's code for a name
            assert not re.search(r"\b[A-Z]?[a-z]?\d{2,}\b", label), (p["id"], label)  # never a variable's s200 / l30
            assert re.match(r"^[A-Za-z_]\w*$", a["key"]), (p["id"], a["key"])
    assert exposed_count > 60


def test_the_pass_never_refuses_anything():
    for src in ["", "not javascript at all {{{", "indicator(", "var x = 1", None, 42,
                "indicator({ outputs: { v: {} }, compute: undefined })",
                "indicator({ outputs: { v: {} }, compute(bar) { return { v: `${bar.close * 2}` } } })"]:
        assert sp.exposed(src) == src
    # a template literal and a regular expression are never read as code
    src = "indicator({ outputs: { v: {} }, compute(bar) { const t = `${bar.close > 70 ? 1 : 0}`; const re = /7[0-9]/; return { v: bar.close } } })"
    assert sp.exposed(src) == src


# ── S4 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────

PRIOR = """indicator({
  inputs: {
    len: { type: 'int', default: 14, label: 'RSI length' },
    ob: { type: 'float', default: 70, label: 'Overbought' },
    upColor: { type: 'color', default: '#26a69a', label: 'Rising colour' },
  },
  outputs: { r: { type: 'line', barColor: true }, obLine: { type: 'hline', price: 'ob' } },
  compute(bar) {
    const r = bar.ta.rsi('close', bar.input.len)
    return { r: { value: r, color: r > bar.input.ob ? bar.input.upColor : '#ef5350' } }
  },
})
"""


def test_an_edit_that_renamed_a_setting_gets_its_key_back_so_the_members_value_still_applies():
    edited = (PRIOR.replace("len: { type: 'int', default: 14, label: 'RSI length' }",
                            "length: { type: 'int', default: 21, label: 'RSI length' }")
              .replace("bar.input.len", "bar.input.length")
              .replace("ob: { type: 'float', default: 70, label: 'Overbought' }",
                       "level: { type: 'float', default: 70, label: 'Upper level' }")
              .replace("bar.input.ob", "bar.input.level").replace("price: 'ob'", "price: 'level'"))
    kept = sp.kept_settings(PRIOR, edited)
    assert "len: { type: 'int', default: 21" in kept and "bar.input.len)" in kept          # same label: its key back
    assert "ob: { type: 'float', default: 70" in kept and "price: 'ob'" in kept and "r > bar.input.ob" in kept
    assert "bar.input.length" not in kept and "bar.input.level" not in kept
    assert sp.lost_settings(PRIOR, kept, "make it 21") == []


def test_an_edit_that_drops_a_setting_the_ask_does_not_remove_is_sent_back_once():
    dropped = (PRIOR.replace("    upColor: { type: 'color', default: '#26a69a', label: 'Rising colour' },\n", "")
               .replace("bar.input.upColor", "'#26a69a'"))
    lost = sp.lost_settings(PRIOR, dropped, "make the line thicker")
    assert [x["key"] for x in lost] == ["upColor"]
    assert "Rising colour (`upColor`)" in sp.lost_settings_repair(lost)
    # the ask removing it is the ask's
    assert sp.lost_settings(PRIOR, dropped, "remove the rising colour setting") == []
    # a retyped setting loses the member's value too
    retyped = PRIOR.replace("len: { type: 'int', default: 14", "len: { type: 'select', default: '14', options: ['14']")
    assert [x["key"] for x in sp.lost_settings(PRIOR, retyped, "tweak it")] == ["len"]
    # an alias is the same type
    aliased = PRIOR.replace("ob: { type: 'float'", "ob: { type: 'number'")
    assert sp.lost_settings(PRIOR, aliased, "tweak it") == []


@needs_quickjs
def test_the_door_ships_the_program_with_its_settings(monkeypatch):
    """End to end through `js_turn`: the writer's program comes back with every constant a setting."""
    from api.services import definition_concierge as dc
    from api.services.catalyst import cost_guard
    from types import SimpleNamespace as B
    chart = {"sym": "NVDA", "tf": "D"}

    def js_writes(source, reply):
        answer = {"disposition": "script", "name": "RSI", "source": source, "reply": reply}
        return B(content=[B(type="tool_use", id="tu_js", name=sjc.TOOL_NAME, input=answer)], stop_reason="tool_use",
                 usage=B(input_tokens=900, output_tokens=400, cache_read_input_tokens=0, cache_creation_input_tokens=0))
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    answers = [js_writes(RSI, reply="An RSI with bands.")]

    def fake_call(messages):
        return answers.pop(0) if answers else js_writes(RSI, reply="An RSI with bands."), 900, 400
    monkeypatch.setattr(sjc, "_call_model", fake_call)
    trace: dict = {}
    r = sjc.js_turn("RSI with 70/30 bands", user_id="u1", chart=chart, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1", trace=trace)
    assert r["ok"] is True, r
    assert "bar.input.rsiLength" in r["script"]["source"] and "price: 'ob'" in r["script"]["source"]
    assert isinstance(trace["js"].get("settings_pass"), int) and trace["js"]["settings_pass"] > 5


# ── ⛔ (2026-12-13) the settings round lost 62 to 64: what S2 must NEVER expose, case by case ──────────────────────────

BAD_CASES = """indicator({
  name: 'Bad cases', pane: 'own',
  outputs: {
    wr: { type: 'line', label: 'Williams %R (0-100)', color: '#2962ff', barColor: true },
    top: { type: 'hline', label: 'Williams %R (0-100)', price: 100 },
    mid: { type: 'hline', label: 'Aroon up 50', price: 50 },
    zero: { type: 'hline', label: 'Zero', price: 0 },
    q: { type: 'value' },
  },
  compute(bar) {
    const nz = bar.close - bar.open
    const iwm = bar.symbol('IWM', 'close')
    const iwmChg = iwm === null ? null : iwm - (bar.past('close', 1) || 0)
    const wr = bar.ta.wpr(14)
    const aroonUp = bar.ta.highest('high', 25)
    const alpha = Math.round(Math.abs(nz) * 229)
    const fade = alpha < 16 ? 16 : alpha
    const d = new Date(bar.time)
    const quarterKey = d.getUTCFullYear() * 10 + Math.floor(d.getUTCMonth() / 3)
    const half = (bar.high + bar.low) / 2
    const scaled = nz * 1000
    const arr = [1, 2, 3]
    const pick = arr[2] * 10
    const hot = nz > 0 && iwmChg !== null && iwmChg > 0 && wr !== null && wr === 100 && aroonUp === 100
    return {
      wr: { value: wr, color: wr === 100 ? '#26a69a' : '#ef5350' },
      q: quarterKey + half + scaled + pick + fade + (hot ? 1 : 0),
    }
  },
})
"""


def test_structural_constants_and_formula_text_never_become_settings():
    out, added = sp.expose(BAD_CASES)
    labels = [a["label"] for a in added]
    # what a trader tunes is still a setting: the two lengths
    assert "Williams %R length" in labels and "Aroon up highest length" in labels
    for a in added:
        assert sp._plain_name(a["label"], a["role"]), a
        assert not re.search(r"\d|=|equals|number", a["label"]), a                 # never formula text
        assert a["default"].strip("'") not in ("0", "1", "100", "50", "229", "16", "10", "1000", "2", "3"), a
        assert a["role"] in ("length", "colour"), a                                   # no level, no multiplier here
    for literal in ("* 229", "alpha < 16 ? 16", "* 10 +", "/ 3)", "/ 2", "* 1000", "arr[2] * 10", "nz > 0",
                    "iwmChg > 0", "wr === 100", "aroonUp === 100", "price: 100", "price: 50", "price: 0"):
        assert literal in out, literal
    assert not any(re.match(r"^(NZ|IWM|Level|Multiplier)\b", x) for x in labels), labels


def test_a_multiple_is_only_ever_of_a_volatility_measure():
    src = """indicator({ outputs: { up: {}, k: {} }, compute(bar) {
      const atr = bar.ta.atr(14)
      const vol = bar.volume
      return { up: atr === null ? null : bar.close + atr * 2.5, k: vol * 3 } } })"""
    out, added = sp.expose(src)
    assert [(a["label"], a["default"]) for a in added if a["role"] == "multiplier"] == [("ATR multiple", "2.5")]
    assert "vol * 3" in out

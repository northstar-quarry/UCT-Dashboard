"""(2026-12-22) A part of the ask is sent back for a repair only when it names something a program declares that the draft
has none of (`ask_part_evidence`), never for its wording alone (`ask_parts.missing`).

Every FALSE case below is a draft that already does what the part says, in a class the old wording test fired on; every
CONTROL is a draft that truly lacks the named thing. The asks and programs are written for this file.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services import ask_part_evidence as evidence
from api.services import ask_parts
from api.services import definition_concierge as dc
from api.services import door_self_verify
from api.services import script_js_conversation as sjs
from api.services.catalyst import cost_guard


def prog(outputs: str, body: str, inputs: str = "len: { type: 'int', default: 20, label: 'Length' }",
         pane: str = "price", extra: str = "") -> str:
    return (f"indicator({{ name: 'T', pane: '{pane}', {extra}inputs: {{ {inputs} }}, outputs: {{ {outputs} }}, "
            f"compute(bar) {{ {body} }} }})")


# ── drafts that already do what the part says: the wording test fired on each, and no repair is spent now ──────────────
FALSE = {
    # the part is how the output BEHAVES, which the program does and never spells
    "a behaviour": (
        "Trail a stop 2 ATR under the highest close since entry, draw it as a stepped line, only ever ratcheting upward",
        prog("stop: { type: 'step', label: 'Trailing stop' }",
             "const s = bar.state, a = bar.ta.atr(14); s.hh = Math.max(s.hh ?? bar.close, bar.close); "
             "const n = s.hh - 2 * a; s.stop = s.stop == null ? n : Math.max(s.stop, n); return { stop: s.stop }")),
    # the part is a colour by its name; the program holds it as a hex value under a setting
    "a colour": (
        "Paint candles by trend: teal over a rising 30 day EMA, maroon under a dropping one, silver otherwise",
        prog("paint: { type: 'barcolor', label: 'Trend' }",
             "const e = bar.ta.ema('close', 30), p = bar.past('e', 1); bar.set('e', e); const i = bar.input; "
             "return { paint: bar.close > e && e > p ? i.up : bar.close < e && e < p ? i.dn : i.mid }",
             inputs="up: { type: 'color', default: '#008080', label: 'Up' }, dn: { type: 'color', default: '#800000', "
                    "label: 'Down' }, mid: { type: 'color', default: '#c0c0c0', label: 'Neutral' }")),
    # the part is a span of time the program counts in its own units
    "a span of time": (
        "Volume bars tinted by direction, a marker on the biggest volume of the trailing 12 months, "
        "and one for this calendar year",
        prog("vol: { type: 'histogram', label: 'Volume' }, r12: { type: 'marker', label: '252-bar record' }, "
             "ytd: { type: 'marker', label: 'YTD record' }",
             "const s = bar.state, y = bar.session.day.slice(0, 4); if (s.y !== y) { s.y = y; s.top = 0 } "
             "const rec = bar.volume > s.top; if (rec) s.top = bar.volume; "
             "return { vol: bar.volume, r12: bar.volume >= bar.ta.highest('volume', 252), ytd: rec }", pane="own")),
    # the part is one clause of a rule; the program tests it with its own names
    "a clause of a rule": (
        "Flag outside days: a higher high, a lower low than yesterday, and a finish in the bottom third",
        prog("od: { type: 'marker', label: 'Outside day', position: 'above' }",
             "const ph = bar.past('high', 1), pl = bar.past('low', 1), r = bar.high - bar.low; "
             "return { od: ph !== null && bar.high > ph && bar.low < pl && bar.close <= bar.low + r / 3 }")),
    # the part's telling words are shared with the other parts, so only its filler words were looked for
    "only filler left to look for": (
        "Plot the ratio of the stock to QQQ, a dot when the ratio makes a 3 month high, "
        "and a second colour when the ratio beats its 1 year high",
        prog("ratio: { type: 'line', label: 'Ratio' }, hi: { type: 'marker', label: 'Ratio 63-bar high', shape: 'circle' }, "
             "top: { type: 'marker', label: 'Ratio 252-bar high', shape: 'circle', color: '#facc15' }",
             "const q = bar.symbol('QQQ', 'close'), r = q ? bar.close / q : null; bar.set('r', r); "
             "return { ratio: r, hi: r !== null && r >= bar.ta.highest('r', 63), top: r !== null && r >= bar.ta.highest('r', 252) }",
             pane="own")),
    # the part is a quantity the program computes under a shorter name
    "another name for it": (
        "Range expansion: a 14 bar average of the daily range, how fast it is growing over a week, "
        "and amber shading when that tops 30%",
        prog("avg: { type: 'line', label: 'Average range' }, roc: { type: 'line', label: 'Speed' }, "
             "hot: { type: 'background', label: 'Expanding', color: '#ffbf0033' }",
             "const a = bar.ta.sma('tr', 14); bar.set('a', a); const p = bar.past('a', 5); "
             "const roc = a !== null && p ? 100 * (a - p) / p : null; return { avg: a, roc, hot: roc !== null && roc > 30 }",
             pane="own")),
    # the part is misspelled past matching
    "a misspelling": (
        "pls ad a keltner chanel, lenght 20, and collour candels orange abov the top",
        prog("up: { type: 'line', label: 'Upper' }, lo: { type: 'line', label: 'Lower' }, "
             "paint: { type: 'barcolor', label: 'Close over upper', color: '#ff9800' }",
             "const k = bar.ta.keltner('close', bar.input.len, 2); "
             "return { up: k.upper, lo: k.lower, paint: bar.close > k.upper ? '#ff9800' : null }")),
    # the part is a constraint on how the others are computed
    "a constraint": (
        "Show the hourly 20 EMA, the daily 10 EMA, both free of repainting, and tint candles when price is over both",
        prog("h: { type: 'line', label: '60m EMA 20' }, d: { type: 'line', label: 'D EMA 10' }, "
             "tint: { type: 'barcolor', label: 'Over the two', color: '#26a69a' }",
             "const h = bar.tfTa('60', 'ema', 'close', 20), d = bar.tfTa('D', 'ema', 'close', 10); "
             "return { h, d, tint: h !== null && d !== null && bar.close > h && bar.close > d ? '#26a69a' : null }",
             extra="timeframes: ['60', 'D'], ")),
    # the part names a setting kind the program has, under the program's own word for it
    "a named kind that is there": (
        "Label each swing with its price, its percent move, and give price and percent their own on/off toggles",
        prog("n: { type: 'value', label: 'Swings' }",
             "const s = bar.ta.swing(5); if (s && bar.input.showPx) bar.label('p' + s.index, s.index, s.price, "
             "s.price.toFixed(2), {}); if (s && bar.input.showPct) bar.label('c' + s.index, s.index, s.price, "
             "s.pct.toFixed(1) + '%', {}); return { n: 0 }",
             inputs="showPx: { type: 'bool', default: true, label: 'Show price' }, "
                    "showPct: { type: 'bool', default: true, label: 'Show pct' }")),
}


@pytest.mark.parametrize("cause", sorted(FALSE))
def test_a_part_the_draft_already_builds_is_not_a_finding(cause, monkeypatch):
    ask, draft = FALSE[cause]
    assert ask_parts.missing(draft, ask) == []
    monkeypatch.setenv("DOOR_PART_MISSING_STRICT", "off")           # the wording test alone fired on every one of them
    assert [f.code for f in ask_parts.missing(draft, ask)][:1] == ["part-missing"]


# ── CONTROLS: the named thing truly is not in the draft, and the part is still a finding that says what is absent ───────
FLOOR = prog("gap: { type: 'marker', label: 'Gap up' }, floor: { type: 'step', label: 'Floor' }",
             "const pc = bar.past('close', 1), up = pc !== null && bar.open > pc * 1.04; const s = bar.state; "
             "if (up) s.f = pc; return { gap: up, floor: s.f ?? null }")
RALLY = prog("d1: { type: 'marker', label: 'Day one' }, ftd: { type: 'marker', label: 'Follow-through' }, "
             "dist: { type: 'marker', label: 'Distribution' }",
             "const m = bar.ta.marketCycle({ gain: 1.7 }); return { d1: m.day1, ftd: m.ftd, dist: m.distDay }")
BASES = prog("buy: { type: 'marker', label: 'Buy point' }",
             "const b = bar.ta.base(); if (b) bar.box('b' + b.start, b.start, b.high, b.end, b.low, {}); "
             "return { buy: !!(b && b.breakout) }", extra="timeframes: [], ")
THREE = prog("a: { type: 'line', label: 'SMA 10' }, b: { type: 'line', label: 'SMA 20' }, c: { type: 'line', label: 'SMA 50' }",
             "return { a: bar.ta.sma('close', 10), b: bar.ta.sma('close', 20), c: bar.ta.sma('close', 50) }")
MACD = prog("hist: { type: 'histogram', label: 'MACD histogram' }, sig: { type: 'line', label: 'Signal' }",
            "const m = bar.ta.macd('close', 12, 26, 9); return { hist: m.hist, sig: m.signal }", pane="own")
HI_LO = prog("hi: { type: 'line', label: 'High' }, lo: { type: 'line', label: 'Low' }",
             "return { hi: bar.ta.highest('high', 20), lo: bar.ta.lowest('low', 20) }")
CONTROLS = [
    ("Mark gap ups over 4%, draw the prior close as a floor line, and list the last five in a table",
     FLOOR, "list the last five in a table", "table"),
    ("Mark gap ups over 4%, draw the prior close as a floor line, and send an alert whenever one prints",
     FLOOR, "send an alert whenever one prints", "alert"),
    ("Mark rally day one, the follow-through day, meaning up 1.7% on heavier volume, and distribution days",
     RALLY, "meaning up 1.7% on heavier volume", "volume"),
    ("Find flat bases, draw each one, mark the buy point, and do it on weekly charts too",
     BASES, "do it on weekly charts too", "weekly timeframe"),
    ("Plot the 10 day, 20 day and 50 day SMA, each line individually switchable",
     THREE, "each line individually switchable", "on/off setting"),
    ("MACD histogram, a signal line on it, and RSI momentum underneath", MACD, "RSI momentum underneath", "RSI"),
    ("Plot the 20 day high, the 20 day low, and their spread as a percentage in a separate pane",
     HI_LO, "their spread as a percentage in a separate pane", "pane of its own"),
]


@pytest.mark.parametrize("ask, draft, part, lacks", CONTROLS, ids=[c[3] for c in CONTROLS])
def test_CONTROL_a_named_thing_the_draft_has_none_of_is_still_a_finding(ask, draft, part, lacks):
    found = ask_parts.missing(draft, ask)
    assert [(f.code, f.key) for f in found] == [("part-missing", part)]
    assert found[0].sentence.endswith(f"the program has no {lacks}") and "not_built" in found[0].detail


def test_CONTROL_the_same_part_is_quiet_once_the_draft_has_the_thing():
    weekly = BASES.replace("timeframes: [], ", "timeframes: ['W'], ").replace(
        "const b = bar.ta.base();", "const w = bar.tf('W', 'close', 0); const b = bar.ta.base();")
    assert ask_parts.missing(weekly, CONTROLS[3][0]) == []
    listed = FLOOR.replace("return {", "if (bar.isLast) bar.table('t', null, [['Gap', String(s.f)]]); return {")
    assert ask_parts.missing(listed, CONTROLS[0][0]) == []


def test_what_a_part_names_and_what_a_program_lacks():
    assert evidence.named("only ever ratcheting upward") == [] and evidence.named("silver otherwise") == []
    assert evidence.named("a dot when the ratio makes a 3 month high") == ["marker"]
    assert evidence.absent("a dot when the ratio makes a 3 month high", FALSE["only filler left to look for"][1]) == []
    assert evidence.absent("a dot when the ratio makes a 3 month high", HI_LO) == ["marker"]
    # terms of art that only look like a kind, and a span that only looks like a timeframe
    assert evidence.named("box size 1% of price") == [] and evidence.named("monthly options expiration") == []
    assert evidence.named("how many weeks each took") == []
    assert evidence.absent(None, None) == [] and evidence.absent("a table", "") == ["table"]


def test_the_switch_off_is_the_wording_test_alone(monkeypatch):
    ask, draft = FALSE["a behaviour"]
    monkeypatch.setenv("DOOR_PART_MISSING_STRICT", "off")
    assert not evidence.on()
    found = ask_parts.missing(draft, ask)
    assert [f.key for f in found] == ["only ever ratcheting upward"]
    assert found[0].sentence == 'the part "only ever ratcheting upward" the member asked for is not in the build'
    monkeypatch.setenv("DOOR_PART_MISSING_STRICT", "on")
    assert evidence.on() and ask_parts.missing(draft, ask) == []


# ── in the turn: no repair call for a part the draft already builds; one for a named thing it lacks ────────────────────
def _msg(answer):
    block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=answer, id="toolu_1")
    return SimpleNamespace(content=[block], usage=SimpleNamespace(input_tokens=10, output_tokens=20,
                                                                    cache_read_input_tokens=0,
                                                                    cache_creation_input_tokens=0))


@pytest.fixture
def model(monkeypatch):
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        return _msg(seen["answers"].pop(0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dc, "forced_tool_choice_unsupported", lambda: False)
    monkeypatch.setattr(door_self_verify, "verify_js", lambda *a, **k: door_self_verify.Verdict(ran=True))
    return seen


def _turn(message, trace):
    return sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                       contract_id="uct.authoring.patch/1", trace=trace)


def _answer(source, reply):
    return {"disposition": "script", "name": "T", "source": source, "reply": reply}


def test_a_draft_that_builds_the_part_is_not_sent_back(model):
    ask, draft = FALSE["a behaviour"]
    model["answers"] += [_answer(draft, "A stepped trailing stop that only moves up.")]
    trace = {}
    out = _turn(ask, trace)
    assert out["ok"] and out["script"]["source"] == draft and len(model["messages"]) == 1
    assert "verify_repaired" not in trace["js"]


def test_CONTROL_with_the_switch_off_the_same_draft_is_sent_back(model, monkeypatch):
    monkeypatch.setenv("DOOR_PART_MISSING_STRICT", "off")
    ask, draft = FALSE["a behaviour"]
    model["answers"] += [_answer(draft, "A stepped trailing stop."), _answer(draft, "A stepped trailing stop.")]
    trace = {}
    assert _turn(ask, trace)["ok"] and len(model["messages"]) == 2
    assert trace["js"]["verify_repaired"] == ["part-missing"]


def test_CONTROL_a_draft_without_the_asked_table_is_sent_back_and_told_what_is_absent(model):
    ask = CONTROLS[0][0]
    listed = FLOOR.replace("return {", "if (bar.isLast) bar.table('t', null, [['Gap', String(s.f)]]); return {")
    model["answers"] += [_answer(FLOOR, "Marks gap ups and draws the floor."),
                         _answer(listed, "Marks gap ups, draws the floor and lists them.")]
    trace = {}
    out = _turn(ask, trace)
    assert out["ok"] and out["script"]["source"] == listed and trace["js"]["verify_repaired"] == ["part-missing"]
    assert "the program has no table" in " ".join(str(m["content"]) for m in model["messages"][1][-1:])

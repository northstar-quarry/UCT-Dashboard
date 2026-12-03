"""⭐⭐ (2026-12-02) FALSE REFUSALS AND REPLY FIDELITY, FROM A FRESH VARIETY SET (the dev split only).

Each fix is a mechanism, never one request's answer. The texts below are paraphrases (the repo is public):

1. A FALSE REFUSAL WHERE THE CAPABILITY EXISTS.
   a) VWAP's deviation bands were called "not a formula" while `vwapAnchorDev` draws them (the instructions still said
      the old decline). Now said how to build (`VWAP_BANDS_RULE`); the regression channel keeps its decline.
   b) Dotted guide lines were called impossible because the Levels box has one style. A constant line with lineStyle
      dotted draws them (`STYLED_LEVEL_RULE`).
   c) "Add RSI below it" on a MACD was refused as "one placement per indicator". A pane holds another pane reading
      (`SAME_PANE_RULE`).
   d) A reusable indicator was refused because of the CURRENT chart's symbol (`CHART_SYMBOL_RULE`), in both lanes.
   The rail when the model says one anyway: `check_false_refusals` (a WORDING gate: soft on the last attempt).
2. A FAKED REPLY: the script lane's reply described a pane and levels its program does not draw. The reply is checked
   against the program's declared pane, outputs and numbers (`reply_fidelity_problems`): sent back once, and on the
   last attempt the sentence is cut and the door says what the program draws.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import json

import pytest

from api.services import definition_conversation as dc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    _B, call, conv, emits, empty_view, env, model, num, op, out, view,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name
from tests.test_ai_edit_script_indicators import lane  # noqa: F401 -- fixture by name

CLOSE, HIGH, LOW, VOLUME = ({"type": "series", "name": n} for n in ("close", "high", "low", "volume"))
SESSION = {"type": "series", "name": "sessionfirst"}
HLC3 = op("/", op("+", op("+", HIGH, LOW), CLOSE), num(3))
INTRADAY = {"sym": "HOOD", "tf": "15"}
DAILY = {"sym": "CRWD", "tf": "D"}
FUND = {"sym": "GLD", "tf": "W"}
ACCEPTS_JS = ["note.by", "offer", "script", "js"]


def vwap_view():
    v = view(1, [out("vwap", call("vwap"), label="VWAP", type_="series")], name="VWAP")
    v["definition"]["placement"] = "price"
    return v


def macd_view():
    v = view(1, [out("macdLine", call("macd", CLOSE, num(12), num(26)), label="MACD", type_="series")], name="MACD")
    v["definition"]["levels"] = [0]
    return v


def stoch_view():
    k = call("sma", call("stoch", HIGH, LOW, CLOSE, num(14)), num(3))
    v = view(1, [out("k", k, label="%K", type_="series")], name="Stochastic")
    v["definition"]["levels"] = [20, 80]
    return v


# ── 1a. VWAP's bands ARE a formula ───────────────────────────────────────────────────────────────────────────────────

def test_THE_FINDING_the_instructions_build_vwap_bands_from_vwapAnchorDev_on_the_same_anchor(conv):
    prompt = conv.system_prompt()
    assert dc.VWAP_BANDS_RULE in prompt
    for part in ("a formula here HOLDS them", "vwapAnchorDev(p, a, volume)", "a is sessionfirst for a session VWAP",
                 "Never call VWAP's bands impossible here"):
        assert part in prompt, part
    # the old decline is gone, and the built-in's setting is no longer the only place the bands are
    assert "Neither is a deviation of the close over N bars, and a formula here cannot hold either" not in prompt
    assert "its Std dev bands setting" not in prompt
    # the function is in the vocabulary the model is handed
    assert "vwapAnchorDev" in prompt


def test_CONTROL_the_regression_channel_keeps_its_decline_and_no_other_deviation_stands_in(conv):
    prompt = conv.system_prompt()
    assert "a regression channel's bands are the deviation of price around the regression line" in prompt
    assert "say so (unsupported) and offer the line itself (the regression line)" in prompt
    assert "Never draw another deviation under either name" in prompt


BANDS = [op("+", call("vwapAnchor", HLC3, SESSION, VOLUME), op("*", num(k), call("vwapAnchorDev", HLC3, SESSION, VOLUME)))
         for k in (1, 2)]
VWAP_LINE = call("vwapAnchor", HLC3, SESSION, VOLUME)


def bands_change():
    ops = [{"op": "set_output_tree", "output": "vwap", "tree": VWAP_LINE}]
    ops += [{"op": "add_output", "key": f"up{k}", "label": f"+{k} SD", "tree": t} for k, t in zip((1, 2), BANDS)]
    return env(1, ops, reply="I added the 1 and 2 standard deviation bands above the session VWAP, from its own "
                             "volume-weighted deviation since the session's first bar.")


REFUSES_BANDS = env(1, [], disposition="unsupported",
                    reply="VWAP's deviation bands are a volume-weighted deviation since the anchor, and a formula here "
                          "can't hold that, so nothing changed. The built-in Session VWAP draws them.")


def test_a_vwap_band_change_built_from_vwapAnchorDev_passes_the_door_in_one_call(conv, clean_env, model):
    client = model([emits(bands_change())])
    r = conv.converse("add 1 and 2 standard deviation bands", user_id="u1", view=vwap_view(), chart=INTRADAY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert "vwapAnchorDev" in json.dumps(r["envelope"]["ops"])


def test_THE_RAIL_a_vwap_band_refusal_is_sent_back_with_how_to_build_them(conv, clean_env, model):
    client = model([emits(REFUSES_BANDS), emits(bands_change())])
    r = conv.converse("add 1 and 2 standard deviation bands", user_id="u1", view=vwap_view(), chart=INTRADAY)
    assert len(client.calls) == 2 and r["ok"] is True and r["envelope"]["ops"], r.get("gate")
    repair = json.dumps(client.calls[1]["messages"])
    assert "envelope:false-refusal" in json.dumps(r.get("refused_attempts")) and "vwapAnchorDev" in repair


def test_on_the_last_attempt_the_false_sentence_is_cut_and_the_door_says_it_can_be_built(conv, clean_env, model):
    model([emits(REFUSES_BANDS), emits(REFUSES_BANDS)])
    r = conv.converse("add 1 and 2 standard deviation bands", user_id="u1", view=vwap_view(), chart=INTRADAY)
    assert r["ok"] is True and dc.FALSE_REFUSAL_GATE in (r.get("softened") or []), r
    said = r["envelope"]["reply"]
    assert said == r["reply"] and "can't hold that" not in said and said.endswith(dc.FALSE_REFUSAL_NOTES["vwap-bands"])


# ── 1b. a level in a style of its own is a constant line ─────────────────────────────────────────────────────────────

def test_the_instructions_build_a_styled_level_as_a_constant_line(conv):
    prompt = conv.system_prompt()
    assert dc.STYLED_LEVEL_RULE.strip() in prompt
    for part in ("is a CONSTANT LINE", "set_style lineStyle dotted", "taken out of set_levels",
                 "never call a styled level impossible"):
        assert part in prompt, part


def dotted_change():
    ops = [{"op": "set_levels", "values": []}]
    for v in (80, 20):
        ops.append({"op": "add_output", "key": f"lvl{v}", "label": f"{v}", "tree": num(v)})
        ops.append({"op": "set_style", "output": f"lvl{v}", "lineStyle": "dotted", "color": "#787B86"})
    return env(1, ops, reply="The 80 and 20 guide lines are now dotted lines of their own.")


REFUSES_DOTS = env(1, [], disposition="answer",
                   reply="The guide lines at 80 and 20 are already on it. The Levels box draws one fixed style, so they "
                         "can't be made dotted.")


def test_THE_RAIL_a_styled_level_refusal_is_sent_back_and_the_constant_lines_land(conv, clean_env, model):
    client = model([emits(REFUSES_DOTS), emits(dotted_change())])
    r = conv.converse("add dotted lines at 80 and 20", user_id="u1", view=stoch_view(), chart=FUND)
    assert len(client.calls) == 2 and r["ok"] is True and r["envelope"]["ops"], (r.get("gate"), r.get("reason"))
    assert "CONSTANT LINE" in json.dumps(client.calls[1]["messages"])


# ── 1c. another indicator added to a pane indicator ──────────────────────────────────────────────────────────────────

def test_the_instructions_add_a_second_family_to_the_same_pane(conv):
    prompt = conv.system_prompt()
    assert dc.SAME_PANE_RULE in prompt
    for part in ("is a CHANGE, never a refusal", "add its outputs here with add_output",
                 "say in `reply` that it was added to this pane", "Never refuse it as one placement per indicator"):
        assert part in prompt, part
    # CONTROL: an oscillator beside lines of price is still a second indicator
    assert "an oscillator beside lines of price) is it a second indicator" in prompt


REFUSES_RSI = env(1, [], disposition="unsupported",
                  reply="An indicator draws in one place, so RSI can't be added to this MACD pane as a separate "
                        "sub-chart below it. Ask for a new indicator.")
ADDS_RSI = env(1, [{"op": "add_output", "key": "rsi14", "label": "RSI 14", "tree": call("rsi", CLOSE, num(14))}],
               reply="I added RSI 14 to this MACD pane; they share its scale, so MACD reads flat beside RSI's 0 to 100.")


def test_THE_RAIL_a_one_placement_refusal_on_a_pane_indicator_is_sent_back_and_rsi_lands_there(conv, clean_env, model):
    client = model([emits(REFUSES_RSI), emits(ADDS_RSI)])
    r = conv.converse("add rsi 14 below it", user_id="u1", view=macd_view(), chart=DAILY)
    assert len(client.calls) == 2 and r["ok"] is True and r["envelope"]["ops"], (r.get("gate"), r.get("reason"))


def test_CONTROL_on_a_price_indicator_the_one_placement_answer_stands_in_one_call(conv, clean_env, model):
    client = model([emits(REFUSES_RSI)])
    r = conv.converse("add rsi 14 below it", user_id="u1", view=vwap_view(), chart=DAILY)
    assert len(client.calls) == 1, r.get("refused_attempts")


# ── 1d. never a refusal for the chart's current symbol ───────────────────────────────────────────────────────────────

def test_the_instructions_build_for_every_chart_in_both_lanes(conv):
    assert dc.CHART_SYMBOL_RULE in conv.system_prompt()
    assert "never decline because of the\n   chart's current symbol" in sjs.contract()


BLAMES_SYMBOL = env(0, [], disposition="unsupported",
                    reply="GLD is an ETF and has no earnings, so this indicator can't be built here.")


def test_THE_RAIL_a_refusal_blamed_on_the_charts_symbol_is_sent_back(conv, clean_env, model):
    built = env(0, [{"op": "create", "name": "x", "placement": "price",
                     "outputs": [{"key": "o0", "tree": call("ema", CLOSE, num(20))}]}],
                reply="Built it. On GLD it draws nothing where the data is missing.")
    client = model([emits(BLAMES_SYMBOL), emits(built)])
    r = conv.converse("the 20 EMA", user_id="u1", view=empty_view(0), chart=FUND)
    assert len(client.calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "every chart" in json.dumps(client.calls[1]["messages"])


# ── the detector: what it reads, and the CONTROLS it leaves alone ────────────────────────────────────────────────────

PANE, PRICE = {"definition": {"placement": "pane"}}, {"definition": {"placement": "price"}}


@pytest.mark.parametrize("reply, disposition, v, chart, kind", [
    ("VWAP's standard deviation bands are not a formula here, so nothing changed.", "unsupported", PRICE, INTRADAY,
     "vwap-bands"),
    ("The bands around the session VWAP can't be drawn by a formula.", "answer", PRICE, INTRADAY, "vwap-bands"),
    ("The Levels box has one fixed style, so they can't be dotted.", "answer", PANE, FUND, "styled-level"),
    ("I could leave the levels off, but there's no dotted option for them here.", "answer", PANE, FUND, "styled-level"),
    ("An indicator draws in one place, so RSI can't go in this MACD pane.", "unsupported", PANE, DAILY, "same-pane"),
    ("GLD is an ETF with no earnings, so this can't be built.", "unsupported", None, FUND, "chart-symbol"),
    ("This symbol has no reported earnings, so nothing was built.", "unsupported", None, FUND, "chart-symbol"),
])
def test_each_false_refusal_is_read_by_its_kind(reply, disposition, v, chart, kind):
    hits = dc.false_refusals(env(1, [], disposition=disposition, reply=reply), v, chart)
    assert [h["kind"] for h in hits] == [kind], hits


@pytest.mark.parametrize("reply, disposition, v, chart, why", [
    ("I added VWAP's 1 and 2 standard deviation bands; the plain 20-bar deviation can't stand in for them.", "change",
     PRICE, INTRADAY, "a change is judged by what it builds"),
    ("If you want dotted lines at 80 and 20, say the word.", "answer", PANE, FUND, "an offer"),
    ("If you can't see the dotted lines, make them wider.", "answer", PANE, FUND, "a condition before the cue"),
    ("Bollinger bands can't use a VWAP-free deviation here.", "answer", PANE, FUND,
     "another indicator's bands beside the word VWAP"),
    ("A regression channel's bands cannot be held by a formula here.", "unsupported", None, FUND,
     "the regression channel's decline stands"),
    ("An indicator draws in one place, so RSI can't go in this pane of price lines.", "unsupported", PRICE, DAILY,
     "a price indicator: a second indicator is right"),
    ("UCT doesn't hold E-mini futures prices, so this can't be built.", "unsupported", None, {"sym": "SPY", "tf": "D"},
     "a capability UCT lacks, not the chart's symbol"),
    ("It has no way to read the order book, so nothing was built.", "unsupported", None, {"sym": "IT", "tf": "D"},
     "'it' is not the ticker IT"),
    ("GLD is an ETF; the line still draws on it.", "answer", None, FUND, "the symbol named, nothing refused"),
])
def test_CONTROL_what_the_false_refusal_reader_leaves_alone(reply, disposition, v, chart, why):
    ops = [{"op": "set_style", "output": "x", "lineStyle": "dotted"}] if disposition == "change" else []
    assert dc.false_refusals(env(1, ops, disposition=disposition, reply=reply), v, chart) == [], why


# ── 2. the script lane's reply says only what its program draws ──────────────────────────────────────────────────────

# paraphrased: a bullish divergence finder over the candles, two markers, dashed lines between pivot lows
DIVERGENCE = """indicator({
  name: 'Bullish RSI Divergence',
  pane: 'price',
  inputs: { rsiLen: { type: 'int', default: 14, min: 2, max: 100, label: 'RSI length' },
            pivotLen: { type: 'int', default: 5, min: 1, max: 50, label: 'Pivot bars each side' } },
  data: [],
  symbols: [],
  timeframes: [],
  outputs: {
    bull: { type: 'marker', label: 'Bullish divergence', position: 'below', color: '#26a69a' },
    pivot: { type: 'marker', label: 'Pivot low', position: 'below', color: '#787b86' },
  },
  compute(bar) {
    const r = bar.ta.rsi('close', bar.input.rsiLen)
    bar.set('rsi', r)
    const pl = bar.past('low', bar.input.pivotLen)
    if (pl === null) return { bull: false, pivot: false }
    bar.line('d' + bar.index, bar.index - 10, pl, bar.index, pl, { color: '#26a69a', style: 'dashed' })
    return { bull: false, pivot: true }
  },
})
"""
FAKED = ("This marks bullish RSI divergences at confirmed pivot lows, joined by a dashed line on the price pane. RSI "
         "itself is drawn in its own pane below with the 30 and 70 levels.")
HONEST = "This marks bullish RSI divergences at confirmed pivot lows, joined by a dashed line on the price pane."
RSI_OWN = """indicator({
  name: 'RSI', pane: 'own',
  inputs: { len: { type: 'int', default: 14, label: 'Length' } },
  outputs: { rsi: { type: 'line', label: 'RSI', color: '#7e57c2' },
             ob: { type: 'hline', price: 70, color: '#787b86' }, os: { type: 'hline', price: 30, color: '#787b86' } },
  compute(bar) { return { rsi: bar.ta.rsi('close', bar.input.len) } },
})
"""


def test_THE_FINDING_a_reply_that_claims_a_pane_levels_and_a_line_the_program_lacks_is_named():
    problems = sjs.reply_fidelity_problems(FAKED, DIVERGENCE)
    assert [p["sentence"] for p in problems] == ["RSI itself is drawn in its own pane below with the 30 and 70 levels."]
    why = problems[0]["why"]
    assert "pane: 'price'" in why and "no level at 30 or 70" in why and "no RSI line" in why


def test_the_program_declarations_are_read_off_the_source():
    assert [(o["key"], o["type"], o["label"]) for o in sjs.declared_outputs(DIVERGENCE)] == [
        ("bull", "marker", "Bullish divergence"), ("pivot", "marker", "Pivot low")]
    assert [(o["key"], o["type"], o["price"]) for o in sjs.declared_outputs(RSI_OWN)] == [
        ("rsi", "line", None), ("ob", "hline", 70.0), ("os", "hline", 30.0)]
    assert sjs.drawn_line(RSI_OWN) == "What it draws in its own pane: RSI (a line), ob (a level at 70), os (a level at 30)."


@pytest.mark.parametrize("reply, source, why", [
    ("RSI is drawn in its own pane below with the 30 and 70 levels.", RSI_OWN, "all three are declared"),
    (HONEST, DIVERGENCE, "markers and a dashed line over the candles, as declared"),
    ("If you want RSI in its own pane with the 30 and 70 levels, ask and I'll build it.", DIVERGENCE, "an offer"),
    ("RSI itself is not drawn; only the markers are.", DIVERGENCE, "a denial"),
    ("This plots RSI divergences only.", DIVERGENCE, "divergences are what it marks, not an RSI line"),
    ("It compares RSI(14) at each pivot low and marks bullish divergences.", DIVERGENCE, "RSI read, not drawn"),
    ("Pivots are confirmed with 5 bars on each side.", DIVERGENCE, "a count of bars is no level"),
    ("RSI is drawn in its own pane.", "indicator({ name: 'x', compute(bar) { return {} } })",
     "a program whose outputs cannot be read is never judged"),
])
def test_CONTROL_what_the_fidelity_check_leaves_alone(reply, source, why):
    assert sjs.reply_fidelity_problems(reply, source) == [], why


@pytest.mark.parametrize("reply, needle", [
    ("RSI is drawn in its own pane below with the 20 and 80 levels.", "no level at 20 or 80"),
    ("It also plots the MACD histogram.", "no MACD line"),
])
def test_a_claim_beside_a_real_program_is_still_named(reply, needle):
    problems = sjs.reply_fidelity_problems(reply, RSI_OWN)
    assert problems and needle in problems[0]["why"], problems


def writes_js(source, reply, name="Bullish RSI Divergence"):
    answer = {"disposition": "script", "name": name, "source": source, "reply": reply, "not_built": []}
    return _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=answer)], stop_reason="tool_use",
              usage=_B(input_tokens=900, output_tokens=400))


def js_ask(conv, words="rsi divergence finder, bullish only, 14 length, 5 pivots"):
    return conv.converse(words, user_id="u1", view=empty_view(0), chart={"sym": "NVDA", "tf": "60"}, admin=True,
                         accepts=ACCEPTS_JS)


def test_THE_RAIL_the_script_lane_sends_a_faked_reply_back_once_and_ships_the_honest_one(conv, clean_env, model, lane):
    declines = env(0, [], disposition="unsupported", reply="A formula cannot read swing to swing.")
    client = model([emits(declines), writes_js(DIVERGENCE, FAKED), writes_js(DIVERGENCE, HONEST)])
    r = js_ask(conv)
    js_calls = [c for c in client.calls if c["tools"][0]["name"] == sjs.TOOL_NAME]
    assert len(js_calls) == 2 and r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"))
    repair = json.dumps(js_calls[1]["messages"])
    assert "[js:reply-fidelity]" in repair and "its own pane below" in repair
    assert "its own pane below" not in r["reply"] and r["reply"].startswith(HONEST)


def test_on_the_last_attempt_the_sentence_is_cut_and_the_door_says_what_it_draws(conv, clean_env, model, lane):
    declines = env(0, [], disposition="unsupported", reply="A formula cannot read swing to swing.")
    model([emits(declines), writes_js(DIVERGENCE, FAKED), writes_js(DIVERGENCE, FAKED)])
    r = js_ask(conv)
    assert r["ok"] is True and r["turn"] == "js", (r.get("gate"), r.get("reason"))
    assert "its own pane below" not in r["reply"] and "30 and 70" not in r["reply"]
    assert sjs.drawn_line(DIVERGENCE) in r["reply"] and r["envelope"]["reply"] == r["reply"]
    assert r["reply"].startswith("This marks bullish RSI divergences")


def test_CONTROL_an_honest_reply_ships_in_one_script_call(conv, clean_env, model, lane):
    declines = env(0, [], disposition="unsupported", reply="A formula cannot read swing to swing.")
    client = model([emits(declines), writes_js(DIVERGENCE, HONEST)])
    r = js_ask(conv)
    assert [c["tools"][0]["name"] for c in client.calls].count(sjs.TOOL_NAME) == 1
    assert r["ok"] is True and sjs.drawn_line(DIVERGENCE) not in r["reply"]


def test_THE_RAIL_a_script_decline_blamed_on_the_charts_symbol_is_sent_back(conv, clean_env, model, lane):
    declines = env(0, [], disposition="unsupported", reply="A formula cannot read swing to swing.")
    blamed = {"disposition": "unsupported", "reply": "NVDA has no such data, so this can't be built.", "not_built": []}
    first = _B(content=[_B(type="tool_use", id="tu_j", name=sjs.TOOL_NAME, input=blamed)], stop_reason="tool_use",
               usage=_B(input_tokens=900, output_tokens=400))
    client = model([emits(declines), first, writes_js(DIVERGENCE, HONEST)])
    r = js_ask(conv)
    js_calls = [c for c in client.calls if c["tools"][0]["name"] == sjs.TOOL_NAME]
    assert len(js_calls) == 2 and r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "[js:chart-symbol]" in json.dumps(js_calls[1]["messages"])


# ── 4. a compound ask is never sent to a built-in that lacks the parts ──────────────────────────────────────────────

@pytest.mark.parametrize("words", [
    "dollar volume with a 50 day average",
    "bollinger %b with labels and a table",
    "52 week high low with markers",
    "dollar volume plus alerts on spikes",
])
def test_THE_FINDING_a_built_in_name_with_parts_joined_to_it_is_the_members_own_build(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is None and u.get("customised_built_in"), u   # no offer: the script turn builds it


@pytest.mark.parametrize("words", [
    "atr bands", "add atr bands 14 2", "ATR Bands 14 and 2", "atr bands with 2 bands", "uct rs rating in a lower pane",
    "dollar volume",
])
def test_CONTROL_the_bare_name_its_numbers_its_own_parts_and_a_placement_keep_the_built_in(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is not None and not u.get("customised_built_in"), u


def test_the_part_reader_reads_only_a_part_joined_to_the_name():
    atr = dc.named_indicators.entry("builtin_atr_bands")
    assert dc.asks_more_than_built_in("ATR Bands with a midline and arrows", atr)
    assert not dc.asks_more_than_built_in("ATR Bands with 2 bands", atr)        # the built-in's own part
    assert not dc.asks_more_than_built_in("ATR Bands 14 and 2", atr)            # numbers, no part
    assert not dc.asks_more_than_built_in("show the ATR Bands on my chart", atr)  # no joining word

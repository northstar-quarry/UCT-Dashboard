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
   The instructions are the fix (review of #3798, coordinator's decision): a wording gate that rewrote replies cut
   and "promised" true sentences, so there is none. A refusal the model still writes reaches the member as written.
2. A FAKED REPLY: the script lane's reply described a pane and levels its program does not draw. Only claims the
   program's declarations can CONTRADICT are checked (a pane of its own on `pane: 'price'`, a histogram, a signal line,
   a level at N): sent back once, and on the last attempt that sentence alone is cut and the door says what it draws.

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


@pytest.fixture(autouse=True)
def _formula_first_routing(monkeypatch):
    """(2026-12-12) these pin the formula-first routing, kept as the rollback (`DOOR_ONE_LANE=off`); the default one
    JavaScript lane is pinned in `tests/test_door_one_js_lane.py`."""
    monkeypatch.setenv("DOOR_ONE_LANE", "off")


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


def test_a_vwap_band_change_built_from_vwapAnchorDev_passes_the_door_in_one_call(conv, clean_env, model):
    client = model([emits(bands_change())])
    r = conv.converse("add 1 and 2 standard deviation bands", user_id="u1", view=vwap_view(), chart=INTRADAY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))
    assert "vwapAnchorDev" in json.dumps(r["envelope"]["ops"])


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


def test_constant_dotted_lines_pass_the_door_in_one_call(conv, clean_env, model):
    client = model([emits(dotted_change())])
    r = conv.converse("add dotted lines at 80 and 20", user_id="u1", view=stoch_view(), chart=FUND)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))


ADDS_RSI = env(1, [{"op": "add_output", "key": "rsi14", "label": "RSI 14", "tree": call("rsi", CLOSE, num(14))}],
               reply="I added RSI 14 to this MACD pane; they share its scale, so MACD reads flat beside RSI's 0 to 100.")


# ── 1c. another indicator added to a pane indicator ──────────────────────────────────────────────────────────────────

def test_the_instructions_add_a_second_family_to_the_same_pane(conv):
    prompt = conv.system_prompt()
    assert dc.SAME_PANE_RULE in prompt
    for part in ("is a CHANGE, never a refusal", "add its outputs here with add_output",
                 "say in `reply` that it was added to this pane", "Never refuse it as one placement per indicator"):
        assert part in prompt, part
    # CONTROL: an oscillator beside lines of price is still a second indicator
    assert "an oscillator beside lines of price) is it a second indicator" in prompt


def test_rsi_added_to_a_macd_pane_passes_the_door_in_one_call(conv, clean_env, model):
    client = model([emits(ADDS_RSI)])
    r = conv.converse("add rsi 14 below it", user_id="u1", view=macd_view(), chart=DAILY)
    assert r["ok"] is True and len(client.calls) == 1, (r.get("gate"), r.get("reason"))


# ── 1d. never a refusal for the chart's current symbol ───────────────────────────────────────────────────────────────

def test_the_instructions_build_for_every_chart_in_both_lanes(conv):
    assert dc.CHART_SYMBOL_RULE in conv.system_prompt()
    assert "never decline because of the\n   chart's current symbol" in sjs.contract()


# ── no wording gate rewrites a refusal (review of #3798: each of these was cut or "promised" by the removed gate) ──

@pytest.mark.parametrize("reply, view_, chart", [
    ("Unlike VWAP's bands, a regression channel's bands can't be a formula here.", "vwap", INTRADAY),
    ("UCT holds no short interest for any symbol, and SPY has no short interest report of its own.", "empty",
     {"sym": "SPY", "tf": "D"}),
    ("The Levels box can't draw dotted lines, but a constant line can, so ask for them as lines.", "stoch", FUND),
    ("UCT can't read order book depth, so no dotted lines can be drawn at bid walls.", "stoch", FUND),
    ("MACD and RSI cannot be shown in one pane with separate scales.", "macd", DAILY),
])
def test_THE_REVIEW_a_refusal_reaches_the_member_as_written_in_one_call(conv, clean_env, model, reply, view_, chart):
    views = {"vwap": vwap_view, "stoch": stoch_view, "macd": macd_view, "empty": lambda: empty_view(1)}
    client = model([emits(env(1, [], disposition="unsupported", reply=reply))])
    r = conv.converse("can you do that", user_id="u1", view=views[view_](), chart=chart)
    said = json.dumps(r, ensure_ascii=False)
    assert len(client.calls) == 1, r.get("refused_attempts")
    assert "will be built" not in said and "will be added" not in said, r
    # (the short-interest sentence is answered by the data catalogue's own mend, on master: UCT does hold it)
    assert reply in said or "short interest" in reply, r
    assert not hasattr(dc, "check_false_refusals") and "envelope:false-refusal" not in dc.GUARD_REFUSALS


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
    bar.line('d' + bar.index, Math.max(0, bar.index - 10), pl, bar.index, pl, { color: '#26a69a', style: 'dashed' })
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


MARKERS = ("indicator({ name: 'Cross marks', pane: '%s', outputs: { up: { type: 'marker', label: 'Cross up', "
           "position: 'below' } }, compute(bar) { return {} } })")
RSI_SETTING_LEVEL = ("indicator({ name: 'RSI', pane: 'own', inputs: { ob: { type: 'float', default: 70 } }, outputs: { "
                     "rsi: { type: 'line' }, ob: { type: 'hline', price: OB } }, compute(bar) { return {} } })")
MACD_FULL = ("indicator({ name: 'MACD', pane: 'own', outputs: { m: { type: 'line', label: 'MACD' }, "
             "s: { type: 'line', label: 'Signal' }, h: { type: 'histogram', label: 'Hist' } }, compute(bar) { return {} } })")
MACD_ONE = ("indicator({ name: 'MACD', pane: 'own', outputs: { m: { type: 'line', label: 'MACD' } }, "
            "compute(bar) { return {} } })")
BOLLINGER = ("indicator({ name: 'Bollinger Bands', pane: 'price', outputs: { u: { type: 'line', label: 'Upper' }, "
             "l: { type: 'line', label: 'Lower' } }, compute(bar) { return {} } })")
EMA3 = ("indicator({ name: 'EMAs', pane: 'price', outputs: { a: { type: 'line' }, b: { type: 'line' }, "
        "c: { type: 'line' } }, compute(bar) { return {} } })")


def test_THE_FINDING_a_reply_that_claims_a_pane_levels_and_a_line_the_program_lacks_is_named():
    problems = sjs.reply_fidelity_problems(FAKED, DIVERGENCE)
    assert [p["sentence"] for p in problems] == ["RSI itself is drawn in its own pane below with the 30 and 70 levels."]
    why = problems[0]["why"]
    assert "pane: 'price'" in why                      # (a price pane is judged on its pane: re-review M1-b)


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
    # (review of #3798) each of these was named, or would be, by a reader of indicator words
    ("It draws the MACD with its signal line and histogram.", MACD_FULL, "a histogram output and two lines"),
    ("This draws Bollinger Bands around a 20-bar average with 2.5 deviations.", BOLLINGER, "the program's own name"),
    ("It plots an EMA for each length: 8, 21 and 55.", EMA3, "three EMA outputs"),
    ("You can drag it to its own pane in the settings.", DIVERGENCE, "an offer"),
    ("If you like, I can add a signal line and a histogram.", DIVERGENCE, "an offer"),
    ("Open the settings to add levels at 30 and 70.", MACD_ONE, "an offer"),
    ("The MACD line shows momentum; a histogram is not drawn.", MACD_ONE, "a denial after the word"),
    ("The 1.5 multiple is fixed. It shows the MACD line.", MACD_ONE, "a decimal is not a sentence end"),
    # (re-review L1) a count of levels is a count, never a level at 2 or 3
    ("It draws 2 levels, at 30 and 70.", RSI_OWN, "the count is no price; 30 and 70 are declared"),
    ("It shows 3 levels.", RSI_OWN, "a count"),
    # (re-review L2) an hline whose price is a setting cannot be read: no level claim is judged
    ("It draws levels at 80 and 20.", RSI_SETTING_LEVEL, "an hline price that is not a number"),
])
def test_CONTROL_what_the_fidelity_check_leaves_alone(reply, source, why):
    assert sjs.reply_fidelity_problems(reply, source) == [], why


# (re-review of #3798, M1) a threshold or a crossed line is READ, never a drawn level or signal line: on marker
# programs over the candles AND in their own pane
CROSSES = [
    "It marks each bar where RSI crosses above its 30 level.",
    "A marker is drawn when RSI crosses back above the 30 level.",
    "It marks crosses of RSI with the oversold level at 30.",
    "A marker shows where the MACD crosses its signal line.",
    "Markers mark each bar where MACD crosses above its 9-bar signal line.",
    "It marks bullish crosses of the MACD and its signal line on the candles.",
    "It marks where the MACD histogram flips from negative to positive.",
    "It uses RSI 14 with levels of 30 and 70 to decide a cross.",
]


@pytest.mark.parametrize("pane", ["price", "own"])
@pytest.mark.parametrize("reply", CROSSES)
def test_CONTROL_THE_REVIEW_M1_a_threshold_read_is_not_a_line_drawn(reply, pane):
    assert sjs.reply_fidelity_problems(reply, MARKERS % pane) == [], (pane, reply)


def test_CONTROL_THE_REVIEW_M1_on_a_price_pane_no_level_or_signal_line_is_judged_and_the_repair_never_asks_for_one():
    for reply in ("Levels at 30 and 70 are shown.", "It draws a signal line too."):
        assert sjs.reply_fidelity_problems(reply, MARKERS % "price") == [], reply
    repair = sjs.reply_fidelity_repair([{"sentence": "x", "why": "y"}])
    assert "hline" not in repair and "pane" not in repair


@pytest.mark.parametrize("reply, source, needles", [
    ("RSI is drawn in its own pane below with the 20 and 80 levels.", RSI_OWN, ["no hline at 20 or 80"]),
    ("It also plots a histogram of the spread.", RSI_OWN, ["no histogram output"]),
    ("It draws the MACD with its signal line and histogram.", MACD_ONE, ["no histogram output", "no second line"]),
    ("It sits in its own pane below.", DIVERGENCE, ["pane: 'price'"]),
])
def test_a_claim_the_program_contradicts_is_still_named(reply, source, needles):
    problems = sjs.reply_fidelity_problems(reply, source)
    assert problems and all(n in problems[0]["why"] for n in needles), problems


def test_the_sentence_reader_never_splits_a_number_and_the_cut_takes_only_that_sentence():
    assert [t for _a, _b, t in sjs.sentences_of("Width 1.5 here. Next! End")] == ["Width 1.5 here.", "Next!", "End"]
    reply = "It draws the MACD line (1.5 thick).  It draws the MACD with its signal line and histogram. Lengths 12/26."
    out, cut = sjs.with_reply_fidelity(reply, MACD_ONE)
    assert cut and out.startswith("It draws the MACD line (1.5 thick).  Lengths 12/26.")
    assert out.endswith(sjs.drawn_line(MACD_ONE))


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


# ── 4. a compound ask is never sent to a built-in that lacks the parts ──────────────────────────────────────────────

@pytest.mark.parametrize("words", [
    "dollar volume with a 50 day average",
    "bollinger %b with labels and a table",
    "52 week high low with markers",
    "dollar volume plus alerts on spikes",
    "atr bands in green",                                   # a colour the built-in does not draw
    # (re-review L3) the member's own numbers, and a phrase matched whole (never by the shared word "line")
    "bollinger %b with levels at 0.2 and 0.8",
    "chaikin oscillator with a signal line",
    "uct relative strength with a trend line",
    "Bollinger %B as a histogram, green above 1, with dashed lines at 0 and 1",   # the 2026-11-26 ruling stands
])
def test_THE_FINDING_a_built_in_name_with_parts_joined_to_it_is_the_members_own_build(words):
    u = dc.understand_turn(words, DAILY)
    assert u.get("built_in") is None and u.get("customised_built_in"), u   # no offer: the script turn builds it


@pytest.mark.parametrize("words", [
    "atr bands", "add atr bands 14 2", "ATR Bands 14 and 2", "atr bands with 2 bands", "uct rs rating in a lower pane",
    "dollar volume",
    # (review of #3798) a part the built-in draws itself, by its `what` or its parts list
    "uct relative strength with its moving average", "ma envelope with bands", "rs phases with shading",
    "uct rs exit warnings with markers", "bollinger %b with levels at 0 and 1",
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


# ── follow-up review of #3799: a position word after a draw verb is where a line is DRAWN, never a read ──
PRICE_ONE = ("indicator({ name: 'Trend', pane: 'price', outputs: { m: { type: 'line', label: 'Line' } }, "
             "compute(bar) { return {} } })")
RSI_NO_LEVELS = ("indicator({ name: 'RSI', pane: 'own', outputs: { r: { type: 'line', label: 'RSI' } }, "
                 "compute(bar) { return {} } })")


@pytest.mark.parametrize("reply, source, needles", [
    ("A histogram and a signal line are drawn over the candles.", PRICE_ONE, ["no histogram output"]),
    ("The histogram is drawn below the MACD line.", MACD_ONE, ["no histogram output"]),
    ("A signal line is drawn over the MACD in orange.", MACD_ONE, ["no second line"]),
    ("It plots RSI below the candles with levels at 30 and 70.", RSI_NO_LEVELS, ["no hline at 30 or 70"]),
    ("It uses a 9 EMA as its signal line, drawn in orange.", MACD_ONE, ["no second line"]),
    # the verb of a comma list carries to each item
    ("It shows the MACD line, the signal line and the histogram.", MACD_ONE, ["no histogram output", "no second line"]),
])
def test_FOLLOWUP_a_line_said_drawn_above_or_below_is_a_claim_and_is_named(reply, source, needles):
    """Before: each was missed (a position word anywhere read as a threshold; "uses" anywhere read; a comma ended the
    clause holding the verb). Now each is named."""
    problems = sjs.reply_fidelity_problems(reply, source)
    assert problems and all(n in problems[0]["why"] for n in needles), problems


@pytest.mark.parametrize("reply, source", [
    # a position word after a verb of where a value IS stays a read
    ("It marks each bar that closes above the 30 and 70 levels.", MARKERS % "own"),
    ("It marks each bar where the MACD is below its signal line.", MARKERS % "own"),
    ("It marks each bar where the MACD stays above its signal line.", MARKERS % "own"),
    # a participle after a crossed line names the marker, not the line
    ("A marker shows where the MACD crosses its signal line, drawn as a triangle.", MARKERS % "own"),
    # the comma list: declared outputs, an offer, a denial
    ("It shows the MACD line, the signal line and the histogram.", MACD_FULL),
    ("If you want, I can add the MACD line, the signal line and the histogram.", MACD_ONE),
    # (fa0e052, owner ruling 2026-12-06: a colour the reply names must be backed) the line IS blue here
    ("It draws the MACD line, colored blue, and the histogram is not shown.",
     MACD_ONE.replace("label: 'MACD' }", "label: 'MACD', color: 'blue' }")),
    ("The MACD line is blue, the histogram flips at zero.", MACD_ONE),
    # a long clause after the comma is a clause of its own, never an item the verb carries
    ("It plots the MACD line, and the histogram you asked about needs its own output first.", MACD_ONE),
])
def test_FOLLOWUP_CONTROL_reads_offers_denials_and_declared_lists_are_left_alone(reply, source):
    assert sjs.reply_fidelity_problems(reply, source) == [], reply


# ── re-review of #3805, F1: a position word is a READ unless a draw verb comes just before it ──
@pytest.mark.parametrize("reply", [
    "Markers appear when RSI rises above or falls below its 30 and 70 levels.",
    "It marks each bar where RSI falls below the 30 and 70 levels.",
    "A marker shows when RSI breaks above the levels of 30 and 70.",
    "A dot shows where RSI drops below its levels of 30 and 70.",
    "A marker shows where RSI pushes through the 30 and 70 levels.",
])
def test_FOLLOWUP_F1_CONTROL_a_level_a_value_moves_past_is_read_never_a_drawn_level(reply):
    """Master was quiet on each (a position word read the level); the first cut of #3805 named them. Quiet again."""
    assert sjs.reply_fidelity_problems(reply, RSI_NO_LEVELS) == [], reply


@pytest.mark.parametrize("reply", [
    "A marker shows when the histogram goes positive.",
    "It marks where the histogram rises above zero.",
    "A marker appears with the histogram turning positive.",
    "It marks each bar where the histogram changes sign.",
])
def test_FOLLOWUP_CONTROL_a_histogram_that_does_something_is_read(reply):
    assert sjs.reply_fidelity_problems(reply, MARKERS % "price") == [], reply


def test_FOLLOWUP_a_histogram_said_drawn_on_a_markers_program_is_still_named():
    problems = sjs.reply_fidelity_problems("It also draws a histogram of the spread.", MARKERS % "price")
    assert problems and "no histogram output" in problems[0]["why"]

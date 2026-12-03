"""THE CREATE INDICATOR DOOR, CAPABILITY SWEEP OF 2026-12-02 (final run, prod e9d1dee3a): THEMES B TO E.

Each rail fails on the door the sweep measured and passes now; each has a CONTROL that a correct build still passes, and
each new gate is probed with plausible legitimate phrasings (no over-refusal). No paid call is made (the scripted stub
of ``test_p2_truth_server``); every tree and sentence below is the one the sweep recorded, hand-copied.

  * B  T139  a VIX9D / VIX3M ratio named for its indices was refused as "VIX";
  * C  T143 / T179 / T180 / T099 / T049 / T111 / T189  the door ASKED about a word with one stated reading; it builds it now, says the
             reading and offers the other (``door_readings``);
  * D  T071  rising over a weekly read on daily bars; T129  an inside day and its breakout asked of one bar; T235  a count
             of the member's entries less one; T094  the morning star's body sizes; T128  vwap() on daily bars;
             T211  "no per-quarter revenue"; T028  the Cyber Cycle is a checked entry;
  * E  T011 / T050  a proprietary name's script says it is an approximation (and JMA's phase); T050's "rating" is not
             the A/D line; T273  FRED's broad dollar index is never called the US Dollar Index.
"""
from __future__ import annotations

import json

import pytest

from api.services import ast_interpret
from api.services import data_catalogue
from api.services import definition_conversation as dc
from api.services import door_readings
from api.services import door_shape_gates as shapes
from api.services import named_indicators as ni
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import trader_terms
from tests.test_p2_truth_server import conv, emits, empty_view, model  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

DAILY = {"sym": "AAPL", "tf": "D"}
FIVE = {"sym": "AAPL", "tf": "5"}
WEEKLY = {"sym": "AAPL", "tf": "W"}


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def sym(value, of=None):
    return {"type": "sym", "value": value, "args": [of or S("close")]}


def offset(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def tf(code, x):
    return {"type": "tf", "value": code, "args": [x]}


def AND(*parts):
    tree = parts[0]
    for p in parts[1:]:
        tree = op("&&", tree, p)
    return tree


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, **extra):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": extra.pop("reply", "Built it."), **extra}


def clarify(text, choices, reply):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "clarify", "ops": [],
            "questions": [{"id": "q1", "text": text, "choices": choices}], "reply": reply}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


def door_notes(r):
    return [a["text"] for a in (r.get("envelope") or {}).get("assumptions") or [] if a.get("by") == "uct"]


def bar(o, h, l, c, v=1000):
    return {"o": o, "h": h, "l": l, "c": c, "v": v}


def fires(tree, bars):
    return [bool(x) for x in ast_interpret.interpret(tree, bars)]


# ═══ B. T139: a ratio of VIX's neighbours named for them ═════════════════════════════════════════════════════════════

RATIO = op("/", sym("CBOE:VIX9D"), sym("CBOE:VIX3M"))
T139_REPLIES = [
    "Built a lower-pane line of the 9-day VIX divided by the 3-month VIX (Cboe's end-of-day values), with a reference "
    "line at 1: the line turns red on bars where the ratio is above 1 and is grey otherwise.",
    "Built a lower-pane line of the Cboe S&P 500 9-Day Volatility Index (CBOE:VIX9D) divided by the Cboe S&P 500 "
    "3-Month Volatility Index (CBOE:VIX3M), both Cboe's end-of-day values — neither is VIX spot. There is a reference "
    "line at 1, and the line is red on bars where the ratio is above 1 and grey otherwise.",
]


def t139(reply, label="VIX9D / VIX3M"):
    return patch(create([{"key": "ratio", "label": label, "tree": RATIO}], placement="pane", name="VIX9D / VIX3M Ratio"),
                 reply=reply)


@pytest.mark.parametrize("reply", T139_REPLIES)
def test_THE_FINDING_T139_a_ratio_named_for_its_two_indices_is_not_called_vix(reply):
    assert refused_by(dc.check_vix_names, t139(reply)) is None


@pytest.mark.parametrize("reply", [
    "The 9-day VIX over the 3-month VIX.", "VIX 9-day divided by VIX 3-month, red above 1.",
    "This is VIX9D / VIX3M, not the VIX itself.", "Short-dated over three-month implied volatility (VIX9D over VIX3M).",
    "Ratio of Cboe's VIX9D to its VIX3M, rather than VIX spot.",
])
def test_PROBE_more_ways_of_naming_the_two_indices_pass(reply):
    assert refused_by(dc.check_vix_names, t139(reply)) is None


@pytest.mark.parametrize("reply", [
    "Built the VIX term-structure ratio.", "Built the VIX ratio, red above 1.",
    "Plots VIX divided by its 3-month cousin.", "VIX9D divided by the VIX.",
])
def test_CONTROL_a_reply_that_still_calls_a_neighbour_vix_is_refused(reply):
    got = refused_by(dc.check_vix_names, t139(reply))
    assert got is not None and got.gate == "envelope:vix-named"


def test_CONTROL_the_label_alone_still_counts():
    got = refused_by(dc.check_vix_names, t139("Cboe's 9-day over its 3-month index.", label="VIX"))
    assert got is not None and got.gate == "envelope:vix-named"


# ═══ C. a word with one stated reading is built ══════════════════════════════════════════════════════════════════════

T143_Q = clarify("Do you want the MSTR/IBIT ratio drawn on the chart you're on, or should I build it as the chart "
                 "symbol's close divided by the other one?",
                 ["MSTR close / IBIT close, read from both symbols by name",
                  "This chart's close / IBIT close (put it on an MSTR chart)",
                  "MSTR close / this chart's close (put it on an IBIT chart)"],
                 "I can build an MSTR/IBIT ratio line in its own pane, but I want to be sure which way round to read it.")
T179_Q = clarify("UCT holds two max pain reads for the nearest monthly expiration — which do you want drawn?",
                 ["Current max pain strike only (today's level, no history)",
                  "Recorded daily max pain strike (a line of each session's recorded level)"],
                 "UCT has two max pain reads for the nearest monthly expiration. Tell me which one.")
T180_Q = clarify("UCT holds a few dark-pool reads — which one should I draw?",
                 ["The dark-pool zone price (strongest zone), current level only",
                  "The zone's high and low edges as a band, current levels only",
                  "The recorded daily zone price, so it has day-by-day history",
                  "Daily dark-pool block notional and print counts (dollars/counts)"],
                 "UCT has several dark-pool reads. Tell me which one you want and I'll draw it.")
T099_Q = clarify("What should a WR7 bar mean here — the bar's range being the widest of the last 7 bars, or something "
                 "else you have in mind?",
                 ["Widest range of this bar and the 6 before it", "Range wider than each of the previous 7 bars",
                  "Something else (tell me the rule)"],
                 "Tell me which reading of WR7 you use and I'll build it.")
T049_Q = clarify("What should HVE, HVY and HVQ mark? They aren't terms I know, so please spell out each one's test.",
                 ["Highest volume ever / this year / this quarter", "Volume above its 50-bar average by some multiple",
                  "Something else - I'll describe each one"],
                 "I don't have definitions for HVE, HVY and HVQ, so I'd be guessing at what each should mark.")

T111_Q = {**clarify("How should the two lows be found, as pivot lows with how many bars on each side (for example 5 and "
                   "5)?", ["Pivot lows with 5 bars either side", "Pivot lows with 10 bars either side",
                          "Pivot lows with 3 bars either side"],
                   "A double bottom with an undercut needs three numbers before I can write it: how the swing lows are "
                   "identified, how deep the undercut may be, and how far apart the two lows can sit."),
          "questions": [
              {"id": "swing", "text": "How should the two lows be found, as pivot lows with how many bars on each side?",
               "choices": ["Pivot lows with 5 bars either side", "Pivot lows with 10 bars either side"]},
              {"id": "undercut", "text": "How far below the first low may the second low dip and still count?",
               "choices": ["Up to 1% below", "Up to 2% below", "Up to 3% below"]},
              {"id": "spacing", "text": "Within how many bars of the first low must the second low form?",
               "choices": ["Within 30 bars", "Within 60 bars", "Within 120 bars"]}]}
T189_Q = clarify("Which McClellan Summation Index should I plot?", ["NYSE (NYSI)", "Nasdaq (NASI)",
                                                                   "US (all listed stocks)"],
                 "UCT publishes its own McClellan Summation Index for three universes: tell me which one and I'll "
                 "draw it in its own pane.")

ASKED = [("mstr/ibit", T143_Q, "ratio"), ("max pain lvl", T179_Q, "current:EV-FMX-D0"),
         ("dark pool level from uct", T180_Q, "current:EV-FDK-D0"), ("wr7 wide range bars", T099_Q, "wide_range_7"),
         ("HVE HVY HVQ markers", T049_Q, "highest_volume"),
         ("double bottom where the 2nd low undercuts the 1st a little", T111_Q, "double_bottom_undercut"),
         ("mcclellen summation", T189_Q, "mcclellan_summation")]


@pytest.mark.parametrize("words,question,rid", ASKED, ids=[a[2] for a in ASKED])
def test_THE_FINDING_C_the_sweeps_question_about_a_stated_reading_is_refused_with_the_build(words, question, rid):
    assert [r["id"] for r in door_readings.readings(words)] == [rid]
    got = refused_by(door_readings.check_questions, question, words)
    assert got is not None and got.gate == door_readings.GATE and "Build" in got.detail
    assert door_readings.GATE in dc.REFUSALS
    # and the turn is told the reading before it answers
    note = door_readings.turn_notes(words)["stated_readings"][0]
    assert note["build"] and note["said"] and note["offer"] and note["rule"] == door_readings.READING_RULE


def test_THE_READINGS_are_the_ones_the_sweep_ruled():
    ratio = door_readings.readings("mstr/ibit")[0]
    assert "sym('MSTR', close) / sym('IBIT', close)" in ratio["build"] and "IBIT / MSTR" in ratio["offer"]
    pain = door_readings.readings("max pain lvl")[0]
    assert "EV-FMX-D0" in pain["build"] and "EV-FKM-D0" in pain["offer"] and "today's level only" in pain["said"]
    dark = door_readings.readings("dark pool level from uct")[0]
    assert all(t in dark["build"] for t in ("EV-FDK-D0", "EV-FDH-D0", "EV-FDZ-D0"))
    assert all(t in dark["offer"] for t in ("EV-FKD-D0", "EV-FKH-D0", "EV-FKL-D0"))
    wr7 = door_readings.readings("wr7 wide range bars")[0]
    assert "high - low >= highest(high - low, 7)" in wr7["build"] and "this one included" in wr7["said"]
    hv = door_readings.readings("HVE HVY HVQ markers")[0]
    for shape in ("cummax(volume)[1]", "highest(volume, 252)[1]", "highest(volume, 63)[1]"):
        assert shape in hv["build"]
    assert "first bar loaded" in hv["said"]
    db = door_readings.readings("double bottom where the 2nd low undercuts the 1st a little")[0]
    # (live verify of #3712: the build ends with the reading's ONE tree, printed; its 3% is that tree's `* 0.97`)
    for stated in ("pivotlow(low, 5, 5)", "within 60 bars", "no more than 3%", "* 0.97)"):
        assert stated in db["build"]
    mcs = door_readings.readings("mcclellen summation")[0]
    assert "sym('US:MCS', close)" in mcs["build"] and "NYSE:MCS" in mcs["offer"] and "NASDAQ:MCS" in mcs["offer"]
    assert {"US:MCS", "NYSE:MCS", "NASDAQ:MCS"} <= set(dc.formula_data_reads())     # the reads the sentences name


def test_THE_TWINS_are_derived_from_the_vocabulary():
    assert door_readings.recorded_twin("EV-FMX-D0") == "EV-FKM-D0"
    assert door_readings.recorded_twin("EV-FDK-D0") == "EV-FKD-D0"
    assert door_readings.recorded_twin("EV-FKM-D0") is None                  # a recorded read is not current


@pytest.mark.parametrize("words", [
    "h/l ratio", "close/open", "high/low range", "rsi/ema", "add the 50 sma", "max pain history line",
    "recorded dark pool level each day", "dark pool levels over time", "wrestle 7 bars",
    "plot a double bottom", "nyse mcclellan summation", "NYSI summation index", "nasdaq summation index",
    "mcclellan oscillator",
])
def test_PROBE_words_without_a_stated_reading_are_left_to_the_model(words):
    assert door_readings.readings(words) == []


@pytest.mark.parametrize("words,question", [
    ("mstr/ibit", clarify("What colour should the ratio line be?", ["Blue", "Orange"], "Which colour?")),
    ("max pain lvl", clarify("Should the max pain line be dashed or solid?", ["Dashed", "Solid"], "Line style?")),
    ("wr7 wide range bars", clarify("Arrow above or below the bar?", ["Above", "Below"], "Where should it go?")),
    ("HVE HVY HVQ markers", clarify("One colour for all three markers or one each?", ["One", "Each"], "Colours?")),
    ("mcclellen summation", clarify("A line or a histogram?", ["Line", "Histogram"], "How should it look?")),
    ("undercut double bottom", clarify("Arrow or a label on the confirming bar?", ["Arrow", "Label"], "Marker?")),
])
def test_CONTROL_a_question_about_something_else_in_the_request_is_the_models_to_ask(words, question):
    assert refused_by(door_readings.check_questions, question, words) is None


# ⭐⭐ (review of #3712, HIGH) A QUESTION THAT REPEATS THE WORD BUT ASKS ABOUT SOMETHING ELSE IS THE MODEL'S. The reviewer's
# probes, word for word: each names the word with a stated reading, and none offers that reading's alternatives.
REPEATS_THE_WORD = [
    ("mstr/ibit", clarify("Should the MSTR/IBIT ratio go in its own pane or on the price chart?", ["Own pane", "Overlay"],
                          "Quick question first.")),
    ("mstr/ibit", clarify("Do you want MSTR/IBIT on a log scale?", [], "Quick question first.")),
    ("wr7 bars and nr7 bars together", clarify("Should WR7 and NR7 be separate markers or one combined signal?",
                                               ["Separate", "Combined"], "Quick question first.")),
    ("mark HVE bars, and also alert me", clarify("For the HVE marker, do you want a push alert or an email alert?",
                                                 ["Push", "Email"], "Quick question first.")),
    ("double bottom with an undercut on the weekly",
     clarify("This is a daily chart. Build the double bottom with undercut on daily bars, or read weekly bars?",
             ["Daily", "Weekly"], "Quick question first.")),
    ("mcclellan summation index crossing zero with arrows",
     clarify("Should the McClellan Summation arrows mark crosses up only, or both directions?", ["Up", "Both"],
             "Quick question first.")),
    ("max pain level vs close, color green above",
     clarify("Which color when the close is below max pain?", ["Red", "Gray"], "Quick question first.")),
]


@pytest.mark.parametrize("words,question", REPEATS_THE_WORD, ids=[
    "ratio-pane", "ratio-log", "wr7-nr7", "hve-alert", "double-bottom-weekly", "mcclellan-arrows", "max-pain-which-colour"])
def test_THE_FIX_a_question_that_repeats_the_word_but_offers_no_alternative_is_the_models(words, question):
    assert door_readings.readings(words), words                       # the word IS read: the gate is in play
    assert refused_by(door_readings.check_questions, question, words) is None


@pytest.mark.parametrize("words,question", [
    ("max pain level", clarify("Do you want today's max pain or the recorded history?", ["Current", "Recorded"],
                               "Quick question first.")),
    ("mstr/ibit", clarify("Should the line be MSTR / IBIT or IBIT / MSTR?", ["MSTR / IBIT", "IBIT / MSTR"], "Which?")),
    ("wr7 bars", clarify("Should a WR7 bar be the widest of the last 7, or wider than each of the 7 before it?",
                         ["Widest of 7", "Wider than the prior 7"], "Which?")),
    ("HVE markers", clarify("What does HVE mean to you?", [], "I don't know that term.")),
    ("undercut double bottom", clarify("How far below the first low may the second low dip?", ["1%", "3%"],
                                         "A double bottom with an undercut needs its depth.")),
    ("mcclellan summation", clarify("Should it be the NYSE one or the Nasdaq one?", ["NYSE", "Nasdaq"],
                                                  "UCT has a McClellan Summation Index for each.")),
], ids=["current-or-recorded", "ratio-both-ways", "wr7-readings", "hve-define", "undercut-depth", "mcclellan-universe"])
def test_THE_RULE_a_question_that_offers_the_readings_alternatives_is_still_refused(words, question):
    got = refused_by(door_readings.check_questions, question, words)
    assert got is not None and got.gate == door_readings.GATE


def test_THE_FIX_a_spread_is_not_read_as_a_ratio():
    """(review of #3712, MED) "SPY/QQQ spread" may be a difference: the door does not read it as a ratio, so asking
    "minus or divided by?" is the model's."""
    assert door_readings.readings("SPY/QQQ spread") == []
    q = clarify("By spread, do you mean SPY minus QQQ or SPY divided by QQQ?", ["SPY - QQQ", "SPY / QQQ"], "Which?")
    assert refused_by(door_readings.check_questions, q, "SPY/QQQ spread") is None
    for ratio in ("SPY/QQQ ratio", "spy/qqq", "GLD/SLV ratio line", "nvda/amd rs"):
        assert [r["id"] for r in door_readings.readings(ratio)] == ["ratio"], ratio


def test_CONTROL_a_build_is_never_refused_by_the_reading_gate():
    built = patch(create([{"key": "r", "label": "MSTR / IBIT", "tree": op("/", sym("MSTR"), sym("IBIT"))}], "pane"))
    assert refused_by(door_readings.check_questions, built, "mstr/ibit") is None
    notes = door_readings.door_notes(built, "mstr/ibit")
    assert len(notes) == 1 and "IBIT / MSTR" in notes[0]["text"]
    mcs = patch(create([{"key": "m", "label": "McClellan Summation (US)", "tree": sym("US:MCS")}], "pane"))
    said = door_readings.door_notes(mcs, "mcclellen summation")
    assert len(said) == 1 and "NYSE:MCS" in said[0]["text"]
    other = patch(create([{"key": "r", "label": "MSTR", "tree": sym("MSTR")}], "pane"))
    assert door_readings.door_notes(other, "mstr/ibit") == []               # not built to the reading: not said


def test_AT_THE_DOOR_T143_the_question_is_repaired_into_the_ratio_and_the_door_says_the_reading(conv, clean_env, model):
    built = patch(create([{"key": "ratio", "label": "MSTR / IBIT", "tree": op("/", sym("MSTR"), sym("IBIT"))}],
                         placement="pane", name="MSTR / IBIT"),
                  reply="MSTR's close divided by IBIT's close, each read by name. Ask for IBIT / MSTR to flip it.")
    client = model([emits(T143_Q), emits(built)])
    r = conv.converse("mstr/ibit", user_id="u1", view=empty_view(0), chart=DAILY, accepts=["note.by"])
    assert r["ok"] is True and r["disposition"] == "change" and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert any("IBIT / MSTR" in n for n in door_notes(r))
    sent = str(client.calls[0]["messages"][0]["content"])
    assert "stated_readings" in sent


# ═══ D. T129: one bar asked for two things that cannot both hold ═════════════════════════════════════════════════════

T129 = AND(op(">", S("high"), S("low")), op(">", S("volume"), N(0)), op("<=", S("high"), offset(1, S("high"))),
           op(">=", S("low"), offset(1, S("low"))),
           op("&&", op(">", S("close"), offset(1, S("high"))),
              {"type": "op", "name": "!", "args": [offset(1, op(">", S("close"), offset(1, S("high"))))]}))
INSIDE_THEN_BREAK = AND(op("<=", offset(1, S("high")), offset(2, S("high"))),
                        op(">=", offset(1, S("low")), offset(2, S("low"))),
                        call("crossOver", S("close"), offset(1, S("high"))))


def test_THE_FINDING_T129_an_inside_day_and_its_breakout_on_the_same_bar_never_fires_and_is_refused():
    env = patch(create([{"key": "brk", "label": "Inside day breakout", "tree": T129}]))
    got = refused_by(shapes.check_never_together, env)
    assert got is not None and got.gate == shapes.NEVER_TOGETHER_GATE
    assert "high[1] <= high[2] && low[1] >= low[2]" in got.detail
    assert shapes.NEVER_TOGETHER_GATE in dc.REFUSALS
    # the finding, measured: on bars with a real inside day then a breakout, the sweep's tree never fires
    bars = [bar(10, 12, 9, 11), bar(11, 11.5, 9.5, 10), bar(10.5, 11.8, 10.2, 11.6)]
    assert not any(fires(T129, bars)) and fires(INSIDE_THEN_BREAK, bars)[-1]


@pytest.mark.parametrize("tree", [
    INSIDE_THEN_BREAK,
    AND(op("<=", offset(1, S("high")), offset(2, S("high"))), op(">", S("close"), offset(1, S("high")))),
    AND(op(">=", S("high"), offset(1, S("high"))), op(">", S("close"), offset(1, S("high")))),      # an outside bar
    AND(op("<=", S("high"), offset(1, S("high"))), op(">", S("close"), offset(1, S("low")))),       # another level
    AND(op("<=", S("high"), offset(1, S("high"))), op(">=", S("close"), offset(1, S("high")))),     # closes AT it: can
    AND(op(">=", offset(1, S("low")), offset(2, S("low"))), call("crossUnder", S("close"), offset(1, S("low")))),
], ids=["inside-then-break", "inside-high-only", "outside-bar", "other-level", "close-at-the-level", "breakdown"])
def test_CONTROL_and_PROBE_shapes_that_can_fire_pass(tree):
    assert refused_by(shapes.check_never_together, patch(create([{"key": "s", "label": "S", "tree": tree}]))) is None


def test_THE_MIRROR_a_close_below_a_low_it_also_rises_from_is_refused():
    tree = AND(op(">=", S("low"), offset(1, S("low"))), op("<", S("close"), offset(1, S("low"))))
    assert refused_by(shapes.check_never_together, patch(create([{"key": "s", "label": "S", "tree": tree}]))) is not None


# ═══ D. T071: rising over a weekly read on daily bars ════════════════════════════════════════════════════════════════

HIST = op("-", call("macd", S("close"), N(12), N(26)), call("ema", call("macd", S("close"), N(12), N(26)), N(9)))
T071 = call("rising", tf("W", HIST), N(2))


def test_THE_FINDING_T071_rising_over_a_weekly_read_on_a_daily_chart_is_refused_with_the_weeks_inside():
    env = patch(create([{"key": "hist", "label": "Weekly MACD histogram", "tree": tf("W", HIST)},
                        {"key": "rising2", "label": "Rising 2 weeks", "tree": T071}], placement="pane"))
    got = refused_by(shapes.check_bars_of_a_higher_timeframe, env, DAILY)
    assert got is not None and got.gate == shapes.HIGHER_TF_BARS_GATE
    assert "tf(x, W) > tf(x[1], W) && tf(x[1], W) > tf(x[2], W)" in got.detail
    assert shapes.HIGHER_TF_BARS_GATE in dc.REFUSALS
    # the same on a 5-minute chart, and for falling and a monthly read
    assert refused_by(shapes.check_bars_of_a_higher_timeframe, env, FIVE) is not None
    month = patch(create([{"key": "f", "label": "F", "tree": call("falling", tf("M", S("close")), N(3))}]))
    assert refused_by(shapes.check_bars_of_a_higher_timeframe, month, DAILY) is not None


RIGHT = AND(op(">", tf("W", HIST), tf("W", offset(1, HIST))), op(">", tf("W", offset(1, HIST)), tf("W", offset(2, HIST))))


@pytest.mark.parametrize("tree,chart", [
    (RIGHT, DAILY),                                                       # the repair itself
    (T071, WEEKLY),                                                       # on a weekly chart the bars ARE weeks
    (call("rising", HIST, N(2)), DAILY),                                  # the chart's own histogram
    (call("rising", op("-", S("close"), tf("W", S("close"))), N(3)), DAILY),   # the chart's close moves every bar
    (call("rising", tf("D", S("close")), N(2)), DAILY),                   # a read of the chart's own bars
], ids=["repair", "weekly-chart", "own-bars", "mixed", "same-tf"])
def test_CONTROL_and_PROBE_rising_over_bars_that_move_passes(tree, chart):
    env = patch(create([{"key": "r", "label": "R", "tree": tree}], placement="pane"))
    assert refused_by(shapes.check_bars_of_a_higher_timeframe, env, chart) is None


@pytest.mark.parametrize("tree", [call("rising", tf("W", S("close")), N(1)), call("falling", tf("W", HIST), N(1)),
                                  call("rising", tf("M", S("close")), N(1))], ids=["rising-1w", "falling-1w", "rising-1m"])
def test_THE_FIX_rising_over_ONE_higher_timeframe_bar_is_a_real_signal_and_passes(tree):
    """(review of #3712, MED) rising(tf(close, W), 1) on a daily chart fires on the first daily bar after a higher weekly
    close: a real signal. Only a count of 2 or more chart bars over a still value is refused."""
    env = patch(create([{"key": "r", "label": "R", "tree": tree}], placement="pane"))
    assert refused_by(shapes.check_bars_of_a_higher_timeframe, env, DAILY) is None
    two = json.loads(json.dumps(tree))
    two["args"][1] = N(2)
    assert refused_by(shapes.check_bars_of_a_higher_timeframe,
                      patch(create([{"key": "r", "label": "R", "tree": two}], placement="pane")), DAILY) is not None


# ═══ D. T235: a count of the member's own entries less one ══════════════════════════════════════════════════════════

ENTRIES = call("cum", sym("MY:OWN_ENTRIES"))


def test_THE_FINDING_T235_the_count_less_one_draws_below_zero_and_is_refused_with_the_floor():
    env = patch(create([{"key": "adds", "label": "Adds since first buy", "tree": op("-", ENTRIES, N(1))}], "pane"),
                reply="It stays at 0 until a second entry.")
    got = refused_by(shapes.check_own_count_floor, env)
    assert got is not None and got.gate == shapes.OWN_COUNT_FLOOR_GATE and "max(" in got.detail
    assert shapes.OWN_COUNT_FLOOR_GATE in dc.REFUSALS


@pytest.mark.parametrize("tree", [
    call("max", op("-", ENTRIES, N(1)), N(0)),
    {"type": "op", "name": "?:", "args": [op(">=", ENTRIES, N(1)), op("-", ENTRIES, N(1)), op("/", N(0), N(0))]},
    ENTRIES,
    op("-", call("cum", S("volume")), N(1)),                              # not the member's own events
    op("+", ENTRIES, N(1)),
], ids=["floored", "blank-before", "plain-count", "not-own", "plus"])
def test_CONTROL_and_PROBE_counts_that_never_go_below_zero_pass(tree):
    assert refused_by(shapes.check_own_count_floor, patch(create([{"key": "a", "label": "A", "tree": tree}], "pane"))) is None


@pytest.mark.parametrize("tree", [
    op(">=", op("-", ENTRIES, N(1)), N(2)),                               # the reviewer's probe: cum(own) - 1 >= 2
    AND(op(">", op("-", ENTRIES, N(1)), N(0)), op(">", S("close"), S("open"))),
    call("crossOver", op("-", ENTRIES, N(1)), N(0)),
], ids=["compared", "inside-and", "crossed"])
def test_THE_FIX_a_count_less_one_that_is_TESTED_not_drawn_passes(tree):
    """(review of #3712, LOW-MED) The subtraction inside a comparison is true or false, never drawn as -1."""
    assert refused_by(shapes.check_own_count_floor, patch(create([{"key": "a", "label": "A", "tree": tree}]))) is None
    # the drawn one beside it is still held
    drawn = patch(create([{"key": "a", "label": "A", "tree": tree}, {"key": "b", "label": "B", "tree": op("-", ENTRIES, N(1))}]))
    assert refused_by(shapes.check_own_count_floor, drawn) is not None
    scaled = patch(create([{"key": "a", "label": "A", "tree": op("*", op("-", ENTRIES, N(1)), N(2))}]))
    assert refused_by(shapes.check_own_count_floor, scaled) is not None


# ═══ E. T273: FRED's broad dollar index is not ICE's DXY ═════════════════════════════════════════════════════════════

BROAD = sym("FRED:DTWEXBGS")


def t273(name, label, key="dxy"):
    return patch(create([{"key": key, "label": label, "tree": BROAD}], placement="pane", name=name))


def test_THE_FINDING_T273_the_broad_dollar_index_titled_us_dollar_index_is_refused():
    got = refused_by(shapes.check_read_names, t273("US Dollar Index", "Broad US Dollar Index"))
    assert got is not None and got.gate == shapes.READ_NAME_GATE and "Broad Dollar Index (FRED DTWEXBGS)" in got.detail
    assert shapes.READ_NAME_GATE in dc.REFUSALS
    assert refused_by(shapes.check_read_names, t273("Dollar", "DXY", key="d")) is not None


@pytest.mark.parametrize("name,label,key", [
    ("Broad Dollar Index (FRED DTWEXBGS)", "Broad dollar index", "broad"),
    ("Fed broad dollar index", "Trade-weighted dollar", "usd"),
    ("Broad US Dollar Index", "Broad US Dollar Index", "broadUsd"),
    ("Dollar strength", "FRED DTWEXBGS", "fx"),
    ("Trade-weighted US dollar index", "USD (broad)", "twd"),
], ids=["own-title", "fed", "broad-us", "plain", "trade-weighted"])
def test_CONTROL_and_PROBE_the_read_by_its_own_name_passes(name, label, key):
    assert refused_by(shapes.check_read_names, t273(name, label, key)) is None


def test_CONTROL_another_read_called_the_dollar_index_is_not_this_gate():
    uup = patch(create([{"key": "dxy", "label": "US Dollar Index", "tree": sym("UUP")}], placement="pane"))
    assert refused_by(shapes.check_read_names, uup) is None


def test_THE_FIX_a_comparison_named_for_dxy_with_a_dxy_output_is_not_refused():
    """(review of #3712, LOW) "DXY Comparison" with a DXY output and a broad-dollar output names the DXY one, rightly:
    each output's own label and key are checked, the indicator's name only when every output is the broad index."""
    e = patch(create([{"key": "dxy", "label": "DXY", "tree": sym("TVC:DXY")},
                      {"key": "b", "label": "Broad dollar", "tree": BROAD}], placement="pane", name="DXY Comparison"))
    assert refused_by(shapes.check_read_names, e) is None
    # the broad output still may not carry DXY's name, and a single-read indicator is still judged by its name
    bad = patch(create([{"key": "dxy", "label": "DXY", "tree": sym("TVC:DXY")},
                        {"key": "dxy2", "label": "DXY (FRED)", "tree": BROAD}], placement="pane", name="DXY Comparison"))
    assert refused_by(shapes.check_read_names, bad) is not None
    assert refused_by(shapes.check_read_names, t273("US Dollar Index", "Broad dollar", key="broad")) is not None


def test_THE_NOTE_T273_the_door_says_which_index_it_is():
    notes = shapes.read_name_notes(t273("Broad Dollar Index (FRED DTWEXBGS)", "Broad dollar index", "broad"))
    assert len(notes) == 1 and "not ICE's US Dollar Index (DXY" in notes[0]["text"]
    assert shapes.read_name_notes(patch(create([{"key": "c", "label": "C", "tree": S("close")}]))) == []


# ═══ D. T128: vwap() on daily bars is the bar's typical price ════════════════════════════════════════════════════════

T128 = patch(create([{"key": "vwapLine", "label": "Session VWAP", "tree": call("vwap")},
                     {"key": "aboveVwap", "label": "Close above VWAP", "tree": op(">", S("close"), call("vwap"))}]))


def test_THE_FINDING_T128_a_session_vwap_on_daily_bars_is_said_to_be_the_typical_price():
    notes = shapes.session_vwap_notes(T128, DAILY)
    assert len(notes) == 1 and "(high + low + close) / 3" in notes[0]["text"]
    assert shapes.session_vwap_notes(T128, WEEKLY) == notes
    # and it is no more than the engine computes there: one bar a session is that bar's typical price
    bars = [bar(10, 12, 9, 11, 500), bar(11, 13, 10, 12, 700)]
    got = ast_interpret.interpret(call("vwap"), [{**b, "t": 1764000000 + 86400 * i} for i, b in enumerate(bars)])
    assert got == [pytest.approx((12 + 9 + 11) / 3), pytest.approx((13 + 10 + 12) / 3)]


def test_CONTROL_no_note_intraday_or_without_vwap():
    assert shapes.session_vwap_notes(T128, FIVE) == []
    assert shapes.session_vwap_notes(patch(create([{"key": "c", "label": "C", "tree": S("close")}])), DAILY) == []


# ═══ D. T211: a quarter's revenue is held ════════════════════════════════════════════════════════════════════════════

T211 = ("This does not: UCT holds gross margin only as trailing twelve months, not as a single quarter's margin; no "
        "per-quarter revenue or cost of goods to rebuild a stand-alone quarterly margin.")


def test_THE_FINDING_T211_no_per_quarter_revenue_is_a_false_claim_and_the_true_item_stays():
    got = data_catalogue.false_claims(T211)
    assert [c["ticker"] for c in got] == ["EV-FRV-Q0"]
    assert "not as a single quarter's margin" in got[0]["keep"] and "per-quarter revenue" not in got[0]["keep"]
    # the JavaScript lane's line, built the way it builds it
    said = sc.with_not_built("Built it.", {"not_built": [
        "UCT holds gross margin only as trailing twelve months, not as a single quarter's margin",
        "no per-quarter revenue or cost of goods to rebuild a stand-alone quarterly margin"]})
    assert [c["ticker"] for c in data_catalogue.false_claims(said)] == ["EV-FRV-Q0"]


@pytest.mark.parametrize("said", [
    "This does not: no per-quarter cost of goods or gross profit.", "UCT holds no quarterly gross profit.",
    "This does not: no quarterly cost of goods sold.", "UCT holds a quarter's revenue (EV-FRV-Q0).",
])
def test_CONTROL_what_is_truly_unheld_is_not_called_false(said):
    assert data_catalogue.false_claims(said) == []


# ═══ D. T094: the morning star's body sizes ══════════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T094_mornin_star_is_the_house_detectors_with_its_thresholds_stated():
    from api.services.pattern_engine.detectors.candlestick import morning_star as det
    hits = trader_terms.found("mornin star candle")
    assert [h["id"] for h in hits] == ["morning_star"]
    t = trader_terms.term("morning_star")
    assert "40%" in t["definition"] and "30%" in t["definition"]
    assert (det._MIN_LONG_BODY_PCT, det._MAX_STAR_BODY_RATIO) == (0.40, 0.30)
    tree = trader_terms.firm_tree(t)
    star = [bar(12, 12.1, 9.9, 10), bar(9.6, 9.8, 9.3, 9.5), bar(9.6, 11.6, 9.5, 11.5)]
    big_star = [bar(12, 12.1, 9.9, 10), bar(9.9, 9.95, 8.0, 8.2), bar(8.3, 11.6, 8.2, 11.5)]   # the sweep's would fire
    short_first = [bar(10.3, 12, 9.9, 10), bar(9.55, 9.8, 9.3, 9.5), bar(9.6, 11.6, 9.5, 11.5)]   # only bar 1 fails
    assert fires(tree, star)[-1] is True
    assert fires(tree, big_star)[-1] is False and fires(tree, short_first)[-1] is False


def test_THE_FIX_the_morning_star_without_a_gap_fires_as_the_house_detector_finds_it():
    """(review of #3712, LOW) The house detector GRADES the star's gap below the first body and never requires it, so the
    marker does not either: on each set of bars the tree fires exactly when the detector's own extraction finds one."""
    from api.services.pattern_engine.detectors.candlestick import morning_star as det
    tree = trader_terms.firm_tree(trader_terms.term("morning_star"))
    no_gap = [bar(12, 12.1, 9.9, 10), bar(10.1, 10.4, 9.8, 10.2), bar(10.0, 11.6, 9.9, 11.5)]   # star body above 10
    sets = {"no-gap": no_gap,
            "star": [bar(12, 12.1, 9.9, 10), bar(9.6, 9.8, 9.3, 9.5), bar(9.6, 11.6, 9.5, 11.5)],
            "big-star": [bar(12, 12.1, 9.9, 10), bar(9.9, 9.95, 8.0, 8.2), bar(8.3, 11.6, 8.2, 11.5)],
            "short-first": [bar(10.3, 12, 9.9, 10), bar(9.55, 9.8, 9.3, 9.5), bar(9.6, 11.6, 9.5, 11.5)]}
    for name, bars in sets.items():
        assert fires(tree, bars)[-1] is (det._try_extract(bars, 2) is not None), name
    assert det._try_extract(no_gap, 2)["gap_pct"] < 0 and fires(tree, no_gap)[-1] is True
    t = trader_terms.term("morning_star")
    assert "below the first bar's close" not in t["definition"] and "gap" in t["not_built"]


def test_CONTROL_morning_star_is_not_a_morningstar_rating_or_an_evening_star():
    assert trader_terms.found("morningstar rating") == [] and trader_terms.found("evening star") == []


# ═══ D. T028: the Cyber Cycle is a checked entry ════════════════════════════════════════════════════════════════════

def test_THE_FINDING_T028_the_cyber_cycle_is_a_checked_entry_with_the_published_coefficients():
    e = ni.entry("ehlers_cyber_cycle")
    assert e is not None and ni.passes(e)
    text = e["outputs"][0]["formula"]
    for k in ("0.931225", "1.86 * state1", "0.8649 * state2"):
        assert k in text
    got = dc.understand_turn("ehlers cyber cycle alpha .07", DAILY)
    assert [x["id"] for x in got["named"]] == ["ehlers_cyber_cycle"]


def test_THE_NOTE_T028_the_cyber_cycles_blank_bars_are_the_ones_its_note_states():
    """(review of #3712, LOW) The restart is a literal 400 bars (accum2 takes no shorter start-up rule), so a short
    history draws nothing: the entry's note says how many bars are blank, measured here on the engine's own output."""
    e = ni.entry("ehlers_cyber_cycle")
    bars = [bar(100 + i % 7, 101 + i % 7, 99 + i % 5, 100 + i % 3) for i in range(620)]
    first = {}
    for o in e["outputs"]:
        got = ast_interpret.interpret(o["tree"], bars)
        first[o["key"]] = next(i for i, x in enumerate(got) if x is not None and x == x)
    assert first == {"cycle": 404, "trigger": 405}
    note = e["evidence"]["published"]["note"]
    assert "first 404 bars have no value" in note and "trigger's first 405" in note and "short history" in note


# ═══ E. T050: a publisher's rating is not the A/D line ═══════════════════════════════════════════════════════════════

def test_THE_FINDING_T050_an_accumulation_distribution_RATING_is_not_the_ad_line_and_is_withheld():
    got = dc.understand_turn("ibd accumulation/distribution rating A to E", DAILY)
    assert "accumulation_distribution_line" not in [t.get("name") for t in got.get("terms") or []]
    assert [w["id"] for w in got.get("withheld") or []] == ["ibd_accumulation_distribution_rating"]


@pytest.mark.parametrize("words", ["accumulation/distribution grade A to E", "chaikin money flow grade",
                                   "on balance volume rating"])
def test_THE_RULE_a_rating_or_grade_after_a_library_name_is_not_the_library_indicator(words):
    got = dc.understand_turn(words, DAILY)
    assert not [t for t in got.get("terms") or [] if t.get("section") == ni.SECTION], words


@pytest.mark.parametrize("words", ["add the accumulation distribution line", "plot accumulation/distribution",
                                   "accumulation distribution line rising 3 days", "chaikin accumulation distribution"])
def test_CONTROL_the_ad_line_by_its_names_is_still_the_librarys(words):
    got = dc.understand_turn(words, DAILY)
    assert "accumulation_distribution_line" in [t.get("name") for t in got.get("terms") or []], words


# ═══ E. T011 / T050: the script lane says a proprietary name's program is an approximation ══════════════════════════

T011_REPLY = "Jurik MA (JMA). A smooth, low-lag moving average. Phase 50 is the maximum forward shift."
T050_REPLY = ("This plots UCT's accumulation/distribution grade (up-day over down-day volume over 65 sessions) as a "
              "step line scored A=5 down to E=1, in its own pane, with dotted levels for each letter.")


def test_THE_FINDING_T011_jma_on_the_script_lane_is_declared_and_its_phase_is_corrected():
    got = sjs.proprietary_problem("jurik moving average JMA length 7 phase 50", T011_REPLY)
    assert got and "approximation of Jurik Moving Average" in got and "phase / 100 + 1.5" in got


def test_THE_FINDING_T050_ibds_rating_on_the_script_lane_says_it_is_not_ibds():
    got = sjs.proprietary_problem("ibd accumulation/distribution rating A to E", T050_REPLY)
    assert got and "not IBD's own" in got


@pytest.mark.parametrize("words,reply", [
    ("jurik moving average JMA length 7 phase 50", "This is UCT's approximation of the Jurik Moving Average, not the original."),
    ("jurik moving average JMA length 7 phase 50", "An approximation of JMA; phase runs -100 to 100, its maximum is 100."),
    ("jurik moving average JMA length 7 phase 50", "This is not Jurik Research's JMA: it is a public reconstruction."),
    ("jurik moving average JMA length 7 phase 50", "Approximates JMA. Phase 50 shifts it halfway to the maximum of 100."),
    ("ibd accumulation/distribution rating A to E", "UCT's own A-E grade from up/down volume, not IBD's rating."),
    ("ibd accumulation/distribution rating A to E", "It is not the IBD rating; IBD's formula is proprietary."),
    ("ibd accumulation/distribution rating A to E", "This approximates the IBD rating with UCT's grade."),
    ("plot a 20 ema", "A 20-bar EMA."),
    ("add the accumulation distribution line", "Chaikin's A/D line."),
])
def test_CONTROL_and_PROBE_a_declared_approximation_or_a_public_name_passes(words, reply):
    assert sjs.proprietary_problem(words, reply) is None


@pytest.mark.parametrize("reply", [
    "UCT's approximation of JMA. Phase 50, length 7; the lookback is a maximum of 50 bars.",
    "UCT's approximation of JMA: phase set to 50, with a maximum of 50 bars of warm-up.",
    "UCT's approximation of JMA. Its length has a maximum of 50 here.",
], ids=["max-50-bars", "phase-then-max-bars", "length-max"])
def test_THE_FIX_a_maximum_of_50_that_is_not_the_phase_is_not_called_wrong(reply):
    """(review of #3712, LOW) "a maximum of 50 bars" is not JMA's phase: only a phase whose maximum is 50 is wrong."""
    assert sjs.proprietary_problem("jurik moving average JMA length 7 phase 50", reply) is None


@pytest.mark.parametrize("reply", [
    "UCT's approximation of JMA. The maximum phase is 50.",
    "UCT's approximation of JMA. Its phase has a maximum of 50.",
    "UCT's approximation of JMA. Phase 50 is the maximum forward shift.",
], ids=["maximum-phase", "phase-maximum-of", "the-sweeps"])
def test_THE_RULE_a_phase_whose_maximum_is_50_is_still_corrected(reply):
    got = sjs.proprietary_problem("jurik moving average JMA length 7 phase 50", reply)
    assert got and "phase / 100 + 1.5" in got


# ═══ the gates say what happened ═════════════════════════════════════════════════════════════════════════════════════

def test_every_new_gate_has_its_own_sentence():
    gates = [shapes.NEVER_TOGETHER_GATE, shapes.HIGHER_TF_BARS_GATE, shapes.OWN_COUNT_FLOOR_GATE, shapes.READ_NAME_GATE,
             door_readings.GATE]
    said = [dc.REFUSALS[g] for g in gates]
    assert len(set(said)) == len(said) and not set(said) & {v for k, v in dc.REFUSALS.items() if k not in gates}


# ═══ the wiring: each gate is reached from its lane ══════════════════════════════════════════════════════════════════

def test_AT_THE_DOOR_T071_the_weekly_rise_is_repaired_into_the_weeks_inside_the_read(conv, clean_env, model):
    wrong = patch(create([{"key": "rising2", "label": "Rising 2 weeks", "tree": T071}], placement="pane"))
    right = patch(create([{"key": "rising2", "label": "Rising 2 weeks", "tree": RIGHT}], placement="pane"))
    client = model([emits(wrong), emits(right)])
    r = conv.converse("weekly macd histogram rising 2 weeks in a row", user_id="u1", view=empty_view(0), chart=DAILY,
                      accepts=["note.by"])
    assert r["ok"] is True and len(client.calls) == 2, (r.get("gate"), r.get("diagnostic"))
    assert "tf(x[1], W)" in str(client.calls[1]["messages"])


@pytest.fixture
def js_model(monkeypatch):
    from types import SimpleNamespace
    from api.services import definition_concierge as dcc
    from api.services.catalyst import cost_guard
    seen = {"messages": [], "answers": []}

    def fake(messages):
        seen["messages"].append(messages)
        block = SimpleNamespace(type="tool_use", name=sjs.TOOL_NAME, input=seen["answers"].pop(0), id="toolu_1")
        return SimpleNamespace(content=[block], usage=SimpleNamespace(
            input_tokens=10, output_tokens=20, cache_read_input_tokens=0, cache_creation_input_tokens=0)), 10, 20
    monkeypatch.setattr(sjs, "_call_model", fake)
    monkeypatch.setattr(cost_guard, "may_member_spend", lambda d: True)
    monkeypatch.setattr(cost_guard, "record", lambda *a, **k: 0.001)
    monkeypatch.setattr(dcc, "spend_for", lambda u, d: 0.0)
    monkeypatch.setattr(dcc, "_record_spend", lambda *a, **k: None)
    monkeypatch.setattr(dcc, "forced_tool_choice_unsupported", lambda: False)
    return seen


JMA_SOURCE = ("indicator({ name: 'JMA', outputs: { a: {} }, compute(bar) { return { a: bar.close } } })")


def test_AT_THE_SCRIPT_LANE_T011_an_undeclared_jma_is_sent_back_once_and_the_declared_one_answers(js_model):
    js_model["answers"] += [{"disposition": "script", "name": "Jurik MA (JMA)", "source": JMA_SOURCE, "reply": T011_REPLY,
                             "not_built": []},
                            {"disposition": "script", "name": "JMA approximation", "source": JMA_SOURCE,
                             "reply": "UCT's approximation of the Jurik Moving Average, not the original.",
                             "not_built": []}]
    r = sjs.js_turn("jurik moving average JMA length 7 phase 50", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[],
                    revision=0, contract_id="uct.authoring.patch/1")
    assert r["ok"] and len(js_model["messages"]) == 2 and "not the original" in r["reply"]
    assert "[js:proprietary]" in str(js_model["messages"][1][-1])

"""(2026-12-16, prompt diet) The JavaScript lane's niche build rules reach only the asks that name them.

Every rule added to the writer's text cost quality on every idea, so the rules about one indicator or one kind of build
are gated by the conversation's own words (`door_build_rules.JS_GATES`). What these tests hold:
  * nothing is lost: every rule the lane read before is core, gated or (by name) retired;
  * a missed trigger cannot happen silently for a caller that names nothing: None opens every gate;
  * the gates read the member's words and the program, never UCT's own notes or the retrieved programs;
  * `DOOR_RULE_GATE=off` is the text as it was.
"""
import pytest

from api.services import door_build_rules as rules
from api.services import script_js_conversation as js


@pytest.fixture(autouse=True)
def _an_80_character_button(monkeypatch):
    """(2026-12-31) a button holds 140 characters now; WHERE a longer choice is cut is the same rule at any length, and
    these asks were measured at 80."""
    monkeypatch.setattr(js.dconv, "CHOICE_MAX_CHARS", 80)


def _lines(text):
    return {ln[2:] for ln in text.split("\n") if ln.startswith("- ")}


def test_every_rule_is_core_gated_or_retired(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    before = _lines(rules.text("js"))
    core, gated = _lines(rules.js_core_text()), _lines(rules.js_gated_text(None))
    assert core | gated | set(rules.JS_RETIRED) == before
    assert not core & gated and not (core | gated) & set(rules.JS_RETIRED)
    assert len(gated) == len(rules.JS_GATES) >= 20


def test_the_gate_off_is_the_text_as_it_was(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "off")
    blocks = js.system_blocks("a klinger oscillator with a trailing stop")
    assert len(blocks) == 1 and rules.text("js") in blocks[0]["text"]


def test_an_ask_that_names_nothing_reads_the_core_only(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    blocks = js.system_blocks("plot a 20 ema")
    assert len(blocks) == 1 and blocks[0].get("cache_control")
    assert rules.PARABOLIC_SAR_RULE not in blocks[0]["text"] and rules.SEQUENCE_RULE not in blocks[0]["text"]
    assert rules.EDIT_SCOPE_RULE in blocks[0]["text"]


@pytest.mark.parametrize("named, rule", [
    ("Klinger volume oscillator with its signal", "KLINGER_RULE"),
    ("mark the low of day on a 5 minute chart", "SESSION_SETTING_RULE"),
    ("first an oversold reading, then a reclaim of the 21 ema", "SEQUENCE_RULE"),
    ("a table of the win rate after each signal", "MARKS_AND_STATS_RULE"),
    ("draw supply and demand zones", "ZONE_BASE_RULE"),
    ("// standard error bands\nconst k = 2", "STANDARD_ERROR_RULE"),          # an edit: the program names it
    ("make the number of swings a setting", "EDIT_LEAVES_RULE"),              # (2026-12-17) K010, K030
    ("only show the changes of character", "EDIT_LEAVES_RULE"),               # K008
    ("let me pick the colours", "EDIT_LEAVES_RULE"),
    # (2026-12-20, P5564 long_conversation-D005 / P5564n capability-N041) one-bar events worded without "new" or "mark every"
    ("add a marker when OBV makes a 60 day high", "BAR_EVENT_RULE"),
    ("plus a separate mark for days that trade over 9 million shares", "BAR_EVENT_RULE"),
    # (2027-01-01, arm F1)
    ("lose VWAP", "EDIT_LEAVES_RULE"),
    ("net advancers with their average", "SIGNED_COLUMNS_RULE"),
    ("average range of the London hours", "MARKET_HOURS_RULE"),
    ("volume against its average for the same time", "TIME_SLOT_RULE"),
    ("write it in Pine and JavaScript", "SEVERAL_LANGUAGES_RULE"),
    ("the 3.100 one", "NICKNAME_RULE"),
    ("alert me when the ratio goes over 3", "ALERT_LEVEL_RULE"),
    ("average of new highs over ten days", "MISSING_DAY_RULE"),
    # (2027-01-01, arm J60)
    ("the biggest volume of the year", "STATED_EXTREME_RULE"),
    ("flag the ones deeper than 30%", "OWN_MEASURE_RULE"),
    ("colour the candles by stage 2 and stage 4", "STAGE_RULE"),
    ("draw the fib levels of the last swing", "LEVEL_SET_RULE"),
    ("arrows when it pulls back to the breakout", "RETEST_RULE"),
    ("levels of the prior two sessions", "HOW_MANY_RULE"),
])
def test_a_named_rule_is_handed_over_uncached(monkeypatch, named, rule):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    blocks = js.system_blocks(named)
    assert len(blocks) == 2 and "cache_control" not in blocks[1]
    assert getattr(rules, rule) in blocks[1]["text"] and getattr(rules, rule) not in blocks[0]["text"]
    assert blocks[0]["text"] == js.system_blocks("plot a 20 ema")[0]["text"]      # the cached block never moves


def test_nothing_named_opens_every_gate(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    blocks = js.system_blocks(None)
    assert len(blocks) == 2 and all(r in blocks[1]["text"] for r, _ in rules.JS_GATES)


def test_the_gates_read_the_conversation_and_not_ucts_own_notes():
    named = js.named_text("plot a 20 ema", turns=[{"role": "member", "text": "make it an ichimoku cloud"}],
                          prior={"name": "Trail", "source": "bar.ta.sar(0.02, 0.02, 0.2)"},
                          refused={"errors": ["klinger is not defined"], "source": "x"})
    assert all(w in named for w in ("20 ema", "ichimoku", "bar.ta.sar", "klinger"))
    assert js.named_text("recreate this", picture={"data": "..."}) is None       # a picture can show anything
    js._messages("plot a 20 ema", None, None)
    assert js._NAMED.get() == js.named_text("plot a 20 ema")
    assert len(js.system_blocks(js._NAMED.get())) == 1                           # the examples' words open no gate


# ── (2026-12-16) tools on demand: a specialised helper is told only to the ask that names it ─────────────────────────
PLAIN = "plot a 20 ema"


def test_a_plain_ask_reads_no_gated_tool_and_the_table_lists_none(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    doc = js._helper_doc()
    table = js.helper_table()
    assert len(doc["gated"]) >= 10
    for key in doc["gated"]:
        assert f"`{key}(" not in table and f"`bar.{key}(" not in table, key
    assert js.gated_tools(PLAIN) == [] and len(js.system_blocks(PLAIN)) == 1
    assert js.gated_tools(None) == []                                           # a tool is an offer: nothing named, none


@pytest.mark.parametrize("ask, key, shown", [
    ("backtest buying rsi dips with a stop and a target", "trade.enter", "bar.trade.enter("),
    ("mark breaks of structure and fair value gaps", "structure", "bar.ta.structure("),
    ("mark breaks of structure and fair value gaps", "fvg", "fvg("),
    ("draw supply and demand zones as boxes", "orderBlocks", "orderBlocks("),
    ("bullish and bearish order blocks", "orderBlocks", "orderBlocks("),
    ("what happens 5 days later, show the hit rate", "eventStats", "eventStats("),
    ("a regression channel, shade between the two lines", "linefill", "bar.linefill("),
    ("a polyline through the swing points", "polyline", "bar.polyline("),
    ("z-score of the close over 50 bars", "zscore", "zscore("),
    ("volume profile with the point of control and value area", "volumeProfile", "volumeProfile("),
    ("which month is best: average return of each month in a table", "seasonality", "seasonality("),
    ("mark double tops and head and shoulders when they confirm", "chartPatterns", "chartPatterns("),
    ("connect the last two pivot highs and the last two pivot lows with trend lines", "swings", "swings("),
    ("show ascending triangles and falling wedges with the breakout marked", "chartPatterns", "chartPatterns("),
])
def test_a_named_tool_rides_beside_the_request_with_its_row_and_one_program(monkeypatch, ask, key, shown):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert key in js.gated_tools(ask)
    said = js._messages(ask, None, None)[0]["content"]
    assert js.TOOLS_HEAD in said and shown in said and said.count("```js") <= 1  # one program at most
    assert js.system_blocks(js._NAMED.get())[0]["text"] == js.system_blocks(PLAIN)[0]["text"]   # the cached text is the plain ask's
    assert all(js.TOOLS_HEAD not in b["text"] for b in js.system_blocks(js._NAMED.get()))
    from api.services import js_examples
    assert js_examples.facts(ask) == "" or js_examples.facts(ask) not in said    # never beside the hand-written programs


def test_a_plain_ask_is_told_what_it_was_told_before():
    from api.services import js_examples
    said = js._messages(PLAIN, None, None)[0]["content"]
    assert js.TOOLS_HEAD not in said and js_examples.facts(PLAIN) in said


def test_a_helper_stands_in_for_its_hand_written_recipe(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    for ask, rule, helper in (("parabolic sar dots", rules.PARABOLIC_SAR_RULE, "sar("), ("an ichimoku cloud", rules.ICHIMOKU_RULE, "ichimoku(")):
        said = js._messages(ask, None, None)[0]["content"]
        assert helper in said and all(rule not in b["text"] for b in js.system_blocks(js._NAMED.get()))
        monkeypatch.setenv(js.TOOL_GATE_ENV, "off")                              # the tool withheld: the recipe is back
        said = js._messages(ask, None, None)[0]["content"]
        assert js.TOOLS_HEAD not in said and rule in js.system_blocks(js._NAMED.get())[1]["text"]
        monkeypatch.delenv(js.TOOL_GATE_ENV)


def test_every_gate_names_a_real_helper_a_rule_and_an_exemplar():
    import json
    import re
    from api.services import js_examples
    doc = js._helper_doc()
    keys = {k for k, _ in js._helper_rows(doc)}
    progs = {p["id"]: p["source"] for p in json.loads(js_examples.EXEMPLARS.read_text(encoding="utf-8"))["programs"]}
    for key, gate in doc["gated"].items():
        # (2026-12-16) a `guide` names no helper of its own: it is the worked way to combine ones every ask already has
        # (a ranked table is bar.symbol + bar.table), so it must NOT share a helper's key (that would gate the helper)
        assert (key not in keys and gate.get("example") and gate.get("say")) if gate.get("guide") else key in keys, key
        re.compile(gate["when"])
        if gate.get("replaces"):
            assert isinstance(getattr(rules, gate["replaces"]), str)
        if gate.get("example"):
            assert gate["example"] in progs, key


@pytest.mark.parametrize("ask", [
    "plot how far the close is below its highest close ever, the drawdown, in a pane",       # no backtest in it
    "mark days that make a higher high and a lower low than the day before",                 # a bar pattern, no swing
    "colour the bar when today's low is a lower low than yesterday's",
])
def test_a_word_shared_with_a_tool_does_not_name_it(ask):
    """(2026-12-16, first 100-idea run of the gate) 'drawdown' offered the backtest tool and 'higher high' the swing
    helper, in place of the retrieved programs, to asks that were neither."""
    assert js.gated_tools(ask) == []


@pytest.mark.parametrize("long, kept", [
    ("Smart money concepts: bullish break of structure / change of character (5-bar swings), marked on the candles",
     "Smart money concepts: bullish break of structure / change of character"),
    ("Up day vs down day: teal when the close is above the previous close, red when below it",
     "Up day vs down day: teal when the close is above the previous close"),
    ("Institutional ownership as a share of the float with its quarter-over-quarter change drawn underneath it",
     "Institutional ownership as a share of the float with its quarter-over-quarter"),
])
def test_a_choice_too_long_ends_on_a_whole_clause_or_word(long, kept):
    out = js.fit_choice(long)
    assert out == kept and len(out) <= js.dconv.CHOICE_MAX_CHARS


def test_a_choice_that_fits_is_left_alone_and_one_word_is_still_bounded():
    assert js.fit_choice("  Anchored VWAP from the 52-week low,  plus a 21-day EMA ") == "Anchored VWAP from the 52-week low, plus a 21-day EMA"
    assert len(js.fit_choice("x" * 200)) == js.dconv.CHOICE_MAX_CHARS


def test_the_question_a_member_sees_carries_no_cut_word():
    answer = {"questions": [{"id": "which", "text": "Which reading should I draw?", "choices": [
        "Smart money concepts: bullish break of structure / change of character (5-bar swings), marked on the candles",
        "Accumulation days: an up close on volume at least 1.5x its 50-day average"]}]}
    out = js.clarify_answer(answer, "Which one?", "c", 0)
    assert out is not None
    assert out["envelope"]["questions"][0]["choices"] == [
        "Smart money concepts: bullish break of structure / change of character",
        "Accumulation days: an up close on volume at least 1.5x its 50-day average"]


def test_an_emptiness_guard_beside_a_removal_is_not_a_cap_of_zero_drawings():
    """(2026-12-16, capability K022) `while (lb.length > keep - 1 && lb.length > 0) bar.remove(lb.shift())`: the reply was
    given "It keeps only the newest 0 drawings on the chart"."""
    src = ("indicator({ inputs: { keep: { type: 'int', default: 50 } }, outputs: {}, compute(bar) { const I = bar.input, st = bar.state\n"
           "  while (st.lb.length > I.keep - 1 && st.lb.length > 0) bar.remove(st.lb.shift())\n  return {} } })")
    assert js.drawing_cap_of(src) is None
    assert js.with_drawing_cap_note("Fifty swings.", src) == "Fifty swings."
    capped = "indicator({ outputs: {}, compute(bar) { const s = bar.state; if (s.labels.length > 30) bar.remove(s.labels.shift()); return {} } })"
    assert js.drawing_cap_of(capped) == (30, "labels")                    # control: a real cap is still read


@pytest.mark.parametrize("ask,told", [
    ("Keltner channel with ATR bands", False), ("donchian channels 20", False),
    ("a regression channel with a fill", True), ("keltner channel and a trend line", True)])
def test_a_tools_unless_words_are_taken_out_before_its_trigger_is_read(ask, told):
    """(2026-12-16) "keltner channel" is no line fill. Said with an `unless` field, never a lookbehind: this JSON ships in
    the app bundle, where a string-built lookbehind is pinned (`agentNoLookbehindStrings.test.js`)."""
    assert ("linefill" in js.gated_tools(ask)) is told
    assert not any("(?<" in str(g.get("when")) + str(g.get("unless") or "") for g in js._helper_doc()["gated"].values())


@pytest.mark.parametrize("ask", [
    "connect the last two pivot highs and lows with trend lines and fill between them like a wedge",   # a drawing, no detection
    "a triangle marker under every bar that closes above its 20-day high",
    "candlestick patterns: mark hammers and engulfing candles",
])
def test_a_shape_word_alone_does_not_name_the_chart_pattern_helper(ask):
    """(2026-12-16) 'wedge' and 'triangle' are also a way to draw and a marker's shape, and 'pattern' is a candle's."""
    assert "chartPatterns" not in js.gated_tools(ask)


@pytest.mark.parametrize("ask", [
    "daily pivot points with R1 R2 S1 S2 as lines",
    "camarilla pivots for the session",
])
def test_floor_trader_pivots_are_not_swing_pivots(ask):
    """(2026-12-16, capability K021: a hand-written pivot scan passed the wrong sign and drew the lower line through the
    highs) 'pivot highs / lows' now name the swing helper; the price levels called pivot points are another tool."""
    assert "swings" not in js.gated_tools(ask)


@pytest.mark.parametrize("ask", [
    "rank the sector ETFs XLK XLF XLE by 3-month return in a table",
    "a table of AAPL, MSFT, NVDA and GOOGL sorted by performance this year",
    "which of these tickers is strongest: AMD, NVDA, AVGO",
])
def test_a_ranked_table_over_symbols_brings_its_worked_example(ask):
    """(2026-12-16, roadmap phase 3 item 7) reading several symbols and ranking them had no worked example: the one
    way that works (read every symbol on every bar, sort on the last) rides with the ask."""
    assert "rank" in js.gated_tools(ask)
    text, _ = js.gated_tools_text(ask)
    assert "bar.symbol(s, 'close')" in text and "symbols: [" in text


@pytest.mark.parametrize("ask", [
    "plot the RS rank of this stock in a pane",
    "IV rank and percentile rank of the close over 252 bars",
    "a 20-day moving average",
])
def test_a_rank_of_one_series_is_not_a_ranked_table(ask):
    assert "rank" not in js.gated_tools(ask)


# ⭐⭐ (2026-12-17) the edit rule's trigger is phrases a working program does not hold: the gate reads the program too
@pytest.mark.parametrize("named", [
    "plot a 20 ema",
    "indicator({ inputs: { len: { type: 'int', default: 20, label: 'Length' } }, outputs: { a: { type: 'line', hidden: true } },\n"
    "  compute(bar) { const settings = bar.input; return { a: bar.ta.ema('close', settings.len) } } })",
    "show me RSI with a signal line",
])
def test_the_edit_rule_does_not_ride_with_an_ask_that_words_no_setting_or_removal(monkeypatch, named):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert rules.EDIT_LEAVES_RULE not in "".join(b["text"] for b in js.system_blocks(named))


# ⭐⭐ (2026-12-17, dev sets K and J) what one bar does is its own event, and a mark can be checked on the chart
@pytest.mark.parametrize("named", [
    "Mark a bar when price taps into an open bullish imbalance and closes back above it",
    "When volume is more than 3 times its 50-day average on an up day, what happens 5 and 10 days later?",
    "put a dot on the price chart when that line makes a new 50-day high",
    "Show bullish and bearish engulfing candles with arrows",
    "Table of how often the stock is higher 3 days after an inside day",
])
def test_an_ask_about_what_one_bar_does_reads_the_bar_event_rule(monkeypatch, named):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert rules.BAR_EVENT_RULE in "".join(b["text"] for b in js.system_blocks(named))


@pytest.mark.parametrize("named", [
    "plot a 20 ema",
    "shade the background while price is above the 200 day average",
    "RSI with overbought and oversold levels",
    "indicator({ outputs: { a: { type: 'line' } }, compute(bar) { const gap = bar.open - bar.close; return { a: gap } } })",
])
def test_the_bar_event_rule_does_not_ride_with_a_state_or_a_plain_line(monkeypatch, named):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    assert rules.BAR_EVENT_RULE not in "".join(b["text"] for b in js.system_blocks(named))


def test_the_bar_event_rule_is_never_in_the_text_every_ask_reads():
    assert rules.BAR_EVENT_RULE not in rules.js_core_text()
    assert rules.BAR_EVENT_RULE in rules.js_gated_text(None)


def test_a_backtest_is_told_to_draw_what_it_trades_on_and_no_unasked_equity_curve(monkeypatch):
    monkeypatch.setenv(rules.RULE_GATE_ENV, "on")
    said = js.gated_tools_text("backtest buying the 10 EMA cross above the 30 EMA")[0]
    assert "Draw what the entries and exits are read from" in said
    assert "equity curve only when the member asks for one" in said


def test_THE_FINDING_a_guard_that_replaces_the_newest_point_is_not_a_cap_of_two():
    """(2026-12-19, capability K022 on master 1137c895c6) `if (P.length >= 2) bar.remove('zl' + last[0]); P.pop()` drops
    the NEWEST label when a swing extends; the reply was told "It keeps only the newest 2 drawings" under 49 labels."""
    src = ("indicator({ inputs: { keep: { type: 'int', default: 50 } }, outputs: {}, compute(bar) { const I = bar.input, P = bar.state.pts\n"
           "  if (last && last[2] === z.isHigh) { if (P.length >= 2) bar.remove('zl' + last[0]); P.pop() }\n"
           "  P.push([z.index, z.price, z.isHigh])\n"
           "  if (P.length > I.keep) { P.shift(); bar.remove('zl' + P[0][0]) }\n  return {} } })")
    assert js.drawing_cap_of(src) is None
    assert js.with_drawing_cap_note("Built.", src) == "Built."


def test_CONTROL_a_literal_cap_in_a_block_or_a_statement_is_still_read():
    block = "indicator({ outputs: {}, compute(bar) { const s = bar.state; while (s.ids.length > 40) { const old = s.ids.shift(); bar.remove(old) } return {} } })"
    assert js.drawing_cap_of(block) == (40, "drawings")
    spliced = "indicator({ outputs: {}, compute(bar) { const s = bar.state; if (s.boxes.length >= 12) bar.remove(s.boxes.splice(0, 1)[0]); return {} } })"
    assert js.drawing_cap_of(spliced) == (12, "boxes")


def test_THE_FINDING_a_cut_choice_never_ends_on_a_word_that_only_leads_on():
    """(2026-12-19, dev ask M026: the button read "... whether the close was above or below the")"""
    long = "Up/down volume: bars coloured by whether the close was above or below the previous session's close"
    assert js.fit_choice(long) == "Up/down volume: bars coloured by whether the close was above or below"
    assert js.fit_choice("Dollar volume, shown as 1.2B, with a 50-day average line drawn over the bars in the pane of its own") \
        .split()[-1].lower() not in ("the", "of", "in", "a", "with")


def test_CONTROL_a_choice_that_fits_keeps_its_last_word_and_a_cut_keeps_most_of_the_choice():
    assert js.fit_choice("Mark where it closes above the") == "Mark where it closes above the"
    assert len(js.fit_choice("word " * 40)) >= js.dconv.CHOICE_MAX_CHARS // 2



# ── (2026-12-19, dev ask M033) an edit that names no colour keeps the colour settings the member has ──────────────────
_TREND_BEFORE = """indicator({
  name: 'EMA trend candles',
  inputs: {
    len: { type: 'int', default: 21, label: 'EMA length' },
    slope: { type: 'int', default: 1, label: 'Slope lookback (bars)' },
    upCol: { type: 'color', default: '#2962ff', label: 'Uptrend colour' },
    dnCol: { type: 'color', default: '#ff1744', label: 'Downtrend colour' },
    nCol: { type: 'color', default: '#9598a1', label: 'Grey (otherwise) colour' },
  },
  outputs: { up: { type: 'barcolor', label: 'Up' } },
  compute(bar) { return { up: bar.input.upCol } },
})"""
_TREND_AFTER = """indicator({
  name: 'Trend candles (EMA)',
  inputs: {
    len:     { type: 'int', default: 21, label: 'EMA length' },
    slope:   { type: 'int', default: 3, label: 'Slope lookback (bars)' },
    upCol:   { type: 'color', default: '#2962ff', label: 'Uptrend colour' },
    downCol: { type: 'color', default: '#ef5350', label: 'Downtrend colour' },
    flatCol: { type: 'color', default: '#787b86', label: 'Neutral colour' },
  },
  outputs: { trend: { type: 'barcolor', label: 'Trend candles' } },
  compute(bar) { return { trend: bar.input.upCol } },
})"""


def test_an_edit_that_names_no_colour_keeps_the_members_colour_settings():
    from api.services.script_js_conversation import kept_colour_settings
    out = kept_colour_settings(_TREND_BEFORE, _TREND_AFTER, "make rising mean higher than 3 days ago")
    assert "downCol: { type: 'color', default: '#ff1744'" in out      # found by its label: the key was renamed
    assert "#ef5350" not in out
    assert "flatCol: { type: 'color', default: '#787b86'" in out      # a setting the working script did not have
    assert "slope:   { type: 'int', default: 3" in out                 # the asked change stands
    assert out.replace("#ff1744", "#ef5350") == _TREND_AFTER           # nothing else moved


_TT = """indicator({ name: 'Template', pane: 'price', inputs: { passCol: { type: 'color', default: '%s', label: '%s' } },
  outputs: { %s }, compute(bar) { return { tt: bar.close > bar.open ? { value: 1, color: bar.input.passCol } : null } } })"""
_SHADED = _TT % ("#22c55e2E", "Shade colour", "tt: { type: 'background', label: 'All rules pass' }")
_MARK = "tt: { type: 'marker', label: 'First day', char: 'TT', barColor: true }"


def test_a_mark_is_never_printed_in_a_shadings_colour():
    """(2027-01-01, edit_followup-009) a shade turned into a label came out 18% visible."""
    from api.services.script_js_conversation import kept_colour_settings, solid_marks
    solid, faint = _TT % ("#22c55e", "Label colour", _MARK), _TT % ("#22c55e2E", "Label colour", _MARK)
    words = "put the letters TT there instead"
    assert kept_colour_settings(_SHADED, solid, words) == solid                 # the member's green, at the label's own strength
    assert solid_marks(faint) == solid
    assert "#ff0000'" in kept_colour_settings(_SHADED.replace("#22c55e2E", "#ff00002E"), solid, words)        # their hue is kept
    for kept in (_SHADED, faint.replace(_MARK, _MARK + ", l: { type: 'line' }"), faint.replace("bar.close >", "bar.box('a') && bar.close >"),
                 _TT % ("#22c55ecc", "Label colour", _MARK)):
        assert solid_marks(kept) == kept                                         # CONTROL: something there may be faint on purpose


def test_an_edit_that_empties_a_pane_closes_it_up():
    """(2027-01-01, multi_part-006) "only show the ratio" left an empty pane above it."""
    from api.services.script_js_conversation import panes_closed_up
    prog = """indicator({ name: 'R', pane: 'own', outputs: { ratio: { type: 'histogram', label: 'R', pane: 'own2' },
      guide: { type: 'hline', price: 1, pane: 'own2' }%s }, compute(bar) { return { ratio: 1, guide: null } } })"""
    got = panes_closed_up(prog % "")
    assert got.count("pane: 'own'") == 3 and "own2" not in got
    three = panes_closed_up(prog % ", z: { type: 'line', label: 'Z', pane: 'own3' }")
    assert "label: 'R', pane: 'own'" in three and "label: 'Z', pane: 'own2'" in three
    assert panes_closed_up(prog % ", v: { type: 'value', label: 'V' }").count("pane: 'own'") == 3        # a legend figure draws nothing
    for kept in (prog % ", a: { type: 'line', label: 'A' }",                                            # CONTROL: the own pane holds a line
                 (prog % "").replace("pane: 'own', outputs", "pane: 'price', outputs"),
                 (prog % "").replace("return {", "bar.label('a', 1, 1, 'x'); return {")):
        assert panes_closed_up(kept) == kept


def test_a_base_measure_of_the_programs_own_is_not_the_pattern_detectors():
    from api.services.script_js_conversation import gated_tools
    on_screen = "indicator({ name: 'Base depth', pane: 'own', outputs: { d: { type: 'line' } } })"
    assert "bases" in gated_tools("flag bases deeper than 33%")
    assert "bases" not in gated_tools("flag bases deeper than 33%\n" + on_screen)
    assert "bases" in gated_tools("flag bases deeper than 33%\n" + on_screen + " const r = bar.ta.bases({})")     # CONTROL: it detects them
    assert "bases" in gated_tools("mark the current base\n" + on_screen.replace("Base depth", "RSI"))


def test_a_threshold_is_seen_on_the_columns_it_cuts():
    """(2027-01-01, volatility_regime-007) a grey dashed 0.7 line over grey columns was there and could not be seen."""
    from api.services.script_js_conversation import guides_over_columns
    lost = ("indicator({ name: 'R', pane: 'own', outputs: { r: { type: 'histogram', color: '#9ca3af' }, "
            "t: { type: 'hline', price: 'level', color: '#787b86', style: 'dashed' } }, compute(bar) { return { r: 1 } } })")
    seen = lost.replace("#787b86", "#facc15")
    assert guides_over_columns(lost) == seen and guides_over_columns(seen) == seen
    amber = lost.replace("#9ca3af", "#eab308").replace("#787b86", "#d9a520")                       # yellow columns: not a yellow line
    assert "#f8fafc" in guides_over_columns(amber)
    for kept in (lost.replace("price: 'level'", "price: 0"), lost.replace("'histogram'", "'line'"), lost.replace("#9ca3af", "#ef5350"),
                 lost.replace("type: 'hline'", "type: 'hline', pane: 'own2'"), "not a program", None):
        assert guides_over_columns(kept) == kept


def test_rules_kept_in_a_list_are_never_counted_as_the_ands_beside_them():
    """(2027-01-01, edit_followup-009) "the first day all seven rules pass" was cut from the reply of a program that lists seven."""
    from api.services.script_js_conversation import reply_fidelity_problems
    listed = """indicator({ name: 'T', pane: 'price', outputs: { v: { type: 'value', label: 'Passed' } }, compute(bar) {
      const rules = [ bar.close > bar.open && bar.close > 5, bar.high > 9, bar.low > 1 ]
      if (rules.every(Boolean)) bar.label('a', bar.index, bar.low, 'TT', {}); return { v: 1 } } })"""
    said = "A label sits under the first day all three rules pass."
    assert reply_fidelity_problems(said, listed) == []
    # CONTROL: a plain chain of two is still not three
    chain = listed.replace("rules.every(Boolean)", "bar.close > bar.open && bar.high > 9").replace("const rules = [ bar.close > bar.open && bar.close > 5, bar.high > 9, bar.low > 1 ]", "")
    assert reply_fidelity_problems(said, chain)[0]["why"] == "requires 2 conditions together, not 3"


def test_a_list_in_a_reply_is_said_as_a_sentence():
    from api.services.reply_voice import list_said
    assert list_said("Shaded when both hold:\n- close above the 50\n- volume over 2x.\nEach bar is judged on its close.") == (
        "Shaded when both hold: close above the 50; volume over 2x.\nEach bar is judged on its close.")
    assert list_said("1. First\n2. Second") == "First; Second."
    for kept in ("One line - with a dash.", "Two lines.\nNo list.", "", None):
        assert list_said(kept) == kept


def test_an_edit_about_the_look_is_left_as_written():
    from api.services.script_js_conversation import kept_colour_settings
    for words in ("make the downtrend candles orange", "use a softer colour for the downtrend",
                  "make the down candles stand out more", "use #ef5350 for down"):
        assert kept_colour_settings(_TREND_BEFORE, _TREND_AFTER, words) == _TREND_AFTER, words
    assert kept_colour_settings(None, _TREND_AFTER, "anything") == _TREND_AFTER
    assert kept_colour_settings(_TREND_BEFORE, _TREND_BEFORE, "change the lookback to 5") == _TREND_BEFORE


@pytest.mark.parametrize("long, was, kept", [
    # the cut took the noun ("high") and left the words that only describe it
    ("RS new high: a dot under each bar where the stock's ratio to SPY is at a 50-day high",
     "ratio to SPY is at a 50-day", "RS new high: a dot under each bar where the stock's ratio to SPY"),
    # the cut ran two words into the next clause
    ("Pullback buy: an arrow under the bar where price tags the 50-day while volume contracts below its 20-day average",
     "price tags the 50-day while volume", "Pullback buy: an arrow under the bar where price tags"),
])
def test_THE_FINDING_a_cut_choice_never_ends_mid_phrase(long, was, kept):
    """(2026-12-19, dev asks M020, L010: the buttons read "... ratio to SPY is at a 50-day" and "... price tags the
    50-day while volume")"""
    limit = js.dconv.CHOICE_MAX_CHARS
    head = long[:limit + 1]
    assert head[:head.rfind(" ")].endswith(was)            # the fixture IS the finding: a whole-word cut ends there
    out = js.fit_choice(long)
    assert out == kept and limit // 2 <= len(out) <= limit and long.startswith(out)


def test_CONTROL_a_choice_that_fits_keeps_its_number_unit_and_its_next_clause():
    for fits in ("Mark where the ratio to SPY is at a 50-day", "Price tags the 50-day while volume",
                 "Colour by the previous session's", "RSI above 70 or below 30"):
        assert js.fit_choice(fits) == fits


def test_CONTROL_with_no_clause_to_stop_at_the_cut_is_a_whole_word_with_no_open_tail():
    long = "Mark each bar where the close is higher than the highest high of the previous twenty sessions on rising volume"
    assert js.fit_choice(long) == "Mark each bar where the close is higher than the highest high"
    # a number after a comparison is a VALUE and two sides joined by "or" are one phrase: neither is cut away
    assert js.fit_choice("Momentum oscillator showing readings with RSI above 70 or below 30 highlighted in a pane of its own") \
        == "Momentum oscillator showing readings with RSI above 70 or below 30 highlighted"
    # and the floor holds: nothing is stripped below half the limit, and a choice is never empty
    assert js.fit_choice("the " * 40) and len(js.fit_choice("a 50-day " * 20)) >= js.dconv.CHOICE_MAX_CHARS // 2
    assert js.fit_choice("50-day " * 3, limit=8) and js.fit_choice("x" * 9, limit=1) == "x"


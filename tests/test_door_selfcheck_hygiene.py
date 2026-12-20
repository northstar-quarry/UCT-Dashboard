"""⭐⭐ (2026-12-13, Create Indicator failure study) THE SELF-CHECK FAILS EMPTY WORK, AND THE REPLY SAYS ONLY WHAT IS DRAWN.

Fix 1: a JavaScript build that painted an EMPTY pane passed the self-check (`door_self_verify`), and an earnings-reset state
machine whose state sat on one value across every bar passed too. Each case below is a finding now, so the turn's one
repair (`script_js_conversation`, `verify_repaired`) runs. Each rail has a quiet twin: a build that draws is never called
empty.

Fix 3: the reply's own hygiene (`reply_hygiene`): the contrast check's words never reach a member, a drawn thing the reply
names must be in the build's declaration, a part left out is listed, and a bulleted list is never cut mid-way."""
from __future__ import annotations

import datetime as dt
import math

import pytest

from api.services import door_self_verify as dsv
from api.services import script_server_lane as ssl

N = 260


def _bars(n=N):
    out = []
    d0 = dt.date(2025, 1, 2)
    for i in range(n):
        c = 100 + 10 * math.sin(i / 9.0) + i * 0.05
        d = d0 + dt.timedelta(days=i)
        out.append({"t": d.year * 10000 + d.month * 100 + d.day, "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 1e6})
    return out


BARS = _bars()
NO = dsv.Intent()
EVENTS = dsv.Intent(events=True)
STATES = dsv.Intent(states=True)
CHART = {"sym": "AAPL", "tf": "D"}


def codes(found):
    return [f.code for f in found]


# ------------------------------------------------------------------------------------------- fix 1: the checks alone

def test_an_empty_pane_is_a_finding_whatever_its_outputs_are():
    meta = {"pane": "own", "outputs": {"up": {"type": "arrow"}, "c": {"type": "candles"}, "g": {"type": "hline"}}}
    found = dsv.check_pane_empty(meta, {"up": [None] * N, "c": [None] * N}, {"count": 0})
    assert codes(found) == ["pane-empty"]
    assert dsv.member_safe(dsv.member_sentence(found[0]))


def test_a_pane_that_shows_anything_is_not_empty():
    meta = {"pane": "own", "outputs": {"up": {"type": "arrow"}, "a": {"type": "line"}}}
    assert dsv.check_pane_empty(meta, {"up": [None] * N, "a": [1.0] + [None] * (N - 1)}, {"count": 0}) == []
    assert dsv.check_pane_empty(meta, {"up": [0.0] * (N - 1) + [2.0], "a": [None] * N}, {"count": 0}) == []
    # a drawing left on the chart shows the build
    assert dsv.check_pane_empty(meta, {"up": [None] * N, "a": [None] * N}, {"count": 3}) == []
    # a run that said nothing about drawings: nothing known, nothing said
    assert dsv.check_pane_empty(meta, {"up": [None] * N, "a": [None] * N}, None) == []


def test_a_js_program_whose_drawing_calls_leave_nothing_is_a_finding():
    src = "indicator({ compute(bar) { if (bar.close < 0) bar.label({ id: 'x' }); return {} } })"
    assert dsv.js_drawing_families(src) == ["label"]
    assert codes(dsv.check_js_drawings(src, {"count": 0})) == ["drawings-none"]
    assert dsv.check_js_drawings(src, {"count": 1}) == []
    assert dsv.check_js_drawings("// bar.label(\nindicator({})", {"count": 0}) == []


def test_a_state_step_that_never_changes_under_a_state_ask_is_flat():
    meta = {"pane": "own", "outputs": {"s": {"type": "step", "label": "Earnings state"}}}
    assert codes(dsv.check_plots(meta, {"s": [0.0] * N}, STATES)) == ["plots-flat"]
    assert dsv.check_plots(meta, {"s": [0.0] * N}, NO) == []                    # no state asked: a step's own business
    assert dsv.check_plots(meta, {"s": [float(i // 50) for i in range(N)]}, STATES) == []


def test_a_held_price_step_is_still_excused():
    meta = {"pane": "price", "outputs": {"s": {"type": "step", "label": "Stop"}}}
    assert dsv.run_checks(meta, {"s": [101.0] * N}, BARS, EVENTS) == []


def test_an_arrow_that_never_fires_is_a_silent_signal():
    meta = {"pane": "price", "outputs": {"a": {"type": "arrow", "label": "Reset"}}}
    assert codes(dsv.check_events(meta, {"a": [0.0] * N}, NO)) == ["never-fires"]
    assert dsv.check_events(meta, {"a": [1.0] * N}, NO) == []                    # an arrow's size on every bar is fine


def test_a_yes_no_line_at_zero_on_every_bar_under_a_signal_ask_never_fired():
    meta = {"pane": "own", "outputs": {"r": {"type": "line", "label": "Reset"}}}
    found = dsv.run_checks(meta, {"r": [0.0] * N}, BARS, EVENTS)
    assert codes(found) == ["never-fires"]                                         # once, not also "the same value"
    assert dsv.run_checks(meta, {"r": [float(i % 40 == 0) for i in range(N)]}, BARS, EVENTS) == []
    zero = {"pane": "own", "outputs": {"z": {"type": "line", "label": "Zero line"}}}
    assert dsv.check_events(zero, {"z": [0.0] * N}, EVENTS) == []                  # a guide named for its value


def test_the_new_silences_are_confirmed_on_the_longer_history_and_said_of_held_sessions():
    assert "pane-empty" in dsv.SILENCE_CODES and "pane-empty" in dsv.MEMBER_FACTS
    f = dsv.Finding("pane-empty", "a", "nothing it declares shows a value on any bar")
    assert dsv.confirmed([f], None) == []                                         # unconfirmed: dropped, as every silence


# --------------------------------------------------------------------------------------------- fix 1: the real run

quickjs = pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")

EMPTY_ARROWS = """indicator({ name: 'Empty', pane: 'own', inputs: {},
  outputs: { up: { type: 'arrow', label: 'Up' } },
  compute(bar) { return { up: null } } })"""
EMPTY_CANDLES = """indicator({ name: 'Empty', pane: 'own', inputs: {},
  outputs: { c: { type: 'candles', label: 'Ratio' } },
  compute(bar) { return { c: null } } })"""
LABEL_NEVER = """indicator({ name: 'Volume labels', pane: 'price', inputs: {},
  outputs: { v: { type: 'value', label: 'Volume' } },
  compute(bar) { if (bar.close < 0) bar.label('v' + bar.index, bar.index, bar.high, 'x'); return { v: bar.volume } } })"""
STATE_STUCK = """indicator({ name: 'Earnings reset', pane: 'own', inputs: {},
  outputs: { s: { type: 'step', label: 'State' } },
  compute(bar) { const s = bar.state; if (s.n === undefined) s.n = 0; if (bar.close < 0) s.n = 1; return { s: s.n } } })"""
DRAWS = """indicator({ name: 'Draws', pane: 'own', inputs: {},
  outputs: { a: { type: 'line', label: 'A' } },
  compute(bar) { if (bar.isLast) bar.label('l', bar.index, bar.high, 'hi'); return { a: bar.close - bar.open + bar.index } } })"""


@quickjs
def test_THE_RUN_an_empty_pane_fails_the_check():
    v = dsv.verify_js(EMPTY_CANDLES, "ratio candles of AAPL", CHART, bars=BARS)
    assert v.ran and not v.ok and codes(v.findings) == ["pane-empty"]
    assert dsv.repair_note(v.facts, v.findings).startswith("[js:verify]")
    # arrows that never point are said as the silent signal they are, not twice
    v = dsv.verify_js(EMPTY_ARROWS, "arrows when the trend turns", CHART, bars=BARS)
    assert v.ran and codes(v.findings) == ["never-fires"]


@quickjs
def test_THE_RUN_labels_that_are_never_drawn_fail_the_check():
    v = dsv.verify_js(LABEL_NEVER, "volume labels on each bar", CHART, bars=BARS)
    assert v.ran and "drawings-none" in codes(v.findings)


@quickjs
def test_THE_RUN_a_state_machine_that_never_leaves_its_first_state_fails_the_check():
    v = dsv.verify_js(STATE_STUCK, "a state machine that resets at each earnings and switches to stage 2", CHART, bars=BARS)
    assert v.ran and "plots-flat" in codes(v.findings)


@quickjs
def test_THE_RUN_a_build_that_draws_passes():
    v = dsv.verify_js(DRAWS, "close minus open", CHART, bars=BARS)
    assert v.ok, v.findings


# ------------------------------------------------------------------------------------------------ fix 3: the reply

from api.services import output_budget, reply_claims  # noqa: E402


def test_the_contrast_check_is_never_offered_to_a_member():
    faint = dsv.Finding(dsv.TEXT_UNREADABLE, "", 'the label text "Vol" in #FFFFFF22 is too faint to read on #17181A (1.4:1); '
                                               'a lighter or darker text colour would fix it, and nothing else changes')
    assert dsv.advice_line(dsv.Verdict(ran=True, advice=[faint])) is None
    crowded = dsv.Finding("marks-crowded", "m", "`Up` marks 120 of 260 bars")
    assert dsv.advice_line(dsv.Verdict(ran=True, advice=[faint, crowded])).startswith("A choice for you: `Up` marks")


def test_the_checks_working_is_scrubbed_from_any_reply_and_a_list_keeps_its_shape():
    reply = ("It draws volume labels. The label text \"Vol\" in #FFFFFF22 is too faint to read on #17181A (1.4:1).\n"
             "- Green: buying\n- Red: the contrast check found 1.4:1 (1.4:1)\n- Grey: neutral")
    out = reply_claims.scrub_check_internals(reply)
    assert "faint" not in out and ":1)" not in out and "#17181A" not in out
    assert out.startswith("It draws volume labels.") and "- Green: buying\n- Grey: neutral" in out
    assert reply_claims.scrub_check_internals("a 3:1 reward to risk target") == "a 3:1 reward to risk target"
    assert reply_claims.scrub_check_internals("It is the same value (2.23e+07) on every bar.") == \
        "It is the same value (22,300,000) on every bar."


def test_the_whole_turn_scrub_carries_the_checks_working_out():
    from api.services import definition_conversation as dconv
    r = dconv.without_internal_ids({"ok": True, "reply": "Done. Contrast check: (1.2:1) too faint to read on #17181A.",
                                    "envelope": {"reply": "Done. (1.2:1)"}})
    assert r["reply"] == "Done." and r["envelope"]["reply"] == "Done."


def test_a_flat_value_is_said_without_e_notation():
    meta = {"pane": "own", "outputs": {"v": {"type": "line", "label": "Volume avg"}}}
    found = dsv.check_plots(meta, {"v": [22297738.5] * N}, NO)
    assert "(22,297,738)" in found[0].sentence or "(22,297,739)" in found[0].sentence and "e+" not in found[0].sentence


def test_volume_labels_the_build_does_not_declare_are_a_claim():
    claims = reply_claims.drawn_claims("It prints volume labels above each bar.", frozenset({"line"}))
    assert [c["kind"] for c in claims] == ["label"]
    assert reply_claims.drawn_claims("It prints volume labels above each bar.", frozenset({"label"})) == []
    assert reply_claims.drawn_claims("I can add volume labels if you want.", frozenset({"line"})) == []


BIG = ("RSI 14, MACD histogram, bollinger bands, keltner channel, stochastic oscillator, money flow, "
       "volume profile, anchored vwap from earnings, pivot points, ichimoku cloud and supertrend")
BUILT = "indicator({ name: 'Momentum set', outputs: { rsi: {}, macd: {}, bb: {} }, compute(bar) { /* bollinger, stochastic */ } })"


def test_a_big_ask_built_in_part_lists_what_the_program_names_nowhere():
    parts = output_budget.unbuilt_parts(BIG, BUILT)
    assert "keltner channel" in parts and "ichimoku cloud" in parts
    assert not any("bollinger" in p or "stochastic" in p for p in parts)
    assert len(parts) == 7
    r = output_budget.next_parts({"reply": "Built the momentum set."}, {"source": BUILT, "not_built": []},
                                 lambda reply, line: f"{reply} {line}", BIG)
    assert "Not added yet: " in r["reply"] and "keltner channel" in r["reply"] and "and 1 more" in r["reply"]
    assert "supertrend" in r["next_step"]["message"]                             # the press carries every part
    # the writer's own list wins; a small ask is never read this way
    assert output_budget.next_parts({"reply": "x"}, {"source": BUILT, "later": ["OBV"]}, lambda a, b: f"{a} {b}",
                                    BIG)["reply"] == "x Not added yet: OBV."
    assert output_budget.unbuilt_parts("RSI and keltner channel", BUILT) == []


# --------------------------------------------------------------------------------- (2026-12-13) the eval's three losses

def test_a_part_about_a_look_or_named_in_the_program_is_never_called_missing():
    """multi_part-D003: "L4 thicker" was named missing over a script that draws L4 at width 3."""
    ask = ("L1 at the open, L2 at the high, L3 at the low, L4 thicker, labels on each, alerts on L1, alerts on L2, "
           "a table of distances, a background when above L3 and keltner channel")
    src = "indicator({ outputs: { l1: {}, l2: {}, l3: {}, l4: { width: 3 } }, compute(bar) { /* labels, table, background, alerts */ } })"
    parts = output_budget.unbuilt_parts(ask, src)
    assert not any("L4" in p or "thicker" in p for p in parts)
    assert parts == ["keltner channel"]


def test_a_part_that_says_an_order_is_never_called_missing():
    """(2026-12-16, capability J017) "Not added yet: strongest first" sat under a table the build ranks strongest first:
    an order is how rows are arranged, and no program names it. A thing the program lacks is still listed."""
    ask = ("Table ranking XLK, XLF, XLE, XLV, XLI and XLY by their 20-day return, strongest first, green for positive and "
           "red for negative")
    src = ("indicator({ name: 'Sector rank', outputs: { v: {} }, compute(bar) { const rows = ['XLK','XLF','XLE','XLV','XLI','XLY']"
           ".map(s => [s, 0]).sort((a, b) => b[1] - a[1]); bar.table('t', rows); return { v: 0 } } })")
    assert output_budget.unbuilt_parts(ask, src) == []
    assert output_budget.unbuilt_parts(ask + ", sorted descending, highest at the top, and keltner channel", src) == ["keltner channel"]


BAR_LINE_ONLY = """indicator({ name: 'Weekly levels', pane: 'price', inputs: {}, timeframes: ['W'], outputs: {},
  compute(bar) { if (bar.isLast) bar.line('w', bar.index - 5, bar.high, bar.index, bar.high); return {} } })"""


def test_a_program_with_no_declared_output_fails_the_check():
    """multi_timeframe-D004: `outputs: {}` drawing only bar.line passed, and the chart refuses it."""
    found = dsv.js_checks(BAR_LINE_ONLY, {"pane": "price", "outputs": {}}, {}, BARS, NO, None, {"count": 1})
    assert [(f.code, f.key) for f in found] == [("chart-refuses", dsv.NO_OUTPUT_GUARD)]
    said = dsv.member_sentence(found[0])
    assert "declares no output" in said and dsv.member_safe(said)
    assert "outputs: { v: { type: 'value' } }" in dsv.repair_note({}, found)


@quickjs
def test_THE_RUN_a_bar_line_only_program_is_refused_by_the_probe_and_the_check():
    from api.services import script_js_conversation as sjs
    problem, _ = sjs.program_check(BAR_LINE_ONLY)
    assert problem == sjs.NO_OUTPUT_PROBLEM
    no_reads = BAR_LINE_ONLY.replace("timeframes: ['W'], ", "")
    v = dsv.verify_js(no_reads, "weekly high line", CHART, bars=BARS)
    assert v.ran and ("chart-refuses", dsv.NO_OUTPUT_GUARD) in [(f.code, f.key) for f in v.findings]


COLOURED = """indicator({ name: 'Trend', pane: 'own', inputs: { len: { default: 20 } },
  outputs: { t: { type: 'line', barColor: true } },
  compute(bar) { const up = bar.close > bar.open; return { t: { value: bar.close, color: up ? '#26A69A' : '#EF5350' } } } })"""


def test_colours_fixed_in_the_program_are_not_called_settings():
    """lane_specific-D006: "colours can be changed in settings" over colours the program picks bar by bar."""
    claims = reply_claims.settings_claims("It turns green or red, and the colours can be changed in the settings.", "js", COLOURED)
    assert claims and "colour" in claims[0]["why"]
    with_input = COLOURED.replace("inputs: { len: { default: 20 } }",
                                  "inputs: { len: { default: 20 }, up: { type: 'color', default: '#26A69A' } }")
    assert reply_claims.settings_claims("The colours can be changed in the settings.", "js", with_input) == []


def test_an_edit_that_drops_settings_says_so():
    """state_machine-D006: a follow-up edit turned four editable thresholds into fixed numbers, unsaid."""
    from api.services import script_conversation as sc
    before = ("indicator({ inputs: { hi: { default: 70, label: 'Upper' }, lo: { default: 30 } }, outputs: { r: {} }, "
              "compute(bar) { return { r: bar.close } } })")
    after = "indicator({ inputs: {}, outputs: { r: {} }, compute(bar) { return { r: bar.close > 70 ? 1 : 0 } } })"
    line = reply_claims.dropped_settings_line(before, after)
    assert line.startswith("Settings removed by this change: `Upper`, `lo`.")
    assert "fixed" not in line and line.endswith("Ask if you want any of them back.")   # (2026-12-20) never says frozen
    assert line in sc.with_kept_line("Done.", {"source": before}, after)
    assert reply_claims.dropped_settings_line(before, before) == ""
    pine_before = 'len = input.int(14, title="Length")\nplot(ta.rsi(close, len))'
    assert "`Length`" in reply_claims.dropped_settings_line(pine_before, "plot(ta.rsi(close, 14))")


def test_a_removed_setting_is_fixed_in_the_script_only_where_its_value_still_stands():
    """(2026-12-20, drives DV5502 + HL1220: state_machine-D003, edit_followup-D003) "Their values are now fixed in the
    script" was said when the follow-up removed the rule itself: no value of it was left."""
    js = ("indicator({ inputs: { hi: { default: 70, label: 'Upper' }, lo: { default: 30 } }, outputs: { r: {} }, "
          "compute(bar) { return { r: bar.close } } })")
    shell = "indicator({ inputs: {}, outputs: { r: {} }, compute(bar) { return { r: %s } } })"
    # ⭐ the rule is gone: no default stands in the edited program
    assert reply_claims.dropped_settings_line(js, shell % "bar.close") == (
        "Settings removed by this change: `Upper`, `lo`. What they set is no longer part of the indicator.")
    # one of the two stands as a literal: that one is fixed, and only it is said so
    assert reply_claims.dropped_settings_line(js, shell % "bar.close > 70 ? 1 : 0").endswith(
        "`Upper` now holds a fixed value in the script; ask and it comes back as a setting.")
    # both stand: the old line, unchanged
    assert reply_claims.dropped_settings_line(js, shell % "bar.close > 70 && bar.close < 30 ? 1 : 0").endswith(
        "Their values are now fixed in the script; ask and they come back as settings.")
    # one setting, in the singular, both ways (Pine)
    pine = 'len = input.int(14, title="Length")\nplot(ta.rsi(close, len))'
    assert reply_claims.dropped_settings_line(pine, "plot(ta.rsi(close, 14))") == (
        "Setting removed by this change: `Length`. Its value is now fixed in the script; ask and it comes back as a setting.")
    assert reply_claims.dropped_settings_line(pine, "plot(close)") == (
        "Setting removed by this change: `Length`. What it set is no longer part of the indicator.")
    # ⛔ CONTROL: a default it cannot read (true/false) is said as before; 70.5 is not 70; '#26a69a' is matched as a string
    flag = "indicator({ inputs: { on: { default: true, label: 'Show' } }, outputs: { r: {} }, compute(bar) { return { r: 1 } } })"
    assert "fixed in the script" in reply_claims.dropped_settings_line(flag, shell % "1")
    assert reply_claims.dropped_settings_line(js.replace("lo: { default: 30 } ", ""), shell % "bar.close > 70.5").endswith(
        "What it set is no longer part of the indicator.")
    col = "indicator({ inputs: { c: { default: '#26a69a', label: 'Up colour' } }, outputs: { r: {} }, compute(bar) { return { r: 1 } } })"
    assert "fixed" in reply_claims.dropped_settings_line(col, shell % "{ value: 1, color: '#26a69a' }")


def test_a_rectangle_drawn_as_a_closed_polyline_is_a_box_the_reply_may_name():
    """(2026-12-16, capability K023) the opening sentence was cut and the reply began "Read it as ..."."""
    from api.services import reply_claims as rc
    drawn = rc.run_drawn({"drawings": {"count": 1, "kinds": ["polyline"]}})
    said = "A pale blue rectangle is drawn around the last 30 bars' high and low."
    assert rc.drawn_claims(said, frozenset({"polyline"}), drawn) == []
    assert [c["kind"] for c in rc.drawn_claims(said, frozenset({"line"}), {"box": 0})] == ["box"]     # control: no shape, still cut


def test_a_setting_that_shifts_an_output_is_not_called_inert():
    """(2026-12-16, capability K027) `offset: 'ahead'` reads the setting: the chart moves the line when it changes. The
    member was told twice that "Cloud displacement" changes nothing, and the repair turn was spent on it."""
    from api.services import door_lints
    src = """indicator({
  inputs: {
    ahead: { type: 'int', default: 25, label: 'Cloud displacement' },
    behind: { type: 'int', default: 25, label: 'Lagging displacement' },
    dead: { type: 'int', default: 3 },
  },
  outputs: { a: { type: 'line', offset: 'ahead' }, lag: { type: 'line', offset: '-behind' } },
  compute(bar) { return { a: bar.close, lag: bar.close } },
})"""
    assert door_lints.inert_settings("js", src) == ["dead"]


def test_a_cut_claim_takes_the_clause_that_leans_on_it():
    """(2026-12-20, set N N044) "... lists each trade's size, risk and open P/L, with that P/L in R." lost its table claim
    and kept "That P/L in R.": a piece joined by ", with" goes with the piece it leans on; one after "; " stands alone."""
    s = "A table in the top right lists each trade's size, risk and open P/L, with that P/L in R."
    assert reply_claims.cut_claims("Entry is grey. " + s + " Settings: x.", [{"sentence": s, "start": 2}]) == "Entry is grey. Settings: x."
    s2 = "It plots RSI; a table lists the size, with that P/L in R."
    assert reply_claims.cut_claims(s2, [{"sentence": s2, "start": s2.find("table")}]) == "It plots RSI."


def test_a_formula_number_is_never_said_to_be_fixed():
    """(2026-12-20, set N N473/N086) "the 4% and 5% thresholds are fixed in the formula" over a formula whose 4 and 5 are
    settings in the panel: said as settings. A formula with a running value keeps its words (its coefficients ARE fixed)."""
    said = "Your size is a setting; the 4% and 5% thresholds are fixed in the formula."
    ops = [{"op": "add_output", "expr": "(close - low) / low * 100 > 4"}]
    assert reply_claims.formula_fixed_corrected(said, "formula", ops) == "Your size is a setting; the 4% and 5% thresholds are settings."
    assert reply_claims.formula_fixed_corrected("The one-cent offset is fixed in the formula.", "formula", ops) == \
        "The one-cent offset is a setting."
    assert reply_claims.formula_fixed_corrected(said, "formula", [{"op": "add_output", "expr": "accum(1, 0, close)"}]) == said
    assert reply_claims.formula_fixed_corrected(said, "js", "indicator({})") == said


def test_a_piece_cut_mid_clause_or_inside_brackets_is_never_called_missing():
    """(2026-12-20, set N: N381 "Not added yet: lower is tighter)." and N629 "Not added yet: show a panel that.")
    a bracket is one piece with its words, and a clause cut at "also" / "and" is never listed, nor its other half."""
    ask = ("Pane with a tightness score (recent range against longer volatility, lower is tighter) and lines at 10, 25 and 50, "
           "and the background green, yellow or red by how many of IWM, SOXX, SPY and ONEQ have the 10 EMA above the 21 EMA")
    src = "indicator({ name: 'Tightness', outputs: { score: {} }, compute(bar) { /* lines at 10 25 50; background */ } })"
    assert not any("tighter" in p or ")" in p or "(" in p for p in output_budget.unbuilt_parts(ask, src))
    ask2 = ("Classify each daily bar into one of five cycle stages (falling, basing, early rise, rising, overstretched) based "
            "on the 10 EMA and 20 EMA, mark what moved it from one stage to the next, tint the background per stage, and show "
            "a panel that also gives QQQ's stage, keltner channel, ichimoku cloud, supertrend and pivot points")
    src2 = "indicator({ name: 'Cycle', outputs: { stage: {} }, compute(bar) { /* classify ema stage background tint mark moved */ } })"
    parts = output_budget.unbuilt_parts(ask2, src2)
    assert not any(p.endswith(" that") or "gives" in p for p in parts)
    assert "keltner channel" in parts and "supertrend" in parts            # a whole missing part is still listed


def test_two_decimals_over_an_optional_format_is_said_as_up_to_two():
    """(2026-12-20, drives DV5502 + HL1220: pine_edit-D003/D004) "labels show the close to two decimals" over
    `str.tostring(close, '#.##')`, where a round close reads "340"."""
    src = "label.new(bar_index, high, str.tostring(close, '#.##'))"
    assert reply_claims.decimals_said_truly("Each label shows the close to two decimals.", src) == (
        "Each label shows the close with up to two decimals (a round price reads 340).")
    assert reply_claims.decimals_said_truly("Prices show to 2 decimal places.", src).endswith("with up to two decimals (a round price reads 340).")
    # ⛔ CONTROL: fixed decimals, mintick, a count it does not use, a reply already saying "up to", no format: unchanged
    for said, code in (("Each label shows the close to two decimals.", "str.tostring(close, '#.00')"),
                       ("Each label shows the close to two decimals.", "str.tostring(close, format.mintick)"),
                       ("Each label shows the close to three decimals.", src),
                       ("Each label shows the close with up to two decimals.", src),
                       ("Each label shows the close to two decimals.", "plot(close)"),
                       # a script that formats one number with '#.##' and another with '#.00': which one is meant is unknown
                       ("Each label shows the close to two decimals.", src + "\nlabel.new(bar_index, low, str.tostring(low, '#.00'))")):
        assert reply_claims.decimals_said_truly(said, code) == said
    # wired into the reply pass every built answer goes through
    import inspect
    from api.services import definition_conversation as dc
    assert "reply_claims.decimals_said_truly(said, source)" in inspect.getsource(dc)

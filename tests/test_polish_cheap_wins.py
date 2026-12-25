"""(2026-12-22, shortfall themes: the cheap wins) Three small things a member of Create an Indicator reads.

* A FIRST BUILD THAT ONLY DRAWS READS ITS NAMED NUMBERS IN THE LEGEND (`door_legend_reading`): the writer declared its
  levels as labelled `value` outputs and left out `legend: true`, so the legend showed a name and no number.
* TWO SENTENCES OF THE WRITER'S CONTRACT: a composite skips a symbol with no bar, and a "light" colour is a pale hue.
  (A third, on two things a member tells apart, was dropped: rule 33 on master already says it.)
* THE TWO OFFERS ABOUT THE LOOK ARE SAID IN A TRADER'S WORDS (`door_finding_words`): crowded marks, a level off screen.

Every program and sentence here is written for this file.
"""
from __future__ import annotations

import re
from pathlib import Path
from types import SimpleNamespace

import pytest

from api.services import definition_concierge as dc
from api.services import definition_conversation
from api.services import door_finding_words as words
from api.services import door_legend_reading as legend
from api.services import door_self_verify as dsv
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl
from api.services.catalyst import cost_guard

ROOT = Path(__file__).resolve().parents[1]
CONTRACT = (ROOT / "api" / "data" / "script_lane_contract.md").read_text(encoding="utf-8")

# ── 1. the legend reading ────────────────────────────────────────────────────────────────────────────────────────────
#: two levels drawn as lines on the newest bar, each declared as a named value with no word about the legend
LEVELS = """indicator({
  name: 'Prior range',
  pane: 'price',
  inputs: { col: { type: 'color', default: '#facc15', label: 'Line colour' } },
  data: [], symbols: [], timeframes: [],
  outputs: {
    top: { type: 'value', label: 'Range top' },
    bot: { type: 'value', label: 'Range bottom' },
  },
  compute(bar) {
    const hi = bar.ta.highest('high', 10), lo = bar.ta.lowest('low', 10)
    if (bar.isLast && hi !== null && lo !== null) {
      bar.line('top', bar.index - 9, hi, bar.index, hi, { color: bar.input.col, width: 2 })
      bar.line('bot', bar.index - 9, lo, bar.index, lo, { color: bar.input.col, width: 2 })
    }
    return { top: hi, bot: lo }
  },
})"""
#: a shaded band between two named values that are not drawn themselves
BAND = LEVELS.replace("    bot: { type: 'value', label: 'Range bottom' },\n",
                      "    bot: { type: 'value', label: 'Range bottom' },\n"
                      "    band: { type: 'fill', label: 'Range', between: ['top', 'bot'], color: '#facc1533' },\n"
                      ).replace("return { top: hi, bot: lo }", "return { top: hi, bot: lo, band: '#facc1533' }")
ROWS = [{"t": 1700000000000 + i * 86400000, "o": 100 + i % 9, "h": 103 + i % 9, "l": 98 + i % 9, "c": 101 + i % 7,
         "v": 1e6} for i in range(120)]


def test_THE_CASE_each_named_value_of_a_draw_only_build_is_declared_for_the_legend():
    assert legend.readings(LEVELS, "yesterday's range as two lines") == ["top", "bot"]
    got = legend.mend(LEVELS, "yesterday's range as two lines")
    assert "top: { legend: true, type: 'value', label: 'Range top' }" in got
    assert "bot: { legend: true, type: 'value', label: 'Range bottom' }" in got
    assert got.count("legend: true") == 2
    assert got.replace(" legend: true,", "") == LEVELS                # nothing else of the program is touched


def test_THE_CASE_a_band_between_two_named_values_reads_both_and_the_fill_is_left_alone():
    got = legend.mend(BAND)
    assert got.count("legend: true") == 2 and "band: { type: 'fill'" in got


def test_an_unnamed_value_beside_a_named_one_stays_out_of_the_legend():
    src = LEVELS.replace("bot: { type: 'value', label: 'Range bottom' }", "bot: { type: 'value' }")
    assert legend.readings(src) == ["top"]
    assert "bot: { type: 'value' }" in legend.mend(src)


@pytest.mark.parametrize("why, src, message", [
    ("a line already reads in the legend",
     LEVELS.replace("top: { type: 'value', label: 'Range top' }", "top: { type: 'line', label: 'Range top' }"), None),
    ("a marker's text value is a helper",
     LEVELS.replace("bot: { type: 'value', label: 'Range bottom' }", "bot: { type: 'marker', position: 'above', text: 'top' }"), None),
    ("the writer chose which one reads",
     LEVELS.replace("top: { type: 'value', label: 'Range top' }", "top: { type: 'value', legend: true, label: 'Range top' }"), None),
    ("the writer turned a reading off",
     LEVELS.replace("top: { type: 'value', label: 'Range top' }", "top: { type: 'value', legend: false, label: 'Range top' }"), None),
    ("a number its table shows is not also a legend value (rule 29)",
     LEVELS.replace("return { top: hi, bot: lo }", "if (bar.isLast) bar.table('t', null, [['Top', String(hi)]])\n    return { top: hi, bot: lo }"), None),
    ("no value has a name",
     LEVELS.replace(", label: 'Range top'", "").replace(", label: 'Range bottom'", ""), None),
    ("the stand-in a draw-only program declares for the chart",
     LEVELS.replace("return { top: hi, bot: lo }", "return { top: bar.close, bot: lo }"), None),
    ("five readings are a row too long",
     LEVELS.replace("    bot: {", "    a: { type: 'value', label: 'A' },\n    b: { type: 'value', label: 'B' },\n"
                    "    c: { type: 'value', label: 'C' },\n    bot: {"), None),
    ("the member spoke of the legend", LEVELS, "two lines for yesterday's range, and keep the legend clean"),
    ("a comment in the outputs block", LEVELS.replace("    bot: {", "    // the low\n    bot: {"), None),
    ("an output with a nested block",
     LEVELS.replace("label: 'Range bottom' }", "label: 'Range bottom', names: { 1: 'Up', 2: 'Down' } }"), None),
    ("a background output", LEVELS.replace("    bot: {", "    bg: { type: 'background' },\n    bot: {"), None),
    ("no program at all", None, None),
    ("no outputs block", "indicator({ name: 'x', compute(bar) { return {} } })", None),
])
def test_CONTROL_every_other_program_is_returned_as_it_was(why, src, message):
    assert legend.readings(src, message) == [], why
    assert legend.mend(src, message) is None, why


def test_CONTROL_the_kill_switch_turns_it_off(monkeypatch):
    monkeypatch.setenv(legend.ENV, "off")
    assert legend.readings(LEVELS) == [] and legend.mend(LEVELS) is None
    monkeypatch.setenv(legend.ENV, "on")
    assert legend.readings(LEVELS) == ["top", "bot"]


def test_the_route_tag_is_one_the_telemetry_stores():
    assert legend.FLAG in definition_conversation.JS_STEP_FLAGS


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
@pytest.mark.parametrize("src", [LEVELS, BAND])
def test_THE_MEND_runs_clean_and_the_chart_is_told_to_read_the_values(src):
    mended = legend.mend(src)
    assert sjs.program_check(src)[0] is None and sjs.program_check(mended)[0] is None
    before, after = ssl.run(src, ROWS), ssl.run(mended, ROWS)
    outs = after["meta"]["outputs"]
    assert outs["top"].get("legend") is True and outs["bot"].get("legend") is True
    assert not before["meta"]["outputs"]["top"].get("legend")
    assert after["columns"] == before["columns"]                      # every number is the same


# ── the turn: a first build is mended with no second call; a follow-up is the member's ──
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
    monkeypatch.setattr(dsv, "verify_js", lambda s, *_a, **_k: dsv.Verdict(ran=True))
    return seen


ANSWER = {"disposition": "script", "name": "Prior range", "source": LEVELS, "data": [], "not_built": [],
          "reply": "Two yellow lines mark the high and the low of the last 10 bars on the newest bar. "
                   "The line colour can be changed in the settings."}


def _turn(message, **more):
    trace: dict = {}
    r = sjs.js_turn(message, user_id="u1", chart={"sym": "AAPL", "tf": "D"}, cap_usd=3.0, calls=[], revision=0,
                    contract_id="uct.authoring.patch/1", trace=trace, **more)
    return r, trace["js"]


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_TURN_a_first_build_ships_with_its_readings_on_one_call(model):
    model["answers"] += [dict(ANSWER)]
    r, trace = _turn("the 10-bar high and low as two yellow lines on the newest bar")
    assert r.get("ok"), r
    assert r["script"]["source"].count("legend: true") == 2 and trace.get(legend.FLAG) is True
    assert len(model["messages"]) == 1


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_CONTROL_THE_TURN_switched_off_the_build_ships_as_written(model, monkeypatch):
    monkeypatch.setenv(legend.ENV, "off")
    model["answers"] += [dict(ANSWER)]
    r, trace = _turn("the 10-bar high and low as two yellow lines on the newest bar")
    assert r.get("ok"), r
    assert "legend: true" not in r["script"]["source"] and legend.FLAG not in trace


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_CONTROL_THE_TURN_a_follow_up_keeps_what_the_writer_sent(model):
    """On an edit the member may have asked for the numbers to go: only a first build is mended."""
    thicker = LEVELS.replace("width: 2", "width: 4")
    model["answers"] += [dict(ANSWER, source=thicker, reply="Both lines are now 4 wide.")]
    r, trace = _turn("make the lines thicker", prior={"lane": "js", "source": LEVELS, "name": "Prior range"})
    assert r.get("ok"), r
    assert "legend: true" not in r["script"]["source"] and legend.FLAG not in trace


# ── 2. the writer's two sentences ────────────────────────────────────────────────────────────────────────────────────
COMPOSITE = "A composite across symbols averages those with a value on that bar: one `null` never blanks it."
LIGHT = ("A \"light\", \"pale\" or \"soft\" colour is a pale hue (`#93c5fd` light blue), `55` in fills: a strong hue at "
         "low opacity draws a dark wash.")


def _line_of(sentence):
    found = [line for line in CONTRACT.splitlines() if sentence in line]
    assert len(found) == 1, sentence
    return found[0]


def test_the_composite_sentence_sits_with_the_read_of_another_symbol():
    lines = CONTRACT.splitlines()
    at = lines.index("  " + COMPOSITE)
    symbol = next(i for i, line in enumerate(lines) if line.startswith("- `bar.symbol(ticker"))
    assert 0 < at - symbol <= 5                                       # inside that bullet
    assert "`null` on a bar that" in " ".join(lines[symbol:at])      # ...which says what a missing bar returns


def test_the_light_colour_sentence_replaced_the_low_opacity_advice():
    assert "must still be SEEN on a dark chart" not in CONTRACT and "(20%) for light" not in CONTRACT
    assert "is a pale\nteal" not in CONTRACT                          # a strong teal at 20% is not called pale
    assert _line_of(LIGHT).endswith("Never a fill below `1A` (10%), which disappears.")


def test_CONTROL_rule_33_is_masters_and_says_no_second_tell_apart_sentence():
    """The sentence this file once added at the end of rule 33 is master's own now, in its words: not said twice."""
    rule = _line_of("33. THE CHART'S OWN AVERAGES KEEP THEIR COLOURS.")
    assert rule.endswith("Two marks meaning different things never share both colour and side.")
    assert "tells apart" not in CONTRACT


def test_the_two_sentences_are_under_fifty_words_together():
    assert sum(len(s.split()) for s in (COMPOSITE, LIGHT)) < 50


def _over(hex8, bg=(0x17, 0x18, 0x1a)):
    """A `#RRGGBBAA` colour as it lands on the chart's dark canvas, and its lightness (0 to 1)."""
    rgb = [int(hex8[i:i + 2], 16) for i in (1, 3, 5)]
    a = int(hex8[7:9], 16) / 255 if len(hex8) == 9 else 1.0
    out = [a * c + (1 - a) * b for c, b in zip(rgb, bg)]
    return (max(out) + min(out)) / 2 / 255


def test_THE_FACT_a_strong_hue_at_low_opacity_lands_darker_than_the_pale_hue_the_sentence_names():
    """What the old advice drew for "light blue" and "light green" against what the sentence asks for."""
    assert _over("#2962ff33") < 0.20 and _over("#26a69a33") < 0.20    # a dark wash
    assert _over("#93c5fd55") > 1.5 * _over("#2962ff33")
    assert _over("#93c5fd") > 0.75                                    # a line or text in the pale hue is light


@pytest.mark.skipif(not ssl.available(), reason="QuickJS is not installed here")
def test_THE_FACT_another_symbol_reads_null_on_a_bar_it_has_none_for_and_the_guard_keeps_the_composite():
    """The engine's side of the composite sentence: `bar.symbol` is `null` where the read holds no bar for that symbol
    (never the bar before carried forward), an average that skips it has a value there, and one that does not is blank."""
    src = """indicator({ name: 'Pair', pane: 'own', inputs: {}, data: [], symbols: ['AAA', 'BBB'], timeframes: [],
      outputs: { kept: { type: 'line', label: 'Kept' }, lost: { type: 'line', label: 'Lost' }, b: { type: 'line', label: 'B' } },
      compute(bar) {
        const xs = [bar.symbol('AAA', 'close'), bar.symbol('BBB', 'close')]
        const have = xs.filter((x) => x !== null)
        return { kept: have.length ? have.reduce((s, x) => s + x, 0) / have.length : null,
                 lost: xs.some((x) => x === null) ? null : (xs[0] + xs[1]) / 2, b: xs[1] }
      } })"""
    rows = ROWS[:40]
    held = {"AAA": [50.0] * 40, "BBB": [None if i == 30 else 70.0 for i in range(40)]}   # BBB has no bar 30

    def read(key):
        sym, _tf, field = key.split("|")[:3]
        return {"v": held[sym]} if field == "close" else {"guard": "script:read", "message": "not held"}
    got = ssl.run(src, rows, reads={"symbols": ["AAA", "BBB"], "timeframes": [], "read": read})
    cols = got["columns"]
    assert cols["b"][30] is None and cols["b"][29] == 70.0
    assert cols["kept"][30] == 50.0 and cols["lost"][30] is None and cols["kept"][29] == 60.0


# ── 3. the two offers about the look ─────────────────────────────────────────────────────────────────────────────────
CROWDED = dsv.Finding("marks-crowded", "sq", "`Squeeze` marks 90 of 260 bars, in runs; if the chart reads as crowded, it "
                      "can mark only the first bar of each run instead (ask for one mark per occurrence)")
OFF_VIEW = dsv.Finding("level-off-view", "wk", "`Weekly pivot` at 512.4 sits above the bars in view (480.1 to 495.6), so "
                       "it is off the chart; turn off Scale price chart only in Chart Settings, or zoom out, to see it")


def test_THE_CASE_crowded_marks_are_offered_in_a_traders_words_with_every_number():
    said = dsv.member_sentence(CROWDED)
    assert said == ("`Squeeze` marks 90 of 260 bars, often several in a row; if that looks crowded, ask me to mark only "
                    "the first bar of each run")
    assert "in runs" not in said and "per occurrence" not in said


def test_THE_CASE_a_level_off_screen_is_said_plainly_and_the_chart_setting_says_what_it_does():
    said = dsv.member_sentence(OFF_VIEW)
    assert said.startswith("`Weekly pivot` at 512.4 is above the candles on screen (480.1 to 495.6), so it is off the chart: "
                           "zoom out")
    assert "zoom out" in said and '"Scale price chart only" in Chart Settings, which makes the price scale fit' in said
    assert "bars in view" not in said
    below = dsv.Finding("level-off-view", "wk", OFF_VIEW.sentence.replace("sits above", "sits below"))
    assert "is below the candles on screen" in dsv.member_sentence(below)


def test_THE_DOOR_LINE_the_level_off_screen_is_still_a_finding_said_without_the_checks_range():
    """`door_reply_lines` knows the off-screen level as a finding by its words ("so it is off the chart") and drops the
    check's range; the new wording keeps both working, with and without the verdict at hand."""
    from api.services import door_reply_lines as drl
    verdict = dsv.Verdict(ran=True, advice=[OFF_VIEW])
    line = dsv.advice_line(verdict)
    assert drl.kind_of(line) == (drl.KNOW, "finding")
    assert drl.kind_of(line, (), drl._found_said(verdict)) == (drl.KNOW, "finding")
    plain = drl.finding_plain(line)
    assert plain.startswith("UCT's check: Weekly pivot at 512.4 is above the candles on screen, so it is off the chart:")
    assert "(480.1 to 495.6)" not in plain and plain.endswith("as well as the candles.")


def test_CONTROL_THE_DOOR_LINE_crowded_marks_stay_an_offer():
    from api.services import door_reply_lines as drl
    assert drl.kind_of(dsv.advice_line(dsv.Verdict(ran=True, advice=[CROWDED]))) == (drl.OFFER, "")


def test_the_offer_line_carries_the_members_words():
    line = dsv.advice_line(dsv.Verdict(ran=True, advice=[CROWDED]))
    assert line.endswith("ask me to mark only the first bar of each run.") and "per occurrence" not in line


@pytest.mark.parametrize("code, general", [("marks-crowded", words.CROWDED_GENERAL), ("level-off-view", words.OFF_VIEW_GENERAL)])
def test_a_sentence_of_another_shape_is_said_in_the_general_form_never_as_written(code, general):
    for sentence in ("something else entirely", "", None):
        assert dsv.member_sentence(dsv.Finding(code, "k", sentence)) == general


def test_CONTROL_the_checks_own_sentences_are_not_touched():
    """What the trace keeps and what the two checks write: only the member's reading changed."""
    assert "in runs" in CROWDED.sentence and "sits above the bars in view" in OFF_VIEW.sentence
    assert dsv.member_sentence(dsv.Finding("labels-overlap", "k", "its labels overlap on 12 bars")) == "its labels overlap on 12 bars"


def test_both_sentences_hold_none_of_the_checks_vocabulary():
    for f in (CROWDED, OFF_VIEW):
        said = dsv.member_sentence(f)
        assert words.machine_words(said) == [] and not words.reads_as_code(said) and dsv.member_safe(said)
        assert not re.search(r"marks-crowded|level-off-view", said)

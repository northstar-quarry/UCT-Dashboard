"""(2026-12-04, prod 9e14a5412d) Create Indicator: claims that disagreed with the build, and rules that built the wrong one.

Measured on the capability sweep's final4 run and the frontier run 2 (paraphrased here; no stored reply is copied):

  1. placement: a line for the next earnings date drawn on the newest bar under a reply that put it on the date (T164);
     a marker from a read known the session AFTER its event said to sit on the event's own bar.
  2. an AVWAP anchored at a pivot confirmed 10 bars later summed from the confirmation bar (T042).
  3. "returns" asked, a statistic of price levels built.
  4. standard error bands from each bar's close minus its own regression endpoint (F012).
  5. tf('M', ...) offsets counted from the forming month instead of the last closed one (F023).
  6. calendar days since the report tested for a change, so every session was marked (F024).
  7. "colour bars" in a volume pane painted the price candles, and a later alert folded INTO that colour rule (F105).
  8. a JavaScript Parabolic SAR clamped with the current bar's low, so it never flipped (F002).
  9. "down day" built as a red candle (F080); "nvi" not read as the checked Negative Volume Index (F015).

The fix gives the model FACTS and RULES in every lane (`door_build_rules`, the catalogue's own days-since rule, the
view's own facts) and, where the build is known to land elsewhere, a read-back the door writes (a JavaScript drawing for
a future date). Nothing reads the member's words to classify them, and nothing is cut from a build.
"""
from __future__ import annotations

import copy
import json
import math
import pathlib

import pytest

from api.services import ast_interpret
from api.services import call_expansions
from api.services import data_catalogue
from api.services import definition_conversation as dc
from api.services import door_build_rules as rules
from api.services import named_indicators as ni
from api.services import script_conversation as pine_lane
from api.services import script_js_conversation as sjs
from tests.test_door_sweep_themes_b_e import js_model  # noqa: F401 -- fixture by name
from tests.test_p2_truth_server import conv, emits, env, model, out, view  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

ROOT = pathlib.Path(__file__).resolve().parents[1]
DAILY = {"sym": "NVDA", "tf": "D"}


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


# ── the rules reach every lane ────────────────────────────────────────────────

LANES = {
    "formula": lambda: dc.system_prompt(),
    "js": lambda: sjs.system_text(),
    "pine": lambda: pine_lane.system_blocks()[0]["text"],
}


@pytest.mark.parametrize("lane", sorted(LANES))
@pytest.mark.parametrize("rule", rules.RULES, ids=lambda r: r.split(".")[0][:40])
def test_THE_RULES_every_lane_reads_every_build_rule(lane, rule):
    if rule in rules.OWN_IN.get(lane, ()):
        assert rule not in LANES[lane]()                          # its own instructions say it: never twice
        return
    if rule is rules.NUMBER_FORMAT_RULE:
        rule = rules.number_format_rule(lane)                   # (2026-12-25) the JavaScript lane's own: format 'money'
    assert rule in LANES[lane]()


def test_THE_RULES_the_up_day_ruling_is_one_text_every_lane_reads():
    # (review of #3870, B3) the owner's wording, once per lane, the formula lane's in its own spelling
    formula = dc.system_prompt()
    assert formula.count("AN UP DAY is a close above the PREVIOUS close") == 1
    assert rules.up_day_rule(" (close > offset 1 of close)") in formula
    for lane in ("js", "pine"):
        text = LANES[lane]()
        assert text.count("AN UP DAY is a close above the PREVIOUS close") == 1 and rules.up_day_rule() in text
    # never a looser reading than the owner's: a colour alone says nothing about which
    assert 'candle, an up or down bar, or "above its open"' in rules.UP_DAY_RULE
    assert "A colour alone" in rules.UP_DAY_RULE and "green or red" not in rules.text()


# ── review of #3870: each new rule against the rule it sits beside in the same lane ──

def test_AGREES_B1_a_regression_channel_keeps_the_owner_ruling_and_is_told_nothing_else():
    formula = dc.system_prompt()
    assert dc.VWAP_BANDS_RULE in formula and "a formula here cannot hold them" in dc.VWAP_BANDS_RULE
    assert rules.STANDARD_ERROR_RULE in formula
    # the standard error rule is for an explicit ask, never a channel: no build rule speaks of a regression channel
    assert all("channel" not in r.lower() for r in rules.RULES)
    assert 'ASKED BY NAME ("standard error", "standard error bands")' in rules.STANDARD_ERROR_RULE


def test_AGREES_B1_the_standard_error_reads_no_running_total():
    # cum(1) would make the build window-dependent (no alert, share or listing) and draw the running-total note
    assert "cum(" not in rules.STANDARD_ERROR_RULE


def test_AGREES_B2_the_clamp_is_the_parabolic_sars_alone():
    for word in ("chandelier", "atr", "trailing stop"):
        assert word not in rules.PARABOLIC_SAR_RULE.lower(), word
    assert "ranges of the two bars BEFORE it" in rules.PARABOLIC_SAR_RULE


def test_AGREES_B5_an_added_condition_stays_add_clause_and_only_an_alert_is_its_own_output():
    formula = dc.system_prompt()
    assert "Another condition -> add_clause" in formula and rules.LATER_ALERT_RULE in formula
    assert "add_clause on it" in rules.LATER_ALERT_RULE and "ALERT" in rules.LATER_ALERT_RULE
    assert "NEVER FOLDS" not in rules.text()
    assert "add_clause on it" in dc.KEEP_COLOURING_RULE and "An ALERT" in dc.KEEP_COLOURING_RULE


def test_AGREES_the_returns_rule_leaves_a_distance_and_the_correlation_of_closes_alone():
    assert "A DISTANCE is not a return" in rules.RETURNS_RULE
    assert "unless the member asks for the correlation of returns" in dc.system_prompt()


def test_AGREES_the_javascript_lane_reads_the_anchor_and_the_placement_once():
    text = LANES["js"]()
    assert rules.ANCHORED_SUM_RULE not in text and rules.PLACEMENT_RULE not in text
    assert "15. AN ANCHOR CONFIRMED LATER" in text and "16. AN EVENT KNOWN THE SESSION AFTER" in text


@pytest.mark.parametrize("words", [
    "the reply says it sits on the newest bar",                  # 1: a future date
    "on the session after the report",                           # 1: a read known after its event
    "Never start the sums at the confirmation",                  # 2
    "every statistic is computed on that return series",         # 3
    "Never each bar's close minus ITS OWN regression endpoint",  # 4
    "this bar's own high and low are never in that clamp",       # 8
    "a down day a close below it",                               # 9
    "leave every output that colours, marks or shades as it was",  # 7 (the later alert)
])
def test_THE_RULES_say_the_finding(words):
    assert words in rules.text()


# ── 4. a standard error is around the CURRENT fit (F012) ─────────────────────

def _standard_error_tree(n):
    """The formula STANDARD_ERROR_RULE gives, as a tree."""
    slope = op("-", call("linreg", S("close"), N(n), N(0)), call("linreg", S("close"), N(n), N(1)))
    var = op("-", call("pow", call("stdev", S("close"), N(n)), N(2)),
             op("/", op("*", call("pow", slope, N(2)), op("-", op("*", N(n), N(n)), N(1))), N(12)))
    return call("sqrt", op("*", call("max", var, N(0)), op("/", N(n), op("-", N(n), N(2)))))


def test_THE_FORMULA_F012_the_rules_standard_error_is_the_current_fits():
    n = 21
    assert ("sqrt(max(pow(stdev(close, N), 2) - pow(linreg(close, N, 0) - linreg(close, N, 1), 2) * (N * N - 1) / 12, "
            "0) * N / (N - 2))" in rules.STANDARD_ERROR_RULE)
    bars = dc._probe_bars()
    got = ast_interpret.interpret(call_expansions.expand_calls(_standard_error_tree(n)), bars, inputs={})
    closes = [b["c"] for b in bars]
    for i in (60, 180, len(bars) - 1):
        ys, xs = closes[i - n + 1:i + 1], list(range(n))
        mx, my = sum(xs) / n, sum(ys) / n
        slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
        fitted = [my - slope * mx + slope * x for x in xs]
        want = math.sqrt(sum((y - f) ** 2 for y, f in zip(ys, fitted)) / (n - 2))
        assert got[i] == pytest.approx(want, rel=1e-9)


def test_CONTROL_F012_each_bars_own_endpoint_is_another_number():
    # the build the run made: sum((close - linreg(close, 21))^2, 21) / 19
    n = 21
    lin = call("linreg", S("close"), N(n), N(0))
    wrong = call("sqrt", op("/", call("sum", op("*", op("-", S("close"), lin), op("-", S("close"), lin)), N(n)), N(n - 2)))
    bars = dc._probe_bars()
    a = ast_interpret.interpret(call_expansions.expand_calls(wrong), bars, inputs={})
    b = ast_interpret.interpret(call_expansions.expand_calls(_standard_error_tree(n)), bars, inputs={})
    assert abs(a[-1] - b[-1]) > 1e-6


# ── 5. an offset inside tf counts closed periods (F023) ───────────────────────

def test_THE_FACT_F023_an_offset_inside_tf_counts_from_the_last_closed_period():
    prompt = dc.system_prompt()
    assert "tf(offset 11 of close, M)" in prompt and "offset 12N - 1" in prompt
    assert "The period still forming is never read by `tf`" in prompt


# ── 6. a days-since read counts up and resets (F024) ──────────────────────────

def test_THE_RULE_F024_the_catalogue_index_says_where_a_days_since_read_resets():
    # (2026-12-08 h2h H12) and the LATEST report's own read, which starts at its first value
    assert data_catalogue.days_since_reads() == ["EV-FRD-D0", "EV-FRL-D0"]
    text = data_catalogue.index_text()
    assert data_catalogue.days_since_rule() in text
    assert "x < x[1]" in text and "x != x[1] is true on every bar" in text
    # and every lane reads that index
    for lane in LANES.values():
        assert data_catalogue.days_since_rule() in lane()


def test_CONTROL_F024_the_reads_are_the_catalogues_own_never_a_list(monkeypatch):
    from api.services import pine_data_catalog as cat
    fams = copy.deepcopy(cat.families())
    fams["financial"]["fields"]["UCT_EARNINGS_DAYS_SINCE"].pop("derive")
    fams["financial"]["fields"]["UCT_LATEST_EARNINGS_DAYS_SINCE"].pop("derive")
    monkeypatch.setattr(cat, "families", lambda: fams)
    assert data_catalogue.days_since_reads() == [] and data_catalogue.days_since_rule() == ""


def test_THE_READ_BACK_F024_each_days_since_reads_words_say_it_resets():
    reads = json.loads((ROOT / "app/src/components/chart/engine/ast/formulaDataReads.json").read_text(encoding="utf-8"))
    rows = [r for r in reads["reads"] if r["field"] == "UCT_EARNINGS_DAYS_SINCE"]
    assert len(rows) == 8                                         # the latest report and the 7 before it
    assert all("only its fall (or its first value, when that is a few days at most) marks a report" in r["words"]
               for r in rows)
    assert not any("x[1]" in r["words"] for r in rows)            # model-facing jargon stays out of member words


ENGINE_RAIL = ROOT / "app/src/components/chart/engine/daysSinceReactionDay.test.js"


def test_THE_RULE_N1_the_engine_rail_runs_the_rule_exactly_as_the_model_is_told_it():
    """(re-review of #3870, N1) The rule is RUN by the chart's own formula interpreter on a history that starts
    mid-quarter (`daysSinceReactionDay.test.js`, a vitest: no mark on the first bar). Here: that rail spells the rule's
    two clauses exactly as `DAYS_SINCE_RULE` hands them to the model, so the two cannot drift apart."""
    rule = data_catalogue.DAYS_SINCE_RULE
    assert "(x < x[1])" in rule and "(not na(x) and na(x[1]) and x <= 4" in rule
    js = ENGINE_RAIL.read_text(encoding="utf-8")
    x = "${X}"
    assert f"const RULE_FORMULA = `{x} < {x}[1] or (not na({x}) and na({x}[1]) and {x} <= 4)`" in js
    assert "const X = \"sym('EV-FRD-D0', close)\"" in js
    assert "weekdays('2026-02-02', '2026-03-06')" in js and "['2026-02-02', false]" in js     # starts mid-quarter


# ── F066: a Pine drawing sits on the bar that formed it, within the 500-bar limit ──

def test_THE_RULE_F066_the_pine_lane_is_told_where_a_drawing_sits():
    from api.services import pine_authoring
    text = pine_lane.system_blocks()[0]["text"]
    assert pine_authoring.DRAWING_X_RULE in text
    for words in ("never more than 500 bars past the bar being computed", "Never `bar_index + a counter`",
                  "an approximation built from closes"):
        assert words in pine_authoring.DRAWING_X_RULE, words


def test_THE_RULE_F066_says_the_engines_own_limit():
    from api.services import pine_authoring
    engine = (ROOT / "app/src/components/chart/engine/objectRuntime.js").read_text(encoding="utf-8")
    assert "export const FUTURE_BAR_LIMIT = 500" + chr(10) in engine
    assert "500 bars past" in pine_authoring.DRAWING_X_RULE


# ── 7. a volume pane's bars and a later alert (F105) ──────────────────────────

def _vol_view(paint=False, hidden=False, style="histogram"):
    vol = out("vol", S("volume"), label="Volume", type_="value")
    vol["presentation"] = {**vol["presentation"], "style": style, "hidden": hidden}
    avg = out("avg", call("sma", S("volume"), N(50)), label="50-day average", type_="value")
    outs = [vol, avg]
    if paint:
        big = out("bigUpVol", op("&&", op(">=", S("volume"), op("*", N(2), call("sma", S("volume"), N(50)))),
                                 op(">", S("close"), {"type": "offset", "value": 1, "args": [S("close")]})),
                  label="2x volume on an up close")
        big["presentation"] = {**big["presentation"], "hidden": True,
                               "paints": [{"channel": "barcolor", "color": "#2962FF", "own": True}]}
        outs.append(big)
    return view(1 + int(paint), outs, name="Volume with 50 Average")


def test_THE_FACT_F105_a_visible_histogram_is_this_indicators_own_bars():
    got = dc.view_turn_notes(_vol_view())
    assert got["own_bars"]["outputs"] == ["vol"] and "barcolor paints the PRICE candles" in got["own_bars"]["rule"]
    assert "colouring" not in got


@pytest.mark.parametrize("kw", [{"hidden": True}, {"style": "line"}])
def test_CONTROL_F105_a_hidden_or_line_output_draws_no_bars_of_its_own(kw):
    assert "own_bars" not in dc.view_turn_notes(_vol_view(**kw))


def test_THE_FACT_F105_an_output_that_colours_is_kept_and_a_new_alert_is_its_own_output():
    got = dc.view_turn_notes(_vol_view(paint=True))
    assert got["colouring"]["outputs"] == ["bigUpVol"]
    assert "add_output, then request_alert on it" in got["colouring"]["rule"]


def test_CONTROL_F105_an_empty_view_has_no_facts():
    from tests.test_p2_truth_server import empty_view
    assert dc.view_turn_notes(empty_view()) == {} and dc.view_turn_notes(None) == {}


def test_AT_THE_DOOR_F105_the_facts_ride_in_the_turns_notes(conv, clean_env, model):
    client = model([emits(env(2, [], disposition="answer", reply="It colours the volume columns."))])
    conv.converse("combine that with a close above the 20 day high and alert", user_id="u1",
                  view=_vol_view(paint=True), chart=DAILY)
    sent = json.dumps(client.calls[0]["messages"])
    assert "own_bars" in sent and "colouring" in sent and "add_output, then request_alert on it" in sent


# ── 1. a JavaScript drawing for a future date stands on the newest bar (T164) ──

FUTURE_SOURCE = """indicator({
  name: 'Next earnings line', pane: 'price', inputs: {}, data: ['EV-FNE-D0', 'EV-FND-D0'],
  outputs: { days: { type: 'value', label: 'Days to next earnings' } },
  compute(bar) {
    const days = bar.data('EV-FNE-D0')
    if (bar.isLast && days !== null) bar.label('next', bar.index, bar.high, 'Earnings in ' + days + 'd')
    return { days }
  },
})"""


def test_THE_READ_BACK_T164_a_future_dates_drawing_says_it_stands_on_the_newest_bar():
    said = sjs.with_placement_note("A dashed line marks the next earnings date.", FUTURE_SOURCE)
    assert said.endswith(sjs.FUTURE_DATE_NOTE) and "stands on the chart's newest bar" in said
    assert sjs.with_placement_note(said, FUTURE_SOURCE) == said                     # said once


@pytest.mark.parametrize("source", [
    FUTURE_SOURCE.replace("bar.label('next', bar.index, bar.high, 'Earnings in ' + days + 'd')",
                          "bar.state.seen = true"),                                  # no drawing
    FUTURE_SOURCE.replace("'EV-FNE-D0', 'EV-FND-D0'", "'EV-FRD-D0'").replace("EV-FNE-D0", "EV-FRD-D0"),   # past read
])
def test_CONTROL_T164_no_next_schedule_read_or_no_drawing_no_note(source):
    assert sjs.with_placement_note("x", source) == "x"


# the ORIGINAL T164 shape: the line's own arguments never read the schedule, only its guard does
T164_LINE = FUTURE_SOURCE.replace(
    "bar.label('next', bar.index, bar.high, 'Earnings in ' + days + 'd')",
    "bar.line('next', bar.index, bar.low, bar.index, bar.high, { extend: 'both' })")


@pytest.mark.parametrize("source", [
    T164_LINE,
    # a program that only FILTERS on the read draws nothing for the report: the sentence ("anything this draws for
    # the next scheduled report") stays true of it, so the broad trigger is kept (re-review of #3870, B4)
    FUTURE_SOURCE.replace("bar.label('next', bar.index, bar.high, 'Earnings in ' + days + 'd')",
                          "bar.label('bo' + bar.index, bar.index, bar.low, 'BO')"),
])
def test_THE_READ_BACK_T164_any_drawing_beside_a_next_schedule_read_carries_it(source):
    assert sjs.with_placement_note("x", source).endswith(sjs.FUTURE_DATE_NOTE)


def test_CONTROL_T164_a_drawing_only_in_a_comment_is_no_drawing():
    source = FUTURE_SOURCE.replace("if (bar.isLast && days !== null) bar.label(", "// bar.label(")
    assert sjs.with_placement_note("x", source) == "x"


def test_AT_THE_SCRIPT_LANE_T164_the_shipped_reply_carries_the_read_back(js_model):
    js_model["answers"] += [{"disposition": "script", "name": "Next earnings line", "source": FUTURE_SOURCE,
                             # (2026-12-10) a label, said as one: "a dashed line" over a label is a STYLE claim
                             "reply": "A label marks the next earnings date.", "not_built": []}]
    r = sjs.js_turn("vertical line on the next earnings date", user_id="u1", chart=DAILY, cap_usd=3.0, calls=[],
                    revision=0, contract_id="uct.authoring.patch/1")
    assert r["ok"] and r["reply"].endswith(sjs.FUTURE_DATE_NOTE)


# ── 2 / 8 / placement: the JavaScript contract's own mechanics (T042, F002) ──

def test_THE_CONTRACT_T042_an_anchor_confirmed_later_is_rebuilt_from_its_history():
    text = sjs.system_text()
    assert "15. AN ANCHOR CONFIRMED LATER IS SUMMED FROM THE ANCHOR" in text
    # (2026-12-12, change B) the VWAP is the library's own, summed from the pivot bar's index
    assert "`bar.ta.avwap(pivotIndex)`, `pivotIndex = bar.index - right`" in text
    assert "`bar.past(src, k)` for k = `right` down to 1" in text


def test_THE_CONTRACT_an_event_known_after_is_placed_back_on_its_own_bar():
    text = sjs.system_text()
    assert "16. AN EVENT KNOWN THE SESSION AFTER" in text and "bar.label(id, bar.index - 1, ...)" in text


# ── 9. "nvi" is the checked Negative Volume Index (F015) ──────────────────────

def test_THE_NOTE_F015_two_running_totals_are_told_where_a_total_starts_once():
    e = ni.entry("negative_volume_index")
    patch = env(0, [{"op": "create", "name": e["name"], "placement": "pane", "primary": "nvi",
                     "outputs": [{"key": o["key"], "tree": o["tree"]} for o in e["outputs"]]}])
    assert len([o for o in e["outputs"] if '"cum"' in json.dumps(o["tree"])]) == 2
    assert dc.running_total_notes(patch) == [{"output": "nvi", "text": dc.RUNNING_TOTAL_NOTE}]


def test_THE_NAME_F015_nvi_is_the_checked_negative_volume_index():
    # an acronym, admitted through the entry's own `acronyms` (tests/test_named_acronyms.py holds its four conditions)
    assert ni.entry("negative_volume_index")["acronyms"] == ["nvi"]
    got = dc.understand_turn("nvi with its 255 day ema, shade green when nvi is above it", DAILY)
    assert [e["id"] for e in got["named"]] == ["negative_volume_index"] and got["refusal"] is None

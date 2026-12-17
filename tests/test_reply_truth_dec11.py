"""(2026-12-11, REPORT-1200 set A: REPLY TRUTH, the largest failure layer) The reply describes the FINAL build, as drawn.

Three mechanisms, each with its finding (a recorded reply of the eval, reduced) and its controls (what must NOT change):

1. THE MEMBER SEES ONLY THE FINAL BUILD (cluster 2): a hidden repair's account ("Fixed: ...", "Same counter, with ...",
   "which is what was returning nothing before") and plumbing (a hidden helper plot, a lane) are cut; on a first build
   so are the words that carry over from a build the member never had (`reply_voice.cut_repair_talk`).
2. THE REPLY DESCRIBES WHAT WAS DRAWN (cluster 1): a table, box, label, fill, background, trendline, marker, alert or
   trade the build does not declare, or that its run drew none of, loses its clause (`reply_claims.drawn_claims`).
   A claim the code settles otherwise (a boundary, a count, a line style, an arrow, a colour) is corrected IN PLACE:
   never a "correction" sentence after it (cluster 20, `reply_claims.corrected`).
3. THE SETTINGS ARE THE BUILD'S (cluster 5): "the spacing can be changed in the settings" over a program with no
   number input says what is fixed instead (`reply_claims.settings_claims`).

`reply_voice_truth.truthful` runs all three at the door's last step (`definition_conversation.converse`), every lane.
"""
from __future__ import annotations

import pytest

from api.services import reply_claims as rc
from api.services import reply_voice as rv
from api.services import reply_voice_truth as rvt
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

# ── 1. the member sees only the final build ───────────────────────────────────────────────────────────────────────────

HG009 = ("Fixed: the required hidden plot now carries the bar's high instead of its range, so it sits on the price scale "
         "and no longer squeezes the candles. The labels are unchanged. Checked on 260 MSFT daily bars: 1 line plots "
         "with values and no look-ahead.")
MP019 = ("Fixed: the two DI lines were coming out blank because of how true range was being read, so the script now "
         "computes true range directly from each bar's high, low and prior close, and the DI lines plot on every bar. "
         "Everything else is unchanged. On the chart: green line = +DI; red line = -DI; orange line = ADX.")
SM002 = ("Same counter, with the running count now started 200 bars back instead of 300 so it has a value on the history "
         "this chart holds. It draws as a histogram in its own pane with a zero line. Want an alert when it resets?")
AL018 = ("Fixed the part that stopped it firing: the 52-week high test needed a full 252 bars of history, so nothing ever "
         "qualified. An orange triangle appears above any inside day within 10 bars of a new 52-week high.")
DS017_T1 = ("Fixed the scale problem: the 0/1 flag is no longer a plotted output, so nothing squashes the price axis. "
            "The result now rides on a marker above the bar. Want the rule loosened?")
PIC013 = ("Each cross now also prints a text callout on the bar: a green Buy box under the bar when the fast edge crosses "
          "up, alongside the existing markers.")
RS021 = ("UCT's Pine writer turned this one down because it needs a free-text symbol input, so the group fund is chosen "
         "from a fixed list instead. The purple line is your stock divided by the group fund.")


def test_THE_FINDING_a_reply_that_is_all_repair_talk_keeps_only_uct_s_own_line():
    out = rv.cut_repair_talk(HG009, "mark inside days and NR7 days", first=True)
    assert "Fixed" not in out and "unchanged" not in out and "hidden plot" not in out
    assert out.startswith("Checked on 260 MSFT daily bars")


def test_THE_FINDING_a_repair_lead_and_the_defect_it_had_are_cut():
    out = rv.cut_repair_talk(MP019, "ADX, +DI, -DI with a fill", first=True)
    assert "Fixed" not in out and "coming out blank" not in out and "Everything else" not in out
    assert "On the chart: green line = +DI" in out


def test_THE_FINDING_a_lead_that_carries_over_goes_with_its_sentence_on_a_first_build():
    out = rv.cut_repair_talk(SM002, "build a market cycle counter", first=True)
    assert not out.startswith("Same counter") and "300" not in out
    assert out.startswith("It draws as a histogram")


def test_THE_FINDING_a_repair_lead_keeps_the_description_after_its_colon_when_that_is_clean():
    out = rv.cut_repair_talk(AL018, "alert on an inside day after a 52-week high", first=True)
    assert "Fixed" not in out and "nothing ever qualified" not in out
    assert out.startswith("An orange triangle appears above any inside day")


def test_THE_FINDING_on_an_edit_the_member_never_saw_the_repair_either():
    out = rv.cut_repair_talk(DS017_T1, "use 20 days", first=False)
    assert "scale problem" not in out and "squashes" not in out
    assert out.startswith("The result now rides on a marker")        # "now" is the member's edit: kept on an edit


def test_THE_FINDING_now_also_and_the_existing_on_a_first_build_are_reworded():
    out = rv.cut_repair_talk(PIC013, "recreate this indicator", first=True)
    assert "now also" not in out and "existing" not in out
    assert out.startswith("Each cross also prints a text callout")


def test_THE_FINDING_a_lane_or_writer_that_turned_it_down_is_plumbing():
    out = rv.cut_repair_talk(RS021, "RS vs the group ETF I type in", first=True)
    assert "Pine writer" not in out and "turned this one down" not in out
    assert "The group fund is chosen from a fixed list instead." in out


def test_THE_FINDING_a_bare_fixed_lead_is_cut():
    out = rv.cut_repair_talk("Fixed the arrows so they sit under the bar. Green arrows mark each cross.", "mark crosses",
                             first=True)
    assert out == "Green arrows mark each cross."


def test_THE_FINDING_a_defect_said_without_a_lead_is_cut():
    out = rv.cut_repair_talk("The DI lines were coming out blank, so true range is read from each bar. Green is +DI.",
                             "ADX with DI lines", first=True)
    assert out == "Green is +DI."


def test_CONTROL_fixed_answers_a_member_who_asked_for_a_fix():
    said = "Fixed: the line now draws from the first bar. Want it thicker?"
    assert rv.cut_repair_talk(said, "the line is blank, fix it", first=False) == said


def test_CONTROL_on_an_edit_unchanged_parts_are_the_member_s_and_stay():
    said = "The length is now 10. Everything else is unchanged. Want an alert?"
    assert rv.cut_repair_talk(said, "make it 10", first=False) == said


@pytest.mark.parametrize("said", [
    "Candles are green on an up close and red on a down close; an unchanged close keeps the red shade.",
    "I used a 50-day simple average instead of an exponential one, since the ask named a simple average.",
    "I set the monthly %K to 9 months because a 14-month stochastic needs more monthly history than this chart loads "
    "and was drawing nothing.",
    "Want the zero line back as a dotted level?",
])
def test_CONTROL_trading_words_substitutions_and_offers_are_not_repair_talk(said):
    assert rv.cut_repair_talk(said, "build it", first=True) == said


def test_CONTROL_uct_s_own_lines_are_never_cut():
    said = "Not included: the volume profile; it needs data a formula cannot read. Checked on 260 AAPL daily bars: 1 line."
    assert rv.cut_repair_talk(said, "x", first=True) == said


# ── 2. the reply describes what was drawn ─────────────────────────────────────────────────────────────────────────────

PINE_MARKS = ('//@version=5\nindicator("Breakouts", overlay=true)\nlen = input.int(20, "Lookback")\n'
              'bo = close > ta.highest(high, len)[1]\nplotshape(bo, "Breakout", shape.triangleup, location.belowbar, '
              'color.green)\n')
PINE_BOX = ('//@version=5\nindicator("Zone", overlay=true)\nvar box b = na\nif barstate.islast\n'
            '    b := box.new(bar_index - 5, high, bar_index, low, bgcolor=color.new(color.orange, 80))\nplot(close, '
            'display=display.none)\n')
TABLE_SAID = "Green triangles mark each breakout, and a small table in the top right counts them. Want an alert?"


def test_THE_FINDING_a_table_the_build_never_draws_is_cut_from_its_sentence():
    vis = rc.build_visuals("pine", PINE_MARKS)
    claims = rc.drawn_claims(TABLE_SAID, vis)
    assert [c["kind"] for c in claims] == ["table"]
    out = rc.cut_claims(TABLE_SAID, claims)
    assert "table" not in out and out.startswith("Green triangles mark each breakout.") and out.endswith("alert?")


def test_THE_FINDING_a_box_the_run_drew_none_of_is_cut():
    said = "This shades the range as a translucent orange box. The window is 60 sessions."
    record = {"outputs": {}, "drawings": {"live": {"box": 0, "label": 0, "line": 0, "table": 0}, "ops": 3, "lost": ""}}
    claims = rc.drawn_claims(said, rc.build_visuals("pine", PINE_BOX), rc.run_drawn(record))
    assert [c["kind"] for c in claims] == ["box"] and "on this chart" in claims[0]["why"]
    assert rc.cut_claims(said, claims) == "The window is 60 sessions."


def test_CONTROL_a_box_the_run_drew_stays():
    said = "This shades the range as a translucent orange box."
    record = {"drawings": {"live": {"box": 1}, "ops": 3}}
    assert rc.drawn_claims(said, rc.build_visuals("pine", PINE_BOX), rc.run_drawn(record)) == []


def test_CONTROL_a_label_drawn_by_a_marker_s_text_is_not_judged_by_the_label_count():
    pine = PINE_MARKS.replace('color.green)', 'color.green, text="BO")')
    record = {"drawings": {"live": {"label": 0}, "ops": 1}}
    assert rc.drawn_claims('A green "BO" label under each breakout bar.', rc.build_visuals("pine", pine),
                           rc.run_drawn(record)) == []


@pytest.mark.parametrize("said", [
    "Want the count shown in a small table?",
    "Not included: a table of the counts.",
    "I can add a table of the counts next turn.",
    "The table in your picture is not built yet.",
    "The tick box in the settings switches the markers off.",
    "The range box and the dashed lines are gone.",
])
def test_CONTROL_offers_denials_omissions_and_other_boxes_are_not_claims(said):
    assert rc.drawn_claims(said, rc.build_visuals("pine", PINE_MARKS)) == []


def test_CONTROL_an_edit_patch_seen_without_its_definition_judges_nothing_by_absence():
    patch = {"ops": [{"op": "set_style", "output": "x", "color": "#2962FF"}]}
    assert rc.build_visuals("formula", patch) is None
    assert rc.drawn_claims(TABLE_SAID, rc.build_visuals("formula", patch)) == []


PINE_RATIO = ('//@version=5\nindicator("Up/Down Volume Ratio")\nratio = ta.sma(volume, 5) / ta.sma(volume, 50)\n'
              'plot(ratio, color = ratio > 1.0 ? color.green : color.red)\n')


def test_THE_FINDING_a_boundary_is_corrected_in_place_never_with_a_sentence_after_it():
    out = rc.corrected("The line is green at or above 1.0 and red below it. Want an alert?", PINE_RATIO)
    assert out == "The line is green above 1.0 and red below it. Want an alert?"
    assert "correction" not in out.lower()


def test_THE_FINDING_an_arrow_the_code_never_draws_loses_its_clause():
    out = rc.corrected("Green triangles mark entries, and red down arrows mark exits. Done.", PINE_MARKS)
    assert out == "Green triangles mark entries. Done."


def test_CONTROL_a_backed_reply_is_returned_as_it_came():
    said = "The line is green above 1.0 and red otherwise."
    assert rc.corrected(said, PINE_RATIO) == said


CLOSE = {"type": "series", "name": "close"}


def _rsi_env(reply):
    rsi = call("rsi", CLOSE, num(14))
    return env(0, [{"op": "create", "name": "RSI", "placement": "pane", "primary": "rsi",
                    "outputs": [{"key": "rsi", "label": "RSI 14", "tree": rsi}]},
                   {"op": "set_levels", "values": [70, 30]}], reply=reply)


def test_THE_FINDING_at_the_door_an_undrawn_table_and_repair_talk_never_reach_the_member(conv, clean_env, model):
    said = ("Same indicator as before, with the length fixed. I drew the 14-bar RSI in its own pane with guides at 70 and "
            "30, and a small table in the top right shows the latest reading. Want an alert at 70?")
    model([emits(_rsi_env(said))])
    r = conv.converse("plot a 14 RSI with 70/30 lines", user_id="u1", view=empty_view(0),
                      chart={"sym": "AAPL", "tf": "D"})
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "Same indicator" not in r["reply"] and "table" not in r["reply"], r["reply"]
    assert "I drew the 14-bar RSI in its own pane with guides at 70 and 30" in r["reply"]
    assert r["envelope"]["reply"] == r["reply"]


def test_CONTROL_at_the_door_a_true_reply_is_unchanged(conv, clean_env, model):
    said = "I drew the 14-bar RSI in its own pane with guides at 70 and 30. Want an alert at 70?"
    model([emits(_rsi_env(said))])
    r = conv.converse("plot a 14 RSI with 70/30 lines", user_id="u1", view=empty_view(0),
                      chart={"sym": "AAPL", "tf": "D"})
    assert r["ok"] is True and r["reply"].startswith(said[:-len(" Want an alert at 70?")]), r["reply"]
    assert "table" not in r["reply"]


# ── 3. the settings are the build's ───────────────────────────────────────────────────────────────────────────────────

JS_RIBBON = ("indicator({ name: 'EMA ribbon', pane: 'price', inputs: { up: { type: 'bool', default: true, label: 'Show' } },"
             "\n  outputs: { e10: { type: 'line', label: 'EMA 10', color: '#00ff00' } },\n"
             "  compute(bar) { return { e10: bar.ta.ema('close', 10) } } })\n")
SH006 = ("Ten averages from 10 to 100 are drawn as a ribbon; both the colours and the ribbon spacing can be changed in the "
         "settings. Want a fill?")


def test_THE_FINDING_a_spacing_called_a_setting_over_a_program_with_no_number_input():
    claims = rc.settings_claims(SH006, "js", JS_RIBBON)
    assert claims and "declares no number setting" in claims[0]["why"]
    out = rc.settings_fixed(SH006, claims)
    assert "can be changed in the settings" not in out
    assert "Fixed in the code, not settings: the colours and the ribbon spacing." in out
    assert out.endswith("Want a fill?")


def test_CONTROL_a_program_with_a_number_input_keeps_its_settings_sentence():
    js = JS_RIBBON.replace("up: { type: 'bool', default: true, label: 'Show' }",
                           "step: { type: 'int', default: 10, label: 'Spacing' }")
    assert rc.settings_claims(SH006, "js", js) == []


def test_CONTROL_a_formula_s_numbers_are_its_settings_and_are_never_judged():
    assert rc.settings_claims(SH006, "formula", {"ops": []}) == []


# ── the pass at the door's last step ─────────────────────────────────────────────────────────────────────────────────

def test_the_pass_reads_the_lane_s_run_record_and_pops_it_from_the_trace():
    said = "Each pivot gets a price label above it. Want an alert?"
    pine = PINE_MARKS + 'if bo\n    label.new(bar_index, high, str.tostring(high))\n'
    trace = {"run_record": {"drawings": {"live": {"label": 0}, "ops": 4}}}
    out = rvt.truthful({"ok": True, "turn": "script", "reply": said, "script": {"pine": pine},
                        "envelope": {"reply": said}}, "label each pivot", view={"empty": True}, trace=trace)
    assert "label" not in out["reply"] and out["envelope"]["reply"] == out["reply"]
    assert "run_record" not in trace and trace["reply_truth"]["drawn_claims"] == ["label"]


def test_the_pass_describes_the_build_when_nothing_of_the_reply_is_left():
    said = "A small table in the top right counts each breakout."
    out = rvt.truthful({"ok": True, "turn": "script", "reply": said, "script": {"pine": PINE_MARKS}}, "mark breakouts",
                       view={"empty": True})
    assert out["reply"].startswith("On the chart: green triangle under the bar = Breakout")


def test_CONTROL_a_refusal_and_a_question_pass_untouched():
    for r in ({"ok": False, "gate": "x", "reason": "Fixed nothing."},
              {"ok": True, "turn": "question", "reply": "Which one do you mean?"}):
        assert rvt.truthful(r, "x", view={"empty": True}) == r


def test_the_pass_never_raises():
    assert rvt.truthful(None, None) is None
    assert rvt.truthful({"ok": True, "turn": "script", "reply": "x", "script": 5}, None) == \
        {"ok": True, "turn": "script", "reply": "x", "script": 5}


def test_THE_WIRING_both_script_lanes_hand_their_run_record_to_the_pass_and_neither_appends_a_correction():
    """The run record reaches `truthful` only through the lanes' trace (a source rail: the lanes' ship paths need a
    model and the engine to drive end to end; `test_the_pass_reads_the_lane_s_run_record...` proves what the pass does
    with it)."""
    import inspect
    from api.services import script_conversation, script_js_conversation
    for mod in (script_conversation, script_js_conversation):
        src = inspect.getsource(mod)
        assert 'trace["run_record"] = getattr(verdict, "record", None)' in src, mod.__name__
    assert "correction_line(" not in inspect.getsource(script_conversation)


def test_SETTINGS_BUILT_IN_A_LOOP_ARE_NOT_SAID_TO_BE_FIXED():
    """(2026-12-13, set d house_gallery-D003) twelve lengths declared by `S.forEach` into an `inputs` object passed by
    name: the reply was told "Fixed in the code, not settings: Every length" over twelve editable settings."""
    looped = ("const S=[3,5,8]\nconst inputs={},outputs={}\n"
              "S.forEach((n,i)=>{inputs['s'+i]={type:'int',default:n,label:'EMA '+i};outputs['s'+i]={type:'line'}})\n"
              "indicator({ name: 'g', pane: 'price', inputs, outputs, compute(bar) { return {} } })")
    said = "It draws three averages. Every length can be changed in the settings."
    assert rc.settings_claims(said, "js", looped) == []
    assert rc.settings_claims(said, "js", looped.replace("inputs, outputs", "inputs: {}, outputs"))   # CONTROL: none declared


FLOW_JS = """indicator({ name: 'Net money flow ($)', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [],
  outputs: {
    nmf: { type: 'histogram', label: 'Net money flow ($)', color: '#26a69a' },
    upFlow: { type: 'value', label: 'Up-day flow ($)' },
    dnFlow: { type: 'value', label: 'Down-day flow ($)' },
  },
  compute(bar) { return { nmf: 1, upFlow: 2, dnFlow: -1 } },
})"""


def test_A_VALUE_IS_NEVER_SAID_TO_BE_IN_THE_LEGEND():
    """(2026-12-13, set d volume-D007 / event_memory-D007) "the up-day and down-day dollar totals are shown as values in
    the legend" over two `value` outputs: a value is never drawn, and the legend showed only the net columns."""
    said = ("Columns show net money flow. The colours can be changed in the settings, the up-day and down-day dollar "
            "totals are shown as values in the legend, and the first bars stay blank. The legend shows the net flow.")
    claims = rc.legend_claims(said, "js", FLOW_JS)
    assert len(claims) == 1 and "down-day" in claims[0]["why"]
    cut = rc.cut_claims(said, claims)
    assert "up-day" not in cut and "The legend shows the net flow." in cut
    # CONTROLS: a drawn output in the legend, and a value named with no legend claim, are left as they are
    assert rc.legend_claims("The net money flow reads in the legend.", "js", FLOW_JS) == []
    assert rc.legend_claims("Up-day flow feeds the column colour.", "js", FLOW_JS) == []
    assert rc.legend_claims("You could show the up-day totals in the legend if you want.", "js", FLOW_JS) == []



# (2026-12-17) a `value` that declares `legend: true` IS read in the legend, so saying so is true
def test_a_value_the_legend_reads_may_be_named_there():
    src = FLOW_JS.replace("upFlow: { type: 'value',", "upFlow: { type: 'value', legend: true,")
    assert src != FLOW_JS
    outs = {o["key"]: o["legend"] for o in __import__("api.services.script_js_conversation", fromlist=["x"]).declared_outputs(src)}
    assert outs["upFlow"] is True and outs["dnFlow"] is False
    said = "The up-day totals are shown as values in the legend."
    assert rc.legend_claims(said, "js", src) == []
    # CONTROL: the value that did not ask for the legend is still cut
    assert len(rc.legend_claims("The down-day totals are shown as values in the legend.", "js", src)) == 1

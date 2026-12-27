"""(2026-12-11, REPORT-1200 set A: communication 56.9/100) THE SHAPE OF A REPLY: two to four plain sentences, what it
draws, how to read it, which settings to change, what is not included; each thing once, no code words.

`reply_voice_shape.shape_of` is the check; `shaped` makes its deterministic part true at the door's last step
(`reply_voice_truth.truthful`). Findings are the low-communication PASS items of set A, reduced; each has controls.
"""
from __future__ import annotations

import pytest

from api.services import reply_voice
from api.services import reply_voice_shape as sh
from api.services import reply_voice_truth as rvt

CLOSE = {"type": "series", "name": "close"}
ULCER = {"ops": [{"op": "create", "name": "Ulcer Index", "placement": "pane", "primary": "u",
                  "outputs": [{"key": "u", "label": "Ulcer 14",
                               "tree": {"type": "call", "name": "ulcer", "args": [CLOSE, {"type": "num", "value": 14}]}}]},
                 {"op": "set_levels", "values": [0, 5]}]}
VR017 = ("Built UCT's Ulcer Index over 14 bars as a blue line in its own pane, measuring the depth and persistence of "
         "drawdowns. Want the line coloured red above the threshold? Checked on 260 NVDA daily bars: 1 line plots.")


def test_THE_FINDING_a_first_build_that_names_no_setting_names_them_before_uct_s_lines():
    out = sh.shaped(VR017, "Ulcer index with a 14 period and regime threshold line", lane="formula", built=ULCER, first=True)
    assert ("drawdowns. You can change these in Create Indicator, in this indicator's settings: ulcer length 14, level 5. Want the line coloured"
            in out)
    assert "level 0" not in out


def test_CONTROL_a_reply_that_already_names_its_settings_or_an_edit_gets_no_line():
    said = "A blue Ulcer line; the 14 is adjustable in the settings. Want a threshold?"
    assert sh.shaped(said, "x", lane="formula", built=ULCER, first=True) == said
    assert sh.shaped(VR017, "x", lane="formula", built=ULCER, first=False) == VR017
    assert sh.shaped(VR017, "x", lane="formula", built={"ops": [{"op": "set_levels", "values": [5]}]}, first=True) == VR017


def test_THE_FINDING_a_repeated_sentence_is_said_once():
    said = ("The equity curve is blue. The plotshape markers sit below each bar, not at the bottom of the pane: the chart "
            "anchors a marker to its bar. The plotshape markers sit above each bar, not at the top of the pane: the chart "
            "anchors a marker to its bar.")
    out = sh.shaped(said, "turn the golden cross into a strategy", lane=None, built=None, first=True)
    assert out.count("anchors a marker to its bar") == 1
    assert "plotshape" not in out and "The markers sit below each bar" in out


def test_THE_FINDING_an_omission_list_said_twice_is_said_once():
    said = ("Not included: trendlines joining the two swing points; dots marking every swing point. "
            "Not drawn yet from the picture: trendlines joining the two swing points; dots marking every swing point.")
    assert sh.without_repeats(said) == "Not included: trendlines joining the two swing points; dots marking every swing point."


def test_CONTROL_two_different_sentences_both_stay_and_a_picture_list_with_something_new_stays():
    said = "Green arrows mark entries. Red arrows mark exits."
    assert sh.without_repeats(said) == said
    said = "Not included: the trendlines. Not drawn yet from the picture: the volume histogram."
    assert sh.without_repeats(said) == said


@pytest.mark.parametrize("code,plain", [
    ("It also fires a bar.alert message on that bar.", "It also fires an alert message on that bar."),
    ("You can arm it as the script's bar.alert() messages.", "You can arm it as the script's alert messages."),
    ("The plotshape markers sit below each bar.", "The markers sit below each bar."),
])
def test_THE_FINDING_code_words_become_a_trader_s(code, plain):
    assert sh.plain_code_words(code) == plain


def test_CONTROL_a_code_word_the_member_used_is_theirs():
    said = "It fires a bar.alert message on that bar."
    assert sh.plain_code_words(said, "use bar.alert so I can arm it") == said


def test_THE_CHECK_reads_the_four_parts_the_length_and_the_repeats():
    good = sh.shape_of("A blue line in its own pane shows the Ulcer Index. Above 5 means a deep drawdown. "
                       "The 14 is adjustable in the settings.", has_settings=True)
    assert good["ok"] and good["sentences"] == 3
    bad = sh.shape_of(VR017, has_settings=True)
    assert not bad["ok"] and not bad["settings"]
    assert sh.shape_of("One line.")["sentences"] == 1 and not sh.shape_of("One line.")["ok"]


def test_THE_RULE_every_lane_is_asked_for_the_shape():
    from api.services import definition_conversation as conv
    from api.services import reply_brief           # (2026-12-25) the script lanes: on the chart first (`reply_brief`)
    assert (reply_brief.ORDER_RULE if reply_brief.on() else sh.REPLY_SHAPE_RULE) in reply_voice.SCRIPT_REPLY_RULES
    assert sh.REPLY_SHAPE_RULE in conv.system_prompt()


def test_at_the_door_s_last_step_a_first_formula_build_names_its_settings():
    result = {"ok": True, "turn": "patch", "reply": VR017, "envelope": {**ULCER, "reply": VR017}}
    out = rvt.truthful(result, "Ulcer index with a 14 period and regime threshold line", view={"empty": True})
    assert "You can change these in Create Indicator, in this indicator's settings: ulcer length 14, level 5." in out["reply"]
    assert out["envelope"]["reply"] == out["reply"]


# ── a read is said at the timeframe it reads (gallery market-direction-ftd, from the door agent) ─────────────────────

from api.services import reply_claims as rc  # noqa: E402

PINE_FTD = ('//@version=5\nindicator("FTD")\nspy = request.security("SPY", timeframe.period, close)\n'
            'w = request.security("QQQ", "W", close)\nplot(spy)\n')


def test_THE_FINDING_a_read_of_the_chart_s_timeframe_is_not_said_to_be_daily():
    said = "It reads SPY's own daily bars and QQQ's daily closes."
    assert rc.timeframe_corrected(said, PINE_FTD) == ("It reads SPY's own bars on the chart's timeframe and QQQ's "
                                                      "weekly closes.")


def test_CONTROL_a_timeframe_said_as_built_or_of_a_symbol_not_read_stays():
    said = "QQQ's weekly closes and AAPL's daily bars."
    assert rc.timeframe_corrected(said, PINE_FTD) == said


def test_at_the_door_s_last_step_a_pine_read_is_said_at_its_timeframe():
    said = "Marks follow-through days from SPY's daily bars. Want an alert?"
    out = rvt.truthful({"ok": True, "turn": "script", "reply": said, "script": {"pine": PINE_FTD}}, "ftd",
                       view={"empty": False})
    assert "SPY's bars on the chart's timeframe" in out["reply"]


JS_FTD = ("indicator({ name: 'FTD', pane: 'own', inputs: {}, data: [], symbols: ['SPY', 'QQQ'], timeframes: ['W'],"
          " outputs: { a: { type: 'line' } }, compute(bar) { const s = bar.symbol('SPY', 'close');"
          " const q = bar.symbol('QQQ', 'close', 'W'); return { a: s / q } } })")
FORMULA_FTD = {"ops": [{"op": "create", "outputs": [{"key": "a", "tree": {"type": "op", "name": "/", "args": [
    {"type": "sym", "value": "SPY", "args": [{"type": "series", "name": "close"}]},
    {"type": "tf", "value": "W", "args": [{"type": "sym", "value": "QQQ", "args": [{"type": "series", "name": "close"}]}]},
]}}]}]}


@pytest.mark.parametrize("lane,built", [("js", JS_FTD), ("formula", FORMULA_FTD)])
def test_THE_FINDING_every_lane_says_a_read_at_the_timeframe_it_reads(lane, built):
    said = "It divides SPY's daily closes by QQQ's daily closes."
    assert rc.timeframe_corrected(said, built, lane) == ("It divides SPY's closes on the chart's timeframe by QQQ's "
                                                         "weekly closes.")


def test_CONTROL_a_formula_read_with_its_timeframe_inside_is_said_as_built():
    """(blind check, multi_timeframe-012) `sym('SPY', tf(close, 'W'))` IS a weekly read: never rewritten."""
    built = {"ops": [{"op": "create", "outputs": [{"key": "r", "tree": {"type": "op", "name": "/", "args": [
        {"type": "tf", "value": "W", "args": [{"type": "series", "name": "close"}]},
        {"type": "sym", "value": "SPY", "args": [{"type": "tf", "value": "W", "args": [{"type": "series", "name": "close"}]}]},
    ]}}]}]}
    said = "The stock's weekly close divided by SPY's weekly close."
    assert rc.timeframe_corrected(said, built, "formula") == said


def test_THE_FINDING_a_repair_lead_s_tail_keeps_what_it_says_of_the_build():
    """(blind check, drawing_set-017) the description after "Fixed ...:" survives; only its defect clause goes."""
    from api.services import reply_voice as rv
    said = ("Fixed the scale problem: the flag is no longer plotted, so nothing squashes the price axis, and the result "
            "now rides on a marker above the bar with its own percent text. Want more?")
    out = rv.cut_repair_talk(said, "use 20 days", first=False)
    assert "squashes" not in out and "Fixed" not in out
    assert "the result now rides on a marker above the bar with its own percent text" in out


# ── (2026-12-12, round 300 set A) what UCT adds about the settings ──────────────────────────────────────────────
def _level_build():
    return {"ops": [{"op": "create", "outputs": [{"expression": {"type": "call", "name": "sum", "args": [
        {"type": "series", "name": "close"}, {"type": "num", "value": 10}]}}]}]}


def test_uct_does_not_send_a_member_to_the_settings_after_the_reply_said_to_ask():
    from api.services import reply_voice_shape as sh
    said = "It draws the ratio. I used the usual 10-bar length; to change it or the 0.3 cutoff, just tell me the number."
    assert sh.with_settings_named(said, "formula", _level_build()) == said
    plain = "It draws the ratio. I used the usual 10-bar length."
    assert "You can change these" in sh.with_settings_named(plain, "formula", _level_build())      # CONTROL


def test_the_number_the_member_gave_is_named_among_the_settings():
    from api.services import reply_voice_shape as sh
    src = ('//@version=6\nindicator("R")\nn = input.int(20, "Breakout lookback (bars)")\n'
           'd = input.float(1.0, "Retest distance above level %")\nplot(close)\n')
    line = sh.with_settings_named("It marks each retest within 1% of the old high.", "pine", src, "mark retests within 1%")
    assert "Breakout lookback (bars) 20" in line and "Retest distance above level % 1.0" in line

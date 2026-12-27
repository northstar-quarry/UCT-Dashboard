"""⭐⭐ (2026-12-09, communication audit of 416 Create Indicator replies) HOW THE REPLY TALKS TO A TRADER.

Each item of the audit's fix list, held with a CONTROL that proves the check can tell the two cases apart:

  1. ONE NEXT STEP: one shared rule in every lane; the formula lane's stacked "offer ... in one sentence" rules defer to it.
  2. HOW TO READ IT: a legend read off the script, added ONLY when the reply names no colour of its own.
  3. DEFAULTS STATED: the numbers the member did not give are named once, as settings; no lane says "do not restate".
  4. CANNED LINES: the kept count is the trace's; the unchecked line is the first build's; the pivot sentence is not
     said twice; "nothing in the script changed" only when there is a script.
  5. "Not included:": only what the member asked for, no leading "No".
  6. NO JARGON: the rule in every script prompt, and a small safe swap of the commonest leaks.
  7. EDIT REPLIES SHORT.
  8. NOTHING CUT OR GARBLED: door lines have their own allowance; "0.5%" survives the sentence cap.
  9. REFUSALS AND TIMEOUTS in the first person, with a way forward.

No paid calls: every model call is a scripted stub.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dconv
from api.services import output_budget
from api.services import pine_authoring
from api.services import reply_claims
from api.services import reply_voice as rv
from api.services import script_conversation as sc
from api.services import script_js_conversation as sjs
from api.services import script_reply
from tests.test_ai_edit_script_indicators import (  # noqa: F401 -- helpers and fixtures by name
    ACCEPTS, CARRIED, ZIGZAG, ZIGZAG_8, ask, lane, writes,
)
from tests.test_p2_truth_server import conv, model  # noqa: F401 -- fixtures by name
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

RETEST = """//@version=5
indicator("Breakout retest", overlay=true)
look = input.int(20, "Breakout lookback (bars)")
band = input.float(1.0, "Retest band %")
lw = input.int(2, "Line width")
lvl = ta.highest(high, look)[1]
retest = low <= lvl * (1 + band / 100) and close > lvl
plot(lvl, "Breakout level", color=color.orange, style=plot.style_stepline, linewidth=lw)
plot(lvl * (1 + band / 100), "Band", color=color.new(color.gray, 100))
plotshape(retest, "Retest", shape.triangleup, location.belowbar, color=color.aqua)
bgcolor(retest ? color.new(color.green, 85) : na, title="Retest bar")
"""


# ── 1. ONE NEXT STEP ───────────────────────────────────────────────────────────────────────────────────────────────

def test_1_every_lane_carries_the_one_offer_rule():
    rule = rv.ONE_NEXT_STEP_RULE
    assert "exactly ONE offer" in rule and "say back" in rule and "Never offer two" in rule
    assert rule in dconv.REPLY_DESCRIPTION
    # (2026-12-25) the script lanes: one offer at most, on a first build only (`reply_brief`; off: the rule above)
    from api.services import reply_brief
    script_rule = reply_brief.OFFER_RULE if reply_brief.on() else rule
    assert script_rule in rv.SCRIPT_REPLY_RULES
    assert script_rule in sc.TOOL["input_schema"]["properties"]["reply"]["description"]
    assert script_rule in sjs.TOOL["input_schema"]["properties"]["reply"]["description"]
    assert script_rule in script_reply.REPLY_ASK


def test_1_the_formula_lane_has_no_stacked_offer_rule_left():
    import inspect
    src = inspect.getsource(dconv)
    # the six separate "offer X in one sentence of `reply`" rules stacked into a menu; each now defers to the one offer
    assert "in one sentence of `reply`" not in src
    assert src.count("ONE closing offer of `reply` (never a second offer)") == 5
    # CONTROL: the replacement is really in the prompt the model reads
    assert "ONE closing offer of `reply` (never a second offer)" in dconv.ASKED_TWICE_RULE


# ── 2. HOW TO READ IT ──────────────────────────────────────────────────────────────────────────────────────────────

def test_2_the_legend_is_read_off_the_script():
    items = rv.legend_items(RETEST)
    assert items == ["orange step line = Breakout level", "aqua triangle under the bar = Retest",
                     "green background = Retest bar"]
    # a fully transparent (hidden) plot is never named
    assert not any("Band" in i for i in items)


def test_2_the_legend_is_added_only_when_the_reply_names_no_colour():
    items = rv.legend_items(RETEST)
    line = rv.legend_line("It marks each retest of the breakout level.", items)
    assert line == ("On the chart: orange step line = Breakout level; aqua triangle under the bar = Retest; "
                    "green background = Retest bar.")
    # CONTROL: a reply that already says how to read it gets nothing: never said twice
    assert rv.legend_line("Aqua triangles under the bar mark each retest of the orange level.", items) == ""
    assert rv.legend_line("It marks each retest.", []) == ""


def test_2_a_ternary_colour_and_a_colour_held_in_a_setting_are_both_read():
    src = ('//@version=5\nindicator("x")\nupc = input.color(color.lime, "Up")\n'
           'plot(close - open, "Body", color=close > open ? upc : color.red, style=plot.style_columns)\n')
    assert rv.legend_items(src) == ["lime/red columns = Body"]


def test_2_the_javascript_legend_reads_declared_outputs():
    src = ("indicator({ name: 'x', outputs: { m: { type: 'line', label: 'Midline', color: '#FF9800' }, "
           "s: { type: 'marker', label: 'Signal', color: 'aqua' }, h: { type: 'line' } }, compute() {} })")
    assert rv.legend_items_js(src) == ["orange line = Midline", "aqua marker = Signal"]


def test_2_AT_THE_DOOR_a_first_build_names_what_it_draws(conv, clean_env, model, lane):
    model([writes(RETEST, reply="It marks each retest of the breakout level.", name="Breakout retest")])
    r = ask(conv, "write a pine script that marks retests of the breakout level", accepts=ACCEPTS)
    assert r["ok"] is True and r["turn"] == "script"
    assert "On the chart: orange step line = Breakout level; aqua triangle under the bar = Retest" in r["reply"]


def test_2_AT_THE_DOOR_CONTROL_a_reply_that_names_colours_gets_no_legend(conv, clean_env, model, lane):
    said = "Aqua triangles under the bar mark each retest; the orange step line is the breakout level."
    model([writes(RETEST, reply=said, name="Breakout retest")])
    r = ask(conv, "write a pine script that marks retests of the breakout level", accepts=ACCEPTS)
    assert r["ok"] is True and "On the chart:" not in r["reply"] and r["reply"].startswith(said)


# ── 3. DEFAULTS STATED ─────────────────────────────────────────────────────────────────────────────────────────────

def test_3_the_numbers_the_member_did_not_give_are_named_as_settings(monkeypatch):
    monkeypatch.setenv("DOOR_REPLY_BRIEF", "off")      # (2026-12-25) said only with the switch off (`reply_brief`)
    line = rv.settings_line(RETEST, "mark retests of the breakout level", "It marks each retest.")
    assert line == ("Numbers I chose, all changeable in the indicator's settings: Breakout lookback (bars) 20, "
                    "Retest band % 1.0.")
    # CONTROL: a number the member gave, or the reply already said, is not repeated; a cosmetic setting never is
    gave = rv.settings_line(RETEST, "retests within 1% of a 20 bar breakout", "It marks each retest.")
    assert gave == ""
    said = rv.settings_line(RETEST, "mark retests", "It uses a 20-bar lookback.")
    assert "Breakout lookback" not in said and "Retest band % 1.0" in said
    assert "Line width" not in line


def test_3_no_lane_tells_the_model_not_to_state_the_settings():
    assert "restate the settings" not in script_reply.REPLY_ASK
    from api.services import reply_brief           # (2026-12-25) a default that matters, not every default
    defaults = reply_brief.SETTINGS_RULE if reply_brief.on() else rv.DEFAULTS_RULE
    assert defaults in script_reply.REPLY_ASK
    assert "the inputs or the settings" not in output_budget.BUDGET_NOTE
    assert "Never restate the request or the settings the member gave" in output_budget.BUDGET_NOTE
    assert defaults in sc.TOOL["input_schema"]["properties"]["reply"]["description"]


def test_3_AT_THE_DOOR_an_edit_does_not_restate_the_settings(conv, clean_env, model, lane):
    model([writes(ZIGZAG_8)])
    r = ask(conv, "change it to 8%", script=CARRIED)
    assert r["reply"] == "Changed the deviation to 8%."          # no settings line, no legend of what was drawn before


# ── 4. CANNED LINES ────────────────────────────────────────────────────────────────────────────────────────────────

def test_4_the_unchecked_line_is_the_first_builds_only():
    first = pine_authoring.said_with_disclosure("It marks the pattern.", None, first=True)
    assert first.endswith(pine_authoring.UNCHECKED_LINE)
    # CONTROL: the same words on an edit carry no line
    assert pine_authoring.said_with_disclosure("It marks the pattern.", None, first=False) == "It marks the pattern."


def test_4_AT_THE_DOOR_an_edit_carries_no_unchecked_line_and_no_kept_count(conv, clean_env, model, lane):
    model([writes(ZIGZAG_8)])
    r = ask(conv, "change it to 8%", script=CARRIED)
    assert pine_authoring.UNCHECKED_LINE not in r["reply"] and "Kept " not in r["reply"]


def test_4_the_pivot_sentence_is_not_said_twice():
    src = '//@version=5\nindicator("p")\nn = input.int(10, "Pivot")\nph = ta.pivothigh(high, n, n)\nplot(ph, "P")\n'
    assert reply_claims.pivot_line(src)
    assert reply_claims.pivot_already_said("Pivots are confirmed 10 bars late.", src)
    assert reply_claims.pivot_already_said("Swing highs.", src, prior_source=src)      # an edit that kept the call
    # CONTROL: a reply that says nothing of it, on a first build or after the pivot length moved, gets the sentence
    assert not reply_claims.pivot_already_said("Swing highs.", src)
    assert not reply_claims.pivot_already_said("Swing highs.", src, prior_source=src.replace("(10", "(5"))


def test_4_nothing_in_the_script_changed_is_said_only_when_there_is_a_script():
    extra = {"tokens": {}, "cost_usd": 0, "attempts": 1, "model": "m"}
    with_script = sc.unchanged_answer("It repaints.", contract="c", revision=0, extra=extra, prior=CARRIED)
    assert with_script["reply"] == "It repaints. " + sc.UNCHANGED_LINE
    # CONTROL: an answer with no script behind it is the assistant's words alone
    alone = sc.unchanged_answer("A formula can do that; say the word.", contract="c", revision=0, extra=extra)
    assert alone["reply"] == "A formula can do that; say the word." and sc.UNCHANGED_LINE not in alone["reply"]


# ── 5. "Not included:" ─────────────────────────────────────────────────────────────────────────────────────────────

def test_5_not_included_has_no_leading_no_and_no_unrequested_feature():
    answer = {"not_built": ["No breakout markers or labels", "Alertcondition for retests", "Count of repeat retests"]}
    said = sc.with_not_built("Marks each retest.", answer, "mark retests and count them")
    assert said == "Marks each retest. Not included: count of repeat retests."
    # CONTROL: a member who asked for alerts and labels keeps those items
    asked = sc.with_not_built("Marks each retest.", answer, "mark retests with labels and alert me on each")
    assert asked == ("Marks each retest. Not included: breakout markers or labels; alertcondition for retests; "
                     "count of repeat retests.")


def test_5_the_line_goes_before_the_closing_offer():
    said = sc.with_not_built("Marks each retest. Want them numbered?", {"not_built": ["the order book"]}, "x")
    assert said == "Marks each retest. Not included: the order book. Want them numbered?"


def test_5_the_not_built_rule_asks_only_for_the_members_own_parts():
    assert sc.TOOL["input_schema"]["properties"]["not_built"]["description"] == rv.NOT_BUILT_RULE
    assert sjs.TOOL["input_schema"]["properties"]["not_built"]["description"] == rv.NOT_BUILT_RULE
    assert "OWN words" in rv.NOT_BUILT_RULE and "never a caveat" in rv.NOT_BUILT_RULE
    assert "EVERY part" not in rv.NOT_BUILT_RULE


def test_5_the_older_heading_is_still_read_as_the_same_line():
    from api.services import data_catalogue as cat
    families = cat.actions_asked("text me")
    old = cat.with_actions_line("Built. This does not: tick data.", families)
    assert old.count("This does not:") == 1 and "Not included:" not in old           # joined, never a second line
    new = cat.with_actions_line("Built.", families)
    assert new.startswith("Built. Not included: ")


# ── 6. NO JARGON ───────────────────────────────────────────────────────────────────────────────────────────────────

def test_6_the_plain_words_rule_is_in_every_script_prompt():
    assert rv.PLAIN_WORDS_RULE in sc.TOOL["input_schema"]["properties"]["reply"]["description"]
    assert rv.PLAIN_WORDS_RULE in sjs.TOOL["input_schema"]["properties"]["reply"]["description"]
    assert rv.PLAIN_WORDS_RULE in script_reply.REPLY_SYSTEM


@pytest.mark.parametrize("leak, plain", [
    ("This engine does not serve polyline, so I drew lines.", "UCT's charts do not support polyline, so I drew lines."),
    ("A formula on this door can only take a median.", "A formula here can only take a median."),
    ("It is outside UCT's bar store.", "It is outside UCT's price data."),
    ("Earnings are not served to scripts.", "Earnings are not available to scripts."),
])
def test_6_the_commonest_leaks_are_swapped(leak, plain):
    assert rv.plain_words(leak) == plain


def test_6_CONTROL_plain_text_and_the_members_own_words_are_left_alone():
    plain = "It marks each close above the 20-day high."
    assert rv.plain_words(plain) is plain or rv.plain_words(plain) == plain
    assert rv.plain_words("This engine does not serve it.", "why does this engine does not serve it?") == (
        "This engine does not serve it.")


# ── 7. EDIT REPLIES SHORT ──────────────────────────────────────────────────────────────────────────────────────────

def test_7_the_edit_task_asks_for_what_changed_only():
    assert rv.EDIT_SHORT_RULE in sc.EDIT_TASK and "only what changed and its new value" in rv.EDIT_SHORT_RULE


# ── 8. NOTHING CUT OR GARBLED ──────────────────────────────────────────────────────────────────────────────────────

def test_8_a_door_line_never_cuts_the_models_words():
    words = ("It marks each retest. " * 40)[:pine_authoring.REPLY_MAX_CHARS].rstrip()
    said = sc.said_with_line(words, "Estimates, not read values: x.")
    assert said == words + " Estimates, not read values: x."
    # CONTROL: past the reply's limit AND the door lines' allowance, the text is fitted (never the line)
    huge = "word " * 400
    capped = sc.said_with_line(huge, "LINE.")
    assert capped.endswith(" LINE.") and len(capped) <= pine_authoring.REPLY_MAX_CHARS + rv.DOOR_LINES_ALLOWANCE


def test_8_a_not_built_item_is_cut_at_a_whole_word():
    item = "the full per-episode recovery history for every drawdown " * 4
    (got,) = sc.not_built_of({"not_built": [item]})
    assert len(got) <= 140 and item.startswith(got) and item[len(got)] == " "


def test_8_decimals_and_names_survive_the_drawing_cap_check():
    reply = "It marks a bar within 0.5% of the level. The bar.alert() message names the level."
    assert sjs.without_false_drawing_limit(reply, "const x = 1") is reply          # nothing dropped: unchanged
    # CONTROL: a false cap is still taken out, and the decimal next to it is whole
    capped = "Only the last 50 labels are kept. It marks a bar within 0.5% of the level."
    assert sjs.without_false_drawing_limit(capped, "bar.label(1)") == "It marks a bar within 0.5% of the level."


def test_8_a_long_reply_is_fitted_at_a_sentence_never_mid_word():
    text = "It marks each retest within 0.5% of the level. " * 20
    got = rv.fit(text, 120)
    assert got.endswith("level.") and "0. 5" not in got


# ── 9. REFUSALS AND TIMEOUTS ───────────────────────────────────────────────────────────────────────────────────────

def test_9_a_refused_build_is_said_in_the_first_person_with_a_way_forward():
    said = dconv.REFUSALS["envelope:within-off-by-one"]
    assert said == ("I looked back one bar more than the number of bars you asked for, so I changed nothing. "
                    + dconv.REFUSAL_WAY_FORWARD)
    # the model's repair still reads the audit sentence (third person): never "I" to the model
    assert dconv._Refused("envelope:within-off-by-one", "d").for_model().startswith(
        "[envelope:within-off-by-one] the assistant looked back")
    # CONTROL: a sentence that is not about the assistant is left as it is
    assert dconv.member_voice("a formula can read the weekly timeframe") == "a formula can read the weekly timeframe"


def test_9_the_timeout_says_what_to_do_next():
    assert dconv.REFUSALS["internal:timeout"] == dconv.TOOK_TOO_LONG
    # (2026-12-12, coordinator's ruling) never "just the main part first" over a request with one part; a second try can work
    assert dconv.TOOK_TOO_LONG.startswith("I ran out of time") and "Try it again" in dconv.TOOK_TOO_LONG
    assert "main part" not in dconv.TOOK_TOO_LONG


# ⭐ (2026-12-20, HL1220 long_conversation-D001 / volume-D003, set N N535 x3) the assistant's closing offer stays the last
# thing read, whatever door lines were appended after it
_N535 = ("A pullback touching the fast EMA arms a trade. Results include no commissions or slippage. "
         "Want a flatten-at-the-close rule so no trade is held overnight?")
_DOOR = "On the last 4019 5-minute bars, ending 12 Dec, the table reads Trades 50, Win rate 46.00%."


def test_the_closing_offer_is_moved_back_after_a_door_line_appended_behind_it():
    offer = rv.closing_offer(_N535)
    assert offer == "Want a flatten-at-the-close rule so no trade is held overnight?"
    out = rv.offer_last(f"{_N535} {_DOOR}", offer)
    assert out.endswith(offer)
    assert _DOOR in out and out.index(_DOOR) < out.index(offer)
    assert "  " not in out


def test_CONTROL_no_offer_or_already_last_is_unchanged():
    assert rv.closing_offer("Draws the 20-day high. It turns green on a break.") is None
    assert rv.offer_last(f"{_N535}", rv.closing_offer(_N535)) == _N535
    assert rv.offer_last(f"Plain reply. {_DOOR}", None) == f"Plain reply. {_DOOR}"


def test_the_javascript_lane_keeps_its_offer_last():
    import inspect
    from api.services import script_js_conversation as sjs
    code = inspect.getsource(sjs)
    taken, put = code.find("offer = reply_voice.closing_offer(said)"), code.find("said = reply_voice.offer_last(said, offer)")
    assert 0 < taken < put < code.find("once = reply_says_once.once(said, message, turns)")

"""(2026-12-03, the frontier evaluation set and the sealed variety set) HOW A FORMULA IS COMPOSED FROM THE WORDS.

Each class is a RULE the assistant is given (with the door's facts where it can work them out) and, where the door can
see it structurally, a read-back line. Every rail has its CONTROL. Texts are paraphrases written here by hand (the
repository is public); no paid calls: the door tests use the scripted stub model of ``test_p2_truth_server``.

  E. A length in days on a weekly or monthly chart is settled by its words: a WINDOW gets the count in this chart's
     bars, an indicator's PERIOD keeps its number, a window under two bars is said to be too short, a count ("3 days
     in a row") is no length (`day_lengths_above_a_day`); the chart's fact and the instructions say it is never asked.
  F. An event in two steps ("over 27, then back under 26.5") is held as an event by `check_event_words`; two levels
     the same way are tiers of a state; the instructions say which way a cross in a zone goes.
  J. Every listed condition is built, and a candle-shape test that measures parts of the bar holds a flat bar out.
  K. An edit that turns an output from a state into an event under a visible two-colour reader: the door
     says which readers were left as they were (`definition_composition.consumer_lines`); the instructions say to
     settle each reader.
  I. A named formula that follows one form of several hands the assistant that form, never for a member's variant.
  H2. A UCT read measures its own window (`data_catalogue.WINDOW_RULE`), in the catalogue every lane carries.
"""
from __future__ import annotations

import copy

import pytest

from api.services import data_catalogue as cat
from api.services import definition_composition as comp
from api.services import definition_conversation as dc
from api.services import door_member_spec as spec
from api.services import named_indicators as ni
from tests.test_p2_truth_server import call, conv, emits, empty_view, env, model, num, out, view  # noqa: F401
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

WEEKLY = {"sym": "SPY", "tf": "W"}
MONTHLY = {"sym": "SPY", "tf": "M"}
DAILY = {"sym": "SPY", "tf": "D"}
FIVE = {"sym": "SPY", "tf": "5"}
CLOSE = {"type": "series", "name": "close"}


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def back(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


# ── E. a length in days on a weekly or monthly chart ────────────────────────────────────────────────────────────────

ASK_W = "the 200 day simple average on this weekly chart"


def test_E_THE_FINDING_the_door_hands_the_weekly_count_for_a_length_in_days():
    got = comp.day_lengths_above_a_day(ASK_W, WEEKLY)
    assert got == {"day_lengths_above_a_day": [{"days": 200, "bars": 40,
                                                 "say": "about 200 trading days = about 40 weekly bars"}]}


def test_E_a_monthly_chart_counts_about_21_trading_days_a_month_and_says_about():
    got = comp.day_lengths_above_a_day("a 50 day high and a 200 day line", MONTHLY)["day_lengths_above_a_day"]
    assert [(r["days"], r.get("bars")) for r in got] == [(50, 2), (200, 10)]
    assert got[1]["say"] == "about 200 trading days = about 10 monthly bars"


#: ⭐⭐ (final delta of #3848, C1: SIMPLIFIED) the door no longer says window or period. Each round of word rules
#: found another phrasing read the wrong way ("2 ATR above the 50 day" made the 50 a period: a 50-week line). An
#: indicator's period and a window get the SAME fact; the model decides by `DAYS_ABOVE_A_DAY_RULE`
@pytest.mark.parametrize("period_words, window_words", [
    ("the 14 day RSI", "the 14 day sma"), ("a 14 day rsi", "a 14 day high"), ("rsi over 14 days", "14 day return"),
    ("ATR (14 day)", "the 14 day, then back below it"),
])
def test_E_C1_a_period_and_a_window_get_the_same_fact_and_no_kind(period_words, window_words):
    period = comp.day_lengths_above_a_day(period_words, WEEKLY)
    window = comp.day_lengths_above_a_day(window_words, WEEKLY)
    assert period == window == {"day_lengths_above_a_day": [
        {"days": 14, "bars": 3, "say": "about 14 trading days = about 3 weekly bars"}]}


C1_PHRASINGS = [
    ("2 ATR above the 50 day", 50, 10), ("ATR stop under the 20 day", 20, 4),
    ("price more than 3 ATR from the 50 day", 50, 10), ("atr multiple off the 21 day", 21, 4),
    ("price above the 200 day, RSI over 50", 200, 40), ("the 50 day, with RSI under 30", 50, 10),
    ("mark when RSI is above 70 and price is above its 50 day", 50, 10),
]


@pytest.mark.parametrize("words, days, bars", C1_PHRASINGS)
def test_E_C1_each_length_beside_an_indicator_word_is_handed_its_bar_count_never_a_kind(words, days, bars):
    row, = comp.day_lengths_above_a_day(words, WEEKLY)["day_lengths_above_a_day"]
    assert row == {"days": days, "bars": bars, "say": f"about {days} trading days = about {bars} weekly bars"}
    assert "kind" not in row and "period" not in row["say"] and "keep" not in row["say"]


def test_E_two_lengths_are_two_facts_each_once():
    got = comp.day_lengths_above_a_day("a 14 day and 28 day RSI over the 14 day sma", WEEKLY)
    assert [(r["days"], r["bars"]) for r in got["day_lengths_above_a_day"]] == [(14, 3), (28, 6)]


@pytest.mark.parametrize("words, chart, n, under", [
    ("a 3 day low on this weekly chart", WEEKLY, 3, "one bar"),     # under one bar
    ("the 7 day high", WEEKLY, 7, "two bars"),                      # one bar once rounded: under two
    ("a 10 day average", MONTHLY, 10, "one bar"),                   # under one month
    ("a 30 day average", MONTHLY, 30, "two bars"),                  # one month once rounded: under two
])
def test_E_a_length_under_two_bars_of_this_chart_gets_no_count_and_is_said_to_be_too_short(words, chart, n, under):
    row, = comp.day_lengths_above_a_day(words, chart)["day_lengths_above_a_day"]
    assert row["days"] == n and row["too_short"] is True and "bars" not in row
    assert row["say"].startswith(f"shorter than {under} of this chart (one ") and "offer the daily chart" in row["say"]


@pytest.mark.parametrize("words, chart", [
    (ASK_W, DAILY),                                        # a daily chart: N bars ARE N days
    ("the 200 day", DAILY),                                # the bare line on a daily chart: no note
    (ASK_W, FIVE),                                         # below a day: the daily read's own notes
    (ASK_W, {"sym": "SPY"}),                               # a chart that does not say its timeframe
    ("the 200 bar average on this weekly chart", WEEKLY),  # bars named: this chart's bars
    ("a 40 week average", WEEKLY),                         # no length in days
    ("what was the close 3 days ago", WEEKLY),             # a look-back, not a length
    ("up 3 days in a row", WEEKLY),                        # a count of bars, not a window
    ("mark 4 days straight of gains", MONTHLY),            # a count
    ("close higher 10 days running", WEEKLY),              # a count
])
def test_E_CONTROL_nothing_is_handed_where_no_length_in_days_meets_a_weekly_or_monthly_chart(words, chart):
    assert comp.day_lengths_above_a_day(words, chart) == {}


@pytest.mark.parametrize("chart, per, unit", [(WEEKLY, "5", "weeks"), (MONTHLY, "21", "months")])
def test_E_the_charts_own_fact_says_a_length_in_days_is_never_a_question(chart, per, unit):
    said = dc.chart_turn_notes(chart)["this_chart"]["a_day"]
    assert "never a question" in said and f"about N days / {per}" in said and unit in said
    assert "an indicator's period keeps its number" in said


def test_E_CONTROL_a_daily_charts_fact_is_unchanged():
    assert "a_day" not in dc.chart_turn_notes(DAILY)["this_chart"]


def test_E_the_instructions_settle_days_on_a_weekly_chart(conv):
    prompt = conv.system_prompt()
    assert comp.DAYS_ABOVE_A_DAY_RULE in prompt and comp.DAYS_ABOVE_A_DAY_RULE in conv.THIS_CHART_RULE
    assert "never ask whether the member meant this chart's bars or days" in prompt
    assert "the 200 day average on a weekly chart is sma(close, 40)" in prompt
    assert "keeps the member's number as its length on this chart's bars" in prompt
    assert "is a count of bars, not a window" in prompt and "SHORTER than two of this chart's bars" in prompt
    # (C1) the MODEL decides window or period: the instruction and its examples
    assert "YOU decide what each length is" in prompt
    assert "A length that is a WINDOW OVER TIME (an average, a highest or lowest, a return or change, a look-back, " \
           "a holding span) uses that bar count" in prompt
    assert "An indicator's OWN PERIOD (RSI, ATR, a stochastic, CCI, ADX and the like) keeps" in prompt
    assert "\"2 ATR above the 50 day\": the 50 is a window, sma(close, 10) + 2 * atr(14), and ATR's own period is " \
           "separate" in prompt
    assert "\"price above the 200 day and RSI above 50\": the 200 is a window, close > sma(close, 40)" in prompt
    assert "\"the 14 day RSI\" is rsi(close, 14) on weekly bars" in prompt


def test_E_AT_THE_DOOR_the_turn_carries_the_weekly_count_from_the_first_call(conv, clean_env, model):
    client = model([emits(env(0, [{"op": "create", "name": "40-week SMA", "placement": "price", "primary": "o0",
                                   "outputs": [{"key": "o0", "tree": call("sma", CLOSE, num(40))}]}]))])
    r = conv.converse(ASK_W, user_id="u1", view=empty_view(0), chart=WEEKLY)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    first = client.calls[0]["messages"][0]["content"]
    assert '"day_lengths_above_a_day"' in first and '"bars": 40' in first


def test_E_AT_THE_DOOR_CONTROL_a_daily_turn_carries_no_weekly_count(conv, clean_env, model):
    client = model([emits(env(0, [{"op": "create", "name": "SMA 200", "placement": "price", "primary": "o0",
                                   "outputs": [{"key": "o0", "tree": call("sma", CLOSE, num(200))}]}]))])
    r = conv.converse(ASK_W, user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "day_lengths_above_a_day" not in client.calls[0]["messages"][0]["content"]


# ── F. an event in two steps; a cross in a zone ─────────────────────────────────────────────────────────────────────

EVENT_GATE = "envelope:event-as-state"
MASS = call("sum", op("/", call("ema", op("-", S("high"), S("low")), N(9)),
                      call("ema", call("ema", op("-", S("high"), S("low")), N(9)), N(9))), N(25))
#: every bar under 26.5 within 25 bars of a reading over 27: the state the frontier run built
WINDOW_STATE = op("&&", op("<", MASS, N(26.5)), op(">", call("highest", MASS, N(25)), N(27)))
#: the bar it crosses back under 26.5, with a reading over 27 in the 25 bars before
SECOND_STEP = op("&&", call("crossUnder", MASS, N(26.5)),
                 op("<", back(1, call("barssince", op(">", MASS, N(27)), N(100))), N(25)))


def bulge_patch(tree, label="Bulge"):
    return env(1, [{"op": "add_output", "key": "bulge", "label": label, "tree": tree},
                   {"op": "set_marker", "output": "bulge", "shape": "arrowDown", "position": "aboveBar"}],
               reply="Marked.")


TWO_STEPS = [
    "mark the reversal bulge: over 27 then back under 26.5",
    "arrow when it climbs over 27 and later falls back below 26.5",
    "dot on the bar it drops back under 26.5 after being above 27",
    "signal when it falls back below 26.5 after a reading over 27",
    "mark it: above 27, then below 26.5",                  # the opposite way, after ", then" (one clause now)
]


@pytest.mark.parametrize("words", TWO_STEPS)
def test_F_THE_FINDING_an_event_in_two_steps_built_as_a_window_state_is_held(words):
    got = refused_by(dc.check_event_words, bulge_patch(WINDOW_STATE), words)
    assert got is not None and got.gate == EVENT_GATE
    assert "back below B after above A: crossUnder(x, B)" in got.detail


@pytest.mark.parametrize("words", TWO_STEPS)
def test_F_CONTROL_the_second_step_as_a_cross_passes(words):
    assert refused_by(dc.check_event_words, bulge_patch(SECOND_STEP), words) is None


@pytest.mark.parametrize("words", [
    "shade every bar while it stays above 27 then back below 26.5",   # every bar asked for, in the same clause
    "mark the bars where it is below 26.5 with a reading above 27",    # no event word at all
    "colour the line green above 27 and red below 26.5",               # a colour, never an event
    "then add a second line below it",                                 # "then ... below" with no move back
    "a dot below 30 then below 20 a bigger dot",                       # tiers of a state: the same way twice
    "mark it when below 30, then below 20 with a red one",             # tiers, after ", then"
    "dots above 70 then above 80 in a brighter colour",                # tiers upward
])
def test_F_CONTROL_words_that_ask_for_a_state_hold_nothing(words):
    assert refused_by(dc.check_event_words, bulge_patch(WINDOW_STATE, label="Zone"), words) is None


MACD = call("macd", CLOSE, N(12), N(26))
MACD_ABOVE_SIGNAL = op(">", MACD, call("ema", MACD, N(9)))


def test_F_R2_an_earlier_event_keeps_its_own_clause_before_a_then_that_is_no_two_step_level():
    # (re-review of #3848, R2) ", then" stays joined only before "then (back) below/above <level>"; here the joined
    # clause would carry "while" and hide the cross the member asked to mark
    words = "mark when MACD crosses its signal, then color the bars green while above zero"
    assert dc.event_clauses(words) == ["mark when MACD crosses its signal"]
    got = refused_by(dc.check_event_words, bulge_patch(MACD_ABOVE_SIGNAL, label="MACD cross"), words)
    assert got is not None and got.gate == EVENT_GATE


def test_F_N1_then_back_below_it_is_the_second_step_of_one_event_clause():
    # (final delta of #3848, N1) "then BACK below it" joins its clause like "then back below 26.5"; without "back" a
    # pronoun after ", then" is a new clause ("then below it add a line")
    assert dc.event_clauses("mark when price crosses above the 50 day, then back below it") == [
        "mark when price crosses above the 50 day, then back below it"]
    assert dc.event_clauses("mark when price crosses above the 50 day, then below it add a line") == [
        "mark when price crosses above the 50 day"]


def test_F_the_instructions_say_a_cross_in_a_zone_is_its_usual_direction_and_an_event_in_two_steps(conv):
    prompt = conv.system_prompt()
    assert comp.EVENT_SHAPES_RULE in prompt
    assert "the level says WHERE the cross happens, never which way" in prompt
    assert "crossOver(k, d) && k < 20" in prompt and "crossUnder(k, d) && k > 80" in prompt
    assert "Never x < 26.5 && highest(x, N) > 27" in prompt and "are tiers of a state, not two steps" in prompt
    # it sits with the event rule it extends
    assert prompt.index("  AN EVENT (") < prompt.index("  AN EVENT IN TWO STEPS")


# ── J. every condition the member lists ──────────────────────────────────────────────────────────────────────────────

def test_J_the_instructions_keep_every_listed_condition_and_hold_a_flat_bar_out_of_a_candle_shape(conv):
    prompt = conv.system_prompt()
    assert comp.LISTED_CONDITIONS_RULE in prompt
    assert "EVERY CONDITION THE MEMBER LISTS IS IN THE BUILD" in prompt
    assert "Never drop one because it looks redundant" in prompt
    assert "open = high = low = close makes every part 0" in prompt and "Add high > low to it" in prompt
    assert "unless the member's shape counts a flat bar (a four-price doji)" in prompt
    # beside the rule it belongs with: the member's spec wins
    assert prompt.index("THE MEMBER'S EXPLICIT SPEC WINS") < prompt.index("EVERY CONDITION THE MEMBER LISTS")


# ── K. an edit that turns a state into an event (or back) under a two-colour reader ─────────────────────────────────

STATE = op(">", CLOSE, call("ema", CLOSE, N(21)))
OTHER_STATE = op(">", CLOSE, call("sma", CLOSE, N(50)))
EVENT = call("crossOver", CLOSE, call("ema", CLOSE, N(21)))


def _with(o, **presentation):
    o = dict(o)
    o["presentation"] = {**o["presentation"], **presentation}
    return o


def consumer_view(bull=STATE, paint_own=False, fill_when=True, rule_when=False, fill_hidden=False):
    """A line and its slow twin, the fill between them coloured by a hidden yes/no (`bull`), the candles painted by
    `bull` (two colours unless `paint_own`)."""
    fast = out("fast", call("ema", CLOSE, N(9)), label="EMA 9", type_="series")
    slow = out("slow", call("ema", CLOSE, N(21)), label="EMA 21", type_="series")
    if fill_when:
        fast = _with(fast, hidden=fill_hidden,
                     fill={"with": "slow", "when": "bull", "colorAbove": "#089981", "colorBelow": "#F23645"})
    if rule_when:
        slow = _with(slow, colorRule={"rule": "condition", "when": "bull", "up": "#089981", "down": "#F23645"})
    b = _with(out("bull", bull, label="Bull"), hidden=True,
              paints=[{"channel": "barcolor", "color": "#089981", "own": paint_own}])
    outs = [fast, slow, b,
            {"key": "fast_fc", "role": "cloud-column", "of": "fast", "type": "condition", "primary": False}]
    return view(1, outs, name="Trend")


def retree(tree=EVENT, *more):
    return env(1, [{"op": "set_output_tree", "output": "bull", "tree": tree}, *more], reply="Bull now marks the cross.")


TO_EVENT = ('"Bull" is now an event (true on single bars, not runs); the fill between EMA 9 and EMA 21 and the candle '
            'colour in two colours were left as they were, so a second colour there now covers nearly every bar.')


def test_K_THE_FINDING_a_helper_made_an_event_names_every_visible_two_colour_reader_left_as_it_was():
    assert comp.consumer_lines(retree(), consumer_view()) == [TO_EVENT]


def test_K_a_line_coloured_by_it_is_a_reader_too():
    lines = comp.consumer_lines(retree(), consumer_view(paint_own=True, rule_when=True, fill_when=False))
    assert lines == ['"Bull" is now an event (true on single bars, not runs); the colour of EMA 21 was left as it was, '
                     'so a second colour there now covers nearly every bar.']


def test_K_N5_a_rule_that_reads_a_setting_is_judged_at_the_settings_default():
    # (re-review of #3848, N5) the view's settings at their defaults, as check_event_words reads them: without them the
    # probe cannot read the old rule and the flip goes unsaid
    v = consumer_view(bull=op(">", CLOSE, call("ema", CLOSE, S("len"))))
    v["definition"]["memberInputs"] = [{"key": "len", "type": "number", "default": 21, "label": {"untrusted_text": "Len"}}]
    assert comp.consumer_lines(retree(), v) == [TO_EVENT]


def test_K_a_clause_added_rewrites_the_rule():
    patch = env(1, [{"op": "add_clause", "output": "bull", "join": "and", "tree": EVENT}], reply="Done.")
    assert comp.consumer_lines(patch, consumer_view(paint_own=True)) == [
        '"Bull" is now an event (true on single bars, not runs); the fill between EMA 9 and EMA 21 was left as it '
        'was, so a second colour there now covers nearly every bar.']


def test_K_a_clause_removed_is_read_off_its_clause_id():
    # the schema's shape: remove_clause carries the clause id, never an output
    patch = env(1, [{"op": "remove_clause", "clause": "bull#1"}], reply="Done.")
    lines = comp.consumer_lines(patch, consumer_view(bull=op("||", EVENT, STATE), paint_own=True))
    assert lines == ['"Bull" is now an event (true on single bars, not runs); the fill between EMA 9 and EMA 21 was '
                     'left as it was, so a second colour there now covers nearly every bar.']
    assert comp.clause_output("bull#0.1") == "bull" and comp.clause_output("bull") is None


def test_K_CONTROL_what_the_change_itself_settles_is_not_said():
    settled = retree(EVENT, {"op": "set_fill", "output": "fast", "with": "slow"},
                     {"op": "remove_paint", "output": "bull", "channel": "barcolor"})
    assert comp.consumer_lines(settled, consumer_view()) == []


@pytest.mark.parametrize("patch, v", [
    (retree(STATE), consumer_view()),                                          # the same tree: nothing changed
    (retree(OTHER_STATE), consumer_view()),                                    # a state for a state: same kind
    (retree(), consumer_view(paint_own=True, fill_when=False)),                # a one-colour paint follows it
    (retree(), consumer_view(paint_own=True, fill_hidden=True)),               # a hidden reader draws nothing
    (env(1, [{"op": "set_slot", "slot": "bull#1.1", "value": 30}]), consumer_view()),   # a number moved
    (env(1, [{"op": "add_output", "key": "bear", "tree": EVENT}]), consumer_view()),     # a NEW output
    (retree(), empty_view(1)),                                                 # nothing on the chart yet
    # (re-review of #3848, N4) an event made a state is not the documented failure: nothing is said
    (retree(STATE), consumer_view(bull=EVENT, rule_when=True)),
])
def test_K_CONTROL_nothing_is_said_where_no_visible_two_colour_reader_meets_a_change_of_kind(patch, v):
    assert comp.consumer_lines(patch, v) == []


def test_K_CONTROL_a_helper_column_is_never_a_rewritten_output_even_where_a_fill_reads_it():
    # a helper column is re-derived from its owner (the view shows it with a `role`): an op naming it rewrites
    # nothing the member wrote, and the door says nothing of it
    v = consumer_view(paint_own=True, fill_when=False)
    v["definition"]["outputs"][3]["tree"] = STATE
    slow = next(o for o in v["definition"]["outputs"] if o["key"] == "slow")
    slow["presentation"]["fill"] = {"with": "fast", "when": "fast_fc", "colorAbove": "#089981", "colorBelow": "#F23645"}
    patch = env(1, [{"op": "set_output_tree", "output": "fast_fc", "tree": EVENT}])
    assert comp.consumer_lines(patch, v) == []


def test_K_a_reader_that_goes_away_is_not_said():
    gone = retree(EVENT, {"op": "remove_output", "output": "fast"})
    assert comp.consumer_lines(gone, consumer_view(paint_own=True)) == []


def test_K_the_instructions_say_to_settle_each_reader_of_an_edited_output(conv):
    prompt = conv.system_prompt()
    assert comp.CONSUMERS_RULE in prompt
    assert "`own: false` paints a SECOND colour on every bar it is false" in prompt
    assert "Update each one to the new rule, or keep it on purpose, and say which in `reply`" in prompt


def test_K_AT_THE_DOOR_the_reply_says_what_reads_the_output_whose_kind_changed(conv, clean_env, model):
    model([emits(retree())])
    r = conv.converse("make bull only the cross bar", user_id="u1", view=consumer_view(), chart=DAILY)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert r["reply"] == "Bull now marks the cross. " + TO_EVENT


def test_K_AT_THE_DOOR_CONTROL_a_new_indicator_reply_is_untouched(conv, clean_env, model):
    model([emits(env(0, [{"op": "create", "name": "EMA", "placement": "price", "primary": "o0",
                          "outputs": [{"key": "o0", "tree": call("ema", CLOSE, num(9))}]}], reply="Built it."))])
    r = conv.converse("ema 9", user_id="u1", view=empty_view(0), chart=DAILY)
    # (2026-12-11) a first build also names its settings (`reply_voice_shape`); the consumer lines say nothing here
    assert r["ok"] is True and r["reply"].split(" You can change these in Create Indicator, in this indicator's settings:")[0] == "Built it."


# ── I. a named formula that follows one form of several ─────────────────────────────────────────────────────────────

def test_I_THE_FINDING_trix_hands_its_form_and_a_rule_to_say_the_scale():
    term = dc._named_term(ni.entry("trix"))
    assert term["rule"] == dc.NAMED_RULE                              # the checked formula rule is unchanged
    assert term["form"].startswith("10,000 x the one-bar change of a triple EMA of the log of price.")
    assert "percent change" in term["form"]
    assert term["form_rule"] == comp.NAMED_FORM_RULE and "say in `reply`" in term["form_rule"]
    assert "TRIX" not in comp.NAMED_FORM_RULE                         # one rule for every such entry


def test_I_CONTROL_every_checked_entry_that_follows_no_capture_hands_no_form():
    entries = [e for e in ni.entries() if ni.passes(e)]
    follows = {e["id"] for e in entries if ni.follows_a_capture(e)}
    assert follows == {"trix", "detrended_price_oscillator"}
    others = [e for e in entries if e["id"] not in follows]
    assert len(others) > 50, "the library read no entries: the control is vacuous"
    for e in others:
        term = dc._named_term(e)
        assert "form" not in term and "form_rule" not in term, e["id"]
    for name in follows:
        assert "form" in dc._named_term(ni.entry(name)), name


def test_I_CONTROL_a_members_variant_is_never_described_as_the_captured_form():
    e = ni.entry("trix")
    asked = spec.variant_of("TRIX using SMAs", e)
    assert asked is not None
    v = spec.variant_entry(e, asked)
    assert v.get("variant") and comp.named_form(v) == {} and "form" not in dc._named_term(v)


def test_I_CONTROL_a_form_not_graded_equal_is_never_handed():
    e = copy.deepcopy(ni.entry("trix"))
    e["evidence"]["capture"]["grade"] = "CLOSE"
    assert comp.named_form(e) == {}


# ── H2. a UCT read measures its own window ───────────────────────────────────────────────────────────────────────────

def test_H2_every_lane_is_told_a_read_measures_its_own_window(conv):
    text = cat.index_text()
    assert text.endswith(cat.WINDOW_RULE) and text in conv.system_prompt()
    assert "in at least 7 of the last 10 years" in cat.WINDOW_RULE and "never stand the read in for it" in cat.WINDOW_RULE
    assert "-YB1 to -YB3" in cat.WINDOW_RULE                          # a financial figure reads its period variants


def test_H2_the_seasonality_read_says_it_is_every_past_year():
    means = {r["ticker"]: r["means"] for r in cat.index(None)["reads"]}
    assert "past years" in means["SCR:SEAS_MONTH_UP_PCT"]

"""(2026-12-03, the frontier evaluation set and the sealed variety set) HOW A FORMULA IS COMPOSED FROM THE WORDS.

Each class is a RULE the assistant is given (with the door's facts where it can work them out) and, where the door can
see it structurally, a read-back line. Every rail has its CONTROL. Texts are paraphrases written here by hand (the
repository is public); no paid calls: the door tests use the scripted stub model of ``test_p2_truth_server``.

  E. A length in days on a weekly or monthly chart is settled by its unit: the door hands the count in this chart's
     bars (`day_lengths_above_a_day`), the chart's fact says it is never a question, and the instructions say so.
  F. An event in two steps ("over 27, then back under 26.5") is held as an event by `check_event_words`; the
     instructions say how to write it, and which way a cross in a zone goes ("%K crosses %D below 20" is K over D).
  J. Every listed condition is built, and a candle-shape test that measures parts of the bar holds a flat bar out.
  K. An edit to an output other elements read: the door says which visible elements read it and were left as they
     were (`definition_composition.consumer_lines`), and the instructions say to settle each one.
  I. A named formula that follows one form of several hands the assistant that form and a rule to say its scale.
  H2. A UCT read measures its own window (`data_catalogue.WINDOW_RULE`), in the catalogue every lane carries.
"""
from __future__ import annotations

import pytest

from api.services import data_catalogue as cat
from api.services import definition_composition as comp
from api.services import definition_conversation as dc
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
    assert got == {"day_lengths_above_a_day": [{"days": 200, "bars": 40, "say": "40 weeks, the same span as 200 trading days"}]}


def test_E_a_monthly_chart_counts_about_21_trading_days_a_month_and_says_about():
    got = comp.day_lengths_above_a_day("a 50 day and a 200 day line", MONTHLY)["day_lengths_above_a_day"]
    assert [(r["days"], r["bars"]) for r in got] == [(50, 2), (200, 10)]
    assert got[1]["say"] == "10 months, about 200 trading days"


@pytest.mark.parametrize("words, chart", [
    (ASK_W, DAILY),                                       # a daily chart: N bars ARE N days
    (ASK_W, FIVE),                                        # below a day: the daily read's own notes
    (ASK_W, {"sym": "SPY"}),                              # a chart that does not say its timeframe
    ("the 200 bar average on this weekly chart", WEEKLY),  # bars named: this chart's bars
    ("a 40 week average", WEEKLY),                        # no length in days
    ("what was the close 3 days ago", WEEKLY),            # a look-back, not a length
])
def test_E_CONTROL_nothing_is_handed_where_no_length_in_days_meets_a_weekly_or_monthly_chart(words, chart):
    assert comp.day_lengths_above_a_day(words, chart) == {}


@pytest.mark.parametrize("chart, per, unit", [(WEEKLY, "5", "weeks"), (MONTHLY, "21", "months")])
def test_E_the_charts_own_fact_says_a_length_in_days_is_never_a_question(chart, per, unit):
    said = dc.chart_turn_notes(chart)["this_chart"]["a_day"]
    assert "never a question" in said and f"N days / {per}" in said and unit in said


def test_E_CONTROL_a_daily_charts_fact_is_unchanged():
    assert "a_day" not in dc.chart_turn_notes(DAILY)["this_chart"]


def test_E_the_instructions_settle_days_on_a_weekly_chart(conv):
    prompt = conv.system_prompt()
    assert comp.DAYS_ABOVE_A_DAY_RULE in prompt and comp.DAYS_ABOVE_A_DAY_RULE in conv.THIS_CHART_RULE
    assert "never ask whether they meant this chart's bars or days" in prompt
    assert "the 200 day average on a weekly chart is sma(close, 40)" in prompt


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
])
def test_F_CONTROL_words_that_ask_for_a_state_hold_nothing(words):
    assert refused_by(dc.check_event_words, bulge_patch(WINDOW_STATE, label="Zone"), words) is None


def test_F_the_instructions_say_a_cross_in_a_zone_is_its_usual_direction_and_an_event_in_two_steps(conv):
    prompt = conv.system_prompt()
    assert comp.EVENT_SHAPES_RULE in prompt
    assert "the level says WHERE the cross happens, never which way" in prompt
    assert "crossOver(k, d) && k < 20" in prompt and "crossUnder(k, d) && k > 80" in prompt
    assert "Never x < 26.5 && highest(x, N) > 27" in prompt
    # it sits with the event rule it extends
    assert prompt.index("  AN EVENT (") < prompt.index("  AN EVENT IN TWO STEPS")


# ── J. every condition the member lists ──────────────────────────────────────────────────────────────────────────────

def test_J_the_instructions_keep_every_listed_condition_and_hold_a_flat_bar_out_of_a_candle_shape(conv):
    prompt = conv.system_prompt()
    assert comp.LISTED_CONDITIONS_RULE in prompt
    assert "EVERY CONDITION THE MEMBER LISTS IS IN THE BUILD" in prompt
    assert "Never drop one because it looks redundant" in prompt
    assert "open = high = low = close makes every part 0" in prompt and "Add high > low to it" in prompt
    # beside the rule it belongs with: the member's spec wins
    assert prompt.index("THE MEMBER'S EXPLICIT SPEC WINS") < prompt.index("EVERY CONDITION THE MEMBER LISTS")


def test_J_THE_ARITHMETIC_a_wick_test_holds_on_a_bar_with_no_range_and_the_guard_does_not():
    o = h = lo = c = 10.0                                                  # a flat bar
    lower, upper, body, rng = min(o, c) - lo, h - max(o, c), abs(c - o), h - lo
    shape = lower >= 2 * body and upper <= 0.1 * rng
    assert shape is True and (shape and h > lo) is False


# ── K. an edit to an output other elements read ──────────────────────────────────────────────────────────────────────

STATE = op(">", CLOSE, call("ema", CLOSE, N(21)))
EVENT = call("crossOver", CLOSE, call("ema", CLOSE, N(21)))


def _with(o, **presentation):
    o = dict(o)
    o["presentation"] = {**o["presentation"], **presentation}
    return o


def consumer_view(paint_own=False, alert=True, fill_when=True, rule_when=False, copy_in=None):
    """A line and its slow twin filled by a hidden yes/no (`bull`), the candles painted by `bull`, an alert on it."""
    fast = out("fast", call("ema", CLOSE, N(9)), label="EMA 9", type_="series")
    slow = out("slow", call("ema", CLOSE, N(21)), label="EMA 21", type_="series")
    if fill_when:
        fast = _with(fast, fill={"with": "slow", "when": "bull", "colorAbove": "#089981", "colorBelow": "#F23645"})
    if rule_when:
        slow = _with(slow, colorRule={"rule": "condition", "when": "bull", "up": "#089981", "down": "#F23645"})
    bull = _with(out("bull", STATE, label="Bull"), hidden=True,
                 paints=[{"channel": "barcolor", "color": "#089981", "own": paint_own}])
    outs = [fast, slow, bull]
    if copy_in:
        outs.append(out("both", op("&&", STATE, op(">", S("volume"), N(0))), label=copy_in))
    outs.append({"key": "fast_fc", "role": "cloud-column", "of": "fast", "type": "condition", "primary": False})
    v = view(1, outs, name="Trend")
    if alert:
        v["requests"]["alerts"] = [{"plotKey": "bull", "triggerPolicy": "becomes_true"}]
    return v


def retree(*more):
    return env(1, [{"op": "set_output_tree", "output": "bull", "tree": EVENT}, *more], reply="Bull now marks the cross.")


def test_K_THE_FINDING_a_rewritten_helper_names_every_visible_element_that_reads_it():
    lines = comp.consumer_lines(retree(), consumer_view())
    assert lines == ['The new rule for "Bull" also drives the fill between EMA 9 and EMA 21, the candle colour in two '
                     'colours and its alert, left as they were.']


def test_K_a_line_coloured_by_it_is_a_reader_too():
    lines = comp.consumer_lines(retree(), consumer_view(fill_when=False, alert=False, paint_own=True, rule_when=True))
    assert lines == ['The new rule for "Bull" also drives the colour of EMA 21, left as it was.']


def test_K_an_output_holding_its_old_formula_is_said_to_keep_the_old_rule():
    lines = comp.consumer_lines(retree(), consumer_view(fill_when=False, alert=False, paint_own=True,
                                                        copy_in="Bull with volume"))
    assert lines == ['"Bull with volume" still uses the old rule for "Bull".']


def test_K_CONTROL_what_the_change_itself_settles_is_not_said():
    settled = retree({"op": "set_fill", "output": "fast", "with": "slow"},
                     {"op": "remove_paint", "output": "bull", "channel": "barcolor"},
                     {"op": "cancel_request", "kind": "alert", "output": "bull"})
    assert comp.consumer_lines(settled, consumer_view()) == []


@pytest.mark.parametrize("patch, v", [
    # a one-colour paint and its own markers follow the output as asked
    (retree(), consumer_view(paint_own=True, alert=False, fill_when=False)),
    # a number moved, never the rule's shape
    (env(1, [{"op": "set_slot", "slot": "bull#1.1", "value": 30}]), consumer_view()),
    # a NEW output, read by nothing yet
    (env(1, [{"op": "add_output", "key": "bear", "tree": EVENT}]), consumer_view()),
    # nothing on the chart yet
    (retree(), empty_view(1)),
])
def test_K_CONTROL_nothing_is_said_where_nothing_visible_reads_a_rewritten_rule(patch, v):
    assert comp.consumer_lines(patch, v) == []


def test_K_a_clause_added_or_removed_rewrites_the_rule_too():
    for name in ("add_clause", "remove_clause"):
        patch = env(1, [{"op": name, "output": "bull", "clause": "c0"}], reply="Done.")
        assert comp.consumer_lines(patch, consumer_view(paint_own=True, alert=False)) == [
            'The new rule for "Bull" also drives the fill between EMA 9 and EMA 21, left as it was.'], name


def test_K_CONTROL_a_helper_column_is_never_a_rewritten_output_even_where_a_fill_reads_it():
    # a helper column is re-derived from its owner (the view shows it with a `role`), so an op naming it rewrites
    # nothing the member wrote: the browser re-derives it, and the door says nothing of it
    v = consumer_view(paint_own=True, alert=False, fill_when=False)
    slow = next(o for o in v["definition"]["outputs"] if o["key"] == "slow")
    slow["presentation"]["fill"] = {"with": "fast", "when": "fast_fc", "colorAbove": "#089981", "colorBelow": "#F23645"}
    patch = env(1, [{"op": "set_output_tree", "output": "fast_fc", "tree": EVENT}])
    assert comp.consumer_lines(patch, v) == []


def test_K_a_reader_that_goes_away_is_not_said():
    gone = retree({"op": "remove_output", "output": "fast"})
    assert comp.consumer_lines(gone, consumer_view(paint_own=True, alert=False)) == []


def test_K_the_instructions_say_to_settle_each_reader_of_an_edited_output(conv):
    prompt = conv.system_prompt()
    assert comp.CONSUMERS_RULE in prompt
    assert "`own: false` paints a SECOND colour on every bar it is false" in prompt
    assert "Update each one to the new rule, or keep it on purpose, and say which in `reply`" in prompt


def test_K_AT_THE_DOOR_the_reply_says_what_reads_the_rewritten_output(conv, clean_env, model):
    model([emits(retree())])
    r = conv.converse("make bull only the cross bar", user_id="u1", view=consumer_view(), chart=DAILY)
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert r["reply"].startswith("Bull now marks the cross.")
    assert r["reply"].endswith("the candle colour in two colours and its alert, left as they were.")


def test_K_AT_THE_DOOR_CONTROL_a_new_indicator_reply_is_untouched(conv, clean_env, model):
    model([emits(env(0, [{"op": "create", "name": "EMA", "placement": "price", "primary": "o0",
                          "outputs": [{"key": "o0", "tree": call("ema", CLOSE, num(9))}]}], reply="Built it."))])
    r = conv.converse("ema 9", user_id="u1", view=empty_view(0), chart=DAILY)
    assert r["ok"] is True and r["reply"] == "Built it."


# ── I. a named formula that follows one form of several ─────────────────────────────────────────────────────────────

def test_I_THE_FINDING_trix_hands_its_form_and_a_rule_to_say_the_scale():
    term = dc._named_term(ni.entry("trix"))
    assert term["rule"] == dc.NAMED_RULE                              # the checked formula rule is unchanged
    assert term["form"].startswith("10,000 x the one-bar change of a triple EMA of the log of price.")
    assert "percent change" in term["form"]
    assert term["form_rule"] == comp.NAMED_FORM_RULE and "say in `reply`" in term["form_rule"]


def test_I_CONTROL_an_entry_that_follows_no_capture_hands_no_form():
    for name in ("rsi", "macd", "bollinger_bands"):
        e = ni.entry(name)
        if e is not None and ni.passes(e):
            assert "form" not in dc._named_term(e) and "form_rule" not in dc._named_term(e)


def test_I_CONTROL_a_form_not_graded_equal_is_never_handed():
    import copy
    e = copy.deepcopy(ni.entry("trix"))
    e["evidence"]["capture"]["grade"] = "CLOSE"
    assert comp.named_form(e) == {}


# ── H2. a UCT read measures its own window ───────────────────────────────────────────────────────────────────────────

def test_H2_every_lane_is_told_a_read_measures_its_own_window(conv):
    text = cat.index_text()
    assert text.endswith(cat.WINDOW_RULE) and text in conv.system_prompt()
    assert "in at least 7 of the last 10 years" in cat.WINDOW_RULE and "never stand the read in for it" in cat.WINDOW_RULE


def test_H2_the_seasonality_read_says_it_is_every_past_year():
    means = {r["ticker"]: r["means"] for r in cat.index(None)["reads"]}
    assert "past years" in means["SCR:SEAS_MONTH_UP_PCT"]

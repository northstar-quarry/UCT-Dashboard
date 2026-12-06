"""(review of #3800, 2026-12-03) the Create Indicator door's formula lane: the reviewer's follow-up gaps, closed narrowly.

Each item is an UNDER-reach (a wrong build or a false reply slipped through) or a narrow OVER-reach (an honest reply
or build was refused). Every rule reads only the words ABOUT the term, or judges what is BUILT, and every rail below
has its CONTROL. Texts are paraphrases written here by hand (the repository is public); no paid calls.

  1. STOP SIDE (`check_stop_side`, HARD). A side the member fixes is read past "reverses on a close below" when they
     say it restarts on its own side, and from "for my long". A flip written as a supertrend / SAR, or as an accum2
     direction state, is held. (The reading past words about THEMSELVES was retired by the coordinator's ruling on
     #3814: the other side named anywhere outside a denial is the house flip.)
  2. EVENT-AS-STATE (`check_event_words`, SOFT). "above the 20 SMA after it crossed" is a state asked for (the window
     word comes BEFORE the event); an event the member watches for themselves asks the build for nothing.
  3. PRIOR-AS-CURRENT (`says_a_prior_value`, HARD) and REPLY-TIMEFRAME (SOFT). "The previous one is replaced." names no
     value; "works the same on ... charts", "..., once applied to that chart" and a which-clause denying the bar itself
     describe no build.
  4. RELEASE CHANGES (`check_release_changes`, HARD). Paraphrased average asks are asks for releases; an explicit "<N>
     changes" asks for changes; a figure is named by its leading words ("changes in CPI").
  5. HOUSE EXTRAS (`check_house_extras`, SOFT disclosure, never cuts). A list asks for a ratio rule by the rule itself
     (its extreme, never a NEW one; its threshold WITH its unit), never by a bare shared number; "a trend template with
     ..." is the member's own.
"""
from __future__ import annotations

import pytest

from api.services import definition_conversation as dc
from api.services import door_member_spec as spec
from tests import test_door_final_two_dec2 as ft
from tests import test_door_member_spec_wins as ms
from tests import test_door_recheck_t199 as rc
from tests import test_door_variety_rule_classes_dec2 as vr

S, call, num, op = ms.S, ms.call, ms.num, ms.op
refused_by = ms.refused_by
SIDE_GATE = "envelope:stop-flips-side"


# ── 1. stop side ─────────────────────────────────────────────────────────────────────────────────────────────────────

#: (coordinator's ruling on #3814) words about the member are no longer read: a short named anywhere outside a denial
#: is the house flip (None), so "(I trade longs and shorts)" and "the short side I handle myself" moved to the CONTROL
#: list below (tests/test_door_wording_gaps_dec3.py holds the rule)
SIDE_FIXED = [
    "a stop for longs; restart below price when it reverses on a close below",
    "for longs: 3 ATR under the close, never moves down (I never short)",
    "a trailing stop for my long",
]


@pytest.mark.parametrize("words", SIDE_FIXED)
def test_ITEM1_a_side_said_beside_words_about_the_member_is_still_fixed_and_the_flip_is_held(words):
    assert spec.stop_side(words) == "long"
    got = refused_by(dc.check_stop_side, ms.stop(ms.HOUSE_STOP), words)
    assert got is not None and got.gate == SIDE_GATE
    assert refused_by(dc.check_stop_side, ms.stop(ms.LONG_ONLY), words) is None      # the member's own stop lands


@pytest.mark.parametrize("words", [
    "a trailing stop for longs and shorts", "a trailing stop for the long haul",
    "a stop for my longs that reverses on a close below it",              # it reverses, and nothing says where to
    "a stop for longs; restart above price when it reverses on a close below",   # restarts on the OTHER side: the flip
    "a 3 ATR stop for long", "a trailing stop for my long-term holdings",
    "a trailing stop for my longs and shorts, I handle sizing myself",    # the member's words name no side to drop
    # (re-review H2) "for my long" with a short named after it is both sides
    "a trailing stop for my long, short too", "a 3 ATR trailing stop for my long, and my short",
    "a stop for my long; my short too", "a stop for my long. And my short.",
    "a stop for my short, and my long",                                   # the mirror
    # (coordinator's ruling on #3814) the other side named about the member: the house flip, fail-open
    "for longs: 3 ATR under the close, never moves down (I trade longs and shorts)",
    "a trailing stop for my longs, the short side I handle myself",
])
def test_ITEM1_CONTROL_no_side_is_read_where_none_was_fixed(words):
    assert spec.stop_side(words) is None
    assert refused_by(dc.check_stop_side, ms.stop(ms.HOUSE_STOP), words) is None


def test_ITEM1_the_short_mirror_for_my_short_and_a_long_side_the_member_handles():
    assert spec.stop_side("a trailing stop for my short.") == "short"
    assert spec.stop_side("a stop for my shorts, never long") == "short"
    assert spec.stop_side("I handle the long side myself; a stop for my shorts") is None    # (ruling on #3814)


SUPERTREND = call("supertrend", num(3), num(10))
SAR = call("sar", num(0.02), num(0.2))
NA = op("/", num(0), num(0))


@pytest.mark.parametrize("tree", [SUPERTREND, SAR, call("psar", num(0.02), num(0.2)),
                                  op("+", SUPERTREND, num(0))],
                         ids=["supertrend", "sar", "psar", "inside-a-sum"])
def test_ITEM1_a_flip_written_as_a_supertrend_or_sar_is_held_for_a_one_sided_ask(tree):
    got = refused_by(dc.check_stop_side, ms.stop(tree), ms.H05)
    assert got is not None and got.gate == SIDE_GATE and "moves to the other side of price" in got.detail


@pytest.mark.parametrize("tree", [SUPERTREND, SAR], ids=["supertrend", "sar"])
def test_ITEM1_the_supertrend_flip_is_held_at_the_door_and_stays_hard(tree):
    got = refused_by(dc.check_formula_shapes, ms.stop(tree), ms.H05, ms.DAILY)
    assert got is not None and got.gate == SIDE_GATE
    with pytest.raises(dc._Refused) as last:                         # HARD: never softened on the last attempt
        dc.fail_soft(ms.stop(tree), dc.check_stop_side, ms.H05, final=True, softened=[])
    assert last.value.gate == SIDE_GATE


@pytest.mark.parametrize("tree, words", [
    (SUPERTREND, ms.PLAIN),                                             # no side fixed
    (SUPERTREND, "a supertrend for my longs"),                          # the member named it
    (SAR, "parabolic SAR for long positions"),
    (op("?:", op("<", call("supertrendDirection", num(3), num(10)), num(0)), SUPERTREND, NA), ms.H05),   # one side shown
    (op("?:", op("<", SAR, S("close")), SAR, NA), ms.H05),              # shown only under price
    (op(">", S("close"), SUPERTREND), ms.H05),                          # only tested, never where a stop is put
])
def test_ITEM1_CONTROL_a_named_gated_or_tested_supertrend_is_not_held(tree, words):
    assert refused_by(dc.check_stop_side, ms.stop(tree), words) is None


def _accum2(direction, stop_update, seed=ms.UNDER):
    return call("accum2", num(2), num(300), num(1), seed, direction, stop_update)


ST1, ST2, CLOSE = S("state1"), S("state2"), S("close")
DIRECTION = op("?:", op(">", ST1, num(0)), op("?:", op("<", CLOSE, ST2), num(-1), num(1)),
               op("?:", op(">", CLOSE, ST2), num(1), num(-1)))
FLIP_STATE = _accum2(DIRECTION, op("?:", op(">", ST1, num(0)),
                                   op("?:", op("<", CLOSE, ST2), ms.OVER, call("max", ST2, ms.UNDER)),
                                   op("?:", op(">", CLOSE, ST2), ms.UNDER, call("min", ST2, ms.OVER))))
LONG_STATE = _accum2(num(1), op("?:", op("<", CLOSE, ST2), ms.UNDER, call("max", ST2, ms.UNDER)))


def test_ITEM1_a_flip_written_as_an_accum2_direction_state_is_held_and_the_long_only_state_lands():
    got = refused_by(dc.check_stop_side, ms.stop(FLIP_STATE), ms.H05)
    assert got is not None and got.gate == SIDE_GATE
    assert refused_by(dc.check_stop_side, ms.stop(LONG_STATE), ms.H05) is None              # CONTROL
    assert refused_by(dc.check_stop_side, ms.stop(FLIP_STATE), ms.PLAIN) is None            # CONTROL: no side
    assert refused_by(dc.check_stop_side, ms.stop(LONG_STATE), ms.SHORTS).gate == SIDE_GATE  # the short mirror


# ── 2. event-as-state ────────────────────────────────────────────────────────────────────────────────────────────────

EVENT_GATE = "envelope:event-as-state"
ABOVE = op(">", S("close"), call("sma", S("close"), vr.N(20)))
HOT = op(">", call("rsi", S("close"), vr.N(14)), vr.N(70))


def marked(tree, key, label):
    return vr.patch(vr.create([{"key": key, "label": label, "tree": tree}]), vr.marker(key))


def test_ITEM2_a_state_asked_for_after_an_event_said_before_it_is_not_held():
    words = "Mark bars that are above the 20 SMA after it crossed"
    assert dc.event_clauses(words) == []
    assert refused_by(dc.check_event_words, marked(ABOVE, "abv", "Above 20 SMA"), words) is None


@pytest.mark.parametrize("words", ["Mark when price crosses above the 20 SMA", "Mark the bar after it crossed the 20 SMA"])
def test_ITEM2_CONTROL_an_event_asked_for_is_still_held(words):
    assert dc.event_clauses(words) != []
    assert refused_by(dc.check_event_words, marked(ABOVE, "abv", "Above 20 SMA"), words).gate == EVENT_GATE


def test_ITEM2_an_event_the_member_watches_for_themselves_asks_the_build_for_nothing():
    words = "Dot RSI above 70; I will watch when price crosses VWAP myself"
    assert dc.event_clauses(words) == []
    assert refused_by(dc.check_event_words, marked(HOT, "hot", "RSI above 70"), words) is None


@pytest.mark.parametrize("words", [
    "Dot RSI above 70; mark when price crosses VWAP",                        # the build's own event
    "Dot RSI above 70, I can't watch when price crosses VWAP myself",        # a negated self-watch
    "Dot when RSI crosses 70 so I can trade it myself",                      # the event is before the member's verb
    "Dot RSI above 70. I mark when price crosses VWAP by hand. Automate that.",   # (re-review L1) a chore handed over
])
def test_ITEM2_CONTROL_an_event_the_build_is_asked_for_is_still_held(words):
    assert refused_by(dc.check_event_words, marked(HOT, "hot", "RSI above 70"), words).gate == EVENT_GATE


# ── 3. prior-as-current and the reply's timeframe ───────────────────────────────────────────────────────────────────

def _prior(text, tree=None):
    return ft.patch(ft.create([{"key": "hi", "label": "Level", "tree": tree or S("high")}]),
                    assumptions=[{"output": "hi", "text": text}])


def test_ITEM3_the_previous_one_with_no_value_named_is_no_earlier_value():
    for text in ("The previous one is replaced.", "The previous ones are removed.",
                 "The line replaces the previous one.",                  # (re-review H1) a thing of the chart
                 "The new box replaces the previous one."):              # (delta check) a drawn thing
        assert not dc.says_a_prior_value(text)
        assert refused_by(dc.check_prior_reads, _prior(text), "levels", ft.DAILY) is None


@pytest.mark.parametrize("text", ["It reads the previous one's high.", "Each close is above the previous one.",
                                  "The line is the high of the previous one.",
                                  # (re-review H1) a claim by default: no value noun needed
                                  "Each bar is above the previous one.", "The RSI is higher than the previous one.",
                                  "It compares this bar with the previous one."])
def test_ITEM3_CONTROL_the_previous_one_standing_for_a_value_is_still_a_claim(text):
    assert dc.says_a_prior_value(text)
    assert refused_by(dc.check_prior_reads, _prior(text), "levels", ft.DAILY).gate == "envelope:prior-as-current"


@pytest.mark.parametrize("reply", [
    "It works the same on 5-minute and hourly charts.",
    "It works on 5-minute bars too, once applied to that chart.",
    "The first 5-minute bar, which is not counted here, is never marked.",
])
def test_ITEM3_a_reply_that_says_where_it_works_or_denies_the_bar_itself_passes(reply):
    assert refused_by(dc.check_reply_timeframe, ft.inside_break(reply=reply), ft.DAILY) is None


@pytest.mark.parametrize("reply", [
    "It works on 5-minute bars.",                                            # a description (re-review N4)
    "It works on 5-minute bars too, once the open prints.",                  # no chart named after it
    "The first 5-minute bar, which does not close above the high, is marked.",   # a property of the bar denied
    "It marks the 5-minute bar, which is not above the high.",
    "It puts the arrow on the first 5-minute bar.",
])
def test_ITEM3_CONTROL_a_reply_describing_shorter_bars_is_still_refused(reply):
    got = refused_by(dc.check_reply_timeframe, ft.inside_break(reply=reply), ft.DAILY)
    assert got is not None and got.gate == "envelope:reply-timeframe"


# ── 4. release changes ───────────────────────────────────────────────────────────────────────────────────────────────

def _changes_of(r):
    return rc.call("valuewhenOccurrence", rc.op("!=", r, rc.back(1, r)), r, rc.N(1))


SAYS_CHANGES = rc.built(_changes_of(rc.UR), reply="The average of the unemployment rate's last three changes.",
                        label="Average of the last 3 changes")


@pytest.mark.parametrize("message", ["unemployment averaged over the last 3 months",
                                     "mean of the past 3 monthly readings of unemployment",
                                     "a quarterly average of the jobless rate",
                                     "the last 3 months of unemployment, averaged",
                                     # (re-review M2) a count of something the build does not read is no count of changes
                                     "3-month average of the unemployment rate releases; also show the 2 biggest moves",
                                     "3-month average of the unemployment rate releases; ignore one month moves",
                                     "average of the last 3 releases, two different values at least"])
def test_ITEM4_a_paraphrased_average_ask_never_lets_a_count_of_changes_through(message):
    got = rc.refused(SAYS_CHANGES, message=message)
    assert got is not None and got.gate == "envelope:release-changes"


def test_ITEM4_an_explicit_count_of_changes_wins_over_the_word_release():
    assert rc.refused(SAYS_CHANGES, message="the 3 changes before the last release") is None
    assert rc.refused(SAYS_CHANGES, message="average of the last 3 changes over the past 12 months") is None
    # (delta check of #3806) CONTROL: "most recent" between the count and "changes" is still a count of changes
    assert rc.refused(SAYS_CHANGES, message="average of the 3 most recent changes over the past 12 months") is None
    # CONTROLS: the Sahm rule never; releases without a count of changes still refused
    assert rc.refused(SAYS_CHANGES, message="sahm rule: the 3 changes before the last release") is not None
    assert rc.refused(SAYS_CHANGES, message="average of the last 3 releases") is not None


def test_ITEM4_a_figure_is_named_by_its_leading_words():
    cpi = rc.sym("EV-FCY-D0")                                            # 'cpi year over year'
    reply = "Changes in CPI, the one before the latest."
    assert dc._figure_words("EV-FCY-D0") == "cpi year over year"
    assert rc.refused(rc.built(_changes_of(cpi), reply=reply, label="Figure"), message="show the changes in CPI") is None
    # CONTROLS: the same words are no name for another figure, and a lead that names no figure alone needs the next word
    assert rc.refused(rc.built(_changes_of(rc.UR), reply=reply, label="Figure"), message="show the changes") is not None
    core = rc.sym("FRED:NEWORDER")                                       # 'core capital goods orders'
    assert rc.refused(rc.built(_changes_of(core), reply="Changes in core CPI, the newest.", label="Figure"),
                      message="show the changes") is not None
    assert rc.refused(rc.built(_changes_of(core), reply="Changes in core capital goods, the newest.", label="Figure"),
                      message="show the changes") is None


# ── 5. house extras ──────────────────────────────────────────────────────────────────────────────────────────────────

EXTRA_GATE = "envelope:house-rule-added"


LOW_EXTRA, HIGH_EXTRA = "1.3 * lowest(low, 252)", "0.75 * highest(high, 252)"
HIGH_DISCLOSED = ("This includes UCT's close within 25% of its highest high of the last 252 bars from the house trend "
                  "template; say if you want it removed.")


@pytest.mark.parametrize("words, formula, note", [
    # a 30 shared with the low rule's 30% (a span, no threshold)
    ("my trend template: 1) close above the 30-week 2) the 150-day above the 200-day 3) near its 52-week high",
     LOW_EXTRA, ms.DISCLOSED),
    # a 25 shared with the high rule's 25% (another indicator's level)
    ("my trend template: 1) close above the 200-day 2) ADX 25 or more 3) well off its lows", HIGH_EXTRA, HIGH_DISCLOSED),
    # a NEW low is another rule, never the distance from the low
    ("my trend template: 1) close above the 200-day 2) no new lows this month 3) near its 52-week high",
     LOW_EXTRA, ms.DISCLOSED),
    # "a trend template with ..." describes the member's own template, never the house rule plus more
    ("a trend template with the 150 above the 200 and: 1) close above the 200-day 2) near its 52-week high",
     LOW_EXTRA, ms.DISCLOSED),
])
def test_ITEM5_a_shared_number_a_new_low_or_a_described_template_no_longer_hides_the_disclosure(words, formula, note):
    assert not spec.house_version_asked(words, ms.TEMPLATE) and spec.own_list(words, ms.TEMPLATE)
    got = refused_by(dc.check_house_extras, ms.template(ms.FULL), words, ms.DAILY)
    assert got is not None and got.gate == EXTRA_GATE and formula in got.detail
    out = dc.fail_soft(ms.template(ms.FULL), dc.check_house_extras, words, ms.DAILY, final=True, softened=[])
    assert out["ops"] == ms.template(ms.FULL)["ops"] and note in out["reply"]      # never cut


@pytest.mark.parametrize("words", [
    "my trend template: 1) close above the 200-day 2) well off its lows 3) near its high",
    "my trend template: 1) close above the 200-day 2) at least 30% above its low 3) near its high",
    "my trend template: 1) close above the 200-day 2) up a third from its low 3) near its high",
    "my trend template: 1) close above the 200-day 2) close 1.3x the year's start 3) near its high",
    "my trend template: 1) close above the 200-day 2) close 30 percent above the year's start 3) near its high",
])
def test_ITEM5_CONTROL_the_rule_asked_for_by_its_extreme_or_its_threshold_with_a_unit_is_not_an_extra(words):
    ms._lands_unchanged(ms.template(ms.FULL), words)


@pytest.mark.parametrize("words", ["the trend template with RSI above 60 and volume up",
                                   "UCT's trend template with RSI above 60"])
def test_ITEM5_CONTROL_the_house_template_with_more_is_still_a_house_ask(words):
    assert spec.house_version_asked(words, ms.TEMPLATE)

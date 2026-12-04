"""(follow-up review of #3804 / #3800 / #3808 / #3799, 2026-12-03) the Create Indicator door: wording and shape gaps.

An independent reviewer listed LOW-to-MEDIUM gaps in rules already on master. Each is closed narrowly: every rule reads
only the words ABOUT the term (or judges what is BUILT), every change below has its CONTROL, and nothing here rewrites
or cuts a reply. Texts are paraphrases written here by hand (the repository is public); no paid calls.

  A. UNSUPPORTED ACTIONS (`data_catalogue.IMPOSSIBLE_ACTIONS`, an appended "This does not:" line, never a gate).
     Over-reach: a trade DRAWN ("place the trade arrows"), Discord as a place the member goes or a LOOK ("in the
     discord colours", "a discord webhook style message"), the member's own notifications described ("my discord
     notifications are noisy"). Under-reach: an exit at the target or when it hits, "buy shares when it fires", "trade
     it automatically", "save the alert history to a file".
  2. STOP SIDE (`door_member_spec.stop_side`, HARD gate `check_stop_side`). ONE rule (coordinator's ruling on #3814): a
     side is fixed only when the other side's word appears nowhere except inside a denial ("for my long, never short");
     named anywhere else (about the member or the stop: "(I trade both sides)", "short side too") it is None, the house
     flip (fail-open). The stop BECOMING the other side's ("reverses to short", "turns into a short stop") is the flip
     ask; a denied switch keeps the side. `flip_call_reason` judges each DRAWN PATH: a choice reading the flip gates only
     the values under it.
  3. EVENT-AS-STATE (`check_event_words`, SOFT). "the bar right after it crossed", "the session after it crossed" are
     one bar (an event), like "the bar after it crossed".
  4. PRIOR-AS-CURRENT (`says_a_prior_value`). "It deletes / removes the previous one" names no value.
  5. NEVER-TOGETHER (`door_shape_gates._bounds`). ``==`` is both non-strict sides: ``close == high[1] && high <
     high[1]`` never holds and is refused; ``close == X && high <= X`` can hold and passes.
  6. JS REPLY FIDELITY (`reply_fidelity_problems`). "You'll see RSI in a pane below" on a price-pane program is a pane
     claim ("see" counts as a pane verb only).
"""
from __future__ import annotations

import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as dc
from api.services import door_member_spec as spec
from api.services import door_shape_gates as shapes
from api.services import script_js_conversation as sjs
from tests import test_door_final_two_dec2 as ft
from tests import test_door_followups_formula_dec3 as fu
from tests import test_door_member_spec_wins as ms
from tests import test_door_variety_refusals_dec2 as vrf
from tests.test_door_sweep_themes_b_e import AND, N, S, create, offset, op, patch

refused_by = ms.refused_by
call, num = ms.call, ms.num
SIDE_GATE = "envelope:stop-flips-side"


def ids(words):
    return [f["id"] for f in cat.actions_asked(words)]


# ── A. unsupported actions ───────────────────────────────────────────────────────────────────────────────────────────

A_ASKS = [
    # A2: an exit WHERE, said as an order to UCT
    ("sell my position at the target", "place_order"),
    ("sell my shares when it hits the target", "place_order"),
    ("close my position at my stop", "place_order"),
    ("exit my stock when it hits the stop", "place_order"),
    # A4
    ("save the alert history to a file", "write_file"),
    ("export the history to a csv", "write_file"),
    ("buy shares when it fires", "place_order"),
    ("short the stock when the alert triggers", "place_order"),
    ("trade it automatically", "place_order"),
    ("automatically trade the breakout", "place_order"),
    # A3: the alert as the subject of "go" stays an ask
    ("can it go to discord on the cross", "discord_post"),
    ("the alerts go to my discord", "discord_post"),
]


@pytest.mark.parametrize("words, family", A_ASKS)
def test_A_each_ask_names_its_one_action(words, family):
    assert ids(words) == [family]


A_CONTROLS = [
    # A1: a trade DRAWN
    "place the trade arrows on the chart", "place a trade marker at each cross", "place the trade labels over the bar",
    "execute the trade signals as arrows",
    # A3: the member going to Discord, Discord as a look, the member's own notifications described
    "go to the discord and copy the setup", "the setup I saw when I go on discord", "put it in the discord colours",
    "put the alerts in the discord theme", "my discord notifications are noisy, make the alert quieter",
    "a discord webhook style alert message format", "post it in a discord-style card",
    # A2: an exit named as advice to the member
    "show where I should exit my position at the target", "mark where I would sell my shares when it hits the stop",
    "tell me when to sell my position at the target",
    # A4
    "show the alert history on the chart", "tell me to buy shares when it fires", "update it automatically",
    "draw a trade marker automatically", "plot the price history of the last year",
    "I trade it automatically, so mark the entries",                    # (re-review L1) the member describing himself
]


@pytest.mark.parametrize("words", A_CONTROLS)
def test_A_CONTROL_words_that_ask_for_no_such_action(words):
    assert ids(words) == []


def test_A_the_line_is_still_appended_never_a_gate():
    line = cat.with_actions_line("Built the cross.", cat.actions_asked("sell my position at the target"))
    assert line.startswith("Built the cross.") and "This does not: place an order" in line


# ── 2. stop side: ONE rule (coordinator's ruling on #3814) ───────────────────────────────────────────────────────────

SIDE_FIXED_LONG = [
    "a trailing stop for my long",
    "for longs, never short",                                            # the other side only inside a denial
    "a stop for longs; I trade longs only",
    "for my longs, no shorts",
    "a stop for my long, never short",
    "a stop for my long. I never short",
    "for longs, I don't trade shorts",
]


@pytest.mark.parametrize("words", SIDE_FIXED_LONG)
def test_ITEM2_one_side_with_the_other_named_only_inside_a_denial_is_fixed_and_the_flip_is_held(words):
    assert spec.stop_side(words) == "long"
    got = refused_by(dc.check_stop_side, ms.stop(ms.HOUSE_STOP), words)
    assert got is not None and got.gate == SIDE_GATE
    assert refused_by(dc.check_stop_side, ms.stop(ms.LONG_ONLY), words) is None      # the member's own stop lands


@pytest.mark.parametrize("words", [
    "a stop for my longs, I don’t short",                          # (follow-up F2) a curly apostrophe
    "a stop for longs, I don’t trade shorts",
    "a stop for longs that won’t flip to short",
    "a stop for longs, I never trade shorts",
    "a stop for longs, I don't short",
    "a stop for longs, I do not short",
    "a stop for longs, I never go short",
    "a trailing stop for longs that never switches to short",
    "a stop for longs that does not reverse to short",
    "a stop for longs that won't turn short",
    "a stop for longs, never short",
    "a stop for my longs, no shorts",
])
def test_FOLLOWUP_F1_F2_a_denial_by_a_trading_verb_or_a_curly_apostrophe_still_fixes_the_side(words):
    assert spec.stop_side(words) == "long"


@pytest.mark.parametrize("words", [
    "a stop for longs, no different on shorts",
    "a stop for longs that works no differently on shorts",
    "a stop for longs, used without changes on shorts",
    "a stop for longs, it should not differ on shorts",
    "a stop for longs, never mind shorts too",
    # (re-review of #3833) want / need / do are no trading words here
    "a stop for longs, I don't want shorts treated differently",
    "a stop for longs, I don't do shorts any differently",
    "a stop for longs, without any shorts logic changes",
    # want / need / do are read as no denial at all (fail-open: the house flip), even where the side ends the phrase
    "a stop for longs that does not do shorts",
    "a stop for longs, I don't want shorts",
])
def test_FOLLOWUP_F1_a_negation_of_something_else_is_no_denial_of_the_other_side(words):
    """(follow-up of #3814, F1) Only trading verbs and quantifiers may sit between the denier and the side: any other
    word makes the negation one of something else, so the other side is named outside a denial and no side is fixed."""
    assert spec.stop_side(words) is None
    assert refused_by(dc.check_stop_side, ms.stop(ms.HOUSE_STOP), words) is None     # the house flip lands


def test_ITEM2_the_short_mirror():
    assert spec.stop_side("a stop for my short, never long") == "short"
    assert spec.stop_side("a trailing stop for my shorts; the long side I'll manage") is None


OTHER_SIDE_NAMED = [
    # the review of #3814 (H1): the other side named about the member or the stop, read as a side before
    "for longs, the short side is covered by the same stop",
    "for longs; the short side gets covered by it too",
    "a stop for longs; I'll cover the short side with it too",
    "a stop for longs, I'll handle the short side with this same stop",
    "a stop for my longs, we handle the short side with it as well",
    "a stop for longs, the short side managed the same way",
    "a stop for my longs so I trade both sides with one line",
    "a stop for my longs, I go both ways with it",
    "a stop for my longs, and we go long and short off it",
    # H2 (on master since #3806): "for my long" with a short side after it read as 'short'
    "a trailing stop for my long, short side too",
    "a trailing stop for my long, short positions too",
    "a trailing stop for my long, and short trades as well",
    # the earlier review's paraphrases about the member: the house flip again (fail-open)
    "a trailing stop for my longs (I trade both sides)",
    "a trailing stop for my longs (I go long and short)",
    "a trailing stop for my longs (I swing trade longs and shorts)",
    "a trailing stop for my longs (I usually trade longs and shorts)",
    "a trailing stop for my longs (we trade longs and shorts)",
    "a trailing stop for my longs; the short side I'll manage",
    "a trailing stop for my longs, short side handled separately",
    "a trailing stop for my longs, I handle the short side in another script",
    "a trailing stop for my longs, the short side I handle myself",
    # the other side's bare word: no side word, no "long and short", only this rule reads it
    "a trailing stop for my longs; I hold shorts too",
    "a stop for longs, my shorts are elsewhere",
    # a word between the denier and the side that makes it no denial
    "a stop for longs, not just longs but shorts too",
    "a stop for my longs, and not just shorts",
]


@pytest.mark.parametrize("words", OTHER_SIDE_NAMED)
def test_ITEM2_the_other_side_named_anywhere_outside_a_denial_fixes_no_side(words):
    assert spec.stop_side(words) is None
    assert refused_by(dc.check_stop_side, ms.stop(ms.HOUSE_STOP), words) is None     # the house flip lands


@pytest.mark.parametrize("words", [
    # the stop BECOMES the other side's: the flip ask, so the house stop lands
    "a stop for longs that reverses to short on a close below",
    "a stop for longs that switches to short on a close below",
    "a stop for longs that turns into a short stop on a close below",
    "a stop for my longs that switches into a short after a close under it",
])
def test_ITEM2_the_stop_becoming_the_other_sides_is_a_flip_ask(words):
    assert spec.stop_side(words) is None
    assert refused_by(dc.check_stop_side, ms.stop(ms.HOUSE_STOP), words) is None


@pytest.mark.parametrize("words", [
    "a trailing stop for longs that never switches to short",            # the flip DENIED: the side holds
    "a trailing stop for longs that does not reverse to short",
])
def test_ITEM2_CONTROL_a_denied_switch_keeps_the_side(words):
    assert spec.stop_side(words) == "long"


SUPERTREND = call("supertrend", num(3), num(10))
DIRECTION = call("supertrendDirection", num(3), num(10))
NA = op("/", num(0), num(0))
GATED = op("?:", op("<", DIRECTION, num(0)), SUPERTREND, NA)


@pytest.mark.parametrize("tree", [
    op("+", op("?:", op("<", DIRECTION, num(0)), num(1), num(0)), SUPERTREND),   # a gated choice BESIDE it
    call("max", GATED, SUPERTREND),                                              # one path gated, one not
], ids=["choice-beside", "max-of-gated-and-bare"])
def test_ITEM2_a_supertrend_drawn_beside_a_gated_choice_is_held(tree):
    got = refused_by(dc.check_stop_side, ms.stop(tree), ms.H05)
    assert got is not None and got.gate == SIDE_GATE and "moves to the other side of price" in got.detail


@pytest.mark.parametrize("tree", [
    GATED,
    op("?:", op(">", S("close"), num(1)), GATED, NA),                            # the gate under another choice
    op("+", GATED, num(0)),
], ids=["gated", "nested", "gated-in-a-sum"])
def test_ITEM2_CONTROL_a_supertrend_shown_on_one_side_of_its_direction_is_not_held(tree):
    assert refused_by(dc.check_stop_side, ms.stop(tree), ms.H05) is None


# ── 3. event-as-state ────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("words", [
    "Mark the bar right after it crossed the 20 SMA",
    "Mark the session after it crossed the 20 SMA",
    "Mark the candle just after it crossed the 20 SMA",
])
def test_ITEM3_one_bar_after_the_event_is_an_event(words):
    assert dc.event_clauses(words) != []
    assert refused_by(dc.check_event_words, fu.marked(fu.ABOVE, "abv", "Above 20 SMA"), words).gate == fu.EVENT_GATE


@pytest.mark.parametrize("words", [
    "Mark bars that are above the 20 SMA after it crossed",
    "Mark bars above the 20 SMA right after it crossed",
    "Shade the sessions after it crossed the 20 SMA",                    # many sessions: a stretch
])
def test_ITEM3_CONTROL_a_window_after_the_event_is_still_a_state(words):
    assert dc.event_clauses(words) == []
    assert refused_by(dc.check_event_words, fu.marked(fu.ABOVE, "abv", "Above 20 SMA"), words) is None


# ── 4. prior-as-current ──────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("text", ["It deletes the previous one.", "It removes the previous one.",
                                  "Each signal cancels the previous one.", "It clears the previous one."])
def test_ITEM4_taking_the_previous_one_away_names_no_value(text):
    assert not dc.says_a_prior_value(text)
    assert refused_by(dc.check_prior_reads, fu._prior(text), "levels", ft.DAILY) is None


@pytest.mark.parametrize("text", ["Each close replaces the previous one.", "It removes bars above the previous one.",
                                  "It replaces the previous one's high.", "Each bar is above the previous one."])
def test_ITEM4_CONTROL_a_value_named_beside_the_verb_is_still_a_claim(text):
    assert dc.says_a_prior_value(text)
    assert refused_by(dc.check_prior_reads, fu._prior(text), "levels", ft.DAILY).gate == "envelope:prior-as-current"


# ── 5. never-together: an equality ───────────────────────────────────────────────────────────────────────────────────

H1, L1 = offset(1, S("high")), offset(1, S("low"))


def _one(tree):
    return patch(create([{"key": "s", "label": "S", "tree": tree}]))


@pytest.mark.parametrize("tree, said", [
    (AND(op("==", S("close"), H1), op("<", S("high"), H1)), ("high < high[1]", "close == high[1]")),
    (AND(op("==", H1, S("close")), op("<", S("high"), H1)), ("high < high[1]", "close == high[1]")),
    (AND(op("==", S("high"), H1), op(">", S("close"), H1)), ("high == high[1]", "close > high[1]")),
    (AND(op("==", S("close"), L1), op(">", S("low"), L1)), ("low > low[1]", "close == low[1]")),
], ids=["close-eq-left", "close-eq-right", "high-eq", "low-mirror"])
def test_ITEM5_an_impossible_pair_written_with_an_equality_is_refused_and_quoted_as_written(tree, said):
    assert shapes.never_together(tree) == said
    got = refused_by(shapes.check_never_together, _one(tree))
    assert got is not None and got.gate == shapes.NEVER_TOGETHER_GATE


@pytest.mark.parametrize("tree", [
    AND(op("==", S("close"), H1), op("<=", S("high"), H1)),              # close = high = high[1] can hold
    AND(op("==", S("close"), L1), op(">=", S("low"), L1)),
    AND(op("==", S("close"), S("high")), op(">", S("volume"), N(0))),    # a close at its own high
    AND(op("==", S("close"), H1), op(">", S("volume"), N(0))),
], ids=["high-at-most", "low-at-least", "close-at-high", "lone-equality"])
def test_ITEM5_CONTROL_a_pair_that_can_hold_passes(tree):
    assert shapes.never_together(tree) is None
    assert refused_by(shapes.check_never_together, _one(tree)) is None


def test_ITEM5_an_equality_is_both_non_strict_sides():
    assert shapes._bounds(op("==", S("close"), H1)) == [("close", "above", False, H1), ("close", "below", False, H1)]
    assert shapes._bounds(op("!=", S("close"), H1)) == []                # CONTROL: an inequality bounds nothing


# ── 6. JS reply fidelity: "you'll see" a pane ────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("reply", ["You'll see RSI in a pane below, with 30/70 levels.",
                                   "You will see the RSI line in its own pane."])
def test_ITEM6_a_pane_the_member_will_see_on_a_price_pane_program_is_a_claim(reply):
    got = sjs.reply_fidelity_problems(reply, vrf.DIVERGENCE)
    assert len(got) == 1 and "pane: 'price'" in got[0]["why"]


@pytest.mark.parametrize("reply, source", [
    ("You can see it in its own pane if you drag it there.", vrf.DIVERGENCE),     # an offer
    ("You'll see the markers over the candles.", vrf.DIVERGENCE),                  # no pane named
    ("It is not drawn in a separate pane, you'll see it on price.", vrf.DIVERGENCE),
    ("You'll see RSI in its own pane below.", vrf.RSI_OWN),                        # an own-pane program
    ("You'll see the histogram flip when momentum turns.", vrf.MARKERS % "own"),  # a read
    ("See below for how the signal line length is picked.", vrf.MARKERS % "own"),  # "see" is a pane verb only
    ("To see it in its own pane, change pane to 'own'.", vrf.DIVERGENCE),           # (re-review L2) an instruction
])
def test_ITEM6_CONTROL_what_see_leaves_alone(reply, source):
    assert sjs.reply_fidelity_problems(reply, source) == []

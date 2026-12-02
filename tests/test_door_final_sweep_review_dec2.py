"""(review of 2026-12-02 on #3701) the final-sweep gates over-refused. Each finding of the review, word for word as it was
probed, is a rail here, with the rule it guards; each has its CONTROL (the over-refusal fixed must not reopen the
finding the gate was built for).

  * H1 a stop the member asks for in the STANDARD stop's own words ("resets when price closes below it") is the
    standard stop, not their variant; the variant names an EVENT, and its repair uses that event, never a made-up one.
  * H2 a change that adds to or restyles the member's own trend template is not held to the template's numbers.
  * H3 only the rule's own constants are held (an up close written `close > close[1]` inside `sum` is the change's).
  * M1 the template on a weekly chart is the same spans in weeks; the 200-day rising over five months is the rule, and
    a 250-bar year is a year.
  * M2 a follow-up offer in a reply is not a reply disowning the build.
  * M3 a count of DAYS a monthly figure held is not a count of releases.
  * L1 "I'll mark only the first bar of each run." is a claim; an offer is conditional.
  * L2 one line drawn twice under two plain names is not refused; names that claim different anchors are.
  * L3 an empty reply is filled after the other mends, says only what is drawn, and a create as a create.
  * L4 "rising volume" is said to be UCT's reading, not MarketSmith's words.
  * The 2026-12-02 sweep rows the first-claim gate refused on prod (offers and denials), as the model wrote them, pass;
    T149's genuine claim is still caught.

No paid calls.
"""
from __future__ import annotations

import json
import pathlib

import pytest

from api.services import definition_conversation as dc
from api.services import trader_terms


def S(name):
    return {"type": "series", "name": name}


def N(v):
    return {"type": "num", "value": v}


def op(name, *args):
    return {"type": "op", "name": name, "args": list(args)}


def call(name, *args):
    return {"type": "call", "name": name, "args": list(args)}


def back(n, x):
    return {"type": "offset", "value": n, "args": [x]}


def create(outputs, placement="price", name="X"):
    return {"op": "create", "name": name, "placement": placement, "primary": outputs[0]["key"], "outputs": outputs}


def patch(*ops, reply="Built it.", assumptions=()):
    return {"contract": "uct.authoring.patch/1", "baseRevision": 0, "disposition": "change", "ops": list(ops),
            "reply": reply, "assumptions": list(assumptions)}


def refused_by(fn, *args):
    try:
        fn(*args)
    except dc._Refused as exc:
        return exc
    return None


DAILY = {"sym": "AAPL", "tf": "D"}
WEEKLY = {"sym": "AAPL", "tf": "W"}


# ── H1: the member's own stop names an event ─────────────────────────────────

DIST = op("-", S("close"), op("*", N(3), call("atr", S("high"), S("low"), S("close"), N(21))))
UP, DOWN = op(">", S("close"), S("self")), op("<", S("close"), S("self"))
STANDARD = call("accum", DIST, op("?:", UP, call("max", S("self"), DIST),
                                  op("?:", DOWN, op("+", S("close"), N(1)), DIST)), N(300))
STOP = patch(create([{"key": "stop", "label": "ATR Trailing Stop", "tree": STANDARD}]))


@pytest.mark.parametrize("message", [
    "atr trailing stop that resets when price closes below it",
    "chandelier stop that resets on a close below the line",
    "3 atr trailing stop that starts at 3 ATR below the close",
    "trailing stop that flips and starts over when price closes through it",
    "trailing stop that starts from the lowest low of the last 10 bars",
    "stop that resets when price crosses below it",
])
def test_H1_the_standard_stop_in_the_members_words_is_the_standard_stop(message):
    assert dc.stop_variant_event(message) is None
    assert refused_by(dc.check_stop_resets, STOP, message) is None


@pytest.mark.parametrize("message, event", [
    ("atr trailing stop that only starts after a 20 day breakout and resets each new breakout", "a 20 day breakout"),
    ("chandelier exit that restarts on each macd cross", "each macd cross"),
    ("trailing stop that starts at each new entry signal", "each new entry signal"),
])
def test_H1_CONTROL_a_stop_that_starts_or_restarts_on_a_named_event_is_the_members(message, event):
    assert dc.stop_variant_event(message) == event
    got = refused_by(dc.check_stop_resets, STOP, message)
    assert got is not None and got.gate == "envelope:stop-variant-dropped" and repr(event) in got.detail


def test_H1_the_repair_uses_the_members_event_never_a_made_up_breakout():
    got = refused_by(dc.check_stop_resets, STOP, "chandelier exit that restarts on each macd cross")
    assert "highest(high" not in got.detail and "20-bar" not in got.detail and "never another event" in got.detail
    got = refused_by(dc.check_stop_resets, STOP, "atr stop that starts after a 55 day breakout")
    assert "close > highest(high, 55)[1]" in got.detail


# ── H2 / H3 / M1 / L4: a published rule, held where it is built ──────────────

TEMPLATE = trader_terms.firm_tree(trader_terms.term("trend_template"))


def built(tree, name="Minervini Trend Template"):
    return patch(create([{"key": "pass", "label": "Trend Template Pass", "tree": tree}], name=name))


@pytest.mark.parametrize("message", ["add a blue sma line to my minervini trend template",
                                     "on my trend template, shade the bars green when it passes",
                                     "add a 10 day sma line to my minervini trend template"])
def test_H2_a_change_to_the_members_own_template_is_not_held_to_its_numbers(message):
    add = patch({"op": "add_output", "key": "s", "label": "SMA", "tree": call("sma", S("close"), N(10))})
    states = patch({"op": "set_states", "output": "pass", "states": [{"when": S("pass"), "color": "#0f0"}]})
    line = patch(create([{"key": "s", "label": "SMA 10", "tree": call("sma", S("close"), N(10))}], name="SMA 10"))
    for change in (add, states, line):
        assert refused_by(dc.check_house_rules, change, message, DAILY) is None


def test_H2_CONTROL_a_new_template_named_for_the_term_is_still_held_even_on_my():
    wrong = json.loads(json.dumps(TEMPLATE).replace('"value": 1.3', '"value": 1.25'))
    got = refused_by(dc.check_house_rules, built(wrong), "build my minervini trend template", DAILY)
    assert got is not None and got.gate == "envelope:house-rule-dropped"
    got = refused_by(dc.check_house_rules, built(wrong, name="Leaders"), "minervini trend template", DAILY)
    assert got is not None and got.gate == "envelope:house-rule-dropped"


def test_H3_an_up_close_written_as_a_condition_inside_sum_is_the_ants():
    up = op(">", S("close"), back(1, S("close")))
    vol = call("sma", S("volume"), N(15))
    ants = op("&&", op("&&", op(">=", call("sum", up, N(15)), N(12)), op(">=", S("close"), op("*", N(1.2), back(15, S("close"))))),
              op(">", vol, back(15, vol)))
    assert refused_by(dc.check_house_rules, built(ants, name="Ants"), "ANTs like marketsmith shows", DAILY) is None


def test_H3_CONTROL_the_ants_without_their_12_up_closes_are_refused():
    up = op(">", S("close"), back(1, S("close")))
    vol = call("sma", S("volume"), N(15))
    ants = op("&&", op("&&", op(">=", call("sum", up, N(15)), N(10)), op(">=", S("close"), op("*", N(1.2), back(15, S("close"))))),
              op(">", vol, back(15, vol)))
    got = refused_by(dc.check_house_rules, built(ants, name="Ants"), "ANTs like marketsmith shows", DAILY)
    assert got is not None and "does not build with 12" in got.detail


def test_M1_the_template_on_a_weekly_chart_is_the_same_spans_in_weeks():
    weekly = trader_terms.published_tree(trader_terms.term("trend_template"), "W")
    formula = dc.dc.formula_for(weekly)
    assert "sma(close, 10)" in formula and "sma(close, 40)[4]" in formula and "lowest(low, 52)" in formula
    assert refused_by(dc.check_house_rules, built(weekly), "minervini trend template", WEEKLY) is None
    # CONTROL: the daily lengths on a weekly chart are not the rule, and the repair is the weekly formula
    got = refused_by(dc.check_house_rules, built(TEMPLATE), "minervini trend template", WEEKLY)
    assert got is not None and "On this chart (W)" in got.detail and "sma(close, 40)" in got.detail


@pytest.mark.parametrize("change, held", [('"value": 21', None), ('"value": 105', None), ('"value": 252', None),
                                          ('"value": 10', "21")])
def test_M1_the_200_day_rising_over_a_month_or_more(change, held):
    tree = json.loads(json.dumps(TEMPLATE).replace('"value": 21', change))
    got = refused_by(dc.check_house_rules, built(tree), "minervini trend template", DAILY)
    assert (got is None) if held is None else (f"does not build with {held}" in got.detail)


def test_M1_a_250_bar_year_is_a_year():
    tree = json.loads(json.dumps(TEMPLATE).replace('"value": 252', '"value": 250'))
    assert refused_by(dc.check_house_rules, built(tree), "minervini trend template", DAILY) is None
    short = json.loads(json.dumps(TEMPLATE).replace('"value": 252', '"value": 200'))
    got = refused_by(dc.check_house_rules, built(short), "minervini trend template", DAILY)
    assert got is not None and "does not build with 252" in got.detail     # CONTROL: 200 bars is no year


def test_M1_a_chart_the_rule_is_not_written_for_is_not_held():
    assert refused_by(dc.check_house_rules, built(N(1)), "minervini trend template", {"sym": "AAPL", "tf": "60"}) is None
    assert refused_by(dc.check_house_rules, built(N(1), name="Ants"), "ANTs like marketsmith shows", WEEKLY) is None


def test_L4_rising_volume_is_said_to_be_ucts_reading():
    definition = trader_terms.term("ants")["definition"]
    assert "MarketSmith does not define further and UCT reads as the average volume" in definition


# ── M2 / M3 / L1 / L2 / L3 ───────────────────────────────────────────────────

def test_M2_CONTROL_a_reply_asking_to_build_something_instead_is_still_refused():
    got = refused_by(dc.check_reply_disowns, patch(create([{"key": "v", "tree": call("sma", S("close"), N(20))}]),
                                                   reply="Built it. Would you rather have just one line instead?"))
    assert got is not None and got.gate == "envelope:reply-disowns"


UNRATE = {"type": "sym", "value": "EV-FUR-D0", "args": [S("close")]}


def test_M3_a_count_of_days_a_monthly_figure_held_is_refused():
    count = op(">=", call("sum", op(">", UNRATE, N(4)), N(6)), N(3))
    got = refused_by(dc.check_release_averages, patch(create([{"key": "n", "tree": count}], placement="pane")), DAILY)
    assert got is not None and got.gate == "envelope:release-average"


def test_M3_CONTROL_a_count_of_the_releases_themselves_passes():
    changes = op(">=", call("sum", op("!=", UNRATE, back(1, UNRATE)), N(130)), N(6))
    assert refused_by(dc.check_release_averages, patch(create([{"key": "n", "tree": changes}], placement="pane")),
                      DAILY) is None


def test_L1_a_plain_statement_with_I_will_is_a_claim_and_a_conditional_offer_is_not():
    assert dc.first_claim_clauses("I'll mark only the first bar of each run.") == [
        "I'll mark only the first bar of each run."]
    assert dc.first_claim_clauses("It marks only the first bar, and if you'd rather every bar, say so.") == [
        "It marks only the first bar, and "]
    assert dc.first_claim_clauses("If you'd rather mark only the first such bar, just say so.") == []
    assert dc.first_claim_clauses("I could mark only the first bar of each run.") == []


def test_L2_one_line_under_two_plain_names_is_not_refused():
    cond = op(">", S("close"), call("sma", S("close"), N(20)))
    macd = op("-", call("ema", S("close"), N(12)), call("ema", S("close"), N(26)))
    assert refused_by(dc.check_same_line_twice, patch(create([{"key": "sig", "label": "Buy signal", "tree": cond},
                                                              {"key": "alert", "label": "Buy alert", "tree": cond}]))) is None
    assert refused_by(dc.check_same_line_twice, patch(create([{"key": "a", "label": "MACD", "tree": macd},
                                                              {"key": "h", "tree": macd}]))) is None


def test_L2_CONTROL_names_that_claim_different_anchors_on_one_line_are_refused():
    vwap = call("vwap", S("close"))
    got = refused_by(dc.check_same_line_twice, patch(create([{"key": "a", "label": "AVWAP from last low", "tree": vwap},
                                                             {"key": "b", "label": "AVWAP from 2nd-last low",
                                                              "tree": vwap}])))
    assert got is not None and got.gate == "envelope:same-line-twice"


def test_L3_the_empty_reply_says_only_what_is_drawn_and_a_create_as_a_create():
    line = call("sma", S("close"), N(20))
    answer = patch(create([{"key": "a", "label": "Line", "tree": line},
                           {"key": "h", "label": "Helper", "tree": line, "hidden": True}]),
                   {"op": "set_marker", "output": "a", "shape": "arrowUp"}, reply="")
    reply = dc.mend_empty_reply(answer)[0]["reply"]
    assert reply == "Built “X” on the price chart, drawing Line. What each part reads is listed with it."
    # CONTROL: a change to an output already on the bench is a change
    restyle = patch({"op": "set_style", "output": "old", "color": "#fff"}, reply="")
    assert dc.mend_empty_reply(restyle)[0]["reply"].startswith("Changed 1 part of the indicator.")


# ── the sweep rows the first-claim gate refused on prod ──────────────────────

SWEEP = json.loads((pathlib.Path(__file__).parent / "fixtures" / "door_first_claim_sweep_dec2.json")
                   .read_text(encoding="utf-8"))["answers"]


@pytest.mark.parametrize("row", SWEEP, ids=[f"{r['id']}-{r['attempt']}" for r in SWEEP])
def test_THE_SWEEP_an_offer_or_a_denial_passes_the_first_claim_gate_and_a_claim_does_not(row):
    got = refused_by(dc.check_first_claims, row["envelope"])
    if row["claims"]:
        assert got is not None and got.gate == "envelope:first-claim"       # T149: "marks only the FIRST of ..."
    else:
        assert got is None, got.detail
        shapes = refused_by(dc.check_formula_shapes, row["envelope"], "", DAILY)
        assert shapes is None or shapes.gate != "envelope:first-claim"

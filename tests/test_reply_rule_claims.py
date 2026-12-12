"""(2026-12-10, house gallery round 3, item 4) The rule the reply states is the rule built, in every lane.

up-down-volume-ratio said "drawn green at or above 1.0" over `ratio > 1` (exactly 1.0 is red); trend-template-check said
"all nine of your conditions" over a condition of eight. Two claim kinds the program text settles:

- BOUNDARY: which side of a number, and whether the number itself counts, against the program's comparisons with it;
- COUNT: "all N conditions" against the `and` / `&&` chains (only an OVER-count: one asked condition may be several
  clauses of code).

`reply_claims.unbacked_claims` reads a Pine or JS source (both script lanes already ship its findings);
`reply_claims.formula_claims` reads a formula envelope's trees and the formula lane adds UCT's correction sentence.
"""
from __future__ import annotations

import pytest

from api.services import reply_claims as rc
from api.services import script_js_conversation as sjs
from tests.test_p2_truth_server import (  # noqa: F401 -- fixtures by name
    call, conv, emits, empty_view, env, model, num, op,
)
from tests.test_p2x_truth_converse import clean_env  # noqa: F401 -- fixture by name

PINE_RATIO = ('//@version=5\nindicator("Up/Down Volume Ratio")\nup = math.sum(close > close[1] ? volume : 0, 50)\n'
              'dn = math.sum(close < close[1] ? volume : 0, 50)\nratio = up / dn\nhline(1.0)\n'
              'plot(ratio, color = ratio > 1.0 ? color.green : color.red)\n')
JS_RSI = ("export default { name: 'RSI zones', pane: 'own', outputs: [{ key: 'rsi', type: 'line' }],\n"
          "  compute(bar) { const r = bar.rsi(14); return { rsi: r, color: r >= 70 ? 'red' : 'gray' } } }")
PINE_TEMPLATE = ('//@version=5\nindicator("Trend template", overlay=true)\ns50 = ta.sma(close, 50)\n'
                 's150 = ta.sma(close, 150)\ns200 = ta.sma(close, 200)\n'
                 'pass = close > s50 and close > s150 and\n     close > s200 and s50 > s150\nbgcolor(pass ? '
                 'color.new(color.green, 85) : na)\n')

AT_OR_ABOVE = "The line is drawn green at or above 1.0 and red below it."


def whys(claims):
    return " | ".join(c["why"] for c in claims)


# ── BOUNDARY ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_THE_FINDING_a_reply_that_counts_the_number_itself_over_a_strict_test_is_unbacked_pine():
    assert "tests above 1.0" in whys(rc.unbacked_claims(AT_OR_ABOVE, PINE_RATIO))


def test_a_strict_word_over_an_inclusive_test_is_unbacked_js():
    got = whys(rc.unbacked_claims("The line turns red above 70.", JS_RSI))
    assert "tests at or above 70" in got and "not above 70" in got


def test_a_number_written_on_the_left_is_read_as_the_bound():
    assert "tests at or above 70" in whys(rc.unbacked_claims("Red above 70.", "const hot = 70 <= r ? 'red' : 'gray'"))


def test_the_js_lane_sends_the_boundary_back():
    probs = sjs.reply_fidelity_problems("The line turns red above 70.", JS_RSI)
    assert probs and "at or above 70" in probs[0]["why"]


def test_CONTROL_the_reply_that_says_the_built_side_is_backed():
    assert rc.unbacked_claims("The line is drawn green above 1.0 and red below it.", PINE_RATIO) == []
    assert rc.unbacked_claims("The line turns red at 70 or above.", JS_RSI) == []
    assert rc.unbacked_claims(AT_OR_ABOVE, PINE_RATIO.replace("ratio > 1.0", "ratio >= 1")) == []


def test_CONTROL_a_number_the_program_never_compares_against_says_nothing():
    # 50 is an argument of `math.sum(..., 50)`, 1.3 a factor of a product: neither is a boundary
    assert rc.unbacked_claims("Green at or above 50 bars of history.", PINE_RATIO) == []
    assert rc.unbacked_claims("Green at or above 1.3 times the low.", "x = close > 1.3 * ta.lowest(low, 252)") == []
    assert rc.unbacked_claims("Green at or above 50.", "x = ta.sma(close, 50) > close") == []
    assert rc.unbacked_claims("Green above 2.", "y = x * 2 <= z") == []          # 2 is a factor, not the bound


def test_CONTROL_a_denial_or_an_offer_is_not_a_claim():
    assert rc.unbacked_claims("I can make it green at or above 1.0 if you like.", PINE_RATIO) == []


def test_a_number_split_by_a_stray_space_is_not_read():
    src = "const g = varc <= 0 ? 1 : 2"
    assert rc.unbacked_claims("Above 0. 5 the line rises, below 0. 5 it falls.", src) == []


# ── COUNT ───────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_THE_FINDING_all_N_conditions_over_a_shorter_chain_is_unbacked_pine():
    got = whys(rc.unbacked_claims("The background is green where all five of your conditions hold.", PINE_TEMPLATE))
    assert "requires 4 conditions together, not 5" in got


def test_a_chain_continued_on_the_next_line_is_one_chain():
    assert rc.unbacked_claims("Green where all four conditions hold.", PINE_TEMPLATE) == []


def test_a_chain_built_of_another_chain_counts_its_whole():
    src = "trend = close > s50 and s50 > s150\npass = trend and s150 > s200\nbgcolor(pass ? color.green : na)"
    assert rc.unbacked_claims("Green where all three conditions hold.", src) == []
    assert "requires 3 conditions together, not 4" in whys(rc.unbacked_claims("Green where all four conditions "
                                                                                "hold.", src))


def test_CONTROL_an_under_count_is_not_settled():
    # one asked condition ("close above the three averages") may honestly be three clauses of the code
    assert rc.unbacked_claims("Green where all three of your conditions hold.", PINE_TEMPLATE) == []


def test_the_js_count_reads_ampersands_not_quoted_text():
    src = ("export default { name: 'a && b && c', pane: 'price', outputs: [],\n"
           "  compute(bar) { const ok = bar.close > 1 && bar.volume > 2; return { ok } } }")
    assert "requires 2 conditions together, not 3" in whys(rc.unbacked_claims("It marks bars where all 3 rules "
                                                                                "hold.", src))


# ── the formula lane: the envelope's trees ──────────────────────────────────────────────────────────────────────────

CLOSE, VOLUME = ({"type": "series", "name": n} for n in ("close", "volume"))
PREV = {"type": "offset", "value": 1, "args": [CLOSE]}
RATIO = op("/", call("sum", op("?:", op(">", CLOSE, PREV), VOLUME, num(0)), num(50)),
           call("sum", op("?:", op("<", CLOSE, PREV), VOLUME, num(0)), num(50)))


def ratio_env(reply):
    return env(0, [
        {"op": "create", "name": "Up/Down Volume Ratio", "placement": "pane", "primary": "udr",
         "outputs": [{"key": "udr", "label": "Up/Down Vol Ratio", "tree": RATIO}]},
        {"op": "set_levels", "values": [1]},
        {"op": "set_color_states", "output": "udr",
         "states": [{"color": "#089981", "when": op(">", RATIO, num(1))}], "otherwise": "#F23645"},
    ], reply=reply)


def template_env(reply, clauses=8):
    parts = [op(">", CLOSE, call("sma", CLOSE, num(n))) for n in (50, 150, 200, 10, 20, 30, 40, 60)][:clauses]
    tree = parts[0]
    for p in parts[1:]:
        tree = op("&&", tree, p)                                  # the model's nested binary chain
    return env(0, [
        {"op": "create", "name": "Trend Template Check", "placement": "price", "primary": "pass",
         "outputs": [{"key": "pass", "label": "Pass", "tree": tree}]},
    ], reply=reply)


def test_THE_FINDING_the_formula_boundary_and_count_are_read_from_the_trees():
    assert "tests above 1.0 (not 1.0 itself)" in whys(rc.formula_claims("Green at or above 1.0 and red below it.", ratio_env("x")))
    got = whys(rc.formula_claims("Green where all nine of your conditions hold.", template_env("x")))
    assert "requires 8 conditions together, not 9" in got


def test_CONTROL_the_formula_reply_that_says_what_was_built_is_backed():
    assert rc.formula_claims("Green above 1.0 and red otherwise; 50 bars of volume.", ratio_env("x")) == []
    assert rc.formula_claims("Green where all eight of your conditions hold.", template_env("x")) == []


def test_a_formula_tree_reads_its_arguments_as_arguments():
    text = rc.tree_text(template_env("x")["ops"])
    assert "sma(close, 50)" in text and text.count("&&") == 7 and "\n" not in text.strip()


def test_at_the_door_the_formula_lane_corrects_the_boundary_in_its_own_sentence(conv, clean_env, model):
    """(2026-12-11, REPORT-1200 cluster 20) corrected IN PLACE: a "correction" sentence after the reply read to graders
    as the build contradicting itself."""
    model([emits(ratio_env("I built the ratio, drawn green at or above 1.0 and red below it."))])
    r = conv.converse("plot an up/down volume ratio, green above 1 and red below",
                      user_id="u1", view=empty_view(0), chart={"sym": "AAPL", "tf": "D"})
    assert r["ok"] is True, (r.get("gate"), r.get("reason"))
    assert "I built the ratio, drawn green above 1.0 and red below it." in r["reply"], r["reply"]
    assert "at or above" not in r["reply"] and "A correction" not in r["reply"]
    assert r["envelope"]["reply"] == r["reply"]


def test_CONTROL_at_the_door_a_backed_formula_reply_is_unchanged(conv, clean_env, model):
    said = "I built the ratio, drawn green above 1.0 and red otherwise."
    model([emits(ratio_env(said))])
    r = conv.converse("plot an up/down volume ratio, green above 1 and red below",
                      user_id="u1", view=empty_view(0), chart={"sym": "AAPL", "tf": "D"})
    assert r["ok"] is True and "A correction" not in r["reply"], r["reply"]


@pytest.mark.parametrize("reply", ["", None])
def test_nothing_to_read_is_no_claim(reply):
    assert rc.formula_claims(reply, ratio_env("x")) == [] and rc.unbacked_claims(reply, PINE_RATIO) == []


# ── STYLE (2026-12-10, house gallery d30b49-h: up-down-volume-ratio called its dashed level "dotted") ───────────────

PINE_GUIDE = ('//@version=5\nindicator("x")\nr = ta.rsi(close, 14)\nplot(r, "RSI")\nhline(70, "Upper")\n')


def test_THE_FINDING_a_dotted_line_the_formula_draws_dashed_is_unbacked():
    got = whys(rc.formula_claims("In its own pane, with a dotted reference line at 1.0.", ratio_env("x")))
    assert "draws no dotted line" in got
    assert rc.formula_claims("In its own pane, with a dashed reference line at 1.0.", ratio_env("x")) == []


def test_a_style_word_the_script_never_draws_is_unbacked_pine_and_js():
    assert "draws no dotted line" in whys(rc.unbacked_claims("A dotted line marks 70.", PINE_GUIDE))
    assert rc.unbacked_claims("A dashed line marks 70.", PINE_GUIDE) == []                 # hline: dashed by default
    js = "export default { outputs: [{ key: 'm', type: 'line' }], compute(bar) { return { m: bar.close } } }"
    assert "draws no dashed line" in whys(rc.unbacked_claims("The mid is a dashed line.", js))
    assert rc.unbacked_claims("The mid is a dashed line.", js.replace("type: 'line'", "type: 'line', style: 'dashed'")) == []


def test_CONTROL_a_dotted_style_drawn_as_circles_or_an_offer_is_backed():
    assert rc.unbacked_claims("A dotted line marks the stop.",
                              PINE_GUIDE.replace('plot(r, "RSI")', 'plot(r, "RSI", style=plot.style_circles)')) == []
    assert rc.unbacked_claims("I can make the line dotted if you like.", PINE_GUIDE) == []


def test_CONTROL_a_style_in_an_omission_an_offer_a_question_or_a_handed_on_part_is_not_read():
    # each from a recorded reply where it would have been a false finding
    for said in ("Not included: the coloured volume bars; the dotted horizontal guide at the current price.",
                 "Say the word if you want a different look, dashed lines, or quarters instead.",
                 "Shall I add a dotted level at 1?",
                 "I've handed it on as a second indicator, with dashed levels at 0.5 and -0.5."):
        assert rc.unbacked_claims(said, PINE_GUIDE.replace("hline(70, \"Upper\")", "")) == [], said


def test_THE_FINDING_a_colour_word_covers_its_named_shades():
    """(house gallery 1531d7, vcp-contraction-boxes graded 58) the reply said green over `color.lime` and UCT appended a
    false correction. A plain colour word is a family: green is lime too, red is maroon, blue is navy."""
    src = 'bgcolor(c ? color.lime : na)\nplot(x, color=color.maroon)\nplot(y, color=color.navy)\n'
    assert rc.unbacked_claims("Boxes turn green when tighter; the line is red and the other blue.", src) == []
    assert "no orange colour" in whys(rc.unbacked_claims("Boxes turn orange.", src))       # CONTROL

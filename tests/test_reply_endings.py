"""(2026-12-30) How a reply ends, from ten conversations of four steps each: four things said that were wrong or useless.

RE1 a rule the build now goes by ("signals are skipped when the next scheduled earnings report is near") is not a part left
out of it; RE2 an edit does not rename an indicator to its parts over a word its other lines share; RE3 what the writer's own
"Not included:" sentence says is not said again; RE4 a list is not cut at a comma inside it, and an estimate already called
one is said once; RE5 a colour kept in a named list reaches the reply's key.
"""
from __future__ import annotations

from api.services import chart_key, data_catalogue, not_built_said, reply_claims, script_conversation as sc

SKIPS = ("Pullback signals are now skipped when the stock's next scheduled earnings report is 7 calendar days away or less. "
         "Change this with the new setting 'Skip if earnings within (days)'.")


def test_re1_a_rule_the_build_goes_by_is_not_a_part_left_out():
    assert data_catalogue.left_out_by_choice(SKIPS, reads_used=("EV-FNE-D0",)) == []
    assert data_catalogue.left_out_by_choice("Days are left out if the next scheduled earnings report is near.") == []


def test_re1_CONTROL_a_part_really_left_out_still_gets_the_offer():
    got = data_catalogue.left_out_by_choice("I left out the next scheduled earnings date.")
    assert [c["ticker"] for c in got] == ["EV-FND-D0"]


def prog(name: str, *outs: str) -> str:
    return ("indicator({\n  name: '%s',\n  pane: 'price',\n  inputs: { len: { type: 'int', default: 20, label: 'Length' } },\n"
            "  outputs: { %s },\n  compute(bar) { return { f: bar.close } },\n})\n") % (name, ", ".join(outs))


FAST = "f: { type: 'line', label: 'Fast average' }"
SLOW = "s: { type: 'line', label: 'Slow average' }"
SHADE = "bg: { type: 'background', label: 'Fast above slow' }"
WEEKS = "weeks: { type: 'value', legend: true, label: 'Weeks since flip' }"


def renamed(name: str, before, after) -> str:
    return reply_claims.synced_title_js(prog(name, *before), name, prog(name, *after), name, message="drop that line")[1]


def test_re2_a_word_a_line_still_there_shares_does_not_rename_the_indicator():
    assert renamed("Weekly 10/40 averages", (FAST, SLOW, SHADE, WEEKS), (FAST, SHADE, WEEKS)) == "Weekly 10/40 averages"


def test_re2_CONTROL_a_name_that_was_the_gone_lines_own_follows_what_is_drawn():
    ten, twenty = "a: { type: 'line', label: '10 EMA' }", "b: { type: 'line', label: '20 EMA' }"
    assert renamed("10 EMA + 20 EMA", (ten, twenty), (twenty,)) == "20 EMA"
    # ... and a figure of the legend, which is not drawn, is no part of it
    assert renamed("Slow line", (FAST, SLOW, WEEKS), (FAST, WEEKS)) == "Fast average"


BOOK = ("A purple line shows an estimate of the bid-ask spread, in percent of price, worked out from this bar's high and low and the "
        "previous close, averaged over 21 bars. Not included: the real bid, ask and order book pressure. UCT holds no quotes or "
        "Level 2 depth.")
MISSING = ["order book pressure: UCT holds no Level 2 depth", "the real bid, ask and quoted spread: UCT holds no quote data"]
GUESS = ("The spread line estimates the bid-ask spread from each bar's high, low and the previous close, averaged over 21 bars, and it is "
         "not a real quoted spread from any exchange")


def test_re3_what_the_writers_own_not_included_sentence_says_is_not_said_again():
    assert not_built_said.unsaid(MISSING, BOOK) == []
    said = sc.with_not_built(BOOK, {"not_built": MISSING, "estimates": [GUESS]}, "tell me the bid ask spread and order book pressure")
    assert said == BOOK


def test_re3_CONTROL_a_part_that_sentence_does_not_name_is_still_said():
    assert not_built_said.unsaid(["an alert when the spread widens"], BOOK) == ["an alert when the spread widens"]


def test_re4_a_list_is_said_to_its_last_name():
    text = "The spread line estimates the bid-ask spread from the two newest bars that have finished on this chart, by each bar's high, low and the previous close, averaged"
    assert 100 < text.index("low and") <= sc.ITEM_MAX
    assert sc.whole_item(text).endswith("each bar's high, low and the previous close")


def test_re4_an_estimate_the_reply_already_calls_one_is_said_once_and_a_silent_reply_still_gets_the_line():
    assert not_built_said.estimate_said("The spread line estimates the bid-ask spread from each bar's high", BOOK)
    assert "Estimates, not read values: the greeks come from a pricing model." in sc.with_estimates(
        "Delta is drawn in its own pane.", {"estimates": ["the greeks come from a pricing model"]})


PROFILE = ("The busiest price has a yellow row and a \"POC\" label. Rows are estimates: each bar's volume is spread over its range. "
           "The profile moves as today's bar forms.")
SPREAD = ("Each price row's volume is an estimate: each bar's volume spread over its high-low range, standing in for true "
          "volume at each price")


def test_re4_the_word_estimate_and_what_it_stands_in_for_are_no_part_of_what_is_estimated():
    assert sc.with_estimates(PROFILE, {"estimates": [SPREAD]}) == PROFILE


def test_re4_CONTROL_another_estimate_beside_the_one_said_is_still_told():
    said = sc.with_estimates(PROFILE, {"estimates": [SPREAD, "buying pressure is an estimate from where each bar closes in its range"]})
    assert "buying pressure" in said and "standing in" not in said


PEERS = """const COLS = { me: '#facc15', p1: '#ef4444' }
indicator({
  name: 'Stock vs peer', pane: 'own', inputs: {},
  outputs: {
    me: { type: 'line', label: 'This stock', color: COLS.me, format: 'percent' },
    p1: { type: 'line', label: 'Peer 1', color: COLS.p1 },
    p2: { type: 'line', label: 'Peer 2', color: COLS.none },
  },
  compute(bar) { return { me: bar.close, p1: bar.open, p2: bar.low } },
})
"""


def test_re5_a_colour_kept_in_a_named_list_reaches_the_key():
    assert chart_key.js_items(PEERS)[:2] == ["yellow line = This stock", "red line = Peer 1"]


def test_re5_CONTROL_a_name_the_list_does_not_hold_gives_no_colour():
    assert not any("yellow" in i or "red" in i for i in chart_key.js_items(PEERS)[2:])

"""(2027-01-01, a blind run) a note that stays true is given once in a conversation, a thing the member leaves out is not
explained to them, and two rules reach the asks they are for."""
from __future__ import annotations

import pytest

from api.services import data_catalogue, door_build_rules as rules, reply_says_once as once

FAR = "On the last 1499 daily bars, ending 3 Dec, `Dip` fired 9 times, most recently 2 Dec; the newest `Peak`, on 19 Feb 2021, is further back than the chart first shows: scroll back on the chart to see it."
CAP = "It keeps only the newest 50 drawings on the chart (setting: Boxes to keep): older ones are removed as new ones are drawn, so history further back is not marked."


def _turns(*texts):
    return [{"role": "assistant", "text": t} for t in texts]


def test_a_far_mark_is_sent_for_once():
    said = once.once("The line is red now. " + FAR, "red line", _turns("Built. " + FAR))
    assert "scroll back" not in said and said.endswith("most recently 2 Dec.")


def test_a_far_mark_at_another_date_is_news():
    now = FAR.replace("19 Feb 2021", "4 Mar 2022")
    assert once.once("Done. " + now, "red line", _turns("Built. " + FAR)) == "Done. " + now


def test_the_first_reply_keeps_both_notes():
    assert once.once(f"Built. {CAP} {FAR}", "build it", []) == f"Built. {CAP} {FAR}"


def test_the_drawing_cap_is_said_once_even_in_other_words():
    assert once.once("Split the table. " + CAP, "split it", _turns("The newest 50 boxes are kept.")) == "Split the table."
    other = CAP.replace("50", "20")
    assert once.once("Split the table. " + other, "split it", _turns("The newest 50 boxes are kept.")).endswith(other)


@pytest.mark.parametrize("ask", [
    "session vwap from the bell, without premarket volume",
    "volume by hour, ignore after-hours please",
    "opening range without any pre-market bars",
    "daily range with pre-market left out",
])
def test_hours_left_out_are_not_explained(ask):
    assert "extended_hours" not in [f["id"] for f in data_catalogue.served_where_to_say(ask, "Built.")]


@pytest.mark.parametrize("ask", [
    "draw the premarket high and low",
    "no after-hours bars, but draw the premarket high",
    "not the regular session, the premarket range",
])
def test_hours_asked_for_still_are(ask):
    assert "extended_hours" in [f["id"] for f in data_catalogue.served_where_to_say(ask, "Built.")]


def test_a_limit_the_reply_states_itself_is_not_said_again():
    ask = "draw the premarket high and low"
    assert data_catalogue.served_where_to_say(ask, "They show only while the chart shows Extended Hours.") == []
    assert data_catalogue.served_where_asked("opening range, ignore premarket"), "the lanes are told all the same"


@pytest.mark.parametrize("ask,rule", [
    ("show my rules against buy and hold", rules.VERSUS_HOLDING_RULE),
    ("does this beat the market", rules.VERSUS_HOLDING_RULE),
    ("a supertrend with my own colours", rules.FLIPPING_LINE_RULE),
    ("a chandelier exit line", rules.FLIPPING_LINE_RULE),
])
def test_the_rule_reaches_its_ask(ask, rule):
    assert rule in rules.js_gated_text(ask)
    assert rule not in rules.js_gated_text("an rsi with two levels") and rule not in rules.js_core_text()

"""One part of an ask that UCT has no data for never refuses the other parts, and a reply loses none of its own words.

Written from a set of fresh requests nobody had tuned for (2027-01-01):
  1. a panel of four rows, one of them the index futures, was refused whole: three rows UCT can build were not built;
  2. A closing "tell me ... in a table" had its first two words listed as a feature left out ("Not added yet: tell me.");
  3. a reply that closed on a quoted word lost the closing quote mark.
"""
import pytest

from api.services import data_catalogue as cat
from api.services import definition_conversation as conv
from api.services import output_budget, script_reply

PANEL = ("one table before the open with the overnight high, ES and NQ futures, the pre-market percent change, "
         "and pre-market volume against its usual amount")


def test_THE_FINDING_a_market_that_is_one_row_of_a_panel_does_not_refuse_the_panel():
    assert [m["what"] for m in cat.unheld_markets(PANEL)] == ["ES futures", "NQ futures"]
    assert len(cat.parts_beside_markets(PANEL)) >= 2
    assert conv.unheld_market_turn(PANEL) is None


def test_every_lane_is_told_which_part_is_missing_what_stands_in_and_to_build_the_rest():
    part = [f for f in cat.impossible_asked(PANEL) if f["id"] == "unheld_market"]
    assert len(part) == 1 and "ES futures, NQ futures" in part[0]["real"]
    assert "SPY for the S&P 500" in part[0]["stand_in"] and "QQQ for the Nasdaq-100" in part[0]["stand_in"]
    assert "build every other part" in part[0]["stand_in"]
    assert "ES futures, NQ futures" in cat.script_lane_facts(PANEL)                       # the script lanes
    assert any(n["family"] == "unheld_market" for n in cat.impossible_notes(PANEL))       # the formula turn


def test_the_built_answer_always_says_the_missing_part():
    said = conv.with_stand_in_said({"ok": True, "turn": "js", "reply": "A table with three rows."}, PANEL)["reply"]
    assert said.startswith("A table with three rows.") and "the price of ES futures, NQ futures" in said


@pytest.mark.parametrize("message", [
    "ES futures overlay", "EURUSD on the chart", "overlay ES futures and EURUSD on my chart",
    "Plot ES futures overnight high, low and close on my chart", "EURUSD with a 20 EMA and a 50 EMA"])
def test_CONTROL_an_ask_that_stands_on_the_market_is_still_refused_by_name_with_no_call(message):
    said = conv.unheld_market_turn(message)
    assert said["gate"] == conv.UNHELD_MARKET_GATE
    assert cat.market_part(message) is None


@pytest.mark.parametrize("message,fund", [
    ("ES futures overlay", "SPY"), ("NQ1! as a line", "QQQ"), ("overlay crude oil futures", "USO"), ("plot EUR/USD", "FXE")])
def test_a_refusal_names_the_nearest_fund_uct_reads(message, fund):
    assert f"The nearest UCT reads is {fund}," in conv.unheld_market_turn(message)["reason"]


def test_CONTROL_a_market_with_no_fund_names_none():
    assert "nearest UCT reads" not in conv.unheld_market_turn("plot USDKRW")["reason"]


def test_CONTROL_a_lower_case_word_before_the_contract_is_no_contract():
    assert [m["what"] for m in cat.unheld_markets("show si and NQ futures")] == ["NQ futures"]


def test_an_ask_with_no_such_market_is_unchanged():
    words = "the 20 EMA, pre-market volume, and a table of the last five earnings moves"
    assert cat.market_part(words) is None and cat.impossible_asked(words) == []


# ── words that ask, and name nothing ──────────────────────────────────────────────────────────────────────
LONG = ("Count pullbacks in a run, number them, colour the run, shade the base, mark the pivot, add the average, "
        "label the high, label the low, draw the stop, plot relative volume, then tell me, at the bottom, the median {tail}")


def test_THE_FINDING_tell_me_is_never_listed_as_a_feature_left_out():
    ask = LONG.format(tail="gain, and the seasonality heatmap")
    assert output_budget.big_ask(ask)
    missing = output_budget.unbuilt_parts(ask, "indicator({ name: 'Pullback count' })", "Pullbacks are numbered.")
    assert "tell me" not in [m.lower() for m in missing]
    assert any("seasonality heatmap" in m for m in missing)              # a real part left out is still said


# ── the reply keeps its own quote marks ───────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("given,said", [
    ('The tooltip now says "up day."', 'The tooltip now says "up day."'),
    ('"Up day" is the new label.', '"Up day" is the new label.'),
    ('"Up day" is now "Strong day"', '"Up day" is now "Strong day"'),
    ('"The whole reply in quotes."', "The whole reply in quotes.")])
def test_a_reply_loses_only_quotes_that_wrap_all_of_it(given, said):
    assert script_reply._clean(given, 500) == said

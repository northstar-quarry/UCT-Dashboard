"""(2026-12-22) A HELPER IS OFFERED IN THE MEMBER'S OWN WORDS, and only to an ask that wants it. A gated row of
`helperTable.json` is shown to the writer when the conversation matches the row's `when` (`gated_tools`). Seven rows knew
one phrasing and missed its plain neighbours, so the writer did the work by hand:
  - trade.stop: "go long ... with a stop 2 ATR below" (the trade model was offered, the stop steer was not), a stop named
    beside entries and exits, a stop added in a later turn of a backtest;
  - eventStats: "what happened 10 days after each signal", "average next-day return", "the move on the following day";
  - divergence: "diverges from price", "RSI diverging", "price makes a lower low but RSI makes a higher low";
  - seasonality: "the average return for each calendar month", "by calendar quarter", "the strongest month";
  - volumeProfile: "where the most volume traded ... a line at that price";
  - rank: "which sector ETF is leading", "sorted from strongest to weakest", "the strongest first";
  - swings: "Williams fractals".
Every old alternative is kept. Each added row lowered quality on asks that did not need it, so every row has controls
that sit near it in words. Two rows were looked at and NOT widened, and are pinned here: a cloud or a ribbon between
plotted averages is a `fill` output (bar.linefill shades between two bar.line drawings), and a win rate or a tally is
the stats table (trade.results is the steer for a result PER TRADE).
`jsLaneHelperGateAsks.test.js` holds the browser's RegExp to the same answers (the file ships in the app)."""
import json
import re
from pathlib import Path

import pytest

from api.services import script_js_conversation as js

DOC = json.loads((Path(__file__).parent / "fixtures" / "js_helper_gate_asks.json").read_text(encoding="utf-8"))
ROWS = DOC["rows"]
YES = [(row, ask) for row, asks in ROWS.items() for ask in asks["yes"]]
NO = [(row, ask) for row, asks in ROWS.items() for ask in asks["no"]]
HELD = [(row, ask) for row, asks in DOC["held"].items() for ask in asks]
TRADE_ASKS = json.loads((Path(__file__).parent / "fixtures" / "js_trade_gate_asks.json").read_text(encoding="utf-8"))


def test_the_lists_are_big_enough_to_mean_something():
    assert set(ROWS) == {"trade.stop", "eventStats", "divergence", "seasonality", "volumeProfile", "rank", "swings"}
    for row, asks in ROWS.items():
        assert len(asks["yes"]) >= 8 and len(asks["no"]) >= 8, row
        assert not set(asks["yes"]) & set(asks["no"]), row
        assert row in js._helper_doc()["gated"], row
    assert set(DOC["held"]) == {"linefill", "trade.results"}


@pytest.mark.parametrize("row,ask", YES)
def test_an_ask_that_names_the_helper_in_plain_words_is_offered_it(row, ask):
    assert row in js.gated_tools(ask), (row, js.gated_tools(ask))


@pytest.mark.parametrize("row,ask", NO)
def test_CONTROL_an_ask_near_it_in_words_that_wants_something_else_is_not(row, ask):
    assert row not in js.gated_tools(ask), row


@pytest.mark.parametrize("row,ask", HELD)
def test_CONTROL_a_cloud_or_a_ribbon_is_no_line_fill_and_a_win_rate_is_no_result_per_trade(row, ask):
    assert row not in js.gated_tools(ask), row


def test_the_stop_steer_is_never_told_without_the_trade_model():
    """the steer says "when a build on bar.trade draws the trade's stop": it means nothing to an ask with no bar.trade"""
    asks = [ask for row in ROWS.values() for kind in ("yes", "no") for ask in row[kind]]
    asks += [ask for held in DOC["held"].values() for ask in held] + TRADE_ASKS["yes"] + TRADE_ASKS["no"]
    told = [ask for ask in asks if "trade.stop" in js.gated_tools(ask)]
    assert len(told) >= len(ROWS["trade.stop"]["yes"])
    assert [ask for ask in told if "trade.enter" not in js.gated_tools(ask)] == []
    for ask in TRADE_ASKS["no"]:                                     # a marker, a level, a sizing table: no stop steer
        assert "trade.stop" not in js.gated_tools(ask), ask
    said = js.gated_tools_text(ROWS["trade.stop"]["yes"][0])[0]
    assert "| `bar.trade.enter(" in said and "drawn from bar.trade.stop as a type: 'step' output" in said


def test_a_stop_added_in_a_later_turn_of_a_backtest_is_steered_and_a_time_stop_is_not():
    first = "backtest buying the golden cross and selling the death cross"
    assert "trade.stop" not in js.gated_tools(js.named_text(first))
    assert "trade.stop" in js.gated_tools(js.named_text("add a stop 5% under the entry", turns=[{"text": first}]))
    assert "trade.stop" not in js.gated_tools(js.named_text("add a stop 5% under the entry"))   # CONTROL: no backtest
    assert "trade.stop" not in js.gated_tools(js.named_text("make the time stop 15 bars", turns=[{"text": first}]))


def test_what_each_newly_named_ask_is_told():
    told = js.gated_tools_text(ROWS["eventStats"]["yes"][0])[0]
    assert "| `eventStats(" in told and "Never hand-kept sums of future returns" in told
    told = js.gated_tools_text(ROWS["divergence"]["yes"][0])[0]
    assert "| `divergence(" in told and "Never require a price swing and an oscillator swing on the same bar" in told
    told = js.gated_tools_text(ROWS["seasonality"]["yes"][0])[0]
    assert "| `seasonality(" in told and "never hand-kept calendar sums" in told
    assert "| `volumeProfile(" in js.gated_tools_text(ROWS["volumeProfile"]["yes"][0])[0]
    assert "A ranked table over several symbols" in js.gated_tools_text(ROWS["rank"]["yes"][0])[0]
    assert "| `swings(" in js.gated_tools_text(ROWS["swings"]["yes"][0])[0]


def test_no_trigger_holds_a_lookbehind_and_every_one_compiles_and_is_lower_case():
    for row, g in js._helper_doc()["gated"].items():
        for key in ("when", "unless"):
            rx = g.get(key)
            if rx is None:
                continue
            assert "(?<" not in rx, (row, key)                       # it ships in the app bundle (older iPhones)
            re.compile(rx)
            plain = rx.replace("\\S", "")                            # [\s\S] is the one upper-case escape in use
            assert plain == plain.lower(), (row, key)                # the text is lower-cased before it is read

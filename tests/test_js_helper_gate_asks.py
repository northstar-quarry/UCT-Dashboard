"""(2026-12-22) A HELPER IS OFFERED IN THE MEMBER'S OWN WORDS, and only to an ask that wants it. A gated row of
`helperTable.json` is shown to the writer when the conversation matches the row's `when` (`gated_tools`). Three rows knew
one phrasing and missed its plain neighbours, so the writer did the work by hand:
  - trade.stop: "go long ... with a stop 2 ATR below" (the trade model was offered, the stop steer was not), a stop named
    beside entries and exits, a stop added in a later turn of a backtest;
  - seasonality: "the average return for each calendar month", "by calendar quarter", "the strongest month";
  - swings: "Williams fractals".
Every old alternative is kept. Each added row lowered quality on asks that did not need it, so every row has controls
that sit near it in words. Six rows are pinned as NOT widened (the fixture's `held` asks):
  - linefill: a cloud or a ribbon between plotted averages is a `fill` output (bar.linefill shades between two bar.line
    drawings);
  - trade.results: a win rate or a tally is the stats table (the row is the steer for a result PER TRADE);
  - eventStats, divergence, volumeProfile: widened with the three above, then put back after a build comparison. The
    writer did as well or better by hand on those asks (event statistics measured from the event bar's close left the
    event's own move out; divergence swings were taken on intraday bars), and an ask that gains its first gated row
    loses its retrieved example programs. They wait for the helpers themselves to improve.
  - rank ("which sector ETF is leading", "sorted from strongest to weakest", "the strongest first"): widened too,
    then put back after a second build comparison. Every build passed either way, the writer used the rank helper in
    none of them, and the builds that were shown the row graded a little lower.
(2026-12-22, later) eventStats and divergence each gained an option (#6016: `base: 'before'`, `tf`) and are widened for
the asks that option serves and no others: returns after an earnings report, and a divergence named on a daily, weekly or
monthly timeframe. Their other held asks stay held (`tests/test_js_helper_new_options.py` runs the options).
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
    assert set(ROWS) == {"trade.stop", "seasonality", "swings", "eventStats", "divergence", "uses", "cells", "placed"}
    for row, asks in ROWS.items():
        assert len(asks["yes"]) >= 8 and len(asks["no"]) >= 8, row
        assert not set(asks["yes"]) & set(asks["no"]), row
        assert row in js._helper_doc()["gated"], row
    assert set(DOC["held"]) == {"linefill", "trade.results", "eventStats", "divergence", "volumeProfile", "rank"}
    for row, asks in DOC["held"].items():
        assert asks and row in js._helper_doc()["gated"], row
        # a row widened for ONE kind of ask keeps its other held asks: no ask is on both lists
        assert row not in ROWS or (row in ("eventStats", "divergence") and not set(asks) & set(ROWS[row]["yes"])), row


@pytest.mark.parametrize("row,ask", YES)
def test_an_ask_that_names_the_helper_in_plain_words_is_offered_it(row, ask):
    assert row in js.gated_tools(ask), (row, js.gated_tools(ask))


@pytest.mark.parametrize("row,ask", NO)
def test_CONTROL_an_ask_near_it_in_words_that_wants_something_else_is_not(row, ask):
    assert row not in js.gated_tools(ask), row


@pytest.mark.parametrize("row,ask", HELD)
def test_CONTROL_a_row_that_was_not_widened_keeps_refusing_these(row, ask):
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
    told = js.gated_tools_text(ROWS["seasonality"]["yes"][0])[0]
    assert "| `seasonality(" in told and "never hand-kept calendar sums" in told
    assert "| `swings(" in js.gated_tools_text(ROWS["swings"]["yes"][0])[0]
    told = js.gated_tools_text(ROWS["eventStats"]["yes"][0])[0]
    assert "| `eventStats(event, horizon = 5, { base = 'event' })" in told and "base: 'before' measures from the close before the event" in told
    told = js.gated_tools_text(ROWS["divergence"]["yes"][1])[0]
    assert "on = 'price', tf })" in told and "reads the swings off that timeframe's finished periods" in told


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

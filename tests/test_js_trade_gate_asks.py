"""(2026-12-22) THE TRADE MODEL IS OFFERED TO AN ASK THAT DESCRIBES A POSITION, in the member's own words. The trigger of
`bar.trade` (`helperTable.json` gated['trade.enter'].when) knew "backtest", "strategy" and "buy ... sell", and missed
"go long above the range and get out by the close", "long on the reclaim, flat by 4pm" and "entries and exits marked":
the writer never saw the helper, kept the position by hand, and an intraday trade was carried overnight (the helper's
`flat: 'session'` is what closes it). The trigger now also reads an entry WITH a way out. An ask for a marker, an alert, a
level or a sizing table still reads what it read before: each added row lowered quality on asks that did not need it.
`jsLaneTradeGateAsks.test.js` holds the browser's RegExp to the same answers (the file ships in the app)."""
import json
import re
from pathlib import Path

import pytest

from api.services import script_js_conversation as js

ASKS = json.loads((Path(__file__).parent / "fixtures" / "js_trade_gate_asks.json").read_text(encoding="utf-8"))
#: the three asks the trigger missed (2026-12-22)
MISSED = ("opening range breakout on the 5 minute chart, go long above the range and get out by the close",
          "intraday VWAP reclaim model, long on the reclaim, flat by 4pm",
          "ORB signals with entries and exits marked")


def test_the_lists_are_big_enough_to_mean_something_and_hold_the_three_misses():
    assert len(ASKS["yes"]) >= 12 and len(ASKS["no"]) >= 12
    assert set(MISSED) <= set(ASKS["yes"]) and not set(ASKS["yes"]) & set(ASKS["no"])


@pytest.mark.parametrize("ask", ASKS["yes"])
def test_an_ask_that_enters_and_leaves_a_position_is_offered_the_trade_model(ask):
    keys = js.gated_tools(ask)
    assert "trade.enter" in keys and "fmt" in keys, keys            # the result's format is told with bar.trade, always
    assert "| `bar.trade.enter(" in js.gated_tools_text(ask)[0]


@pytest.mark.parametrize("ask", ASKS["no"])
def test_CONTROL_a_marker_an_alert_a_level_or_a_sizing_table_is_not(ask):
    keys = js.gated_tools(ask)
    assert "trade.enter" not in keys and "fmt" not in keys and "trade.stop" not in keys, keys
    assert "bar.trade" not in js.gated_tools_text(ask)[0]


@pytest.mark.parametrize("ask", MISSED[:2])
def test_an_intraday_model_reads_how_its_trades_close_by_the_sessions_end(ask):
    assert "enter(side, { flat: 'session' })" in js.gated_tools_text(ask)[0]


def test_the_way_out_may_come_in_a_later_turn_and_a_turn_may_open_with_the_side():
    first = "vwap reclaim arrows on the 5 minute chart"
    assert "trade.enter" not in js.gated_tools(js.named_text(first))
    later = "long above the opening range high and sell on a close back inside it"
    assert "trade.enter" in js.gated_tools(js.named_text(later, turns=[{"text": first}]))      # the text opens with it
    assert "trade.enter" in js.gated_tools(js.named_text(first, turns=[{"text": later}]))      # a line opens with it
    assert "trade.enter" not in js.gated_tools("how " + later)       # CONTROL: 'how long above ...' is a duration


def test_the_result_format_keeps_the_trade_models_trigger_and_neither_holds_a_lookbehind():
    gated = js._helper_doc()["gated"]
    when = gated["trade.enter"]["when"]
    assert gated["fmt"]["when"] == when
    assert "(?<" not in when                                         # it ships in the app bundle (older iPhones)
    assert when == when.lower()                                      # the text is lower-cased before it is read
    re.compile(when)
    # every ask the stop steer answers is still a trade ask (the steer is never told without bar.trade itself)
    for ask in ("trailing stop", "stop loss", "stops for my trades", "a strategy with a stop", "backtest stops"):
        assert "trade.enter" in js.gated_tools(ask), ask


def test_a_net_and_gross_ask_is_told_both_come_from_one_book():
    """(set x X034) the writer kept a second book by hand for the gross column, and the two columns did not agree."""
    text = js.gated_tools_text("Backtest a 20 day high breakout that sells on a 10 day low. Charge 0.1% commission per side "
                               "and 0.2% slippage on every fill and show net and gross results next to each other")[0]
    assert "stats().gross holds the same keys" in text and "grossPct beside pct" in text
    assert "never from a second book kept by hand" in text

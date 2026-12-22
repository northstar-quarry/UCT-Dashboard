"""⭐⭐ (2026-12-21, capability N535, 3 of 12 gradings: a stop drawn as a sloped line, and one trade's stop joined to the
next trade's by a tall vertical connector) THE STOP TO DRAW IS `bar.trade.stop`, as a step. The writer is told so when a
trade ask names a stop, and only then; the server's run of the prelude answers as the chart does
(`jsLaneTradeStopLine.test.js` is the chart's half)."""
import pytest

from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl

N535 = ("On intraday charts take continuation entries after pullbacks inside a trend, trail the stop under structure, and "
        "show each model trade's entry, stop and result with a stats panel")


@pytest.mark.parametrize("ask", [
    N535,
    "backtest the 20/50 cross with a 5% stop loss and show the win rate",
    "a strategy that buys breakouts and draws its trailing stop",
    "show each trade with its stop on the chart",
])
def test_a_trade_ask_that_names_a_stop_is_told_how_to_draw_it(ask):
    keys = js.gated_tools(ask)
    assert "trade.stop" in keys and "trade.enter" in keys
    said = js.gated_tools_text(ask)[0]
    for piece in ("drawn from bar.trade.stop as a type: 'step' output", "never type: 'line'",
                  "never joined to the next trade's", "bar.trade.open.stop"):
        assert piece in said, piece


@pytest.mark.parametrize("ask", [
    "backtest buying RSI dips and show the win rate and total return",       # a trade ask that names no stop
    "plot a chandelier stop line under price",                              # a stop that is no trade's
    "supertrend with its stop level",
    "plot the 14-period RSI in its own pane",
    "stop drawing the average after the close",
])
def test_CONTROL_any_other_ask_reads_what_it_read_before(ask):
    assert "trade.stop" not in js.gated_tools(ask)
    assert "bar.trade.stop" not in js.gated_tools_text(ask)[0]


def test_it_is_never_told_without_bar_trade_itself_and_adds_nothing_to_the_text_every_ask_reads():
    asks = [N535, "trailing stop", "stop loss", "stops for my trades", "a strategy with a stop", "backtest stops",
            "move the stop to breakeven after one R on each trade"]
    for ask in asks:
        keys = js.gated_tools(ask)
        assert "trade.stop" in keys and "trade.enter" in keys, ask
    assert "bar.trade.stop" not in js.contract()


def test_the_servers_run_breaks_the_stop_between_two_trades_on_one_bar():
    ohlc = [(100, 101, 99, 100), (100, 101, 99, 100), (100, 102, 99, 101), (101, 102, 96, 98), (98, 99, 97, 98),
            (98, 105, 97, 104), (104, 105, 103, 104)]
    bars = [{"t": f"2026-03-{i + 2:02d}", "o": o, "h": h, "l": lo, "c": c, "v": 100} for i, (o, h, lo, c) in enumerate(ohlc)]
    src = ("indicator({ pane: 'price', outputs: { stop: { type: 'step' }, raw: { type: 'value' } }, compute(bar) { "
           "const i = bar.index, t = bar.trade; if (i === 1) t.enter('long', { stop: 97 }); "
           "if (i === 3) t.enter('short', { stop: 104 }); "
           "return { stop: t.stop, raw: t.open ? t.open.stop : null } } })")
    out = ssl.run(src, bars)
    num = lambda col: [v if isinstance(v, (int, float)) else None for v in col]   # noqa: E731
    assert num(out["columns"]["stop"]) == [None, 97, 97, None, 104, None, None]
    assert num(out["columns"]["raw"]) == [None, 97, 97, 104, 104, None, None]     # CONTROL: the level itself is unchanged

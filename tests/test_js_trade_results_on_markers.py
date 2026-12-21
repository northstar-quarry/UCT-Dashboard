"""⭐⭐ (2026-12-21, capability N535, 4 of 12 gradings: "by default only the newest 50 result labels are kept, 50 labels for
128 trades") EVERY TRADE KEEPS ITS RESULT. Asked for each trade's result, builds wrote a `bar.label` per exit on a ring of
50 ids (the house cap on labels), so older trades lost theirs. A marker is drawn for every bar it is true on: the result
rides the exit marker's text. The writer is told so when the ask names each trade's result, and only then."""
import pytest

from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl

N535 = ("On intraday charts take continuation entries after pullbacks inside a trend, trail the stop under structure, and "
        "show each model trade's entry, stop and result with a stats panel")


@pytest.mark.parametrize("ask", [
    N535,
    "backtest the 20/50 cross and label every trade with its return",
    "show the result of each trade on the chart",
    "mark all trades and print each trade's profit",
    "backtest it and show trade results on the chart",
])
def test_an_ask_for_each_trades_result_is_told_to_carry_it_on_the_exit_marker(ask):
    keys = js.gated_tools(ask)
    assert "trade.results" in keys and "trade.enter" in keys
    said = js.gated_tools_text(ask)[0]
    for piece in ("written on the trade's exit marker, never in a label per trade", "bar.trade.last",
                  "text: '<key>'", "labels are kept to the newest 50"):
        assert piece in said, piece


@pytest.mark.parametrize("ask", [
    "backtest buying RSI dips with a stop and a target and show the win rate",
    "how often does this setup work, show trades win rate and total return",
    "size the position to risk 1% of the account per trade",
    "plot the 14-period RSI in its own pane",
    "label each swing high with its price",
])
def test_CONTROL_an_ask_that_names_no_per_trade_result_reads_what_it_read_before(ask):
    assert "trade.results" not in js.gated_tools(ask)
    assert "never in a label per trade" not in js.gated_tools_text(ask)[0]


def test_it_is_a_sentence_not_a_helper_and_a_marker_is_drawn_for_every_trade():
    doc = js._helper_doc()
    assert doc["gated"]["trade.results"].get("guide") is True                # no row of its own, no helper to find
    assert "never in a label per trade" not in js.contract()                   # nothing added to the text every ask reads
    # the pattern it names: a marker true on each exit with its result as a value. 60 trades, 60 marks, 60 results
    src = ("indicator({ outputs: { out: { type: 'marker', position: 'above', shape: 'circle', text: 'res' }, "
           "res: { type: 'value', label: 'Result %', format: 'signedPercent' } }, compute(bar) { const t = bar.trade; "
           "if (t.open) t.exit(); else t.enter('long'); const last = t.last; "
           "return { out: !!last, res: last ? last.pct : null } } })")
    bars = [{"t": 1767623400 + 300 * i, "o": 10, "h": 11, "l": 9, "c": 10 + (i % 7) * 0.1, "v": 100} for i in range(120)]
    out = ssl.run(src, bars)
    marks = [i for i, v in enumerate(out["columns"]["out"]) if v]
    results = [i for i, v in enumerate(out["columns"]["res"]) if isinstance(v, (int, float))]
    assert len(marks) == 60 and marks == results

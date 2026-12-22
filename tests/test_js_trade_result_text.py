"""⭐⭐ (2026-12-21, capability N535, 7 of 12 gradings) A TRADE'S RESULT READS AS A SIGNED PERCENT. On an exit marker it was
the bare value ("0", "0.17", "-0.54"), and a stats table showed max drawdown with a plus sign. The writer is told the one
house format with `bar.trade`, and with nothing else; the server's run of the prelude writes it as the chart does
(`jsLaneTradeResultText.test.js` is the chart's half)."""
from api.services import script_js_conversation as js
from api.services import script_server_lane as ssl

TRADE_ASK = "take pullback entries, trail the stop and show each model trade's entry, stop and result with a stats panel"
PLAIN = "plot the 14-period RSI in its own pane"
BARS = [{"t": f"2026-03-{i + 2:02d}", "o": 10, "h": 11, "l": 9, "c": 10 + i, "v": 100} for i in range(12)]


def test_a_trade_ask_is_told_the_result_format_and_no_other_ask_is():
    assert "fmt" in js.gated_tools(TRADE_ASK) and "trade.enter" in js.gated_tools(TRADE_ASK)
    said = js.gated_tools_text(TRADE_ASK)[0]
    for piece in ("| `bar.fmt(value, format)` |", "format: 'signedPercent'", "bar.fmt(t.pct, 'signedPct')",
                  "Max drawdown is a size", "with no plus sign"):
        assert piece in said, piece
    # CONTROL: an ask that names no trade reads the text it read before (the row is gated, the sentence unsaid)
    assert js.gated_tools(PLAIN) == []
    assert "bar.fmt(" not in js.helper_table() and "signedPct' (a result" not in js.contract()
    # the contract's own word for a marker's text names both percent formats
    assert "under `format: 'signedPercent'`" in js.contract()


def test_the_servers_run_writes_a_result_as_the_chart_does():
    src = ("indicator({ outputs: { r: { type: 'value', format: 'signedPercent' }, p: { type: 'value', format: 'percent' } }, "
           "compute(bar) { if (bar.isLast) { bar.table('t', null, [0.17, -0.54, 0.004, -0.004].map((v) => [bar.fmt(v, 'signedPct')])); "
           "bar.rows('s', null, [['Max drawdown', 0.62, 'signedPct'], ['Total return', 0.62, 'signedPct']]) } "
           "return { r: 1, p: 1 } } })")
    out = ssl.run(src, BARS, raw_drawings=True)
    by_id = {d.get("id"): d for d in out["drawings_raw"]}
    texts = lambda d: [c["props"]["text"] for c in sorted(d["cells"], key=lambda c: (c["row"], c["col"]))]   # noqa: E731
    assert texts(by_id["t"]) == ["+0.17%", "-0.54%", "0.00%", "0.00%"]
    assert texts(by_id["s"]) == ["Max drawdown", "0.62%", "Total return", "+0.62%"]
    outs = out["meta"]["outputs"]
    assert outs["r"]["format"] == "percent" and outs["r"]["signed"] is True
    assert outs["p"]["format"] == "percent" and "signed" not in outs["p"]

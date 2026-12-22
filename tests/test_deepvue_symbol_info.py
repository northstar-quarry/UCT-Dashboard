"""`bar.symbolInfo` of a pasted Deepvue program names the symbol it runs on, on the server too.

(2026-12-22) The paste layer gave it ``symbol: None`` always, so a program that looks its ticker up in a table by
``(bar.symbolInfo || {}).symbol`` drew nothing. The chart's half is ``jsLaneDeepvueSymbol.test.js``; these hold the
server's runs of the same prelude (the lane, an alert, a scan row) to it. The program is this test's own."""
from __future__ import annotations

import json

import pytest

quickjs = pytest.importorskip("quickjs")

from api.services import alert_user_series as aus  # noqa: E402
from api.services import script_server_lane as ssl  # noqa: E402

N = 40
BARS = [{"t": 1735776000 + 86400 * i, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.0 + i % 7, "v": 1000 + i} for i in range(N)]
PASTED = """globalThis.indicator = {
  name: 'Lookup', panel: 'separate', params: {},
  outputs: { level: { type: 'line', color: '#EAB308', label: 'Level' } },
  compute: (bar) => {
    const LEVELS = { AAPL: 187.5, MSFT: 402 };
    const s = bar.symbolInfo || {};
    if (bar.isLast) bar.table('t', 'top_right', 1, 1, {}).cell(0, 0, s.symbol + '/' + s.ticker + '/' + bar.ticker, {});
    return { level: LEVELS[s.symbol] === undefined ? null : LEVELS[s.symbol] };
  },
};
"""


@pytest.fixture(scope="module")
def source():
    return ssl.port_deepvue(PASTED)["source"]


def _cell(run):
    return next(d for d in run["drawings_raw"] if d["kind"] == "table")["cells"][0]["props"]["text"]


def test_a_run_reads_its_symbol_in_compute_and_in_a_last_bar_table(source):
    r = ssl.run(source, BARS, ticker=" aapl ", raw_drawings=True)
    assert r["columns"]["level"] == [187.5] * N
    assert _cell(r) == "AAPL/AAPL/AAPL"
    assert ssl.run(source, BARS, ticker="MSFT")["columns"]["level"] == [402] * N


def test_a_run_that_names_no_symbol_reads_null_never_an_empty_string(source):
    r = ssl.run(source, BARS, raw_drawings=True)
    assert r["columns"]["level"] == [None] * N
    assert _cell(r) == "null/null/"


@pytest.mark.parametrize("order", [("AAPL", "MSFT"), ("MSFT", "AAPL"), ("AAPL", None, "MSFT")])
def test_one_runtime_over_many_symbols_never_reads_the_one_before(source, order):
    """No server run reuses a context today (`script_server_lane.run` makes one each time); held in case one ever does."""
    ctx = quickjs.Context()
    ctx.eval(ssl.prelude())
    ctx.eval(source)
    rows = [[b["o"], b["h"], b["l"], b["c"], b["v"], b["t"] * 1000] for b in BARS]
    seen = [json.loads(ctx.eval("__run(%s)" % json.dumps({
        "bars": rows, "inputs": {}, "data": {}, "caps": ssl.drawing_caps(), **({"ticker": s} if s else {})})))
        ["columns"]["level"][-1] for s in order]
    assert seen == [{"AAPL": 187.5, "MSFT": 402, None: None}[s] for s in order]


@pytest.mark.parametrize("order", [("AAPL", "MSFT", "AAPL"), ("MSFT", "AAPL", "MSFT")])
def test_an_alert_and_a_scan_row_read_their_own_symbol_in_either_order(source, order):
    """One value function over many symbols, as a scan calls it: nothing between the runs keeps the symbol before."""
    definition = {"id": "u_d5e000000001", "compute": {"kind": "script", "source": source},
                  "plots": [{"key": "level", "style": "line"}], "inputs": []}
    fn = aus._make_script_value_fn("u_d5e000000001", "level", definition)
    want = {"AAPL": 187.5, "MSFT": 402}
    for sym in order:
        assert fn.column(BARS, None, "D", sym, data={}) == [want[sym]] * N           # a scan row
        assert aus.call_series(fn, BARS, {}, tf="D", sym=sym) == want[sym]           # an alert

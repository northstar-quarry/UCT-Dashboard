"""`bar.ticker` on the server: every place a JavaScript indicator is run here is told which symbol its bars are of.

(2026-12-21, rig set N, capability-N044.) A planner for trades the member types in asked "is this trade on this chart" by
comparing another symbol's close to this bar's close, because a program could not read where it runs. The chart hands
its symbol to the run (`jsLaneTicker.test.js`); these hold the server's run sites to the same: the lane itself, an alert
(a plot that declares no read is called with the bars alone, so the symbol has its own way in), a scan row, the door's
self-check and the writer's probe. Each is asked on one symbol and, as the control, on another.
"""
from __future__ import annotations

import math
from datetime import date, timedelta
from pathlib import Path

import pytest

from api.services import alert_user_series as aus
from api.services import door_self_verify as dsv
from api.services import indicator_alert_evaluator as ev
from api.services import script_js_conversation as sjs
from api.services import script_server_lane as ssl

pytest.importorskip("quickjs")

N = 160
_DAYS = [date(2025, 1, 1) + timedelta(days=i) for i in range(N)]
BARS = [{"t": int(_DAYS[i].strftime("%Y%m%d")), "o": c - 0.3, "h": c + 1.0, "l": c - 1.0, "c": c, "v": 1000 + i}
        for i, c in enumerate(round(100 + 12 * math.sin(i / 9.0) + i * 0.05, 4) for i in range(N))]
USER = "ticker-user"
FAR_FUTURE = 4102444800.0

#: 1 on AAPL's bars and 0 on any other symbol's: decided by the name alone
ON_AAPL = "indicator({ outputs: { on: {} }, compute(bar) { return { on: bar.ticker === 'AAPL' ? 1 : 0 } } })"
#: the same, for a script that also reads another symbol (called with the timeframe and no symbol, `call_series`)
ON_AAPL_READS = ("indicator({ symbols: ['SPY'], outputs: { on: {} }, compute(bar) { bar.symbol('SPY', 'close'); "
                 "return { on: bar.ticker === 'AAPL' ? 1 : 0 } } })")


@pytest.fixture(autouse=True)
def _clean_registry():
    yield
    aus.forget(USER)


def _on(source, **kw):
    return ssl.run(source, BARS, **kw)["columns"]["on"]


# ------------------------------------------------------------------------------------------------------- the lane

def test_the_run_reads_the_symbol_it_is_handed_in_the_charts_spelling():
    assert set(_on(ON_AAPL, ticker="AAPL")) == {1}
    assert set(_on(ON_AAPL, ticker=" aapl ")) == {1}
    assert ssl.chart_ticker(" brk.b ") == "BRK.B"


def test_CONTROL_another_symbol_and_no_symbol_are_not_this_one():
    assert set(_on(ON_AAPL, ticker="MSFT")) == {0}
    assert set(_on(ON_AAPL)) == {0}
    # no symbol is '' (text a program may call a method on), never null
    src = "indicator({ outputs: { on: {} }, compute(bar) { return { on: bar.ticker.toLowerCase() === '' ? 1 : 0 } } })"
    assert set(_on(src)) == {1} and set(_on(src, ticker=None)) == {1} and set(_on(src, ticker=7)) == {1}
    assert [ssl.chart_ticker(x) for x in (None, 7, "", "  ")] == ["", "", "", ""]


def test_the_chart_and_the_server_spell_a_symbol_the_same_way():
    """The chart's `scriptTicker` and the server's `chart_ticker` are twins: both are text, trimmed, upper case."""
    js = (Path(ssl.PRELUDE_PATH).parent / "packBars.js").read_text(encoding="utf-8")
    assert "export const scriptTicker = (sym) => (typeof sym === 'string' ? sym.trim().toUpperCase() : '')" in js


# ------------------------------------------------------------------------------------------------------- an alert

def _arm(def_id, source, sym):
    definition = {"id": def_id, "compute": {"kind": "script", "source": source},
                  "plots": [{"key": "on", "style": "line"}], "inputs": []}
    fns, _note = aus._admit_script_definition({"def_id": def_id}, def_id, definition, BARS, {}, "D", sym)
    for address, fn in fns:
        aus.USER_FUNCS[aus.scoped_key(USER, address)] = fn
    return dict(fns)


def _fired(alert):
    _v, triggered, _at = ev._evaluate_one_closed(alert, BARS, now_epoch=FAR_FUTURE)
    return triggered


def test_an_alert_is_evaluated_on_the_symbol_it_was_set_on():
    def_id = "u_71c0e70000a1"
    fn = _arm(def_id, ON_AAPL, "AAPL")[f"{def_id}.on"]
    assert not fn.reads_symbols and not fn.reads_data and fn.reads_daily is None    # the shape called with the bars alone
    assert aus.call_series(fn, BARS, {}, tf="D", sym="AAPL") == 1
    assert aus.call_series(fn.column, BARS, {}, tf="D", sym="AAPL") == [1] * N
    alert = {"id": 1, "user_id": USER, "sym": "AAPL", "tf": "D", "indicator": f"{def_id}.on",
             "condition": "above", "threshold": 0.5}
    assert _fired(alert) is True


def test_CONTROL_the_same_alert_on_another_symbol_reads_that_symbol():
    def_id = "u_71c0e70000a2"
    fn = _arm(def_id, ON_AAPL, "MSFT")[f"{def_id}.on"]
    assert aus.call_series(fn, BARS, {}, tf="D", sym="MSFT") == 0
    assert aus.call_series(fn.column, BARS, {}, tf="D", sym="MSFT") == [0] * N
    alert = {"id": 2, "user_id": USER, "sym": "MSFT", "tf": "D", "indicator": f"{def_id}.on",
             "condition": "above", "threshold": 0.5}
    assert _fired(alert) is False


def test_a_script_that_reads_another_symbol_is_told_its_own_too(monkeypatch):
    """Such a plot is called with the timeframe and NO symbol (`call_series`); its ticker still arrives."""
    seen = []
    real = ssl.run

    def spy(source, bars, *a, **kw):
        seen.append(kw.get("ticker"))
        return real(source, bars, *a, **{**kw, "reads": None})    # (the read itself is not this test's)
    definition = {"id": "u_71c0e70000a3", "compute": {"kind": "script", "source": ON_AAPL_READS, "symbols": ["SPY"]},
                  "plots": [{"key": "on", "style": "line"}], "inputs": []}
    fn = aus._make_script_value_fn("u_71c0e70000a3", "on", definition)
    assert fn.reads_symbols == ("SPY",)
    monkeypatch.setattr(ssl, "run", spy)
    try:
        aus.call_series(fn, BARS, {}, tf="D", sym="AAPL")
    except Exception:  # noqa: BLE001 -- the declared read is not supplied in this test; the call shape is what is read
        pass
    assert seen == ["AAPL"]


def test_a_scan_row_names_its_symbol_the_way_the_scan_calls_the_column():
    """`scan_evaluator` calls ``fn.column(rows, None, tf, sym, data=...)``: the row's symbol is the run's."""
    definition = {"id": "u_71c0e70000a4", "compute": {"kind": "script", "source": ON_AAPL},
                  "plots": [{"key": "on", "style": "line"}], "inputs": []}
    fn = aus._make_script_value_fn("u_71c0e70000a4", "on", definition)
    assert fn.column(BARS, None, "D", "AAPL", data={}) == [1] * N
    assert fn.column(BARS, None, "D", "NVDA", data={}) == [0] * N


def test_CONTROL_a_plot_that_is_no_script_is_called_as_it_was():
    calls = []

    def plain(bars, params):
        calls.append((len(bars), params))
        return 5.0
    assert aus.call_series(plain, BARS, {"a": 1}, tf="D", sym="AAPL") == 5.0 and calls == [(N, {"a": 1})]


# ------------------------------------------------------------------------------------------------ the door's check

def test_every_run_of_the_self_check_is_on_the_charts_symbol(monkeypatch):
    seen = []
    real = ssl.run

    def spy(source, bars, *a, **kw):
        seen.append(kw.get("ticker"))
        return real(source, bars, *a, **kw)
    monkeypatch.setattr(ssl, "run", spy)
    src = ("indicator({ name: 'On this chart', pane: 'own', inputs: {}, data: [], symbols: [], timeframes: [], "
           "outputs: { on: { type: 'line', label: 'On' } }, "
           "compute(bar) { return { on: bar.ticker === 'AAPL' ? bar.close : null } } })")
    here = dsv._verify_js(src, "a line of the close", {"sym": "aapl", "tf": "D"}, bars=BARS)
    assert here.ran, here.skipped
    assert seen and set(seen) == {"AAPL"}, seen
    assert not [f.code for f in here.findings if f.code in ("plots-empty", "pane-empty")], here.findings
    # CONTROL: the same build checked on another chart has no value on any bar, and the check says so
    seen.clear()
    there = dsv._verify_js(src, "a line of the close", {"sym": "MSFT", "tf": "D"}, bars=BARS)
    assert there.ran and set(seen) == {"MSFT"}
    assert [f.code for f in there.findings if f.code in ("plots-empty", "pane-empty")], there.findings


def test_the_writers_probe_runs_on_a_symbol_no_setting_holds(monkeypatch):
    """The probe's bars are made up: its symbol is a name no member types, so a planner whose slots start empty is as
    quiet there as on a chart of another symbol, and a program may call a string's methods on it."""
    seen = []
    real = ssl.run

    def spy(source, bars, *a, **kw):
        seen.append(kw.get("ticker"))
        return real(source, bars, *a, **kw)
    monkeypatch.setattr(ssl, "run", spy)
    src = ("indicator({ name: 'p', pane: 'own', inputs: { t: { type: 'text', default: '', label: 'Ticker' } }, data: [], "
           "symbols: [], timeframes: [], outputs: { v: { type: 'line' } }, "
           "compute(bar) { return { v: bar.input.t.trim().toUpperCase() === bar.ticker ? null : bar.close } } })")
    problem, _hint = sjs.program_check(src)
    assert problem is None, problem
    assert seen and set(seen) == {sjs.PROBE_TICKER} and sjs.PROBE_TICKER == ssl.chart_ticker(sjs.PROBE_TICKER)


# ------------------------------------------------------------------------------------------------ the writer's row

def test_the_row_and_its_steer_ride_only_with_an_ask_that_names_a_ticker():
    doc = sjs._helper_doc()
    assert "ticker" in doc["gated"] and any(sig == "ticker" for sig, _r, _n in doc["bar"])
    ask = ("Let me type in up to 8 trades (ticker, side, entry, stop, date, shares). When I open one of those tickers "
           "draw its entry and stop")
    assert "ticker" in sjs.gated_tools(ask)
    said, _ = sjs.gated_tools_text(ask)
    assert "| `bar.ticker` |" in said and "=== bar.ticker" in said and "Never by price" in said
    assert "`bar.ticker`" not in sjs.helper_table()                       # not in the text every ask reads
    assert "(?<" not in doc["gated"]["ticker"]["when"]                    # (it ships in the app: no lookbehind)


@pytest.mark.parametrize("ask", [
    "plot a 20 ema",
    "rsi with a 50 line, green above and red below",
    "mark the bars where volume is twice its 50 day average",
    "show the trend with a supertrend and colour the candles",
])
def test_CONTROL_an_ask_that_names_no_ticker_is_told_nothing_of_it(ask):
    assert "ticker" not in sjs.gated_tools(ask)

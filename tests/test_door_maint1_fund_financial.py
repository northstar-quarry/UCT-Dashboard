"""2026-12-08 maint1 (6): a company-figure read of the chart's own symbol on a FUND is refused at build time by name,
never left to stop the chart at runtime (`other-symbol:financial-none`)."""
import inspect

from api.services import script_js_conversation as sjs
from api.services import ticker_search_index

SRC = ("indicator({ name: 'Rate', data: ['EV-FFR-D0'], outputs: { r: { type: 'line' } } }, "
       "(bar) => ({ r: bar.data('EV-FFR-D0') }))")


def test_an_own_symbol_financial_read_on_a_fund_is_refused_by_name(monkeypatch):
    monkeypatch.setattr(ticker_search_index, "is_fund", lambda s: s == "SPY")
    why = sjs.fund_financial_problem(SRC, {"sym": "SPY", "tf": "D"})
    assert why and "SPY is a fund" in why and "EV-FFR-D0" in why


def test_control_a_company_or_another_symbols_read_is_left(monkeypatch):
    monkeypatch.setattr(ticker_search_index, "is_fund", lambda s: s == "SPY")
    assert sjs.fund_financial_problem(SRC, {"sym": "AAPL", "tf": "D"}) is None
    other = SRC.replace("'EV-FFR-D0'", "'EV-FRA-D0@NVDA'")
    assert sjs.fund_financial_problem(other, {"sym": "SPY", "tf": "D"}) is None


def _countdown(extra):
    return ("indicator({ name: 'Days to', data: ['EV-FNE-D0'], outputs: { v: { type: 'value' } }, compute(bar) { "
            "const e = bar.data('EV-FNE-D0'); " + extra + " if (bar.isLast) bar.table('t', 'bottom_left', [['Earnings', String(e)]]); "
            "return { v: bar.close } } })")


def test_a_program_that_reads_more_than_the_figure_is_built_on_a_fund_too(monkeypatch):
    """(2026-12-31) the countdown to the next Fed meeting, expiration and earnings asked on SPY: a program is for every chart,
    and the chart leaves the one figure blank and says so."""
    monkeypatch.setattr(ticker_search_index, "is_fund", lambda s: s == "SPY")
    here = {"sym": "SPY", "tf": "D"}
    assert sjs.fund_financial_problem(_countdown("const f = bar.calendar('fed');"), here) is None
    assert sjs.fund_financial_problem(_countdown("const m = bar.ta.sma(bar.close, 50);"), here) is None
    assert sjs.fund_financial_problem(_countdown("").replace("data: ['EV-FNE-D0']", "data: ['EV-FNE-D0', 'ECON:UST10Y']"), here) is None


def test_CONTROL_the_price_it_returns_and_a_read_named_in_a_comment_are_no_other_read(monkeypatch):
    monkeypatch.setattr(ticker_search_index, "is_fund", lambda s: s == "SPY")
    assert "SPY is a fund" in sjs.fund_financial_problem(_countdown("// bar.calendar('fed') is not read\n"), {"sym": "SPY", "tf": "D"})


def test_the_check_runs_in_the_js_turn():
    assert "problem = fund_financial_problem(source, chart)" in inspect.getsource(sjs.js_turn)

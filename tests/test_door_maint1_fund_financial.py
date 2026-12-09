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


def test_the_check_runs_in_the_js_turn():
    assert "problem = fund_financial_problem(source, chart)" in inspect.getsource(sjs.js_turn)

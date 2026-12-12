"""ENGINE NUMBER PENDING (syminfo-type) -- the Python twin settles ``syminfo.type`` exactly as bind.js:
by the symbol's instrument class, from a capture-witnessed row of ``symbolScope.json::instrument_type`` only
(``symbolInstrumentType.test.js`` holds bind.js to the same answers)."""
from api.services import ast_bind as B


def test_the_served_table():
    assert B.SYMBOL_INSTRUMENT_TYPE == {"Stock": "stock", "ETF": "fund"}


def test_stock_and_etf():
    assert B.symbol_constants({"ticker": "RDDT", "exchange": "NYSE", "securityType": "Stock"})["syminfo.type"] == "stock"
    assert B.symbol_constants({"ticker": "SPY", "exchange": "NYSE Arca", "securityType": "ETF"})["syminfo.type"] == "fund"


def test_unwitnessed_class_leaves_it_unsettled():
    for cls in ("ADR", "Crypto", "", None):
        assert "syminfo.type" not in B.symbol_constants({"ticker": "X", "exchange": "NYSE", "securityType": cls})
    assert "syminfo.type" not in B.symbol_constants_with({}, {"ticker": "X", "securityType": "Stock"})


def test_a_row_missing_a_field_serves_nothing():
    full = {"value": "fund", "witnesses": ["AMEX:SPY"], "captures": ["x.json"], "captured": "d", "how": "h"}
    for k in full:
        rest = {kk: vv for kk, vv in full.items() if kk != k}
        assert B.instrument_type_table({"by_class": {"ETF": rest}}) == {}

"""Engine 152: the tick of a Nasdaq warrant, the server's copy of ``bind.js`` (``warrantTick.test.js`` grades the captures)."""
import pytest

from api.services.ast_bind import symbol_constants


@pytest.mark.parametrize("ticker, exchange, tick, scale", [
    ("DFLIW", "NASDAQ", "0.0001", "10000"), ("GRRRW", "NASDAQ", "0.0001", "10000"),
    ("YHNAU", "NASDAQ", "0.01", "100"), ("AAPL", "NASDAQ", "0.01", "100"),
    ("SNOW", "NYSE", "0.01", "100"), ("ABCDW", "NYSE", "0.01", "100"),
])
def test_the_tick_of_a_listing(ticker, exchange, tick, scale):
    got = symbol_constants({"ticker": ticker, "exchange": exchange})
    assert (got["syminfo.mintick"], got["syminfo.pricescale"]) == (tick, scale)

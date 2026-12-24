"""(2026-12-23) A coin is never looked up as a stock.

Measured on a never-viewed coin's first daily chart: its candles were ready in 0.35 s and drawn after 3-7 s. The chart
asks every symbol for its profile, listing day, markers and ratings; for a coin each went to Yahoo, FMP and Finnhub,
found nothing, and was asked again on the next view.
"""
import asyncio

import pytest

from api import crypto_bars
from api.routers import earnings, research, ticker_meta
from api.services import route_lanes

PAIR = "WIFUSD"


class Lane(AssertionError):
    """The route went to the reference lane: the path that reads vendors."""


@pytest.fixture(autouse=True)
def setup(monkeypatch):
    crypto_bars._reset_for_tests()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setattr(crypto_bars, "_ensure_list", lambda: None)
    monkeypatch.setattr(crypto_bars, "_is_site_ticker", lambda s: s == "MUSD")
    monkeypatch.setattr(crypto_bars, "_listed", {
        PAIR: {"name": "dogwifhat", "base": "WIF", "quote": "USD"}, "MUSD": {"name": "M", "base": "M", "quote": "USD"}})

    async def lane(*a, **k):
        raise Lane(a[1])
    monkeypatch.setattr(route_lanes, "serve_split", lane)
    yield
    crypto_bars._reset_for_tests()


ROUTES = {
    "meta": lambda s: ticker_meta.ticker_meta_route(s),
    "ipo": lambda s: ticker_meta.ticker_ipo_route(s),
    "markers": lambda s: earnings.chart_markers_route(s, days=36500),
    "snapshot": lambda s: research.research_snapshot_route(s),
}


@pytest.mark.parametrize("kind", ROUTES)
@pytest.mark.parametrize("symbol", [PAIR, "BTCUSD", "wifusd"])
def test_a_coin_is_answered_with_no_lookup(kind, symbol):
    assert asyncio.run(ROUTES[kind](symbol)) == crypto_bars.stock_facts(kind, symbol)


@pytest.mark.parametrize("kind", ROUTES)
@pytest.mark.parametrize("symbol", ["NVDA", "MUSD", "NOTLISTEDUSD"])
def test_control_a_stock_or_unknown_symbol_keeps_its_own_path(kind, symbol):
    with pytest.raises(Lane):
        asyncio.run(ROUTES[kind](symbol))


def test_the_answers():
    assert crypto_bars.stock_facts("meta", PAIR)["name"] == "dogwifhat"
    ipo = crypto_bars.stock_facts("ipo", PAIR)
    # final, so the chart does not ask again every 65 s; no date, so no IPO badge
    assert ipo["first_trade_final"] is True and ipo["list_date"] is None and ipo["first_trade_date"] is None
    assert crypto_bars.stock_facts("markers", PAIR) == {"earnings": [], "splits": [], "dividends": []}
    with pytest.raises(ValueError):
        crypto_bars.stock_facts("nope", PAIR)


def test_the_switch_off_leaves_listed_pairs_to_the_stock_path(monkeypatch):
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "0")
    assert crypto_bars.stock_facts("meta", PAIR) is None


def test_a_batch_names_the_coin_and_does_not_call_it_missing(monkeypatch):
    monkeypatch.setattr(ticker_meta, "peek_ticker_meta", lambda s: None)
    out = ticker_meta.ticker_meta_batch(ticker_meta.TickerMetaBatchIn(tickers=[PAIR, "NVDA"]))
    assert out["results"][PAIR]["name"] == "dogwifhat" and out["missing"] == ["NVDA"]


def test_the_ratings_answer_is_the_routes_own_empty_shape(monkeypatch):
    def boom(sym):
        raise RuntimeError("provider down")
    empty = research.research_snapshot(PAIR, _get=boom)
    assert set(crypto_bars.stock_facts("snapshot", PAIR)) == set(empty)

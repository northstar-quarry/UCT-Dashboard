"""Finviz stopped putting ETFs in its whole-market export on 2026-12-07; both readers ask for them by themselves."""
import httpx
import pytest

STOCKS = "Ticker,Company,Sector,Industry,Average Volume,Price\nAAPL,Apple Inc,Technology,Consumer Electronics,44238.23,342.20\n"
ETFS = "Ticker,Company,Security Type,Average Volume,Price\nNVDL,GraniteShares 2x Long NVDA Daily ETF,Exchange Traded Fund,36163.54,11.23\n"
BOTH = STOCKS + "NVDL,GraniteShares 2x Long NVDA Daily ETF,Financial,Exchange Traded Fund,36163.54,11.23\n"


@pytest.fixture
def finviz(monkeypatch):
    monkeypatch.setenv("FINVIZ_API_KEY", "placeholder")
    held = {"main": STOCKS, "etf": ETFS, "calls": 0}

    def get(url, params=None, **k):
        held["calls"] += 1
        etf = "ind_exchangetradedfund" in url or (params or {}).get("f") == "ind_exchangetradedfund"
        return httpx.Response(200, text=held["etf" if etf else "main"], request=httpx.Request("GET", url))
    monkeypatch.setattr(httpx, "get", get)
    return held


def _readers():
    from api.services import industry_map, single_stock_etfs
    return industry_map._fetch_finviz_universe, single_stock_etfs._fetch_finviz_market


@pytest.mark.parametrize("n", [0, 1])
def test_the_etfs_are_asked_for_when_the_export_leaves_them_out(finviz, n):
    rows = _readers()[n]()
    assert [r["Ticker"] for r in rows] == ["AAPL", "NVDL"] and finviz["calls"] == 2
    assert rows[1]["Industry"] == "Exchange Traded Fund" and rows[1]["Sector"] == "Financial" and "Security Type" not in rows[1]


@pytest.mark.parametrize("n", [0, 1])
def test_one_call_is_enough_when_the_export_holds_both(finviz, n):
    finviz["main"] = BOTH
    assert len(_readers()[n]()) == 2 and finviz["calls"] == 1


def test_nothing_from_the_main_export_asks_for_nothing_more(finviz):
    finviz["main"] = ""
    assert _readers()[1]() == [] and finviz["calls"] == 1

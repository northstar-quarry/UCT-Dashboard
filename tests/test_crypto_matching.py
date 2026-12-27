"""(2026-12-05) Two crypto library fixes found on the live check of #3932.

1. USDC and LEO are the same coins at FMP and CoinGecko under other names (FMP "USD Coin" /
   CoinGecko "USDC", FMP "UNUS SED LEO" / CoinGecko "LEO Token"): both coin tables name them, so
   they are matched, preloaded and streamed. OUSD and M stay unmatched: FMP's are other coins
   ("Origin Dollar" vs "Open USD", "MetaVerse-M" vs "MemeCore").
2. "bitcoin" is Bitcoin. A coin that only shares the typed word as its symbol (BITCOINUSD,
   "HarryPotterObamaSonic10Inu (ETH)") steps back behind the live tickers; typing its whole pair
   symbol still puts it first.
"""
import pytest

from api import crypto_bars
from api.services import crypto_live as cl
from api.services import crypto_markets as cm
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    ADMIN, MEMBER, _get, app, as_caller, no_live_vendor,
)
from tests.test_crypto_live import KEY, keyed, lagging_fmp, live_reset, rec  # noqa: F401
from tests.test_crypto_pairs_all import LIST, clock, fmp, fresh  # noqa: F401
from tests.test_crypto_quality import coin, markets, quality_reset  # noqa: F401

EXTRA = [
    {"symbol": "USDCUSD", "name": "USD Coin USD", "exchange": "CCC"},
    {"symbol": "LEOUSD", "name": "UNUS SED LEO USD", "exchange": "CCC"},
    {"symbol": "OUSDUSD", "name": "Origin Dollar USD", "exchange": "CCC"},
    {"symbol": "MUSD", "name": "MetaVerse-M USD", "exchange": "CCC"},
    {"symbol": "BITCOINUSD", "name": "HarryPotterObamaSonic10Inu (ETH) USD", "exchange": "CCC"},
]

TOP = [
    coin(1, "bitcoin", "btc", "Bitcoin"),
    coin(4, "usd-coin", "usdc", "USDC"),
    coin(12, "leo-token", "leo", "LEO Token"),
    coin(47, "open-usd", "ousd", "Open USD"),
    coin(59, "memecore", "m", "MemeCore"),
] + [coin(200 + i, f"filler-{i}", f"f{i}", f"F{i}") for i in range(50)]


@pytest.fixture
def listed_more(fmp):
    fmp.list_value = list(LIST) + EXTRA
    assert crypto_bars._refresh_list() is True
    return fmp


def test_the_two_coin_tables_are_one_table():
    assert cl._FIXED == cm._FIXED
    assert cm._FIXED["USDCUSD"] == "usd-coin" and cm._FIXED["LEOUSD"] == "leo-token"


def test_usdc_and_leo_match_and_the_other_coins_stay_apart(monkeypatch, listed_more, keyed):
    markets(monkeypatch, TOP)
    assert cm.refresh_top() is True
    assert cm.top_pairs()[:3] == ["BTCUSD", "USDCUSD", "LEOUSD"]
    why = {u["symbol"]: u["why"] for u in cm.unmatched()}
    assert why == {"OUSD": "name_differs", "M": "name_differs"}
    assert cm.info("USDCUSD")["id"] == "usd-coin"


def test_the_live_feed_knows_usdc_and_leo_without_the_names_list():
    assert cl.coin_for("USDCUSD") == "usd-coin"
    assert cl.coin_for("LEOUSD") == "leo-token"


def test_a_symbol_only_twin_steps_back_behind_the_coin_named_by_the_word(listed_more):
    got = crypto_bars.search_pairs("bitcoin")
    assert got[0] == (0, got[0][1]) and got[0][1]["ticker"] == "BTCUSD"
    tiers = {r["ticker"]: t for t, r in got}
    assert tiers["BITCOINUSD"] == 1                       # behind the live tickers (ETFs) in the search


def test_the_twin_still_leads_for_its_whole_pair_symbol(listed_more):
    assert crypto_bars.search_pairs("BITCOINUSD")[0][1]["ticker"] == "BITCOINUSD"
    assert crypto_bars.search_pairs("BITCOINUSD")[0][0] == 0


def test_a_symbol_typed_with_no_coin_named_by_it_keeps_its_place(listed_more):
    # "btc" names no coin, so BTCUSD (matched by its coin symbol) stays in front
    assert crypto_bars.search_pairs("btc")[0] == (0, crypto_bars.search_pairs("btc")[0][1])
    assert crypto_bars.search_pairs("btc")[0][1]["ticker"] == "BTCUSD"
    # "leo" names LEO's coin symbol; no listed coin is named just "leo"
    assert crypto_bars.search_pairs("leo")[0][1]["ticker"] == "LEOUSD"
    assert crypto_bars.search_pairs("leo")[0][0] == 0


# ── the same name, another coin (2026-12-25) ─────────────────────────────────────────────

def priced(monkeypatch, listed_more, clock, pair_price, volume=500_000.0, apart=5, listed_price=1.0):
    """"Hastra AUTO" at `listed_price` on CoinGecko and FMP's AUTOUSD ("Auto") at `pair_price`, read `apart` s apart."""
    listed_more.list_value = list(LIST) + EXTRA + [{"symbol": "AUTOUSD", "name": "Auto USD", "exchange": "CCC"}]
    assert crypto_bars._refresh_list() is True
    auto = {**coin(300, "hastra-auto", "auto", "Hastra AUTO"), "current_price": listed_price, "total_volume": volume}
    markets(monkeypatch, TOP + [auto])
    monkeypatch.setattr(cl, "names_agree", lambda a, b: "auto" in str(a).lower() and "auto" in str(b).lower())
    assert cm.refresh_top() is True
    cm._act.update({"rows": {"AUTOUSD": {"price": pair_price, "volume": 1e6}}, "saved_at": clock.now + apart})
    return "AUTOUSD" in cm.mapping()["by_pair"]


@pytest.mark.parametrize("price", [1.37, 0.0031, 319.0])
def test_a_same_named_pair_at_another_price_is_another_coin(monkeypatch, listed_more, keyed, clock, price):
    assert priced(monkeypatch, listed_more, clock, price) is False
    assert [u["why"] for u in cm.mapping()["unmatched"] if u["symbol"] == "AUTO"] == ["price_differs"]
    assert "AUTOUSD" not in cm.top_pairs() and cm.info("AUTOUSD") is None and "AUTOUSD" not in cm.images()


@pytest.mark.parametrize("why,kw", [
    ("the same coin on a fast day", {"pair_price": 1.2}),
    ("CoinGecko's price is old: nothing trades there", {"pair_price": 1.42, "volume": 0.0}),
    ("the prices are from different hours", {"pair_price": 1.42, "apart": cm.TOGETHER_S + 1}),
    ("FMP has no price", {"pair_price": None}),
    ("CoinGecko has no price", {"pair_price": 1.42, "listed_price": None}),
])
def test_CONTROL_any_doubt_keeps_the_match(monkeypatch, listed_more, keyed, clock, why, kw):
    assert priced(monkeypatch, listed_more, clock, **kw) is True, why


def test_the_answer_changes_when_the_other_vendors_prices_land(monkeypatch, listed_more, keyed, clock):
    assert priced(monkeypatch, listed_more, clock, 1.0) is True
    cm._act.update({"rows": {"AUTOUSD": {"price": 9.0, "volume": 1e6}}, "saved_at": clock.now + 60})
    assert "AUTOUSD" not in cm.mapping()["by_pair"]

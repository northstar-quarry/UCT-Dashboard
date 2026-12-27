"""tests/test_company_news_coins.py: news on a coin's chart, through the stored-news pipeline (2026-12-26)."""
import os
import tempfile
from datetime import datetime, timedelta, timezone

import pytest

from api.services import crypto_recorder
from api.services.news import ingest, sources, store, subject
from api.services.news.adapters import fmp_news


@pytest.fixture
def feed(tmp_path, monkeypatch):
    store.set_db_path(str(tmp_path / "news.db"))
    monkeypatch.setattr(subject, "coin_name", lambda p: {"BTCUSD": "Bitcoin", "LINKUSD": "Chainlink", "NEARUSD": "NEAR Protocol",
                                                         "REQUSD": "Request"}.get(p, ""))
    monkeypatch.setattr(fmp_news, "_MIN_GAP", 0)
    fmp_news.reset_latest_cache()
    yield store
    fmp_news.reset_latest_cache()
    store.set_db_path(os.path.join(tempfile.gettempdir(), "unused_news.db"))


def _row(symbol, title, publisher="Coindesk", url=None, at="2026-12-26 12:30:00", text=""):
    return {"symbol": symbol, "publishedDate": at, "publisher": publisher, "title": title, "text": text,
            "url": url or "https://example.com/" + title.replace(" ", "-").lower(), "image": ""}


def _take(*rows):
    for r in rows:
        ingest.process(fmp_news.normalize(r, lane="coin"))


def _heads(sym):
    return [r["headline"] for r in store.feed(sym)["items"]]


def test_a_newsrooms_story_about_the_coin_is_in_its_feed(feed):
    _take(_row("BTCUSD", "Bitcoin slips under $50,000 as options expire"),
          _row("BTCUSD", "El Salvador adds 31 BTC to its reserves", "Tokenpost"),
          _row("BTCUSD", "Bitcoin rejected at resistance again", "NewsBTC"),               # a price-prediction site
          _row("BTCUSD", "Bitcoin price prediction: will BTC triple?", "Cointelegraph"),   # opinion, whoever prints it
          _row("BTCUSD", "Coinbase patches a deposit bug"))                                # not about the coin
    assert set(_heads("BTCUSD")) == {"Bitcoin slips under $50,000 as options expire", "El Salvador adds 31 BTC to its reserves"}


def test_the_coin_must_be_named_as_itself(feed):
    c = subject.classify_coin
    assert c("LINKUSD", "LINK leads the majors", name="Chainlink") == "subject"
    assert c("LINKUSD", "Banks link up with a new chain", name="Chainlink") == "unknown"
    assert c("NEARUSD", "Bitcoin near a record", "", name="NEAR") == "unknown"
    assert c("REQUSD", "Lido plans a reimbursement request", name="Request") == "unknown"
    assert c("XRPUSD", "Ripple wins a banking charter", name="XRP") == "subject"
    assert c("SOLUSD", "Funds draw $4.1 million", "Solana trades at $60", name="Solana") == "related"
    assert c("OPUSD", "OP slides", name="") == "unknown" and c("OPUSD", "Optimism ($OP) slides", name="") == "subject"
    assert c("BTCUSD", "WBTC supply falls", name="Bitcoin") == "unknown"


def test_the_time_is_new_yorks(feed):
    raw = fmp_news.normalize(_row("BTCUSD", "Bitcoin moves", at="2026-12-26 19:37:17"), lane="coin")
    assert raw["published_at"] == datetime(2026, 12, 27, 0, 37, 17, tzinfo=timezone.utc)
    summer = fmp_news.normalize(_row("BTCUSD", "Bitcoin moves", at="2026-07-01 12:00:00"), lane="coin")
    assert summer["published_at"] == datetime(2026, 7, 1, 16, 0, tzinfo=timezone.utc)
    stamped = fmp_news.normalize(_row("BTCUSD", "Bitcoin moves", at="2026-07-01T12:00:00Z"), lane="coin")
    assert stamped["published_at"] == datetime(2026, 7, 1, 12, 0, tzinfo=timezone.utc)


def test_a_companys_feed_keeps_its_own_publishers(feed):
    assert sources.classify("Coindesk") == ("unknown", "Coindesk")
    assert sources.classify("Coindesk", coin=True) == ("journalism", "CoinDesk")
    # one article on both lanes: two stories, each under its own lane's rules
    url = "https://example.com/one"
    _take(_row("BTCUSD", "Bitcoin and Coinbase climb", url=url), _row("ETHUSD", "Bitcoin and Ethereum climb", url=url))
    ingest.process(fmp_news.normalize(_row("COIN", "Bitcoin and Coinbase climb", url=url), lane="stock"))
    assert _heads("BTCUSD") == ["Bitcoin and Coinbase climb"] and _heads("COIN") == []


def _answers(asked, refuse_coins=False):
    def get(path, params, budget=None):
        budget.spend()
        asked.append((path, params.get("symbols")))
        if path.startswith("/stable/news/crypto"):
            if refuse_coins:
                raise fmp_news.FmpUnavailable("429", transient=True)
            now = datetime.now(timezone.utc) - timedelta(hours=9 if params.get("symbols") else 7)
            sym = params.get("symbols") or "BTCUSD"
            return [_row(sym, "$%s moves" % sym[:-3], at=now.strftime("%Y-%m-%d %H:%M:%S"))] if not params.get("page") else []
        return [_row("MU", "Micron reports results", "GlobeNewswire")]
    return get


def test_a_cycle_reads_the_coin_lane_and_each_coins_history_once(feed, monkeypatch):
    pairs = ["C%02dUSD" % i for i in range(20)]
    monkeypatch.setattr(crypto_recorder, "remembered_pairs", lambda: pairs)
    asked = []
    monkeypatch.setattr(fmp_news, "_get", _answers(asked))
    for _ in range(3):
        out = ingest.run_fmp_cycle()
        assert out["mode"] == "global-latest" and out["requests"] <= ingest.POLL_BUDGET
    assert [s for p, s in asked if p == fmp_news.COIN_BY_SYMBOL] == pairs
    assert _heads("BTCUSD") and _heads("C19USD")


def test_a_refused_coin_lane_costs_the_companies_nothing(feed, monkeypatch):
    monkeypatch.setattr(crypto_recorder, "remembered_pairs", lambda: ["AAAUSD"])
    asked = []
    monkeypatch.setattr(fmp_news, "_get", _answers(asked, refuse_coins=True))
    out = ingest.run_fmp_cycle()
    assert out["items"] >= 1 and out["coin_items"] == 0 and "error" not in out
    assert store.get_backfill(ingest.COIN_BACKFILL_JOB) is None      # asked again next cycle


def test_the_coins_name_comes_from_the_list_and_never_from_the_vendor(monkeypatch):
    from api import crypto_bars
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "get_crypto_list", lambda **k: pytest.fail("a vendor read"))
    monkeypatch.setitem(crypto_bars._listed, "SUIUSD", {"name": "Sui", "base": "SUI", "quote": "USD"})
    assert (subject.coin_name("BTCUSD"), subject.coin_name("SUIUSD"), subject.coin_name("NOPEUSD")) == ("Bitcoin", "Sui", "")

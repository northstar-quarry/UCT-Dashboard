"""(2026-12-25) bars-api answers a coin while web restarts, for our own edge alone (`routers/crypto.standin_answer`)."""
import pytest
from fastapi.testclient import TestClient

from api import crypto_bars as cb

DAY = 86400
NOW = 1797724800.0 + 6 * 3600
EDGE = {"x-tier-origin-auth": "edge-secret"}


@pytest.fixture
def client(monkeypatch, tmp_path):
    import api.bars_api_main as bam
    cb._reset_for_tests()
    monkeypatch.setenv("TIER_ORIGIN_SECRET", "edge-secret")
    monkeypatch.delenv("CRYPTO_BARS_ENABLED", raising=False)                    # bars-api does not have it
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path / "c"))
    monkeypatch.setattr(cb, "_now", lambda: NOW)
    asked = []

    def read(pair, tf, frm=None, to=None):
        asked.append((pair, tf))
        t0 = int(NOW) // 3600 * 3600
        return {t0 - i * 3600: {"t": t0 - i * 3600, "o": 1.0, "h": 1.1, "l": 0.9, "c": 1.0, "v": 1.0} for i in range(48)}
    monkeypatch.setattr(cb, "_read_intraday", read)
    monkeypatch.setattr(cb, "_ensure_list", lambda: None)
    c = TestClient(bam._build_app())                                            # no lifespan: no warmers start
    c.asked = asked
    yield c
    cb._reset_for_tests()


def test_the_first_read_of_a_coin_never_seen_here_has_its_candles(client):
    r = client.get("/internal/coin/bars/BTCUSD?tf=60&bars=24", headers=EDGE)
    assert r.status_code == 200 and len(r.json()["bars"]) == 24
    assert r.headers["x-bars-served-by"] == "coin-standin" and "no-store" in r.headers["cache-control"]
    assert client.asked == [("BTCUSD", "60")]


def test_a_slow_first_read_is_waited_for_longer_than_web_would(client, monkeypatch):
    import time
    quick = cb._read_intraday
    monkeypatch.setattr(cb, "_read_intraday", lambda *a, **k: time.sleep(cb.FIRST_ANSWER_WAIT_S + 0.4) or quick(*a, **k))
    r = client.get("/internal/coin/bars/SOLUSD?tf=60&bars=24", headers=EDGE)
    assert r.status_code == 200 and len(r.json()["bars"]) == 24


def test_scroll_back_is_the_settled_bars_only(client):
    r = client.get("/internal/coin/bars-history/ETHUSD?tf=60&bars=60000", headers=EDGE).json()
    assert r["sealed"] is True and len(r["bars"]) == 47                         # the hour under way is not settled


@pytest.mark.parametrize("headers", [{}, {"x-tier-origin-auth": "wrong"}, {"x-tier-origin-auth": ""},
                                     {"authorization": "Bearer edge-secret"}])
def test_anyone_but_our_edge_is_told_there_is_nothing_here(client, headers):
    r = client.get("/internal/coin/bars/BTCUSD?tf=60", headers=headers)
    assert r.status_code == 404 and client.asked == []


def test_the_internal_service_key_is_not_our_edge(client, monkeypatch):
    """It is another credential: the edge is the only caller that has verified a member."""
    monkeypatch.setenv("PUSH_SECRET", "svc")
    r = client.get("/internal/coin/bars/BTCUSD?tf=60", headers={"authorization": "Bearer svc"})
    assert r.status_code == 404 and client.asked == []


def test_with_no_secret_configured_nobody_is_answered(client, monkeypatch):
    monkeypatch.delenv("TIER_ORIGIN_SECRET")
    for h in (EDGE, {"x-tier-origin-auth": ""}):
        assert client.get("/internal/coin/bars/BTCUSD?tf=60", headers=h).status_code == 404
    assert client.asked == []


@pytest.mark.parametrize("path", ["bars/AAPL", "bars/USD", "bars-pack/BTCUSD", "quote/BTCUSD"])   # prices: /coin-live
def test_only_a_coin_and_only_the_two_chart_reads(client, path):
    assert client.get("/internal/coin/%s?tf=60" % path, headers=EDGE).status_code == 404
    assert client.asked == []


def test_the_public_routes_still_hand_a_coin_to_web(client):
    for p in ("bars", "bars-history"):
        for h in ({}, EDGE):
            assert client.get("/api/%s/BTCUSD?tf=60" % p, headers=h).status_code == 501
    assert client.asked == []


def test_the_public_routes_hand_a_coin_to_web_also_while_this_server_stands_in(client):
    cb._listed["SOLUSD"] = {"name": "Solana", "base": "SOL", "quote": "USD"}
    cb.stand_in(True)
    for p in ("bars/BTCUSD", "bars/SOLUSD", "bars-history/SOLUSD"):
        assert client.get("/api/%s?tf=60" % p, headers=EDGE).status_code == 501
    assert cb.enabled() is False and cb.allowed({"plan": "pro"}) is False


def test_a_visitor_cannot_start_the_live_feed(client, monkeypatch):
    from api.services import crypto_fmp_live
    monkeypatch.setattr(crypto_fmp_live, "watch", lambda *a: pytest.fail("the feed was started"))
    monkeypatch.setattr(crypto_fmp_live, "watch_list", lambda *a: pytest.fail("the feed was started"))
    for p in ("coin/bars/BTCUSD?tf=60", "coin-live/markets", "coin-live/quote?symbol=BTCUSD", "coin-live/rows?tickers=BTCUSD"):
        assert client.get("/internal/" + p).status_code == 404
    assert cb.serving() is False                                                # and coins stay off in this process

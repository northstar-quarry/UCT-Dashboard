"""(2026-12-26) The coins board, a header's quote and a list's rows go on while web restarts: bars-api's LEADER answers them
from its own live feed (`api/services/crypto_standin.py`), for our own edge alone."""
import json
import threading
import time

import pytest
from fastapi.testclient import TestClient

from api import crypto_bars as cb
from api.services import crypto_fmp_live as live
from api.services import crypto_standin as cs

DAY = 86400
NOW = 1797724800.0 + 6 * 3600
EDGE = {"x-tier-origin-auth": "edge-secret"}
PAIRS = ["BTCUSD", "ETHUSD", "SOLUSD"] + ["C%02dUSD" % i for i in range(20)]
PRICES = {p: 100.0 + i for i, p in enumerate(PAIRS)}


def web_board(at=NOW - 300, price=90.0, pct=-10.0):
    return {"rows": [{"rank": i + 1, "pair": p, "symbol": p[:-3], "name": "Coin " + p, "image": "https://x/" + p, "market_cap": 1e9,
                      "volume_24h": 5.0, "price": price, "change_today_pct": pct, "price_source": "fmp_live"}
                     for i, p in enumerate(PAIRS)], "count": len(PAIRS), "list_as_of": at, "quotes_as_of": at, "sources": ["x"]}


def web_pairs():
    return {"pairs": [{"symbol": p, "name": "Coin " + p, "base": p[:-3], "quote": "USD"} for p in PAIRS], "source": "FMP"}


@pytest.fixture
def bars_api(monkeypatch, tmp_path):
    import api.bars_api_main as bam
    from api.services import fmp_client
    cb._reset_for_tests()
    live._reset_for_tests()
    cs._reset_for_tests()
    monkeypatch.setenv("TIER_ORIGIN_SECRET", "edge-secret")
    monkeypatch.delenv("CRYPTO_BARS_ENABLED", raising=False)
    monkeypatch.setattr(cb, "_DISK_DIR", str(tmp_path / "c"))
    monkeypatch.setattr(cs, "WAIT_S", 0.5)
    for m in (cb, live, cs):
        monkeypatch.setattr(m, "_now", lambda: NOW)
    monkeypatch.setattr(cb, "_ensure_list", lambda: None)
    monkeypatch.setattr(fmp_client, "is_configured", lambda: True)
    monkeypatch.setattr(live, "_TESTS_MAY_RUN", True)
    for p in PAIRS:
        cb._listed[p] = {"name": "Coin " + p, "base": p[:-3], "quote": "USD"}

    class Vendor:
        reads = 0
        missing = set()

        def read(self):
            """What the feed's worker does once, for the pairs asked for."""
            chart, lst = live._wanted(NOW)
            self.reads += 1
            for p in chart + lst:
                if p in PRICES and p not in self.missing:
                    row = {"symbol": p, "price": PRICES[p], "volume": 10.0, "timestamp": NOW - 1, "open": PRICES[p] / 2,
                           "previousClose": PRICES[p] / 2, "dayHigh": PRICES[p], "dayLow": PRICES[p] / 2, "name": p,
                           "change": PRICES[p] / 2, "changePercentage": 100.0, "changesPercentage": 100.0}
                    live.accept_row(row, NOW)
                    cb.accept_quote(p, row, NOW)
            with live._lock:
                live._tried.update(dict.fromkeys(chart + lst, NOW))
                live._status["last_ok_at"] = NOW
                live._worker["thread"] = None
    v = Vendor()
    monkeypatch.setattr(live, "_launch", v.read)
    c = TestClient(bam._build_app())
    c.vendor = v
    yield c
    for m in (cb, live, cs):
        m._reset_for_tests()


def hold(name, body, at=NOW - 300):
    cs._held[name] = {"at": at, "body": body}


def ask(c, path, headers=EDGE):
    return c.get("/internal/coin-live/" + path, headers=headers)


def test_the_board_is_webs_own_with_prices_of_now(bars_api):
    hold("board", web_board(at=NOW - 2 * DAY))                                  # a copy of another day: no opening price from it
    r = ask(bars_api, "markets")
    assert r.status_code == 200 and "no-store" in r.headers["cache-control"]
    body = r.json()
    assert [x["pair"] for x in body["rows"]] == PAIRS and body["count"] == len(PAIRS)
    top = body["rows"][0]
    assert (top["price"], top["change_today_pct"], top["price_source"]) == (100.0, 100.0, "fmp_live")
    assert (top["rank"], top["name"], top["market_cap"]) == (1, "Coin BTCUSD", 1e9)
    assert body["quotes_as_of"] == NOW
    assert bars_api.vendor.reads == 1                                           # one read for the whole board


def test_the_days_move_is_measured_from_webs_own_opening_price(bars_api):
    hold("board", web_board(price=90.0, pct=-10.0))                             # web opened the day at 100
    row = ask(bars_api, "markets").json()["rows"][1]
    assert row["price"] == 101.0 and row["change_today_pct"] == pytest.approx(1.0)
    q = ask(bars_api, "quote?symbol=ETHUSD").json()
    assert q["price"] == 101.0 and q["change_pct"] == pytest.approx(1.0)


def test_a_coin_with_no_live_price_keeps_webs_and_the_board_is_not_called_new(bars_api):
    hold("board", web_board())
    bars_api.vendor.missing = {"SOLUSD"}
    body = ask(bars_api, "markets").json()
    assert body["rows"][2]["price"] == 90.0 and body["rows"][0]["price"] == 100.0
    assert body["quotes_as_of"] == NOW - 300


def test_no_copy_of_the_board_is_no_answer(bars_api):
    r = ask(bars_api, "markets")
    assert r.status_code == 503 and "x-bars-shed" not in r.headers


def test_a_headers_quote_and_a_lists_rows(bars_api):
    q = ask(bars_api, "quote?symbol=btcusd").json()
    assert q["price"] == 100.0 and q["state"] == "fresh" and q["live_poll_ms"] > 0
    rows = ask(bars_api, "rows?tickers=ETHUSD,AAPL,SOLUSD,NOPEUSD").json()
    assert set(rows) == {"ETHUSD", "SOLUSD"} and rows["ETHUSD"]["price"] == 101.0


def test_what_web_does_not_list_is_no_coin_here(bars_api):
    pairs = web_pairs()
    pairs["pairs"] = [p for p in pairs["pairs"] if p["symbol"] != "SOLUSD"]     # say, a stock of that name
    hold("pairs", pairs)
    assert ask(bars_api, "pairs?symbol=SOLUSD").json()["pairs"] == []
    assert ask(bars_api, "quote?symbol=SOLUSD").status_code == 404
    assert ask(bars_api, "rows?tickers=SOLUSD,ETHUSD").json().keys() == {"ETHUSD"}
    assert ask(bars_api, "pairs?symbol=ETHUSD").json()["pairs"] == [{"symbol": "ETHUSD", "name": "Coin ETHUSD", "base": "ETH", "quote": "USD"}]


@pytest.mark.parametrize("path", ["markets", "pairs?symbol=BTCUSD", "quote?symbol=BTCUSD", "rows?tickers=BTCUSD"])
def test_only_our_edge_is_answered(bars_api, path):
    hold("board", web_board())
    for h in ({}, {"x-tier-origin-auth": "no"}, {"authorization": "Bearer edge-secret"}):
        assert ask(bars_api, path, h).status_code == 404
    assert bars_api.vendor.reads == 0


def test_any_other_kind_is_not_found(bars_api):
    assert ask(bars_api, "bars?symbol=BTCUSD").status_code == 404
    assert ask(bars_api, "quote?symbol=AAPL").status_code == 404


def test_a_vendor_that_does_not_answer_costs_the_wait_and_no_more(bars_api, monkeypatch):
    monkeypatch.setattr(live, "_launch", lambda: None)
    hold("board", web_board())
    t0 = time.monotonic()
    body = ask(bars_api, "markets").json()
    assert 0.45 <= time.monotonic() - t0 < 3
    assert body["rows"][0]["price"] == 90.0 and body["quotes_as_of"] == NOW - 300


# ── the copies of web's answers ─────────────────────────────────────────────────────────

def test_a_copy_is_kept_on_disk_and_a_bad_one_never_replaces_it(bars_api, monkeypatch):
    answers = {"/api/crypto/markets": web_board(), "/api/crypto/pairs": web_pairs()}
    monkeypatch.setattr(cs, "_web", lambda path: answers[path])
    assert cs.copy_from_web("board") and cs.copy_from_web("pairs")
    cs._reset_for_tests()                                                       # another process, or a restart
    assert cs.copy_of("board")["body"]["rows"][0]["pair"] == "BTCUSD"
    for bad in ({"rows": []}, {"rows": web_board()["rows"][:3]}, {"detail": "x"}, [], None):
        answers["/api/crypto/markets"] = bad
        assert cs.copy_from_web("board") is False
    monkeypatch.setattr(cs, "_web", lambda path: (_ for _ in ()).throw(OSError("web is restarting")))
    assert cs.copy_from_web("board") is False
    assert len(cs.copy_of("board")["body"]["rows"]) == len(PAIRS)


def test_web_is_asked_on_the_private_network_with_the_service_bearer(monkeypatch):
    seen = {}

    class R:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def read(self, *a): return b"{}"
    monkeypatch.setenv("PUSH_SECRET", "svc")
    monkeypatch.delenv("WEB_INTERNAL_URL", raising=False)
    monkeypatch.setattr(cs.urllib.request, "urlopen", lambda req, timeout: seen.update(u=req.full_url, h=dict(req.headers)) or R())
    cs._web("/api/crypto/markets")
    assert seen["u"] == "http://web.railway.internal:8080/api/crypto/markets"
    assert {k.lower(): v for k, v in seen["h"].items()}["authorization"] == "Bearer svc"


# ── one leader answers for every process ────────────────────────────────────────────────

def test_a_follower_hands_the_ask_to_the_leader_and_answers_itself_when_it_must(bars_api, monkeypatch):
    from api.services import bars_api_roles as roles
    sent = []
    reply = {"r": (200, [("Content-Type", "application/json"), ("Connection", "close")], b'{"who":"leader"}')}
    monkeypatch.setattr(roles, "is_follower", lambda: True)
    monkeypatch.setattr(roles, "proxy_to_leader", lambda pq, spent, ae="": sent.append(pq) or reply["r"])
    assert ask(bars_api, "quote?symbol=BTCUSD").json() == {"who": "leader"}
    assert bars_api.get("/internal/coin/bars/BTCUSD?tf=60", headers=EDGE).json() == {"who": "leader"}
    assert sent == ["/internal/coin-live/quote?symbol=BTCUSD", "/internal/coin/bars/BTCUSD?tf=60"]
    assert bars_api.vendor.reads == 0
    assert ask(bars_api, "quote?symbol=BTCUSD", {}).status_code == 404 and len(sent) == 2      # a visitor is not handed on
    reply["r"] = (503, [("X-Bars-Shed", "tier-capacity")], b"{}")
    assert ask(bars_api, "quote?symbol=BTCUSD").json()["price"] == 100.0
    reply["r"] = (503, [("X-Bars-Shed", "warming")], b"{}")                                    # an answer: ask again
    assert ask(bars_api, "quote?symbol=BTCUSD").headers["x-bars-shed"] == "warming"


def test_the_leaders_own_door_answers_both_kinds(bars_api, monkeypatch):
    import http.server
    from api.services import bars_api_roles as roles
    monkeypatch.setattr(roles, "leader_token", lambda: "tok")
    hold("board", web_board())
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), roles._LeaderHandler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setattr(roles, "LEADER_PORT", srv.server_address[1])
    try:
        code, headers, body = roles.proxy_to_leader("/internal/coin-live/markets", 0.0)
        assert code == 200 and json.loads(body)["rows"][0]["price"] == 100.0
        assert roles.proxy_to_leader("/internal/coin-live/nothing", 0.0)[0] == 404
        monkeypatch.setattr(cb, "_read_intraday", lambda *a, **k: {})
        assert roles.proxy_to_leader("/internal/coin/quote/BTCUSD", 0.0)[0] == 404
    finally:
        srv.shutdown()


# ── the candles say which of them are only partly seen ──────────────────────────────────

def test_partial_from_names_the_first_candle_not_whole_yet():
    rows = [{"t": 0}, {"t": 300}, {"t": 600}]
    assert cb._partial_from("5", rows, 600 + cb.VENDOR_LAG_S, True) is None      # web: never
    cb.stand_in(True)
    try:
        assert cb._partial_from("5", rows, 600 + cb.VENDOR_LAG_S, True) == 600
        assert cb._partial_from("5", rows, 599 + cb.VENDOR_LAG_S, True) == 300   # its last second was not read yet
        assert cb._partial_from("5", rows, 900 + cb.VENDOR_LAG_S, False) is None
        days = [{"t": "2026-12-25"}, {"t": "2026-12-26"}]
        assert cb._partial_from("D", days, 0, True) == "2026-12-26" and cb._partial_from("D", days, 0, False) is None
    finally:
        cb.stand_in(False)


def test_the_coin_candles_carry_the_live_price_and_the_mark(bars_api, monkeypatch):
    t0 = int(NOW) // 3600 * 3600
    monkeypatch.setattr(cb, "_read_intraday", lambda pair, tf, frm=None, to=None: {
        t0 - i * 3600: {"t": t0 - i * 3600, "o": 99.0, "h": 99.5, "l": 98.0, "c": 99.0, "v": 1.0} for i in range(48)})
    r = bars_api.get("/internal/coin/bars/BTCUSD?tf=60&bars=24", headers=EDGE).json()
    assert r["live_poll_ms"] > 0 and r["live_price"] == 100.0
    assert r["partial_from"] == t0 - 3600                                       # NOW is the first second of an hour: FMP's last
    #                                                                             minute of the hour before was not read yet
    cb.stand_in(False)
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    assert "partial_from" not in str(cb.serve_bars("BTCUSD", "60", 24))


def test_a_day_whose_quote_is_the_last_24_hours_is_opened_at_webs_price(bars_api, monkeypatch):
    today = int(NOW) // DAY * DAY
    past = [{"t": today - DAY * (3 - i), "o": 80.0, "h": 85.0, "l": 75.0, "c": 82.0, "v": 1.0} for i in range(3)]
    monkeypatch.setattr(cb, "_want_hours", lambda *a: None)
    cb.stand_in(True)
    live.watch("ETHUSD")                                                        # the quote: open 50.5, low 50.5, price 101
    hold("board", web_board(price=90.0, pct=-10.0))                             # web opened today at 100
    got = cb._live_fold_daily("ETHUSD", list(past), NOW)[0][-1]
    assert got["t"] == today and [round(got[k], 6) for k in "ohlc"] == [100.0, 101.0, 100.0, 101.0]
    hold("board", web_board(price=50.5, pct=0.0))                               # web agrees with the quote: it stands
    assert cb._live_fold_daily("ETHUSD", list(past), NOW)[0][-1]["l"] == 50.5
    cb.stand_in(False)
    hold("board", web_board(price=90.0, pct=-10.0))                             # on web itself nothing changes
    assert cb._live_fold_daily("ETHUSD", list(past), NOW)[0][-1]["o"] == 50.5


def test_the_first_candles_carry_the_live_price_of_a_coin_shown_here_long_ago(bars_api, monkeypatch):
    """A real restart, 2026-12-26 05:30:48: the price held was half an hour old, and the chart dropped to a 30 s pace."""
    t0 = int(NOW) // 3600 * 3600
    monkeypatch.setattr(cb, "_read_intraday", lambda pair, tf, frm=None, to=None: {
        t0 - i * 3600: {"t": t0 - i * 3600, "o": 99.0, "h": 99.5, "l": 98.0, "c": 99.0, "v": 1.0} for i in range(48)})
    monkeypatch.setattr("api.services.crypto_live._now", lambda: NOW)
    for _ in range(100):                          # the candles are held already, from half an hour ago
        if bars_api.get("/internal/coin/bars/BTCUSD?tf=60&bars=24", headers=EDGE).status_code == 200:
            break
        time.sleep(0.02)
    live._reset_for_tests()                       # nobody has looked at it since
    monkeypatch.setattr(live, "_TESTS_MAY_RUN", True)
    live.record("BTCUSD", 98.0, NOW - 1801, None, NOW - 1800)
    soon = []
    monkeypatch.setattr(live, "_launch", lambda: soon.append(threading.Timer(0.3, bars_api.vendor.read)) or soon[-1].start())
    r = bars_api.get("/internal/coin/bars/BTCUSD?tf=60&bars=24", headers=EDGE).json()
    assert soon and r["live_price"] == 100.0 and r["live_poll_ms"] > 0
    assert 100.0 in [b["c"] for b in r["bars"][-2:]]                           # (NOW is the top of an hour)


# ── web's own door for the rows ─────────────────────────────────────────────────────────

def test_webs_rows_are_the_list_polls_rows(monkeypatch):
    from api.routers import crypto
    from api.services import crypto_rows
    monkeypatch.setattr(crypto.crypto_bars, "allowed", lambda a: True)
    monkeypatch.setattr(crypto.crypto_bars, "is_pair", lambda s: s != "AAPL")
    monkeypatch.setattr(crypto_rows, "pair_rows", lambda p: {x: {"price": 1} for x in p})
    r = crypto.rows({"plan": "x"}, "BTCUSD, ethusd,AAPL,BTCUSD")
    assert json.loads(r.body) == {"BTCUSD": {"price": 1}, "ETHUSD": {"price": 1}}
    monkeypatch.setattr(crypto.crypto_bars, "allowed", lambda a: False)
    with pytest.raises(crypto.HTTPException) as e:
        crypto.rows({}, "BTCUSD")
    assert e.value.status_code == 404

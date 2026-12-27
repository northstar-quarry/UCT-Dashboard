"""(2026-12-26) A price alert on a coin: accepted at the door, looked at day and night, told in the coin's own decimals.

Until now every coin was refused ("set it on IBIT instead"), and the checker slept whenever the stock market did, which is
when a coin moves alone. No network: the coin's quote is the one held by `crypto_bars`."""
import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import crypto_bars as cb
from api.routers import indicator_alerts, live_prices as lp, watchlist_alerts
from api.services import alert_checkability as ac, auth_db, crypto_fmp_live as live, crypto_recorder as rec, crypto_rows
from api.services import price_alert_evaluator as ev, push_media, watchlist_alert_service as wls


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    auth_db.init_db()
    conn = auth_db.get_connection()
    conn.execute("INSERT INTO users (id, email, password_hash) VALUES ('u1','u1@local.test','x')")
    conn.commit()
    conn.close()
    monkeypatch.setenv(ev.FLAG, "1")
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    # ⭐ the stock market is shut in every test of this file: a coin's check must never ask
    monkeypatch.setattr(ev, "_market_open_now", lambda: False)
    ev._reset_for_tests()
    cb._reset_for_tests()
    rec._reset_for_tests()

    def no_vendor(*_a, **_k):
        raise AssertionError("a coin's alert asked the stock price service")
    monkeypatch.setattr(ev, "_fetch", no_vendor)
    monkeypatch.setattr(cb, "_spawn", lambda job: None)
    yield
    cb._reset_for_tests()
    rec._reset_for_tests()


@pytest.fixture
def told(monkeypatch):
    out = []
    monkeypatch.setattr(wls, "add_alert", lambda *a, **k: out.append(("bell", a[1], a[2])) or {"id": "b1"})
    monkeypatch.setattr(wls, "send_email", lambda to, subject, html: out.append(("email", subject, html)) or True)
    monkeypatch.setattr(wls, "_push_channel", lambda _u, title, body, *_a, **_k: out.append(("push", title, body)))
    return out


def price(pair, px, prev=None, *, traded_ago=1.0, read_ago=0.0):
    """The quote `crypto_bars` holds for `pair`, read just now."""
    now = time.time()
    assert cb.accept_quote(pair, {"price": px, "previousClose": prev or px, "timestamp": now - traded_ago}, now - read_ago)


def look():
    return ev.run_coin_cycle(ev.default_fetch_prices, time.time())


@pytest.fixture
def client(db):
    app = FastAPI()
    app.include_router(watchlist_alerts.router)
    app.include_router(indicator_alerts.router)
    app.dependency_overrides[watchlist_alerts.get_current_user] = lambda: {"id": "u1"}
    return TestClient(app)


def _set(c, sym="BTCUSD", level=50000.0, direction="above", **more):
    return c.post("/api/watchlist-alerts", json={"sym": sym, "target_price": level, "direction": direction, **more})


# ── the door ────────────────────────────────────────────────────────────────

def test_a_coin_with_a_current_price_is_accepted_and_carries_no_note(client):
    price("BTCUSD", 49000.0)
    assert _set(client).status_code == 200
    assert [(r["sym"], r["check_note"]) for r in client.get("/api/watchlist-alerts").json()] == [("BTCUSD", None)]


def test_no_price_right_now_is_try_again_and_never_the_coins_fault(client, monkeypatch):
    monkeypatch.setattr(cb, "QUOTE_FIRST_WAIT_S", 0.01)
    r = _set(client)
    assert r.status_code == 503 and "Try again" in r.json()["detail"]
    assert client.get("/api/watchlist-alerts").json() == []


def test_a_coin_that_stopped_trading_is_refused(client):
    price("BTCUSD", 49000.0, traded_ago=3 * 86400)
    r = _set(client)
    assert r.status_code == 400 and "has not traded" in r.json()["detail"]


def test_a_coin_quiet_for_some_hours_is_accepted_and_only_a_new_trade_fires_it(client, told):
    """(2026-12-27) An old price never fires; the coin's next trade does."""
    price("BTCUSD", 51000.0, traded_ago=5 * 3600)
    assert _set(client).status_code == 200
    assert look()["fetched"] == 0 and told == []
    price("BTCUSD", 51000.0, traded_ago=2.0)
    assert look()["triggered"] == 1


def test_with_the_check_switched_off_it_is_not_saved(client, monkeypatch):
    monkeypatch.setenv(ev.FLAG, "0")
    price("BTCUSD", 49000.0)
    assert _set(client).status_code == 503


def test_an_indicator_alert_on_a_coin_waits_for_its_candles(client, monkeypatch):
    """(`test_crypto_indicator_alerts`: with candles held it is accepted)"""
    monkeypatch.setattr(cb, "held_candles", lambda *a: [])
    r = client.post("/api/indicator-alerts", json={"sym": "BTCUSD", "indicator": "close", "condition": "above", "threshold": 1.0,
                                                   "tf": "D"})
    assert r.status_code == 503 and "still loading BTCUSD's candles" in r.json()["detail"]


# ── the check ───────────────────────────────────────────────────────────────

def test_it_goes_off_once_with_the_stock_market_shut(db, told):
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    price("BTCUSD", 49990.0)
    assert look()["triggered"] == 0 and told == []
    price("BTCUSD", 50010.5)
    assert look()["triggered"] == 1 and look()["triggered"] == 0
    assert [t[0] for t in told] == ["bell", "email", "push"]
    assert told[0][1:] == ("Alert: BTCUSD $50,010.50", "BTCUSD crossed above $50,000.00 (now $50,010.50)")


def test_the_stock_cycle_leaves_coins_alone_and_the_coin_cycle_stocks(db, told, monkeypatch):
    monkeypatch.setattr(ev, "_market_open_now", lambda: True)
    for s in ("AAPL", "BTCUSD", "BTCUSD/ETHUSD", "BTCUSD/SPY"):
        wls.create_alert("u1", s, 1e9, "above")
    asked = []
    ev.run_cycle(lambda s: asked.append(sorted(s)) or {}, time.time())
    ev.run_coin_cycle(lambda s: asked.append(sorted(s)) or {}, time.time())
    assert asked == [["AAPL", "BTCUSD/SPY"], ["BTCUSD", "BTCUSD/ETHUSD"]]


@pytest.mark.parametrize("how", [{"read_ago": 120.0}, {"traded_ago": 3 * 86400}])
def test_an_old_price_never_fires(db, told, how):
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    price("BTCUSD", 60000.0, **how)
    assert look()["triggered"] == 0 and told == []
    price("BTCUSD", 60000.0)
    assert look()["triggered"] == 1


def test_one_coins_fault_never_costs_the_next_its_check(db, told, monkeypatch):
    monkeypatch.setattr(cb, "is_pair", lambda s: s in ("AAAUSD", "BTCUSD"))
    real = cb.alert_quote
    monkeypatch.setattr(cb, "alert_quote", lambda s, ask=True: real(s, ask) if s == "BTCUSD" else 1 / 0)
    wls.create_alert("u1", "AAAUSD", 1.0, "above")
    wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    price("BTCUSD", 50001.0)
    assert look()["triggered"] == 1


def test_a_coin_no_longer_listed_is_never_asked_of_the_stock_service(db, told):
    """(`no_vendor` raises when it is asked)"""
    wls.create_alert("u1", "GONEUSD", 1.0, "above")
    r = look()
    assert (r["error"], r["symbols"], r["fetched"]) == (None, 1, 0)


def test_a_ratio_of_two_coins_goes_off_from_their_own_prices(client, told, monkeypatch):
    monkeypatch.setitem(cb.PAIRS, "ETHUSD", {**cb.PAIRS["BTCUSD"], "fmp": "ETHUSD", "name": "Ethereum", "base": "ETH"})
    price("BTCUSD", 50000.0)
    price("ETHUSD", 2000.0)
    assert _set(client, "BTCUSD/ETHUSD", 26.0).status_code == 200
    assert look()["triggered"] == 0
    price("ETHUSD", 1900.0)
    assert look()["triggered"] == 1 and "BTCUSD/ETHUSD crossed above 26.0000" in told[0][2]


def test_a_move_on_the_day_is_measured_from_the_coins_own_close(db, told):
    wls.create_alert("u1", "BTCUSD", 5.0, "below", alert_type=wls.PCT_MOVE)
    price("BTCUSD", 48000.0, prev=50000.0)
    assert look()["triggered"] == 0
    price("BTCUSD", 47400.0, prev=50000.0)
    assert look()["triggered"] == 1 and "down 5% on the day" in told[0][2]


def test_a_recorded_coin_costs_no_further_read_and_another_joins_the_list_feed(db, monkeypatch):
    listed = []
    monkeypatch.setattr(cb, "_list_watch", lambda pairs: listed.append(list(pairs)) or True)
    monkeypatch.setattr(cb, "live_now", lambda _s: {"price": 1.0})
    price("BTCUSD", 49000.0)
    ev.default_fetch_prices(["BTCUSD"])
    assert listed == [["BTCUSD"]]
    rec._note(["BTCUSD"], time.time())
    assert ev.default_fetch_prices(["BTCUSD"])["BTCUSD"]["price"] == 49000.0 and listed == [["BTCUSD"]]


def test_many_unrecorded_coins_take_turns_and_none_is_left_out(db, monkeypatch):
    names = [f"C{i:02d}USD" for i in range(7)]
    monkeypatch.setattr(ev, "MAX_UNRECORDED_COINS", 3)
    monkeypatch.setattr(cb, "is_pair", lambda s: True)
    clock = [6_000.0]
    monkeypatch.setattr(ev.time, "time", lambda: clock[0])
    asked: set = set()
    now: list = []
    monkeypatch.setattr(cb, "alert_quote", lambda s, ask=True: now.append(s) if ask else None)
    for _ in range(7):
        now.clear()
        ev._coin_rows(names)
        assert len(now) == 3
        asked |= set(now)
        clock[0] += ev.UNRECORDED_TURN_S
    assert asked == set(names)


# ── the words ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("v,text", [(49037.7, "49,037.70"), (2.14356, "2.1436"), (0.04812, "0.04812"), (0.000003612, "0.000003612")])
def test_a_coins_price_is_readable_on_every_channel(v, text):
    assert crypto_rows.price_text(v) == text
    assert wls.price_text("PEPEUSD", v) == f"${text}" and push_media.level_text("PEPEUSD", v) == text


def test_a_stocks_words_are_unchanged():
    assert wls.price_text("NVDA", 1412.051) == "$1412.05" and push_media.level_text("NVDA", 1412.051) == "1,412.05"


def _made(alert_id, when):
    conn = auth_db.get_connection()
    conn.execute("UPDATE watchlist_alerts SET created_at = ? WHERE id = ?", (when.isoformat(), alert_id))
    conn.commit()
    conn.close()


def test_an_alert_set_tonight_is_not_called_earlier_for_a_close_before_it(db, told, monkeypatch):
    """Set at 9 PM New York (02:00 UTC), gone off at 1 AM (06:00 UTC): the same UTC day, and the close is from before it."""
    a = wls.create_alert("u1", "BTCUSD", 50000.0, "above")
    _made(a["id"], datetime(2026, 12, 26, 2, 0, tzinfo=timezone.utc))
    at = datetime(2026, 12, 26, 6, 0, tzinfo=timezone.utc).timestamp()
    row = wls.list_user_alerts("u1", active_only=False)[0]
    assert wls._crossed_earlier(row, 50100.0, at) is False
    assert wls._crossed_earlier({**row, "sym": "NVDA"}, 50100.0, at) is True          # CONTROL: a stock's day is New York's
    assert wls._crossed_earlier(row, 50100.0, at + 86400) is True                     # a day later the close is after it
    assert wls._crossed_earlier({**row, "repeat": 1}, 50100.0, at + 86400) is False

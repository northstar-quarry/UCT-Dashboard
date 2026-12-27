"""(2026-12-26) An indicator alert on a coin: judged on the candles the coin's own chart draws, at the coin's own closes (plain
hours, 00:00 UTC days), on a weekend and at night, and told in the coin's own decimals. Until now it was refused at the door.
No network: the candles are the ones this file stores."""
import time
from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import crypto_bars as cb
from api.routers import indicator_alerts
from api.services import alert_bars_freshness as fresh, alert_checkability as ac, alert_daily_supply as supply, auth_db
from api.services import crypto_fmp_live as fl, crypto_recorder as rec
from api.services import indicator_alert_evaluator as ev, indicator_alert_service as ias, watchlist_alert_service as wls
from tests.test_crypto_days import D0, bar
from tests.test_crypto_first_chart_fast import DAY, PAIR, clock, store  # noqa: F401 (clock: a fixture)

HOUR = 3600


def utc(*a):
    return datetime(*a, tzinfo=timezone.utc).timestamp()


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ias, "_DB_PATH", str(tmp_path / "auth.db"))
    auth_db.init_db()
    ias.init_schema()
    conn = auth_db.get_connection()
    conn.execute("INSERT INTO users (id, email, password_hash) VALUES ('u1','u1@local.test','x')")
    conn.commit()
    conn.close()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")


def hourly(closes, scale=1.0):
    """Finished hour candles up to now, and the hour that is forming."""
    first = int(time.time()) // HOUR * HOUR - (len(closes) - 1) * HOUR
    return [{"t": first + i * HOUR, "o": c * scale, "h": c * scale, "l": c * scale, "c": c * scale, "v": 5.0}
            for i, c in enumerate(closes)]


@pytest.fixture
def held(monkeypatch):
    out = {}
    monkeypatch.setattr(cb, "held_candles", lambda sym, tf, count: list(out.get((sym, tf), []))[-count:])
    return out


@pytest.fixture
def told(monkeypatch):
    """What reaches the bell. The real sender runs (it is what sends one fire once); only its channels are stood in for."""
    out = []
    monkeypatch.setattr(wls, "add_alert", lambda *a, **k: out.append((a, k)) or {"id": "b1"})
    monkeypatch.setattr(wls, "send_email", lambda *a, **k: True)
    monkeypatch.setattr(wls, "_push_channel", lambda *a, **k: None)
    return out


# ── the door ────────────────────────────────────────────────────────────────

@pytest.fixture
def client(db, held):
    app = FastAPI()
    app.include_router(indicator_alerts.router)
    app.dependency_overrides[indicator_alerts.get_current_user] = lambda: {"id": "u1"}
    return TestClient(app)


@pytest.mark.parametrize("tf", ["1", "5", "60", "D"])
def test_a_coin_with_candles_is_accepted(client, held, tf):
    now = int(time.time())
    day = int(datetime.fromtimestamp(now, timezone.utc).strftime("%Y%m%d"))
    held[("ETHUSD", tf)] = [{"t": day if tf == "D" else now - 60, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1.0}]
    r = client.post("/api/indicator-alerts", json={"sym": "ETHUSD", "indicator": "rsi", "condition": "above", "threshold": 70.0,
                                                   "tf": tf})
    assert r.status_code == 200, r.text
    assert [a["sym"] for a in ias.list_active()] == ["ETHUSD"]


def test_a_coin_that_stopped_trading_is_refused(client, held):
    held[("ETHUSD", "60")] = [{"t": int(time.time()) - 5 * DAY, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 1.0}]
    v = ac.check("ETHUSD", ac.BARS, "60")
    assert not v.ok and "has not traded" in v.reason


def test_the_prefill_keeps_a_small_coins_digits(client, held):
    held[("PEPEUSD", "60")] = hourly([3.612] * 60, 1e-6)
    r = client.get("/api/indicator-alerts/current-value", params={"sym": "PEPEUSD", "tf": "60", "indicator": "bb.middle"})
    assert r.status_code == 200 and r.json()["value"] == pytest.approx(3.612e-6)


# ── when a candle is finished ───────────────────────────────────────────────

@pytest.mark.parametrize("t,tf,close", [
    (utc(2026, 12, 26, 9), "60", utc(2026, 12, 26, 10)),               # a stock's 9 o'clock bar ends at 9:30
    (utc(2026, 12, 26, 9, 5), "5", utc(2026, 12, 26, 9, 10)),
    (20261226, "D", utc(2026, 12, 27)),                                # a Saturday is a day like any other
    (20261225, "W", utc(2026, 12, 28)),                                # keyed on its Friday, ends with the Sunday
    (20261201, "M", utc(2027, 1, 1)),
])
def test_a_coins_candle_ends_at_its_own_time(t, tf, close):
    assert ev.bar_close_epoch(t, tf, "BTCUSD") == close


def test_a_stocks_close_is_as_it_was():
    assert ev.bar_close_epoch(20261224, "D", "AAPL") == utc(2026, 12, 25, 5)      # New York midnight
    assert ev.bar_close_epoch(20261225, "W", "AAPL") != utc(2026, 12, 28)


# ── the check ───────────────────────────────────────────────────────────────

def test_it_goes_off_once_on_the_finished_candle_day_or_night(db, held, told):
    ias.create("u1", "BTCUSD", "close", "above", 50000.0, "60")
    held[("BTCUSD", "60")] = hourly([49000.0] * 40 + [51000.0])       # above, but that hour is still running
    ev._run_one_cycle()
    assert told == []
    held[("BTCUSD", "60")] = hourly([49000.0] * 40 + [51000.0, 48000.0])
    ev._run_one_cycle()
    ev._run_one_cycle()
    assert len(told) == 1 and "BTCUSD" in str(told[0]) and "51000.00" in str(told[0])


def test_an_average_on_a_small_coin_is_judged_and_told_in_its_own_digits(db, held, told):
    ias.create("u1", "PEPEUSD", "bb.middle", "above", 3.5e-6, "60")
    held[("PEPEUSD", "60")] = hourly([3.4] * 60, 1e-6)                # under the level: both numbers would read 0.0000
    ev._run_one_cycle()
    assert told == []
    held[("PEPEUSD", "60")] = hourly([3.612] * 60, 1e-6)
    ev._run_one_cycle()
    assert len(told) == 1 and "0.000003612" in str(told[0]) and "0.000003500" in str(told[0])


def test_a_stocks_number_is_written_as_it_was():
    assert ev.format_alert_value("close", 0.5) == ev.format_alert_value("close", 0.5, "AAPL") == "0.50"
    assert ev.format_alert_value("rsi", 61.234, "BTCUSD") == ev.format_alert_value("rsi", 61.234, "AAPL")


# ── the jobs that keep a stock's bars ───────────────────────────────────────

def test_the_stock_bars_service_is_never_asked_for_a_coin(monkeypatch):
    monkeypatch.setattr(ias, "list_active", lambda: [{"sym": "BTCUSD", "tf": "60"}, {"sym": "AAPL", "tf": "60"}])
    assert fresh.armed_groups() == [("AAPL", "60")]


# ── the candles ─────────────────────────────────────────────────────────────

def test_the_candles_are_the_charts_own_under_the_bar_stores_keys(clock, monkeypatch):    # noqa: F811
    joined = []
    monkeypatch.setattr(cb, "_live_watch", lambda pair: joined.append(pair) or "FMP")
    monkeypatch.setattr(cb, "_list_watch", lambda pairs: None)
    days = [bar(t, 100, 120, 90, 107) for t in range(D0 - 30 * DAY, D0 + 1, DAY)]
    store("D", clock.now - 60, days)
    store("60", clock.now - 60, [bar(t, 100, 111, 99, 106) for t in range(D0 - 2 * DAY, int(clock.now), HOUR)])
    d, h, w, m = (cb.held_candles(PAIR, tf, 5) for tf in ("D", "60", "W", "M"))
    assert joined == []                                    # nobody looks at it: it does not join the half-second feed
    assert [b["t"] for b in d][-2:] == [20261116, 20261117] and len(d) == 5
    assert h[-1]["t"] % HOUR == 0 and h[-1]["t"] <= clock.now < h[-1]["t"] + HOUR
    assert w[-1]["t"] == 20261120 and m[-1]["t"] == 20261101          # the week's Friday, the month's 1st
    assert set(d[-1]) == {"t", "o", "h", "l", "c", "v"} and d[-2]["h"] >= 107
    assert [b["t"] for b in cb.serve_bars(PAIR, "D", 5)[1]["bars"]][-1] == "2026-11-17" and joined == [PAIR]


def test_no_candles_is_an_empty_list_and_never_an_error(clock, monkeypatch):              # noqa: F811
    monkeypatch.setattr(cb, "_kick", lambda pair: True)
    monkeypatch.setattr(cb, "_live_priced", lambda pair: None)
    assert cb.held_candles(PAIR, "D", 5) == []
    monkeypatch.setattr(cb, "serve_bars", lambda *a, **k: 1 / 0)
    assert cb.held_candles(PAIR, "D", 5) == []


def test_a_coin_nobody_records_rides_the_list_feed(clock, monkeypatch):                   # noqa: F811
    listed = []
    monkeypatch.setattr(cb, "_list_watch", listed.append)
    monkeypatch.setattr(rec, "holds", lambda pair: pair == "BTCUSD")
    assert cb._live_priced("BTCUSD") is None and listed == []
    fl.record("SOLUSD", 100.0, clock.now, received=clock.now)
    assert cb._live_priced("SOLUSD") == fl.SOURCE and listed == [["SOLUSD"]]


def test_a_coins_vwap_begins_at_midnight_utc_as_its_chart_draws_it(held):
    midnight = int(utc(2026, 12, 15))
    held[(PAIR, "60")] = [{"t": midnight + HOUR * i, "o": p, "h": p, "l": p, "c": p, "v": 5.0}
                          for i, p in ((-2, 100.0), (-1, 100.0), (0, 10.0), (1, 20.0), (6, 30.0))]
    bars = ev._fetch_bars_for_alert(PAIR, "60", count=5)
    assert ev.address_value("vwap", bars, {}, sym=PAIR) == pytest.approx(20.0)      # 10, 20 and 30: nothing of the day before
    stock = [{k: v for k, v in b.items() if k != "utc_day"} for b in bars]
    assert ev.address_value("vwap", stock, {}, sym="NVDA") == pytest.approx(30.0)   # New York's midnight is 05:00 UTC

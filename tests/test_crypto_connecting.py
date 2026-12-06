"""(2026-12-05) A pair opened before its first live price arrives asks again at the live cadence.

The CoinGecko socket opens on the first view and confirms within seconds, but the first answer had no
price yet, so it carried no `live_poll_ms` and the chart waited its ordinary 30 s (intraday) or 5 min
(D/W/M) before it saw a live candle. While the coin is CONNECTING (watched, first watched within
`CONNECT_GRACE_S`, among the coins streamed, credits left, no fresh price) the answer carries the
live cadence and `live_state: "connecting"`; once it prices, the ordinary live fields take over; a coin
that never prices, or a spent day, falls back to the ordinary cadence.
"""
from api import crypto_bars
from api.services import coingecko as cg
from api.services import crypto_live as cl
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    MEMBER, _get, app, as_caller, no_live_vendor, stock_path,
)
from tests.test_crypto_live import KEY, keyed, lagging_fmp, live_reset, rec  # noqa: F401
from tests.test_crypto_pairs_all import SAT, clock, fmp, fresh, inline, listed, ny_rows  # noqa: F401


def test_the_first_answer_before_any_price_asks_again_at_the_live_cadence(fmp, inline, keyed, clock):
    listed(fmp)
    lagging_fmp(fmp, clock)
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert body["live_poll_ms"] == cl.LIVE_POLL_MS and body["live_state"] == "connecting"
    assert "live_price" not in body


def test_a_day_chart_connecting_asks_at_the_daily_live_cadence(keyed, clock):
    cl.watch("BTCUSD")
    body = {}
    crypto_bars._live_fields(body, "BTCUSD", None, True)
    assert body == {"live_poll_ms": cl.LIVE_POLL_DAILY_MS, "live_state": "connecting"}


def test_once_priced_the_ordinary_live_fields_take_over(fmp, inline, keyed, clock):
    listed(fmp)
    cur = lagging_fmp(fmp, clock)
    _, b0 = crypto_bars.serve_bars("BTCUSD", "1", 100)
    rec(b0["bars"][-1]["c"] + 1, cur + 5)
    clock.now = cur + 10
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert body["live_poll_ms"] == cl.LIVE_POLL_MS and "live_state" not in body
    assert "live_price" in body


def test_a_coin_that_never_prices_falls_back_after_the_grace(fmp, inline, keyed, clock):
    listed(fmp)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    clock.now += cl.CONNECT_GRACE_S + 1
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)     # still viewed, never priced
    assert "live_poll_ms" not in body and "live_state" not in body


def test_a_spent_day_is_never_connecting(monkeypatch, fmp, inline, keyed, clock):
    listed(fmp)
    monkeypatch.setattr(cg, "stream_allowance", lambda now=None: 0)
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert "live_poll_ms" not in body and cl.connecting("BTCUSD") is False


def test_no_key_never_connecting(fmp, inline, clock):
    listed(fmp)
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert not any(k.startswith("live") for k in body) and cl.connecting("BTCUSD") is False


def test_a_viewing_that_lapsed_and_returns_gets_a_fresh_grace(keyed, clock):
    assert cl.watch("BTCUSD") == "bitcoin"
    assert cl.connecting("BTCUSD") is True
    clock.now += cl.VIEW_IDLE_S + 1
    assert cl.connecting("BTCUSD") is False                   # the viewing lapsed
    cl.watch("BTCUSD")
    assert cl.connecting("BTCUSD") is True                    # a new viewing, a new grace


def test_a_watch_while_viewed_does_not_restart_the_grace(keyed, clock):
    cl.watch("BTCUSD")
    clock.now += cl.CONNECT_GRACE_S - 5
    cl.watch("BTCUSD")
    clock.now += 10
    assert cl.connecting("BTCUSD") is False

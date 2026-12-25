"""(2026-12-06, production) A currency pair in a list has a live row.

The owner's watchlist showed "—" for BTCUSD's price and change: `/api/live-prices` asked Massive (stocks) for every
ticker, Massive lists no pair, so a pair had no row (and was asked again on every poll). A pair's row is now its own
quote (`crypto_bars.list_quote`), read from memory on every poll, never from the 15 s whole-set cache, and the list
never makes a coin streamed nor waits on a vendor read.
"""
import pytest

import api.routers.live_prices as lp
from api import crypto_bars


def _stock():
    return {"price": 10.0, "change_pct": 1.0, "change": 0.1, "volume": 5,
            "day_open": 9.9, "day_high": 10.1, "day_low": 9.8, "prev_close": 9.9,
            "ext_price": None, "ext_session": None}


@pytest.fixture
def pairs(monkeypatch):
    """BTCUSD and DOGEUSD are pairs; their quotes are whatever `state` holds. Massive is a recorder."""
    state = {"BTCUSD": {"price": 46060.0119, "change": 3040.34, "change_pct": 7.0676, "open": 43019.67,
                        "day_high": 47126.227, "day_low": 42935.332, "prev_close": 43019.67, "volume": 1.5e10,
                        "as_of": 1796585822.0, "fetched_at": 1796585822.5, "source": "CoinGecko"},
             "DOGEUSD": {"price": 0.123456789, "change": -0.001, "change_pct": -0.8, "open": 0.1245,
                         "day_high": 0.13, "day_low": 0.12, "prev_close": 0.1245, "volume": 1e9,
                         "as_of": 1796585800.0, "fetched_at": 1796585801.0, "source": "FMP"}}
    asked = []
    monkeypatch.setattr(crypto_bars, "is_pair", lambda s: s in ("BTCUSD", "DOGEUSD", "WARMUSD"))
    monkeypatch.setattr(crypto_bars, "list_quote", lambda s: dict(state.get(s) or {"price": None, "state": "warming"}))
    monkeypatch.setattr(lp, "_get_client", lambda: object())
    monkeypatch.setattr(lp, "_detect_session", lambda: "regular")
    monkeypatch.setattr(lp, "_fetch_snapshots",
                        lambda c, tks, s: (asked.append(list(tks)), {tk: _stock() for tk in tks})[1])
    return state, asked


def test_a_pair_beside_stocks_has_its_row_and_massive_is_not_asked_for_it(pairs):
    state, asked = pairs
    r = lp.get_live_prices("PAIRSTKA,BTCUSD,PAIRSTKB")
    assert set(r) == {"PAIRSTKA", "PAIRSTKB", "BTCUSD"}
    assert all("BTCUSD" not in a for a in asked)
    row = r["BTCUSD"]
    assert row["price"] == 46060.01 and row["change_pct"] == 7.0676 and row["prev_close"] == 43019.67
    assert row["market_session"] == "regular" and row["ext_price"] is None and row["asset_class"] == "crypto"
    assert row["observed_ms"] == 1796585822000 and row["fetched_at_ms"] == 1796585822500


def test_the_pair_row_moves_on_every_poll_while_the_stocks_ride_the_whole_set_cache(pairs):
    state, asked = pairs
    lp.get_live_prices("PAIRSTKC,BTCUSD")
    n = len(asked)
    state["BTCUSD"] = {**state["BTCUSD"], "price": 46100.5}
    r = lp.get_live_prices("PAIRSTKC,BTCUSD")
    assert len(asked) == n                       # the stock came from the whole-set cache
    assert r["BTCUSD"]["price"] == 46100.5       # the pair did not


def test_a_pairs_only_list_answers_without_massive(pairs):
    state, asked = pairs
    r = lp.get_live_prices("BTCUSD,DOGEUSD")
    assert set(r) == {"BTCUSD", "DOGEUSD"} and asked == []
    assert r["DOGEUSD"]["price"] == 0.123457     # six significant digits below a dollar


def test_a_coin_from_one_to_ten_dollars_keeps_the_four_decimals_its_row_is_written_with(pairs):
    state, asked = pairs
    state["DOGEUSD"] = {**state["DOGEUSD"], "price": 2.14364, "prev_close": 9.99996}
    row = lp.get_live_prices("DOGEUSD")["DOGEUSD"]
    assert row["price"] == 2.1436                # rounded to cents, the list wrote "2.1400"
    assert row["prev_close"] == 10.0


def test_a_pair_with_no_price_yet_is_absent_not_a_503(pairs):
    state, asked = pairs
    r = lp.get_live_prices("WARMUSD")
    assert getattr(r, "status_code", 200) == 200 and r == {}


def test_the_day_range_holds_the_live_price(pairs):
    state, asked = pairs
    state["BTCUSD"] = {**state["BTCUSD"], "price": 47500.0}
    r = lp.get_live_prices("BTCUSD")
    assert r["BTCUSD"]["day_high"] == 47500.0


def test_CONTROL_a_stock_ending_in_usd_that_is_not_a_pair_still_goes_to_massive(pairs):
    state, asked = pairs
    r = lp.get_live_prices("PAIRXUSD")
    assert "PAIRXUSD" in r and ["PAIRXUSD"] in asked


# ── the list quote never streams a coin and never waits ─────────────────────────────────────────

def test_list_quote_never_marks_the_coin_viewed_and_never_waits(monkeypatch):
    crypto_bars._reset_for_tests()
    watched, waits = [], []
    monkeypatch.setattr(crypto_bars, "_live_watch", lambda p: watched.append(p))

    class Ev:
        def wait(self, t):
            waits.append(t)
    monkeypatch.setattr(crypto_bars, "_kick_quote", lambda p: Ev())
    q = crypto_bars.list_quote("BTCUSD")
    assert watched == [] and waits == []
    assert q["state"] == "warming" and q["price"] is None


def test_CONTROL_the_chart_quote_still_streams_and_waits(monkeypatch):
    crypto_bars._reset_for_tests()
    watched, waits = [], []
    monkeypatch.setattr(crypto_bars, "_live_watch", lambda p: watched.append(p))

    class Ev:
        def wait(self, t):
            waits.append(t)
    monkeypatch.setattr(crypto_bars, "_kick_quote", lambda p: Ev())
    crypto_bars.quote("BTCUSD")
    assert watched == ["BTCUSD"] and waits == [crypto_bars.QUOTE_FIRST_WAIT_S]

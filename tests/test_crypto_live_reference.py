"""(2026-12-06) The live prices are measured against a FRESH reference, so a big day never freezes the candle.

Found on production logs: "price check BTCUSD: FMP 42853.52 vs CoinGecko 44309.947 (3.40% apart)". FMP's live quote
and CoinGecko agreed within 0.3%; the 42,853 was FMP's newest DAILY close, yesterday's until FMP starts today. The
same close was the reference of the 10% guard on the live prices (`crypto_live.MAX_JUMP`), so on any day a coin moved
more than 10% every live price was refused and the day candle froze at the open.

Now: FMP's own live quote, when one was read within `LIVE_REF_MAX_AGE_S` (a chart reads it every 10 s), is the
reference with the 10% guard; without one, an old close gets the wide band (`STALE_REF_BAND`), which still refuses a
wrong coin match (off by multiples). No new vendor call: the reference is only ever a held quote.
"""
import pytest

from api import crypto_bars
from api.services import crypto_live as cl

DAY = 86400
TODAY = 1_796_515_200                    # a UTC midnight
NOW = TODAY + 5 * 3600


@pytest.fixture(autouse=True)
def reset(monkeypatch):
    cl._reset_for_tests()
    crypto_bars._reset_for_tests()
    monkeypatch.setattr(cl, "_now", lambda: NOW)
    monkeypatch.setattr(crypto_bars, "_now", lambda: NOW)
    monkeypatch.setitem(cl._pair_coin, "ZZZUSD", "zzz")
    yield
    cl._reset_for_tests()
    crypto_bars._reset_for_tests()


def yesterday_only(close=100.0):
    return [{"t": TODAY - DAY, "o": 95.0, "h": 101.0, "l": 94.0, "c": close, "v": 10.0}]


def live(*prices):
    for i, p in enumerate(prices):
        assert cl.record("zzz", p, NOW - 60 + i, received=NOW - 60 + i)


def hold_quote(price, age_s=10):
    crypto_bars._quotes["ZZZUSD"] = {"price": price, "fetched_at": NOW - age_s}


# ── the day candle ───────────────────────────────────────────────────────────────────────────

def test_a_15_percent_day_with_no_quote_held_still_moves_the_day_candle():
    live(112.0, 115.0)
    out, prov = cl.overlay_daily("ZZZUSD", yesterday_only(), NOW)
    assert prov == TODAY and out[-1]["c"] == 115.0 and out[-1]["o"] == 100.0


def test_CONTROL_the_old_10_percent_rule_froze_that_day():
    live(112.0, 115.0)
    out, prov = cl.overlay_daily("ZZZUSD", yesterday_only(), NOW, band=cl.MAX_JUMP)
    assert prov is None and out == yesterday_only()


def test_a_wrong_coin_match_is_still_refused_against_an_old_close():
    live(300.0)                                        # three times the price: another coin
    out, prov = cl.overlay_daily("ZZZUSD", yesterday_only(), NOW)
    assert prov is None


def test_with_fmps_live_quote_held_the_day_candle_takes_prices_near_it():
    hold_quote(114.0)
    live(115.0)
    out, prov = crypto_bars._live_fold_daily("ZZZUSD", yesterday_only(), NOW)
    assert prov == TODAY and out[-1]["c"] == 115.0


def test_with_fmps_live_quote_held_a_price_10_percent_off_it_is_refused():
    hold_quote(114.0)
    live(130.0)                                        # 14% off FMP's live price: a bad print
    out, prov = crypto_bars._live_fold_daily("ZZZUSD", yesterday_only(), NOW)
    assert prov is None


def test_a_quote_older_than_the_limit_is_not_a_reference():
    hold_quote(114.0, age_s=crypto_bars.LIVE_REF_MAX_AGE_S + 1)
    assert crypto_bars._live_ref("ZZZUSD", NOW) is None
    hold_quote(114.0, age_s=5)
    assert crypto_bars._live_ref("ZZZUSD", NOW) == 114.0


# ── the intraday candle ──────────────────────────────────────────────────────────────────────

STEP = 60


def minutes(close, n=5, end=NOW - 120):
    start = end - (n - 1) * STEP
    return [{"t": start + i * STEP, "o": close, "h": close, "l": close, "c": close, "v": 1.0} for i in range(n)]


def test_an_intraday_copy_stored_long_ago_takes_the_days_move():
    series = minutes(100.0)
    live(118.0)
    saved = NOW - crypto_bars.STALE_CLOSE_S - 60       # a preload disk copy, 16 minutes old
    out, prov = crypto_bars._live_fold_intraday("ZZZUSD", series, STEP, saved, NOW)
    assert prov is not None and out[-1]["c"] == 118.0


def test_a_fresh_intraday_copy_keeps_the_10_percent_guard():
    series = minutes(100.0)
    live(118.0)
    out, prov = crypto_bars._live_fold_intraday("ZZZUSD", series, STEP, NOW - 30, NOW)
    assert prov is None and out == series


# ── the cross-check ──────────────────────────────────────────────────────────────────────────

def test_a_daily_answer_with_no_quote_held_does_not_report_the_days_move_as_a_disagreement():
    live(104.0)
    body = {}
    crypto_bars._live_fields(body, "ZZZUSD", None, True, 100.0)
    assert "price_check" not in body and "ZZZUSD" not in crypto_bars._diverge


def test_the_cross_check_reads_fmps_live_quote():
    hold_quote(103.9)
    live(104.0)
    body = {}
    crypto_bars._live_fields(body, "ZZZUSD", None, True, 100.0)
    assert body["price_check"] == "ok" and body["price_divergence_pct"] < 0.2

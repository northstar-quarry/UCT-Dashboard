"""(2026-12-06) A viewed pair served from a stale copy asks again in a second while the copy is being re-read.

Production, BTCUSD after hours unviewed: the first day answer carried a 7-hour-old bar (close 43,746, high 44,387)
while the live price was 45,824 and the day's high 47,126. The refresh it started landed within a second, but the
chart kept the old bar until its next 5 s poll. While that refresh runs the answer says `live_poll_ms: 1000`.
"""
import pytest

from api import crypto_bars


@pytest.fixture(autouse=True)
def clean():
    crypto_bars._reset_for_tests()
    yield
    with crypto_bars._lock:
        crypto_bars._inflight.discard("BTCUSD")
    crypto_bars._reset_for_tests()


def running(key="BTCUSD"):
    with crypto_bars._lock:
        crypto_bars._inflight.add(key)


def test_a_stale_copy_being_reread_asks_again_in_a_second():
    running()
    body = {"refresh_state": "stale", "live_poll_ms": 5000}
    crypto_bars._refreshing_cadence(body, "BTCUSD")
    assert body["live_poll_ms"] == crypto_bars.REFRESHING_POLL_MS == 1000


def test_a_stale_copy_with_no_live_price_yet_also_asks_again_in_a_second():
    running()
    body = {"refresh_state": "stale"}
    crypto_bars._refreshing_cadence(body, "BTCUSD")
    assert body["live_poll_ms"] == 1000


def test_CONTROL_a_stale_copy_with_no_refresh_running_keeps_its_cadence():
    body = {"refresh_state": "stale", "live_poll_ms": 5000}
    crypto_bars._refreshing_cadence(body, "BTCUSD")
    assert body["live_poll_ms"] == 5000


def test_CONTROL_a_fresh_copy_keeps_its_cadence_even_while_a_refresh_runs():
    running()
    body = {"refresh_state": "fresh", "live_poll_ms": 3000}
    crypto_bars._refreshing_cadence(body, "BTCUSD")
    assert body["live_poll_ms"] == 3000


def test_an_intraday_refresh_is_found_under_its_own_key():
    key = crypto_bars._ikey("BTCUSD", "1")
    running(key)
    try:
        body = {"refresh_state": "stale", "live_poll_ms": 3000}
        crypto_bars._refreshing_cadence(body, key)
        assert body["live_poll_ms"] == 1000
    finally:
        with crypto_bars._lock:
            crypto_bars._inflight.discard(key)

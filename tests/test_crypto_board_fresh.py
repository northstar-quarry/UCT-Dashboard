"""(2026-12-06) The coin board's prices are seconds old, not minutes. Owner: "still a lot of bugs and slow pricing".

Production: the COINS board showed BTCUSD 46,390 while the chart's live price was 46,598. The server held FMP's batch
for 60 s and the panel asked every 60 s, so a row could be two minutes old. Now the batch is held 10 s (one FMP call
per 10 s while a board is open) and a coin a chart is streaming carries that live price, the one its chart shows.
A board never STARTS a stream (200 coins would spend the live feed's day allowance).
"""
import pytest

from api.services import crypto_board as cb
from api.services import crypto_live
from tests.test_crypto_board import batch, board_reset, run_spawned  # noqa: F401
from tests.test_crypto_bars import no_live_vendor  # noqa: F401
from tests.test_crypto_live import keyed, live_reset  # noqa: F401
from tests.test_crypto_pairs_all import clock, fmp, fresh  # noqa: F401
from tests.test_crypto_quality import quality_reset, top  # noqa: F401


def loaded(monkeypatch, fmp):
    top(monkeypatch, fmp)
    calls = batch(monkeypatch, [{"symbol": "BTCUSD", "price": 44000.0, "change": -1000.0},
                                {"symbol": "ETHUSD", "price": 2000.0, "change": 100.0}])
    cb.board()
    run_spawned()
    return calls


def streaming(monkeypatch, prices):
    watched = []
    monkeypatch.setattr(crypto_live, "latest", lambda pair, *a, **k: (
        {"price": prices[pair], "as_of": 1.0} if pair in prices else None))
    monkeypatch.setattr(crypto_live, "watch", lambda pair: watched.append(pair))
    return watched


def test_a_streamed_coin_shows_its_live_price_and_the_move_from_the_same_open(monkeypatch, fmp, keyed):
    loaded(monkeypatch, fmp)
    watched = streaming(monkeypatch, {"BTCUSD": 45500.0})
    rows = {r["pair"]: r for r in cb.board()["rows"]}
    assert rows["BTCUSD"]["price"] == 45500.0 and rows["BTCUSD"]["price_source"] == "coingecko_live"
    assert rows["BTCUSD"]["change_today_pct"] == pytest.approx(500.0 / 45000.0 * 100, abs=1e-3)   # open 45,000
    assert rows["ETHUSD"]["price"] == 2000.0 and rows["ETHUSD"]["price_source"] == "fmp"
    assert watched == []                                   # the board never starts a stream


def test_a_live_price_from_fmps_own_feed_says_so(monkeypatch, fmp, keyed):
    """(2026-12-07) The first live source is FMP's own quote feed (`crypto_fmp_live`); its rows carry `source: "FMP"`.
    The board must not credit CoinGecko for them."""
    loaded(monkeypatch, fmp)
    monkeypatch.setattr(crypto_live, "latest", lambda pair, *a, **k: (
        {"price": 45500.0, "as_of": 1.0, "source": "FMP"} if pair == "BTCUSD" else None))
    rows = {r["pair"]: r for r in cb.board()["rows"]}
    assert rows["BTCUSD"]["price"] == 45500.0 and rows["BTCUSD"]["price_source"] == "fmp_live"
    assert rows["BTCUSD"]["change_today_pct"] == pytest.approx(500.0 / 45000.0 * 100, abs=1e-3)


def test_a_live_price_far_off_fmps_is_refused(monkeypatch, fmp, keyed):
    loaded(monkeypatch, fmp)
    streaming(monkeypatch, {"BTCUSD": 60000.0})            # 36% off: a wrong coin or a bad print
    row = cb.board()["rows"][0]
    assert row["price"] == 44000.0 and row["price_source"] == "fmp"


def test_CONTROL_with_nothing_streamed_the_rows_are_fmps(monkeypatch, fmp, keyed):
    loaded(monkeypatch, fmp)
    streaming(monkeypatch, {})
    assert {r["price_source"] for r in cb.board()["rows"] if r["pair"] in ("BTCUSD", "ETHUSD")} == {"fmp"}


def test_the_batch_is_read_again_after_ten_seconds(monkeypatch, fmp, keyed, clock):
    calls = loaded(monkeypatch, fmp)
    assert cb.HOLD_S == 10 and len(calls) == 1
    clock.now += 9
    cb.board()
    assert run_spawned() == []
    clock.now += 2
    cb.board()
    assert run_spawned() == ["crypto-board-quotes"] and len(calls) == 2


def test_the_boards_band_is_the_live_feeds_own():
    assert __import__("api.crypto_bars", fromlist=["x"]).LIVE_MAX_JUMP == crypto_live.MAX_JUMP

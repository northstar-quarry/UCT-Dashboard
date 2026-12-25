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


# ── the first board after a quiet spell (2026-12-25) ─────────────────────────────────────

def recorded(monkeypatch, prices, source="FMP"):
    """What the all-day record holds: {pair: (price, move, received_at)}."""
    monkeypatch.setattr(crypto_live, "latest", lambda pair, *a, **k: (
        {"price": prices[pair][0], "change_pct": prices[pair][1], "as_of": prices[pair][2],
         "received_at": prices[pair][2], "source": source} if pair in prices else None))


def test_the_first_board_shows_the_recorded_prices_not_the_daily_lists(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    batch(monkeypatch, [])
    recorded(monkeypatch, {"BTCUSD": (49801.0, 1.25, clock.now - 3), "ETHUSD": (1580.0, None, clock.now - 3)})
    b = cb.board()
    rows = {r["pair"]: r for r in b["rows"]}
    assert (rows["BTCUSD"]["price"], rows["BTCUSD"]["change_today_pct"]) == (49801.0, pytest.approx(1.25, abs=1e-3))
    assert rows["BTCUSD"]["price_source"] == "fmp_live"
    assert rows["ETHUSD"]["price"] == 1580.0 and rows["ETHUSD"]["change_today_pct"] is None
    assert rows["SOLUSD"]["price_source"] == "coingecko_list"      # not recorded: said plainly, as before
    assert b["quotes_as_of"] is None                               # one row is still the list's
    assert [n for n, _f in cb._spawned_jobs] == ["crypto-board-quotes"]


def test_a_batch_hours_old_gives_way_to_the_record_even_after_a_big_move(monkeypatch, fmp, keyed, clock):
    loaded(monkeypatch, fmp)                                       # BTC 44,000
    clock.now += 3 * 3600
    recorded(monkeypatch, {"BTCUSD": (52000.0, 15.0, clock.now - 2)})     # 18% on: past the live band, and real
    row = cb.board()["rows"][0]
    assert row["price"] == 52000.0 and row["change_today_pct"] == pytest.approx(15.0, abs=1e-3)


def test_a_board_priced_whole_from_the_record_says_the_records_age(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    batch(monkeypatch, [])
    pairs = [r["pair"] for r in cb.board()["rows"]]
    recorded(monkeypatch, {p: (5.0, 0.0, clock.now - i) for i, p in enumerate(pairs)})
    b = cb.board()
    assert b["quotes_as_of"] == clock.now - (len(pairs) - 1)
    assert all(r["price_source"] == "fmp_live" for r in b["rows"])


def test_CONTROL_a_fresh_batch_keeps_its_band_and_its_time(monkeypatch, fmp, keyed, clock):
    loaded(monkeypatch, fmp)
    at = clock.now
    clock.now += cb.OLD_S
    recorded(monkeypatch, {"BTCUSD": (60000.0, 0.0, clock.now)})          # 36% off a batch that is current
    b = cb.board()
    assert b["rows"][0]["price"] == 44000.0 and b["quotes_as_of"] == at


def test_CONTROL_coingeckos_stream_never_stands_in_for_the_batch(monkeypatch, fmp, keyed, clock):
    top(monkeypatch, fmp)
    batch(monkeypatch, [])
    recorded(monkeypatch, {"BTCUSD": (49801.0, 1.25, clock.now)}, source="CoinGecko")
    assert cb.board()["rows"][0]["price_source"] == "coingecko_list"

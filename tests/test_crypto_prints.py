"""(2026-12-26) FMP's coin quote answers a price of another origin about every half minute, for one to five seconds: more
decimals than the coin trades in, the day's volume standing still. It is not a trade: no page shows it, no candle draws it and
no alert is judged by it. Every number here is invented."""
import random

import pytest

from api import crypto_bars as cb
from api.services import crypto_fmp_live as live, crypto_prints as cp

T0 = 1_800_000_000.0


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    cp._reset_for_tests()
    live._reset_for_tests()
    cb._reset_for_tests()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    yield
    cp._reset_for_tests()
    live._reset_for_tests()
    cb._reset_for_tests()


class Coin:
    """A coin trading at `digits` decimals, read every `every` seconds."""
    def __init__(self, pair="BTCUSD", px=50000.0, digits=2, every=0.5, step=2e-5):
        self.pair, self.px, self.digits, self.every, self.step = pair, px, digits, every, step
        self.t, self.vol, self.rng = T0, 1e9, random.Random(7)

    def read(self, px=None, traded=True):
        self.t += self.every
        if traded:
            self.vol += 1000.0
        if px is None:
            self.px = round(self.px * (1 + self.rng.uniform(-1, 1) * self.step), self.digits)
            px = self.px
        return px, cp.settle(self.pair, px, self.vol, self.t)

    def settled_in(self, n=60):
        for _ in range(n):
            said, took = self.read()
            assert took == said, "an ordinary trade is taken as it is"
        return self


def test_a_price_with_more_decimals_than_the_coins_trades_is_not_taken():
    c = Coin().settled_in()
    last = c.px
    for _ in range(4):
        assert c.read(last * 1.0012 + 0.00123)[1] == last
    said, took = c.read()                                  # and the next trade is taken at once
    assert took == said


def test_at_a_read_every_five_seconds_too():
    c = Coin(every=5.0).settled_in()                       # the recorder's pace: its reads are too far apart for the volume
    last = c.px
    assert c.read(last + 60.12345)[1] == last


def test_a_jump_with_no_new_volume_waits_for_a_trade():
    c = Coin(pair="XRPUSD", px=0.8, digits=5, step=3e-5).settled_in()
    last = c.px
    odd = round(last * 1.0008, 5)                          # written like any of its prices: the volume alone gives it away
    assert c.read(odd, traded=False)[1] == last
    assert c.read(odd, traded=False)[1] == last
    assert c.read(odd, traded=True)[1] == odd              # it trades there: it is the price


def test_a_real_fall_is_never_held():
    c = Coin().settled_in()
    for k in range(1, 30):
        px = round(c.px * (1 - 0.004 * k), 2)
        assert c.read(px)[1] == px


def test_no_price_is_held_for_long():
    c = Coin().settled_in()
    odd, start = c.px + 60.12345, c.t
    while c.read(odd, traded=False)[1] != odd:
        assert c.t - start < cp.HOLD_MAX_S + 2, "a coin's price froze"


def test_a_coin_whose_feed_starts_to_write_more_decimals_is_late_once():
    c = Coin().settled_in(200)
    late = 0
    for k in range(400):
        px = round(c.px + (k % 7) * 0.111111, 6)
        late += c.read(px)[1] != px
    assert late <= 4 * cp.HOLD_MAX_S / c.every


def test_a_thin_coin_whose_volume_lags_is_not_judged_by_it():
    c = Coin(pair="TAOUSD", px=186.0, digits=2, step=3e-4)
    for k in range(80):
        c.read(traded=k % 2 == 0)                          # half its moves come with no new volume
    px = round(c.px * 1.004, 2)
    assert c.read(px, traded=False)[1] == px


def test_the_first_reads_of_a_coin_are_taken_as_they_are():
    c = Coin()
    for _ in range(cp.SEEN_MIN - 1):
        c.read()
    assert c.read(c.px + 60.12345)[1] == c.px + 60.12345


@pytest.mark.parametrize("full", [True, False])
def test_every_reader_of_the_row_gets_the_price_taken(full):
    now = T0
    for k in range(60):
        now += 0.5
        row = {"symbol": "BTCUSD", "price": 50000.0 + k % 5 + 0.25, "volume": 1e9 + k, "change": 100.0, "timestamp": now}
        live.accept_row(row, now, full=full)
    last = row["price"]
    odd = {"symbol": "BTCUSD", "price": last + 60.12345, "volume": 1e9 + 59, "change": 160.12345, "changePercentage": 0.3203,
           "timestamp": now + 0.5}
    kept = live.accept_row(odd, now + 0.5, full=full)
    assert kept[2] == last and odd["price"] == last        # the tick, the mirror and the journal; the held quote
    assert odd["change"] == pytest.approx(100.0) and odd["changePercentage"] == pytest.approx(100.0 * 100 / (last - 100))
    assert [p for _t, p in live.ticks("BTCUSD", 0)][-1] == last
    assert live._latest["BTCUSD"]["received_at"] == now + 0.5       # the coin is still priced, as of this read

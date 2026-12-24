"""(2026-12-08) A forming candle carries a live volume, and today's day candle carries today's.

Owner: "keep going until crypto is perfect". Seen on his BTCUSD 1-minute chart the day before: the forming candle
and the one before it read "Volume 0" (and a red 0 on the volume axis) until FMP's own minute bar landed, about two
minutes later; today's day candle read 0 until FMP started the day's row.

Measured with the production key, 2026-12-08 06:05-06:20 UTC: the quote's `volume` is the UTC day's volume so far.
  * it equalled the sum of the day's 5-minute bars since 00:00 UTC within 2% (ETH 971.6M vs 968.2M, XRP 190.4M vs
    187.2M, PEPE 29.5M vs 29.2M, DOGE 43.9M vs 43.5M);
  * it changed on 59 of 60 reads three seconds apart on BTC and never fell;
  * its change over one minute matched that minute's own bar: BTC 4.93M vs 4.87M and 5.48M vs 5.52M, XRP 295.7K vs
    299.2K, PEPE 43.5K vs 42.0K.
So the feed (`crypto_fmp_live`) keeps that number beside each price, and a candle that is not settled shows the
volume counted in its bucket. A pause in the feed, or the day rolling over, starts the count again: volume nobody
watched trade is never put into the candle that is forming when the chart comes back.
"""
import pytest

from api import crypto_bars
from api.services import crypto_fmp_live as fl
from api.services import crypto_live as cl
from tests.test_crypto_bars import (  # noqa: F401 - fixtures used by name
    MEMBER, _get, app, as_caller, no_live_vendor,
)
from tests.test_crypto_fmp_live import _day_fixture, _held, feed, quotes, row  # noqa: F401
from tests.test_crypto_live import STEP, keyed, lagging_fmp, live_reset  # noqa: F401
from tests.test_crypto_pairs_all import (  # noqa: F401 - fixtures used by name
    SAT, clock, fmp, fresh, inline, listed, ny_rows,
)

DAY = 86400


def vol(pair, volume, at):
    """One volume sample: the quote read at `at` said the day's volume so far was `volume`."""
    assert fl.record_volume(pair, volume, at, received=at)


def watched(pair, points):
    """The feed watching `pair` without a pause: `points` = [(at, the day's volume so far)], and between two of
    them a read every 10 s that finds the volume unchanged (the real feed reads every 2 s)."""
    last = None
    for at, v in points:
        if last is not None:
            t = last[0] + 10
            while t < at:
                vol(pair, last[1], t)
                t += 10
        vol(pair, v, at)
        last = (at, v)


# ── the samples ─────────────────────────────────────────────────────────�

def test_a_spans_volume_is_the_change_of_the_days_volume_across_it():
    watched("BTCUSD", [(100, 1000.0), (130, 1040.0), (170, 1100.0), (185, 1130.0), (215, 1190.0)])
    assert fl.volume_in("BTCUSD", 120, 180) == 100.0       # 1000 before it began, 1100 when it ended
    assert fl.volume_in("BTCUSD", 180, 240) == 90.0
    assert fl.volume_in("BTCUSD", 180) == 90.0             # to now
    assert fl.volume_in("BTCUSD", 130, 170) == 40.0        # a trade AT the start is the span's, one AT the end is not
    assert fl.volume_in("ETHUSD", 0) is None               # no sample: unknown, never 0
    assert cl.volume_in("btcusd", 180) == 90.0             # the door `crypto_live`'s folds use


def test_a_run_that_began_inside_the_span_counts_from_its_first_sample_never_more():
    watched("BTCUSD", [(185, 1130.0), (215, 1190.0)])
    assert fl.volume_in("BTCUSD", 180, 240) == 60.0        # the span's own was 90: less, never more
    assert fl.volume_in("BTCUSD", 120, 180) is None        # the run began after that span ended


def test_a_volume_that_did_not_move_adds_no_sample_and_reads_zero():
    vol("BTCUSD", 500.0, 100)
    for at in (110, 120, 130):                             # no pause: a pause would start the run again
        vol("BTCUSD", 500.0, at)
    assert len(fl._vt["BTCUSD"]) == 1
    assert fl.volume_in("BTCUSD", 180) == 0.0              # watched the whole span, nothing traded


def test_what_traded_in_a_pause_longer_than_the_gap_is_nobodys_and_the_rest_is_kept():
    vol("BTCUSD", 1000.0, 100)
    vol("BTCUSD", 1010.0, 100 + fl.VOLUME_GAP_S)           # exactly the gap: still one run
    assert fl.volume_in("BTCUSD", 0) == 10.0
    back = 100 + 2 * fl.VOLUME_GAP_S + 1                   # nobody viewed the pair for a while
    vol("BTCUSD", 5000.0, back)
    assert fl.volume_in("BTCUSD", back - 5) == 0.0         # the 3,990 traded unwatched is not this candle's
    vol("BTCUSD", 5030.0, back + 4)
    assert fl.volume_in("BTCUSD", back - 5) == 30.0
    assert fl.volume_in("BTCUSD", 95, 140) == 10.0         # the candle from before the pause keeps its own
    assert fl.volume_in("BTCUSD", 0) == 40.0


def test_the_day_rolling_over_adds_nothing_and_takes_nothing():
    vol("BTCUSD", 9_000_000.0, 100)
    vol("BTCUSD", 9_000_500.0, 104)
    vol("BTCUSD", 1_200.0, 108)                            # 00:00 UTC: the quote's day volume began again
    assert fl.volume_in("BTCUSD", 106) == 0.0
    vol("BTCUSD", 1_500.0, 112)
    assert fl.volume_in("BTCUSD", 106) == 300.0
    assert fl.volume_in("BTCUSD", 0, 106) == 500.0


def test_a_trade_at_the_same_price_is_a_trade():
    row = {"symbol": "BTCUSD", "price": 100.0, "volume": 5000.0}
    now = fl._now()
    first = fl.accept_row(row, now, full=False)
    assert fl.accept_row(dict(row), now + 60, full=False)[1] == first[1]                 # nothing moved: its old time
    assert fl.accept_row({**row, "volume": 5001.0}, now + 61, full=False)[1] > first[1] + 50


def test_two_reads_that_crossed_are_not_counted_twice():
    watched("BTCUSD", [(100, 1000.0), (104, 1100.0), (105, 1060.0), (109, 1130.0)])
    assert fl.volume_in("BTCUSD", 0) == 130.0


@pytest.mark.parametrize("bad", [None, "", "x", -1.0, float("nan"), float("inf")])
def test_a_volume_that_is_not_a_number_is_not_kept(bad):
    assert fl.record_volume("BTCUSD", bad, 100, received=100) is False
    assert fl.record_volume("", 5.0, 100, received=100) is False
    assert fl.volume_in("BTCUSD", 0) is None


def test_the_feeds_own_read_keeps_the_volume_of_every_pair_it_prices(monkeypatch, clock, fmp):
    listed(fmp)
    day_volume = {"n": 1000.0}

    def answer(pairs):
        day_volume["n"] += 25.0
        return [row(p, 100.0, clock.now - 1.0, volume=day_volume["n"]) for p in pairs] + [row("NOPRICEUSD", None, clock.now, volume=9.0)]
    quotes(monkeypatch, clock, answer)
    t0 = clock.now
    fl.watch("BTCUSD")
    fl._run(max_ticks=3)
    assert fl.volume_in("BTCUSD", t0 - 60) == 50.0         # three reads: 1025, 1050, 1075
    assert fl.volume_in("NOPRICEUSD", 0) is None           # a row with no usable price keeps nothing


# ── the forming candle ───────────────────────────────────────────────────�

def _viewed(fmp, clock, lag_bars=2):
    listed(fmp)
    cur = lagging_fmp(fmp, clock, lag_bars)
    crypto_bars.serve_bars("BTCUSD", "1", 100)
    _, before = crypto_bars.serve_bars("BTCUSD", "1", 100)
    return cur, before["bars"][-1]["c"]


def test_the_forming_candle_and_the_one_before_it_carry_the_volume_counted_in_their_minutes(fmp, inline, clock):
    cur, ref = _viewed(fmp, clock)                         # FMP's newest bar: two minutes back
    for price, at in ((ref + 0.5, cur - 50), (ref + 1.0, cur + 5), (ref + 0.25, cur + 35)):
        assert fl.record("BTCUSD", price, at, received=at)
    watched("BTCUSD", [(cur - 70, 1000.0), (cur - 50, 1040.0), (cur - 10, 1100.0), (cur + 5, 1130.0), (cur + 35, 1190.0)])
    clock.now = cur + 36
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    prev, last = body["bars"][-2], body["bars"][-1]
    assert (prev["t"], prev["v"]) == (cur - STEP, 100.0)   # was 0 until FMP's bar landed
    assert (last["t"], last["v"]) == (cur, 90.0)
    assert body["bars"][-3]["v"] == 3.0                    # FMP's own bars keep FMP's volume


def test_a_chart_opened_inside_the_minute_counts_from_when_it_was_opened(fmp, inline, clock):
    cur, ref = _viewed(fmp, clock)
    assert fl.record("BTCUSD", ref + 1.0, cur + 5, received=cur + 5)
    watched("BTCUSD", [(cur + 5, 1130.0), (cur + 35, 1190.0)])
    clock.now = cur + 36
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert (body["bars"][-1]["t"], body["bars"][-1]["v"]) == (cur, 60.0)


def test_with_no_volume_sample_the_forming_candle_reads_zero_as_before(fmp, inline, clock):
    cur, ref = _viewed(fmp, clock)
    assert fl.record("BTCUSD", ref + 1.0, cur + 5, received=cur + 5)
    clock.now = cur + 6
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    assert (body["bars"][-1]["t"], body["bars"][-1]["v"]) == (cur, 0.0)


@pytest.mark.parametrize("counted,shown", [(100.0, 100.0), (2.0, 3.0)])
def test_a_bar_fmp_holds_but_has_not_settled_shows_the_larger_volume(fmp, inline, clock, counted, shown):
    """FMP's bar for the minute before is in (volume 3) but not settled: the feed's count replaces it only when it
    is more (FMP's number for a bar it is still building lags the quote)."""
    cur, ref = _viewed(fmp, clock, lag_bars=1)             # FMP's newest bar: the minute before this one
    assert fl.record("BTCUSD", ref + 0.5, cur - 30, received=cur - 30)
    watched("BTCUSD", [(cur - 70, 1000.0), (cur - 30, 1000.0 + counted)])
    clock.now = cur + 2
    _, body = crypto_bars.serve_bars("BTCUSD", "1", 100)
    held = [b for b in body["bars"] if b["t"] == cur - STEP][0]
    assert held["v"] == shown and held["c"] == ref + 0.5
    assert [b["v"] for b in body["bars"] if b["t"] < cur - STEP][-3:] == [3.0, 3.0, 3.0]   # settled bars: FMP's


# ── today's day candle ───────────────────────────────────────────────────�

def test_todays_candle_carries_the_quotes_day_volume(fmp, clock):
    today, series = _day_fixture(clock, fmp)               # FMP has not started today's row
    _held(clock, volume=5_000.0)
    assert crypto_bars._live_day("BTCUSD", series, clock.now) == {"o": 99.0, "h": 106.0, "l": 97.0, "c": 104.0, "v": 5_000.0}
    out, _ = crypto_bars._live_fold_daily("BTCUSD", series, clock.now)
    assert out[-1] == {"t": today, "o": 99.0, "h": 106.0, "l": 97.0, "c": 104.0, "v": 5_000.0}   # was 0
    assert out[:-1] == series                              # yesterday's volume is FMP's end-of-day row's


@pytest.mark.parametrize("row_volume,quote_volume,shown", [
    (4_000.0, 5_000.0, 5_000.0),                           # FMP's row is minutes old: the quote is ahead of it
    (6_000.0, 5_000.0, 6_000.0),                           # never less than FMP's own row
    (4_000.0, None, 4_000.0),                              # a quote with no volume changes nothing
    (4_000.0, 0.0, 4_000.0),
])
def test_once_fmp_has_started_todays_row_the_larger_volume_shows(fmp, clock, row_volume, quote_volume, shown):
    today, series = _day_fixture(clock, fmp)
    series = series + [{"t": today, "o": 99.5, "h": 103.0, "l": 98.0, "c": 102.0, "v": row_volume}]
    _held(clock, volume=quote_volume)
    out, _ = crypto_bars._live_fold_daily("BTCUSD", series, clock.now)
    assert out[-1] == {"t": today, "o": 99.5, "h": 106.0, "l": 97.0, "c": 104.0, "v": shown}


def test_the_quotes_volume_is_not_used_before_the_quote_has_rolled_to_today(fmp, clock):
    """The same guards as the day's open, high and low: 60 s into a new UTC day the quote may still be yesterday's,
    and yesterday's whole volume must not land on today's first candle."""
    today, series = _day_fixture(clock, fmp)
    clock.now = today + DAY + 60
    _held(clock, volume=9_000_000.0)
    rolled = series + [{"t": today, "o": 100.0, "h": 107.0, "l": 96.0, "c": 104.0, "v": 9.0}]
    assert crypto_bars._live_day("BTCUSD", rolled, clock.now) is None
    out, _ = crypto_bars._live_fold_daily("BTCUSD", rolled, clock.now)
    assert all(b.get("v") != 9_000_000.0 for b in out)

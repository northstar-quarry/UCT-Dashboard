"""A minute with no last-sale-eligible trade adds nothing to a live bar (2026-12-23, AAPL 18:25 ET).

The vendor makes no minute bar of such a minute, and its 5m bar is the sum of its minute bars. The live 5m candle counted
one 39,837-share print at a prior reference price (conditions 12 and 22) and showed a 342.43 low nobody traded at, until
the page asked the server again: chart monitor `stream_vs_rest|5`. The prints and the vendor's bars below are the real ones."""
import pytest

from api.services import trade_conditions as tc
from api.services.bar_broadcaster import BarBroadcaster

T0 = 1798068300000                                   # 2026-12-23 18:25:00 ET
MIN = 60_000


@pytest.fixture(autouse=True)
def _fallback(monkeypatch):
    monkeypatch.setattr(tc, "_hl_ineligible", (set(tc._HL_INELIGIBLE_FALLBACK) | tc._HL_PINNED) - tc._SESSION_CODES)
    monkeypatch.setattr(tc, "_last_ineligible", (set(tc._LAST_INELIGIBLE_FALLBACK) | tc._HL_PINNED) - tc._SESSION_CODES)
    monkeypatch.setattr(tc, "_session_ids", set(tc._SESSION_CODES))
    monkeypatch.setattr(tc, "FILTER_ENABLED", True)


@pytest.fixture
def bb():
    return BarBroadcaster(clock_ms=lambda: T0 + 6 * MIN)


def _trade(b, at, price, size, conds):
    b.push_aggregate("AAPL", {"t": at, "p": price, "s": size, "c": conds}, "T")


def _bar(b, tf="5"):
    got = b.get_partial("AAPL", tf)
    return got and {k: got[k] for k in "ohlcv"}


def test_the_print_the_vendor_left_out_is_not_in_the_live_bar(bb):
    assert tc.classify3([12, 22], ts_ms=T0) == (True, False, True), "it moves high / low and volume, never last"
    _trade(bb, T0, 342.43, 39837, [12, 22])                       # 18:25: the only print of its minute
    assert _bar(bb) is None and _bar(bb, "1") is None
    _trade(bb, T0 + 2 * MIN + 14_000, 342.98, 134, [12])          # 18:27: the first regular one
    assert _bar(bb) == {"o": 342.98, "h": 342.98, "l": 342.98, "c": 342.98, "v": 134}, "the vendor's 18:25 bar"
    assert _bar(bb, "1") == _bar(bb)


def test_the_minute_counts_in_full_once_it_has_a_regular_trade(bb):
    """High / low and volume of every eligible print of the minute, those too that make no bar alone (code 5: never last)."""
    assert tc.classify3([12, 5], ts_ms=T0) == (True, False, True)
    _trade(bb, T0, 342.43, 39837, [12, 5])
    _trade(bb, T0 + 5_000, 342.98, 134, [12])
    assert _bar(bb) == _bar(bb, "1") == {"o": 342.98, "h": 342.98, "l": 342.43, "c": 342.98, "v": 39971}


def test_the_late_block_stays_out_of_a_minute_with_regular_trades_too(bb):
    """Until 2027-01-01 the test above said this of the 18:25 block (12 and 22), with a second trade made up for it. In ten
    minutes of 2026-12-31 that had both, the vendor's bar left the block out: see test_bar_broadcaster_close_report.py."""
    _trade(bb, T0, 342.43, 39837, [12, 22])
    _trade(bb, T0 + 5_000, 342.98, 134, [12])
    assert _bar(bb) == _bar(bb, "1") == {"o": 342.98, "h": 342.98, "l": 342.98, "c": 342.98, "v": 134}


def test_the_five_minute_bar_is_the_sum_of_the_minute_bars(bb):
    """18:30-18:34 ET: minutes 0, 1 and 2 have a bar, 3 has only odd lots (the live bar said 1,686 shares, the vendor 1,563)."""
    t = T0 + 5 * MIN
    for i, (o, h, l, c, v) in enumerate([(342.72, 342.72, 342.65, 342.65, 511), (342.75, 342.77, 342.75, 342.77, 960),
                                         (342.71, 342.71, 342.71, 342.71, 91)]):
        bb.push_aggregate("AAPL", {"t": t + i * MIN, "o": o, "h": h, "l": l, "c": c, "v": v}, "AM")
    _trade(bb, t + 3 * MIN + 1_000, 342.60, 124, [12, 37])
    assert _bar(bb) == {"o": 342.72, "h": 342.77, "l": 342.65, "c": 342.71, "v": 1562}

"""The settle advances the seal over the day it rewrote from the provider (2026-11-29).

From the day live coverage was armed (bars-api 2026-11-17) a covered series was never healed from the provider on the
read path, and only a provider rewrite seals, so every covered `sealed_through` stood still and `complete_through` was
null for every covered intraday answer. `bars_live_store.settle_pass` now advances the seal over the settled day when
(i) the vendor answered the whole day and holds every row we store for it, and (ii) the series' seal already reaches the
previous session's end. A stream-only row, a seal that does not reach, no seal, or a failed vendor: nothing advances.
"""
from __future__ import annotations

from datetime import datetime

from api.services import bars_fetch
from api.services import bars_live_store as bls
from tests.test_bars_live_settle import _AFTER, _ET, _rows, _stream_day, _ts, env  # noqa: F401

PREV_END = float(_ts(20, 0, day=(2026, 11, 10)))          # Tuesday's extended close: the day before _DAY
HI = float(_ts(20, 0))


def _seal(sq, sym, tf, at):
    sq.record_sealed(sym, tf, float(at), float(at) - 3600, float(at) + 60)
    sq.flush_meta()


def _sealed(sq, sym="SPY", tf="5"):
    return sq.series_meta(sym, tf)["sealed_through"]


def _vendor_holds_the_day(vendor, five, sym="SPY"):
    vendor["rows"][(sym, "5")] = [dict(b) for b in five]


def test_prev_session_end_is_the_trading_day_before():
    assert bls._prev_session_end(_AFTER) == PREV_END
    monday = datetime(2026, 11, 16, 20, 31, tzinfo=_ET)
    assert bls._prev_session_end(monday) == float(int(datetime(2026, 11, 13, 20, 0, tzinfo=_ET).timestamp()))


def test_a_provider_day_continuing_the_seal_advances_it_to_the_session_end(env):
    sq, vendor = env
    five = _stream_day(sq)
    _vendor_holds_the_day(vendor, five)
    _seal(sq, "SPY", "5", PREV_END)
    out = bls.settle_pass(_AFTER)
    assert out["seals_advanced"] >= 1
    assert _sealed(sq) == HI


def test_the_derived_series_advance_with_it_on_their_own_seals(env):
    sq, vendor = env
    five = _stream_day(sq)
    _vendor_holds_the_day(vendor, five)
    for tf in ("5", "15", "30", "60"):
        _seal(sq, "SPY", tf, PREV_END)
    bls.settle_pass(_AFTER)
    assert [_sealed(sq, "SPY", tf) for tf in ("5", "15", "30", "60")] == [HI] * 4


def test_a_stream_only_row_never_seals(env):
    """(i): a row we store that the vendor lacks is the stream's alone: the day is not the provider's."""
    sq, vendor = env
    five = _stream_day(sq)
    _vendor_holds_the_day(vendor, five[:-3] + five[-2:])         # the vendor lacks one stored row
    _seal(sq, "SPY", "5", PREV_END)
    out = bls.settle_pass(_AFTER)
    assert out["rows_vendor_lacks"] == 1 and out["seals_advanced"] == 0
    assert _sealed(sq) == PREV_END


def test_a_seal_that_does_not_reach_the_day_does_not_advance(env):
    """(ii): contiguity. A seal a day short leaves the day between unproven."""
    sq, vendor = env
    five = _stream_day(sq)
    _vendor_holds_the_day(vendor, five)
    short = PREV_END - 86400
    _seal(sq, "SPY", "5", short)
    assert bls.settle_pass(_AFTER)["seals_advanced"] == 0
    assert _sealed(sq) == short


def test_no_seal_is_never_started_here(env):
    sq, vendor = env
    five = _stream_day(sq)
    _vendor_holds_the_day(vendor, five)
    assert bls.settle_pass(_AFTER)["seals_advanced"] == 0
    assert _sealed(sq) is None


def test_a_failed_or_empty_vendor_answer_advances_nothing(env):
    sq, vendor = env
    _stream_day(sq)
    _seal(sq, "SPY", "5", PREV_END)
    vendor["fail"].add(("SPY", "5"))
    assert bls.settle_pass(_AFTER)["seals_advanced"] == 0
    assert _sealed(sq) == PREV_END
    vendor["fail"].clear()
    bls._reset_for_tests()
    with bls._lock:
        bls._covered5.add("SPY")
    assert bls.settle_pass(_AFTER)["seals_advanced"] == 0          # the vendor answered nothing
    assert _sealed(sq) == PREV_END


def test_two_settled_days_chain(env):
    sq, vendor = env
    five = _stream_day(sq)
    _vendor_holds_the_day(vendor, five)
    _seal(sq, "SPY", "5", PREV_END)
    bls.settle_pass(_AFTER)
    assert _sealed(sq) == HI
    day2 = (2026, 11, 12)
    five2 = _rows(5)
    five2 = [dict(b, t=b["t"] + 86400) for b in five2]
    sq.put_bars("SPY", "5", five2)
    vendor["rows"][("SPY", "5")] = [dict(b) for b in five2]
    bls.settle_pass(datetime(*day2, 20, 31, tzinfo=_ET))
    assert _sealed(sq) == float(_ts(20, 0, day=day2))


def test_after_the_advance_the_answer_has_a_complete_through(env):
    """The point: a covered answer is final again (bar_contract.complete_through rests on the seal)."""
    from api.services import bar_contract
    sq, vendor = env
    five = _stream_day(sq)
    _vendor_holds_the_day(vendor, five)
    _seal(sq, "SPY", "5", PREV_END)
    bls.settle_pass(_AFTER)
    sq.flush_meta()
    rows = [{"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
            for r in sq.get_bars("SPY", "5", 10 ** 6)]
    out = bar_contract.compute("SPY", "5", "eth", rows, store_backed=True, now=HI + 7200)
    assert out["complete_through"] == int(HI)
    assert bars_fetch is not None


def test_a_derived_row_with_no_base_behind_it_blocks_that_tf_only(env):
    """(review of #3249, 4) A stored 15m row in a bucket the day's 5m cannot produce (a provider 15m write, an older
    derivation, an off-grid leftover) is not the base's word: the 15m seal does not advance; the 5m and 60m do."""
    sq, vendor = env
    five = _stream_day(sq)
    gap = (_ts(10, 0), _ts(10, 15))                      # the 5m holds nothing here, nor does the vendor
    c = sq._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker='SPY' AND tf='5' AND ts>=? AND ts<?", gap)
    c.commit()
    _vendor_holds_the_day(vendor, [b for b in five if not gap[0] <= b["t"] < gap[1]])
    # ...but the 15m still stores its 10:00 bucket (an older derivation): no base row is behind it
    for tf in ("5", "15", "60"):
        _seal(sq, "SPY", tf, PREV_END)
    bls.settle_pass(_AFTER)
    assert _sealed(sq, "SPY", "5") == HI and _sealed(sq, "SPY", "60") == HI
    assert _sealed(sq, "SPY", "15") == PREV_END

"""ACCURACY (2026-12-09 review): a LATE minute for a 5m bucket the forwarder already let go never shrinks the stored bar.

`bars_live_ingest.on_am` keeps KEEP_BUCKETS acknowledged buckets per ticker. An AM for an older bucket it had already
evicted ran `per.setdefault(bucket, {})`, so `bucket_row` was that ONE minute alone. It was pushed, and the serving tier's
`_write_rows` -> `bars_sqlite.put_bars_many` (INSERT OR REPLACE) wrote it OVER the full 5m bar: a wrong candle served
to every member (and the 15m/30m/60m the read path derives from the 5m).

Now an evicted bucket's minutes are RETIRED (kept, compact, RETIRED_BUCKETS per ticker), and a late minute rebuilds the
bucket from ALL its minutes plus the late one. A minute older than that window is never forwarded as a row: it is
counted and logged (`late_unrepaired`), so the stored bar is left as it was rather than shrunk.

End to end: the forwarder's real payloads, applied by the real tier into a real bars.db (a temp dir). Synthetic prices.
  L1 (red on master) a late CORRECTION of a minute of an evicted bucket: the stored bar is the whole bucket, corrected
  L2 (red on master) a late NEW minute of an evicted bucket: the stored bar is the whole bucket plus it
  L3 (red on master) a minute older than the retired window: nothing pushed, the stored bar unchanged, the drop logged
  L4 an exact repeat of a minute already in an evicted bucket: nothing pushed (`late_same`)
  C1 CONTROL: an on-time bucket is stored whole, as before
"""
from __future__ import annotations

import logging
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_live_ingest as ing
from api.services import bars_live_store as bls
from api.services import bars_sqlite as sq

_ET = ZoneInfo("America/New_York")
T0 = int(datetime(2026, 11, 11, 10, 0, tzinfo=_ET).timestamp())   # Wed 10:00 ET, a 5m boundary


@pytest.fixture(autouse=True)
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(sq, "_DB_PATH", str(tmp_path / "bars.db"))
    sq.bump_db_epoch()
    sq.init_db()
    monkeypatch.setenv("BARS_UNIVERSE_STREAM_ENABLED", "1")
    monkeypatch.delenv("BARS_LIVE_1M_ENABLED", raising=False)
    monkeypatch.setattr(bls, "save_checkpoint", lambda force=False: False)
    ing._reset_for_tests()
    bls._reset_for_tests()
    ing.mark_connected(now_ms=(T0 - 10) * 1000)   # the first full bucket is T0
    yield
    ing._reset_for_tests()
    bls._reset_for_tests()


def _am(minute_s, o, h, l, c, v, sym="AAA"):
    ing.on_am(sym, {"t": minute_s * 1000, "o": o, "h": h, "l": l, "c": c, "v": v})


def _flush():
    """One push, applied by the tier and acknowledged, exactly as the flush loop does it. Returns its rows."""
    p = ing.next_payload()
    reply = bls.ingest(p)
    assert ing.push_answered(p, reply)
    return p["rows"]


def _stored(ts, sym="AAA"):
    return {r[0]: tuple(r[1:]) for r in sq.get_bars(sym, "5", 100)}.get(ts)


MINUTES = [(10.0, 10.5, 9.8, 10.2, 100), (10.2, 11.0, 10.1, 10.9, 200), (10.9, 11.2, 10.7, 11.0, 300),
           (11.0, 11.1, 10.4, 10.5, 400), (10.5, 10.8, 10.3, 10.6, 500)]


def _bucket_t0(minutes=MINUTES):
    for k, m in enumerate(minutes):
        _am(T0 + 60 * k, *m)
    _flush()


def _evict_t0():
    """Two newer buckets of AAA, each pushed and acknowledged: T0 is evicted from the forwarder's held buckets."""
    _am(T0 + 300, 10.6, 10.7, 10.5, 10.6, 10)
    _flush()
    _am(T0 + 600, 10.6, 10.7, 10.5, 10.6, 10)
    _flush()
    assert T0 not in (ing._minutes.get("AAA") or {}), "NON-VACUITY: T0 was evicted"


def _whole(minutes):
    return (minutes[0][0], max(m[1] for m in minutes), min(m[2] for m in minutes), minutes[-1][3],
            sum(m[4] for m in minutes))


def test_C1_an_on_time_bucket_is_stored_whole():
    _bucket_t0()
    assert _stored(T0) == _whole(MINUTES)


def test_L1_a_late_correction_of_an_evicted_bucket_rebuilds_the_whole_bucket():
    _bucket_t0()
    _evict_t0()
    assert _stored(T0) == _whole(MINUTES)
    fixed = (10.9, 11.6, 10.7, 11.0, 350)                # minute 2 corrected (a late print: higher high, more volume)
    _am(T0 + 120, *fixed)
    rows = _flush()
    assert [r[1] for r in rows] == [T0]
    want = list(MINUTES)
    want[2] = fixed
    assert _stored(T0) == _whole(want)


def test_L2_a_late_new_minute_of_an_evicted_bucket_joins_the_whole_bucket():
    first3 = MINUTES[:3]
    _bucket_t0(first3)
    _evict_t0()
    _am(T0 + 240, *MINUTES[4])
    _flush()
    assert _stored(T0) == _whole(first3 + [MINUTES[4]])


def test_L3_a_minute_older_than_the_retired_window_is_never_written_and_is_logged(caplog):
    _bucket_t0()
    for k in range(1, ing.RETIRED_BUCKETS + ing.KEEP_BUCKETS + 1):   # enough newer buckets to retire T0 past the window
        _am(T0 + 300 * k, 10.6, 10.7, 10.5, 10.6, 10)
        _flush()
    assert T0 not in (ing._retired.get("AAA") or {}), "NON-VACUITY: T0 is past the retired window"
    before = _stored(T0)
    assert before == _whole(MINUTES)
    with caplog.at_level(logging.WARNING, logger=ing.__name__):
        _am(T0 + 120, 10.9, 11.6, 10.7, 11.0, 350)
        rows = _flush()
    assert all(r[1] != T0 for r in rows)
    assert _stored(T0) == before                           # never shrunk to the one minute
    assert ing.status()["late_unrepaired"] == 1
    assert any("late minute" in r.getMessage() and "AAA" in r.getMessage() for r in caplog.records)


def test_L4_an_exact_repeat_of_a_minute_of_an_evicted_bucket_pushes_nothing():
    _bucket_t0()
    _evict_t0()
    _am(T0 + 120, *MINUTES[2])
    assert all(r[1] != T0 for r in _flush())
    assert _stored(T0) == _whole(MINUTES)
    assert ing.status()["late_same"] == 1

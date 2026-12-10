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
  L5 (review of #4433, F1) a late minute of a bucket the ticker NEVER held (a thin name's only trade in it), newer than
     the oldest retired bucket: written as that new bucket, as master did
  L6 (F2) a minute older than the window is handed to the tier's same-day repair: the vendor's 5m for that bucket is
     written (the re-heal path), not the one minute
  L7 (F3) a rebuilt OLDER bucket re-derives the stored 15m bucket containing it (the read path derives only from the
     15m's newest bucket onward)
  L8 (F3, at a 15m boundary) a late minute of the 5m bucket just before the newest one, whose 15m is no longer the
     newest stored 15m: that 15m is re-derived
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
    monkeypatch.setattr(bls, "LATE_REPAIR_THREAD", False)   # no repair worker outlives a test (late_repair_drain)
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


def test_L5_a_late_minute_of_a_bucket_never_held_is_written_as_new():
    for t in (T0, T0 + 600, T0 + 1200, T0 + 1500):       # a thin name: no trade in T0+300 (nor T0+900)
        _am(t, 10.0, 10.1, 9.9, 10.0, 10)
        _flush()
    ret = ing._retired.get("AAA") or {}
    assert sorted(ret) == [T0, T0 + 600], "NON-VACUITY: T0 and T0+600 retired, T0+300 never held"
    assert ing._evicted_floor["AAA"] == T0 + 600, "NON-VACUITY: T0+300 is older than the newest evicted bucket"
    assert _stored(T0 + 300) is None
    _am(T0 + 360, 10.05, 10.4, 10.0, 10.3, 7)             # its only trade in T0+300, delivered late
    rows = _flush()
    assert [r[1] for r in rows] == [T0 + 300]
    assert _stored(T0 + 300) == (10.05, 10.4, 10.0, 10.3, 7)
    assert ing.status()["late_new"] == 1
    assert ing.status()["late_unrepaired"] == 0


def _past_window():
    _bucket_t0()
    for k in range(1, ing.RETIRED_BUCKETS + ing.KEEP_BUCKETS + 1):
        _am(T0 + 300 * k, 10.6, 10.7, 10.5, 10.6, 10)
        _flush()
    assert T0 not in (ing._retired.get("AAA") or {}), "NON-VACUITY: T0 is past the retired window"


def test_L6_a_minute_older_than_the_window_is_repaired_from_the_vendor_the_same_day(monkeypatch):
    _past_window()
    vendor = {"t": T0, "o": 10.0, "h": 11.6, "l": 9.8, "c": 10.6, "v": 1550}
    calls = []
    monkeypatch.setattr(bls, "LATE_REPAIR_THREAD", False)
    monkeypatch.setattr(bls, "_fetch", lambda sym, mult, frm, to: calls.append((sym, mult, frm, to)) or [dict(vendor)])
    monkeypatch.setattr(bls, "_settle_take", lambda: None)
    monkeypatch.setattr(bls, "_now_wall", lambda: float(T0 + 3600))
    _am(T0 + 120, 10.9, 11.6, 10.7, 11.0, 350)
    p = ing.next_payload()
    assert p.get("repair") == [["AAA", T0]]
    assert ing.push_answered(p, bls.ingest(p))
    assert _stored(T0) == _whole(MINUTES), "nothing written before the repair"
    assert bls.late_repair_drain() == 1
    assert calls and calls[0][:2] == ("AAA", 5)
    assert _stored(T0) == (10.0, 11.6, 9.8, 10.6, 1550)
    assert bls.status()["late_minute_fix"]["repaired"] == 1
    assert ing.next_payload().get("repair") is None, "an acknowledged repair ask is not sent again"


def test_L7_a_rebuilt_older_bucket_re_derives_the_15m_bucket_containing_it():
    for k, m in enumerate(MINUTES):
        _am(T0 + 60 * k, *m)
    _am(T0 + 300, 10.6, 10.7, 10.5, 10.6, 10)
    _am(T0 + 600, 10.6, 10.7, 10.5, 10.6, 10)
    _flush()
    five = [_stored(T0 + 300 * k) for k in range(3)]
    fifteen = {"t": T0, "o": five[0][0], "h": max(r[1] for r in five), "l": min(r[2] for r in five), "c": five[2][3],
               "v": sum(r[4] for r in five)}
    _am(T0 + 900, 10.6, 10.7, 10.5, 10.6, 10)
    _flush()
    # the 15m the read path derived from the stream's 5m: T0's, and the newer T0+900 one (the read re-derives only from
    # the newest stored 15m onward, so T0's is left to this tier)
    sq.put_bars("AAA", "15", [fifteen, {"t": T0 + 900, "o": 10.6, "h": 10.7, "l": 10.5, "c": 10.6, "v": 10}])
    _am(T0 + 1200, 10.6, 10.7, 10.5, 10.6, 10)
    _flush()
    assert T0 in (ing._retired.get("AAA") or {}), "NON-VACUITY: T0 evicted"
    _am(T0 + 120, 10.9, 11.6, 10.7, 11.0, 350)            # a late correction: T0's high is now 11.6
    _flush()
    got = {r[0]: tuple(r[1:]) for r in sq.get_bars("AAA", "15", 10)}.get(T0)
    five = [_stored(T0 + 300 * k) for k in range(3)]
    assert five[0][1] == 11.6, "NON-VACUITY: the 5m was rebuilt"
    assert got == (five[0][0], max(r[1] for r in five), min(r[2] for r in five), five[2][3], sum(r[4] for r in five))


def _fifteen(ts):
    five = [_stored(ts + 300 * k) for k in range(3)]
    five = [r for r in five if r is not None]
    return {"t": ts, "o": five[0][0], "h": max(r[1] for r in five), "l": min(r[2] for r in five), "c": five[-1][3],
            "v": sum(r[4] for r in five)}


def test_L8_a_seconds_late_minute_at_a_15m_boundary_re_derives_the_15m_it_left():
    _am(T0, 10.0, 10.5, 9.8, 10.2, 100)
    _am(T0 + 300, 10.2, 10.6, 10.1, 10.4, 100)
    _am(T0 + 600, 10.4, 10.7, 10.3, 10.5, 100)
    _flush()
    _am(T0 + 900, 10.5, 10.8, 10.4, 10.6, 100)            # the next 15m bucket opens
    _flush()
    sq.put_bars("AAA", "15", [_fifteen(T0), _fifteen(T0 + 900)])   # what the read path derived and stored
    assert T0 + 600 in ing._minutes["AAA"], "NON-VACUITY: T0+600 is still held (not the retired path)"
    _am(T0 + 840, 10.5, 11.9, 10.4, 10.6, 40)             # 10:14, seconds late: a new high for the 10:00 15m
    _flush()
    assert _stored(T0 + 600)[1] == 11.9, "NON-VACUITY: the 5m was rebuilt"
    got = {r[0]: tuple(r[1:]) for r in sq.get_bars("AAA", "15", 10)}.get(T0)
    want = _fifteen(T0)
    assert got == (want["o"], want["h"], want["l"], want["c"], want["v"])

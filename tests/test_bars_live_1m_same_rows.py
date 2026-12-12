"""(2026-12-11) A push writes only the covered 1m minutes the store does not already hold exactly
(api/services/bars_live_store.py `_stored_same1`), on a REAL store.

The forwarder re-sends every minute of a dirty 5m bucket with each push; on production 2026-12-11 the push at a bucket's
4th minute wrote 7,766 rows (2.2 s), most of them identical to what was stored, and the 1m proof waited on them.
(review of #4948) The store itself is the record, so a delete or another writer's change is never trusted away.
  U1 a resend of the bucket's earlier minutes writes only the new minute
  U2 a CHANGED earlier minute is written
  U3 a minute deleted out of module (`bars_sqlite.delete_bars`) is written again by the next identical push
  U4 a minute another writer changed is written again (the stream's row stands, as before)
  U5 a read that fails writes every minute (as before)
  U6 a skipped minute is on disk as pushed: it still advances the ticker's own proof
  U7 CONTROL the 1m watermark and the proof advance as before; an all-identical push moves nothing back
"""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_live_store as bls, bars_sqlite

_ET = ZoneInfo("America/New_York")
E1 = 1_794_300_000_000


def M(hh, mm) -> int:
    return int(datetime(2026, 11, 10, hh, mm, tzinfo=_ET).timestamp())


FFB = M(9, 10)


def _row(sym, t, c=10.5):
    return [sym, t, 10.0, 11.0, 9.0, c, 100]


@pytest.fixture
def store(monkeypatch, tmp_path):
    monkeypatch.setenv("BARS_LIVE_COVERAGE_ENABLED", "1")
    monkeypatch.setenv("BARS_LIVE_1M_ENABLED", "1")
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    bls._reset_for_tests()
    writes = []
    real = bars_sqlite.put_bars_many

    def spy(tf, by, **kw):
        if tf == "1":
            writes.append(sorted((s, b["t"]) for s, bs in by.items() for b in bs))
        return real(tf, by, **kw)
    monkeypatch.setattr(bars_sqlite, "put_bars_many", spy)
    _push(m1=[], wm=M(10, 4) * 1000, seq=1)               # the epoch's first push (it uncovers everything)
    bls._covered1.add("AAA")
    yield writes
    bls._reset_for_tests()
    bars_sqlite._drop_local_conn()


def _push(m1=(), wm=None, seq=2):
    return bls.ingest({"epoch_ms": E1, "seq": seq, "first_full_bucket_ms": FFB * 1000, "watermark_ms": wm,
                       "rows": [], "minutes": [], "m1": [list(r) for r in m1]})


def _stored(sym, t):
    for r in bars_sqlite.get_bars(sym, "1", 50):
        if int(r[0]) == t:
            return tuple(r[1:6])
    return None


def test_U1_a_resend_writes_only_the_new_minute(store):
    _push(m1=[_row("AAA", M(10, 5))], wm=M(10, 5) * 1000)
    store.clear()
    out = _push(m1=[_row("AAA", M(10, 5)), _row("AAA", M(10, 6))], wm=M(10, 6) * 1000, seq=3)
    assert store == [[("AAA", M(10, 6))]]
    assert out["m1"] == 1 and bls._s1["m1_unchanged"] == 1


def test_U2_a_changed_earlier_minute_is_written(store):
    _push(m1=[_row("AAA", M(10, 5))], wm=M(10, 5) * 1000)
    store.clear()
    _push(m1=[_row("AAA", M(10, 5), c=10.9), _row("AAA", M(10, 6))], wm=M(10, 6) * 1000, seq=3)
    assert store == [[("AAA", M(10, 5)), ("AAA", M(10, 6))]]
    assert _stored("AAA", M(10, 5))[3] == 10.9


def test_U3_a_minute_deleted_out_of_module_is_written_again(store):
    _push(m1=[_row("AAA", M(10, 5))], wm=M(10, 5) * 1000)
    assert bars_sqlite.delete_bars("AAA", "1") == 1
    store.clear()
    _push(m1=[_row("AAA", M(10, 5)), _row("AAA", M(10, 6))], wm=M(10, 6) * 1000, seq=3)
    assert store == [[("AAA", M(10, 5)), ("AAA", M(10, 6))]]
    assert _stored("AAA", M(10, 5)) is not None


def test_U4_a_minute_another_writer_changed_is_written_again(store):
    _push(m1=[_row("AAA", M(10, 5))], wm=M(10, 5) * 1000)
    bars_sqlite.put_bars("AAA", "1", [{"t": M(10, 5), "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.2, "v": 100}])
    store.clear()
    _push(m1=[_row("AAA", M(10, 5)), _row("AAA", M(10, 6))], wm=M(10, 6) * 1000, seq=3)
    assert ("AAA", M(10, 5)) in store[0]
    assert _stored("AAA", M(10, 5))[3] == 10.5


def test_U5_a_read_that_fails_writes_every_minute(store, monkeypatch):
    _push(m1=[_row("AAA", M(10, 5))], wm=M(10, 5) * 1000)
    real_conn = bars_sqlite._conn

    class Proxy:
        def __init__(self, c):
            self._c = c

        def execute(self, sql, *a):
            if sql.lstrip().startswith("SELECT ticker, ts, o, h, l, c, v FROM ohlcv"):
                raise bars_sqlite.sqlite3.OperationalError("database is locked")
            return self._c.execute(sql, *a)

        def __getattr__(self, k):
            return getattr(self._c, k)
    monkeypatch.setattr(bars_sqlite, "_conn", lambda: Proxy(real_conn()))
    store.clear()
    _push(m1=[_row("AAA", M(10, 5)), _row("AAA", M(10, 6))], wm=M(10, 6) * 1000, seq=3)
    assert store == [[("AAA", M(10, 5)), ("AAA", M(10, 6))]]


def test_U6_a_skipped_minute_still_advances_the_tickers_own_proof(store):
    # 10:06 reached the store by another path (no `_note_written`), exactly as the stream will push it
    bars_sqlite.put_bars("AAA", "1", [{"t": M(10, 6), "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5, "v": 100}])
    store.clear()
    _push(m1=[_row("AAA", M(10, 6))], wm=M(10, 6) * 1000, seq=3)
    assert store == []                                     # (non-vacuity: it was skipped)
    assert bls._own_last["1"]["AAA"] == M(10, 6)


def test_U7_control_the_watermark_and_the_proof_advance_as_before(store):
    _push(m1=[_row("AAA", M(10, 5)), _row("AAA", M(10, 6))], wm=M(10, 6) * 1000, seq=3)
    assert bls._own_last["1"]["AAA"] == M(10, 6) and bls._s1["m1_watermark_ms"] == M(10, 6) * 1000
    _push(m1=[_row("AAA", M(10, 5)), _row("AAA", M(10, 6))], wm=M(10, 6) * 1000, seq=4)
    assert bls._own_last["1"]["AAA"] == M(10, 6) and bls._s1["m1_watermark_ms"] == M(10, 6) * 1000


def test_U8_a_refused_minute_is_never_proved_by_a_later_same_row(store, monkeypatch):
    """(re-review of #4948) 10:05 refused by the store's impossible-bar gate, 10:06 stored: the next push reads 10:06
    "same", and must not let it carry the ticker's own proof past the refused 10:05."""
    real = bars_sqlite.put_bars_many

    def refuse_1005(tf, by, rejected_out=None):
        if tf == "1":
            for s, bs in list(by.items()):
                kept = [b for b in bs if not (s == "AAA" and b["t"] == M(10, 5))]
                if len(kept) != len(bs) and rejected_out is not None:
                    rejected_out.add(s)
                by[s] = kept
        return real(tf, by, rejected_out=rejected_out)
    monkeypatch.setattr(bars_sqlite, "put_bars_many", refuse_1005)
    pair = [_row("AAA", M(10, 5)), _row("AAA", M(10, 6))]
    _push(m1=pair, wm=M(10, 6) * 1000, seq=3)
    assert _stored("AAA", M(10, 5)) is None and _stored("AAA", M(10, 6)) is not None   # (non-vacuity)
    assert bls._own_last["1"].get("AAA") is None
    _push(m1=pair, wm=M(10, 6) * 1000, seq=4)
    assert bls._s1["m1_unchanged"] == 1                                                    # 10:06 read "same"
    assert bls._own_last["1"].get("AAA") is None, "the stored 10:06 proved AAA past its refused 10:05"

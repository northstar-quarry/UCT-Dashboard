"""A LIVE PUSH FIRST (2026-12-17; rth_write_budget block of that name). bars-api 10:40-11:04Z: the nightly one-writer
install, the pre-market re-heal and background `_put_bars_bounded` writes took the store write lock back to back and a
live push waited behind several of them (`slow push: 1469ms (write-lock wait 1342ms)`). A `threading.Lock` is not fair:
a writer that releases it and takes it again at once wins it back before the waiting push thread wakes. Each rail below
is that incident's: a bulk writer gives way at the lock while a push is applied (so the push waits at most the one hold
in progress), a member's write never does, the wait is capped and counted, and every named bulk writer runs inside it.
No store is needed for most rails (the real store write lock is enough); prices are synthetic."""
from __future__ import annotations

import statistics
import threading
import time

import pytest

from api.services import bars_fetch
from api.services import bars_live_store as bls
from api.services import bars_sqlite as bs
from api.services import rth_write_budget as rth


@pytest.fixture(autouse=True)
def _clean():
    with rth._yield_lock:
        rth._yield_stats.clear()
    yield
    with bls._lock:
        bls._applying.clear()
    with rth._yield_lock:
        rth._yield_stats.clear()


def _push(key):
    with bls._lock:
        bls._applying.add(key)


def _pushed(key):
    with bls._lock:
        bls._applying.discard(key)


# ── the contention the incident was: a bulk writer's back-to-back holds and a live push ─────────────────────────────

HOLD_S = 0.1
WRITERS = 3


def _contend(bulk: bool, pushes: int = 8) -> list:
    """WRITERS bulk writers take the REAL store write lock back to back (each hold HOLD_S: the incident's holds were
    520-1,800 ms, its pre-market re-heal ran 3 workers beside the install) while `pushes` live pushes each mark themselves
    in flight and take the lock. The pushes' waits (s)."""
    stop = threading.Event()

    def writer(i):
        def loop():
            while not stop.is_set():
                with bs._WRITE_LOCK:
                    time.sleep(HOLD_S)
                sum(range(2000))                         # the next unit's own work
        if bulk:
            with rth.bulk_writes(f"test-bulk-{i}"):
                loop()
        else:
            loop()

    ths = [threading.Thread(target=writer, args=(i,), daemon=True) for i in range(WRITERS)]
    for th in ths:
        th.start()
    time.sleep(0.3)
    waits = []
    try:
        for i in range(pushes):
            time.sleep(0.13)
            _push(("e", i))
            try:
                t0 = time.perf_counter()
                with bs._WRITE_LOCK:
                    waits.append(time.perf_counter() - t0)
                    time.sleep(0.01)                     # the push's own write
            finally:
                _pushed(("e", i))
    finally:
        stop.set()
        for th in ths:
            th.join(5)
    return waits


def test_a_live_push_waits_at_most_the_one_bulk_hold_in_progress():
    """The incident's shape, measured: with the bulk writers giving way (and handing over a lock a push arrived for
    while they queued), a push waits at most the hold already in progress when it arrived, never a chain of them; the
    time given way is counted. (Locally, 500 ms holds: p50 371 ms, worst 382 ms, against 1,372 / 1,373 ms as before,
    the incident's own 1,342 ms.)"""
    waits = _contend(bulk=True)
    assert max(waits) < 1.6 * HOLD_S, [round(w * 1000) for w in waits]
    st = rth.push_yield_stats()
    assert sum(v["yields"] for v in st.values()) >= 1 and sum(v["ms"] for v in st.values()) > 0


def test_the_measure_without_giving_way_is_the_incident():
    """The control (the instrument can fail): the same bulk writers OUTSIDE `bulk_writes` keep the push waiting behind
    a chain of holds, as in the incident."""
    waits = _contend(bulk=False)
    assert statistics.median(waits) > 1.6 * HOLD_S, [round(w * 1000) for w in waits]
    assert rth.push_yield_stats() == {}


def test_a_members_write_never_gives_way(monkeypatch):
    """A thread outside `bulk_writes` (a member's request) takes the lock at once, push or no push, and counts
    nothing."""
    monkeypatch.setattr(bls, "push_in_flight", lambda: True)
    t0 = time.monotonic()
    with bs._WRITE_LOCK:
        pass
    assert time.monotonic() - t0 < 0.05
    assert rth.push_yield_stats() == {}


def test_the_give_way_is_capped_counted_and_logged(monkeypatch, caplog):
    """A push that never ends (a stuck push) holds a bulk writer back PUSH_YIELD_MAX_S at most: then it writes."""
    monkeypatch.setattr(bls, "push_in_flight", lambda: True)
    monkeypatch.setattr(rth, "PUSH_YIELD_MAX_S", 0.2)
    monkeypatch.setattr(rth, "_cap_log", [-rth._CAP_LOG_MIN_S, 0])
    done = []

    def bulk():
        with rth.bulk_writes("stuck"), bs._WRITE_LOCK:
            done.append(time.monotonic())
    t0 = time.monotonic()
    th = threading.Thread(target=bulk, daemon=True)
    with caplog.at_level("WARNING"):
        th.start()
        th.join(3)
    assert done and 0.18 <= done[0] - t0 < 1.5
    st = rth.push_yield_stats()["stuck"]
    assert st["yields"] == 1 and st["capped"] == 1 and st["max_ms"] >= 180
    assert any("[bars-push-first] stuck gave way" in r.getMessage() for r in caplog.records)


def test_the_kill_switch_waits_for_nothing(monkeypatch):
    monkeypatch.setattr(bls, "push_in_flight", lambda: True)
    monkeypatch.setattr(rth, "PUSH_YIELD_MAX_S", 0.0)
    t0 = time.monotonic()
    with rth.bulk_writes("off"), bs._WRITE_LOCK:
        pass
    assert time.monotonic() - t0 < 0.05


def test_bulk_writes_none_pauses_it_and_the_outer_name_counts(monkeypatch):
    monkeypatch.setattr(bls, "push_in_flight", lambda: True)
    with rth.bulk_writes("outer"):
        with rth.bulk_writes("inner"):
            assert rth.bulk_writer() == "outer"
        with rth.bulk_writes(None):
            assert rth.bulk_writer() is None
            t0 = time.monotonic()
            with bs._WRITE_LOCK:
                pass
            assert time.monotonic() - t0 < 0.05
        assert rth.bulk_writer() == "outer"
    assert rth.bulk_writer() is None


def test_push_in_flight_never_takes_the_live_stores_lock():
    """It runs before a bulk writer's acquisition: a writer holding `bls._lock` there must not wait on itself."""
    got = []
    with bls._lock:
        th = threading.Thread(target=lambda: got.append(bls.push_in_flight()), daemon=True)
        th.start()
        th.join(1.0)
    assert got == [False]


# ── every named bulk writer runs inside it ─────────────────────────────────────────────────────────────────────────

def _seen(monkeypatch, mod, name, ret=None, exc=None):
    seen = []

    def rec(*a, **k):
        seen.append(rth.bulk_writer())
        if exc is not None:
            raise exc
        return ret
    monkeypatch.setattr(mod, name, rec)
    return seen


def test_the_one_writer_install_and_its_reread_are_bulk_writers(monkeypatch):
    from api.services import one_writer
    seen = _seen(monkeypatch, one_writer, "_measure", exc=RuntimeError("stop here"))
    assert one_writer.run_install({"build": "b1", "tfs": {}, "windows": []}, get=lambda k: None, mode="dry") is None
    assert seen == ["one-writer"]
    seen = _seen(monkeypatch, one_writer, "reread_mode", ret="0")
    assert one_writer.reread_due() is None and seen == ["one-writer-reread"]


def test_the_pack_reconcile_and_the_basis_reread_are_bulk_writers(monkeypatch):
    from api.services import ffseed_basis_reread, pack_reconcile
    seen = _seen(monkeypatch, pack_reconcile, "mode", ret="0")
    assert pack_reconcile.run() is None and seen == ["pack-reconcile"]
    seen = _seen(monkeypatch, ffseed_basis_reread, "mode", ret="0")
    assert ffseed_basis_reread.run_due() is None and seen == ["basis-reread"]


def test_the_derive_queue_is_a_bulk_writer(monkeypatch):
    seen = _seen(monkeypatch, bars_fetch, "_derive_run")
    monkeypatch.delenv("BARS_DERIVE_HOOK_INLINE", raising=False)
    bars_fetch._derive_queue_reset()
    try:
        bars_fetch._derive_enqueue({"AZO": {1_765_000_000}})
        assert bars_fetch.derive_drain(5)
    finally:
        bars_fetch._derive_queue_reset()
    assert seen == ["derive"]


def _bars(n, t0=1_765_000_000):
    return [{"t": t0 + 60 * i, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(n)]


def _deepfill(monkeypatch, n):
    from unittest.mock import MagicMock
    puts = []

    def put(*a, history_acc=None, **k):
        puts.append((len(a[2]), rth.bulk_writer()))
        return len(a[2])
    monkeypatch.setattr(bars_fetch, "_fetch_intraday", lambda *a, **k: _bars(n))
    monkeypatch.setattr(bars_fetch, "_last_intraday_fetch_was_fallback", lambda: False)
    monkeypatch.setattr(bars_fetch, "_stale_fetch", lambda *a: False)
    monkeypatch.setattr(bars_fetch._sqlite, "get_bars_since", lambda *a: [])
    monkeypatch.setattr(bars_fetch._sqlite, "put_bars", put)
    monkeypatch.setattr(bars_fetch._sqlite, "bump_history_once", lambda acc, **k: 0)
    monkeypatch.setattr(rth, "mark_pending_bump", lambda acc, *a: None)
    monkeypatch.setattr(bars_fetch, "_record_full_cover", lambda *a: None)
    monkeypatch.setattr(bars_fetch.cache, "delete_prefix", MagicMock())
    monkeypatch.setattr(rth.time, "sleep", lambda s: None)
    assert bars_fetch._deepfill_once("ARES", "15", 30000) == n
    return puts


def test_the_deep_fill_slices_in_the_pre_market_and_gives_way(monkeypatch):
    """Outside the session but in market hours (the pre-market: pushes run) the add-only fill goes in slices sized by
    their own hold (`paced_slices`: SLICE_FIRST_ROWS, then at most doubling to the ROW_CHUNK cap), each a bulk write.
    (2026-12-22) Outside market hours too (`slice_writes`); with BARS_WRITE_SLICE_ALL_HOURS=0, one write there."""
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    sliced = [(500, "deepfill"), (1000, "deepfill"), (2000, "deepfill"), (1000, "deepfill")]
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", True)
    assert _deepfill(monkeypatch, 4500) == sliced
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", False)
    assert _deepfill(monkeypatch, 4500) == sliced
    monkeypatch.setattr(rth, "SLICE_ALL_HOURS", False)
    assert _deepfill(monkeypatch, 4500) == [(4500, "deepfill")]


def test_put_bars_bounded_gives_way_for_a_background_caller_only(monkeypatch):
    seen = []
    monkeypatch.setattr(bars_fetch._sqlite, "put_bars", lambda *a, **k: seen.append(rth.bulk_writer()) or len(a[2]))
    bars_fetch._put_bars_bounded("ARES", "5", _bars(3))
    bars_fetch.set_background_caller(True)
    try:
        bars_fetch._put_bars_bounded("ARES", "5", _bars(3))
    finally:
        bars_fetch.set_background_caller(False)
    assert seen == [None, "put_bars_bounded"]

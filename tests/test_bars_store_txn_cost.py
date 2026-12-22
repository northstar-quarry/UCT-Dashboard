"""The store write's own cost, made visible and cut (2026-12-17).

bars-api, derive dry, no bulk contention, write-lock wait 0-1 ms:
    `[bars-write-phases] put_bars_many tf=5 rows=1353 total=3486ms lock=0ms begin=0ms hist=2961ms insert=379ms bump=13ms`
    `[bars-write-phases] put_bars_many tf=5 rows=297  total=5451ms ... hist=2910ms bump=2513ms commit=2ms` (first after boot)
    `[bars-write-lock] held 14,2xxms by bars_cpu_pin._run`
The same put_bars_many on a local store of the same shape: hist=9ms insert=2ms bump=3ms. So:
  * the lines now say what the thread did with the time (cpu / runq / off / read), not only how long;
  * the clock's one-time seed (two scans of series_meta) is read before the lock, not inside the first write;
  * a write of many series reads its pages in parallel BEFORE the lock (they were read one at a time inside it);
  * the meta flusher (the `bars_cpu_pin._run` holder) is named, and writes in bounded slices that a push can pass.
All data synthetic.
"""
from __future__ import annotations

import inspect
import logging
import re
import threading
import time

import pytest

from api.services import bars_api_roles as roles
from api.services import bars_live_store as bls
from api.services import bars_sqlite as bs


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    bs.bump_db_epoch()
    bs.init_db()
    bs.reset_meta_state_for_tests()
    yield tmp_path
    bs.reset_meta_state_for_tests()
    bs.bump_db_epoch()


def _bars(n_tickers: int, t0: int = 1_800_000_000, k: int = 3) -> dict:
    return {f"T{i:03d}": [{"t": t0 + 300 * j, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5, "v": 100} for j in range(k)]
            for i in range(n_tickers)}


# ── the split: what the thread did with the time ─────────────────────────────────────────────────────────────────

def test_the_split_names_cpu_the_run_queue_the_rest_and_the_storage_reads():
    split = roles.usage_split((1.000, 2.000, 4096), 1.0, (1.050, 2.500, 4096 + 8192))
    assert split == "cpu=50ms runq=500ms off=450ms read=8KB"


def test_a_platform_without_schedstat_or_io_gives_cpu_and_off_only():
    assert roles.usage_split((1.0, None, None), 0.2, (1.05, None, None)) == "cpu=50ms off=150ms"


def test_thread_usage_reads_this_threads_cpu():
    a = roles.thread_usage()
    end = time.perf_counter() + 0.15
    x = 0
    while time.perf_counter() < end:                    # busy: CPU work on this thread
        x += 1
    b = roles.thread_usage()
    assert len(a) == 3 and 0.05 < b[0] - a[0] < 1.0


def test_a_long_hold_says_what_the_holder_did_with_it(caplog):
    lock = roles.LeaderOnlyLock("store write", watch_ms=20)
    caplog.set_level(logging.WARNING)
    with lock:
        time.sleep(0.06)
    line = next(r.getMessage() for r in caplog.records if "[bars-write-lock] held" in r.getMessage())
    assert " (cpu=" in line and " off=" in line
    off = int(line.split(" off=")[1].split("ms")[0])
    assert off >= 40                                    # the sleep: off the CPU, not work


def test_a_slow_push_says_what_its_thread_did_with_the_time(monkeypatch, caplog):
    monkeypatch.setattr(bls, "INGEST_SLOW_S", 0.0)
    readings = iter([(1.0, 3.0, 0), (1.02, 3.5, 4096)])
    monkeypatch.setattr(roles, "thread_usage", lambda: next(readings))
    monkeypatch.setattr(bls, "_ingest", lambda payload: {"accepted": 1})
    caplog.set_level(logging.WARNING)
    bls.ingest({"rows": [[1]], "seq": 3})
    line = next(r.getMessage() for r in caplog.records if "[bars-live] slow push" in r.getMessage())
    assert "seq=3 (cpu=20ms runq=500ms" in line and "read=4KB)" in line


def test_the_phases_line_carries_each_phases_cpu_and_the_holds_split(caplog):
    clock = iter([0.0, 0.010, 1.010, 1.020, 1.030])
    cpu = iter([0.0, 0.0, 0.004, 0.010, 0.011])
    usage = iter([(0.0, 0.0, 0), (0.0, 0.0, 0), (0.011, 0.9, 1 << 20)])
    ph = bs.WritePhases("put_bars_many tf=5 rows=9", clock=lambda: next(clock), cpu_clock=lambda: next(cpu),
                        usage=lambda: next(usage))
    for name in ("lock", "hist", "insert", "commit"):
        ph.mark(name)
    caplog.set_level(logging.WARNING)
    ph.done()
    line = next(r.getMessage() for r in caplog.records if "[bars-write-phases]" in r.getMessage())
    assert "hist=1000ms insert=10ms commit=10ms" in line
    assert "| cpu: hist=4 insert=6 commit=1 |" in line          # the wait for the lock is not a phase of work
    assert line.endswith("| cpu=11ms runq=900ms off=109ms read=1024KB")   # the hold only: 1.020 s


# ── the meta flusher: named, and sliced ──────────────────────────────────────────────────────────────────────────

def test_a_job_that_is_plumbing_all_the_way_down_is_named_by_its_function_and_thread(store, monkeypatch, caplog):
    monkeypatch.setattr(bs._WRITE_LOCK, "_watch_s", 0.000001)
    monkeypatch.setattr(roles, "LOCK_LOG_MIN_INTERVAL_S", 0.0)
    for i in range(3):
        bs.record_verified(f"T{i}", "5", 1000.0 + i)
    caplog.set_level(logging.WARNING)
    t = threading.Thread(target=bs.flush_meta, name="meta-flush-under-test")
    t.start()
    t.join(10)
    held = [r.getMessage() for r in caplog.records if "[bars-write-lock] held" in r.getMessage()]
    assert held and "by bars_sqlite._flush_meta_slice:" in held[0] and "[meta-flush-under-test]" in held[0], held


def test_a_flush_writes_in_slices_each_its_own_hold(store, monkeypatch):
    monkeypatch.setattr(bs, "META_FLUSH_CHUNK", 500)
    for i in range(1200):
        bs.record_verified(f"T{i:04d}", "5", 1000.0 + i)
    takes = []
    real = bs._WRITE_LOCK.acquire

    def counted(*a, **k):
        takes.append(1)
        return real(*a, **k)
    monkeypatch.setattr(bs._WRITE_LOCK, "acquire", counted)
    st0 = bs.meta_flush_stats()
    assert bs.flush_meta() == 1200
    st = bs.meta_flush_stats()
    assert len(takes) == 3 and st["chunks"] == st0["chunks"] + 3 and st["flushes"] == st0["flushes"] + 1
    assert st["pending"] == 0
    assert bs.series_meta("T0000", "5")["verified_through"] == 1000.0
    assert bs.series_meta("T1199", "5")["verified_through"] == 2199.0


def _queue_mixed():
    for i in range(4):
        sym = f"S{i}"
        bs.record_verified(sym, "5", 2000.0 + i)
        bs.record_sealed(sym, "5", 1500.0 + i, 1000.0, 1600.0 + i)
        bs.record_sealed(sym, "5", 1700.0 + i, 1400.0, 1800.0 + i)


def test_a_sliced_flush_lands_exactly_what_one_transaction_did(store, monkeypatch):
    """A series' proof and ALL its seal ops go in one slice, in order (a seal is valid only on the earlier ones)."""
    keys = [(f"S{i}", "5") for i in range(4)]
    monkeypatch.setattr(bs, "META_FLUSH_CHUNK", 10_000)
    _queue_mixed()
    bs.flush_meta()
    bs.reset_meta_state_for_tests()                      # what a restart keeps: the PERSISTED state only
    whole = {k: bs.series_meta(*k) for k in keys}
    with bs._WRITE_LOCK:
        c = bs._conn()
        c.execute("DELETE FROM series_meta")
        c.commit()
        bs._committed(c)
    monkeypatch.setattr(bs, "META_FLUSH_CHUNK", 1)
    _queue_mixed()
    bs.flush_meta()
    bs.reset_meta_state_for_tests()
    sliced = {k: bs.series_meta(*k) for k in keys}
    pick = ("verified_through", "sealed_through", "sealed_checked_at", "unsealed_from")
    assert {k: [v.get(f) for f in pick] for k, v in sliced.items()} == \
        {k: [v.get(f) for f in pick] for k, v in whole.items()}
    # and BOTH ops of every series landed, the second on top of the first, in one flush
    assert [sliced[k]["sealed_through"] for k in keys] == [1700.0 + i for i in range(4)]


def test_a_failing_slice_requeues_itself_and_the_rest_stay_queued(store, monkeypatch):
    monkeypatch.setattr(bs, "META_FLUSH_CHUNK", 2)
    for i in range(6):
        bs.record_verified(f"T{i}", "5", 1000.0 + i)
    calls = []
    real = bs._store_floors

    def flaky(c):
        calls.append(1)
        if len(calls) == 2:
            raise bs.sqlite3.OperationalError("disk I/O error")
        return real(c)
    monkeypatch.setattr(bs, "_store_floors", flaky)
    assert bs.flush_meta() == 2                                       # the first slice landed, the flush stopped
    assert bs.meta_flush_stats()["pending"] == 4
    monkeypatch.setattr(bs, "_store_floors", real)
    assert bs.flush_meta() == 4
    assert all(bs.series_meta(f"T{i}", "5")["verified_through"] == 1000.0 + i for i in range(6))


def test_the_flusher_thread_gives_way_to_a_live_push():
    src = inspect.getsource(bs._ensure_meta_flusher)
    assert '_rth.bulk_writes("meta flush")' in src and "flush_meta()" in src


# ── the clock's seed: read before the lock ───────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("writer", ["put_bars_many", "put_bars", "bump_history_once"])
def test_the_clocks_seed_is_read_before_the_store_write_lock(store, monkeypatch, writer):
    bs.put_bars_many("5", _bars(2))
    seen = []

    def seed():
        seen.append(bs._WRITE_LOCK.locked())
        return 0
    monkeypatch.setattr(bs, "_hlc_seed", seed)
    monkeypatch.setattr(bs, "_hlc_seeded", False)
    if writer == "put_bars_many":
        bs.put_bars_many("5", _bars(2, t0=1_800_000_000 - 30 * 86400))     # held history: a bump
    elif writer == "put_bars":
        bs.put_bars("T000", "5", _bars(1, t0=1_800_000_000 - 30 * 86400)["T000"])
    else:
        bs.bump_history_once({"hist": {("T000", "5"): 1_800_000_000}, "kinds": {}})
    assert seen == [False], seen


def test_the_seed_reads_both_maxima_in_one_pass_and_takes_the_highest(store, monkeypatch):
    with bs._WRITE_LOCK:
        c = bs._conn()
        c.execute("INSERT INTO series_meta(ticker, tf, rev, history_rev) VALUES ('A', '5', 5, 9000000000000)")
        c.execute("INSERT INTO series_meta(ticker, tf, rev, history_rev) VALUES ('B', '5', 8000000000000, 7)")
        c.commit()
        bs._committed(c)
    assert bs._hlc_seed() == 9000000000000


def test_the_leader_primes_the_clock_once_its_install_is_done():
    from api import bars_api_main
    src = inspect.getsource(bars_api_main._start_background_work)
    body = src.split("def _clock_after_install")[1].split("background_thread(_clock_after_install")[0]
    assert body.index("_install.join()") < body.index("bars_sqlite.prime_clock()")


# ── the pages, read in parallel before the lock ──────────────────────────────────────────────────────────────────

def test_a_write_of_many_series_reads_its_pages_in_parallel_before_the_lock(store, monkeypatch):
    bs.put_bars_many("5", _bars(64))
    seen = []

    def slow_slice(tf, tickers, *_newest):
        seen.append((bs._WRITE_LOCK.locked(), threading.get_ident(), len(tickers)))
        time.sleep(0.15)
        return len(tickers)
    monkeypatch.setattr(bs, "_prefetch_slice", slow_slice)
    t0 = time.perf_counter()
    bs.put_bars_many("5", _bars(64, t0=1_800_000_000 + 900, k=1))
    took = time.perf_counter() - t0
    assert seen and all(not locked for locked, _t, _n in seen)        # outside the store write lock
    assert sum(n for _l, _t, n in seen) == 64                        # every series, once
    assert len({t for _l, t, _n in seen}) >= 2                       # at once, on several threads
    assert took < 0.15 * len(seen) * 0.75, (took, len(seen))


def test_the_prefetch_reads_what_the_judgement_reads(store):
    bs.put_bars_many("5", _bars(40))
    # each series' newest key (the PK seek `_history_keys` makes) and its series_meta row (written by the bump)
    assert bs._prefetch_slice("5", [f"T{i:03d}" for i in range(40)]) == 80
    assert not bs._conn().in_transaction


def test_a_failing_prefetch_never_stops_the_write(store, monkeypatch):
    bs.put_bars_many("5", _bars(40))

    def boom(tf, tickers, *_newest):
        raise bs.sqlite3.OperationalError("disk I/O error")
    monkeypatch.setattr(bs, "_prefetch_slice", boom)
    e0 = bs.prefetch_stats()["errors"]
    assert bs.put_bars_many("5", _bars(40, t0=1_800_000_000 + 900, k=1)) == 40
    assert bs.prefetch_stats()["errors"] > e0
    assert bs._series_ends(bs._conn(), "5", ["T039"], newest=True) == {"T039": 1_800_000_900}


def test_few_series_or_the_kill_switch_skip_the_prefetch(store, monkeypatch):
    calls = []
    monkeypatch.setattr(bs, "_prefetch_slice", lambda tf, t, *_n: calls.append(len(t)) or 0)
    bs.put_bars_many("5", _bars(bs.PREFETCH_MIN_SERIES - 1))
    assert calls == []
    monkeypatch.setattr(bs, "PREFETCH_THREADS", 0)
    bs.put_bars_many("5", _bars(100))
    assert calls == []


# ── the pages a split reads: a write that ADDS a key also reads its tail's neighbours ───────────────────────────────

def test_a_write_that_adds_a_key_reads_its_split_neighbours_and_a_replace_does_not(store, monkeypatch):
    bs.put_bars_many("5", _bars(40))                                  # 3 bars a series: newest key t0 + 600
    tickers = [f"T{i:03d}" for i in range(40)]
    replace = {t: 1_800_000_600 for t in tickers}                    # rewrites the stored tail: no new key
    adds = {t: 1_800_000_900 for t in tickers}                       # one key past the stored tail
    assert bs._prefetch_slice("5", tickers, replace) == 80           # tails + series_meta, as before
    n0 = bs.prefetch_stats()["neighbour_series"]
    assert bs._prefetch_slice("5", tickers, adds) == 120             # + one neighbour read per growing series
    assert bs.prefetch_stats()["neighbour_series"] - n0 == 40
    assert bs._prefetch_slice("5", tickers, {**replace, "T007": 1_800_000_900}) == 81
    assert bs._prefetch_slice("5", tickers) == 80                    # no keys given: tails + series_meta only
    monkeypatch.setattr(bs, "PREFETCH_NEIGHBOUR_ROWS", 0)            # the switch
    assert bs._prefetch_slice("5", tickers, adds) == 80
    assert not bs._conn().in_transaction


def test_put_bars_many_hands_the_prefetch_each_series_newest_key(store, monkeypatch):
    bs.put_bars_many("5", _bars(40))
    got = []
    monkeypatch.setattr(bs, "_prefetch_slice", lambda tf, t, *n: got.append((tf, list(t), dict(n[0]) if n else None)) or 0)
    batch = _bars(40, t0=1_800_000_000 + 600, k=2)                     # rewrites t0+600, adds t0+900
    bs.put_bars_many("5", batch)
    assert got and all(n is not None for _tf, _t, n in got)
    newest = {k: v for _tf, _t, n in got for k, v in n.items()}
    assert newest == {t: 1_800_000_900 for t in batch}


def test_the_neighbour_reads_are_primary_key_seeks(store):
    c = bs._conn()
    assert bs.ohlcv_layout(c) == "clustered"
    plan = [r[3] for r in c.execute("EXPLAIN QUERY PLAN " + bs._neighbour_sql(2), ["A", "B", "5", 9, "5", 9])]
    seeks = [p for p in plan if re.match(r"SEARCH (TABLE )?ohlcv USING PRIMARY KEY", p)]
    # back from the tail; past the series: the rest of its ticker, then the tickers after it (2026-12-21: a row-value
    # range `((ticker,tf)>(?,?))` also reads SEARCH here and walks the whole series: tests/test_bars_live_push_cost.py)
    assert [p.split("PRIMARY KEY ")[1] for p in seeks] == ["(ticker=? AND tf=?)", "(ticker=? AND tf>?)",
                                                           "(ticker>?)"], plan
    assert not [p for p in plan if re.match(r"SCAN (TABLE )?ohlcv", p)], plan


# ── what the neighbour read COSTS, not only what its plan is called (2026-12-18) ─────────────────────────────────────
# bars-api's push warm read 337 MB to warm 11 series, which looked like this query scanning. ⛔ CORRECTED 2026-12-21:
# it was. The 12-18 reading ("~4 pages a series, at any position in the key order") was taken on series of 150 rows;
# the row-value range walked the whole series it was for (tests/test_bars_live_push_cost.py rails that by the series'
# own length). The rail below still holds for the REST of the table: a plan line that says SEARCH does not bound the
# work by itself: an ORDER BY the key cannot serve
# (`ORDER BY ts`) still plans `SEARCH ohlcv USING PRIMARY KEY ((ticker,tf)>(?,?))` and then sorts EVERY row after the
# series to keep 128. So the work is railed directly: SQLite's VM steps for one series stay a small fraction of one
# pass over the table, wherever the series sits.

def _layout_store(layout: str):
    import sqlite3
    c = sqlite3.connect(":memory:")
    ddl = bs.ohlcv_ddl()
    if layout == "rowid":
        ddl = ddl.replace(" WITHOUT ROWID", "").replace(", PRIMARY KEY (ticker, tf, ts)", "")
    c.execute(ddl)
    assert bs.ohlcv_layout(c) == layout
    for idx in bs.expected_index_ddl(c).values():
        c.execute(idx)
    rows = [(f"N{i:03d}", tf, 1_700_000_000 + k * 60, 1.0, 1.0, 1.0, 1.0, 1)
            for k in range(150) for i in range(200) for tf in ("1", "5", "D")]   # interleaved, as live writes land
    c.executemany("INSERT INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", rows)
    return c


def _vm_steps(c, sql: str, params) -> tuple:
    n = [0]

    def tick():
        n[0] += 1
        return 0
    c.set_progress_handler(tick, 10)
    try:
        out = c.execute(sql, params).fetchall()
    finally:
        c.set_progress_handler(None, 0)
    return n[0], out


@pytest.mark.parametrize("layout", ["clustered", "rowid"])
def test_the_neighbour_read_costs_its_limit_not_the_rest_of_the_table(layout, monkeypatch):
    c = _layout_store(layout)
    scan, _ = _vm_steps(c, "SELECT sum(v) FROM ohlcv", [])
    lim = 64
    for t in ("N000", "N001", "N100", "N198"):                       # the front of the key order costs the same
        for tf in ("1", "5", "D"):
            steps, got = _vm_steps(c, bs._neighbour_sql(1), [t, tf, lim, tf, lim])
            assert steps * 20 < scan, (layout, t, tf, steps, scan)    # < 5% of one pass, wherever the series sits
            assert got == [(t, lim, lim)], got


def test_the_neighbour_read_counts_what_it_says():
    """Its answer, on a store small enough to count by hand: the series' newest `rows` keys, and the `rows` keys after
    the series in primary-key order (the next series of the same ticker, then the next ticker's)."""
    import sqlite3
    c = sqlite3.connect(":memory:")
    c.execute(bs.ohlcv_ddl())
    keys = [("A", "1", 1), ("A", "1", 2), ("A", "5", 1), ("A", "5", 2), ("A", "5", 3), ("A", "D", 1),
            ("B", "1", 1), ("B", "5", 1), ("B", "5", 2), ("C", "D", 7)]
    c.executemany("INSERT INTO ohlcv (ticker, tf, ts) VALUES (?,?,?)", keys)

    def ref(t, tf, n):
        mine = [k for k in keys if k[0] == t and k[1] == tf]
        after = sorted(k for k in keys if (k[0], k[1]) > (t, tf))
        return (t, min(n, len(mine)), min(n, len(after)))
    for tf in ("1", "5", "D"):
        for n in (1, 2, 3, 100):
            ts = ["A", "B", "C", "Z"]
            got = c.execute(bs._neighbour_sql(len(ts)), [*ts, tf, n, tf, n]).fetchall()
            assert got == [ref(t, tf, n) for t in ts], (tf, n, got)

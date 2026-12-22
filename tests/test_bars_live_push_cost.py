"""What a live push costs, and the read that made it cost 6-16 s (2026-12-21).

bars-api, the regular session of 2026-12-21: the push at each minute roll took 6-16 s (`[bars-live] slow push: 16211ms
rows=4407 ... off=15381ms`), ~0.6-0.9 s of it CPU. `[bars-write-phases]` over the same hours: `prefetch=3000ms` (the
prefetch's timeout) on every write of >= 1,000 rows (259 of tf=5, 89 of tf=1), then 1.5-4 s inside the store write
lock with nothing read by the push's own thread. A per-thread /proc io reading named the reader: the 8 `bars-prefetch`
threads, in the read "past the series" of `bars_sqlite._neighbour_sql`, taking the volume's whole 70 MB/s. That
statement was one row-value range, `(ticker, tf) > (?, ?)`, which SQLite seeks INCLUSIVELY: it walked the whole series
being written before the first row it wanted.

Pinned here:
  * the neighbour read's work does not grow with the series it is for (VM steps), on both layouts, and it counts the
    same rows the row-value form counted;
  * what a push stores is the same with the row-value form, the new form and no prefetch at all (every table);
  * a write never waits behind a prefetch that already ran out of time;
  * the store write lock keeps each thread's hold, and every push's duration / hold / wait / prefetch wait lands in
    a window that is logged (`[bars-live] push cost ...`).
All data synthetic.
"""
from __future__ import annotations

import logging
import random
import re
import sqlite3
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
    _lagging_done()
    with bs._prefetch_pool_lock:
        del bs._prefetch_lagging[:]                       # test hygiene only: nothing is left for the next test
    bs.reset_meta_state_for_tests()
    bs.bump_db_epoch()


def _lagging_done(timeout: float = 5.0) -> None:
    """Wait until every slice of a timed-out prefetch has finished. ⛔ It only WAITS: forgetting the finished ones is
    the product's job (`prefetch_write_pages`), and a helper that pruned the list would pass with that removed."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        with bs._prefetch_pool_lock:
            if all(f.done() for f in bs._prefetch_lagging):
                return
        time.sleep(0.01)


def _row_value_form(n: int) -> str:
    """The neighbour read as it shipped on 2026-12-17 (#5337): the reference for WHAT is counted, and the old path of
    the golden test."""
    vals = ",".join("(?)" for _ in range(n))
    return (f"WITH w(t) AS (VALUES {vals}) SELECT w.t, "
            "(SELECT count(*) FROM (SELECT 1 FROM ohlcv WHERE ticker=w.t AND tf=? ORDER BY ts DESC LIMIT ?)), "
            "(SELECT count(*) FROM (SELECT 1 FROM ohlcv WHERE (ticker, tf) > (w.t, ?) ORDER BY ticker, tf, ts LIMIT ?)) "
            "FROM w")


def _layout_conn(layout: str) -> sqlite3.Connection:
    c = sqlite3.connect(":memory:")
    ddl = bs.ohlcv_ddl()
    if layout == "rowid":
        ddl = ddl.replace(" WITHOUT ROWID", "")
    c.execute(ddl)
    assert bs.ohlcv_layout(c) == layout
    for idx in bs.expected_index_ddl(c).values():
        c.execute(idx)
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


# ── the neighbour read: its work is its limit, never the series it is for ────────────────────────────────────────────

def _series_store(layout: str, rows_5m: int) -> sqlite3.Connection:
    """Three tickers, each with a 1m and a 5m series of `rows_5m` bars and a 60m and a D series of 300."""
    c = _layout_conn(layout)
    rows = [(t, tf, 1_700_000_000 + k * 60, 1.0, 1.0, 1.0, 1.0, 1)
            for t in ("AAA", "BBB", "CCC") for tf in ("1", "5", "60", "D")
            for k in range(rows_5m if tf in ("1", "5") else 300)]
    c.executemany("INSERT INTO ohlcv VALUES (?,?,?,?,?,?,?,?)", rows)
    return c


@pytest.mark.parametrize("layout", ["clustered", "rowid"])
def test_the_neighbour_read_does_not_walk_the_series_it_is_for(layout):
    """⛔ The fixture that can tell: the SAME read against a series of 300 rows and one of 20,000. The row-value form
    took 100 times the steps for the long one (it stepped over every row of the series); a seek that starts past the
    series takes the same steps for both."""
    short, long_ = _series_store(layout, 300), _series_store(layout, 20_000)
    lim = 128
    for t, tf in (("AAA", "5"), ("BBB", "1"), ("CCC", "5")):
        params = [t, tf, lim, tf, lim]
        s_short, got_short = _vm_steps(short, bs._neighbour_sql(1), params)
        s_long, got_long = _vm_steps(long_, bs._neighbour_sql(1), params)
        assert got_short == got_long == [(t, lim, lim)]
        assert s_long <= s_short * 1.25 + 20, (layout, t, tf, s_short, s_long)
        # the instrument can tell: the row-value form walks the series, so its steps follow the series' length
        r_short, _ = _vm_steps(short, _row_value_form(1), params)
        r_long, _ = _vm_steps(long_, _row_value_form(1), params)
        assert r_long > r_short * 10, (layout, t, tf, r_short, r_long)
        assert s_long * 10 < r_long, (layout, t, tf, s_long, r_long)


@pytest.mark.parametrize("layout", ["clustered", "rowid"])
def test_the_neighbour_read_counts_what_the_row_value_form_counted(layout):
    c = _layout_conn(layout)
    rnd = random.Random(20261221)
    tickers = ["0", "A", "AA", "B", "C", "D", "E"]
    for trial in range(120):
        c.execute("DELETE FROM ohlcv")
        keys = {(rnd.choice("ABCD") * rnd.choice((1, 1, 2)), rnd.choice(("1", "15", "5", "60", "D", "W")),
                 rnd.randint(1, 9)) for _ in range(rnd.randint(0, 70))}
        c.executemany("INSERT INTO ohlcv (ticker, tf, ts) VALUES (?,?,?)", sorted(keys))
        for tf in ("0", "1", "5", "D", "W", "Z"):
            for n in (1, 2, 5, 100):
                params = [*tickers, tf, n, tf, n]
                want = c.execute(_row_value_form(len(tickers)), params).fetchall()
                assert c.execute(bs._neighbour_sql(len(tickers)), params).fetchall() == want, (trial, tf, n)


def test_no_statement_of_the_store_ranges_over_a_row_value():
    """A row-value range reads `SEARCH` in the plan and walks from the range's first key: none in the store module."""
    import inspect
    src = inspect.getsource(bs)
    code = "\n".join(line.split("#", 1)[0] for line in src.splitlines() if not line.lstrip().startswith("#"))
    assert not re.search(r"\(\s*ticker\s*,\s*tf\s*(,\s*ts\s*)?\)\s*[<>]", code)
    assert "ticker=w.t AND tf>" in bs._neighbour_sql(1) and "ticker>w.t" in bs._neighbour_sql(1)


# ── what is stored: the same with the old read, the new read, and no prefetch ────────────────────────────────────────

_GOLDEN_TICKERS = [f"G{i:03d}" for i in range(48)]            # >= PREFETCH_MIN_SERIES: the prefetch runs
_T0 = 1_800_000_000


def _row(sym, ts, px, v=100):
    return (sym, ts, px, px + 1.0, px - 1.0, px + 0.5, v)


def _golden_script(nudge: float = 0.0) -> list:
    """[(tf, rows)] a session's pushes in order: seed, a replaced bucket, the roll (a key added to every series), the
    same push again, a mixed push (adds, a rewritten OLD bucket, an impossible bar, a price past the grain), 1m minutes
    and their next minute, a late D rewrite. `nudge` moves ONE price by it (the control run)."""
    seed5 = [_row(s, _T0 + 300 * k, 10.0 + i + k * 0.01) for i, s in enumerate(_GOLDEN_TICKERS) for k in range(150)]
    last = _T0 + 300 * 149
    out = [("5", seed5),
           ("5", [_row(s, last, 20.0 + i, 250) for i, s in enumerate(_GOLDEN_TICKERS)]),
           ("5", [_row(s, last + 300, 21.0 + i) for i, s in enumerate(_GOLDEN_TICKERS)]),
           ("5", [_row(s, last + 300, 21.0 + i) for i, s in enumerate(_GOLDEN_TICKERS)])]
    mixed = [_row(s, last + 600, 22.0 + i) for i, s in enumerate(_GOLDEN_TICKERS[:24])]
    mixed += [_row(s, _T0 + 300 * 20, 99.0) for s in _GOLDEN_TICKERS[24:29]]           # held history rewritten
    mixed.append((_GOLDEN_TICKERS[30], last + 600, 5.0, 4.0, 6.0, 5.0, 10))           # high below low: refused
    mixed.append((_GOLDEN_TICKERS[31], last + 600, 28.836561, 29.5, 28.25, 28.9 + nudge, 77))
    out.append(("5", mixed))
    for m in range(3):
        out.append(("1", [_row(s, last + 600 + 60 * m, 30.0 + i + m * 0.1, 10 + m)
                          for i, s in enumerate(_GOLDEN_TICKERS[:40])]))
    out.append(("1", [_row(s, last + 780, 31.0 + i) for i, s in enumerate(_GOLDEN_TICKERS[:40])]))
    out.append(("D", [_row(s, 20270115, 40.0 + i, 9_000) for i, s in enumerate(_GOLDEN_TICKERS)]))
    out.append(("D", [_row(s, 20270115, 41.0 + i, 9_500) for i, s in enumerate(_GOLDEN_TICKERS[:36])]))
    return out


def _golden_run(path, monkeypatch, mode: str, nudge: float = 0.0) -> tuple:
    """Run the script on a fresh store at `path` through the live store's own write (`bls._write_rows`) and return
    (every table's rows, neighbour reads made). The rev clock counts from a fixed stamp, so two runs are comparable."""
    monkeypatch.setattr(bs, "_DB_PATH", str(path))
    bs.bump_db_epoch()
    bs.init_db()
    bs.reset_meta_state_for_tests()
    bls._reset_for_tests()
    tick = [1_900_000_000_000]

    def now_ms():
        tick[0] += 1
        return tick[0]
    monkeypatch.setattr(bs, "_now_ms", now_ms)
    monkeypatch.setattr(bs, "PREFETCH_THREADS", 0 if mode == "off" else 8)
    if mode == "row_value":
        monkeypatch.setattr(bs, "_neighbour_sql", _row_value_form)
    n0 = bs.prefetch_stats()["neighbour_series"]
    for tf, rows in _golden_script(nudge):
        bls._write_rows(tf, rows)
    _lagging_done()
    neighbours = bs.prefetch_stats()["neighbour_series"] - n0
    c = sqlite3.connect(str(path))
    try:
        tables = [r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
        dump = {t: c.execute(f"SELECT * FROM {t} ORDER BY 1, 2, 3").fetchall() if t in ("ohlcv",)
                else c.execute(f"SELECT * FROM {t}").fetchall() for t in tables}
    finally:
        c.close()
    for t in dump:
        dump[t] = sorted(dump[t], key=repr)
    dump.pop("_migrations", None)                         # applied_at is the wall clock of init_db
    return dump, neighbours


def test_a_push_stores_the_same_rows_with_the_old_read_the_new_read_and_no_prefetch(tmp_path, monkeypatch):
    new, n_new = _golden_run(tmp_path / "new.db", monkeypatch, "new")
    with monkeypatch.context() as m:
        old, n_old = _golden_run(tmp_path / "old.db", m, "row_value")
    with monkeypatch.context() as m:
        off, n_off = _golden_run(tmp_path / "off.db", m, "off")
    # the reads under test ran (the roll and the minutes add a key to every series) and none without the prefetch
    assert n_new == n_old and n_new >= 48 + 40 and n_off == 0, (n_new, n_old, n_off)
    assert set(new) == set(old) == set(off) and {"ohlcv", "series_meta"} <= set(new)
    for table in sorted(new):
        assert new[table] == old[table], table
        assert new[table] == off[table], table
    # not vacuous: the script wrote every kind of row it means to
    assert len(new["ohlcv"]) == 48 * 150 + 48 + 24 + 1 + 40 * 4 + 48     # seed, roll, mixed adds, G031, 1m, D
    meta = {(r[0], r[1]): r for r in new["series_meta"]}
    assert len(meta) == 48 + 40 + 48
    assert meta[("G024", "5")][3] > 0 and meta[("G000", "5")][3] == 0          # history_rev: only the rewritten five
    late = _T0 + 300 * 151
    assert not [r for r in new["ohlcv"] if r[:3] == ("G030", "5", late)]          # the impossible bar: refused
    assert [r[3] for r in new["ohlcv"] if r[:3] == ("G031", "5", late)] == [28.8366]   # stored at the grain
    # the control: the comparison can tell one price moved by one grain step
    with monkeypatch.context() as m:
        moved, _n = _golden_run(tmp_path / "moved.db", m, "new", nudge=0.0001)
    assert moved["ohlcv"] != new["ohlcv"]
    bs.bump_db_epoch()


# ── a write never waits behind a prefetch that already ran out of time ───────────────────────────────────────────────

def _bars(n_tickers: int, t0: int = _T0, k: int = 3) -> dict:
    return {f"T{i:03d}": [{"t": t0 + 300 * j, "o": 10.0, "h": 11.0, "l": 9.0, "c": 10.5, "v": 100} for j in range(k)]
            for i in range(n_tickers)}


def test_a_write_does_not_wait_behind_a_prefetch_that_ran_out_of_time(store, monkeypatch):
    bs.put_bars_many("5", _bars(64))
    gate, calls = threading.Event(), []

    def stuck_slice(tf, tickers, *_newest):
        calls.append(len(tickers))
        gate.wait(10)
        return 0
    monkeypatch.setattr(bs, "_prefetch_slice", stuck_slice)
    monkeypatch.setattr(bs, "PREFETCH_TIMEOUT_S", 1.0)
    tickers = [f"T{i:03d}" for i in range(64)]
    s0 = bs.prefetch_stats()
    try:
        ms = bs.prefetch_write_pages("5", tickers)
        assert ms is not None and ms >= 950                               # the first one waits its timeout out
        made = len(calls)
        assert made >= 1 and bs.prefetch_stats()["timeouts"] == s0["timeouts"] + 1
        t0 = time.perf_counter()
        assert bs.prefetch_write_pages("5", tickers) is None              # its slices still read: no second wait
        assert bs.put_bars_many("5", _bars(64, t0=_T0 + 900, k=1)) == 64  # and the write goes ahead
        assert time.perf_counter() - t0 < 0.9, time.perf_counter() - t0   # (a second wait alone would be 1.0 s)
        assert len(calls) == made                                         # nothing queued behind the stuck slices
        assert bs.prefetch_stats()["skipped_lagging"] == s0["skipped_lagging"] + 2
    finally:
        gate.set()
    _lagging_done()
    assert bs._prefetch_lagging                                           # still listed: only the next write forgets
    assert bs.prefetch_write_pages("5", tickers) is not None              # they finished: the next write prefetches
    assert bs._prefetch_lagging == []
    assert len(calls) > made
    assert bs._series_ends(bs._conn(), "5", ["T063"], newest=True) == {"T063": _T0 + 900}


def test_a_prefetch_that_finishes_in_time_leaves_nothing_behind(store):
    bs.put_bars_many("5", _bars(64))
    s0 = bs.prefetch_stats()
    for _ in range(3):
        assert bs.prefetch_write_pages("5", [f"T{i:03d}" for i in range(64)], {"T001": _T0 + 900}) is not None
    s1 = bs.prefetch_stats()
    assert s1["skipped_lagging"] == s0["skipped_lagging"] and s1["timeouts"] == s0["timeouts"]
    assert bs._prefetch_lagging == []


def test_the_callers_prefetch_wait_is_kept_per_thread(store, monkeypatch):
    bs.put_bars_many("5", _bars(64))

    def slow_slice(tf, tickers, *_newest):
        time.sleep(0.05)
        return 0
    monkeypatch.setattr(bs, "_prefetch_slice", slow_slice)
    a = bs.prefetch_thread_ms()
    ms = bs.prefetch_write_pages("5", [f"T{i:03d}" for i in range(64)])
    assert ms >= 45 and bs.prefetch_thread_ms() - a == pytest.approx(ms)
    seen = []
    t = threading.Thread(target=lambda: seen.append(bs.prefetch_thread_ms()))
    t.start()
    t.join()
    assert seen == [0.0]                                                  # another thread waited for none of it


# ── the hold of the store write lock, per thread ─────────────────────────────────────────────────────────────────────

def test_the_lock_keeps_each_threads_hold():
    lock = roles.LeaderOnlyLock("store write", watch_ms=10_000)
    assert lock.thread_held_s() == 0.0
    with lock:
        time.sleep(0.05)
    first = lock.thread_held_s()
    assert 0.04 <= first < 5.0
    with lock:
        time.sleep(0.03)
    assert lock.thread_held_s() - first >= 0.02                           # cumulative: two readings give a span's hold
    seen = []

    def other():
        with lock:
            pass
        seen.append(lock.thread_held_s())
    t = threading.Thread(target=other)
    t.start()
    t.join()
    assert seen and seen[0] < first                                       # its own hold, not this thread's
    assert roles.LeaderOnlyLock("store write").thread_held_s() == 0.0     # unwatched: nothing recorded, as the wait


# ── the push-cost window ─────────────────────────────────────────────────────────────────────────────────────────────

def test_nearest_rank_percentiles():
    xs = list(range(1, 21))
    assert bls._pctl(xs, 0.5) == 10 and bls._pctl(xs, 0.95) == 19 and bls._pctl(xs, 1.0) == 20
    assert bls._pctl([7], 0.5) == 7 and bls._pctl([7], 0.95) == 7
    assert bls._pctl([3, 1, 2], 0.5) == 2 and bls._pctl([3, 1, 2], 0.95) == 3


def test_the_window_is_logged_by_the_push_that_closes_it(monkeypatch):
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "PUSH_STATS_EVERY_S", 300.0)
    monkeypatch.setattr(bls, "INGEST_SLOW_S", 1.0)
    assert bls.push_cost() is None
    # 19 ordinary pushes 3 s apart, then the minute roll's: 1.3 s, 0.4 s held, 12 ms waited, 80 ms of prefetch
    for i in range(19):
        assert bls._note_push_cost(0.030 + i * 0.001, 0.009, 0.0, 3.0, 230, now=1000.0 + 3 * i) is None
    assert bls._note_push_cost(1.300, 0.400, 0.012, 80.0, 4753, now=1000.0 + 299.0) is None   # 299 s: still open
    line = bls._note_push_cost(0.031, 0.010, 0.0, 4.0, 240, now=1000.0 + 300.0)
    assert line == ("[bars-live] push cost 300s: n=21 push ms p50=39 p95=48 max=1300 | lock ms p50=9 p95=10 max=400 | "
                    "lock wait ms p50=0 p95=0 max=12 | prefetch ms p50=3 p95=4 max=80 | rows max=4753 slow=1")
    last = bls.push_cost()
    assert last["n"] == 21 and last["slow"] == 1 and last["rows_max"] == 4753 and last["seconds"] == 300.0
    assert last["lock_ms"] == {"p50": 9, "p95": 10, "max": 400}
    # the next push opens a new window: nothing of the old one is carried
    assert bls._note_push_cost(0.020, 0.005, 0.0, 1.0, 10, now=1000.0 + 303.0) is None
    line2 = bls._note_push_cost(0.020, 0.005, 0.0, 1.0, 10, now=1000.0 + 603.0)
    assert line2.startswith("[bars-live] push cost 300s: n=2 push ms p50=20 p95=20 max=20 |")
    assert line2.endswith("rows max=10 slow=0")


def test_the_window_keeps_a_bounded_number_of_pushes_and_counts_them_all(monkeypatch):
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "PUSH_STATS_EVERY_S", 300.0)
    monkeypatch.setattr(bls, "PUSH_STATS_MAX", 8)
    for i in range(50):
        assert bls._note_push_cost(0.010, 0.001, 0.0, 0.0, 5, now=10.0 + i) is None
    with bls._push_cost_lock:
        assert all(len(bls._push_cost[k]) == 8 for k in ("push", "lock", "wait", "prefetch"))
    line = bls._note_push_cost(0.010, 0.001, 0.0, 0.0, 5, now=10.0 + 300)
    assert " n=51 " in line


def test_zero_switches_the_window_off(monkeypatch):
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "PUSH_STATS_EVERY_S", 0.0)
    assert bls._note_push_cost(9.0, 9.0, 9.0, 9.0, 9, now=1.0) is None
    assert bls._note_push_cost(9.0, 9.0, 9.0, 9.0, 9, now=1e9) is None
    assert bls.push_cost() is None


def test_a_push_reports_the_hold_and_the_prefetch_wait_inside_it(store, monkeypatch, caplog):
    """Through the real store write lock and the real prefetch reading: the push's own thread held the lock ~60 ms and
    waited ~50 ms for its prefetch, and the window's line says so."""
    bls._reset_for_tests()
    bs.put_bars_many("5", _bars(64))
    monkeypatch.setattr(bls, "PUSH_STATS_EVERY_S", 1e-9)                  # the second push closes the window
    monkeypatch.setattr(bls, "INGEST_SLOW_S", 60.0)

    def slow_slice(tf, tickers, *_newest):
        time.sleep(0.05)
        return 0
    monkeypatch.setattr(bs, "_prefetch_slice", slow_slice)

    def fake_ingest(payload):
        bs.prefetch_write_pages("5", [f"T{i:03d}" for i in range(64)])
        with bs._WRITE_LOCK:
            time.sleep(0.06)
        return {"accepted": 3}
    monkeypatch.setattr(bls, "_ingest", fake_ingest)
    caplog.set_level(logging.INFO, logger=bls._log.name)
    assert bls.ingest({"rows": [[1], [2], [3]], "seq": 1}) == {"accepted": 3}
    bls.ingest({"rows": [[1], [2], [3]], "seq": 2})
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[bars-live] push cost ")]
    assert lines, [r.getMessage() for r in caplog.records]
    m = re.search(r"n=2 push ms p50=(\d+) .* \| lock ms p50=(\d+) p95=\d+ max=\d+ \| lock wait ms p50=(\d+) .*"
                  r"\| prefetch ms p50=(\d+) .* \| rows max=3 slow=0$", lines[-1])
    assert m, lines[-1]
    push, held, wait, prefetch = (int(g) for g in m.groups())
    assert 55 <= held < 5000 and 45 <= prefetch < 5000 and push >= held + prefetch - 5, (push, held, wait, prefetch)
    st = bls.status()
    assert st["push_cost"]["n"] == 2
    assert {"timeouts", "skipped_lagging", "neighbour_series"} <= set(st["write_prefetch"])


def test_a_failing_window_never_fails_a_push(monkeypatch):
    bls._reset_for_tests()
    monkeypatch.setattr(bls, "_ingest", lambda payload: {"accepted": 1})

    def boom(*_a, **_k):
        raise RuntimeError("window")
    monkeypatch.setattr(bls, "_note_push_cost", boom)
    assert bls.ingest({"rows": [[1]], "seq": 1}) == {"accepted": 1}

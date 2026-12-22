"""A long store write commits in slices and lets a waiting writer in between them (2026-12-22).

bars-api production 2026-12-22 (read-only `railway logs`):
  * 05:57-06:16Z (00:57-01:16 ET, a members' cold-ticker run OUTSIDE market hours): the store write lock was held
    120.8 s (100.8 s off the CPU); `_put_bars_bounded_now` held it 49 times for up to 7.3 s in ONE transaction (it sliced
    only in market hours), the live repairs' `_put_budgeted` 18 times for up to 2.7 s (sliced only in the regular
    session), and the member's own tail repair (`_heal_intraday_tail`) waited behind it 170 times;
  * 16:46:08-16:46:36Z: the catch-up push after a restart (`put_bars_many`, one transaction for the whole batch) held it
    28.6 s; requests waited ~30 s.
These rails pin, in NUMBERS (the wait a second writer measures, against a bound), that each long writer yields:
  * `put_bars_many` commits in slices of WHOLE tickers once a transaction has held the lock MANY_SLICE_S;
  * `_put_bars_bounded`, the deep fill and `_put_budgeted` slice at every hour (`rth_write_budget.slice_writes`);
  * between two slices the lock goes to a thread already waiting for it (`LeaderOnlyLock.give_way`);
and each has a CONTROL (its kill switch) where the same second writer waits the whole write. The rows the store ends
with are the ones one transaction leaves. The slow disk is a sleep injected per written row into the write's own
judgement (`_history_keys`, under the lock), so the bound is a property of the slicing, not of this machine.
Synthetic stores only; every price is an invented number.
"""
from __future__ import annotations

import datetime as _dt
import threading
import time
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_api_roles as roles
from api.services import bars_fetch, bars_live_store, bars_sqlite
from api.services import rth_write_budget as rth

ET = ZoneInfo("America/New_York")

#: the injected cost of one written row under the lock (a starved volume: ~0.1 ms a row)
ROW_S = 0.0001
#: what a second writer may wait behind a sliced writer: one slice's hold (MANY_SLICE_S / SLICE_TARGET_S, 0.2-0.25 s)
#: plus the group or slice in progress when the budget ran out, plus thread wake-up on a loaded runner
BOUND_S = 0.8
#: what the CONTROL writer holds the lock in one transaction (20,800 rows x ROW_S ~ 2.1 s); its waiter waits at least
CONTROL_MIN_S = 1.5


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("BARS_RTH_DEFERRED_DB", str(tmp_path / "rth_deferred.db"))
    monkeypatch.setattr(rth, "_start_runner_locked", lambda: None)
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    monkeypatch.setattr(rth, "TEST_MARKET_HOURS", False)            # OUTSIDE market hours: the 01:00 ET case
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    bars_sqlite.reset_meta_state_for_tests()
    yield tmp_path
    bars_sqlite.reset_meta_state_for_tests()
    bars_sqlite.bump_db_epoch()


def _sessions(n, end=_dt.date(2016, 6, 30)):
    out, d = [], end
    while len(out) < n:
        if bars_fetch._is_trading_day_ymd(d):
            out.append(d)
        d -= _dt.timedelta(days=1)
    return out[::-1]


def _day_rows(d, c=10.0):
    t0 = int(_dt.datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET).timestamp())
    return [{"t": t0 + k * 900, "o": 10.0, "h": 10.5, "l": 9.5, "c": c, "v": 7} for k in range(26)]


def _series(n_days, c=10.0):
    return [b for d in _sessions(n_days) for b in _day_rows(d, c)]


def _slow_disk(monkeypatch):
    """Every row a write judges costs ROW_S under the lock (put_bars and put_bars_many both judge each row they write
    in `_history_keys`, inside their transaction)."""
    real = bars_sqlite._history_keys

    def slow(c, tf, written, *a, **k):
        written = list(written)
        time.sleep(len(written) * ROW_S)
        return real(c, tf, written, *a, **k)
    monkeypatch.setattr(bars_sqlite, "_history_keys", slow)


def _second_writer_wait(long_write) -> tuple:
    """Run `long_write` on a thread; once it holds the store write lock, time a one-row `put_bars` of another series
    from here. (the second writer's wait in seconds, the long write's own seconds)."""
    out: dict = {}

    def run():
        t0 = time.perf_counter()
        long_write()
        out["long_s"] = time.perf_counter() - t0
    th = threading.Thread(target=run, daemon=True)
    th.start()
    deadline = time.perf_counter() + 10
    while not bars_sqlite._WRITE_LOCK.locked():
        assert time.perf_counter() < deadline, "the long write never took the lock"
        time.sleep(0.0005)
    time.sleep(0.02)                                     # well inside the long write's first transaction
    t0 = time.perf_counter()
    bars_sqlite.put_bars("ZZZ", "15", _day_rows(_dt.date(2016, 6, 30)))
    waited = time.perf_counter() - t0
    th.join(30)
    assert not th.is_alive()
    return waited, out["long_s"]


def _ohlcv(path) -> list:
    import sqlite3
    c = sqlite3.connect(str(path))
    try:
        return c.execute("SELECT ticker, tf, ts, o, h, l, c, v FROM ohlcv WHERE ticker != 'ZZZ' "
                         "ORDER BY ticker, tf, ts").fetchall()
    finally:
        c.close()


def _batch(n_tickers=40, n_days=20) -> dict:
    days = _sessions(n_days)
    return {f"T{i:03d}": [b for d in days for b in _day_rows(d, 10.0 + i / 100)] for i in range(n_tickers)}


# ── put_bars_many: slices of whole tickers ──────────────────────────────────────────────────────────────────────────

def test_a_long_batch_lets_a_second_writer_in_within_the_bound(store, monkeypatch):
    _slow_disk(monkeypatch)
    batch = _batch()                                     # 40 tickers x 520 rows = 20,800 rows, ~2.1 s of judging
    waited, long_s = _second_writer_wait(lambda: bars_sqlite.put_bars_many("15", batch))
    assert long_s >= CONTROL_MIN_S, long_s                # the fixture is a long write
    assert waited <= BOUND_S, f"the second writer waited {waited:.3f}s behind a {long_s:.3f}s batch"


def test_CONTROL_one_transaction_keeps_the_second_writer_waiting(store, monkeypatch):
    _slow_disk(monkeypatch)
    monkeypatch.setattr(bars_sqlite, "MANY_SLICE_S", 0.0)  # the kill switch: one transaction, as before
    batch = _batch()
    waited, long_s = _second_writer_wait(lambda: bars_sqlite.put_bars_many("15", batch))
    assert waited >= CONTROL_MIN_S, f"control: the second writer waited only {waited:.3f}s (fixture not long?)"


def test_a_sliced_batch_never_splits_a_series_and_leaves_the_rows_one_transaction_leaves(store, tmp_path, monkeypatch):
    batch = _batch(n_tickers=12, n_days=8)               # 12 x 208 rows: several groups of whole tickers
    seen: list = []
    real = bars_sqlite._many_group

    def spy(c, tf, rows, snapped, ph):
        seen.append(sorted({r[0] for r in rows}))
        return real(c, tf, rows, snapped, ph)
    monkeypatch.setattr(bars_sqlite, "_many_group", spy)
    monkeypatch.setattr(bars_sqlite, "MANY_GROUP_ROWS", 300)
    monkeypatch.setattr(bars_sqlite, "MANY_SLICE_S", 1e-9)  # commit after every group
    commits = []
    real_commit = bars_sqlite._committed
    monkeypatch.setattr(bars_sqlite, "_committed", lambda c: commits.append(1) or real_commit(c))
    assert bars_sqlite.put_bars_many("15", batch) == sum(len(v) for v in batch.values())
    sliced = _ohlcv(tmp_path / "bars.db")
    assert len(commits) == len(seen) > 1, (len(commits), len(seen))
    flat = [t for g in seen for t in g]
    assert len(flat) == len(set(flat)) == len(batch), "every ticker in exactly ONE group (one transaction)"
    # the same batch in ONE transaction, on a fresh store
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "one.db"))
    bars_sqlite.bump_db_epoch()
    bars_sqlite.init_db()
    monkeypatch.setattr(bars_sqlite, "MANY_SLICE_S", 0.0)
    commits.clear()
    bars_sqlite.put_bars_many("15", batch)
    assert len(commits) == 1
    assert _ohlcv(tmp_path / "one.db") == sliced


def test_a_slice_rewrite_of_held_history_bumps_each_series_as_one_transaction_does(store, tmp_path, monkeypatch):
    """The judgement per series (history keys, kinds) is the one transaction's: compare series_meta's history fields."""
    batch = _batch(n_tickers=6, n_days=6)
    later = {t: [dict(b, c=b["c"] + 0.5) for b in rows[:30]] for t, rows in batch.items()}   # held rows restated

    def run(path, slice_s):
        monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(path))
        bars_sqlite.bump_db_epoch()
        bars_sqlite.init_db()
        bars_sqlite.reset_meta_state_for_tests()
        monkeypatch.setattr(bars_sqlite, "MANY_SLICE_S", 0.0)
        bars_sqlite.put_bars_many("15", batch)
        monkeypatch.setattr(bars_sqlite, "MANY_GROUP_ROWS", 40)
        monkeypatch.setattr(bars_sqlite, "MANY_SLICE_S", slice_s)
        bars_sqlite.put_bars_many("15", later)
        bars_sqlite.flush_meta()
        import sqlite3
        c = sqlite3.connect(str(path))
        try:
            return (c.execute("SELECT ticker, tf, history_changed_from, history_change_kind FROM series_meta "
                              "ORDER BY ticker, tf").fetchall(), _ohlcv(path))
        finally:
            c.close()
    assert run(tmp_path / "a.db", 1e-9) == run(tmp_path / "b.db", 0.0)


# ── the lock: a waiting thread goes first between two slices ─────────────────────────────────────────────────────────

def test_give_way_hands_the_lock_to_the_thread_already_waiting():
    lock = roles.LeaderOnlyLock("store write")
    order: list = []
    lock.acquire()
    th = threading.Thread(target=lambda: (lock.acquire(), order.append("waiter"), time.sleep(0.02), lock.release()))
    th.start()
    deadline = time.perf_counter() + 5
    while lock.waiters() < 1:
        assert time.perf_counter() < deadline
        time.sleep(0.0005)
    lock.release()
    lock.give_way(1.0)
    lock.acquire()
    order.append("slicer")
    lock.release()
    th.join(5)
    assert order == ["waiter", "slicer"]
    assert lock.waiters() == 0


def test_give_way_costs_nothing_when_nobody_waits():
    lock = roles.LeaderOnlyLock("store write", watch_ms=10_000)
    t0 = time.perf_counter()
    assert lock.give_way(1.0) == 0.0
    assert time.perf_counter() - t0 < 0.05
    assert lock.acquire(blocking=False) and lock.waiters() == 0       # an uncontended take is never counted
    lock.release()


# ── a single series' long write: slices at every hour ───────────────────────────────────────────────────────────────

def test_a_long_bounded_write_slices_outside_market_hours_and_lets_a_writer_in(store, monkeypatch):
    _slow_disk(monkeypatch)
    rows = _series(800)                                  # 20,800 rows of one series, ~2.1 s of judging
    assert not rth.in_market_hours()
    waited, long_s = _second_writer_wait(lambda: bars_fetch._put_bars_bounded("ONE", "15", rows))
    assert long_s >= CONTROL_MIN_S, long_s
    assert waited <= BOUND_S, f"the second writer waited {waited:.3f}s behind a {long_s:.3f}s write"
    assert len(bars_sqlite.get_bars_since("ONE", "15", 0)) == len(rows)


def test_CONTROL_market_hours_only_keeps_one_transaction_outside_them(store, monkeypatch):
    _slow_disk(monkeypatch)
    monkeypatch.setattr(rth, "SLICE_ALL_HOURS", False)   # the kill switch: market hours only, as before
    rows = _series(800)
    waited, long_s = _second_writer_wait(lambda: bars_fetch._put_bars_bounded("ONE", "15", rows))
    assert waited >= CONTROL_MIN_S, f"control: the second writer waited only {waited:.3f}s"


def test_the_sliced_bounded_write_leaves_the_rows_one_write_leaves(store, tmp_path, monkeypatch):
    held = _series(60)
    rows = [dict(b, c=11.0) if i % 7 == 0 else b for i, b in enumerate(_series(90))]    # newer + older + restated

    def run(path, all_hours):
        monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(path))
        bars_sqlite.bump_db_epoch()
        bars_sqlite.init_db()
        monkeypatch.setattr(rth, "SLICE_ALL_HOURS", False)
        bars_fetch._put_bars_bounded("ONE", "15", held[len(held) // 3: 2 * len(held) // 3])
        monkeypatch.setattr(rth, "SLICE_ALL_HOURS", all_hours)
        bars_fetch._put_bars_bounded("ONE", "15", rows)
        return _ohlcv(path)
    assert run(tmp_path / "a.db", True) == run(tmp_path / "b.db", False)


def test_the_live_repair_slices_at_every_hour(store, monkeypatch):
    sizes: list = []
    monkeypatch.setattr(bars_sqlite, "put_bars", lambda t, tf, rows, *a, **k: sizes.append(len(rows)) or len(rows))
    bars_live_store._put_budgeted(bars_sqlite, "REP", "5", _series(40), time.time())     # 1,040 rows
    assert len(sizes) > 1 and sizes[0] == rth.SLICE_FIRST_ROWS and sum(sizes) == 1040, sizes
    sizes.clear()
    monkeypatch.setattr(rth, "SLICE_ALL_HOURS", False)
    bars_live_store._put_budgeted(bars_sqlite, "REP", "5", _series(40), time.time())
    assert sizes == [1040], "control: outside the session, one write as before"

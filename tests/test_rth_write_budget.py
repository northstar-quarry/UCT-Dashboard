"""The session's write budget for bars-api's background writers (2026-11-30: a 23,942-bar deepfill, the R2 merge
and repair catch-up held the store write lock while live pushes and member reads waited, on a volume capped at
3,000 IOPS). In session: big background writes wait for the close (PERSISTED, so a restart never drops one), smaller
ones go in short slices with a rest, the R2 merge holds less and rests more. Outside the session: as before."""
import importlib
import sqlite3
import time
from datetime import datetime
from unittest.mock import MagicMock, patch
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite
from api.services import rth_write_budget as rth

ET = ZoneInfo("America/New_York")
#: What bars_fetch registered at import (a rail below reloads rth and puts it back).
_DEEPFILL_HANDLER = rth._handlers.get("deepfill")


def _et(y, m, d, hh, mm):
    return datetime(y, m, d, hh, mm, tzinfo=ET)


@pytest.mark.parametrize("now,want", [
    (_et(2026, 11, 30, 10, 0), True),        # a Monday, mid-session
    (_et(2026, 11, 30, 9, 24), False),       # before the window
    (_et(2026, 11, 30, 9, 25), True),        # the open's own burst is inside it
    (_et(2026, 11, 30, 16, 4), True),
    (_et(2026, 11, 30, 16, 5), False),       # 5 minutes after the close
    (_et(2026, 11, 28, 11, 0), False),       # a Saturday
    (_et(2026, 11, 26, 11, 0), False),       # Thanksgiving
    (_et(2026, 11, 27, 13, 4), True),        # the early close (13:00) + 5 min
    (_et(2026, 11, 27, 13, 6), False),
])
def test_the_window_is_the_regular_session_on_a_trading_day(now, want):
    assert rth.in_session(now) is want


def test_the_kill_switch_ends_the_session(monkeypatch):
    monkeypatch.setattr(rth, "ENABLED", False)
    assert rth.in_session(_et(2026, 11, 30, 10, 0)) is False


def test_under_pytest_the_session_is_what_the_test_says_never_the_clock(monkeypatch):
    monkeypatch.setattr(rth, "TEST_SESSION", None)
    assert rth.in_session() is False
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    assert rth.in_session() is True


def test_chunks_split_only_in_session(monkeypatch):
    rows = list(range(4500))
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    assert [len(c) for c in rth.chunks(rows)] == [2000, 2000, 500]
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    assert [len(c) for c in rth.chunks(rows)] == [4500]
    assert rth.chunks([]) == []


def test_the_merge_holds_less_and_rests_more_in_session(monkeypatch):
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    assert rth.merge_chunk_budget_s(0.5) == 0.5
    assert rth.merge_rest(0.3, 0.1) == 0.1                      # data_sync's own min(held, cap)
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    assert rth.merge_chunk_budget_s(0.5) == 0.2
    assert rth.merge_rest(0.01, 0.1) == pytest.approx(0.03)     # a quick chunk rests in proportion only (F1)
    assert rth.merge_rest(0.06, 0.1) == 0.25                    # a chunk over 50 ms rests at least 0.25 s
    assert rth.merge_rest(0.2, 0.1) == pytest.approx(0.6)       # three times the hold
    assert rth.merge_rest(2.0, 0.1) == 1.0                      # at most 1 s
    assert rth.merge_rest(0.2, 0.1, rested_s=rth.MERGE_REST_BUDGET_S) == 0.1    # the run's rest budget is spent
    assert rth.merge_rest(0.2, 0.1, rested_s=rth.MERGE_REST_BUDGET_S - 0.05) == pytest.approx(0.05)


@pytest.fixture
def queue(tmp_path, monkeypatch):
    monkeypatch.setenv("BARS_RTH_DEFERRED_DB", str(tmp_path / "rth_deferred.db"))
    monkeypatch.setattr(rth, "_start_runner_locked", lambda: None)     # the rails drive the drain themselves
    monkeypatch.setattr(rth, "_handlers", {})
    return tmp_path / "rth_deferred.db"


def test_a_deferred_job_survives_a_restart_and_drains_after_the_session(queue, monkeypatch):
    assert rth.defer("deepfill", "ARES", "15", 30000) is True
    assert rth.defer("deepfill", "ARES", "15", 1152) is False        # same key: the deeper fill is kept
    # a restart: the module (and every in-memory structure) is fresh; the queue is a file
    fresh = importlib.reload(rth)
    try:
        monkeypatch.setattr(fresh, "_start_runner_locked", lambda: None)
        assert fresh.pending() == 1
        ran = []
        fresh.register("deepfill", lambda t, tf, arg: ran.append((t, tf, arg)))
        monkeypatch.setattr(fresh, "TEST_SESSION", True)
        assert fresh.run_deferred_now() == 0 and ran == []            # never inside the session
        monkeypatch.setattr(fresh, "TEST_SESSION", False)
        assert fresh.run_deferred_now() == 1
        assert ran == [("ARES", "15", 30000)]
        assert fresh.pending() == 0
    finally:
        importlib.reload(rth)
        rth.register("deepfill", _DEEPFILL_HANDLER)


def test_a_failed_deferred_job_stays_queued(queue, monkeypatch):
    rth.defer("deepfill", "NA", "5", 1152)

    def boom(*a):
        raise RuntimeError("provider down")

    rth.register("deepfill", boom)
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    assert rth.run_deferred_now() == 0
    assert rth.pending() == 1


def _bars(n):
    t0 = int(time.time()) - n * 60
    return [{"t": t0 + 60 * i, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1} for i in range(n)]


def _deepfill(n_missing, fold=False):
    def _fold(*a, history_acc=None, **k):     # as the real put_bars: a slice folds its history change in
        if fold and history_acc is not None:
            history_acc.setdefault("hist", {})[("ARES", "15")] = 1
        return len(a[2])

    put = MagicMock(side_effect=_fold)
    with patch.object(bars_fetch, "_fetch_intraday", return_value=_bars(n_missing)), \
         patch.object(bars_fetch, "_is_intraday_stale", return_value=False), \
         patch.object(bars_fetch._sqlite, "get_bars_since", return_value=[]), \
         patch.object(bars_fetch._sqlite, "put_bars", put), \
         patch.object(bars_fetch, "_record_full_cover"), \
         patch.object(bars_fetch.cache, "delete_prefix"):
        n = bars_fetch._deepfill_once("ARES", "15", 30000)
    return n, put


def test_in_session_a_big_deepfill_waits_for_the_close_persisted(queue, monkeypatch):
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    n, put = _deepfill(6000)
    assert n == 0
    put.assert_not_called()
    c = sqlite3.connect(str(queue))
    assert c.execute("SELECT kind, ticker, tf, arg FROM rth_deferred").fetchall() == [("deepfill", "ARES", "15", 30000)]
    c.close()


def test_in_session_a_smaller_deepfill_is_written_in_slices_with_a_rest(queue, monkeypatch):
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    rests = []
    monkeypatch.setattr(rth.time, "sleep", lambda s: rests.append(s))
    n, put = _deepfill(4500)
    assert n == 4500
    # (2026-12-22) each slice sized by its own hold (`paced_slices`): SLICE_FIRST_ROWS, then at most doubling to the cap
    assert [len(c.args[2]) for c in put.call_args_list] == [500, 1000, 2000, 1000]
    assert len(rests) == 3                                    # one rest between two slices
    assert rth.pending() == 0


def test_outside_the_session_a_big_deepfill_is_one_write_as_before(queue, monkeypatch):
    """(2026-12-22) only with BARS_WRITE_SLICE_ALL_HOURS=0: by default it is written in slices at every hour."""
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    n, put = _deepfill(6000)
    assert n == 6000
    assert [len(c.args[2]) for c in put.call_args_list] == [500, 1000, 2000, 2000, 500]
    monkeypatch.setattr(rth, "SLICE_ALL_HOURS", False)
    n, put = _deepfill(6000)
    assert n == 6000
    assert [len(c.args[2]) for c in put.call_args_list] == [6000]


def test_the_registered_deepfill_handler_runs_the_fill(queue, monkeypatch):
    assert _DEEPFILL_HANDLER is not None                       # bars_fetch registers it at import
    rth.register("deepfill", _DEEPFILL_HANDLER)
    calls = []
    monkeypatch.setattr(bars_fetch, "_deepfill_once", lambda *a: calls.append(a) or 0)
    rth.defer("deepfill", "ARES", "15", 30000)
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    assert rth.run_deferred_now() == 1
    assert calls == [("ARES", "15", 30000)]


def test_the_store_caps_its_wal_file_at_64mb(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    try:
        bars_sqlite.init_db()
        assert bars_sqlite._conn().execute("PRAGMA journal_size_limit").fetchone()[0] == 64 << 20
    finally:
        bars_sqlite.bump_db_epoch()


# ── the R2 merge and the repairs, under the budget ─────────────────────────────────────────────────────────────────
def test_in_session_the_merge_rests_between_chunks(tmp_path, monkeypatch):
    from api.services import data_sync
    from tests.test_data_sync_delta_skip_unchanged import _setup
    naps = []
    monkeypatch.setattr(data_sync.time, "sleep", lambda s: naps.append(s))
    monkeypatch.setattr(data_sync, "_MERGE_CHUNK_PAIRS", 1)
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    local, snap = _setup(tmp_path)
    data_sync._merge_ohlcv_from(snap, local_db=local)
    assert len(naps) == 2 and all(0 < s <= 1.0 for s in naps), naps


def test_in_session_a_locked_adoption_pass_still_does_not_rest(tmp_path, monkeypatch):
    from api.services import data_sync
    from tests.test_data_sync_delta_skip_unchanged import _setup
    naps = []
    monkeypatch.setattr(data_sync.time, "sleep", lambda s: naps.append(s))
    monkeypatch.setattr(data_sync, "_MERGE_CHUNK_PAIRS", 1)
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    local, snap = _setup(tmp_path)
    data_sync._merge_ohlcv_from(snap, local_db=local, pairs=[("AAA", "D"), ("BBB", "D"), ("CCC", "D")],
                                deadline=data_sync.time.monotonic() + 60)
    assert naps == [0, 0]


# (2026-12-22) at every hour, each slice sized by its own hold (`paced_slices`); BARS_WRITE_SLICE_ALL_HOURS=0 keeps
# the regular session only (and one write outside it, as before)
@pytest.mark.parametrize("session,all_hours,want", [(True, True, [500, 1000, 2000, 1000]),
                                                   (False, True, [500, 1000, 2000, 1000]),
                                                   (True, False, [500, 1000, 2000, 1000]),
                                                   (False, False, [4500])])
def test_a_repair_writes_in_slices_in_session_and_never_defers(queue, monkeypatch, session, all_hours, want):
    from api.services import bars_live_store as bls
    monkeypatch.setattr(rth, "TEST_SESSION", session)
    monkeypatch.setattr(rth, "SLICE_ALL_HOURS", all_hours)
    monkeypatch.setattr(rth.time, "sleep", lambda s: None)
    sizes, bumps = [], []

    def put(sym, tf, rows, history_acc=None):
        sizes.append(len(rows))
        if history_acc is not None:
            history_acc.setdefault("hist", {})[(sym, tf)] = 1

    fake = type("S", (), {"put_bars": staticmethod(put),
                          "bump_history_once": staticmethod(lambda acc: bumps.append(dict(acc)) or 1)})
    bls._put_budgeted(fake, "NA", "1", _bars(4500), time.time())
    assert sizes == want
    assert len(bumps) == (1 if len(want) > 1 else 0)    # one history bump for a sliced repair, none for one write
    assert rth.pending() == 0


# ── review of #3461 ────────────────────────────────────────────────────────────────────────────────────────────────
def test_f1_one_heavy_pair_does_not_pin_the_merge_at_one_pair_per_chunk(tmp_path, monkeypatch):
    """64 pairs, the first one heavy (0.3 s): the chunk size halves once and grows back, and the run's rests are about
    the heavy chunk's own plus a proportional sliver per quick chunk, not a flat 0.25 s floor per chunk."""
    from api.services import data_sync
    from tests.test_data_sync_delta_skip_unchanged import _db
    local, snap = str(tmp_path / "bars.db"), str(tmp_path / "delta.db")
    _db(local, [])
    _db(snap, [(f"T{i:02d}", "D", 100, 10, 100) for i in range(64)])
    clock = [1000.0]
    naps = []
    monkeypatch.setattr(data_sync.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(data_sync.time, "sleep", lambda s: naps.append(s) or clock.__setitem__(0, clock[0] + s))
    real = data_sync._merge_pair

    def timed(conn, ticker, tf):
        clock[0] += 0.3 if ticker == "T00" else 0.001
        return real(conn, ticker, tf)

    monkeypatch.setattr(data_sync, "_merge_pair", timed)
    monkeypatch.setattr(data_sync, "_MERGE_CHUNK_PAIRS", 8)
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    data_sync._merge_ohlcv_from(snap, local_db=local)
    chunks = len(naps) + 1
    assert chunks <= 10, chunks                # 8 (heavy) -> 4 -> back to 8: ~9 chunks; pinned at 4 it would be 15
    assert naps[0] == pytest.approx(0.921)     # the heavy chunk: 3x its hold
    assert sum(naps[1:]) < 0.5, naps           # quick chunks: proportional, no 0.25 s floor each


def _day(d):
    return {"t": f"2025-10-{d:02d}", "o": 10, "h": 11, "l": 9, "c": 10, "v": 100}


def test_f2_a_sliced_write_makes_one_additive_history_bump(tmp_path, monkeypatch):
    """Three slices filling holes in held history: ONE history bump, `history_changed_since` still the rev a client
    held before the fill, kind "additive", `history_changed_from` the oldest filled key. Per-slice bumps would move
    `since` past that client after the second slice."""
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    try:
        bars_sqlite.init_db()
        days = [d for d in range(1, 31) if datetime(2025, 10, d).weekday() < 5]      # October: no holiday
        keep = [d for i, d in enumerate(days) if i % 2 == 0]
        holes = [d for i, d in enumerate(days) if i % 2 == 1][:6]
        tail = {"t": "2026-11-27", "o": 10, "h": 11, "l": 9, "c": 10, "v": 100}
        bars_sqlite.put_bars("AAA", "D", [_day(d) for d in keep] + [tail], date_tf=True)
        h0 = bars_sqlite.series_meta("AAA", "D")["history_rev"]
        acc = {}
        for part in (holes[0:2], holes[2:4], holes[4:6]):
            bars_sqlite.put_bars("AAA", "D", [_day(d) for d in part], date_tf=True, history_acc=acc)
            assert bars_sqlite.series_meta("AAA", "D")["history_rev"] == h0      # slices never move history
        assert bars_sqlite.bump_history_once(acc) == 1
        assert bars_sqlite.series_meta("AAA", "D")["history_rev"] > h0
        row = bars_sqlite._conn().execute("SELECT history_changed_from, history_changed_since, history_change_kind "
                                          "FROM series_meta WHERE ticker='AAA' AND tf='D'").fetchone()
        assert row[0] == int(f"202510{holes[0]:02d}")
        assert row[1] == h0
        assert row[2] == "additive"
        assert bars_sqlite.bump_history_once(acc) == 0                            # spent: nothing twice
    finally:
        bars_sqlite.bump_db_epoch()


def test_f2_deepfill_uses_one_history_bump_only_when_it_slices(queue, monkeypatch):
    monkeypatch.setattr(rth.time, "sleep", lambda s: None)
    bumps = []
    monkeypatch.setattr(bars_fetch._sqlite, "bump_history_once", lambda acc: bumps.append(dict(acc)) or 1)
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    _, put = _deepfill(4500, fold=True)
    assert all(c.kwargs.get("history_acc") is not None for c in put.call_args_list) and len(bumps) == 1
    bumps.clear()
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    monkeypatch.setattr(rth, "SLICE_ALL_HOURS", False)        # one write (the kill switch outside market hours)
    _, put = _deepfill(4500)
    assert put.call_args_list[0].kwargs.get("history_acc") is None and bumps == []


def test_f3_a_failing_job_backs_off_then_parks_and_is_never_deleted(queue, monkeypatch, caplog):
    import logging
    caplog.set_level(logging.WARNING)
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    calls = []

    def boom(t, tf, arg):
        calls.append(t)
        raise RuntimeError("provider down")

    rth.register("deepfill", boom)
    rth.defer("deepfill", "NA", "5", 1152)
    t = 10_000.0
    rth.run_deferred_now(now=t)                     # try 1 fails
    rth.run_deferred_now(now=t + 10)                # inside the 30 s backoff: not tried
    assert calls == ["NA"]
    t += 31
    rth.run_deferred_now(now=t)                     # try 2
    rth.run_deferred_now(now=t + 200)               # inside 5 min: not tried
    assert len(calls) == 2
    for _ in range(rth.PARK_AFTER - 2):
        t += 3601
        rth.run_deferred_now(now=t)
    assert len(calls) == rth.PARK_AFTER
    assert rth.pending() == 0 and rth.parked() == 1             # parked, kept
    t += 10 * 3600
    rth.run_deferred_now(now=t)
    assert len(calls) == rth.PARK_AFTER                         # never retried once parked
    assert any("PARKED after" in r.getMessage() for r in caplog.records)
    c = sqlite3.connect(str(queue))
    assert c.execute("SELECT attempts, parked FROM rth_deferred").fetchall() == [(rth.PARK_AFTER, 1)]
    c.close()


def test_f1_the_merge_spends_its_rest_budget_once_per_run(tmp_path, monkeypatch):
    """Every chunk heavy: the first rest is cut to what is left of the run's rest budget, every later one falls back to
    data_sync's own min(held, cap): the merge passes what it has rested so far."""
    from api.services import data_sync
    from tests.test_data_sync_delta_skip_unchanged import _db
    local, snap = str(tmp_path / "bars.db"), str(tmp_path / "delta.db")
    _db(local, [])
    _db(snap, [(f"T{i:02d}", "D", 100, 10, 100) for i in range(4)])
    clock = [1000.0]
    naps = []
    monkeypatch.setattr(data_sync.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(data_sync.time, "sleep", lambda s: naps.append(s) or clock.__setitem__(0, clock[0] + s))
    real = data_sync._merge_pair

    def heavy(conn, ticker, tf):
        clock[0] += 0.3
        return real(conn, ticker, tf)

    monkeypatch.setattr(data_sync, "_merge_pair", heavy)
    monkeypatch.setattr(data_sync, "_MERGE_CHUNK_PAIRS", 1)
    monkeypatch.setattr(rth, "MERGE_REST_BUDGET_S", 0.05)
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    data_sync._merge_ohlcv_from(snap, local_db=local)
    assert naps[0] == pytest.approx(0.05)
    assert naps[1:] == [pytest.approx(data_sync._MERGE_YIELD_MAX_S)] * 2


# ── re-review of #3461: N1 (the pending-bump marker) and regrowth in session only ─────────────────────────────────
def test_n1_a_sliced_fill_marks_its_bump_before_the_first_slice_and_clears_it_after(queue, monkeypatch):
    monkeypatch.setattr(rth.time, "sleep", lambda s: None)
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    seen_at_first_put = []

    def put(*a, history_acc=None, **k):
        if not seen_at_first_put:
            seen_at_first_put.append(rth.pending_bumps())
        if history_acc is not None:
            history_acc.setdefault("hist", {})[("ARES", "15")] = 1
        return len(a[2])

    monkeypatch.setattr(bars_fetch._sqlite, "bump_history_once",
                        lambda acc: bars_sqlite._clear_bump_marker(acc) or 1)   # the real clear, a stub bump
    rows = _bars(4500)
    with patch.object(bars_fetch, "_fetch_intraday", return_value=rows), \
         patch.object(bars_fetch, "_is_intraday_stale", return_value=False), \
         patch.object(bars_fetch._sqlite, "get_bars_since", return_value=[]), \
         patch.object(bars_fetch._sqlite, "put_bars", MagicMock(side_effect=put)), \
         patch.object(bars_fetch, "_record_full_cover"), \
         patch.object(bars_fetch.cache, "delete_prefix"):
        bars_fetch._deepfill_once("ARES", "15", 30000)
    assert seen_at_first_put == [[("ARES", "15", rows[0]["t"])]]
    assert rth.pending_bumps() == []
    assert rth.pending() == 0                  # a marker is never counted as a deferred job


def test_n1_a_leftover_marker_is_applied_at_boot_as_a_reset_bump(queue, tmp_path, monkeypatch):
    """A hard kill between the slices and the one bump: the next leader's boot applies what was owed."""
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite.bump_db_epoch()
    try:
        bars_sqlite.init_db()
        days = [d for d in range(1, 31) if datetime(2025, 10, d).weekday() < 5]
        keep = [d for i, d in enumerate(days) if i % 2 == 0]
        holes = [d for i, d in enumerate(days) if i % 2 == 1][:4]
        tail = {"t": "2026-11-27", "o": 10, "h": 11, "l": 9, "c": 10, "v": 100}
        bars_sqlite.put_bars("AAA", "D", [_day(d) for d in keep] + [tail], date_tf=True)
        h0 = bars_sqlite.series_meta("AAA", "D")["history_rev"]
        acc = {}
        frm = int(f"202510{holes[0]:02d}")
        rth.mark_pending_bump(acc, "AAA", "D", frm)
        for part in (holes[0:2], holes[2:4]):
            bars_sqlite.put_bars("AAA", "D", [_day(d) for d in part], date_tf=True, history_acc=acc)
        # ...killed here: no bump_history_once. History has not moved, the marker is on disk.
        assert bars_sqlite.series_meta("AAA", "D")["history_rev"] == h0
        assert rth.pending_bumps() == [("AAA", "D", frm)]
        assert rth.apply_pending_bumps() == 1
        assert bars_sqlite.series_meta("AAA", "D")["history_rev"] > h0
        row = bars_sqlite._conn().execute("SELECT history_changed_from, history_change_kind FROM series_meta "
                                          "WHERE ticker='AAA' AND tf='D'").fetchone()
        assert row[0] == frm and row[1] is None        # the kind is unknown after a kill: a reset, never "additive"
        assert rth.pending_bumps() == []
    finally:
        bars_sqlite.bump_db_epoch()


def test_n1_a_failed_bump_keeps_its_marker(queue, monkeypatch):
    acc = {}
    rth.mark_pending_bump(acc, "AAA", "D", 20251002)
    acc["hist"] = {("AAA", "D"): 20251002}
    monkeypatch.setattr(bars_sqlite, "bump_series_revs", MagicMock(side_effect=RuntimeError("disk")))
    with pytest.raises(RuntimeError):
        bars_sqlite.bump_history_once(acc)
    assert rth.pending_bumps() == [("AAA", "D", 20251002)]


def test_off_session_the_merge_chunk_size_never_regrows(tmp_path, monkeypatch):
    """Re-review: the off-session lock profile is exactly as before (halve on a slow chunk, never grow back)."""
    from api.services import data_sync
    from tests.test_data_sync_delta_skip_unchanged import _db
    local, snap = str(tmp_path / "bars.db"), str(tmp_path / "delta.db")
    _db(local, [])
    _db(snap, [(f"T{i:02d}", "D", 100, 10, 100) for i in range(64)])
    clock = [1000.0]
    naps = []
    monkeypatch.setattr(data_sync.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(data_sync.time, "sleep", lambda s: naps.append(s) or clock.__setitem__(0, clock[0] + s))
    real = data_sync._merge_pair

    def timed(conn, ticker, tf):
        clock[0] += 0.6 if ticker == "T00" else 0.001
        return real(conn, ticker, tf)

    monkeypatch.setattr(data_sync, "_merge_pair", timed)
    monkeypatch.setattr(data_sync, "_MERGE_CHUNK_PAIRS", 8)
    monkeypatch.setattr(rth, "TEST_SESSION", False)
    data_sync._merge_ohlcv_from(snap, local_db=local)
    assert len(naps) + 1 == 1 + 56 // 4          # 8, then 4 for the rest of the run


def test_n1_the_leader_applies_leftover_bumps_at_boot_before_the_drain():
    import inspect
    from api.services import bars_api_roles
    src = inspect.getsource(bars_api_roles)
    i, j = src.find("rth_write_budget.apply_pending_bumps()"), src.find("rth_write_budget.start()")
    assert 0 < i < j


def test_n1_a_sliced_write_that_changed_no_held_history_still_clears_its_marker(queue):
    acc = {}
    rth.mark_pending_bump(acc, "AAA", "5", 1000)
    rth.mark_pending_bump(acc, "AAA", "5", 900)          # a second mark keeps the OLDER key
    rth.mark_pending_bump(acc, "AAA", "5", 1200)
    assert rth.pending_bumps() == [("AAA", "5", 900)]
    assert bars_sqlite.bump_history_once(acc) == 0      # no held history moved: no bump, and no leftover marker
    assert rth.pending_bumps() == []


def test_n1_a_sliced_repair_marks_before_its_first_slice(queue, monkeypatch):
    from api.services import bars_live_store as bls
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    monkeypatch.setattr(rth.time, "sleep", lambda s: None)
    seen = []

    def put(sym, tf, rows, history_acc=None):
        if not seen:
            seen.append(rth.pending_bumps())

    fake = type("S", (), {"put_bars": staticmethod(put),
                          "bump_history_once": staticmethod(lambda acc: bars_sqlite._clear_bump_marker(acc) or 0)})
    rows = _bars(4500)
    bls._put_budgeted(fake, "NA", "1", rows, time.time())
    assert seen == [[("NA", "1", rows[0]["t"])]]
    assert rth.pending_bumps() == []

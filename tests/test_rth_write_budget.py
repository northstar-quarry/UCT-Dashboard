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
    assert rth.merge_rest(0.01, 0.1) == 0.25                    # at least 0.25 s
    assert rth.merge_rest(0.2, 0.1) == pytest.approx(0.6)       # three times the hold
    assert rth.merge_rest(2.0, 0.1) == 1.0                      # at most 1 s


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


def _deepfill(n_missing):
    put = MagicMock()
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
    assert [len(c.args[2]) for c in put.call_args_list] == [2000, 2000, 500]
    assert len(rests) == 3
    assert rth.pending() == 0


def test_outside_the_session_a_big_deepfill_is_one_write_as_before(queue, monkeypatch):
    monkeypatch.setattr(rth, "TEST_SESSION", False)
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
def test_in_session_the_merge_rests_at_least_a_quarter_second_between_chunks(tmp_path, monkeypatch):
    from api.services import data_sync
    from tests.test_data_sync_delta_skip_unchanged import _setup
    naps = []
    monkeypatch.setattr(data_sync.time, "sleep", lambda s: naps.append(s))
    monkeypatch.setattr(data_sync, "_MERGE_CHUNK_PAIRS", 1)
    monkeypatch.setattr(rth, "TEST_SESSION", True)
    local, snap = _setup(tmp_path)
    data_sync._merge_ohlcv_from(snap, local_db=local)
    assert len(naps) == 2 and all(0.25 <= s <= 1.0 for s in naps), naps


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


@pytest.mark.parametrize("session,want", [(True, [2000, 2000, 500]), (False, [4500])])
def test_a_repair_writes_in_slices_in_session_and_never_defers(queue, monkeypatch, session, want):
    from api.services import bars_live_store as bls
    monkeypatch.setattr(rth, "TEST_SESSION", session)
    monkeypatch.setattr(rth.time, "sleep", lambda s: None)
    sizes = []
    fake = type("S", (), {"put_bars": staticmethod(lambda sym, tf, rows: sizes.append(len(rows)))})
    bls._put_budgeted(fake, "NA", "1", _bars(4500), time.time())
    assert sizes == want
    assert rth.pending() == 0

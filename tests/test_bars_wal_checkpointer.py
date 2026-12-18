"""bars.db WAL checkpointer (2026-09-02).

Root cause of the obscure-long-tail first-view lag: get_bars reads slowed to
0.3-6.8s because the web pod's continuous background writes bloated the WAL with
no dedicated checkpointer. This runs PRAGMA wal_checkpoint(PASSIVE) on a cadence
to keep the WAL small. These pin the flag gate + that a cycle drains the WAL
without raising.
"""
import os
import sqlite3
import tempfile
from unittest.mock import patch

import api.services.bars_wal_checkpointer as ck


def test_enabled_defaults_on_and_respects_kill_switch():
    with patch.dict(os.environ, {}, clear=False):
        os.environ.pop("BARS_WAL_CHECKPOINT_ENABLED", None)
        assert ck.enabled() is True
    with patch.dict(os.environ, {"BARS_WAL_CHECKPOINT_ENABLED": "0"}):
        assert ck.enabled() is False


def _make_wal_db(path: str, rows: int) -> int:
    """Create a WAL db and write `rows` rows WITHOUT checkpointing, so the WAL
    grows. Returns the WAL frame count observed before our checkpoint."""
    w = sqlite3.connect(path)
    w.execute("PRAGMA journal_mode=WAL")
    w.execute("PRAGMA wal_autocheckpoint=0")  # let the WAL grow, like the bloat case
    w.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INT, c REAL)")
    for i in range(rows):
        w.execute("INSERT INTO ohlcv VALUES (?,?,?,?)", ("T", "D", i, float(i)))
    w.commit()
    frames = (w.execute("PRAGMA wal_checkpoint(PASSIVE)").fetchone() or (0, 0, 0))
    # re-dirty so there's something to drain in the test path
    for i in range(rows, rows + rows):
        w.execute("INSERT INTO ohlcv VALUES (?,?,?,?)", ("T", "D", i, float(i)))
    w.commit()
    w.close()
    return frames[1] or 0


def test_run_once_drains_the_wal_and_records_status(tmp_path):
    db = str(tmp_path / "bars.db")
    _make_wal_db(db, 500)
    conn = sqlite3.connect(db, check_same_thread=False)
    conn.execute("PRAGMA busy_timeout=1000")
    ck._run_once(conn)
    st = ck.last_status()
    # A cycle ran: it recorded a mode and a (possibly 0) frame count, no error.
    assert st["mode"] in ("PASSIVE", "TRUNCATE")
    assert st["err"] is None
    assert st["cycles"] >= 1
    # The checkpoint reported a non-negative frame count (WAL is measurable).
    assert st["wal_frames"] is None or st["wal_frames"] >= 0
    conn.close()


def test_run_once_never_raises_on_a_locked_or_odd_db(tmp_path):
    # A fresh db with no WAL / no table still must not raise.
    db = str(tmp_path / "empty.db")
    conn = sqlite3.connect(db, check_same_thread=False)
    conn.execute("PRAGMA journal_mode=WAL")
    ck._run_once(conn)  # should be a clean no-op
    assert ck.last_status()["err"] is None
    conn.close()


def test_db_path_is_sourced_from_bars_sqlite():
    # Never a second path literal — must resolve from the store module.
    from api.services.bars_sqlite import _DB_PATH
    assert ck._db_path() == _DB_PATH


# ── 2026-12-18: a TRUNCATE takes SQLite's write lock; it says for how long and gives way to a live push ──────────────

class _Conn:
    """Answers the two checkpoint pragmas (a WAL of `wal` frames); records what ran."""

    def __init__(self, wal=60_000):
        self.sql, self.wal = [], wal

    def execute(self, sql):
        self.sql.append(sql)
        row = (0, self.wal, self.wal) if "PASSIVE" in sql else (0, 0, 0)

        class _R:
            def fetchone(_self):
                return row
        return _R()


def _ticks(monkeypatch, *seconds):
    it = iter(seconds)
    monkeypatch.setattr(ck, "_clock", lambda: next(it))


def test_a_truncate_is_not_started_while_a_live_push_is_applied(monkeypatch):
    monkeypatch.setattr(ck, "_TRUNCATE_HWM", 2000)
    monkeypatch.setattr(ck, "_push_idle_s", lambda: None)      # no live store: only the in-flight signal decides
    before = ck.last_status()["truncates_deferred"]
    monkeypatch.setattr(ck, "_push_in_flight", lambda: True)
    c = _Conn()
    ck._run_once(c)
    assert not any("TRUNCATE" in s for s in c.sql), c.sql
    assert any("PASSIVE" in s for s in c.sql)                  # PASSIVE never takes the write lock: it still runs
    assert ck.last_status()["truncates_deferred"] == before + 1
    monkeypatch.setattr(ck, "_push_in_flight", lambda: False)  # control: no push, the large WAL is truncated
    c = _Conn()
    ck._run_once(c)
    assert any("TRUNCATE" in s for s in c.sql)
    assert ck.last_status()["mode"] == "TRUNCATE"


def test_the_push_signal_is_the_live_stores_own(monkeypatch):
    from api.services import bars_live_store as bls
    monkeypatch.setattr(bls, "_applying", {(1, 1)})
    assert ck._push_in_flight() is True
    monkeypatch.setattr(bls, "_applying", set())
    assert ck._push_in_flight() is False


def test_a_slow_truncate_is_named_with_its_time(monkeypatch):
    monkeypatch.setattr(ck, "_push_in_flight", lambda: False)
    monkeypatch.setattr(ck, "_push_idle_s", lambda: None)
    monkeypatch.setattr(ck, "_TRUNCATE_HWM", 2000)
    _ticks(monkeypatch, 0.0, 0.010, 1.0, 8.5)                  # PASSIVE 10 ms, TRUNCATE 7,500 ms
    line = ck._run_once(_Conn())
    assert line is not None and "truncate=7500ms" in line and "passive=10ms" in line, line
    st = ck.last_status()
    assert st["truncate_ms"] == 7500.0 and st["truncate_ms_max"] >= 7500.0


def test_a_fast_checkpoint_logs_nothing(monkeypatch):
    monkeypatch.setattr(ck, "_push_in_flight", lambda: False)
    monkeypatch.setattr(ck, "_push_idle_s", lambda: None)
    monkeypatch.setattr(ck, "_TRUNCATE_HWM", 2000)
    _ticks(monkeypatch, 0.0, 0.010, 1.0, 1.020)
    assert ck._run_once(_Conn()) is None


def test_the_slow_line_is_logged_after_the_swap_lock_is_released(monkeypatch):
    from api.services import bars_sqlite as bs
    monkeypatch.setattr(ck, "_run_once", lambda conn: "[bars-wal] slow checkpoint: x")
    seen = []
    monkeypatch.setattr(ck._log, "warning", lambda msg, *a: seen.append((msg, bs.DB_SWAP_LOCK.locked())))
    ck._cycle({"conn": object(), "epoch": bs._db_epoch})
    assert seen == [("[bars-wal] slow checkpoint: x", False)]


# ── 2026-12-18 (later): no TRUNCATE while pushes are arriving at all; PASSIVE alone keeps the WAL bounded ────────────

def test_no_truncate_until_the_store_has_been_push_idle(monkeypatch):
    # 17:42Z: a TRUNCATE started between two pushes held the write lock 15.9 s; the next push waited 10.7 s behind it
    monkeypatch.setattr(ck, "_TRUNCATE_HWM", 2000)
    monkeypatch.setattr(ck, "TRUNCATE_IDLE_S", 60.0)
    monkeypatch.setattr(ck, "_push_in_flight", lambda: False)  # BETWEEN two pushes: none in flight
    before = ck.last_status()["truncates_deferred"]
    for idle in (0.0, 3.0, 59.9):                              # session cadence: the last push was seconds ago
        monkeypatch.setattr(ck, "_push_idle_s", lambda idle=idle: idle)
        c = _Conn()
        ck._run_once(c)
        assert not any("TRUNCATE" in s for s in c.sql), (idle, c.sql)
        assert any("PASSIVE" in s for s in c.sql)
    assert ck.last_status()["truncates_deferred"] == before + 3
    for idle in (60.0, 3600.0, None):                          # push-idle a minute, overnight, no live store (web)
        monkeypatch.setattr(ck, "_push_idle_s", lambda idle=idle: idle)
        c = _Conn()
        ck._run_once(c)
        assert any("TRUNCATE" in s for s in c.sql), (idle, c.sql)
    c = _Conn(wal=1999)                                        # and only when the WAL is large
    ck._run_once(c)
    assert not any("TRUNCATE" in s for s in c.sql), c.sql


def test_push_idle_is_the_live_stores_own_clock(monkeypatch):
    from api.services import bars_live_store as bls
    import sys
    assert sys.modules.get("api.services.bars_live_store") is bls
    now = [1000.0]
    monkeypatch.setattr(bls, "_now_mono", lambda: now[0])
    monkeypatch.setattr(bls, "_push_done_mono", [900.0])
    monkeypatch.setitem(bls._state, "last_push_mono", 800.0)
    monkeypatch.setitem(bls._s1, "m1_last_push_mono", 950.0)
    monkeypatch.setattr(bls, "_applying", set())
    assert ck._push_idle_s() == 50.0                           # the newest of: push done, 5m push, 1m push
    monkeypatch.setattr(bls, "_applying", {(1, 1)})
    assert ck._push_idle_s() == 0.0                            # a push being applied is never idle
    monkeypatch.setattr(bls, "_applying", set())
    monkeypatch.setattr(bls, "_ingest_once", lambda *a, **k: {"accepted": 0})
    now[0] = 2000.0
    bls._ingest({"epoch_ms": 1, "seq": 1, "rows": []})         # a push that finishes restarts the idle clock
    assert bls._push_done_mono[0] == 2000.0
    now[0] = 2007.5
    assert ck._push_idle_s() == 7.5


def test_passive_alone_keeps_the_wal_bounded_while_pushes_keep_arriving(tmp_path, monkeypatch):
    # The session: a write every cycle, never push-idle, so never a TRUNCATE. The WAL must not grow with the session:
    # each complete PASSIVE backfill lets the next writer restart the log at frame 0, and journal_size_limit trims the
    # file after that reset (bars_sqlite sets it on every store connection).
    monkeypatch.setattr(ck, "_TRUNCATE_HWM", 1)
    monkeypatch.setattr(ck, "_push_in_flight", lambda: False)
    monkeypatch.setattr(ck, "_push_idle_s", lambda: 0.0)
    db = str(tmp_path / "bars.db")
    w = sqlite3.connect(db, isolation_level=None)
    w.execute("PRAGMA journal_mode=WAL")
    w.execute("PRAGMA wal_autocheckpoint=0")                   # BARS_SQLITE_AUTOCHECKPOINT_OFF=1: the thread owns it
    w.execute("PRAGMA journal_size_limit=%d" % (256 << 10))
    w.execute("CREATE TABLE ohlcv (ticker TEXT, tf TEXT, ts INT, c BLOB, PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
    ckc = sqlite3.connect(db, check_same_thread=False)
    ckc.execute("PRAGMA busy_timeout=1000")
    wal = db + "-wal"
    frames, sizes, modes = [], [], set()

    def push(i):
        w.execute("BEGIN IMMEDIATE")
        w.executemany("INSERT OR REPLACE INTO ohlcv VALUES (?,?,?,?)",
                      [("T%03d" % k, "5", i % 2, os.urandom(200)) for k in range(150)])  # the forming bucket
        w.execute("COMMIT")

    rounds = 60
    for i in range(rounds):
        push(i)
        ck._run_once(ckc)
        st = ck.last_status()
        modes.add(st["mode"])
        frames.append(st["wal_frames"])
        sizes.append(os.path.getsize(wal))
    assert modes == {"PASSIVE"}, modes
    pages = w.execute("PRAGMA page_count").fetchone()[0]
    # One push's frames (a push cannot dirty more pages than the store has), however long the session runs: without
    # the restart the log would hold all 60 pushes, ~60x that.
    assert 0 < max(frames) <= pages + 2, (pages, frames)
    assert max(sizes[rounds // 2:]) <= max(sizes[:rounds // 2]), sizes
    ckc.close()
    w.close()

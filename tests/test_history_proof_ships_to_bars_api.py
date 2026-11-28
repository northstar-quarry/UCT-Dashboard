"""#3053 review, M2a: the "known complete" proof reaches the tier that SERVES /api/bars-history (bars-api), 2026-11-28.

Members' history is answered by bars-api (the edge sends /api/bars-history there, hedging to web), and its store is the
worker's, shipped through R2: a proof kept in a file on the worker's volume never reached it. The proof is a row of
`history_proof` IN bars.db: the snapshot copies every table, every delta ships the whole table, and the merge adopts the
NEWER proof. Synthetic stores; invented prices.
"""
from __future__ import annotations

import sqlite3
import time

import pytest

from api.services import bars_sqlite as bs
from api.services import data_sync, history_complete


@pytest.fixture
def worker(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    monkeypatch.setattr(data_sync, "_DATA_DIR", str(tmp_path))
    bs.bump_db_epoch()
    bs.reset_meta_state_for_tests()
    bs.init_db()
    yield tmp_path
    bs.reset_meta_state_for_tests()
    bs.bump_db_epoch()


def _use(path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(path))
    bs.bump_db_epoch()
    bs.reset_meta_state_for_tests()


def _rows(path):
    c = sqlite3.connect(path)
    try:
        return {(t, tf): (f, round(a), s) for t, tf, f, a, s in
                c.execute(f"SELECT ticker, tf, first_ts, proven_at, source FROM {history_complete.TABLE}")}
    except sqlite3.OperationalError:
        return None
    finally:
        c.close()


def _ohlcv(path, rows):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE IF NOT EXISTS ohlcv (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, "
              "o REAL, h REAL, l REAL, c REAL, v INTEGER, PRIMARY KEY (ticker, tf, ts))")
    c.executemany("INSERT OR REPLACE INTO ohlcv VALUES (?,?,?,?,?,?,?,?)",
                  [(t, tf, ts, 10.0, 11.0, 9.0, 10.0, 10) for t, tf, ts in rows])
    c.commit()
    c.close()


def test_a_proof_is_a_row_of_bars_db_not_a_side_file(worker):
    history_complete.record("YOUNG", "D", 20240305, source="probe", now=1_800_000_000)
    assert _rows(worker / "bars.db") == {("YOUNG", "D"): (20240305, 1_800_000_000, "probe")}
    assert not list(worker.glob("*.json")), "the proof was written beside the store, not in it"
    bs.bump_db_epoch()                                       # a fresh connection (a restart) still reads it
    assert history_complete.proof("YOUNG", "D") == (20240305, 1_800_000_000.0, "probe")


def test_every_delta_ships_the_whole_proof_table(worker):
    today = int(time.strftime("%Y%m%d"))
    _ohlcv(worker / "bars.db", [("AAA", "D", today)])
    history_complete.record("OLDP", "D", 20200102, source="probe", now=1_700_000_000)   # no bar in the delta window
    history_complete.record("AAA", "W", 20190104, source="daily", now=1_800_000_000)
    out = worker / "delta.db"
    data_sync._export_delta_db(str(out))
    assert _rows(out) == {("OLDP", "D"): (20200102, 1_700_000_000, "probe"),
                          ("AAA", "W"): (20190104, 1_800_000_000, "daily")}


def test_a_delta_from_a_worker_with_no_proofs_still_exports(worker):
    _ohlcv(worker / "bars.db", [("AAA", "D", int(time.strftime("%Y%m%d")))])
    out = worker / "delta.db"
    assert data_sync._export_delta_db(str(out)) == 1
    assert _rows(out) is None


def test_the_serving_tier_adopts_a_shipped_proof_and_keeps_its_newer_one(tmp_path, monkeypatch):
    snap = tmp_path / "delta.db"
    _ohlcv(snap, [("AAA", "D", 20261120)])
    c = sqlite3.connect(snap)
    c.execute(history_complete.DDL)
    c.executemany(f"INSERT INTO {history_complete.TABLE} VALUES (?,?,?,?,?)",
                  [("NEW", "D", 20240305, 1_800_000_000.0, "probe"),     # bars-api has none: adopted
                   ("RE", "D", 20210302, 1_800_000_500.0, "probe"),      # newer than bars-api's: adopted
                   ("KEEP", "M", 20180101, 1_700_000_000.0, "daily")])   # older than bars-api's: kept
    c.commit()
    c.close()
    api = tmp_path / "api.db"
    _use(api, monkeypatch)
    bs.init_db()
    _ohlcv(api, [("AAA", "D", 20261119)])
    history_complete.record("RE", "D", 20210301, source="warm", now=1_800_000_000)
    history_complete.record("KEEP", "M", 20180201, source="warm", now=1_750_000_000)
    data_sync._merge_ohlcv_from(str(snap), local_db=str(api), skip_unchanged=True)
    assert _rows(api) == {("NEW", "D"): (20240305, 1_800_000_000, "probe"),
                          ("RE", "D"): (20210302, 1_800_000_500, "probe"),
                          ("KEEP", "M"): (20180201, 1_750_000_000, "warm")}
    bs.bump_db_epoch()
    assert history_complete.proven_first("NEW", "D", now=1_800_000_100) == 20240305    # served from bars-api's store


def test_a_snapshot_or_delta_without_the_table_changes_nothing(tmp_path, monkeypatch):
    snap = tmp_path / "delta.db"
    _ohlcv(snap, [("AAA", "D", 20261120)])
    api = tmp_path / "api.db"
    _use(api, monkeypatch)
    bs.init_db()
    history_complete.record("HELD", "D", 20220103, now=1_800_000_000)
    data_sync._merge_ohlcv_from(str(snap), local_db=str(api), skip_unchanged=True)
    assert _rows(api) == {("HELD", "D"): (20220103, 1_800_000_000, None)}


def test_the_snapshot_copy_carries_the_proof_table(worker):
    # the base snapshot's bars.db is the online-backup copy of the worker's store (`_make_tarball`)
    history_complete.record("AAA", "D", 20261120, source="probe", now=1_800_000_000)
    bs._drop_local_conn()
    dst = worker / "snap.db"
    data_sync._backup_sqlite_db(str(worker / "bars.db"), str(dst))
    assert _rows(dst) == {("AAA", "D"): (20261120, 1_800_000_000, "probe")}


def test_a_proof_expires_after_its_ttl(worker, monkeypatch):
    monkeypatch.setenv("BARS_HISTORY_PROOF_TTL_DAYS", "30")
    history_complete.record("EXP", "D", 20240305, now=1_800_000_000)
    assert history_complete.proven_first("EXP", "D", now=1_800_000_000 + 29 * 86400) == 20240305
    assert history_complete.proven_first("EXP", "D", now=1_800_000_000 + 31 * 86400) is None

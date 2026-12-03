"""A writer's commit no longer runs SQLite's automatic WAL checkpoint on bars-api, behind a flag (2026-12-01).

#3610's phase lines on bars-api (2026-12-01 19:09-19:11Z): commit=1,360-2,222 ms on EVERY put_bars_many (4.5k-12k rows),
inside the store write lock, every minute. The store already runs `synchronous=NORMAL` in WAL mode, so a commit
does not fsync; what can make one take seconds is SQLite's default `wal_autocheckpoint=1000`: the commit that pushes
the WAL past 1,000 pages checkpoints it right there, copying pages into the 23 GB file and syncing it, while every
other writer waits. bars-api already has a dedicated checkpointer (bars_wal_checkpointer, PASSIVE every 20 s,
TRUNCATE past its high-water mark). With BARS_SQLITE_AUTOCHECKPOINT_OFF=1 a writer connection leaves that work to it
(`wal_autocheckpoint=0`); never while the dedicated checkpointer is disabled.
"""
import sqlite3

import pytest

from api.services import bars_sqlite


@pytest.fixture
def fresh_conn(tmp_path, monkeypatch):
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(tmp_path / "bars.db"))
    bars_sqlite._drop_local_conn()
    yield
    bars_sqlite._drop_local_conn()


def _auto(c: sqlite3.Connection) -> int:
    return int(c.execute("PRAGMA wal_autocheckpoint").fetchone()[0])


def test_unset_the_engine_default_stands(fresh_conn, monkeypatch):
    monkeypatch.delenv("BARS_SQLITE_AUTOCHECKPOINT_OFF", raising=False)
    assert _auto(bars_sqlite._conn()) == 1000


def test_set_with_the_dedicated_checkpointer_on_a_commit_never_checkpoints(fresh_conn, monkeypatch):
    monkeypatch.setenv("BARS_SQLITE_AUTOCHECKPOINT_OFF", "1")
    monkeypatch.setenv("BARS_WAL_CHECKPOINT_ENABLED", "1")
    assert _auto(bars_sqlite._conn()) == 0


def test_set_but_with_the_checkpointer_disabled_the_wal_is_never_left_unchecked(fresh_conn, monkeypatch):
    monkeypatch.setenv("BARS_SQLITE_AUTOCHECKPOINT_OFF", "1")
    monkeypatch.setenv("BARS_WAL_CHECKPOINT_ENABLED", "0")
    assert _auto(bars_sqlite._conn()) == 1000


def test_the_store_is_already_synchronous_normal(fresh_conn):
    """The knob first proposed (synchronous=NORMAL) is already the store's setting: 1 = NORMAL."""
    assert int(bars_sqlite._conn().execute("PRAGMA synchronous").fetchone()[0]) == 1

"""The worker builds each delta in a process of its own (2026-12-23: 8,849 s in process beside the prewarm, ~270 s of
the same reads outside it). The bytes shipped must be the ones the in-process build ships, and no delta is ever lost
to the move."""
import io
import sqlite3
import subprocess
import sys
import tarfile

import pytest

from api.services import bars_sqlite, data_sync, data_sync_delta_child as child

NOW = 1_794_240_000                                          # 2026-11-09 11:00 ET


@pytest.fixture
def store(tmp_path, monkeypatch):
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setattr(data_sync, "_DATA_DIR", str(data))
    monkeypatch.setattr(bars_sqlite, "_DB_PATH", str(data / "bars.db"))
    monkeypatch.setitem(bars_sqlite._mem_floors, bars_sqlite.REV_FLOOR_KEY, 0.0)
    bars_sqlite.bump_db_epoch()
    c = sqlite3.connect(data / "bars.db")
    c.execute(bars_sqlite.ohlcv_ddl())
    c.commit()
    c.close()
    yield data
    bars_sqlite.bump_db_epoch()


def _rows(store, rows):
    c = sqlite3.connect(store / "bars.db")
    c.executemany("INSERT OR REPLACE INTO ohlcv VALUES (?,?,?,1,2,0.5,1.5,100)", rows)
    c.commit()
    c.close()


def _content(blob, tmp_path, name):
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as t:
        assert t.getnames() == ["delta.db"]
        p = tmp_path / name
        p.write_bytes(t.extractfile("delta.db").read())
    c = sqlite3.connect(p)
    out = {t: sorted(c.execute(f"SELECT * FROM {t}").fetchall())
           for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    c.close()
    return out


def test_the_child_ships_what_the_worker_would_have(store, tmp_path, monkeypatch):
    _rows(store, [("AAPL", "5", NOW - 3600), ("AAPL", "D", 20261106), ("MSFT", "1", NOW - 60),
                  ("OLD", "5", NOW - 90 * 86400)])
    # a wholesale-change floor the worker holds only in memory: the shipped history_rev must carry it
    monkeypatch.setitem(bars_sqlite._mem_floors, bars_sqlite.REV_FLOOR_KEY, 1_999_999_999_999.0)
    here = _content(data_sync._make_delta_tarball(now=NOW), tmp_path, "a.db")
    monkeypatch.setattr(data_sync, "_make_delta_tarball", lambda now=None: pytest.fail("built in process"))
    there = _content(data_sync._delta_tarball_in_child(now=NOW), tmp_path, "b.db")
    assert there == here
    assert [r[:3] for r in there["ohlcv"]] == [("AAPL", "5", NOW - 3600), ("AAPL", "D", 20261106),
                                               ("MSFT", "1", NOW - 60)]
    assert {r[2] for r in there[data_sync.SHIP_META_TABLE]} == {1_999_999_999_999}


def test_an_empty_window_ships_nothing(store, monkeypatch):
    _rows(store, [("OLD", "5", NOW - 90 * 86400)])
    monkeypatch.setattr(data_sync, "_make_delta_tarball", lambda now=None: pytest.fail("built in process"))
    assert data_sync._delta_tarball_in_child(now=NOW) is None


@pytest.mark.parametrize("code,falls_back", [(child.EXIT_REFUSED, False), (1, True), (-9, True)])
def test_a_refusal_is_final_and_a_crash_builds_in_process(store, monkeypatch, code, falls_back):
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, code))
    monkeypatch.setattr(data_sync, "_make_delta_tarball", lambda now=None: b"in-process")
    if falls_back:
        assert data_sync._delta_tarball_in_child(now=NOW) == b"in-process"
    else:
        with pytest.raises(data_sync.SnapshotIntegrityError):
            data_sync._delta_tarball_in_child(now=NOW)


def test_a_child_that_cannot_start_builds_in_process(store, monkeypatch):
    monkeypatch.setattr(sys, "executable", str(store / "no-such-python"))
    monkeypatch.setattr(data_sync, "_make_delta_tarball", lambda now=None: b"in-process")
    assert data_sync._delta_tarball_in_child(now=NOW) == b"in-process"


@pytest.mark.parametrize("env,expected", [(None, True), ("1", True), ("0", False)])
def test_the_worker_turns_it_on(monkeypatch, env, expected):
    from api import worker_main
    monkeypatch.setattr(data_sync, "DELTA_IN_CHILD", False)          # off for every other process
    monkeypatch.delenv("DATA_SYNC_DELTA_CHILD", raising=False)
    if env is not None:
        monkeypatch.setenv("DATA_SYNC_DELTA_CHILD", env)
    monkeypatch.setattr(worker_main.threading, "Thread", lambda *a, **k: type("T", (), {"start": lambda s: None})())
    worker_main._start_uploader()
    assert data_sync.DELTA_IN_CHILD is expected


@pytest.mark.parametrize("on", [True, False])
def test_the_upload_takes_the_chosen_path(monkeypatch, on):
    took = []
    monkeypatch.setattr(data_sync, "_client", lambda: object())
    monkeypatch.setattr(data_sync, "_bucket", lambda: "b")
    monkeypatch.setattr(data_sync, "DELTA_IN_CHILD", on)
    monkeypatch.setattr(data_sync, "_delta_tarball_in_child", lambda now=None: took.append("child"))
    monkeypatch.setattr(data_sync, "_make_delta_tarball", lambda now=None: took.append("here"))
    assert data_sync.upload_delta(now=NOW) is None and took == (["child"] if on else ["here"])

"""The screener's value bands survive a restart on disk, keyed on the snapshot fingerprint.

Measured on prod 2026-10-09: the first compute after a boot took 83.5 s while the boot's other
warmers held the CPU, and /api/screener/meta waited behind it.
"""
import importlib
import time

import pytest

from api.services.screener import distribution


def _db(tmp_path, monkeypatch, rows):
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "s.db"))
    from api.services.screener import snapshot_db
    importlib.reload(snapshot_db)
    snapshot_db.init_db()
    snapshot_db.upsert_rows(rows)
    distribution.invalidate()
    return snapshot_db


def _rows(n, built_at=1):
    return [{"ticker": f"T{i:04d}", "snapshot_date": "2026-10-08", "built_at": built_at,
             "price": float(10 + i)} for i in range(n)]


@pytest.fixture(autouse=True)
def _clean():
    distribution.invalidate()
    yield
    distribution.invalidate()


def test_a_restart_reads_the_saved_bands_instead_of_recomputing(tmp_path, monkeypatch):
    _db(tmp_path, monkeypatch, _rows(40))
    first = distribution.distributions()
    assert first["columns"]
    distribution._CACHE.clear()          # a new process: memory empty, disk kept

    def boom(conn):
        raise AssertionError("must not recompute when the disk copy matches")

    monkeypatch.setattr(distribution, "compute", boom)
    assert distribution.distributions() == first


def test_a_new_snapshot_recomputes(tmp_path, monkeypatch):
    monkeypatch.setattr(distribution, "_spawn", lambda fn: fn())
    snap = _db(tmp_path, monkeypatch, _rows(40))
    distribution.distributions()
    distribution._CACHE.clear()
    snap.upsert_rows(_rows(41, built_at=2))   # nightly build: new stamp, new count
    calls = _counted(monkeypatch)
    distribution.distributions()
    assert calls == [1]
    assert distribution.distributions()["basis"]["universe"] == 41 and calls == [1]


def test_invalidate_drops_the_disk_copy(tmp_path, monkeypatch):
    snap = _db(tmp_path, monkeypatch, _rows(40))
    distribution.distributions()
    import os
    path = distribution._disk_path(snap.get_db_path())
    assert os.path.exists(path)
    distribution.invalidate()
    assert not os.path.exists(path)


def test_a_corrupt_disk_copy_is_ignored(tmp_path, monkeypatch):
    snap = _db(tmp_path, monkeypatch, _rows(40))
    with open(distribution._disk_path(snap.get_db_path()), "w", encoding="utf-8") as fh:
        fh.write("{not json")
    assert distribution.distributions()["columns"]


# A build stamps every row as it writes it, so the fingerprint moves with each batch. Measured on prod
# 2026-12-24: every /api/screener/meta during the nightly measured the half-written table again, 10 to 41 s each.

def _counted(monkeypatch):
    calls = []
    real = distribution.compute
    monkeypatch.setattr(distribution, "compute", lambda conn: calls.append(1) or real(conn))
    return calls


@pytest.mark.parametrize("restarted", [False, True], ids=["same process", "after a restart"])
def test_while_a_build_writes_rows_the_last_bands_are_served(tmp_path, monkeypatch, restarted):
    snap = _db(tmp_path, monkeypatch, _rows(140))
    last_night = distribution.distributions()
    calls = _counted(monkeypatch)
    now = int(time.time())
    for batch in range(3):  # three batches land, a request after each
        snap.upsert_rows([{**r, "price": 999.0} for r in _rows(20 * (batch + 1), built_at=now - 2 + batch)])
        if restarted:
            distribution._CACHE.clear()
            distribution._LAST.clear()
        assert distribution.distributions() == last_night
    assert calls == []
    assert distribution._CACHE.get(distribution._fingerprint(snap.connect(), snap.get_db_path())) is None  # never kept as tonight's


def test_the_builds_last_step_measures_the_new_rows_and_everyone_has_them_at_once(tmp_path, monkeypatch):
    snap = _db(tmp_path, monkeypatch, _rows(140))
    distribution.distributions()
    snap.upsert_rows([{**r, "price": r["price"] * 2} for r in _rows(140, built_at=int(time.time()))])
    calls = _counted(monkeypatch)
    tonight = distribution.distributions(fresh=True)
    assert tonight["columns"]["price"]["p50"] == 158.0
    assert distribution.distributions() == tonight
    assert calls == [1]


def test_a_build_that_stopped_is_measured_as_it_is(tmp_path, monkeypatch):
    monkeypatch.setattr(distribution, "_spawn", lambda fn: fn())
    snap = _db(tmp_path, monkeypatch, _rows(140))
    before = distribution.distributions()
    snap.upsert_rows([{**r, "price": r["price"] * 2} for r in _rows(140, built_at=int(time.time()) - distribution.BUILD_QUIET_S - 5)])
    distribution.distributions()
    assert distribution.distributions()["columns"]["price"]["p50"] == before["columns"]["price"]["p50"] * 2


def test_with_nothing_measured_before_a_table_being_written_is_measured(tmp_path, monkeypatch):
    _db(tmp_path, monkeypatch, _rows(140, built_at=int(time.time())))
    assert distribution.distributions()["columns"]["price"]["universe"] == 140

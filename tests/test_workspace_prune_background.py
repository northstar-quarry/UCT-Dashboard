"""2026-12-01: a member's board save never pays for the retention prune, and a slow checked save says where it waited.

Production 05:04Z: a POST /api/auth/preferences took 12.7 s, all of it inside `write_pref_checked`
(`[prefs-slow] ... doc_checked=12660/216`: 12.66 s of wall on 216 ms of CPU). Locally, ~85% of a checked save on a
board near the 2,000-version ceiling was the inline `prune_versions`, holding `_WRITE_LOCK`. The prune now runs on a
background worker (one per process, one pending per member and board), and the save's phases name the lock, the
connection, SQLite's write lock and the transaction."""
from __future__ import annotations

import threading
import time

import pytest

from api.services import save_timing
from api.services import workspace_doc_store as wds

USER = "u-prune-bg"
BOARD = wds.BOARD_CHARTS


@pytest.fixture
def armed(tmp_path, monkeypatch):
    monkeypatch.setattr(wds, "_DB_PATH", str(tmp_path / "workspace_docs.db"))
    monkeypatch.setenv(wds.ENABLED_ENV, "1")
    monkeypatch.delenv(wds.PRUNE_EVERY_ENV, raising=False)
    monkeypatch.setenv(wds.PRUNE_BACKGROUND_ENV, "1")          # the production posture
    monkeypatch.setattr(wds, "_PRUNE_LANE", None)
    return tmp_path


def _save(i):
    h = wds.head(USER, BOARD)
    return wds.write_pref_checked(USER, "charts_workspace_groups", f'["g{i}"]',
                                  base_version=h["version"] if h else 0, prefs_reader=lambda uid: {})


def test_the_prune_never_runs_on_the_saving_thread(armed, monkeypatch):
    ran_on = []
    monkeypatch.setattr(wds, "prune_versions", lambda u, b, now, **kw: ran_on.append(threading.current_thread().name))
    me = threading.current_thread().name
    for i in range(3):
        assert _save(i)["appended"] is True
    end = time.time() + 5
    while time.time() < end and len(ran_on) < 1:
        time.sleep(0.01)
    assert ran_on and me not in ran_on
    assert all(n.startswith("workspace-prune-") for n in ran_on)


def test_a_slow_prune_does_not_slow_the_save(armed, monkeypatch):
    gate = threading.Event()
    monkeypatch.setattr(wds, "prune_versions", lambda *a, **k: gate.wait(5))
    try:
        t = time.perf_counter()
        _save(0)
        _save(1)
        assert time.perf_counter() - t < 2.0                  # the saves did not wait for the (blocked) prune
    finally:
        gate.set()


def test_the_prune_still_keeps_the_bound(armed, monkeypatch):
    import sqlite3
    monkeypatch.setattr(wds, "RETAIN_NEWEST", 2)
    monkeypatch.setattr(wds, "RETAIN_CEILING", 2)
    for i in range(6):
        _save(i)

    def rows():
        con = sqlite3.connect(wds._DB_PATH)
        try:
            return con.execute("SELECT COUNT(*) FROM workspace_doc_versions WHERE user_id=?", (USER,)).fetchone()[0]
        finally:
            con.close()
    # A save made WHILE a prune runs queues no second one (one pending per board): its version goes with the next save's
    # prune. So let the lane finish, make that next save, and only then hold the bound (red on 2026-12-24: 3 rows).
    end = time.time() + 10
    while time.time() < end and wds._PRUNE_LANE.stats()["pending"]:
        time.sleep(0.02)
    assert _save(6)["appended"] is True
    while time.time() < end and rows() > 2:
        time.sleep(0.02)
    assert rows() == 2


def test_inline_when_switched_off(armed, monkeypatch):
    monkeypatch.setenv(wds.PRUNE_BACKGROUND_ENV, "0")
    ran_on = []
    monkeypatch.setattr(wds, "prune_versions", lambda u, b, now, **kw: ran_on.append(threading.current_thread().name))
    _save(0)
    assert ran_on == [threading.current_thread().name]


def test_a_checked_save_names_where_it_waited(armed):
    ph = save_timing.Phases()
    h = wds.head(USER, BOARD)
    wds.write_pref_checked(USER, "charts_workspace_groups", '["x"]', base_version=h["version"] if h else 0,
                           prefs_reader=lambda uid: {}, ph=ph)
    names = [p[0] for p in ph.parts]
    assert names == ["doc_head", "doc_lock", "doc_connect", "doc_begin", "doc_txn"]


def test_production_default_is_the_background(monkeypatch):
    """Production sets nothing: unset means the background worker (only the suite pins it inline)."""
    monkeypatch.delenv(wds.PRUNE_BACKGROUND_ENV, raising=False)
    assert wds._prune_in_background() is True
    for off in ("0", "false", "off"):
        monkeypatch.setenv(wds.PRUNE_BACKGROUND_ENV, off)
        assert wds._prune_in_background() is False

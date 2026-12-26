"""The 7/8 `reconcile_*` purge of flow.db runs ONCE per volume and never on the boot path (Lane V, 2026-12-22).

It ran inline in the web lifespan on every boot. Its `LIKE` count walks the whole `idx_flow_source` index scattered
across the 1.65 GB flow.db; cold, that held the leader (and so every follower, and so the deploy) for up to 65 s:
"[auth] Database ready" -> "community store ready" took 65.0 s at 08:07Z, 32.6 s at 09:50Z (0.1 s on a normal boot),
and /api/health was down 127 s and 67 s. Evidence: the docstring of `api/services/flow_reconcile_purge.py`.

Mutation proof (each goes RED here):
    1. put the inline purge back in the lifespan       -> test_the_lifespan_never_touches_flow_db_itself
    2. start() runs the purge on the calling thread    -> test_start_schedules_and_never_opens_flow_db_inline
    3. run_once ignores the marker                     -> test_a_marker_means_flow_db_is_never_opened
    4. the marker is written before the purge          -> test_a_failed_purge_writes_no_marker
    5. run_once connects to a missing flow.db          -> test_a_missing_flow_db_is_not_created
"""
from __future__ import annotations

import ast
import json
import os
import pathlib
import sqlite3
import threading

import pytest

from api.services import flow_reconcile_purge as frp

MAIN = pathlib.Path(__file__).resolve().parents[1] / "api" / "main.py"


def _lifespan_src() -> str:
    src = MAIN.read_text(encoding="utf-8")
    life = next(n for n in ast.parse(src).body if isinstance(n, ast.AsyncFunctionDef) and n.name == "lifespan")
    return ast.get_source_segment(src, life)


def _make_db(path: pathlib.Path, sources) -> None:
    with sqlite3.connect(path) as c:
        c.execute("CREATE TABLE flow (id INTEGER PRIMARY KEY, source TEXT)")
        c.execute("CREATE INDEX idx_flow_source ON flow(source)")
        c.executemany("INSERT INTO flow (source) VALUES (?)", [(s,) for s in sources])
    c.close()


def _sources(path: pathlib.Path) -> list:
    c = sqlite3.connect(path)
    try:
        return sorted(r[0] for r in c.execute("SELECT source FROM flow"))
    finally:
        c.close()


@pytest.fixture()
def flow_db(tmp_path, monkeypatch):
    p = tmp_path / "flow.db"
    monkeypatch.setenv("FLOW_DB_PATH", str(p))
    return p


def test_the_lifespan_never_touches_flow_db_itself():
    life = _lifespan_src()
    assert "reconcile_%" not in life and "FROM flow WHERE source" not in life, (
        "the reconcile purge is back on the boot path: its LIKE walk held every deploy up to 65 s")
    assert "flow_reconcile_purge" in life and ".start()" in life, "the one-time purge is no longer scheduled at all"


def test_the_boot_records_a_mark_after_the_auth_and_admin_steps():
    """The segment that hid the purge had no mark; the next slow step in it must show up in `[boot]`."""
    life = _lifespan_src()
    assert '_boot_mark("store-inits")' in life
    assert life.index("flow_reconcile_purge") < life.index('_boot_mark("store-inits")') < life.index("tweet_store")


def test_rows_are_purged_once_and_the_marker_ends_it(flow_db):
    _make_db(flow_db, ["massive", "reconcile_bbs", "reconcile_manual", "massive_ws", "RECONCILE_upper"])
    r = frp.run_once()
    # LIKE is case-insensitive, exactly as the boot copy was: the upper-case row goes too.
    assert r == {"ran": True, "found": 3, "purged": 3}
    assert _sources(flow_db) == ["massive", "massive_ws"]
    marker = flow_db.parent / frp.MARKER
    assert json.loads(marker.read_text(encoding="utf-8"))["purged"] == 3
    assert frp.done() and frp.run_once() == {"ran": False, "reason": "done before"}


def test_nothing_to_purge_still_writes_the_marker(flow_db):
    _make_db(flow_db, ["massive"])
    assert frp.run_once() == {"ran": True, "found": 0, "purged": 0}
    assert (flow_db.parent / frp.MARKER).exists()


def test_a_marker_means_flow_db_is_never_opened(flow_db, monkeypatch):
    _make_db(flow_db, ["reconcile_bbs"])
    (flow_db.parent / frp.MARKER).write_text("{}", encoding="utf-8")

    def boom(*a, **k):
        raise AssertionError("flow.db was opened although the marker says the purge ran")

    monkeypatch.setattr(frp.sqlite3, "connect", boom)
    assert frp.run_once() == {"ran": False, "reason": "done before"}
    assert frp.start() is None


def test_a_failed_purge_writes_no_marker(flow_db):
    sqlite3.connect(flow_db).close()          # a flow.db with no `flow` table: the count raises
    with pytest.raises(sqlite3.OperationalError):
        frp.run_once()
    assert not (flow_db.parent / frp.MARKER).exists(), "a failure must leave the purge to the next boot"
    frp._run_logged()                         # the background entry swallows it (non-fatal) and still writes none
    assert not (flow_db.parent / frp.MARKER).exists()


def test_a_missing_flow_db_is_not_created(flow_db):
    assert frp.run_once() == {"ran": False, "reason": "no flow.db"}
    assert not flow_db.exists() and not (flow_db.parent / frp.MARKER).exists()


def test_start_schedules_and_never_opens_flow_db_inline(flow_db, monkeypatch):
    _make_db(flow_db, ["reconcile_bbs"])
    opened = []
    real = sqlite3.connect
    # `frp.sqlite3.connect` IS the process-wide `sqlite3.connect`: a thread another test left running (the real lifespan's
    # `breadth-bars-warm` in test_boot_does_not_wait_on_bars_db) connects to ITS database inside this patch. Only a connect
    # to flow.db counts (review-6508 R4-3).
    want = os.path.normcase(os.path.abspath(str(flow_db)))

    def counting_connect(*a, **k):
        target = a[0] if a else k.get("database")
        if target is not None and os.path.normcase(os.path.abspath(os.fspath(target))) == want:
            opened.append(threading.current_thread().name)
        return real(*a, **k)

    monkeypatch.setattr(frp.sqlite3, "connect", counting_connect)
    t = frp.start(delay_s=60)
    try:
        assert isinstance(t, threading.Timer) and t.daemon and t.name == "flow-reconcile-purge"
        assert opened == [], "start() opened flow.db on the calling (boot) thread"
        assert frp.DELAY_S >= 60, "the one-time purge must wait out the boot window"
    finally:
        t.cancel()
    t2 = frp.start(delay_s=0.01)
    t2.join(10)
    assert opened == ["flow-reconcile-purge"], opened
    assert _sources(flow_db) == [] and frp.done()


def test_the_path_follows_flow_db_path_at_call_time(tmp_path, monkeypatch):
    monkeypatch.setenv("FLOW_DB_PATH", str(tmp_path / "x" / "flow.db"))
    assert frp.flow_db_path() == str(tmp_path / "x" / "flow.db")
    assert frp.marker_path(frp.flow_db_path()) == str(tmp_path / "x" / frp.MARKER)

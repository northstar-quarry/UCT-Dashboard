"""review-6508 R3-1 — the workspace document store's schema is built at boot, once per process, and never fails a
connect on the write lock.

The first ``_connect`` after a deploy used to run ``_SCHEMA`` inline on a serving pod. A schema step that builds
something (``idx_workspace_doc_source`` over production's 274 MB table) holds SQLite's write lock, and every connect
that overlapped it ran the same ``CREATE … IF NOT EXISTS``, waited out the 2 s busy timeout and raised
"database is locked": board saves answered 500, boot reads lost their revision (a sticky 409).
"""
from __future__ import annotations

import ast
import contextlib
import os
import sqlite3
import threading
import time
from pathlib import Path

import pytest

from api.services import workspace_doc_store as wds

MAIN = Path(__file__).resolve().parents[1] / "api" / "main.py"


@pytest.fixture
def store(tmp_path, monkeypatch):
    path = tmp_path / "workspace_docs.db"
    monkeypatch.setattr(wds, "_DB_PATH", str(path))
    monkeypatch.setattr(wds, "_schema_done", set())
    return path


def _tables(path):
    with contextlib.closing(sqlite3.connect(path)) as c:
        return {r[0] for r in c.execute("SELECT name FROM sqlite_master")}


# ── the lifespan ─────────────────────────────────────────────────────────────
def _lifespan():
    tree = ast.parse(MAIN.read_text(encoding="utf-8"))
    return next(n for n in ast.walk(tree) if isinstance(n, ast.AsyncFunctionDef) and n.name == "lifespan")


def _is_call(node, attr):
    return isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == attr


def test_the_lifespan_builds_the_schema_before_the_pod_serves():
    """The call is a statement of the lifespan's own body (not a thread, not a job), guarded by is_enabled(), and
    comes before the leader's ``yield`` — uvicorn serves nothing until the lifespan has yielded."""
    fn = _lifespan()
    top = [s for s in fn.body if any(_is_call(n, "ensure_schema") for n in ast.walk(s))]
    assert len(top) == 1, "the lifespan must call workspace_doc_store.ensure_schema() exactly once, in its own body"
    stmt = top[0]
    assert isinstance(stmt, ast.Try)
    guard = next(n for n in ast.walk(stmt) if isinstance(n, ast.If) and any(_is_call(c, "ensure_schema") for c in ast.walk(n)))
    assert any(_is_call(n, "is_enabled") for n in ast.walk(guard.test)), "only when the store is enabled"
    # nothing defers it: no def/lambda/thread between the lifespan and the call
    for n in ast.walk(stmt):
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            assert not any(_is_call(c, "ensure_schema") for c in ast.walk(n)), "deferred into a function"
    # the lifespan's own yields (not a nested generator's), outside the follower branch: the leader starts serving there
    leader_yields = [s.lineno for s in fn.body if isinstance(s, ast.Expr) and isinstance(s.value, ast.Yield)]
    leader_yields += [n.lineno for s in fn.body if isinstance(s, (ast.If, ast.Try, ast.With)) and "follower" not in ast.unparse(getattr(s, "test", ast.Constant(""))) and s.lineno > stmt.lineno
                      for n in ast.walk(s) if isinstance(n, ast.Yield)]
    assert leader_yields, "found no leader yield in the lifespan"
    assert stmt.lineno < min(leader_yields), "the schema build must come before the pod serves"


def test_a_failing_boot_build_never_stops_the_pod_from_booting():
    """The call's ``try`` catches every Exception and its handler re-raises nothing (it logs)."""
    stmt = next(s for s in _lifespan().body if any(_is_call(n, "ensure_schema") for n in ast.walk(s)))
    assert isinstance(stmt, ast.Try) and stmt.handlers
    h = stmt.handlers[0]
    assert h.type is not None and ast.unparse(h.type) in ("Exception", "BaseException")
    assert not any(isinstance(n, ast.Raise) for n in ast.walk(h)), "the boot handler must not re-raise"
    assert any(_is_call(n, "error") or _is_call(n, "exception") for n in ast.walk(h)), "a failure is logged at ERROR"


def test_after_a_failed_boot_build_the_first_request_builds_it(store, monkeypatch):
    real = wds._SCHEMA
    monkeypatch.setattr(wds, "_SCHEMA", "THIS IS NOT SQL;")
    with pytest.raises(sqlite3.Error):
        wds.ensure_schema()
    monkeypatch.setattr(wds, "_SCHEMA", real)
    with contextlib.closing(wds._connect()):
        pass
    assert "workspace_doc_versions" in _tables(store) and "idx_workspace_doc_source" in _tables(store)


def test_ensure_schema_builds_everything_and_says_how_long(store):
    took = wds.ensure_schema()
    assert isinstance(took, float) and took >= 0
    names = _tables(store)
    assert {"workspace_doc_versions", "idx_workspace_doc_head", "idx_workspace_doc_source"} <= names


# ── once per process ─────────────────────────────────────────────────────────
def test_connect_runs_the_schema_once_per_process_not_on_every_connect(store, monkeypatch):
    wds.ensure_schema()
    # were _SCHEMA run again, this table would appear
    monkeypatch.setattr(wds, "_SCHEMA", wds._SCHEMA + "\nCREATE TABLE IF NOT EXISTS schema_ran_again (x);\n")
    for _ in range(3):
        with contextlib.closing(wds._connect()):
            pass
    assert "schema_ran_again" not in _tables(store)


def test_another_file_or_a_replaced_file_is_schemad_again(store, tmp_path, monkeypatch):
    """Keyed on the file, so tests that switch paths (and a file replaced under one path) still get their schema."""
    wds.ensure_schema()
    other = tmp_path / "other.db"
    monkeypatch.setattr(wds, "_DB_PATH", str(other))
    with contextlib.closing(wds._connect()):
        pass
    assert "workspace_doc_versions" in _tables(other)
    monkeypatch.setattr(wds, "_DB_PATH", str(store))
    # a different file put in place under the same path (it exists alongside the old one: a NEW inode for certain)
    fresh = tmp_path / "fresh.db"
    with contextlib.closing(sqlite3.connect(fresh)) as c:
        c.execute("CREATE TABLE unrelated (x)")
    for suffix in ("-wal", "-shm"):
        p = Path(str(store) + suffix)
        if p.exists():
            p.unlink()
    os.replace(fresh, store)
    with contextlib.closing(wds._connect()):
        pass
    assert "workspace_doc_versions" in _tables(store)


def test_a_connect_that_overlaps_a_held_schema_build_waits_instead_of_failing(store, monkeypatch):
    """The reviewer's lock probe: another process holds the write lock (a build) for longer than the 2 s busy
    timeout while this process connects for the first time. The connect waits and succeeds."""
    wds.ensure_schema()
    monkeypatch.setattr(wds, "_schema_done", set())          # this process has not run the schema yet
    monkeypatch.setattr(wds, "_SCHEMA", wds._SCHEMA + "\nCREATE INDEX IF NOT EXISTS idx_probe ON workspace_doc_versions(source);\n")
    held = threading.Event()

    def builder():
        with contextlib.closing(sqlite3.connect(store, isolation_level=None)) as c:
            c.execute("BEGIN IMMEDIATE")
            held.set()
            time.sleep(2.6)
            c.execute("COMMIT")
    t = threading.Thread(target=builder)
    t.start()
    assert held.wait(5)
    t0 = time.monotonic()
    try:
        with contextlib.closing(wds._connect()):
            pass
    finally:
        t.join()
    assert time.monotonic() - t0 > 2.0                        # it really overlapped the hold
    assert "idx_probe" in _tables(store)

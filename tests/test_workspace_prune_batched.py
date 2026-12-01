"""Review of #3546, N1: the background prune holds no write lock for its scan, and deletes in small batches, so a
member's save arriving mid-prune waits for at most ONE batch.

Before: `prune_versions` took `_WRITE_LOCK` + `BEGIN IMMEDIATE` for its whole scan (head, protected set, floors, up to
PRUNE_SCAN_ROWS rows) and its whole delete, so a save behind it waited the full prune."""
from __future__ import annotations

import json
import sqlite3
import threading
import time

import pytest

from api.services import workspace_doc_store as wds

USER = "u-prune-batched"
BOARD = wds.BOARD_CHARTS
T0 = 1_790_000_000
DAY = 86400


@pytest.fixture
def board(tmp_path, monkeypatch):
    """An armed store holding a 3,000-version board, every version older than the window (so the count and the
    ceiling decide), written straight into the table (3,000 real saves would take a minute)."""
    monkeypatch.setattr(wds, "_DB_PATH", str(tmp_path / "workspace_docs.db"))
    monkeypatch.setenv(wds.ENABLED_ENV, "1")
    monkeypatch.setattr(wds, "_clock", lambda: T0)
    doc = {"schema_version": wds.SCHEMA_VERSION, "board": BOARD,
           "prefs": {"charts_workspace_groups": '["g"]', "charts_workspace_layout": json.dumps({"w": "x" * 9000})}}
    text = wds._canonical(doc)
    with wds._connect() as c:
        c.executemany(
            "INSERT INTO workspace_doc_versions (user_id, board_id, version, schema_version, doc_json, content_sha256,"
            " tombstone, source, restored_from, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            [(USER, BOARD, v, wds.SCHEMA_VERSION, text, wds._sha(text), 0, "write", None, T0 - 60 * DAY)
             for v in range(1, 3001)])
    return tmp_path


def _versions():
    con = sqlite3.connect(wds._DB_PATH)
    try:
        return [r[0] for r in con.execute(
            "SELECT version FROM workspace_doc_versions WHERE user_id=? ORDER BY version", (USER,))]
    finally:
        con.close()


def test_the_prune_keeps_what_it_kept_before(board):
    out = wds.prune_versions(USER, BOARD, T0)
    assert out["pruned"] == list(range(1, wds.PRUNE_MAX_PER_CALL + 1))      # the oldest 100, in batches
    assert _versions()[0] == wds.PRUNE_MAX_PER_CALL + 1 and len(_versions()) == 3000 - wds.PRUNE_MAX_PER_CALL


def test_a_save_arriving_mid_prune_waits_at_most_one_batch(board, monkeypatch):
    """The scan is made slow on purpose (0.6 s); a save arriving during it must not wait for it, and a save arriving
    during the deletes waits at most one batch."""
    monkeypatch.setenv(wds.PRUNE_EVERY_ENV, "7")              # the save's own append (v3001) prunes nothing itself
    real_protected = wds._protected_versions
    scanning = threading.Event()

    def slow_protected(c, user_id, board_id, head_version):
        if not scanning.is_set():
            scanning.set()
            time.sleep(0.6)                                  # the scan: no write lock may be held here
        return real_protected(c, user_id, board_id, head_version)
    monkeypatch.setattr(wds, "_protected_versions", slow_protected)
    batches = []
    real_batch = wds._prune_batch

    def timed_batch(*a, **k):
        t = time.perf_counter()
        try:
            return real_batch(*a, **k)
        finally:
            batches.append(time.perf_counter() - t)
    monkeypatch.setattr(wds, "_prune_batch", timed_batch)

    pruner = threading.Thread(target=lambda: wds.prune_versions(USER, BOARD, T0))
    pruner.start()
    assert scanning.wait(5)
    h = wds.head(USER, BOARD)
    t = time.perf_counter()
    res = wds.write_pref_checked(USER, "charts_workspace_groups", '["new"]', base_version=h["version"],
                                 prefs_reader=lambda uid: {})
    waited = time.perf_counter() - t
    pruner.join(10)
    assert res["appended"] is True and res["version"] == 3001
    assert waited < 0.4, f"the save waited {waited:.2f} s: it queued behind the 0.6 s scan"
    assert batches and len(batches) == -(-wds.PRUNE_MAX_PER_CALL // wds.PRUNE_DELETE_BATCH)
    assert 3001 in _versions()                               # the head the save wrote survives the prune


def test_a_version_protected_after_the_read_is_not_deleted(board, monkeypatch):
    """A restore written between the scan and a batch protects the version it copied: the batch re-checks."""
    real_batch = wds._prune_batch
    done = []

    def restore_then_batch(user_id, board_id, batch, *a, **k):
        if not done:
            done.append(1)
            with wds._connect() as c:
                c.execute("BEGIN IMMEDIATE")
                h = wds._head_row(c, USER, BOARD)
                wds._append(c, USER, BOARD, int(h["version"]) + 1, doc={"schema_version": wds.SCHEMA_VERSION,
                            "board": BOARD, "prefs": {"charts_workspace_groups": '["r"]'}},
                            source="restore", restored_from=batch[0])
                c.execute("COMMIT")
        return real_batch(user_id, board_id, batch, *a, **k)
    monkeypatch.setattr(wds, "_prune_batch", restore_then_batch)
    out = wds.prune_versions(USER, BOARD, T0)
    assert 1 not in out["pruned"] and 1 in _versions()
    assert 2 in out["pruned"]

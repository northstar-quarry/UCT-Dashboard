"""The 7/8 `reconcile_*` purge of flow.db: ONCE per volume, and never on the boot path (Lane V, 2026-12-22).

WHAT IT IS. On 2026-07-08 the manual BBS backfill endpoint (`/api/flow-reconcile/insert`) was removed and every
`reconcile_*` row it had inserted into flow.db was purged at boot (Massive is the source of truth for the tape; a
reconcile row papered over a pipeline gap). The purge stayed in the web lifespan "as a defensive belt".

⚰️ WHAT RUNNING IT ON EVERY BOOT COST. Its count, `SELECT COUNT(*) FROM flow WHERE source LIKE 'reconcile_%'`, cannot
use `idx_flow_source` as a range (LIKE is case-insensitive, the index is BINARY), so SQLite walks the WHOLE index.
Measured on the web pod 2026-12-22: 7,556 index pages spread across the 1.65 GB file (7,389 of the steps between
them are a jump, not the next page). With the host's page cache warm that walk takes 0.06 s; cold, it is ~7,500
random reads on a volume whose 4 KB random read measured p50 1.1 ms, p90 59 ms, p99 928 ms. The leader runs the
lifespan BEFORE it serves, and every follower waits for the leader (`web_follower.wait_for_leader`), so the whole
deploy waited on it: the time between "[auth] Database ready" and "community store ready" (0.1 s on a normal boot)
was 65 s at 08:07Z, 19.5 s at 08:59Z, 32.6 s at 09:50Z and 29.7 s at 12:01Z, and /api/health was down 127 s and
67 s at the first and third of those swaps (members got a 502 after 79.9 s past web-front's 75 s hold).

It found nothing to purge on any boot since 7/8, and web's flow.db has not been written since 2026-07-26 (flow reads
go to flow-worker): the walk bought nothing.

NOW. A marker beside flow.db (`MARKER`) records that the purge ran. With it, a boot does one `os.path.exists` and
never opens flow.db. Without it (the first boot after this change, or a new volume) `start()` runs the purge ONCE in
a daemon timer `DELAY_S` after boot (the reconnect burst is over by then), writes the marker when the purge finished
(rows or none), and never again. A failure writes no marker, so the next boot tries again, off the boot path again.
Rails: tests/test_flow_reconcile_purge.py.
"""
from __future__ import annotations

import contextlib
import json
import os
import sqlite3
import threading
import time

MARKER = ".flow_reconcile_purge_v1"
#: Seconds after boot before the one-time purge runs (the boot window's reconnect burst and warmers are over by then).
DELAY_S = 600.0
_PATTERN = "reconcile_%"


def flow_db_path() -> str:
    # ⛔ `FLOW_DB_PATH`, NOT THE LITERAL. About twenty flow modules read this var; the boot copy of this purge once did
    # not, so a local backend connected to the owner's live `C:\data\flow.db` on boot and left `-wal`/`-shm` beside it.
    # Read per call, never at import: a test's monkeypatch must reach the timer's thread.
    return os.environ.get("FLOW_DB_PATH", "/data/flow.db")


def marker_path(db_path: str) -> str:
    return os.path.join(os.path.dirname(os.path.abspath(db_path)) or ".", MARKER)


def done(db_path: str | None = None) -> bool:
    return os.path.exists(marker_path(db_path or flow_db_path()))


def _write_marker(path: str, found: int, purged: int) -> None:
    tmp = f"{path}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"at": time.time(), "found": found, "purged": purged}, f)
    os.replace(tmp, path)


def run_once(db_path: str | None = None) -> dict:
    """Purge `reconcile_*` rows unless the marker says it was done. Never creates flow.db. Raises on a database error
    (the marker is then NOT written); `start` is the caller that must never raise."""
    db_path = db_path or flow_db_path()
    marker = marker_path(db_path)
    if os.path.exists(marker):
        return {"ran": False, "reason": "done before"}
    if not os.path.exists(db_path):
        return {"ran": False, "reason": "no flow.db"}
    with contextlib.closing(sqlite3.connect(db_path, timeout=30)) as conn:
        found = conn.execute("SELECT COUNT(*) FROM flow WHERE source LIKE ?", (_PATTERN,)).fetchone()[0]
        purged = 0
        if found:
            purged = conn.execute("DELETE FROM flow WHERE source LIKE ?", (_PATTERN,)).rowcount
            conn.commit()
    _write_marker(marker, found, purged)
    return {"ran": True, "found": found, "purged": purged}


def _run_logged() -> None:
    try:
        r = run_once()
        if r.get("purged"):
            print(f"[flow-reconcile-purge] purged {r['purged']} reconcile_* row(s) from flow.db (one-shot 7/8 migration)")
        elif r.get("ran"):
            print("[flow-reconcile-purge] nothing to purge; marker written, later boots skip it")
    except Exception as e:  # noqa: BLE001 - a background one-shot never takes anything down; no marker, next boot retries
        print(f"[flow-reconcile-purge] failed (non-fatal, retried next boot): {type(e).__name__}: {e}")


def start(delay_s: float = DELAY_S):
    """The lifespan's ONLY entry. Marker present: nothing (returns None). Else a daemon timer that runs the purge once,
    `delay_s` from now (returned). Never touches flow.db on the calling thread."""
    if done():
        return None
    t = threading.Timer(delay_s, _run_logged)
    t.daemon = True
    t.name = "flow-reconcile-purge"
    t.start()
    return t

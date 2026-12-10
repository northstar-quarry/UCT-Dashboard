"""The "full history fetched" marker, persisted in bars.db so it survives a restart and is shared by every process
(2026-12-01).

WHY. `bars_fetch._mark_history_complete` records that a deep fetch populated the store for (ticker, tf) to some depth,
so a request deeper than the series' whole life is served from SQLite instead of re-running the full vendor pull. The
marker lived only in the process' memory cache: bars-api runs 14 processes and deploys many times a night, so after
every restart each process re-ran the full deep vendor fetch on its first deep ask of every series (a vendor-budget and
latency cost), and that background full fetch rewrote the whole stored range each time (`put_bars`, INSERT OR
REPLACE).

WHAT. One row per (ticker, tf): the deepest `bars` a successful full fetch was asked for, when, and the store's first
row at that moment. A read trusts it for `TTL_S` (the in-memory marker's 6 h) and only while the series still starts
at that first row (rows lost below it mean the store is no longer that deep). Never raises: a failed read is "not
marked", a failed write is skipped. Kill switch / pytest: `BARS_HISTFULL_PERSIST=0` (off under pytest unless a test
turns it on, conftest.py). Rails: tests/test_histfull_marker.py.
"""
from __future__ import annotations

import os
import sqlite3
import time

TABLE = "histfull_marker"
DDL = (f"CREATE TABLE IF NOT EXISTS {TABLE} (ticker TEXT NOT NULL, tf TEXT NOT NULL, depth INTEGER NOT NULL,"
       " marked_at REAL NOT NULL, first_ts INTEGER, PRIMARY KEY (ticker, tf)) WITHOUT ROWID")
TTL_S = 21600


def enabled() -> bool:
    return os.environ.get("BARS_HISTFULL_PERSIST", "1").strip().lower() not in ("0", "false", "no", "off")


def record(ticker: str, tf: str, depth: int, now: float | None = None) -> None:
    """Persist the marker (the deeper of the held one and `depth`, as the memory marker does)."""
    if not enabled():
        return
    try:
        from api.services import bars_sqlite as _bs
        now = time.time() if now is None else float(now)
        tk, tfu = str(ticker).upper(), str(tf)
        first = _bs.get_first_ts(tk, tfu)
        with _bs._WRITE_LOCK:
            c = _bs._conn()
            if c.in_transaction:
                c.commit()
                _bs._committed(c)
            c.execute(DDL)
            c.execute(f"INSERT INTO {TABLE} (ticker, tf, depth, marked_at, first_ts) VALUES (?, ?, ?, ?, ?) "
                      "ON CONFLICT(ticker, tf) DO UPDATE SET depth = max(excluded.depth, "
                      f"CASE WHEN {TABLE}.marked_at >= ? THEN {TABLE}.depth ELSE 0 END), "
                      "marked_at = excluded.marked_at, first_ts = excluded.first_ts",
                      (tk, tfu, int(depth), now, None if first is None else int(first), now - TTL_S))
            c.commit()
            _bs._committed(c)
    except Exception:  # noqa: BLE001 - a marker that cannot be written costs one re-fetch, never a serve
        return


def recorded_first(ticker: str, tf: str) -> int | None:
    """The store's first row when the newest full fetch was recorded (`first_ts`), or None (no marker, the switch off,
    a failed read). ⭐ (2026-12-09, third review of #4378) bars `_stamp_series_from` states the series' oldest row only
    while the store still starts THERE: an admin wipe clears the memory markers of the one process that handled it, and
    another process's memory marker (up to 6 h) never reads `held`'s "still starts at its first row" check."""
    if not enabled():
        return None
    try:
        from api.services import bars_sqlite as _bs
        row = _bs._conn().execute(f"SELECT first_ts FROM {TABLE} WHERE ticker=? AND tf=?",
                                  (str(ticker).upper(), str(tf))).fetchone()
    except Exception:  # noqa: BLE001 - no table yet / a failed read: nothing recorded
        return None
    return None if not row or row[0] is None else int(row[0])


def held(ticker: str, tf: str, now: float | None = None):
    """(depth, seconds left) of a still-valid marker, or None."""
    if not enabled():
        return None
    try:
        from api.services import bars_sqlite as _bs
        tk, tfu = str(ticker).upper(), str(tf)
        row = _bs._conn().execute(f"SELECT depth, marked_at, first_ts FROM {TABLE} WHERE ticker=? AND tf=?",
                                  (tk, tfu)).fetchone()
    except sqlite3.OperationalError:
        return None                         # no table yet: nothing marked on this store
    except Exception:  # noqa: BLE001
        return None
    if not row:
        return None
    now = time.time() if now is None else float(now)
    left = TTL_S - (now - float(row[1]))
    if left <= 0:
        return None
    try:
        first = _bs.get_first_ts(tk, tfu)
    except Exception:  # noqa: BLE001
        return None
    if row[2] is not None and (first is None or int(first) > int(row[2])):
        return None                         # rows were lost below the marked first row: no longer that deep
    return int(row[0]), left

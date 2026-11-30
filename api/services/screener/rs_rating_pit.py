"""⭐⭐ E106 Unit 5 (2026-11-29) -- THE RS RATING AS THE NIGHT RECORDED IT: a first-write-wins ledger in ``screener.db``.

WHY A SECOND TABLE. ``rs_rating_history`` (``rs_history``) is the chart's rating line, and it is right for that job, but
it is not what UCT knew on a past night: its first year is a BACKFILL computed later over the names held today
(``survivorship_corrected = False``), and its sessions are RESTATED in place when the method changes
(``--restate-ranks``, ``--restate-universe``). A formula that reads a past bar's rating must read the number the nightly
job produced THAT night, so this table records it, once:

  * written by ``rs_history._nightly`` only, right after it stores a session (never by the backfill, the column fill
    or a restate), one row per ticker with ``recorded_at``, the instant it was written;
  * ``INSERT OR IGNORE``: a rerun or a restate of a session never replaces the row the night wrote first;
  * NEVER BACKFILLED. History begins with the first night this code runs, and the formula vocabulary says so by name.

``record`` never raises (the nightly's contract); ``series`` is read-only and creates nothing.
"""
from __future__ import annotations

import logging
import time
from contextlib import closing
from typing import Optional

from api.services.screener import snapshot_db

log = logging.getLogger("rs_history")

TABLE = "rs_rating_pit"
_SQL = f"""
CREATE TABLE IF NOT EXISTS {TABLE} (
    session TEXT NOT NULL,
    ticker TEXT NOT NULL,
    ibd INTEGER,
    recorded_at REAL NOT NULL,
    PRIMARY KEY (session, ticker)
)"""
_INDEX = f"CREATE INDEX IF NOT EXISTS idx_rsp_ticker ON {TABLE}(ticker, session)"
#: The most sessions one read returns (ten trading years).
MAX_SESSIONS = 2520


def record(session_key: str, ratings: dict, *, now: Optional[float] = None, conn=None) -> int:
    """Record one session's ratings as the night produced them. Rows a session already holds are kept (first write
    wins). A ticker the night gave no row (``bars`` 0) is not recorded. Returns the rows written, -1 on a failure."""
    t = time.time() if now is None else float(now)
    rows = [(str(session_key), str(k).upper(), r.get("ibd"), t)
            for k, r in (ratings or {}).items() if isinstance(r, dict) and r.get("bars")]

    def _write(c) -> int:
        c.execute(_SQL)
        c.execute(_INDEX)
        cur = c.executemany(f"INSERT OR IGNORE INTO {TABLE} (session, ticker, ibd, recorded_at) VALUES (?, ?, ?, ?)",
                            rows)
        c.commit()
        return cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else len(rows)

    try:
        if conn is not None:
            return _write(conn)
        with closing(snapshot_db.connect()) as c:
            return _write(c)
    except Exception as e:  # noqa: BLE001 -- never costs the nightly
        log.warning("[rs_rating_pit] session %s not recorded: %s", session_key, e)
        return -1


def series(ticker: str, *, conn=None) -> list:
    """``[(session, ibd, recorded_at), ...]`` oldest first for one ticker. ``[]`` without a table (nothing is created).
    Never raises."""
    tu = str(ticker or "").strip().upper()
    if not tu:
        return []

    def _read(c) -> list:
        if not c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (TABLE,)).fetchone():
            return []
        rows = c.execute(f"SELECT session, ibd, recorded_at FROM {TABLE} WHERE ticker = ? ORDER BY session DESC "
                         "LIMIT ?", (tu, MAX_SESSIONS)).fetchall()
        return [(r[0], r[1], r[2]) for r in reversed(rows)]

    try:
        if conn is not None:
            return _read(conn)
        with closing(snapshot_db.connect()) as c:
            return _read(c)
    except Exception as e:  # noqa: BLE001
        log.warning("[rs_rating_pit] read failed for %s: %s", tu, e)
        return []

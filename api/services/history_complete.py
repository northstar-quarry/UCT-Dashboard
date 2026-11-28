"""Persisted proof that a stored D/W/M series reaches its start ("complete but short"), 2026-11-28.

`/api/bars-history` answers `partial` until a stored series is KNOWN complete (`routers.bars._history_known_complete`).
The deep graft proves an old series (a bar before the vendor's floor), but a post-floor listing shorter than the deep
target has no such bar, and the listing date lives in an in-process metadata cache (gone on every restart, unknown for
7 days when the profile had none). So the worker records the fact it has just proven here: a CLEAN provider answer
(`provider_fault_scope`) held nothing before the series' first stored bar, or that bar is the listing itself.

⛔⛔ (review of #3053, M2a) THE PROOF LIVES IN bars.db, NOT BESIDE IT. Members' history is served by bars-api (the edge
sends /api/bars-history to that tier, hedging to web), whose store is the worker's, shipped through R2: a file on the
worker's volume never reached it. The `history_proof` table rides the snapshot (`bars_cluster.cluster_copy` copies every
table) and every delta (`data_sync._export_delta_db` ships the whole table: one row per proven series), and
`data_sync._merge_ohlcv_from` adopts the newer proof (`merge_sql`). Written by the WORKER only (the store's leader:
`bars_sqlite._WRITE_LOCK`); read on every tier.

⛔ (M2b) A PROOF EXPIRES: `proven_first` trusts it for `BARS_HISTORY_PROOF_TTL_DAYS` (default 30) after it was proven, so
a wrong "nothing before" (a vendor answer that was empty but clean) cannot hold a series complete forever; the backfill
re-proves a proof before it expires (`history_proof_backfill`), and a series whose proof lapsed reads partial and is warmed.
"""
from __future__ import annotations

import os
import sqlite3
import time

TABLE = "history_proof"
DDL = (f"CREATE TABLE IF NOT EXISTS {TABLE} (ticker TEXT NOT NULL, tf TEXT NOT NULL, first_ts INTEGER NOT NULL,"
       " proven_at REAL NOT NULL, source TEXT, PRIMARY KEY (ticker, tf)) WITHOUT ROWID")
#: adopt a shipped proof when it is NEWER than the held one (the snapshot / delta merge; `snap` is the attached source).
MERGE_SQL = (f"INSERT INTO main.{TABLE} (ticker, tf, first_ts, proven_at, source) "
             f"SELECT ticker, tf, first_ts, proven_at, source FROM snap.{TABLE} WHERE true "
             "ON CONFLICT(ticker, tf) DO UPDATE SET first_ts = excluded.first_ts, proven_at = excluded.proven_at,"
             f" source = excluded.source WHERE excluded.proven_at > {TABLE}.proven_at")


def ttl_s() -> float:
    try:
        return float(os.environ.get("BARS_HISTORY_PROOF_TTL_DAYS", "30")) * 86400.0
    except ValueError:
        return 30 * 86400.0


def _conn():
    from api.services import bars_sqlite as _bs
    return _bs._conn()


def proof(ticker: str, tf: str):
    """(first_ts, proven_at, source) held for the series, or None (expired or not: see `proven_first`)."""
    try:
        row = _conn().execute(f"SELECT first_ts, proven_at, source FROM {TABLE} WHERE ticker=? AND tf=?",
                              ((ticker or "").upper(), (tf or "").upper())).fetchone()
    except sqlite3.OperationalError:       # no table yet: nothing proven on this store
        return None
    return (int(row[0]), float(row[1]), row[2]) if row else None


def proven_first(ticker: str, tf: str, now: float | None = None):
    """The first bar (YYYYMMDD int) a still-valid proof says this series starts at, or None (none, or expired)."""
    p = proof(ticker, tf)
    if p is None:
        return None
    now = time.time() if now is None else now
    return p[0] if now - p[1] <= ttl_s() else None


def record(ticker: str, tf: str, first_ymd: int, source: str = "", now: float | None = None) -> None:
    """Persist that (ticker, tf) is complete from `first_ymd`, proven now (the worker: the store's leader)."""
    from api.services import bars_sqlite as _bs
    now = time.time() if now is None else now
    c = _conn()
    with _bs._WRITE_LOCK:
        c.execute(DDL)
        c.execute(f"INSERT INTO {TABLE} (ticker, tf, first_ts, proven_at, source) VALUES (?, ?, ?, ?, ?) "
                  "ON CONFLICT(ticker, tf) DO UPDATE SET first_ts = excluded.first_ts,"
                  " proven_at = excluded.proven_at, source = excluded.source",
                  ((ticker or "").upper(), (tf or "").upper(), int(first_ymd), float(now), source or None))
        c.commit()

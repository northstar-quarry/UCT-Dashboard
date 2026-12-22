"""A dated intraday window's SETTLED verdict and its first "gap" end, persisted in bars.db (2026-12-22).

WHY. A `to=` window (`bars_fetch._get_bars_to_response`) is settled by markers that lived only in the leader's memory
(the app cache, 1,000 keys, churned by bars payloads), one per DEPTH TIER. Production 2026-12-22, VRME 60m at
2016-02-25 (its vendor intraday starts 2020-06-18): `bars=5000` settled in one fill (its two empty rounds spanned
>= 400 days, "listing") while `bars=300` (~222-day rounds) ended "gap", which settled only on a SECOND gap end at least
20 s later in the same leader lifetime. One read, a restart or an evicted marker in between: warming 503s for good,
for a window the deeper tier had already answered.

WHAT. Two small tables, both keyed by the window (ticker, tf, to_day), both carrying the series' `history_rev` when
written (a row whose rev the series no longer serves is void: held history moved, the verdict is re-earned):
  - `to_window_verdict`: a FINAL verdict (`n` rows held, `none` = the vendor holds nothing at or before the cutoff).
    One per window, every depth tier reads it. A `none` row also covers every EARLIER cutoff of (ticker, tf):
    nothing at or before K means nothing at or before any K' <= K (`settled(..., to_key)`).
  - `to_window_gap`: the time of a window tier's first "gap" end, so the two-pass rule of a window that holds rows
    (a thin name with real holes) no longer needs both passes in one leader lifetime.
Rows stand for `ttl` seconds after they were written (the in-memory markers' `_TO_WINDOW_TTL`): a re-check, never a
forever. Written only by the process that fetched (the leader); read by every process of the store.

Expired rows (older than the TTL) are pruned by the writes, at most once per `PRUNE_EVERY_S` per process (review of
#6050, F5); a row voided by a moved `history_rev` is never read and is pruned when it expires.

Never raises: a failed read is "no verdict" (the window fills as before), a failed write is skipped (a lost verdict
costs one re-fill, never a wrong answer). Kill switch / pytest: `BARS_TO_WINDOW_VERDICT_PERSIST=0` (off under pytest
unless a test turns it on, conftest.py). Rails: tests/test_bars_to_window_settle_once.py.
"""
from __future__ import annotations

import os
import time

TABLE = "to_window_verdict"
GAP_TABLE = "to_window_gap"
DDL = (f"CREATE TABLE IF NOT EXISTS {TABLE} (ticker TEXT NOT NULL, tf TEXT NOT NULL, to_day TEXT NOT NULL,"
       " to_key INTEGER NOT NULL, n INTEGER NOT NULL, empty INTEGER NOT NULL, history_rev INTEGER NOT NULL,"
       " at REAL NOT NULL, PRIMARY KEY (ticker, tf, to_day)) WITHOUT ROWID")
GAP_DDL = (f"CREATE TABLE IF NOT EXISTS {GAP_TABLE} (ticker TEXT NOT NULL, tf TEXT NOT NULL, to_day TEXT NOT NULL,"
           " tier INTEGER NOT NULL, first_at REAL NOT NULL, history_rev INTEGER NOT NULL,"
           " PRIMARY KEY (ticker, tf, to_day, tier)) WITHOUT ROWID")


#: How often (seconds) a write also prunes the rows older than its TTL, per process.
PRUNE_EVERY_S = 3600.0
_last_prune = 0.0


def enabled() -> bool:
    return os.environ.get("BARS_TO_WINDOW_VERDICT_PERSIST", "1").strip().lower() not in ("0", "false", "no", "off")


def _write(sql_ddl: str, sql: str, args: tuple, ttl=None) -> None:
    global _last_prune
    from api.services import bars_sqlite as _bs
    now = time.time()
    prune = ttl is not None and now - _last_prune >= PRUNE_EVERY_S
    with _bs._WRITE_LOCK:
        c = _bs._conn()
        if c.in_transaction:
            c.commit()
            _bs._committed(c)
        c.execute(sql_ddl)
        c.execute(sql, args)
        if prune:
            c.execute(DDL)
            c.execute(GAP_DDL)
            c.execute(f"DELETE FROM {TABLE} WHERE at < ?", (now - float(ttl),))
            c.execute(f"DELETE FROM {GAP_TABLE} WHERE first_at < ?", (now - float(ttl),))
        c.commit()
        _bs._committed(c)
    if prune:
        _last_prune = now


def _read(sql: str, args: tuple):
    import sqlite3
    from api.services import bars_sqlite as _bs
    try:
        return _bs._conn().execute(sql, args).fetchone()
    except sqlite3.OperationalError:       # the table does not exist yet: nothing persisted
        return None


def settle(ticker: str, tf: str, to_day: str, to_key: int, n: int, none: bool, history_rev: int, ttl=None) -> None:
    """Persist the window's FINAL verdict (replacing any earlier one of the same window). `ttl`: prune rows older."""
    if not enabled():
        return
    try:
        _write(DDL, f"INSERT OR REPLACE INTO {TABLE} (ticker, tf, to_day, to_key, n, empty, history_rev, at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
               (str(ticker).upper(), str(tf), str(to_day), int(to_key), int(n), 1 if none else 0,
                int(history_rev), time.time()), ttl)
    except Exception:  # noqa: BLE001 - a verdict that cannot be written costs one re-fill, never a serve
        return


def settled(ticker: str, tf: str, to_day: str, to_key: int, history_rev: int, ttl: float):
    """The window's verdict `{"n", "final": True[, "none": True]}`: its own row, else a `none` row of a cutoff at or
    after `to_key` (nothing at or before a later cutoff is nothing at or before this one). Only rows written at the
    series' current `history_rev` and younger than `ttl`. None when off, nothing stands, or the read fails."""
    if not enabled():
        return None
    try:
        tk, tfu, since = str(ticker).upper(), str(tf), time.time() - float(ttl)
        row = _read(f"SELECT n, empty FROM {TABLE} WHERE ticker=? AND tf=? AND to_day=? AND history_rev=? AND at>=?",
                    (tk, tfu, str(to_day), int(history_rev), since))
        if row is None:
            row = _read(f"SELECT 0, 1 FROM {TABLE} WHERE ticker=? AND tf=? AND empty=1 AND to_key>=? AND history_rev=?"
                        " AND at>=? LIMIT 1", (tk, tfu, int(to_key), int(history_rev), since))
        if row is None:
            return None
        return {"n": int(row[0]), "final": True, **({"none": True} if int(row[1]) else {})}
    except Exception:  # noqa: BLE001 - no verdict
        return None


def note_gap(ticker: str, tf: str, to_day: str, tier: int, first_at: float, history_rev: int, ttl=None) -> None:
    """Persist the time of the window tier's FIRST gap end, REPLACING any row of the window tier (the caller writes
    only when `gap_at` found none standing). `ttl`: prune rows older."""
    if not enabled():
        return
    try:
        _write(GAP_DDL, f"INSERT OR REPLACE INTO {GAP_TABLE} (ticker, tf, to_day, tier, first_at, history_rev)"
                        " VALUES (?, ?, ?, ?, ?, ?)",
               (str(ticker).upper(), str(tf), str(to_day), int(tier), float(first_at), int(history_rev)), ttl)
    except Exception:  # noqa: BLE001
        return


def gap_at(ticker: str, tf: str, to_day: str, tier: int, history_rev: int, ttl: float):
    """The persisted first gap end of the window tier (unix s), or None (off, none standing, unreadable)."""
    if not enabled():
        return None
    try:
        row = _read(f"SELECT first_at FROM {GAP_TABLE} WHERE ticker=? AND tf=? AND to_day=? AND tier=?"
                    " AND history_rev=? AND first_at>=?",
                    (str(ticker).upper(), str(tf), str(to_day), int(tier), int(history_rev),
                     time.time() - float(ttl)))
        return float(row[0]) if row else None
    except Exception:  # noqa: BLE001
        return None

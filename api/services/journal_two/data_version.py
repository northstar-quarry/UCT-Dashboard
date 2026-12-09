"""The journal's change signal: one counter per member that moves on every journal write.

An open journal page had no way to learn that its data changed. A broker sync, a fills
check, a CSV import or an edit in another tab landed in the database and every open view
kept showing what it fetched at mount. Each writer refreshed its own short list of SWR
keys by hand, and each list missed some views.

This module is the one authority for "has this member's journal data changed":

* `j2_data_version` holds one row per member: a counter and the time of the last change.
* SQLite triggers on the tables the journal's numbers are built from bump that counter on
  every INSERT, UPDATE and DELETE. A trigger sees every writer (routes, the broker sync,
  the scheduler, a script), so no call site has to remember to announce its write.
* `get_version` reads it. The browser polls it (`GET /api/j2/data-version`) and
  revalidates its journal data when the number moves.

The counter says THAT something changed, never what. It is not an audit log.

DDL lives here, beside the code that reads it, and is applied by `db.ensure_schema`.
The table is in `account_purge._DIRECT_USER_TABLES` as its LAST entry: deleting a
member's trades fires these triggers, so purging the counter any earlier would let a
later delete write the row back.
"""
from __future__ import annotations

import sqlite3

TABLE_DDL = """CREATE TABLE IF NOT EXISTS j2_data_version (
    user_id    TEXT PRIMARY KEY,
    version    INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
)"""

#: The tables whose rows the journal's numbers are built from. Each carries `user_id`.
#: Notes are absent on purpose: the notebook has its own offline sync and revision
#: checks, and a keystroke autosave must not refresh every statistic on screen.
WATCHED_TABLES = (
    "j2_trades",
    "j2_positions",
    "j2_option_strategies",
    "j2_day_notes",
    "j2_accounts",
    "j2_trade_excursions",
)

_BUMP = (
    "INSERT INTO j2_data_version (user_id, version, updated_at) "
    "VALUES ({ref}.user_id, 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')) "
    "ON CONFLICT(user_id) DO UPDATE SET version = version + 1, "
    "updated_at = excluded.updated_at"
)

_EVENTS = (("ai", "INSERT", "new"), ("au", "UPDATE", "new"), ("ad", "DELETE", "old"))


def trigger_name(table: str, suffix: str) -> str:
    return f"{table}_data_version_{suffix}"


def trigger_ddl(table: str) -> list[str]:
    """One statement per event for `table`. `IF NOT EXISTS` never replaces a body: a
    change to `_BUMP` needs new trigger names (or a drop) to reach existing databases."""
    return [
        f"CREATE TRIGGER IF NOT EXISTS {trigger_name(table, suffix)} "
        f"AFTER {event} ON {table} BEGIN {_BUMP.format(ref=ref)}; END"
        for suffix, event, ref in _EVENTS
    ]


def _table_exists(conn: sqlite3.Connection, table: str) -> bool:
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)
    ).fetchone() is not None


def ensure_data_version_schema(conn: sqlite3.Connection) -> None:
    """Create the counter table and its triggers. Safe to call repeatedly. A watched
    table that does not exist yet is skipped, and picked up on the next call."""
    conn.execute(TABLE_DDL)
    for table in WATCHED_TABLES:
        if not _table_exists(conn, table):
            continue
        for stmt in trigger_ddl(table):
            conn.execute(stmt)


def get_version(conn: sqlite3.Connection, user_id: str) -> dict:
    """The member's counter. A member with no journal write yet reads version 0."""
    try:
        row = conn.execute(
            "SELECT version, updated_at FROM j2_data_version WHERE user_id = ?", (user_id,)
        ).fetchone()
    except sqlite3.OperationalError:
        row = None  # table not built on this database yet: same answer as "no writes"
    if row is None:
        return {"version": 0, "updatedAt": None}
    return {"version": int(row[0]), "updatedAt": row[1]}

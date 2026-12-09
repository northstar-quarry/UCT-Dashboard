"""The journal's change signal (`api/services/journal_two/data_version.py`).

One counter per member, bumped by triggers on every table the journal's numbers are built
from. These tests write through plain SQL on purpose: the point of a trigger is that the
counter moves whoever the writer is, so no service function is involved.
"""
from __future__ import annotations

import sqlite3

import pytest

from api.services.journal_two import account_purge, data_version, db

#: Values for NOT NULL columns that carry a CHECK or must be distinct per row.
_FIXED = {"side": "Long", "strategy_type": "long_call", "result": "Win", "direction": "bullish"}


@pytest.fixture
def conn():
    c = sqlite3.connect(":memory:")
    c.row_factory = sqlite3.Row
    db.ensure_schema(c)
    yield c
    c.close()


def _insert(conn: sqlite3.Connection, table: str, user_id: str, key: str) -> str:
    """Insert one row into `table`, filling every NOT NULL column that has no default.
    Returns the WHERE clause that finds the row again."""
    cols, vals = [], []
    for col in conn.execute(f"PRAGMA table_info({table})").fetchall():
        name, ctype, notnull, default, pk = col[1], (col[2] or "").upper(), col[3], col[4], col[5]
        if name == "user_id":
            value = user_id
        elif pk or name in ("id", "trade_ref", "date"):
            value = key
        elif name in _FIXED:
            value = _FIXED[name]
        elif not notnull or default is not None:
            continue
        else:
            value = 1 if ("INT" in ctype or "REAL" in ctype) else "x"
        cols.append(name)
        vals.append(value)
    conn.execute(
        f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' for _ in cols)})", vals
    )
    pk_col = "trade_ref" if table == "j2_trade_excursions" else "id"
    return f"{pk_col} = '{key}' AND user_id = '{user_id}'"


def _v(conn, user_id: str) -> int:
    return data_version.get_version(conn, user_id)["version"]


def test_a_member_with_no_writes_reads_zero(conn):
    assert data_version.get_version(conn, "nobody") == {"version": 0, "updatedAt": None}


def test_every_watched_table_has_its_three_triggers(conn):
    have = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'trigger'")}
    want = {data_version.trigger_name(t, s)
            for t in data_version.WATCHED_TABLES for s in ("ai", "au", "ad")}
    assert len(want) == 3 * len(data_version.WATCHED_TABLES) == 18
    assert want <= have, sorted(want - have)


@pytest.mark.parametrize("table", data_version.WATCHED_TABLES)
def test_insert_update_and_delete_each_move_the_counter(conn, table):
    where = _insert(conn, table, "u1", "k1")
    after_insert = _v(conn, "u1")
    assert after_insert == 1

    conn.execute(f"UPDATE {table} SET user_id = user_id WHERE {where}")
    after_update = _v(conn, "u1")
    assert after_update == 2

    conn.execute(f"DELETE FROM {table} WHERE {where}")
    assert _v(conn, "u1") == 3


def test_one_members_write_never_moves_anothers_counter(conn):
    _insert(conn, "j2_day_notes", "u1", "k1")
    _insert(conn, "j2_day_notes", "u1", "k2")
    _insert(conn, "j2_day_notes", "u2", "k3")
    assert (_v(conn, "u1"), _v(conn, "u2"), _v(conn, "u3")) == (2, 1, 0)


def test_a_table_outside_the_list_does_not_move_it(conn):
    """Control for the tests above: the counter is not moved by just any journal write."""
    assert "j2_settings" not in data_version.WATCHED_TABLES
    _insert(conn, "j2_settings", "u1", "k1")
    assert _v(conn, "u1") == 0


def test_a_rolled_back_write_does_not_move_it(conn):
    _insert(conn, "j2_day_notes", "u1", "k1")
    conn.commit()
    _insert(conn, "j2_day_notes", "u1", "k2")
    conn.rollback()
    assert _v(conn, "u1") == 1


def test_updated_at_is_set_and_ensure_is_repeatable(conn):
    _insert(conn, "j2_day_notes", "u1", "k1")
    assert data_version.get_version(conn, "u1")["updatedAt"].endswith("Z")
    data_version.ensure_data_version_schema(conn)   # a second boot
    db.ensure_schema(conn)
    assert _v(conn, "u1") == 1                      # nothing reset, nothing double-fired
    _insert(conn, "j2_day_notes", "u1", "k2")
    assert _v(conn, "u1") == 2                      # still exactly one bump per write


def test_get_version_answers_zero_when_the_table_is_missing():
    bare = sqlite3.connect(":memory:")
    try:
        assert data_version.get_version(bare, "u1") == {"version": 0, "updatedAt": None}
    finally:
        bare.close()


def test_the_account_purge_leaves_no_counter_row_behind(conn):
    """Deleting a member's trades fires the triggers, so the counter is purged LAST."""
    assert account_purge._DIRECT_USER_TABLES[-1] == "j2_data_version"
    for table in data_version.WATCHED_TABLES:
        _insert(conn, table, "u1", "k1")
    _insert(conn, "j2_day_notes", "u2", "k2")
    conn.commit()
    assert _v(conn, "u1") == len(data_version.WATCHED_TABLES)

    account_purge.purge_user_rows("u1", conn, example_ids=[])
    conn.commit()

    rows = conn.execute("SELECT user_id FROM j2_data_version").fetchall()
    assert [r[0] for r in rows] == ["u2"]
    for table in data_version.WATCHED_TABLES:
        left = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE user_id = 'u1'").fetchone()[0]
        assert left == 0, table


def test_the_route_returns_the_signed_in_members_own_counter(tmp_path, monkeypatch):
    """GET /api/j2/data-version, through the real router, on a file database."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.routers import journal_two as router_module
    from api.services import auth_db
    from tests.authclients import PAID_MEMBER, authorize

    path = str(tmp_path / "journal.db")

    def connect():
        c = sqlite3.connect(path)
        c.row_factory = sqlite3.Row
        return c

    seed = connect()
    db.ensure_schema(seed)
    _insert(seed, "j2_day_notes", PAID_MEMBER["id"], "k1")
    _insert(seed, "j2_day_notes", PAID_MEMBER["id"], "k2")
    _insert(seed, "j2_day_notes", "someone-else", "k3")
    seed.commit()
    seed.close()
    monkeypatch.setattr(auth_db, "get_connection", connect)

    app = FastAPI()
    app.include_router(router_module.router)
    authorize(app, PAID_MEMBER)
    body = TestClient(app).get("/api/j2/data-version").json()
    assert body["version"] == 2
    assert body["updatedAt"].endswith("Z")


def test_an_insert_or_replace_writer_still_counts_up(conn):
    """`excursions_store` writes with INSERT OR REPLACE. SQLite applies the OUTER statement's
    conflict policy inside a trigger, so the counter's own upsert must not be turned into a
    REPLACE that resets it to 1 (the browser would then see no change)."""
    sql = ("INSERT OR REPLACE INTO j2_trade_excursions (user_id, trade_ref, computed_at) "
           "VALUES ('u1', 't1', 'x')")
    seen = []
    for _ in range(3):
        conn.execute(sql)
        seen.append(_v(conn, "u1"))
    assert seen == [1, 2, 3]
    conn.execute("INSERT OR IGNORE INTO j2_trade_excursions (user_id, trade_ref, computed_at) "
                 "VALUES ('u1', 't1', 'y')")          # ignored: no row written, no bump
    assert _v(conn, "u1") == 3

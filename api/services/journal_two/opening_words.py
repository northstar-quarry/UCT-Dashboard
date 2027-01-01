"""The words typed when a position was opened go back on the trades that lost them.

Until 2027-01-01 06:20Z a trade that was closed by hand kept the words of the close form alone (trades.close_position). What its member had
written at the opening stayed behind on the position, and no page shows a position that is closed. Since then a trade takes those words
along. This puts them on the trades that were closed before, once, by the owner's decision of 2027-01-01:

 - `count` writes nothing and says how many trades there are,
 - `give` writes only on a trade that has no words at all: nothing a member wrote is changed. Every trade that got some stands in
   `j2_trades_given_words`, and none gets them a second time: what its member takes off it stays off,
 - `take_back` undoes it, except where the member has changed the words since.

A trade that came from a broker is not among them: broker/open_positions.hand_on looks after those.
"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Any

from api.services.auth_db import get_connection

#: From here on a trade takes the words along as it closes (#7090 went live). One without words that was closed later has them off on purpose.
TAKEN_ALONG_SINCE = "2027-01-01T06:20:00"

_CLOSED_BY_HAND = """
    SELECT t.id, t.user_id, t.notes AS own, p.notes AS opening
      FROM j2_trades t JOIN j2_positions p ON p.id = t.position_id AND p.user_id = t.user_id
     WHERE t.source IS NULL AND t.created_at < ?
       AND NOT EXISTS (SELECT 1 FROM j2_trades_given_words g WHERE g.trade_id = t.id)
"""


def _words(text: str | None) -> str:
    return (text or "").strip()


def _closed_by_hand(conn: sqlite3.Connection) -> tuple[list[sqlite3.Row], list[sqlite3.Row]]:
    """The trades whose position has words: (those without a word of their own, those that have some and lack the position's)."""
    rows = [r for r in conn.execute(_CLOSED_BY_HAND, (TAKEN_ALONG_SINCE,)) if _words(r["opening"])]
    return [r for r in rows if not _words(r["own"])], [r for r in rows if _words(r["own"]) and _words(r["opening"]) not in r["own"]]


def _said(step: str, rows: list, own: list, conn: sqlite3.Connection) -> dict[str, Any]:
    """Numbers only: what a member wrote is theirs."""
    return {
        "step": step,
        "trades": len(rows), "members": len({r["user_id"] for r in rows}),
        "keepTheirOwn": len(own), "keepTheirOwnMembers": len({r["user_id"] for r in own}),
        "givenSoFar": conn.execute("SELECT COUNT(*) FROM j2_trades_given_words").fetchone()[0],
    }


def count(conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    own_conn = conn is None
    conn = conn or get_connection()
    try:
        return _said("count", *_closed_by_hand(conn), conn)
    finally:
        if own_conn:
            conn.close()


def give(conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    """Look and write under one lock: a word that a member types meanwhile comes before it or after it, never under it."""
    own_conn = conn is None
    conn = conn or get_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            rows, own = _closed_by_hand(conn)
            now = datetime.now(timezone.utc).isoformat()
            for r in rows:
                conn.execute("INSERT INTO j2_trades_given_words (trade_id, user_id, had, given, given_at) VALUES (?, ?, ?, ?, ?)",
                             (r["id"], r["user_id"], r["own"], r["opening"], now))
                conn.execute("UPDATE j2_trades SET notes = ? WHERE id = ? AND user_id = ?", (r["opening"], r["id"], r["user_id"]))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return _said("give", rows, own, conn)
    finally:
        if own_conn:
            conn.close()


def take_back(conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    own_conn = conn is None
    conn = conn or get_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            rows = conn.execute("SELECT g.trade_id, g.user_id, g.had FROM j2_trades_given_words g JOIN j2_trades t ON t.id = g.trade_id AND t.user_id = g.user_id "
                                "WHERE t.notes = g.given").fetchall()
            for r in rows:
                conn.execute("UPDATE j2_trades SET notes = ? WHERE id = ? AND user_id = ?", (r["had"], r["trade_id"], r["user_id"]))
                conn.execute("DELETE FROM j2_trades_given_words WHERE trade_id = ?", (r["trade_id"],))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return _said("take-back", rows, [], conn)
    finally:
        if own_conn:
            conn.close()


STEPS = {"count": count, "give": give, "take-back": take_back}

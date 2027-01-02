"""The words typed when a position was opened go back on the trades that lost them.

Until 2027-01-01 06:20Z a trade that was closed by hand kept the words of the close form alone (trades.close_position). What its member had
written at the opening stayed behind on the position, and no page shows a position that is closed. Since then a trade takes those words
along. This puts them on the trades that were closed before, once, by the owner's decision of 2027-01-01:

 - `count` writes nothing and says how many trades there are,
 - `give` writes only where nobody ever wrote a word (NULL; a note that its member emptied is ''). Every trade that got some stands in
   `j2_trades_given_words`, and none gets them a second time: what its member takes off it stays off,
 - `take_back` undoes it, except where the member has changed the words since.

Left alone: a trade in an account that is shared with the Community, where other members would read the words, and one that came from a broker
(broker/open_positions.hand_on looks after those), unless it took the place of one that was closed by hand ("Keep one").
"""
from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Any

from api.services.auth_db import get_connection
from api.services.journal_two.community import shared_only

#: From here on a trade takes the words along as it closes (#7090 went live). One without words that was closed later has them off on purpose.
TAKEN_ALONG_SINCE = "2027-01-01T06:20:00"

_JOIN, _IS_SHARED = shared_only("x")
_HAND = "t.source IS NULL AND t.created_at < :since"
#: (`+`: with the index on user_id this took half a second on 40,000 trades, with the one on id 4 ms.) A broker's row that is still open can have
#: gone on for a second purchase, with the words of that one: then the day of the first purchase is another.
_CLOSED_BY_HAND = f"""
    SELECT t.id, t.user_id, t.notes AS own, p.notes AS opening, EXISTS (SELECT 1 FROM j2_trades x {_JOIN} WHERE x.id = t.id AND {_IS_SHARED}) AS shared
      FROM j2_trades t JOIN j2_positions p ON p.id = t.position_id AND p.user_id = +t.user_id AND p.symbol = t.symbol AND p.side = t.side
     WHERE t.created_at < :since AND (t.source IS NULL
            OR EXISTS (SELECT 1 FROM j2_broker_dup_flags f WHERE f.user_id = t.user_id AND f.broker_trade_id = t.id AND f.status = 'merged'))
       AND (p.source IS NULL OR p.closed_at IS NOT NULL OR p.entry_date = t.entry_date)
       AND NOT EXISTS (SELECT 1 FROM j2_trades_given_words g WHERE g.trade_id = t.id)
"""
#: Closed by hand, without a word, and the position was deleted since: nothing is left to give.
_NOTHING_LEFT = f"""
    SELECT COUNT(*) FROM j2_trades t WHERE {_HAND} AND t.notes IS NULL AND t.position_id NOT LIKE 'manual-%'
       AND NOT EXISTS (SELECT 1 FROM j2_positions p WHERE p.id = t.position_id)
"""


def _closed_by_hand(conn: sqlite3.Connection) -> dict[str, list[sqlite3.Row]]:
    """The trades whose position has words, by what is to be done: `give`, or left alone since they are `shared`, `emptied` or have their `own`."""
    out: dict[str, list[sqlite3.Row]] = {"give": [], "shared": [], "emptied": [], "own": []}
    for r in conn.execute(_CLOSED_BY_HAND, {"since": TAKEN_ALONG_SINCE}):
        opening = (r["opening"] or "").strip()
        if not opening or (r["own"] and opening in r["own"]):
            continue
        out[("shared" if r["shared"] else "give") if r["own"] is None else "own" if r["own"].strip() else "emptied"].append(r)
    return out


def _said(step: str, rows: list, conn: sqlite3.Connection, left: dict[str, list] | None = None) -> dict[str, Any]:
    """Numbers only: what a member wrote is theirs."""
    said = {"step": step, "trades": len(rows), "members": len({r["user_id"] for r in rows}),
            "givenSoFar": conn.execute("SELECT COUNT(*) FROM j2_trades_given_words").fetchone()[0]}
    if left is not None:
        said["leftAlone"] = {**{k: len(left[k]) for k in ("own", "emptied", "shared")},
                             "nothingLeft": conn.execute(_NOTHING_LEFT, {"since": TAKEN_ALONG_SINCE}).fetchone()[0]}
    return said


def count(conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    own_conn = conn is None
    conn = conn or get_connection()
    try:
        found = _closed_by_hand(conn)
        return _said("count", found["give"], conn, found)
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
            found = _closed_by_hand(conn)
            now = datetime.now(timezone.utc).isoformat()
            for r in found["give"]:
                conn.execute("INSERT INTO j2_trades_given_words (trade_id, user_id, given, given_at) VALUES (?, ?, ?, ?)", (r["id"], r["user_id"], r["opening"], now))
                conn.execute("UPDATE j2_trades SET notes = ? WHERE id = ? AND user_id = ?", (r["opening"], r["id"], r["user_id"]))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return _said("give", found["give"], conn, found)
    finally:
        if own_conn:
            conn.close()


def take_back(conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    own_conn = conn is None
    conn = conn or get_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")
        try:
            rows = conn.execute("SELECT g.trade_id, g.user_id FROM j2_trades_given_words g JOIN j2_trades t ON t.id = g.trade_id AND t.user_id = +g.user_id "
                                "WHERE t.notes = g.given").fetchall()
            for r in rows:
                conn.execute("UPDATE j2_trades SET notes = NULL WHERE id = ? AND user_id = ?", (r["trade_id"], r["user_id"]))
                conn.execute("DELETE FROM j2_trades_given_words WHERE trade_id = ?", (r["trade_id"],))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return _said("take-back", rows, conn)
    finally:
        if own_conn:
            conn.close()


STEPS = {"count": count, "give": give, "take-back": take_back}

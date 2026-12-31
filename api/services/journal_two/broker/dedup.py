"""Duplicate detection between manually-entered trades and broker-imported
trades.

When a user has logged a trade by hand AND later connects the broker that
executed it, both rows exist. We never delete silently — instead we flag the
likely-same pairs (j2_broker_dup_flags) for the user to Merge or Dismiss.

Match heuristic (per user, across accounts): same symbol + side, with a
confidence score from how closely shares / entry-date / exit-date / prices
align. Pairs scoring >= THRESHOLD are flagged. A trade that was moved here from another
broker's account is compared with the brokers' trades and with the typed ones, and only the
very same numbers are asked about.

Merge keeps the BROKER trade (it carries the stable external_id, so it won't
re-duplicate on the next sync) and moves everything the member gave the typed
one onto it (hand_over.keep_one), then deletes the manual row.
Dismiss just records the user's decision; both rows stay.
"""

from __future__ import annotations

import math
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from typing import Any

from api.services.auth_db import get_connection
from api.services.journal_two import timeutil
from api.services.journal_two.broker import hand_over
from api.services.journal_two.trade_refs import FROM_A_BROKER

THRESHOLD = 0.70


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _days_apart(a: str, b: str) -> float:
    """999: one of them cannot be read. (One stamp without a time zone stopped the whole search until 2026-12-31.)"""
    apart = abs(timeutil.instant(a) - timeutil.instant(b)) / 86400.0
    return apart if math.isfinite(apart) else 999.0


def _close_ratio(a: float, b: float) -> float:
    hi = max(abs(a), abs(b), 1e-9)
    return max(0.0, 1.0 - abs(a - b) / hi)


def _date_score(a: str, b: str) -> float:
    d = _days_apart(a, b)
    if d <= 0.5:
        return 1.0
    if d >= 5:
        return 0.0
    return max(0.0, 1.0 - d / 5.0)


def confidence(manual: dict, broker: dict) -> float:
    """0..1 likelihood the two trades are the same. 0 if symbol/side differ."""
    if manual["symbol"] != broker["symbol"] or manual["side"] != broker["side"]:
        return 0.0
    sh = _close_ratio(manual["shares"], broker["shares"])
    ed = _date_score(manual["entry_date"], broker["entry_date"])
    xd = _date_score(manual["exit_date"], broker["exit_date"])
    ep = _close_ratio(manual["entry_price"], broker["entry_price"])
    xp = _close_ratio(manual["exit_price"], broker["exit_price"])
    return round(0.30 * sh + 0.20 * ed + 0.20 * xd + 0.15 * ep + 0.15 * xp, 3)


def _load_trades(conn, user_id):
    rows = conn.execute(
        """
        SELECT id, symbol, side, shares, entry_price, entry_date, exit_price,
               exit_date, source, setup, notes, original_stop, mistake_tags,
               emotion_tags
          FROM j2_trades WHERE user_id = ?
        """,
        (user_id,),
    ).fetchall()
    manual, broker = [], []
    for r in rows:
        d = {k: r[k] for k in r.keys()}
        (broker if r["source"] == "broker" else manual).append(d)
    return manual, broker


def scan_for_duplicates(user_id: str, conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    """Find likely manual↔broker duplicate pairs and upsert pending flags.
    Idempotent (UNIQUE on user_id+manual+broker). Returns {flagged}."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        manual, broker = _load_trades(conn, user_id)
        if not manual:
            return {"flagged": 0}
        flagged = 0
        # Only a broker trade of the same symbol and side can match (`confidence` is 0 for any
        # other), so each hand-entered trade is scored against that bucket alone: a 5,000-row
        # import against a 5,000-trade broker book is thousands of scores, not 25 million.
        by_key: dict[tuple, list[dict]] = {}
        for b in broker:
            by_key.setdefault((b["symbol"], b["side"]), []).append(b)
        moved: dict[tuple, list[dict]] = {}      # until 2026-12-30 one typed in beside a moved one counted twice, and nobody asked
        for m in manual:
            if m["source"] == "moved":
                moved.setdefault((m["symbol"], m["side"]), []).append(m)
        # every pair already flagged, in any state (pending, merged, dismissed): one read
        seen = {(r["manual_trade_id"], r["broker_trade_id"]) for r in conn.execute(
            "SELECT manual_trade_id, broker_trade_id FROM j2_broker_dup_flags WHERE user_id = ?",
            (user_id,)).fetchall()}
        for m in manual:
            key = (m["symbol"], m["side"])
            for b in (*by_key.get(key, ()), *(moved.get(key, ()) if m["source"] != "moved" else ())):
                # A broker sent the moved one too. It is there twice only if that broker was linked again and sent it once more, or if it is
                # typed in as well, and then its numbers are the same. The same idea in two accounts is two trades, and "Keep one" would take
                # one away.
                if "moved" in (m["source"], b["source"]) and any(abs(m[k] - b[k]) > 0.005 for k in ("shares", "entry_price", "exit_price")):
                    continue
                c = confidence(m, b)
                if c < THRESHOLD:
                    continue
                if (m["id"], b["id"]) in seen:
                    continue
                conn.execute(
                    "INSERT INTO j2_broker_dup_flags "
                    "(id, user_id, manual_trade_id, broker_trade_id, confidence, status, created_at) "
                    "VALUES (?, ?, ?, ?, ?, 'pending', ?)",
                    (str(uuid.uuid4()), user_id, m["id"], b["id"], c, _now_iso()),
                )
                flagged += 1
        conn.commit()
        return {"flagged": flagged}
    finally:
        if owned:
            conn.close()


#: members with a scan thread running (one at a time each; a second ask while one runs is
#: remembered and run once more when it ends, so the newest trade is never missed).
_scanning: dict[str, bool] = {}
_scan_lock = threading.Lock()


def _scan_worker(user_id: str, scan) -> None:
    while True:
        try:
            scan(user_id)
        except Exception:  # noqa: BLE001 -- a duplicate flag is advice; never an error to anyone
            pass
        with _scan_lock:
            if _scanning.get(user_id):
                _scanning[user_id] = False        # asked again while running: once more
                continue
            _scanning.pop(user_id, None)
            return


def scan_soon(user_id: str, *, scan=None, start=None) -> bool:
    """Flag likely duplicates right after a hand entry or a file import, OFF the request path.
    Until 2026-12-09 only a broker sync ran the scan, so a trade typed in after its broker copy
    had synced sat unflagged until the next sync. True when a thread was started; False when
    one is already running for this member (it will run once more). `scan`/`start` are for tests."""
    with _scan_lock:
        if user_id in _scanning:
            _scanning[user_id] = True
            return False
        _scanning[user_id] = False
    t = threading.Thread(target=_scan_worker, args=(user_id, scan or scan_for_duplicates),
                         daemon=True, name="j2-dup-scan")
    (start or (lambda th: th.start()))(t)
    return True


def list_flags(user_id: str, status: str = "pending",
               conn: sqlite3.Connection | None = None) -> list[dict[str, Any]]:
    """Pending dup flags with a summary of both trades for side-by-side review."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        flags = conn.execute(
            "SELECT * FROM j2_broker_dup_flags WHERE user_id = ? AND status = ? "
            "ORDER BY confidence DESC, created_at DESC",
            (user_id, status),
        ).fetchall()
        out = []
        for f in flags:
            m = _trade_summary(conn, user_id, f["manual_trade_id"])
            b = _trade_summary(conn, user_id, f["broker_trade_id"])
            if m is None or b is None:
                continue  # one side deleted since flagging — stale flag, skip
            out.append({
                "id": f["id"], "confidence": f["confidence"], "status": f["status"],
                "manual": m, "broker": b, "createdAt": f["created_at"],
            })
        return out
    finally:
        if owned:
            conn.close()


def _trade_summary(conn, user_id, trade_id):
    r = conn.execute(
        "SELECT id, symbol, side, shares, entry_price, entry_date, exit_price, "
        "exit_date, pnl_dollar, setup, notes, source FROM j2_trades "
        "WHERE id = ? AND user_id = ?",
        (trade_id, user_id),
    ).fetchone()
    if r is None:
        return None
    return {k: r[k] for k in r.keys()}


class DupFlagError(Exception):
    pass


def resolve_flag(user_id: str, flag_id: str, action: str,
                 conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    """action='merge' → what the member gave the manual trade moves onto the broker
    trade (which keeps its external_id, so no re-duplication) and the
    manual row goes. action='dismiss' → just record the decision. Both idempotent-ish
    (a resolved flag won't re-resolve)."""
    if action not in ("merge", "dismiss"):
        raise DupFlagError("action must be 'merge' or 'dismiss'")
    files: list[tuple[str, str]] = []
    owned = conn is None
    conn = conn or get_connection()
    try:
        f = conn.execute(
            "SELECT * FROM j2_broker_dup_flags WHERE id = ? AND user_id = ?",
            (flag_id, user_id),
        ).fetchone()
        if f is None:
            raise DupFlagError("flag not found")
        if f["status"] != "pending":
            return {"id": flag_id, "status": f["status"], "noop": True}

        conn.execute("BEGIN IMMEDIATE")
        try:
            if action == "merge":
                typed, kept = (conn.execute("SELECT * FROM j2_trades WHERE id = ? AND user_id = ?", (i, user_id)).fetchone()
                               for i in (f["manual_trade_id"], f["broker_trade_id"]))
                if kept is None or kept["source"] not in FROM_A_BROKER:
                    raise DupFlagError("Your broker's trade is no longer there. Nothing was deleted.")
                if typed is not None:
                    now, files = hand_over.keep_one(conn, user_id, dict(typed), dict(kept))
                    # Another pair with the typed one is no question any more; one with the broker's goes on under the id it has now.
                    conn.execute("DELETE FROM j2_broker_dup_flags WHERE user_id = ? AND manual_trade_id = ? AND id != ? AND status = 'pending'",
                                 (user_id, typed["id"], flag_id))
                    for side in ("broker_trade_id", "manual_trade_id"):      # a moved one stands on either
                        conn.execute(f"UPDATE OR IGNORE j2_broker_dup_flags SET {side} = ? WHERE user_id = ? AND {side} = ?", (now, user_id, kept["id"]))
                new_status = "merged"
            else:
                new_status = "dismissed"
            conn.execute(
                "UPDATE j2_broker_dup_flags SET status = ? WHERE id = ? AND user_id = ?",
                (new_status, flag_id, user_id),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        hand_over.move_files(user_id, files)
        return {"id": flag_id, "status": new_status}
    finally:
        if owned:
            conn.close()

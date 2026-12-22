"""The SnapTrade half of an account deletion, made durable (Lane X, 2026-12-21).

⛔ THE GAP THIS CLOSES. Deleting an account deletes the member's SnapTrade user at SnapTrade (which
revokes every brokerage connection and erases what SnapTrade holds for them). Until this module that
was ONE best-effort call inside the deletion: if SnapTrade was down, rate-limited or not configured at
that moment, the call failed, the local rows that named the SnapTrade user were already deleted, and
nothing ever tried again. The member's brokerage link stayed alive at the third party for good.

What happens now:
  * BEFORE the local broker rows are deleted, the member's SnapTrade user id is written to
    `j2_broker_pending_revokes`, in the SAME transaction as those deletes (`enqueue_for_user`). Both
    deletion paths do it: the live one (`service.purge_on_account_deletion`) and the database half a
    restored backup replays (`account_purge.purge_user_rows`), so a restore that brings a deleted
    member's broker row back queues their revoke again;
  * the deletion still tries the revoke at once. SnapTrade accepting it is recorded (`accepted_at`),
    not trusted as done: SnapTrade deletes a user asynchronously;
  * `run_due` (every 30 minutes, one at a time) finishes the job. A row leaves the table only when
    SnapTrade's own list of our users no longer holds that id. Until then the revoke is sent again,
    with a backoff that grows to `MAX_BACKOFF_S`, and ops is pinged once per row after `ALERT_AFTER`
    tries. Every step is idempotent: deleting a user SnapTrade no longer has is confirmed by the list.

What a row holds: the SnapTrade user id (which is the member's own account id: `register_user` passes
it), four timestamps and counters, and the last error text. Nothing else. It exists only until the
third party confirms, which is the reason it may outlive the account by minutes or, during a SnapTrade
outage, by however long the outage lasts.

With `SNAPTRADE_CLIENT_ID` / `SNAPTRADE_CONSUMER_KEY` unset the job does nothing and rows wait.
"""
from __future__ import annotations

import asyncio
import logging
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any

log = logging.getLogger("broker_sync")

TABLE = "j2_broker_pending_revokes"
INTERVAL_MINUTES = 30
#: A revoke SnapTrade accepted is checked against its user list on the next tick; if the user is still
#: listed this long after it was accepted, the revoke is sent again.
RESEND_AFTER_S = 6 * 3600
BASE_BACKOFF_S = INTERVAL_MINUTES * 60
MAX_BACKOFF_S = 6 * 3600
#: Tries before ops is told, once per row. The retries go on after that.
ALERT_AFTER = 6
BATCH = 25

#: A literal, so the account-deletion census (tests/test_alert_erasure.py) reads the table and its column.
_SCHEMA = """
CREATE TABLE IF NOT EXISTS j2_broker_pending_revokes (
  snaptrade_user_id TEXT PRIMARY KEY,
  requested_at      TEXT NOT NULL,
  accepted_at       TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  next_attempt_at   TEXT,
  last_error        TEXT,
  alerted           INTEGER NOT NULL DEFAULT 0
)
"""


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse(text: str | None) -> datetime | None:
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc) if text else None
    except ValueError:
        return None


def ensure_table(conn: sqlite3.Connection) -> None:
    conn.execute(_SCHEMA)


def enqueue_for_user(conn: sqlite3.Connection, user_id: str, *, now: datetime | None = None) -> str | None:
    """Queue the revoke of this member's SnapTrade user, if they have one. Does NOT commit: the row rides
    the caller's transaction, the one that deletes `j2_broker_users`. Returns the SnapTrade user id."""
    try:
        row = conn.execute("SELECT snaptrade_user_id FROM j2_broker_users WHERE user_id = ?",
                           (user_id,)).fetchone()
    except sqlite3.OperationalError as e:
        if "no such table" in str(e).lower():
            return None
        raise
    snap_uid = (row[0] if row else None) or None
    if not snap_uid:
        return None
    ensure_table(conn)
    conn.execute(f"INSERT OR IGNORE INTO {TABLE} (snaptrade_user_id, requested_at) VALUES (?, ?)",
                 (str(snap_uid), _iso(now or datetime.now(timezone.utc))))
    return str(snap_uid)


def mark_accepted(conn: sqlite3.Connection, snap_uid: str, *, now: datetime | None = None) -> None:
    """SnapTrade accepted the revoke. The row stays until its user list confirms it (`run_due`)."""
    now = now or datetime.now(timezone.utc)
    conn.execute(f"UPDATE {TABLE} SET accepted_at = ?, attempts = attempts + 1, last_error = NULL, "
                 f"next_attempt_at = ? WHERE snaptrade_user_id = ?",
                 (_iso(now), _iso(now + timedelta(seconds=BASE_BACKOFF_S)), snap_uid))


def mark_failed(conn: sqlite3.Connection, snap_uid: str, error: str, *, now: datetime | None = None) -> None:
    now = now or datetime.now(timezone.utc)
    row = conn.execute(f"SELECT attempts FROM {TABLE} WHERE snaptrade_user_id = ?", (snap_uid,)).fetchone()
    attempts = (row[0] if row else 0) + 1
    wait = min(BASE_BACKOFF_S * (2 ** max(0, attempts - 1)), MAX_BACKOFF_S)
    conn.execute(f"UPDATE {TABLE} SET attempts = ?, last_error = ?, next_attempt_at = ? "
                 f"WHERE snaptrade_user_id = ?",
                 (attempts, str(error)[:300], _iso(now + timedelta(seconds=wait)), snap_uid))


def pending(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    try:
        cur = conn.execute(f"SELECT snaptrade_user_id, requested_at, accepted_at, attempts, next_attempt_at, "
                           f"last_error, alerted FROM {TABLE} ORDER BY requested_at")
    except sqlite3.OperationalError:
        return []
    cols = [c[0] for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


async def _work(due: list[dict[str, Any]], now: datetime) -> dict[str, Any]:
    """The network half of one tick: SnapTrade's list of our users (one call), then one revoke per row
    that still needs sending. Returns what happened per id; writes nothing."""
    from api.services.journal_two.broker import snaptrade_client as snap
    listed: set[str] | None
    try:
        listed = {str(u) for u in await snap.list_users()}
    except Exception as e:  # noqa: BLE001 -- the list is the confirmation, not a precondition
        log.warning("SnapTrade user list unavailable; pending revokes stay queued: %s", e)
        listed = None
    out: dict[str, Any] = {}
    for row in due:
        uid = row["snaptrade_user_id"]
        if listed is not None and uid not in listed:
            out[uid] = ("confirmed", None)
            continue
        accepted = _parse(row["accepted_at"])
        if accepted and (now - accepted).total_seconds() < RESEND_AFTER_S:
            out[uid] = ("waiting", None)          # accepted; SnapTrade has not finished, or the list is down
            continue
        try:
            await snap.delete_user(uid)
            out[uid] = ("accepted", None)
        except Exception as e:  # noqa: BLE001 -- recorded and retried
            out[uid] = ("failed", f"{type(e).__name__}: {e}")
    return out


def run_due(now: datetime | None = None, ping=None, conn: sqlite3.Connection | None = None) -> dict[str, Any]:
    """Send, re-send and confirm every due revoke. Never raises."""
    report = {"confirmed": 0, "accepted": 0, "waiting": 0, "failed": 0, "skipped": None}
    now = now or datetime.now(timezone.utc)
    own = conn is None
    try:
        from api.services.journal_two.broker import snaptrade_client as snap
        if own:
            from api.services.auth_db import get_connection
            conn = get_connection()
        try:
            due = [r for r in pending(conn)
                   if not r["next_attempt_at"] or (_parse(r["next_attempt_at"]) or now) <= now][:BATCH]
            if not due:
                return report
            if not snap.is_configured():
                report["skipped"] = "not-configured"
                return report
            results = asyncio.run(_work(due, now))
            for row in due:
                uid = row["snaptrade_user_id"]
                what, error = results.get(uid, ("failed", "no result"))
                report[what] += 1
                if what == "confirmed":
                    conn.execute(f"DELETE FROM {TABLE} WHERE snaptrade_user_id = ?", (uid,))
                elif what == "accepted":
                    mark_accepted(conn, uid, now=now)
                elif what == "waiting":
                    conn.execute(f"UPDATE {TABLE} SET next_attempt_at = ? WHERE snaptrade_user_id = ?",
                                 (_iso(now + timedelta(seconds=BASE_BACKOFF_S)), uid))
                else:
                    mark_failed(conn, uid, error or "", now=now)
                    if row["attempts"] + 1 >= ALERT_AFTER and not row["alerted"]:
                        conn.execute(f"UPDATE {TABLE} SET alerted = 1 WHERE snaptrade_user_id = ?", (uid,))
                        _ping(ping, f"A deleted account's SnapTrade link is still not revoked after "
                                    f"{row['attempts'] + 1} tries (it keeps retrying): {str(error)[:200]}")
            conn.commit()
        finally:
            if own and conn is not None:
                conn.close()
    except Exception as e:  # noqa: BLE001 -- a scheduler job never raises
        log.warning("pending SnapTrade revokes tick failed: %s", e)
        report["skipped"] = f"error: {type(e).__name__}"
    return report


def _ping(ping, text: str) -> None:
    try:
        if ping is not None:
            ping(text)
            return
        from api.services import account_deletion
        account_deletion._ops_ping(text)
    except Exception:  # noqa: BLE001
        pass


def register_jobs(scheduler) -> None:
    from apscheduler.triggers.interval import IntervalTrigger
    scheduler.add_job(run_due, IntervalTrigger(minutes=INTERVAL_MINUTES), id="broker_pending_revokes",
                      replace_existing=True, max_instances=1, coalesce=True, misfire_grace_time=600)

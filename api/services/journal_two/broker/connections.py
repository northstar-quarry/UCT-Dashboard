"""Broker-connection persistence + SnapTrade↔j2_account mapping.

This module is the DB layer for broker sync. It is provider-agnostic and
synchronous (testable against an in-memory SQLite). The SnapTrade network
calls live in `snaptrade_client`; the async orchestration that ties them
together lives in `sync` / the router.

Tables: j2_broker_users (one SnapTrade identity per UCT user, encrypted
secret) and j2_broker_accounts (each connected brokerage account mapped
1:1 to a j2_accounts row).
"""

from __future__ import annotations

import contextlib
import json
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from api.services.auth_db import get_connection
from api.services import crypto_box
from api.services.journal_two import accounts as accounts_service, timeutil
from api.services.journal_two.broker import fill_match


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── Broker user (SnapTrade identity) ─────────────────────────────────────────

def save_broker_user(
    user_id: str,
    snaptrade_user_id: str,
    user_secret: str,
    conn: sqlite3.Connection | None = None,
    *,
    record_consent: bool = True,
) -> None:
    """Upsert the user's SnapTrade identity, encrypting the secret at rest.
    Sets consent_at on first save (or when record_consent and currently null)."""
    enc = crypto_box.encrypt(user_secret)
    owned = conn is None
    conn = conn or get_connection()
    try:
        now = _now_iso()
        existing = conn.execute(
            "SELECT user_id, consent_at FROM j2_broker_users WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        if existing is None:
            conn.execute(
                """
                INSERT INTO j2_broker_users
                    (user_id, snaptrade_user_id, user_secret_enc, consent_at,
                     created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (user_id, snaptrade_user_id, enc,
                 now if record_consent else None, now, now),
            )
        else:
            consent = existing["consent_at"]
            if record_consent and not consent:
                consent = now
            conn.execute(
                """
                UPDATE j2_broker_users
                   SET snaptrade_user_id = ?, user_secret_enc = ?,
                       consent_at = ?, updated_at = ?
                 WHERE user_id = ?
                """,
                (snaptrade_user_id, enc, consent, now, user_id),
            )
        conn.commit()
    finally:
        if owned:
            conn.close()


def get_broker_user(
    user_id: str,
    conn: sqlite3.Connection | None = None,
) -> dict[str, Any] | None:
    """Return {snaptradeUserId, userSecret, consentAt} with the secret
    DECRYPTED, or None if the user has no SnapTrade identity.

    Raises crypto_box.CryptoBoxError if the stored secret cannot be
    decrypted (encryption key lost/rotated) — caller should mark the
    connection broken and prompt reconnect, not crash."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM j2_broker_users WHERE user_id = ?", (user_id,)
        ).fetchone()
        if row is None:
            return None
        secret = crypto_box.decrypt(row["user_secret_enc"])
        return {
            "userId": row["user_id"],
            "snaptradeUserId": row["snaptrade_user_id"],
            "userSecret": secret,
            "consentAt": row["consent_at"],
        }
    finally:
        if owned:
            conn.close()


def has_broker_user(user_id: str, conn: sqlite3.Connection | None = None) -> bool:
    owned = conn is None
    conn = conn or get_connection()
    try:
        return conn.execute(
            "SELECT 1 FROM j2_broker_users WHERE user_id = ?", (user_id,)
        ).fetchone() is not None
    finally:
        if owned:
            conn.close()


def _own_clocks_wait(conn: sqlite3.Connection, user_id: str, link: sqlite3.Row) -> None:
    """Under the account, for its next link: when each record that has the day alone was filled, with its price and by itself. By its words
    alone (activities_store.prune_provisional) two sales of as many on one day had one clock between them, and the second stood before its
    own purchase."""
    clocks = {}
    for r in conn.execute("SELECT f.record_id, f.filled_at, a.raw_json FROM j2_broker_fill_records f JOIN j2_broker_activities a "
                          "ON a.user_id = f.user_id AND a.external_id = f.record_id WHERE f.user_id = ? AND f.broker_account_id = ? "
                          "AND f.filled_at NOT LIKE '%T00:00:00%' AND a.occurred_at LIKE '%T00:00:00%'", (user_id, link["id"])).fetchall():
        with contextlib.suppress(TypeError, ValueError):
            name = f"{fill_match.clock_key(json.loads(r['raw_json']), priced=True)}|{r['record_id']}"
            clocks[name] = min(clocks.get(name, r["filled_at"]), r["filled_at"], key=timeutil.instant)
    conn.executemany("INSERT OR REPLACE INTO j2_broker_precise_times (user_id, broker_account_id, match_key, precise_ts) VALUES (?, ?, ?, ?)",
                     [(user_id, link["j2_account_id"], name, clock) for name, clock in clocks.items()])


def end_link(conn: sqlite3.Connection, broker_account_id: str, how: str) -> None:
    """Remove one link. Which one it was, and `how` it ended ('account deleted' or 'disconnected'), stays in j2_broker_links_gone: in the
    same transaction, which is the caller's."""
    conn.execute("INSERT OR REPLACE INTO j2_broker_links_gone (user_id, broker_account_id, snaptrade_account_id, j2_account_id, how, gone_at) "
                 "SELECT user_id, id, snaptrade_account_id, j2_account_id, ?, ? FROM j2_broker_accounts WHERE id = ?", (how, _now_iso(), broker_account_id))
    conn.execute("DELETE FROM j2_broker_accounts WHERE id = ?", (broker_account_id,))


def deleted_here(user_id: str, conn: sqlite3.Connection | None = None) -> set[str]:
    """SnapTrade's ids of the accounts that the member has deleted in the journal while their broker stayed connected."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        return {r[0] for r in conn.execute(
            "SELECT g.snaptrade_account_id FROM j2_broker_links_gone g WHERE g.user_id = ? AND g.how = 'account deleted' AND NOT EXISTS "
            "(SELECT 1 FROM j2_broker_accounts b WHERE b.user_id = g.user_id AND b.snaptrade_account_id = g.snaptrade_account_id)", (user_id,))}
    finally:
        if owned:
            conn.close()


def delete_broker_user(user_id: str, conn: sqlite3.Connection | None = None, *, fills_wait: bool = True) -> None:
    """Remove the SnapTrade identity + every broker-account mapping + the
    per-connection derived ledgers (raw activities, daily equity snapshots,
    cash flows) for this user. Does NOT delete imported trades — that's a
    separate, explicit choice in the disconnect flow.

    The derived ledgers are keyed on `broker_account_id`, so once the mapping
    rows go they can never be read again (a reconnect mints fresh ids) — they
    are dead weight that accumulates on every disconnect/reconnect cycle.

    `fills_wait`: all but the fills of this last week that the broker has not booked yet. They wait under the account for its next link
    (`map_snaptrade_account`): that one's history has them tomorrow at the earliest, and nobody looks for fills after the close. Until
    2026-12-30 they went too. Linked again on the evening of a sale, what was sold that day was open again; and the two parts of a
    position, sold one by one, were one trade with the words of both. With them wait the clocks of a broker that sends the day alone:
    its history does not have them, and every earlier trade was without its time of day."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        conn.execute("BEGIN IMMEDIATE")      # it reads first: see activities_store.store_activities
        for link in conn.execute("SELECT * FROM j2_broker_accounts WHERE user_id = ?", (user_id,)).fetchall():
            _keep_label(conn, link["j2_account_id"], link)
            if fills_wait:
                conn.execute("UPDATE j2_broker_activities SET broker_account_id = ? WHERE user_id = ? AND broker_account_id = ? "
                             "AND external_id LIKE 'intraday:%'", (link["j2_account_id"], user_id, link["id"]))
                conn.execute("UPDATE OR REPLACE j2_broker_precise_times SET broker_account_id = ? WHERE user_id = ? AND broker_account_id = ?",
                             (link["j2_account_id"], user_id, link["id"]))
                _own_clocks_wait(conn, user_id, link)
            end_link(conn, link["id"], "disconnected")
        # and an account that was deleted before comes with the broker when the member connects it again
        conn.execute("UPDATE j2_broker_links_gone SET how = 'disconnected' WHERE user_id = ?", (user_id,))
        conn.execute(
            "DELETE FROM j2_broker_activities WHERE user_id = ? AND NOT (? AND external_id LIKE 'intraday:%' AND COALESCE(occurred_at, '') >= ? "
            "AND broker_account_id IN (SELECT id FROM j2_accounts WHERE user_id = ?))",
            (user_id, fills_wait, (datetime.now(timezone.utc) - timedelta(days=7)).isoformat(), user_id))
        if not fills_wait:
            conn.execute("DELETE FROM j2_broker_precise_times WHERE user_id = ?", (user_id,))
        for table in ("j2_broker_equity_snapshots", "j2_broker_cash_flows", "j2_broker_fill_records"):
            try:
                conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))
            except sqlite3.OperationalError:
                pass  # table absent in this schema revision
        conn.execute("DELETE FROM j2_broker_users WHERE user_id = ?", (user_id,))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        if owned:
            conn.close()


# ── SnapTrade account → our fields ───────────────────────────────────────────

def _mask_number(raw: Any) -> str | None:
    """Keep only the last 4 chars of an account number. SnapTrade may
    already mask it; we mask again defensively so we never store a full
    account number."""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    tail = s[-4:]
    return f"••{tail}"


def summarize_account(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize a raw SnapTrade account dict into the fields we persist.
    Defensive about field names across SDK versions."""
    institution = raw.get("institution_name") or raw.get("brokerage")
    auth = raw.get("brokerage_authorization")
    if not institution and isinstance(auth, dict):
        # Connection object can carry the brokerage name nested.
        brk = auth.get("brokerage")
        if isinstance(brk, dict):
            institution = brk.get("name") or brk.get("display_name")
        institution = institution or auth.get("name")
    # balance/currency may be nested under balance/total
    currency = None
    bal = raw.get("balance")
    if isinstance(bal, dict):
        cur = bal.get("total") or {}
        if isinstance(cur, dict):
            currency = cur.get("currency")
    meta = raw.get("meta") if isinstance(raw.get("meta"), dict) else {}
    return {
        "snaptrade_account_id": raw.get("id"),
        "brokerage_name": institution or meta.get("brokerage_name"),
        "account_number_masked": _mask_number(raw.get("number")),
        "account_type": raw.get("raw_type") or raw.get("type") or meta.get("type"),
        "currency": currency,
        "name": raw.get("name") or institution or "Brokerage account",
    }


def authorization_disabled(raw_account: dict[str, Any]) -> bool | None:
    """Best-effort read of the SnapTrade brokerage-authorization "disabled"
    (token-expiry) flag from a raw account dict — the Sync Trust Center's
    token-expiry hook (Task B6).

    Returns True/False ONLY when the `brokerage_authorization` value is a
    nested object that actually carries `disabled`/`disabled_date`; returns
    None when the flag isn't exposed. On the current SnapTrade plan the
    account's `brokerage_authorization` is just the authorization id STRING —
    the `disabled`/`disabled_date` fields live on the separate Authorization
    resource (`list_brokerage_authorizations`), which we neither fetch here
    nor have a column to persist. So in practice this returns None and
    `trust_summary` emits only 'ok'/'broken'.

    # TODO: SnapTrade authorization.disabled is not available on the account
    # object on the current plan. Promoting tokenState 'ok' → 'expiring' needs
    # (a) an authorizations fetch and (b) a persisted column — both out of B6.
    """
    if not isinstance(raw_account, dict):
        return None
    auth = raw_account.get("brokerage_authorization")
    if isinstance(auth, dict):
        if auth.get("disabled") is not None:
            return bool(auth.get("disabled"))
        if auth.get("disabled_date"):
            return True
    return None


def token_state(
    *, account_status: str, authorization_disabled: bool | None = None
) -> str:
    """Coarse token health for the Trust Center: 'broken' | 'expiring' | 'ok'.

    'broken'   → the connection needs a reconnect (account status='broken').
    'expiring' → the brokerage authorization is flagged disabled/near-expiry,
                 IF that data was capturable (see `authorization_disabled` —
                 not exposed on the current plan, so never emitted from the
                 DB-read path; the branch exists for when it becomes available).
    'ok'       → default.
    """
    if account_status == "broken":
        return "broken"
    if authorization_disabled:
        return "expiring"
    return "ok"


# ── Broker account mapping ───────────────────────────────────────────────────

_BROKER_COLORS = [
    "blue", "purple", "teal", "magenta", "orange", "lime",
    "cyan", "pink", "slate", "sky", "emerald", "amber",
]


def _next_color(user_id: str, conn: sqlite3.Connection) -> str:
    used = {
        r["color"]
        for r in conn.execute(
            "SELECT color FROM j2_accounts WHERE user_id = ?", (user_id,)
        ).fetchall()
    }
    for c in _BROKER_COLORS:
        if c not in used:
            return c
    return "slate"


def list_broker_accounts(
    user_id: str, conn: sqlite3.Connection | None = None
) -> list[dict[str, Any]]:
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM j2_broker_accounts WHERE user_id = ? ORDER BY created_at ASC",
            (user_id,),
        ).fetchall()
        return [_row_to_broker_account(r) for r in rows]
    finally:
        if owned:
            conn.close()


def get_broker_account(
    user_id: str, broker_account_id: str, conn: sqlite3.Connection | None = None
) -> dict[str, Any] | None:
    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM j2_broker_accounts WHERE id = ? AND user_id = ?",
            (broker_account_id, user_id),
        ).fetchone()
        return _row_to_broker_account(row) if row else None
    finally:
        if owned:
            conn.close()


def list_all_sync_enabled_accounts(
    conn: sqlite3.Connection | None = None,
) -> list[dict[str, Any]]:
    """Every sync-enabled account across ALL users (any status). Used by the
    Recent Orders poll, which filters status itself."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM j2_broker_accounts WHERE sync_enabled = 1"
        ).fetchall()
        return [_row_to_broker_account(r) for r in rows]
    finally:
        if owned:
            conn.close()


def list_due_accounts(
    interval_minutes: int, conn: sqlite3.Connection | None = None
) -> list[dict[str, Any]]:
    """All sync-enabled, active broker accounts (across ALL users) whose last
    sync is older than `interval_minutes` (or never synced). Used by the
    background scheduler. Excludes 'broken' (needs reconnect) + 'disabled'."""
    from datetime import timedelta
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=interval_minutes)).isoformat()
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            """
            SELECT * FROM j2_broker_accounts
             WHERE sync_enabled = 1 AND status = 'active'
               AND (last_sync_at IS NULL OR last_sync_at < ?)
             ORDER BY (last_sync_at IS NOT NULL), last_sync_at ASC
            """,
            (cutoff,),
        ).fetchall()
        return [_row_to_broker_account(r) for r in rows]
    finally:
        if owned:
            conn.close()


def map_snaptrade_account(
    user_id: str,
    raw_account: dict[str, Any],
    conn: sqlite3.Connection | None = None,
    *,
    starting_balance: float = 1.0,
) -> dict[str, Any]:
    """Ensure a j2_broker_accounts row exists for this SnapTrade account,
    creating a matching j2_account (balance_source='broker') the first
    time. Idempotent on (user_id, snaptrade_account_id). Returns the
    broker-account dict.

    `starting_balance` seeds the new j2_account; for broker accounts the
    real equity comes from the balance sync and the resolver prefers it,
    so this is only a placeholder until the first balance pull."""
    summary = summarize_account(raw_account)
    snap_id = summary["snaptrade_account_id"]
    if not snap_id:
        raise ValueError("SnapTrade account missing id")

    owned = conn is None
    conn = conn or get_connection()
    try:
        existing = conn.execute(
            "SELECT * FROM j2_broker_accounts WHERE user_id = ? AND snaptrade_account_id = ?",
            (user_id, snap_id),
        ).fetchone()
        if existing:
            # Refresh descriptive fields (broker may have updated them).
            conn.execute(
                """
                UPDATE j2_broker_accounts
                   SET brokerage_name = ?, account_number_masked = ?,
                       account_type = ?, currency = ?, updated_at = ?
                 WHERE id = ?
                """,
                (summary["brokerage_name"], summary["account_number_masked"],
                 summary["account_type"], summary["currency"], _now_iso(),
                 existing["id"]),
            )
            # Keep the re-attach ref current (also backfills accounts mapped
            # before the column existed — without it their first disconnect
            # would still strand them into a duplicate on reconnect).
            try:
                conn.execute(
                    "UPDATE j2_accounts SET snaptrade_account_ref = ? "
                    "WHERE id = ? AND user_id = ? AND "
                    "(snaptrade_account_ref IS NULL OR snaptrade_account_ref <> ?)",
                    (snap_id, existing["j2_account_id"], user_id, snap_id),
                )
                _keep_label(conn, existing["j2_account_id"], summary)
            except sqlite3.OperationalError:
                pass  # pre-migration schema
            conn.commit()
            return _row_to_broker_account(
                conn.execute("SELECT * FROM j2_broker_accounts WHERE id = ?",
                             (existing["id"],)).fetchone()
            )

        # No live mapping. Before creating a fresh account, look for the one
        # this SnapTrade account previously owned — a disconnect drops the
        # mapping but leaves the account (reverted to manual) when it still
        # holds trades. Re-attaching keeps the member's history in ONE account
        # instead of splitting it across "Robinhood ••2364" and "… (2)".
        j2_id = _reattachable_account_id(user_id, summary, conn)
        if j2_id is None:
            acct_name = _unique_account_name(user_id, summary, conn)
            j2_id = accounts_service.create_account(
                user_id,
                {
                    "name": acct_name,
                    "color": _next_color(user_id, conn),
                    "broker": summary["brokerage_name"] or "Brokerage",
                    "startingBalance": float(starting_balance),
                },
                conn=conn,
            )["id"]
        # Mark it broker-sourced so the balance resolver uses real equity, and
        # stamp the ref so a future reconnect can find it again.
        conn.execute(
            "UPDATE j2_accounts SET balance_source = 'broker', "
            "snaptrade_account_ref = ?, updated_at = ? WHERE id = ? AND user_id = ?",
            (snap_id, _now_iso(), j2_id, user_id),
        )
        _keep_label(conn, j2_id, summary)

        new_id = str(uuid.uuid4())
        now = _now_iso()
        conn.execute(
            """
            INSERT INTO j2_broker_accounts
                (id, user_id, snaptrade_account_id, brokerage_name,
                 account_number_masked, account_type, currency, j2_account_id,
                 sync_enabled, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', ?, ?)
            """,
            (new_id, user_id, snap_id, summary["brokerage_name"],
             summary["account_number_masked"], summary["account_type"],
             summary["currency"], j2_id, now, now),
        )
        for table in ("j2_broker_activities", "j2_broker_precise_times"):      # the fills and clocks that waited for this link (`delete_broker_user`)
            conn.execute(f"UPDATE OR REPLACE {table} SET broker_account_id = ? WHERE user_id = ? AND broker_account_id = ?", (new_id, user_id, j2_id))
        conn.commit()
        return _row_to_broker_account(
            conn.execute("SELECT * FROM j2_broker_accounts WHERE id = ?", (new_id,)).fetchone()
        )
    finally:
        if owned:
            conn.close()


def _reattachable_account_id(
    user_id: str, summary: dict[str, Any], conn: sqlite3.Connection
) -> str | None:
    """The j2_account this brokerage account previously owned, if it is still
    around and not already claimed by a live mapping: the one with SnapTrade's
    id for it, else the one of its broker and number. A member who
    disconnects is deleted at SnapTrade, and the same account can have another
    id there when they link it again: until 2026-12-30 it then became a second
    one here, "… (2)", with the whole history once more. Returns None on a
    schema without the ref column (pre-migration), so mapping still works."""
    ways = [("a.snaptrade_account_ref = ?", summary["snaptrade_account_id"])]
    if summary["account_number_masked"]:      # the broker's name alone would be any account there
        # The name it bears here is only asked of one that was disconnected before we kept the other: its member may have changed it.
        ways.append(("a.snaptrade_account_ref IS NOT NULL AND COALESCE(a.broker_label, a.name) = ?", _account_name(summary)))
    try:
        for which, value in ways:
            row = conn.execute(
                f"""
                SELECT a.id FROM j2_accounts a
                 WHERE a.user_id = ? AND {which}
                   AND NOT EXISTS (SELECT 1 FROM j2_broker_accounts b
                                    WHERE b.j2_account_id = a.id)
                 ORDER BY a.created_at ASC LIMIT 1
                """,
                (user_id, value),
            ).fetchone()
            if row:
                return row["id"]
    except sqlite3.OperationalError:
        pass
    return None


def integrity_report(conn: sqlite3.Connection | None = None) -> dict[str, int]:
    """Count the two ways the account↔mapping link can rot. Both were
    invisible until a member noticed a wrong number on screen.

    orphanedAccounts  — j2_account still flagged 'broker' with no mapping:
                        renders frozen balances nothing can refresh.
    danglingMappings  — mapping pointing at a deleted j2_account: a reconnect
                        matches it, skips account creation, and every balance
                        write silently updates zero rows.
    """
    owned = conn is None
    conn = conn or get_connection()
    try:
        orphaned = conn.execute(
            "SELECT COUNT(*) FROM j2_accounts a WHERE a.balance_source = 'broker' "
            "AND NOT EXISTS (SELECT 1 FROM j2_broker_accounts b "
            "WHERE b.j2_account_id = a.id)"
        ).fetchone()[0]
        dangling = conn.execute(
            "SELECT COUNT(*) FROM j2_broker_accounts b WHERE NOT EXISTS "
            "(SELECT 1 FROM j2_accounts a WHERE a.id = b.j2_account_id)"
        ).fetchone()[0]
        return {"orphanedAccounts": orphaned, "danglingMappings": dangling}
    finally:
        if owned:
            conn.close()


def _account_name(summary: dict) -> str:
    """What a broker's account is called here until its member renames it."""
    base = summary["brokerage_name"] or "Brokerage"
    masked = summary["account_number_masked"]
    return (f"{base} {masked}".strip() if masked else base)[:60]


def _keep_label(conn: sqlite3.Connection, j2_account_id: str, link: Any) -> None:
    """Which of the broker's accounts this is, kept with the journal's own: its member may rename it, and the link does not outlive a
    disconnect. `link`: its broker and masked number, as SnapTrade sends them or as the link has them. The caller commits."""
    if link["account_number_masked"]:      # else it would only say which broker (`_reattachable_account_id`)
        label = _account_name(link)
        conn.execute("UPDATE j2_accounts SET broker_label = ? WHERE id = ? AND broker_label IS NOT ?", (label, j2_account_id, label))


def _unique_account_name(user_id: str, summary: dict, conn: sqlite3.Connection) -> str:
    name = _account_name(summary)
    # Disambiguate collisions (e.g. two IRAs at the same broker).
    existing = {
        r["name"]
        for r in conn.execute(
            "SELECT name FROM j2_accounts WHERE user_id = ?", (user_id,)
        ).fetchall()
    }
    if name not in existing:
        return name
    for i in range(2, 100):
        candidate = f"{name} ({i})"[:60]
        if candidate not in existing:
            return candidate
    return f"{name} {uuid.uuid4().hex[:4]}"[:60]


# ── Sync-state mutations ─────────────────────────────────────────────────────

def set_sync_enabled(
    user_id: str, broker_account_id: str, enabled: bool,
    conn: sqlite3.Connection | None = None,
) -> bool:
    return _update_account_fields(
        user_id, broker_account_id, {"sync_enabled": 1 if enabled else 0}, conn
    )


def list_accounts_by_authorization(
    user_id: str, authorization_id: str, conn: sqlite3.Connection | None = None
) -> list[dict[str, Any]]:
    """Accounts mapped under one SnapTrade brokerage authorization (the id is
    stamped during sync — accounts not yet stamped won't match)."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM j2_broker_accounts "
            "WHERE user_id = ? AND brokerage_authorization_id = ?",
            (user_id, authorization_id),
        ).fetchall()
        return [_row_to_broker_account(r) for r in rows]
    finally:
        if owned:
            conn.close()


def get_account_by_snaptrade_id(
    user_id: str, snaptrade_account_id: str, conn: sqlite3.Connection | None = None
) -> dict[str, Any] | None:
    owned = conn is None
    conn = conn or get_connection()
    try:
        row = conn.execute(
            "SELECT * FROM j2_broker_accounts "
            "WHERE user_id = ? AND snaptrade_account_id = ?",
            (user_id, snaptrade_account_id),
        ).fetchone()
        return _row_to_broker_account(row)
    finally:
        if owned:
            conn.close()


def set_status(
    user_id: str, broker_account_id: str, status: str,
    conn: sqlite3.Connection | None = None, *, error: str | None = None,
) -> bool:
    if status not in ("active", "broken", "disabled"):
        raise ValueError(f"invalid status {status!r}")
    return _update_account_fields(
        user_id, broker_account_id,
        {"status": status, "last_error": error}, conn,
    )


# Signatures of a PARTNER-side auth failure (OUR credentials rejected), as
# opposed to a member-side one (their token lapsed). Matched against
# j2_broker_accounts.last_error. `code 0000` is SnapTrade's
# "Authentication credentials were not provided" — a request that carried no
# auth at all, which can only be our client misbuilding (prod 2026-07-23,
# snaptrade-python-sdk 12.0.0). Deliberately does NOT include the
# user-secret-invalid shapes: those are real reconnects.
_PARTNER_AUTH_ERROR_SIGNATURES = ("code 0000",)


def reset_partner_auth_broken(*, dry_run: bool = False) -> dict[str, Any]:
    """Flip accounts broken by a partner-side auth failure back to 'active'.

    Returns {reset, resetAccounts, skipped, skippedAccounts}. Accounts broken
    for any OTHER reason are reported under `skipped` and left untouched — a
    member whose token genuinely lapsed must still reconnect.
    """
    like = [f"%{s}%" for s in _PARTNER_AUTH_ERROR_SIGNATURES]
    where_match = " OR ".join(["last_error LIKE ?"] * len(like))
    conn = get_connection()
    try:
        def _rows(sql: str, params: tuple) -> list[dict[str, Any]]:
            return [{"userId": r["user_id"], "accountId": r["id"],
                     "brokerage": r["brokerage_name"],
                     "masked": r["account_number_masked"],
                     "lastError": (r["last_error"] or "")[:160]}
                    for r in conn.execute(sql, params).fetchall()]

        cols = ("id, user_id, brokerage_name, account_number_masked, last_error")
        targets = _rows(
            f"SELECT {cols} FROM j2_broker_accounts "
            f"WHERE status='broken' AND ({where_match})", tuple(like))
        skipped = _rows(
            f"SELECT {cols} FROM j2_broker_accounts "
            f"WHERE status='broken' AND NOT ({where_match})", tuple(like))

        if not dry_run and targets:
            conn.execute(
                f"UPDATE j2_broker_accounts SET status='active', last_error=NULL, "
                f"updated_at=? WHERE status='broken' AND ({where_match})",
                (_now_iso(), *like),
            )
            conn.commit()
        return {
            "dryRun": dry_run,
            "reset": len(targets), "resetAccounts": targets,
            "skipped": len(skipped), "skippedAccounts": skipped,
        }
    finally:
        conn.close()


def update_cursor(
    user_id: str, broker_account_id: str, cursor: str | None,
    conn: sqlite3.Connection | None = None,
) -> bool:
    return _update_account_fields(
        user_id, broker_account_id, {"activities_cursor": cursor}, conn
    )


def record_holdings_meta(
    user_id: str, broker_account_id: str, *,
    holdings_synced_at: str | None = None,
    authorization_id: str | None = None,
    tx_initial_sync_completed: bool | None = None,
    tx_last_successful_sync: str | None = None,
    first_transaction_date: str | None = None,
    is_paper: bool | None = None,
    conn: sqlite3.Connection | None = None,
) -> bool:
    """Persist SnapTrade sync_status metadata: the broker-reported holdings
    snapshot time, the authorization id (needed for manual refresh), and the
    transactions sync-status trio (backfill completeness + synced-through
    date + first known transaction). None values are skipped so a payload
    without sync_status never blanks a prior stamp."""
    fields: dict[str, Any] = {}
    if holdings_synced_at is not None:
        fields["holdings_synced_at"] = holdings_synced_at
    if authorization_id is not None:
        fields["brokerage_authorization_id"] = authorization_id
    if tx_initial_sync_completed is not None:
        fields["tx_initial_sync_completed"] = 1 if tx_initial_sync_completed else 0
    if tx_last_successful_sync is not None:
        fields["tx_last_successful_sync"] = tx_last_successful_sync
    if first_transaction_date is not None:
        fields["first_transaction_date"] = first_transaction_date
    if is_paper is not None:
        fields["is_paper"] = 1 if is_paper else 0
    if not fields:
        return False
    return _update_account_fields(user_id, broker_account_id, fields, conn)


def record_manual_refresh(
    user_id: str, broker_account_id: str,
    conn: sqlite3.Connection | None = None,
) -> bool:
    return _update_account_fields(
        user_id, broker_account_id,
        {"last_manual_refresh_at": datetime.now(timezone.utc).isoformat()}, conn,
    )


def record_fills_checked(broker_account_ids: list[str], asked_at: str) -> None:
    """These accounts were asked for new trades at `asked_at` (UTC), and what came is in: the broker line says when that was ("Trades
    checked 4 minutes ago"). One short statement of its own that never moves the time back. A busy database is waited for a quarter of a
    second, not the usual three; then the error is the caller's, who leaves the time out (recent_orders._note_looks)."""
    if not broker_account_ids:
        return
    conn = get_connection()
    try:
        conn.execute("PRAGMA busy_timeout=250")
        conn.execute(
            f"UPDATE j2_broker_accounts SET fills_checked_at = ? WHERE id IN ({', '.join('?' * len(broker_account_ids))}) "
            "AND (fills_checked_at IS NULL OR fills_checked_at < ?)", (asked_at, *broker_account_ids, asked_at))
        conn.commit()
    finally:
        conn.close()


def record_sync_result(
    user_id: str, broker_account_id: str, *, ok: bool, error: str | None = None,
    conn: sqlite3.Connection | None = None,
) -> bool:
    return _update_account_fields(
        user_id, broker_account_id,
        {
            "last_sync_at": _now_iso(),
            "last_sync_status": "ok" if ok else "error",
            "last_error": None if ok else error,
        },
        conn,
    )


def set_warming(
    user_id: str, broker_account_id: str, until_iso: str | None,
    conn: sqlite3.Connection | None = None,
) -> bool:
    """Begin (or extend) the post-connect warming window. Resets tick state."""
    return _update_account_fields(
        user_id, broker_account_id,
        {"warming_until": until_iso, "warming_last_activity_count": None,
         "warming_stable_ticks": 0},
        conn,
    )


def clear_warming(
    user_id: str, broker_account_id: str, conn: sqlite3.Connection | None = None
) -> bool:
    """End the warming window (backfill settled or window expired)."""
    return _update_account_fields(
        user_id, broker_account_id, {"warming_until": None}, conn
    )


def bump_warming_state(
    user_id: str, broker_account_id: str, *, activity_count: int, stable_ticks: int,
    conn: sqlite3.Connection | None = None,
) -> bool:
    """Record the latest warming-tick observation (activity count + stability)."""
    return _update_account_fields(
        user_id, broker_account_id,
        {"warming_last_activity_count": int(activity_count),
         "warming_stable_ticks": int(stable_ticks)},
        conn,
    )


def list_warming_accounts(
    now_iso: str, conn: sqlite3.Connection | None = None
) -> list[dict[str, Any]]:
    """Active, sync-enabled accounts still inside their warming window."""
    owned = conn is None
    conn = conn or get_connection()
    try:
        rows = conn.execute(
            """
            SELECT * FROM j2_broker_accounts
             WHERE sync_enabled = 1 AND status = 'active'
               AND warming_until IS NOT NULL AND warming_until > ?
             ORDER BY warming_until ASC
            """,
            (now_iso,),
        ).fetchall()
        return [_row_to_broker_account(r) for r in rows]
    finally:
        if owned:
            conn.close()


def _update_account_fields(
    user_id: str, broker_account_id: str, fields: dict[str, Any],
    conn: sqlite3.Connection | None,
) -> bool:
    if not fields:
        return False
    owned = conn is None
    conn = conn or get_connection()
    try:
        sets = ", ".join(f"{k} = ?" for k in fields)
        params = list(fields.values()) + [_now_iso(), broker_account_id, user_id]
        cur = conn.execute(
            f"UPDATE j2_broker_accounts SET {sets}, updated_at = ? "
            f"WHERE id = ? AND user_id = ?",
            params,
        )
        conn.commit()
        return cur.rowcount > 0
    finally:
        if owned:
            conn.close()


def delete_broker_account(
    user_id: str, broker_account_id: str, conn: sqlite3.Connection | None = None
) -> bool:
    owned = conn is None
    conn = conn or get_connection()
    try:
        theirs = conn.execute("SELECT 1 FROM j2_broker_accounts WHERE id = ? AND user_id = ?", (broker_account_id, user_id)).fetchone() is not None
        if theirs:
            end_link(conn, broker_account_id, "disconnected")
        conn.commit()
        return theirs
    finally:
        if owned:
            conn.close()


def _row_to_broker_account(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    return {
        "id": row["id"],
        "userId": row["user_id"],
        "snaptradeAccountId": row["snaptrade_account_id"],
        "brokerageName": row["brokerage_name"],
        "accountNumberMasked": row["account_number_masked"],
        "accountType": row["account_type"],
        "currency": row["currency"],
        "j2AccountId": row["j2_account_id"],
        "syncEnabled": bool(row["sync_enabled"]),
        "status": row["status"],
        "activitiesCursor": row["activities_cursor"],
        "lastSyncAt": row["last_sync_at"],
        "lastSyncStatus": row["last_sync_status"],
        "lastError": row["last_error"],
        "fillsCheckedAt": row["fills_checked_at"],
        "warmingUntil": row["warming_until"],
        "warmingLastActivityCount": row["warming_last_activity_count"],
        "warmingStableTicks": row["warming_stable_ticks"] or 0,
        "holdingsSyncedAt": row["holdings_synced_at"],
        "brokerageAuthorizationId": row["brokerage_authorization_id"],
        "lastManualRefreshAt": row["last_manual_refresh_at"],
        "txInitialSyncCompleted": (None if row["tx_initial_sync_completed"] is None
                                   else bool(row["tx_initial_sync_completed"])),
        "txLastSuccessfulSync": row["tx_last_successful_sync"],
        "firstTransactionDate": row["first_transaction_date"],
        "isPaper": None if row["is_paper"] is None else bool(row["is_paper"]),
        "warming": bool(
            row["warming_until"]
            and row["warming_until"] > datetime.now(timezone.utc).isoformat()
        ),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }

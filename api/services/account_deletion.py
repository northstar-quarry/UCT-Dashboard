"""Account deletion: the ONE door every deletion goes through, and self-serve deletion with a grace
period (iOS app program PR-7b; App Store Guideline 5.1.1(v): an app that lets people create an
account must let them delete it, in the app, without a support ticket or an email).

`delete_account_now(conn, user_id, actor=...)` is the whole deletion, in order:
  1. the TOMBSTONE first (`auth._record_deletion_tombstone_or_refuse`): no tombstone, nothing is
     deleted (a restore of an older backup would bring the account back);
  2. the broker purge (encrypted credentials + the revoke at SnapTrade, queued first so a failed
     call is retried until SnapTrade confirms it: `broker.pending_revokes`), non-fatal;
  3. the journal purge, which also erases the member's community data (PR-7a), non-fatal: the
     tombstone makes a restore's replay finish whatever it could not;
  4. Stripe: the subscription is cancelled now, no proration (owner ruling: no refund), non-fatal;
  5. the member's loose files (`remove_member_files`): their profile picture and the images on their
     support tickets, which live in their own folders and which no table delete reaches, non-fatal.
     Before the cascade, because the `ticket_attachments` rows it deletes are what name the files;
  6. `auth._cascade_delete_user`: every auth.db row and the account row, in one transaction.
Both admin doors and the self-serve executor call it, and `tests/test_account_deletion_one_door.py`
fails if anything else calls `_cascade_delete_user`.

SELF-SERVE (flag `ACCOUNT_SELF_DELETE_ENABLED`, knob `ACCOUNT_DELETION_GRACE_DAYS`, default 30,
range 0-30; owner decision 2026-12-19 "wait 30 days, then erase"):
  * the request (`schedule`) re-checks the password (and the 2FA code when 2FA is on), writes a
    `deletion_requests` row with status `scheduled` and `scheduled_for`, signs the member out
    everywhere (every session, every web and app push registration: `REVOKE_AT_REQUEST`; every
    phone's stay-signed-in credential through `device_login.revoke_all_for_user`), tells
    Stripe not to renew (`cancel_at_period_end`), and emails the member the date;
  * the member can sign back in during the grace period and cancel (`cancel`); signing in alone
    does NOT cancel: the app's stay-signed-in token could otherwise undo a deletion without the
    member doing anything;
  * the executor (`execute_due`, every 15 minutes, `max_instances=1`) CLAIMS each due row by a
    conditional UPDATE (scheduled -> running), so two ticks or two processes never run one
    deletion twice; a row left `running` by a crash is re-claimed after `STALE_RUNNING_S` and
    re-run, which is safe because every step above is idempotent; a failure marks the row
    `failed` (ops ping once) and the next tick retries it. The row itself is deleted WITH the
    account (FK ON DELETE CASCADE), which is why the email address is captured at request time.
  * grace 0 deletes inside the request.
"""
from __future__ import annotations

import os
import re
import sqlite3
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

FLAG_ENV = "ACCOUNT_SELF_DELETE_ENABLED"
GRACE_ENV = "ACCOUNT_DELETION_GRACE_DAYS"
DEFAULT_GRACE_DAYS = 30
MAX_GRACE_DAYS = 30
CONFIRMATION = "delete my account"
STALE_RUNNING_S = 3600

#: Revoked the moment a member asks to be deleted: (table, member column). A table that does not
#: exist (yet) is skipped. ⛔ A new sign-in or push credential table belongs here.
REVOKE_AT_REQUEST = (
    ("sessions", "user_id"),
    ("web_push_subscriptions", "user_id"),
    ("app_push_devices", "user_id"),
    ("discord_share_links", "user_id"),   # posts to Discord under the member's name
    ("app_live_activities", "user_id"),   # a running lock-screen watch is a push credential too (lane L)
)

STATUSES = ("ticket", "scheduled", "running", "canceled", "completed", "failed")


def enabled() -> bool:
    return os.environ.get(FLAG_ENV, "0").strip() == "1"


def grace_days() -> int:
    raw = os.environ.get(GRACE_ENV, "").strip()
    if not raw:
        return DEFAULT_GRACE_DAYS
    try:
        n = int(raw)
    except ValueError:
        return DEFAULT_GRACE_DAYS
    return max(0, min(MAX_GRACE_DAYS, n))


def _iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ── the one door ────────────────────────────────────────────────────────────────────────

def delete_account_now(conn, user_id: str, *, actor: str, keep_existing_tombstone: bool = False) -> dict:
    """Delete one account completely. Raises HTTPException(500) when the tombstone cannot be
    recorded (nothing deleted). See the module docstring for the steps.

    `keep_existing_tombstone` (the erasure backfill, `erasure_backfill.apply`): an account that was already
    deleted has its tombstone, with the time it was deleted. Recording it again would overwrite that time
    with today's, so the tombstone already there is used as it stands; an id with none gets one as usual."""
    from api.routers.auth import _cascade_delete_user, _record_deletion_tombstone_or_refuse

    tomb = None
    if keep_existing_tombstone:
        from api.services import account_tombstones
        tomb = account_tombstones.existing(conn, user_id)
    if tomb is None:
        tomb = _record_deletion_tombstone_or_refuse(conn, user_id)
    report: dict = {"user_id": user_id, "actor": actor, "journal_two_purge": None, "stripe": None}
    try:
        from api.services.journal_two.broker import service as _broker_service
        _broker_service.purge_on_account_deletion(user_id, conn)
    except Exception as e:  # noqa: BLE001 -- non-fatal by design
        print(f"[account-delete] broker purge failed (non-fatal): {e}")
    try:
        from api.services.journal_two import account_purge as _j2_purge
        report["journal_two_purge"] = _j2_purge.purge_user_data(user_id, conn, tombstone=tomb)
        if not report["journal_two_purge"]["ok"]:
            print(f"[account-delete] journal_two purge had errors: {report['journal_two_purge']['errors']}")
    except Exception as e:  # noqa: BLE001
        print(f"[account-delete] journal_two purge failed (non-fatal): {e}")
        report["journal_two_purge"] = {"ok": False, "errors": [str(e)]}
    report["stripe"] = cancel_subscription_now(conn, user_id)
    try:
        report["files"] = remove_member_files(conn, user_id)
    except Exception as e:  # noqa: BLE001 -- non-fatal by design; a re-run removes what is left
        print(f"[account-delete] member files removal failed (non-fatal): {e}")
        report["files"] = {"ok": False, "errors": [str(e)]}
    _cascade_delete_user(conn, user_id)
    report["deleted"] = True
    return report


# ── the member's loose files ────────────────────────────────────────────────────────────

#: A member id that is safe to use as a file-name prefix (ours are UUIDs). Anything else is refused,
#: so an id can never widen the match to another member's files.
_SAFE_ID = re.compile(r"[A-Za-z0-9-]{8,64}")


def remove_member_files(conn, user_id: str) -> dict:
    """Remove the member's files that are neither auth.db rows nor under the journal attachment tree
    (found 2026-12-21, the store data-disclosure audit: both survived every deletion):
      * their profile picture, `<AVATAR_DIR>/<user_id>.webp`, which `/api/auth/avatar/{user_id}`
        serves to anyone without a session, so a deleted member's picture stayed public;
      * the images on their support tickets, `<ATTACH_DIR>/<filename>`: every file a
        `ticket_attachments` row of theirs names (their own uploads, and what staff attached on
        their tickets), plus any file still carrying their id as its prefix (rows already gone);
      * the screen recordings on their reports, in the same folder: every file a `report_recordings`
        row of theirs names (`support_recordings.member_filenames`), counted with the images.
    The cascade deletes the rows; this deletes the bytes, and must run before it. Idempotent.
    Also the member's entries in the retired personal trade log file (`_scrub_legacy_trades`).
    Returns {ok, avatar, support_attachments, legacy_trades, errors}; never raises for a missing file or
    folder."""
    out: dict = {"ok": True, "avatar": 0, "support_attachments": 0, "legacy_trades": 0, "errors": []}
    uid = str(user_id or "")
    if not _SAFE_ID.fullmatch(uid):
        out["ok"] = False
        out["errors"].append("member id is not a safe file-name prefix; no file was touched")
        return out

    def _unlink(path: Path, key: str) -> None:
        try:
            if path.is_file():
                path.unlink()
                out[key] += 1
        except OSError as e:
            out["ok"] = False
            out["errors"].append(f"{path.name}: {e}")

    from api.routers import avatar
    _unlink(Path(avatar.AVATAR_DIR) / f"{uid}.webp", "avatar")

    from api.services import support_attachments
    names: set[str] = set()
    try:
        names.update(r[0] for r in conn.execute(
            "SELECT filename FROM ticket_attachments WHERE user_id = ? "
            "OR ticket_id IN (SELECT id FROM support_tickets WHERE user_id = ?)", (uid, uid)).fetchall())
    except sqlite3.OperationalError as e:
        if "no such table" not in str(e).lower():
            raise
    # A report's screen recording lives in the same folder, named by its own table (report_recordings).
    from api.services import support_recordings
    names.update(support_recordings.member_filenames(conn, uid))
    # Read at call time, and never through `_dir()`: that creates the folder and writes a marker.
    for folder in (Path(support_attachments.ATTACH_DIR), support_attachments._fallback_dir()):
        if not folder.is_dir():
            continue
        found = {n for n in names if n and Path(n).name == n}
        found.update(p.name for p in folder.glob(f"{uid}_*"))
        for name in sorted(found):
            _unlink(folder / name, "support_attachments")
    out["legacy_trades"] = _scrub_legacy_trades(uid, out)
    return out


def _scrub_legacy_trades(uid: str, out: dict) -> int:
    """`TRADES_FILE` (default /data/trades.json): the personal trade log retired on 2026-06-02. Nothing
    writes it any more, but where the file still exists each entry carries its member's `user_id`, and the
    data export still reads it. The member's entries are removed and the file is rewritten atomically.
    A missing or unreadable file is left alone."""
    import json
    path = Path(os.environ.get("TRADES_FILE", "/data/trades.json"))
    try:
        if not path.is_file():
            return 0
        rows = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(rows, list):
            return 0
        kept = [r for r in rows if not (isinstance(r, dict) and str(r.get("user_id")) == uid)]
        removed = len(rows) - len(kept)
        if removed:
            tmp = path.with_name(path.name + ".tmp")
            tmp.write_text(json.dumps(kept), encoding="utf-8")
            os.replace(tmp, path)
        return removed
    except (OSError, ValueError) as e:
        out["ok"] = False
        out["errors"].append(f"{path.name}: {e}")
        return 0


# ── Stripe ──────────────────────────────────────────────────────────────────────────────

def _stripe_sub(conn, user_id):
    try:
        row = conn.execute(
            "SELECT stripe_subscription_id, status FROM subscriptions WHERE user_id = ? "
            "AND stripe_subscription_id IS NOT NULL AND stripe_subscription_id != '' "
            "ORDER BY rowid DESC LIMIT 1", (user_id,)).fetchone()
    except sqlite3.OperationalError:
        return None
    if not row or (row[1] or "") == "canceled":
        return None
    return row[0]


def _stripe():
    import stripe
    if not (os.environ.get("STRIPE_SECRET_KEY") or getattr(stripe, "api_key", None)):
        return None
    return stripe


def cancel_subscription_now(conn, user_id: str) -> str:
    """Cancel at once, no proration. Lifetime/comped plans have no Stripe subscription."""
    sub_id = _stripe_sub(conn, user_id)
    if not sub_id:
        return "none"
    stripe = _stripe()
    if stripe is None:
        return "not-configured"
    try:
        stripe.Subscription.cancel(sub_id, prorate=False, invoice_now=False)
        return "canceled"
    except Exception as e:  # noqa: BLE001
        print(f"[account-delete] stripe cancel failed for {user_id}: {e}")
        return "error"


def set_renewal(conn, user_id: str, *, renew: bool) -> str:
    """cancel_at_period_end = not renew. Used at request (no renewal) and on cancel (renew)."""
    sub_id = _stripe_sub(conn, user_id)
    if not sub_id:
        return "none"
    stripe = _stripe()
    if stripe is None:
        return "not-configured"
    try:
        stripe.Subscription.modify(sub_id, cancel_at_period_end=not renew)
        return "renewing" if renew else "ends-at-period-end"
    except Exception as e:  # noqa: BLE001
        print(f"[account-delete] stripe modify failed for {user_id}: {e}")
        return "error"


# ── self-serve: request, cancel, status ─────────────────────────────────────────────────

#: Columns PR-7b adds to `deletion_requests` (auth_db.init_db runs `ensure_columns`).
COLUMNS = (
    ("scheduled_for", "TEXT"),
    ("status", "TEXT NOT NULL DEFAULT 'ticket'"),
    ("mode", "TEXT NOT NULL DEFAULT 'ticket'"),
    ("email_snapshot", "TEXT"),
    ("last_error", "TEXT"),
    ("claimed_at", "TEXT"),
)


def ensure_columns(conn) -> None:
    have = {r[1] for r in conn.execute("PRAGMA table_info(deletion_requests)").fetchall()}
    for name, decl in COLUMNS:
        if name not in have:
            conn.execute(f"ALTER TABLE deletion_requests ADD COLUMN {name} {decl}")
    conn.commit()


def pending(conn, user_id: str):
    """The member's open self-serve deletion (scheduled, running or failed), or None."""
    row = conn.execute(
        "SELECT id, created_at, scheduled_for, status, mode FROM deletion_requests "
        "WHERE user_id = ? AND mode = 'self' AND status IN ('scheduled', 'running', 'failed') "
        "ORDER BY created_at DESC LIMIT 1", (user_id,)).fetchone()
    return dict(row) if row else None


def revoke_access(conn, user_id: str) -> dict:
    """Sign the member out everywhere and stop every push to them. Also revokes every phone's
    stay-signed-in credential (device_login.py, iOS PR-10) through that module's own revoke, so a
    Keychain secret cannot device-login back in during the grace period. The rows stay (revoked,
    reason `deletion_requested`) until the account is erased; the cascade deletes them then."""
    from api.services import device_login
    out = {"app_device_credentials": device_login.revoke_all_for_user(
        user_id, "deletion_requested", conn=conn)}
    for table, col in REVOKE_AT_REQUEST:
        try:
            out[table] = conn.execute(f'DELETE FROM "{table}" WHERE "{col}" = ?', (user_id,)).rowcount
        except sqlite3.OperationalError as e:
            if "no such table" not in str(e).lower():
                raise
            out[table] = None
    conn.commit()
    return out


def schedule(conn, user: dict, reason: str = "", *, now: datetime | None = None) -> dict:
    """Record the request, revoke access, stop renewal, email the date. Grace 0 deletes now.
    Returns {request_id, scheduled_for, status, grace_days}."""
    now = now or _now()
    days = grace_days()
    when = now + timedelta(days=days)
    rid = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO deletion_requests (id, user_id, reason, status, mode, scheduled_for, email_snapshot) "
        "VALUES (?, ?, ?, 'scheduled', 'self', ?, ?)",
        (rid, user["id"], (reason or "").strip()[:2000], _iso(when), user.get("email") or ""))
    conn.commit()
    revoke_access(conn, user["id"])
    set_renewal(conn, user["id"], renew=False)
    # ⛔ No email address and no member id in this notice (Lane X, 2026-12-21): a message in the staff
    # channel is a copy the deletion cannot reach afterwards.
    _discord("A member asked to delete their account "
             + ("now." if days == 0 else f"(erased {when:%Y-%m-%d})."))
    if days == 0:
        result = run_one(conn, rid, now=now)
        return {"request_id": rid, "scheduled_for": _iso(when), "status": result, "grace_days": 0}
    _email_scheduled(user.get("email"), user.get("display_name"), when)
    return {"request_id": rid, "scheduled_for": _iso(when), "status": "scheduled", "grace_days": days}


def cancel(conn, user_id: str) -> bool:
    cur = conn.execute(
        "UPDATE deletion_requests SET status = 'canceled', processed_at = CURRENT_TIMESTAMP "
        "WHERE user_id = ? AND mode = 'self' AND status IN ('scheduled', 'failed')", (user_id,))
    conn.commit()
    if cur.rowcount:
        set_renewal(conn, user_id, renew=True)
        return True
    return False


# ── the executor ────────────────────────────────────────────────────────────────────────

def _claim(conn, rid: str, now: datetime) -> bool:
    stale = _iso(now - timedelta(seconds=STALE_RUNNING_S))
    cur = conn.execute(
        "UPDATE deletion_requests SET status = 'running', claimed_at = ? WHERE id = ? AND ("
        "status IN ('scheduled', 'failed') OR (status = 'running' AND (claimed_at IS NULL OR claimed_at < ?)))",
        (_iso(now), rid, stale))
    conn.commit()
    return cur.rowcount == 1


def run_one(conn, rid: str, *, now: datetime | None = None, ping=None) -> str:
    """Claim and execute one request. 'completed' | 'failed' | 'skipped' (someone else has it)."""
    now = now or _now()
    if not _claim(conn, rid, now):
        return "skipped"
    row = conn.execute("SELECT user_id, email_snapshot, status FROM deletion_requests WHERE id = ?",
                       (rid,)).fetchone()
    user_id, email = row[0], row[1]
    prev_failed = conn.execute("SELECT last_error FROM deletion_requests WHERE id = ?", (rid,)).fetchone()[0]
    try:
        if conn.execute("SELECT 1 FROM users WHERE id = ?", (user_id,)).fetchone():
            delete_account_now(conn, user_id, actor="self-serve")
        else:
            conn.execute("DELETE FROM deletion_requests WHERE id = ?", (rid,))
            conn.commit()
    except Exception as e:  # noqa: BLE001 -- recorded, pinged, retried next tick
        detail = getattr(e, "detail", None) or str(e)
        try:
            conn.rollback()
        except Exception:
            pass
        conn.execute("UPDATE deletion_requests SET status = 'failed', last_error = ? WHERE id = ?",
                     (str(detail)[:500], rid))
        conn.commit()
        if not prev_failed:
            (ping or _ops_ping)(f"Account deletion {rid[:8]} failed and will retry every 15 minutes: "
                                f"{str(detail)[:200]}")
        return "failed"
    _email_completed(email)
    return "completed"


def execute_due(now: datetime | None = None, ping=None) -> dict:
    """Run every due self-serve deletion. Never raises."""
    from contextlib import closing
    from api.services.auth_db import get_connection
    now = now or _now()
    done = {"completed": 0, "failed": 0, "skipped": 0}
    try:
        with closing(get_connection()) as conn:
            stale = _iso(now - timedelta(seconds=STALE_RUNNING_S))
            ids = [r[0] for r in conn.execute(
                "SELECT id FROM deletion_requests WHERE mode = 'self' AND ("
                "(status IN ('scheduled', 'failed') AND scheduled_for <= ?) OR "
                "(status = 'running' AND (claimed_at IS NULL OR claimed_at < ?))) ORDER BY scheduled_for",
                (_iso(now), stale)).fetchall()]
            for rid in ids:
                done[run_one(conn, rid, now=now, ping=ping)] += 1
    except Exception as e:  # noqa: BLE001
        print(f"[account-delete] executor tick failed: {e}")
    return done


def register_jobs(scheduler) -> None:
    from apscheduler.triggers.interval import IntervalTrigger
    scheduler.add_job(execute_due, IntervalTrigger(minutes=15), id="account_deletion_executor",
                      replace_existing=True, max_instances=1, coalesce=True, misfire_grace_time=600)
    # The SnapTrade revokes a deletion queued and SnapTrade has not confirmed yet (every 30 minutes).
    # Registered here, with the executor that queues them, so the two can never be armed apart.
    from api.services.journal_two.broker import pending_revokes
    pending_revokes.register_jobs(scheduler)


# ── messages ────────────────────────────────────────────────────────────────────────────

def _ops_ping(text: str) -> None:
    def _go():
        try:
            import json
            import urllib.request
            from api.services.alert_destination import ops_webhook
            url = ops_webhook("warning", producer="account_deletion")
            if not url:
                return
            req = urllib.request.Request(url, data=json.dumps({"content": text}).encode(),
                                         headers={"Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=10).close()
        except Exception:
            pass
    # auth_db.init_db imports this module, which puts it in bars-api's import graph: every spawn there
    # leaves the serving CPU (tools/bars_spawn_census.py). Unarmed, bg(fn) is fn itself.
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_go), daemon=True).start()


def _discord(text: str) -> None:
    try:
        from api.services.discord_notify import _send_webhook
        _send_webhook({"title": "\U0001F6D1 Account deletion", "description": text, "color": 0xef4444})
    except Exception:
        pass


def _send(to, subject, html) -> None:
    if not to:
        return
    try:
        from api.services import email_service
        email_service.send_email(to, subject, html)
    except Exception as e:  # noqa: BLE001
        print(f"[account-delete] email failed: {e}")


def scheduled_copy(when: datetime) -> str:
    return (f"Your account and data will be permanently deleted on {when:%B} {when.day}, {when:%Y}. "
            "Your subscription is cancelled now and won't renew. You can cancel the deletion "
            "until then by signing in.")


def _email_scheduled(email, name, when: datetime) -> None:
    first = (name or "there").split(" ")[0]
    _send(email, "Your UCT Intelligence account will be deleted",
          f"<p>Hi {first},</p><p>{scheduled_copy(when)}</p>"
          '<p>To keep your account, sign in at <a href="https://uctintelligence.com/account/delete">'
          "uctintelligence.com</a> and choose Cancel deletion.</p>"
          '<p style="color:#888;font-size:12px;">UCT Intelligence</p>')


def _email_completed(email) -> None:
    _send(email, "Your UCT Intelligence account has been deleted",
          "<p>Your UCT Intelligence account and its data have been permanently deleted, and your "
          "subscription is cancelled. Posts you made on The Floor stay, shown as from a former "
          "member. If you pay through Whop, cancel that billing on Whop.</p>"
          '<p style="color:#888;font-size:12px;">UCT Intelligence</p>')

"""
Auth service — user creation, password verification, session management.
Pure business logic, no HTTP concerns.
"""

import json
import sqlite3
import uuid
import time
import base64
import secrets
from datetime import datetime, timedelta, timezone

import bcrypt

from api.services.auth_db import get_connection, execute_with_retry, read_row
from api.services.activity_retention import _STORED_FORMAT as _SQLITE_TS


# Displayed Pro price used for the admin MRR estimate. Keep in sync with the
# marketing pages ($200/mo since the 2026-07-11 premium reposition) and the
# live Stripe monthly price.
PRO_PRICE_MONTHLY_USD = 200


# ── last_login_at write throttle ─────────────────────────────────────────────
# validate_session() runs on EVERY authenticated request. Writing last_login_at
# + commit on every call is a serialized SQLite write on the universal auth path;
# under concurrent load these writes contend on the auth.db write lock, each
# holding an anyio threadpool thread through the wait, which exhausts the pool and
# stalls the whole app (the 2026-07-01 Cloudflare-524 incident). last_login_at is
# display-only, so a coarse write cadence is fine. This in-process guard collapses
# the per-request write to at most once per user per interval.
_LAST_LOGIN_WRITE: dict[str, float] = {}
_LAST_LOGIN_MIN_INTERVAL = 300.0  # seconds (5 min)


def _should_write_last_login(user_id: str, now: float | None = None) -> bool:
    """Return True (and record the write time) at most once per interval per user."""
    now = time.time() if now is None else now
    prev = _LAST_LOGIN_WRITE.get(user_id)
    if prev is not None and (now - prev) < _LAST_LOGIN_MIN_INTERVAL:
        return False
    _LAST_LOGIN_WRITE[user_id] = now
    return True


# ── User management ──────────────────────────────────────────────────────────

def create_user(email: str, password: str, display_name: str = None) -> dict:
    user_id = str(uuid.uuid4())
    password_hash = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
    # Use millisecond-precision timestamp so ORDER BY created_at DESC is deterministic
    # even when two users are created within the same calendar second (e.g. in tests).
    created_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")
    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO users (id, email, password_hash, display_name, created_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (user_id, email.lower().strip(), password_hash, display_name, created_at),
        )
        conn.commit()
        # created_at is included so the trial window (api/services/trial.py)
        # is computable from the very first request after signup.
        return {"id": user_id, "email": email.lower().strip(), "display_name": display_name, "role": "member", "created_at": created_at}
    finally:
        conn.close()


def verify_password(email: str, password: str) -> dict | None:
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email.lower().strip(),)).fetchone()
        if not row:
            return None
        if not bcrypt.checkpw(password.encode("utf-8"), row["password_hash"].encode("utf-8")):
            return None
        return {
            "id": row["id"],
            "email": row["email"],
            "display_name": row["display_name"],
            "role": row["role"],
            "email_verified": bool(row["email_verified"]) if "email_verified" in row.keys() else False,
            "created_at": row["created_at"] if "created_at" in row.keys() else None,
        }
    finally:
        conn.close()


def get_user_by_id(user_id: str) -> dict | None:
    conn = get_connection()
    try:
        row = conn.execute("SELECT id, email, display_name, full_name, role, email_verified, created_at FROM users WHERE id = ?", (user_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_user_by_email(email: str) -> dict | None:
    conn = get_connection()
    try:
        row = conn.execute("SELECT id, email, display_name, role, created_at FROM users WHERE email = ?", (email.lower().strip(),)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


# ── Session management ───────────────────────────────────────────────────────

SESSION_TTL_DAYS = 30


def create_session(user_id: str, user_agent: str = None, ip_address: str = None,
                   device_credential_id: str = None) -> str:
    """Create a new session. user_agent + ip_address are optional but
    strongly recommended — they power Settings → Account → Active sessions
    so a user can recognise "this is my phone" vs "this is my laptop".

    `device_credential_id`: the phone app's re-login (device_login.claim) links the row
    BEFORE the session guard runs, so the guard's revocations can tell it apart."""
    token = secrets.token_urlsafe(48)
    expires_at = datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)
    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO sessions (token, user_id, expires_at, user_agent, ip_address, last_seen_at) "
            "VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            (token, user_id, expires_at.isoformat(),
             (user_agent or None), (ip_address or None)),
        )
        if device_credential_id:
            from api.services import device_login
            device_login.ensure_session_column(conn)
            conn.execute("UPDATE sessions SET device_credential_id = ? WHERE token = ?",
                         (device_credential_id, token))
        conn.commit()
    finally:
        conn.close()
    # One person per subscription (owner ruling 2026-10-08): the device limit and
    # the login-sharing alarm. Runs after the commit and never raises, so it can
    # never cost a member their sign-in.
    from api.services import session_guard
    session_guard.after_session_created(user_id, token)
    return token


#: The read every authenticated request starts with (`validate_session`), and the same
#: read for an auth.db that has no `users.toolkit` column.
_SESSION_SQL = (
    "SELECT s.user_id, s.expires_at, u.email, u.display_name, u.role, u.email_verified, u.created_at, "
    "{toolkit} "
    "FROM sessions s JOIN users u ON s.user_id = u.id "
    "WHERE s.token = ?"
)
_SESSION_SQL_TOOLKIT = _SESSION_SQL.format(toolkit="u.toolkit")
_SESSION_SQL_NO_TOOLKIT = _SESSION_SQL.format(toolkit="NULL AS toolkit")


def _touch_last_login(user_id: str, token: str) -> None:
    """The throttled "used just now" write: the user's last login and, in the same
    transaction, the session's last_seen_at (the sessions list in Settings reads it)."""
    conn = get_connection()
    try:
        conn.execute("UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?", (user_id,))
        conn.execute("UPDATE sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE token = ?", (token,))
        conn.commit()
    finally:
        conn.close()


def validate_session(token: str) -> dict | None:
    if not token:
        return None
    # ⭐ 2026-11-14: the read goes through `auth_db.read_row` (this thread's own reader: one
    # statement instead of the pool's five). It reads the database every time, exactly as
    # before; the two writes below go through the pool, as they are rare and every other
    # write does.
    try:
        row = read_row(_SESSION_SQL_TOOLKIT, (token,))
    except sqlite3.OperationalError as e:
        # TERM-081: an auth.db that never ran `auth_db.init_db` (flow-worker's
        # cookie fallback never does) has no `users.toolkit`. Read it as "no
        # toolkit assigned" -- the pre-TERM-081 projection -- never an error.
        if "toolkit" not in str(e):
            raise
        row = read_row(_SESSION_SQL_NO_TOOLKIT, (token,))
    if not row:
        return None
    expires = datetime.fromisoformat(row["expires_at"])
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if expires < datetime.now(timezone.utc):
        delete_session(token)
        return None
    user_id = row["user_id"]

    # Update last login timestamp — throttled to at most once per user per
    # interval so this universal-path write doesn't serialize under load
    # (see _should_write_last_login + the 2026-07-01 incident note above).
    if _should_write_last_login(user_id):
        try:
            _touch_last_login(user_id, token)
        except Exception:                              # noqa: BLE001 — display-only; never fails a request
            pass

    user = {
        "id": user_id,
        "email": row["email"],
        "display_name": row["display_name"],
        "role": row["role"],
        "email_verified": bool(row["email_verified"]),
        # Powers the trial window on every authed request (trial.py).
        "created_at": row["created_at"] if "created_at" in row.keys() else None,
    }
    # TERM-081: the column `entitlements.toolkit_for` reads. ⛔ Carried ONLY
    # when set — `/api/auth/me` returns this dict verbatim, so an unassigned
    # account (every account today) keeps a byte-identical payload, and
    # `toolkit_for` resolves the absent key to `DEFAULT_TOOLKIT` as before.
    # The value is passed through raw: validating it is `toolkit_for`'s job.
    if row["toolkit"] is not None:
        user["toolkit"] = row["toolkit"]
    return user


def delete_session(token: str):
    conn = get_connection()
    try:
        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
        conn.commit()
    finally:
        conn.close()


def revoke_sessions(user_id: str, keep_token: str | None = None) -> int:
    """Delete every session for `user_id`, optionally sparing one. Returns how many went.

    ⛔ **THIS IS THE STEP A PASSWORD CHANGE USED TO SKIP.** Changing a password writes
    `password_hash` and nothing else, so before 2026-09-13 a member who changed their
    password *because* they suspected a compromise kept every stolen session alive: the
    attacker stayed signed in, and nothing told the member. Found while rotating a leaked
    credential — step 1 alone would have changed a password and left every stolen session
    live, and the only reason that rotation closed was a separate explicit revoke.

    `keep_token` spares the caller's own session so self-service change does not sign a
    member out of the device they are typing on. **The admin reset and the
    forgot-password reset pass `None`**: neither has a caller session to preserve, and
    the forgot-password path is the one a locked-out or compromised member actually uses.

    ⛔ One implementation. `POST /api/auth/sessions/revoke-others` calls this too, so the
    endpoint and the password paths cannot drift into disagreeing about what "revoke"
    means (`lesson_a_guard_repeated_is_a_guard_unproved`).
    """
    conn = get_connection()
    try:
        # The phone app's device credentials go with the sessions (iOS app PR-10), except the
        # one behind the kept session: otherwise a stolen Keychain secret would outlive a
        # password change. Before the delete: it reads the kept row's link.
        from api.services import device_login
        device_login.revoke_all_for_user(user_id, "sessions_revoked", except_session=keep_token,
                                         conn=conn)
        if keep_token:
            cur = conn.execute(
                "DELETE FROM sessions WHERE user_id = ? AND token != ?", (user_id, keep_token))
        else:
            cur = conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        conn.commit()
        return cur.rowcount
    finally:
        conn.close()


def cleanup_expired_sessions():
    conn = get_connection()
    try:
        now = datetime.now(timezone.utc).isoformat()
        result = conn.execute("DELETE FROM sessions WHERE expires_at < ?", (now,))
        conn.commit()
        return result.rowcount
    finally:
        conn.close()


# ── Subscription helpers ─────────────────────────────────────────────────────

def get_subscription(user_id: str) -> dict | None:
    # (the second read of every authenticated request: `auth_db.read_row`, see validate_session)
    row = read_row("SELECT * FROM subscriptions WHERE user_id = ?", (user_id,))
    return dict(row) if row else None


def upsert_subscription(user_id: str, stripe_customer_id: str, stripe_subscription_id: str,
                         plan: str, status: str, current_period_end: str = None):
    sub_id = str(uuid.uuid4())
    conn = get_connection()
    try:
        existing = conn.execute("SELECT id FROM subscriptions WHERE user_id = ?", (user_id,)).fetchone()
        if existing:
            conn.execute(
                "UPDATE subscriptions SET stripe_customer_id=?, stripe_subscription_id=?, "
                "plan=?, status=?, current_period_end=? WHERE user_id=?",
                (stripe_customer_id, stripe_subscription_id, plan, status, current_period_end, user_id),
            )
        else:
            conn.execute(
                "INSERT INTO subscriptions (id, user_id, stripe_customer_id, stripe_subscription_id, plan, status, current_period_end) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (sub_id, user_id, stripe_customer_id, stripe_subscription_id, plan, status, current_period_end),
            )
        conn.commit()
    finally:
        conn.close()


def get_subscription_by_stripe_customer(stripe_customer_id: str) -> dict | None:
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM subscriptions WHERE stripe_customer_id = ?", (stripe_customer_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_user_plan(user_id: str) -> str:
    sub = get_subscription(user_id)
    if not sub:
        return "free"
    # 'comped' = admin-granted free Pro access. Must be honored here or the
    # comp grant is invisible to AuthGuard (which gates on plan == 'pro').
    # Mirrors get_admin_stats / list_users_filtered, which also treat
    # 'comped' as a paid tier.
    if sub["status"] in ("active", "trialing", "comped"):
        return sub["plan"]
    return "free"


def change_password(user_id: str, current_password: str, new_password: str,
                    keep_token: str | None = None) -> bool:
    """Change a user's password. Returns True on success, False if current password is wrong.

    On success every OTHER session for this user is revoked — see `revoke_sessions`. The
    caller passes its own cookie as `keep_token` so the member stays signed in here.
    """
    conn = get_connection()
    try:
        row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            return False
        if not bcrypt.checkpw(current_password.encode("utf-8"), row["password_hash"].encode("utf-8")):
            return False
        new_hash = bcrypt.hashpw(new_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hash, user_id))
        conn.commit()
    finally:
        conn.close()
    # After the connection is closed, so the revoke never contends with this write.
    revoke_sessions(user_id, keep_token=keep_token)
    return True


def list_all_users() -> list[dict]:
    """Admin function: return all users with their subscription status."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT u.id, u.email, u.display_name, u.role, u.created_at, "
            "s.plan, s.status as sub_status, s.current_period_end "
            "FROM users u LEFT JOIN subscriptions s ON u.id = s.user_id "
            "ORDER BY u.created_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def list_users_filtered(search: str = None, plan_filter: str = None, sort_by: str = "created_at") -> list[dict]:
    """Admin function: return users with optional search, plan filter, and sorting. Includes tags."""
    conn = get_connection()
    try:
        query = (
            "SELECT u.id, u.email, u.display_name, u.role, u.created_at, "
            "u.last_login_at, u.email_verified, "
            "s.plan, s.status as sub_status, s.current_period_end, s.stripe_customer_id, "
            "GROUP_CONCAT(ut.tag, ',') as tags "
            "FROM users u LEFT JOIN subscriptions s ON u.id = s.user_id "
            "LEFT JOIN user_tags ut ON u.id = ut.user_id "
        )
        params = []
        conditions = []

        if search:
            conditions.append("u.email LIKE ?")
            params.append(f"%{search}%")

        if plan_filter == "pro":
            conditions.append("s.status IN ('active', 'trialing') AND s.plan = 'pro'")
        elif plan_filter == "comped":
            conditions.append("s.status = 'comped'")
        elif plan_filter == "free":
            conditions.append("(s.id IS NULL OR s.status NOT IN ('active', 'trialing', 'comped'))")

        if conditions:
            query += "WHERE " + " AND ".join(conditions) + " "

        query += "GROUP BY u.id "

        if sort_by == "email":
            query += "ORDER BY u.email ASC"
        else:
            query += "ORDER BY u.created_at DESC"

        rows = conn.execute(query, params).fetchall()
        result = []
        for r in rows:
            d = dict(r)
            d["tags"] = [t for t in d["tags"].split(",") if t] if d.get("tags") else []
            result.append(d)
        return result
    finally:
        conn.close()


def get_admin_stats() -> dict:
    """Admin function: return dashboard stats."""
    conn = get_connection()
    try:
        total_users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]

        pro_subscribers = conn.execute(
            "SELECT COUNT(*) FROM subscriptions WHERE status IN ('active', 'trialing', 'comped')"
        ).fetchone()[0]

        comped_count = conn.execute(
            "SELECT COUNT(*) FROM subscriptions WHERE status = 'comped'"
        ).fetchone()[0]

        paying_subscribers = pro_subscribers - comped_count
        mrr = paying_subscribers * PRO_PRICE_MONTHLY_USD

        now_iso = datetime.now(timezone.utc).isoformat()
        seven_days_ago = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
        thirty_days_ago = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()

        new_signups_7d = conn.execute(
            "SELECT COUNT(*) FROM users WHERE created_at > ?", (seven_days_ago,)
        ).fetchone()[0]

        new_signups_30d = conn.execute(
            "SELECT COUNT(*) FROM users WHERE created_at > ?", (thirty_days_ago,)
        ).fetchone()[0]

        # Signups by day for last 30 days
        rows = conn.execute(
            "SELECT DATE(created_at) as date, COUNT(*) as count "
            "FROM users WHERE created_at > ? "
            "GROUP BY DATE(created_at) ORDER BY date ASC",
            (thirty_days_ago,),
        ).fetchall()
        signups_by_day = [{"date": r["date"], "count": r["count"]} for r in rows]

        # Churn: canceled subscriptions in last 30 days
        churn_30d = conn.execute(
            "SELECT COUNT(*) FROM subscriptions WHERE status = 'canceled' AND created_at > ?",
            (thirty_days_ago,),
        ).fetchone()[0]

        # Unverified users
        unverified_count = conn.execute(
            "SELECT COUNT(*) FROM users WHERE email_verified = 0"
        ).fetchone()[0]

        # Active (non-expired) sessions
        active_sessions = conn.execute(
            "SELECT COUNT(*) FROM sessions WHERE expires_at > ?", (now_iso,)
        ).fetchone()[0]

        # Conversion rate
        conversion_rate = round(pro_subscribers / total_users * 100, 1) if total_users > 0 else 0.0

        return {
            "total_users": total_users,
            "pro_subscribers": pro_subscribers,
            "paying_subscribers": paying_subscribers,
            "comped_count": comped_count,
            "mrr": mrr,
            "new_signups_7d": new_signups_7d,
            "new_signups_30d": new_signups_30d,
            "signups_by_day": signups_by_day,
            "churn_30d": churn_30d,
            "unverified_count": unverified_count,
            "active_sessions": active_sessions,
            "conversion_rate": conversion_rate,
        }
    finally:
        conn.close()


def comp_user_access(email: str, grant: bool = True) -> dict:
    """Admin function: grant or revoke comped Pro access for a user."""
    conn = get_connection()
    try:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (email.lower().strip(),)).fetchone()
        if not row:
            raise ValueError(f"User not found: {email}")
        user_id = row["id"]

        if grant:
            existing = conn.execute("SELECT id FROM subscriptions WHERE user_id = ?", (user_id,)).fetchone()
            if existing:
                conn.execute(
                    "UPDATE subscriptions SET plan='pro', status='comped', "
                    "stripe_customer_id=NULL, stripe_subscription_id=NULL, current_period_end=NULL "
                    "WHERE user_id=?",
                    (user_id,),
                )
            else:
                sub_id = str(uuid.uuid4())
                conn.execute(
                    "INSERT INTO subscriptions (id, user_id, plan, status) VALUES (?, ?, 'pro', 'comped')",
                    (sub_id, user_id),
                )
            conn.commit()
            return {"ok": True, "email": email, "action": "granted"}
        else:
            conn.execute(
                "UPDATE subscriptions SET status='canceled' WHERE user_id=? AND status='comped'",
                (user_id,),
            )
            conn.commit()
            return {"ok": True, "email": email, "action": "revoked"}
    finally:
        conn.close()


# ── Email verification ──────────────────────────────────────────────────────

def create_email_verification(user_id: str) -> str:
    """Generate a verification token (24hr TTL). Returns the token string.
    Reuses existing valid token if one exists (prevents invalidating links already sent)."""
    conn = get_connection()
    try:
        # Check for existing valid token
        existing = conn.execute(
            "SELECT token, expires_at FROM email_verifications WHERE user_id = ?", (user_id,)
        ).fetchone()
        if existing:
            expires = datetime.fromisoformat(existing["expires_at"])
            if expires.tzinfo is None:
                expires = expires.replace(tzinfo=timezone.utc)
            # If existing token still has >1hr of life, reuse it
            if expires > datetime.now(timezone.utc) + timedelta(hours=1):
                return existing["token"]
            # Otherwise delete and create fresh
            conn.execute("DELETE FROM email_verifications WHERE user_id = ?", (user_id,))

        token = secrets.token_urlsafe(32)
        ver_id = str(uuid.uuid4())
        expires_at = datetime.now(timezone.utc) + timedelta(hours=24)
        conn.execute(
            "INSERT INTO email_verifications (id, user_id, token, expires_at) VALUES (?, ?, ?, ?)",
            (ver_id, user_id, token, expires_at.isoformat()),
        )
        conn.commit()
        return token
    finally:
        conn.close()


def verify_email_token(token: str) -> str | None:
    """Validate a verification token. Returns user_id on success, None on failure."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT user_id, expires_at FROM email_verifications WHERE token = ?", (token,)
        ).fetchone()
        if not row:
            return None
        expires = datetime.fromisoformat(row["expires_at"])
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if expires < datetime.now(timezone.utc):
            conn.execute("DELETE FROM email_verifications WHERE token = ?", (token,))
            conn.commit()
            return None
        # Mark user verified and clean up
        conn.execute("UPDATE users SET email_verified = 1 WHERE id = ?", (row["user_id"],))
        conn.execute("DELETE FROM email_verifications WHERE token = ?", (token,))
        conn.commit()
        return row["user_id"]
    finally:
        conn.close()


# ── Password reset ──────────────────────────────────────────────────────────

# ⛔⛔ TWO PURPOSES SHARE THIS TABLE, AND NEITHER MAY REDEEM THE OTHER'S TOKEN.
#
# `password_resets` now backs a password reset AND the admin-issued smoke-account login link.
# They share the storage because they share the property that matters — a single-use, expiring,
# unguessable string — and a second table would be a second implementation of single-use
# semantics, which is the thing most worth having exactly one of.
#
# ⭐ THE DANGEROUS DIRECTION IS NOT THE OBVIOUS ONE. "A login token must not reset a password" is
# the one that reads as scary; the one that actually costs you is the reverse — a leaked
# PASSWORD-RESET token being redeemed as a LOGIN, which would turn every reset email into a
# bearer credential for the account. Both directions are filtered, both are railed, and the
# filters live in these two functions and nowhere else.
PURPOSE_RESET = "reset"
PURPOSE_SMOKE_LOGIN = "smoke-login"


def _mint_token(purpose: str) -> str:
    """Mint the token body for `purpose`. 256 bits of entropy either way — only the ALPHABET differs.

    ⚰️ WHY SMOKE-LOGIN IS DIFFERENT. 2026-09-12, Pixel 8 on BrowserStack Live: the Android mirror
    keyboard AUTO-CAPITALISES, and `token_urlsafe` is case-sensitive base64url, so the link could not
    be typed onto the device at all — the whole Android glass leg was lost to it. Read back off the
    device, an intended `...TT8786rRI3sGUWFyQHKb8Ep4OK4PxBFozzXw` arrived as
    `:786rri3sguwfyqhkb8ep4ok4pxbfozzxw`.

    ⭐ base32 IS THE FIX, not a shortened alphabet. RFC 4648 base32 is case-insensitive BY
    DEFINITION, so lowercasing on the way in is lossless rather than a collision risk, and 32 random
    bytes still carry their full 256 bits — this trades no entropy for the typeability. A hand-rolled
    "lowercase letters and digits" alphabet would have had to be lengthened to keep the same entropy
    and would have invited exactly that arithmetic to be got wrong.

    ⛔ PASSWORD-RESET TOKENS ARE UNCHANGED AND MUST STAY THAT WAY. They are a MEMBER-facing
    credential that arrives by email and is never typed by hand, so they gain nothing here; widening
    the change to them would be a security-relevant edit made for a testing convenience.
    `test_reset_tokens_are_untouched_by_the_smoke_login_alphabet` is the rail on that.
    """
    if purpose != PURPOSE_SMOKE_LOGIN:
        return secrets.token_urlsafe(32)
    return base64.b32encode(secrets.token_bytes(32)).decode("ascii").rstrip("=").lower()


def _create_single_use_token(user_id: str, purpose: str, ttl: timedelta) -> str:
    """One implementation of "mint a single-use, expiring token for this user and purpose".

    ⛔ THE DELETE IS SCOPED BY PURPOSE. It used to be `WHERE user_id = ? AND used = 0`, which was
    correct while one purpose existed and becomes a cross-purpose eviction the moment two do:
    issuing a login link would silently cancel a password reset the same member had in flight
    (and vice versa), producing a "the link in my email stopped working" report with no trace.
    """
    token = _mint_token(purpose)
    row_id = str(uuid.uuid4())
    expires_at = datetime.now(timezone.utc) + ttl
    conn = get_connection()
    try:
        conn.execute(
            "DELETE FROM password_resets WHERE user_id = ? AND used = 0 AND purpose = ?",
            (user_id, purpose),
        )
        conn.execute(
            "INSERT INTO password_resets (id, user_id, token, expires_at, purpose) "
            "VALUES (?, ?, ?, ?, ?)",
            (row_id, user_id, token, expires_at.isoformat(), purpose),
        )
        conn.commit()
        return token
    finally:
        conn.close()


def _redeem_single_use_token(conn, token: str, purpose: str):
    """Return the row for a VALID, unused, unexpired token of exactly `purpose`, else None.

    Does not mark it used — the caller does that in the same transaction as whatever the token
    buys, so a failure between validation and effect cannot burn the token for nothing.
    """
    row = conn.execute(
        "SELECT id, user_id, expires_at, used, purpose FROM password_resets WHERE token = ?",
        (token,),
    ).fetchone()
    if not row or row["used"]:
        return None
    # ⛔ THE PURPOSE CHECK. Never `!=` against one value — an unknown purpose must also fail.
    if row["purpose"] != purpose:
        return None
    expires = datetime.fromisoformat(row["expires_at"])
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if expires < datetime.now(timezone.utc):
        return None
    return row


def create_password_reset(email: str) -> str | None:
    """Generate a password reset token (1hr TTL). Returns token or None if user not found."""
    user = get_user_by_email(email)
    if not user:
        return None
    return _create_single_use_token(user["id"], PURPOSE_RESET, timedelta(hours=1))


def execute_password_reset(token: str, new_password: str) -> bool:
    """Validate reset token and update password. Returns True on success."""
    conn = get_connection()
    try:
        row = _redeem_single_use_token(conn, token, PURPOSE_RESET)
        if not row:
            return False
        # Update password
        new_hash = bcrypt.hashpw(new_password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hash, row["user_id"]))
        conn.execute("UPDATE password_resets SET used = 1 WHERE id = ?", (row["id"],))
        conn.commit()
        user_id = row["user_id"]
    finally:
        conn.close()
    # ⛔ ALL of them. This is the forgot-password path — the one a member uses when they
    # are locked out or compromised — and there is no caller session to preserve.
    revoke_sessions(user_id, keep_token=None)
    return True


# ── Smoke-account login link (admin-issued, single-use) ──────────────────────

#: Minted 5 minutes before it is typed into a device address bar and burned on first use. Short
#: because the token travels through a THIRD PARTY: it is typed into the BrowserStack Live mirror,
#: so it passes through their client and lands in their session recording and in this app's own
#: access log as a query string. Single-use plus a five-minute floor is what makes that acceptable
#: for a synthetic account and would NOT make it acceptable for a real one.
# ⛔ TWO MINUTES, NOT FIVE (hardened 2026-09-12). The link is a bearer credential typed into a
# third party's client, and the operator mints it seconds before using it — five minutes was
# three minutes of pure exposure buying nothing. ⚰️ It was shortened after a mistyped
# navigation sent a live token to a search engine: the token had already expired by the time
# that was noticed, and the smaller this number is the more often that is true.
SMOKE_LOGIN_TTL = timedelta(minutes=2)


def create_smoke_login_token(user_id: str) -> str:
    """Mint a single-use login token for `user_id`. The CALLER owns every authorisation check —
    admin session, the env flag, and the one-id allow-list — because those are policy and this
    is storage. Keeping them out of here is what stops a future caller acquiring the capability
    by importing it (`lesson_a_flag_closes_one_door_a_capability_closes_all` cuts the other way
    only if the door is the one place the policy lives)."""
    return _create_single_use_token(user_id, PURPOSE_SMOKE_LOGIN, SMOKE_LOGIN_TTL)


def redeem_smoke_login_token(token: str) -> str | None:
    """Burn a smoke-login token and return its user id, or None if it is not valid RIGHT NOW.

    ⭐ THE ROW IS MARKED USED IN THE SAME TRANSACTION AS THE READ. Two devices redeeming the same
    link concurrently must not both get a session: SQLite serialises the write, so the second
    `UPDATE ... WHERE id = ? AND used = 0` touches zero rows and that caller is refused. Checking
    `used` and then setting it in two statements would leave exactly that race open.
    """
    # ⭐ NORMALISE AT THIS BOUNDARY, NOT INSIDE THE SHARED HELPER. Smoke-login tokens are base32,
    # which is case-insensitive by definition; password-reset tokens are base64url, where case is
    # meaningful. Lowercasing inside `_redeem_single_use_token` would therefore be correct for one
    # purpose and silently wrong for the other.
    token = (token or "").strip().lower()
    conn = get_connection()
    try:
        row = _redeem_single_use_token(conn, token, PURPOSE_SMOKE_LOGIN)
        if not row:
            return None
        cur = conn.execute(
            "UPDATE password_resets SET used = 1 WHERE id = ? AND used = 0", (row["id"],)
        )
        conn.commit()
        if cur.rowcount != 1:
            return None
        return row["user_id"]
    finally:
        conn.close()


def cleanup_expired_tokens():
    """Delete expired verification and reset tokens."""
    conn = get_connection()
    try:
        now = datetime.now(timezone.utc).isoformat()
        v = conn.execute("DELETE FROM email_verifications WHERE expires_at < ?", (now,))
        r = conn.execute("DELETE FROM password_resets WHERE expires_at < ?", (now,))
        conn.commit()
        return v.rowcount + r.rowcount
    finally:
        conn.close()


# ── Activity logging ──────────────────────────────────────────────────────

def log_activity(user_id: str, action: str, details: str = "", ip_address: str = ""):
    """Insert an activity log entry."""
    entry_id = str(uuid.uuid4())
    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO activity_log (id, user_id, action, details, ip_address) VALUES (?, ?, ?, ?, ?)",
            (entry_id, user_id, action, details, ip_address),
        )
        conn.commit()
    except Exception as e:
        print(f"[activity] Failed to log {action} for {user_id}: {e}")
    finally:
        conn.close()


def get_recent_activity(limit: int = 50) -> list[dict]:
    """Return the most recent activity entries joined with user info."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT a.id, a.user_id, a.action, a.details, a.ip_address, a.created_at, "
            "u.email, u.display_name "
            "FROM activity_log a JOIN users u ON a.user_id = u.id "
            "WHERE a.action <> 'desk_usage' "
            "ORDER BY a.created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_user_activity(user_id: str, limit: int = 20) -> list[dict]:
    """Return activity entries for a specific user."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT id, action, details, ip_address, created_at "
            "FROM activity_log WHERE user_id = ? AND action <> 'desk_usage' "
            "ORDER BY created_at DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


FEEDBACK_KINDS = ("idea", "bug", "praise", "other")


def submit_feedback(user_id: str, email: str, page: str, message: str, rating: int = None, kind: str = None) -> dict:
    """Insert a feedback entry. `kind` is what the member said it is (idea, bug, praise, other); unknown reads as None."""
    fb_id = str(uuid.uuid4())
    kind = kind if kind in FEEDBACK_KINDS else None
    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO feedback (id, user_id, email, page, message, rating, kind, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'new')",
            (fb_id, user_id, email, page, message, rating, kind),
        )
        conn.commit()
        return {"id": fb_id, "ok": True}
    finally:
        conn.close()


def get_recent_feedback(limit: int = 50) -> list[dict]:
    """Return feedback newest first."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT id, user_id, email, page, message, rating, kind, COALESCE(status, 'new') AS status, ticket_id, created_at "
            "FROM feedback ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_feedback(fb_id: str) -> dict | None:
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM feedback WHERE id = ?", (fb_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def mark_feedback_replied(fb_id: str, ticket_id: str) -> None:
    conn = get_connection()
    try:
        conn.execute("UPDATE feedback SET status = 'replied', ticket_id = ? WHERE id = ?", (ticket_id, fb_id))
        conn.commit()
    finally:
        conn.close()


def mark_feedback_read(fb_id: str) -> bool:
    """The team read this feedback and it needs no reply (a thank-you, a note): it leaves the 'new' list and the
    support digest. Only 'new' feedback changes, so one that was answered stays 'replied'. False when there is no
    such feedback. It can still be answered afterwards (mark_feedback_replied)."""
    conn = get_connection()
    try:
        cur = conn.execute("UPDATE feedback SET status = 'read' WHERE id = ? AND COALESCE(status, 'new') = 'new'", (fb_id,))
        conn.commit()
        if (cur.rowcount or 0) > 0:
            return True
        return conn.execute("SELECT 1 FROM feedback WHERE id = ?", (fb_id,)).fetchone() is not None
    finally:
        conn.close()


def get_unanswered_feedback(days: int = 30, now: datetime | None = None) -> list[dict]:
    """Feedback from the last `days` days that nobody has looked at (still 'new': not answered, not read and put
    aside, no conversation opened from it), oldest first. For the support digest, so it carries the member's display name, kind and page: never their
    email, never their words."""
    since = ((now or datetime.now(timezone.utc)) - timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT f.id, f.kind, f.page, f.created_at, u.display_name "
            "FROM feedback f LEFT JOIN users u ON f.user_id = u.id "
            "WHERE COALESCE(f.status, 'new') = 'new' AND f.ticket_id IS NULL AND f.created_at >= ? "
            "ORDER BY f.created_at ASC",
            (since,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def add_user_tag(user_id: str, tag: str) -> dict:
    """Add a tag to a user (ignore duplicate)."""
    tag_id = str(uuid.uuid4())
    conn = get_connection()
    try:
        conn.execute(
            "INSERT OR IGNORE INTO user_tags (id, user_id, tag) VALUES (?, ?, ?)",
            (tag_id, user_id, tag),
        )
        conn.commit()
        return {"ok": True, "user_id": user_id, "tag": tag}
    finally:
        conn.close()


def remove_user_tag(user_id: str, tag: str) -> dict:
    """Remove a tag from a user."""
    conn = get_connection()
    try:
        conn.execute(
            "DELETE FROM user_tags WHERE user_id = ? AND tag = ?",
            (user_id, tag),
        )
        conn.commit()
        return {"ok": True, "user_id": user_id, "tag": tag}
    finally:
        conn.close()


def get_user_tags(user_id: str) -> list[str]:
    """Return list of tag strings for a user."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT tag FROM user_tags WHERE user_id = ? ORDER BY created_at ASC",
            (user_id,),
        ).fetchall()
        return [r["tag"] for r in rows]
    finally:
        conn.close()


def record_mrr_snapshot():
    """Record a daily MRR snapshot — upsert on date."""
    conn = get_connection()
    try:
        total_users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        pro_subscribers = conn.execute(
            "SELECT COUNT(*) FROM subscriptions WHERE status IN ('active', 'trialing', 'comped')"
        ).fetchone()[0]
        comped_count = conn.execute(
            "SELECT COUNT(*) FROM subscriptions WHERE status = 'comped'"
        ).fetchone()[0]
        paying = pro_subscribers - comped_count
        mrr = paying * PRO_PRICE_MONTHLY_USD
        churn_count = conn.execute(
            "SELECT COUNT(*) FROM subscriptions WHERE status = 'canceled'"
        ).fetchone()[0]
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        snap_id = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO mrr_snapshots (id, date, total_users, pro_subscribers, comped_count, mrr, churn_count) "
            "VALUES (?, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(date) DO UPDATE SET total_users=excluded.total_users, "
            "pro_subscribers=excluded.pro_subscribers, comped_count=excluded.comped_count, "
            "mrr=excluded.mrr, churn_count=excluded.churn_count",
            (snap_id, today, total_users, pro_subscribers, comped_count, mrr, churn_count),
        )
        conn.commit()
        print(f"[mrr] Snapshot recorded for {today}: MRR=${mrr}, subs={pro_subscribers}")
    except Exception as e:
        print(f"[mrr] Failed to record snapshot: {e}")
    finally:
        conn.close()


def get_mrr_history(days: int = 90) -> list[dict]:
    """Return last N days of MRR snapshots."""
    conn = get_connection()
    try:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%d")
        rows = conn.execute(
            "SELECT date, total_users, pro_subscribers, comped_count, mrr, churn_count "
            "FROM mrr_snapshots WHERE date >= ? ORDER BY date ASC",
            (cutoff,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def add_admin_note(user_id: str, note: str, admin_email: str) -> dict:
    """Insert an admin note for a user."""
    note_id = str(uuid.uuid4())
    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO admin_notes (id, user_id, note, admin_email) VALUES (?, ?, ?, ?)",
            (note_id, user_id, note, admin_email),
        )
        conn.commit()
        return {"id": note_id, "user_id": user_id, "note": note, "admin_email": admin_email}
    finally:
        conn.close()


def get_admin_notes(user_id: str) -> list[dict]:
    """Return all admin notes for a user, newest first."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT id, user_id, note, admin_email, created_at "
            "FROM admin_notes WHERE user_id = ? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def list_admin_todos() -> list[dict]:
    """Return the shared admin to-do list. Open tasks first (by sort_order),
    then completed tasks (most recently completed first)."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT id, task, done, created_by, completed_by, completed_at, sort_order, created_at "
            "FROM admin_todos "
            "ORDER BY done ASC, "
            "  CASE WHEN done = 0 THEN sort_order END ASC, "
            "  CASE WHEN done = 0 THEN created_at END ASC, "
            "  completed_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def add_admin_todo(task: str, admin_email: str) -> dict:
    """Add a task to the shared admin to-do list."""
    todo_id = str(uuid.uuid4())
    conn = get_connection()
    try:
        # New open tasks go to the bottom of the open list.
        row = conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM admin_todos WHERE done = 0"
        ).fetchone()
        sort_order = row["next"] if row else 1
        conn.execute(
            "INSERT INTO admin_todos (id, task, created_by, sort_order) VALUES (?, ?, ?, ?)",
            (todo_id, task, admin_email, sort_order),
        )
        conn.commit()
        return _get_admin_todo(conn, todo_id)
    finally:
        conn.close()


def _get_admin_todo(conn, todo_id: str) -> dict | None:
    row = conn.execute(
        "SELECT id, task, done, created_by, completed_by, completed_at, sort_order, created_at "
        "FROM admin_todos WHERE id = ?",
        (todo_id,),
    ).fetchone()
    return dict(row) if row else None


def set_admin_todo_done(todo_id: str, done: bool, admin_email: str) -> dict | None:
    """Cross a task off (done=True) or restore it (done=False)."""
    conn = get_connection()
    try:
        if done:
            conn.execute(
                "UPDATE admin_todos SET done = 1, completed_by = ?, "
                "completed_at = CURRENT_TIMESTAMP WHERE id = ?",
                (admin_email, todo_id),
            )
        else:
            conn.execute(
                "UPDATE admin_todos SET done = 0, completed_by = NULL, "
                "completed_at = NULL WHERE id = ?",
                (todo_id,),
            )
        conn.commit()
        return _get_admin_todo(conn, todo_id)
    finally:
        conn.close()


def update_admin_todo(todo_id: str, task: str) -> dict | None:
    """Edit the text of a task."""
    conn = get_connection()
    try:
        conn.execute("UPDATE admin_todos SET task = ? WHERE id = ?", (task, todo_id))
        conn.commit()
        return _get_admin_todo(conn, todo_id)
    finally:
        conn.close()


def delete_admin_todo(todo_id: str) -> bool:
    """Permanently remove a task from the shared list."""
    conn = get_connection()
    try:
        cur = conn.execute("DELETE FROM admin_todos WHERE id = ?", (todo_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def _page_views_cutoff(delta: timedelta) -> str:
    """A cutoff in the text form ``page_views.created_at`` is stored in.

    The column defaults to SQLite's CURRENT_TIMESTAMP, ``YYYY-MM-DD HH:MM:SS`` (a space).
    An ISO cutoff (``...T...+00:00``) sorts ABOVE every same-day stored value because
    ``' ' < 'T'``, so a "last 60 seconds" or "last 5 minutes" window matched nothing:
    the page-view dedup never fired and the admin "active now" list was always empty.
    """
    return (datetime.now(timezone.utc) - delta).strftime(_SQLITE_TS)


def log_page_view(user_id: str, page: str):
    """Insert a page view with 60-second dedup per user+page."""
    conn = get_connection()
    try:
        # Check if same page was logged within last 60 seconds
        cutoff = _page_views_cutoff(timedelta(seconds=60))
        existing = conn.execute(
            "SELECT id FROM page_views WHERE user_id = ? AND page = ? AND created_at > ?",
            (user_id, page, cutoff),
        ).fetchone()
        if existing:
            return
        view_id = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO page_views (id, user_id, page) VALUES (?, ?, ?)",
            (view_id, user_id, page),
        )
        conn.commit()
    except Exception as e:
        print(f"[pageview] Failed to log: {e}")
    finally:
        conn.close()


def get_page_analytics(days: int = 7) -> list[dict]:
    """Return top pages by view count with unique user counts.

    ``unique_users`` skips anonymised rows: account deletion keeps a member's page views but
    sets ``user_id`` to '' (the column is NOT NULL), and ``COUNT(DISTINCT user_id)`` would count
    that '' as one extra visitor. ``NULLIF`` makes it NULL, which COUNT ignores. The views
    themselves still count -- the traffic happened.
    """
    conn = get_connection()
    try:
        cutoff = _page_views_cutoff(timedelta(days=days))
        rows = conn.execute(
            "SELECT page, COUNT(*) as views, COUNT(DISTINCT NULLIF(user_id, '')) as unique_users "
            "FROM page_views WHERE created_at > ? "
            "GROUP BY page ORDER BY views DESC LIMIT 20",
            (cutoff,),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_user_engagement(user_id: str) -> dict:
    """Return page view stats for a user."""
    conn = get_connection()
    try:
        total = conn.execute(
            "SELECT COUNT(*) FROM page_views WHERE user_id = ?", (user_id,)
        ).fetchone()[0]
        unique = conn.execute(
            "SELECT COUNT(DISTINCT page) FROM page_views WHERE user_id = ?", (user_id,)
        ).fetchone()[0]
        last_row = conn.execute(
            "SELECT page FROM page_views WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
            (user_id,),
        ).fetchone()
        return {
            "total_page_views": total,
            "unique_pages": unique,
            "last_active_page": last_row["page"] if last_row else None,
        }
    finally:
        conn.close()


def get_user_detail(user_id: str) -> dict | None:
    """Return full user detail: user info + subscription + journal/watchlist counts + recent activity."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT id, email, display_name, role, email_verified, created_at, last_login_at "
            "FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        if not row:
            return None
        user = dict(row)

        # Subscription info
        sub_row = conn.execute(
            "SELECT plan, status, stripe_customer_id, stripe_subscription_id, current_period_end, created_at "
            "FROM subscriptions WHERE user_id = ?",
            (user_id,),
        ).fetchone()
        user["subscription"] = dict(sub_row) if sub_row else None
        # Flatten sub_status for frontend getUserPlan compatibility
        user["sub_status"] = sub_row["status"] if sub_row else None
        user["stripe_customer_id"] = sub_row["stripe_customer_id"] if sub_row else None
        user["current_period_end"] = sub_row["current_period_end"] if sub_row else None

        # Journal entry count
        user["journal_count"] = conn.execute(
            "SELECT COUNT(*) FROM journal_entries WHERE user_id = ?", (user_id,)
        ).fetchone()[0]

        # Watchlist count
        user["watchlist_count"] = conn.execute(
            "SELECT COUNT(*) FROM watchlists WHERE user_id = ?", (user_id,)
        ).fetchone()[0]

        # Last 10 activity entries
        activity_rows = conn.execute(
            "SELECT id, action, details, ip_address, created_at "
            "FROM activity_log WHERE user_id = ? AND action <> 'desk_usage' "
            "ORDER BY created_at DESC LIMIT 10",
            (user_id,),
        ).fetchall()
        user["recent_activity"] = [dict(r) for r in activity_rows]

        # Admin notes
        note_rows = conn.execute(
            "SELECT id, note, admin_email, created_at "
            "FROM admin_notes WHERE user_id = ? ORDER BY created_at DESC",
            (user_id,),
        ).fetchall()
        user["notes"] = [dict(r) for r in note_rows]

        # Engagement stats
        total_pv = conn.execute(
            "SELECT COUNT(*) FROM page_views WHERE user_id = ?", (user_id,)
        ).fetchone()[0]
        unique_pv = conn.execute(
            "SELECT COUNT(DISTINCT page) FROM page_views WHERE user_id = ?", (user_id,)
        ).fetchone()[0]
        last_pv = conn.execute(
            "SELECT page FROM page_views WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
            (user_id,),
        ).fetchone()
        user["engagement"] = {
            "total_page_views": total_pv,
            "unique_pages": unique_pv,
            "last_active_page": last_pv["page"] if last_pv else None,
        }

        # Tags
        tag_rows = conn.execute(
            "SELECT tag FROM user_tags WHERE user_id = ? ORDER BY created_at ASC",
            (user_id,),
        ).fetchall()
        user["tags"] = [r["tag"] for r in tag_rows]

        # Login history (last 10 logins with IP)
        login_rows = conn.execute(
            "SELECT ip_address, created_at "
            "FROM activity_log WHERE user_id = ? AND action = 'login' "
            "ORDER BY created_at DESC LIMIT 10",
            (user_id,),
        ).fetchall()
        user["login_history"] = [dict(r) for r in login_rows]

        return user
    finally:
        conn.close()


# ── Referral tracking ──────────────────────────────────────────────────────

def generate_referral_code(user_id: str) -> str:
    """Create a unique 8-char alphanumeric referral code for a user."""
    import string
    import random
    conn = get_connection()
    try:
        # Check if user already has a code
        user_row = conn.execute("SELECT referral_code FROM users WHERE id = ?", (user_id,)).fetchone()
        if user_row and user_row["referral_code"]:
            return user_row["referral_code"]

        # Generate unique code
        chars = string.ascii_uppercase + string.digits
        for _ in range(20):  # retry up to 20 times
            code = ''.join(random.choices(chars, k=8))
            try:
                ref_id = str(uuid.uuid4())
                conn.execute(
                    "INSERT INTO referrals (id, referrer_user_id, referral_code) VALUES (?, ?, ?)",
                    (ref_id, user_id, code),
                )
                conn.execute("UPDATE users SET referral_code = ? WHERE id = ?", (code, user_id))
                conn.commit()
                return code
            except Exception:
                conn.rollback()
                continue
        raise RuntimeError("Failed to generate unique referral code")
    finally:
        conn.close()


def get_referral_code(user_id: str) -> str:
    """Return existing referral code or generate a new one."""
    conn = get_connection()
    try:
        row = conn.execute("SELECT referral_code FROM users WHERE id = ?", (user_id,)).fetchone()
        if row and row["referral_code"]:
            return row["referral_code"]
    finally:
        conn.close()
    return generate_referral_code(user_id)


def apply_referral(referred_user_id: str, code: str) -> bool:
    """Mark a referral as completed, linking the referred user."""
    conn = get_connection()
    try:
        # Find the referral row for this code that hasn't been used yet
        row = conn.execute(
            "SELECT id, referrer_user_id FROM referrals WHERE referral_code = ? AND status = 'pending' LIMIT 1",
            (code,),
        ).fetchone()
        if not row:
            # Code might exist but all slots used — create a new completed entry
            referrer_row = conn.execute(
                "SELECT referrer_user_id FROM referrals WHERE referral_code = ? LIMIT 1",
                (code,),
            ).fetchone()
            if not referrer_row:
                return False
            ref_id = str(uuid.uuid4())
            conn.execute(
                "INSERT INTO referrals (id, referrer_user_id, referred_user_id, referral_code, status) "
                "VALUES (?, ?, ?, ?, 'completed')",
                (ref_id, referrer_row["referrer_user_id"], referred_user_id, code),
            )
            conn.commit()
            return True
        # Update the existing pending row
        conn.execute(
            "UPDATE referrals SET referred_user_id = ?, status = 'completed' WHERE id = ?",
            (referred_user_id, row["id"]),
        )
        conn.commit()
        return True
    finally:
        conn.close()


def get_referral_stats(user_id: str) -> dict:
    """Return referral stats for a user."""
    code = get_referral_code(user_id)
    conn = get_connection()
    try:
        total = conn.execute(
            "SELECT COUNT(*) FROM referrals WHERE referrer_user_id = ?", (user_id,)
        ).fetchone()[0]
        successful = conn.execute(
            "SELECT COUNT(*) FROM referrals WHERE referrer_user_id = ? AND status = 'completed'",
            (user_id,),
        ).fetchone()[0]
        return {
            "code": code,
            "total_referrals": total,
            "successful_referrals": successful,
        }
    finally:
        conn.close()


def get_admin_referral_stats() -> dict:
    """Return admin-level referral program statistics."""
    conn = get_connection()
    try:
        total_referrals = conn.execute("SELECT COUNT(*) FROM referrals").fetchone()[0]
        completed = conn.execute(
            "SELECT COUNT(*) FROM referrals WHERE status = 'completed'"
        ).fetchone()[0]
        conversion_rate = round(completed / total_referrals * 100, 1) if total_referrals > 0 else 0.0

        # Top referrers
        rows = conn.execute(
            "SELECT r.referrer_user_id, u.email, r.referral_code, "
            "COUNT(*) as total, "
            "SUM(CASE WHEN r.status = 'completed' THEN 1 ELSE 0 END) as successful "
            "FROM referrals r JOIN users u ON r.referrer_user_id = u.id "
            "GROUP BY r.referrer_user_id "
            "ORDER BY successful DESC, total DESC LIMIT 20"
        ).fetchall()
        top_referrers = [
            {
                "email": r["email"],
                "code": r["referral_code"],
                "total": r["total"],
                "successful": r["successful"],
            }
            for r in rows
        ]

        return {
            "total_referrals": total_referrals,
            "completed_referrals": completed,
            "conversion_rate": conversion_rate,
            "top_referrers": top_referrers,
        }
    finally:
        conn.close()


# ── Login history ──────────────────────────────────────────────────────────

def get_login_history(user_id: str, limit: int = 10) -> list[dict]:
    """Return last N login entries with IP + timestamp."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT ip_address, created_at "
            "FROM activity_log WHERE user_id = ? AND action = 'login' "
            "ORDER BY created_at DESC LIMIT ?",
            (user_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


# ── Active users ───────────────────────────────────────────────────────────

def get_active_now(minutes: int = 5) -> dict:
    """Return users active in the last N minutes based on page_views."""
    conn = get_connection()
    try:
        cutoff = _page_views_cutoff(timedelta(minutes=minutes))
        rows = conn.execute(
            "SELECT pv.user_id, u.email, pv.page, MAX(pv.created_at) as last_seen "
            "FROM page_views pv JOIN users u ON pv.user_id = u.id "
            "WHERE pv.created_at > ? "
            "GROUP BY pv.user_id "
            "ORDER BY last_seen DESC",
            (cutoff,),
        ).fetchall()
        users = [{"email": r["email"], "page": r["page"], "last_seen": r["last_seen"]} for r in rows]
        return {"count": len(users), "users": users}
    finally:
        conn.close()


# ── Support tickets ───────────────────────────────────────────────────────

# What a conversation can be filed under: the Support form's topics, plus 'general' (the default, and what
# anything else is stored as).
TICKET_CATEGORIES = ("general", "question", "bug", "account", "feature", "other")

# Release 2: what a conversation is to the member. A report is a problem, an idea or a question (the report
# panel's three kinds); anything else (the Support form's other topics, old rows, what the team opened) is a
# message. ⛔ ONE FACT IN TWO FILES: auth_db's backfill maps category to kind with a SQL CASE, and this is the same
# map. tests/test_support_reports.py runs both over every category.
REPORT_KINDS = ("problem", "idea", "question")
TICKET_KINDS = REPORT_KINDS + ("message",)
KIND_CATEGORY = {"problem": "bug", "idea": "feature", "question": "question"}    # how a report is filed
_CATEGORY_KIND = {category: kind for kind, category in KIND_CATEGORY.items()}
KIND_NOUN = {"problem": "Report", "idea": "Idea", "question": "Question", "message": "Message"}
# How the team closed it. The last two are for ideas only, and are sent with a line of why.
OUTCOMES = ("fixed", "answered", "planned", "not_planned")
IDEA_OUTCOMES = ("planned", "not_planned")
OUTCOME_REASON_MAX = 300


def kind_for_category(category) -> str:
    return _CATEGORY_KIND.get(category, "message")


def member_label(kind, public_no) -> str:
    """What a member reads a conversation called: "Report 1042", "Idea 1042", "Question 1042", "Message 1042".
    "" when it has no number (a row no migration has numbered yet)."""
    return f"{KIND_NOUN.get(kind, KIND_NOUN['message'])} {public_no}" if public_no else ""


def _ticket_by_token(conn, user_id: str, client_token: str) -> tuple[dict, tuple] | None:
    """The conversation this member already opened with this draft token: (it, in create_ticket's own shape;
    its words as they are stored, the subject and the first message)."""
    row = conn.execute(
        "SELECT id, subject, category, status, public_no, kind FROM support_tickets "
        "WHERE user_id = ? AND client_token = ?", (user_id, client_token)).fetchone()
    if not row:
        return None
    first = conn.execute(
        "SELECT id, message FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1",
        (row["id"],)).fetchone()
    held = {"id": row["id"], "subject": row["subject"], "category": row["category"], "status": row["status"],
            "message_id": first["id"] if first else None, "public_no": row["public_no"],
            "kind": row["kind"] or kind_for_category(row["category"]), "created": False}
    return held, (row["subject"], first["message"] if first else None)


def create_ticket(user_id: str, subject: str, message: str, category: str = "general", *,
                  kind: str | None = None, client_token: str | None = None,
                  context=None, server: dict | None = None, route_of=None) -> dict:
    """Create a new support ticket with its first message. An unknown `category` is stored as 'general'; `kind`
    defaults to what the category means (kind_for_category).

    It takes the next member-facing number (support_ticket_numbers: AUTOINCREMENT, so a number is never handed
    out twice, whatever was deleted since), and with `context` or `server` it stores the report_context row.
    `context` is cleaned HERE (report_context.clean_context, with the caller's `route_of`: see failed_path
    there), so no caller can store what the browser sent as it came. So are the words: a lone surrogate in the
    subject or the message is replaced (support_notices.clean_typed), or the row could not be written. One
    connection, one commit: a conversation never exists without its number or its first message.

    `client_token` makes the send idempotent. ⛔ A TOKEN STANDS FOR ONE EXACT TEXT:
      * the same member, the same token and the same words (subject and message, as stored): the first
        conversation comes back with `created` False and nothing is written (a double tap, a retry after a
        timeout whose first try did arrive);
      * the same token and DIFFERENT words: these words are a new conversation, stored WITHOUT the token (the
        unique index on (user_id, client_token) keeps holding), `created` True. ⚰️ Until 2026-12-23 they got the
        first conversation back and were stored nowhere: a member's words, dropped without a sound.
    Two sends racing each other are settled by that index, then by the same comparison."""
    from api.services import report_context
    from api.services.auth_db import ensure_support_ready
    from api.services.support_notices import clean_typed
    ensure_support_ready()            # start-up could not migrate: do it now, or SupportNotReady (a 503)
    subject, message = clean_typed(subject), clean_typed(message)
    category = category if category in TICKET_CATEGORIES else "general"
    kind = kind if kind in TICKET_KINDS else kind_for_category(category)
    token = client_token or None
    conn = get_connection()
    try:
        if token:
            held = _ticket_by_token(conn, user_id, token)
            if held and held[1] == (subject, message):
                return held[0]
            if held:
                token = None          # the token already stands for other words: these are kept, without it
        while True:
            ticket_id = str(uuid.uuid4())
            msg_id = str(uuid.uuid4())
            try:
                public_no = conn.execute("INSERT INTO support_ticket_numbers DEFAULT VALUES").lastrowid
                conn.execute(
                    "INSERT INTO support_tickets (id, user_id, subject, category, public_no, kind, client_token) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (ticket_id, user_id, subject, category, public_no, kind, token),
                )
                conn.execute(
                    "INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, message) VALUES (?, ?, ?, 'user', ?)",
                    (msg_id, ticket_id, user_id, message),
                )
                if context is not None or server is not None:
                    cleaned = report_context.clean_context(context, route_of=route_of)
                    # Release 4: the bar a member pointed at is stored beside the context (payload_json), never
                    # in client_json. ⛔ Storing it is ALL that happens: no bars are read, no provider is asked,
                    # nothing is queued and no notice changes (tests/test_bar_report.py).
                    bar = cleaned.pop("bar", None)
                    cols = report_context.columns(cleaned)
                    conn.execute(
                        "INSERT INTO report_context (ticket_id, schema_v, page_path, page_name, symbol, timeframe, build_id,"
                        " client_json, server_json, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (ticket_id, report_context.SCHEMA_V, cols["page_path"], cols["page_name"], cols["symbol"],
                         cols["timeframe"], cols["build_id"], report_context.encoded(cleaned),
                         json.dumps(server if isinstance(server, dict) else {}, ensure_ascii=True, separators=(",", ":")),
                         report_context.encoded({"bar": bar}) if bar else None),
                    )
                conn.commit()
                break
            except sqlite3.IntegrityError:
                # The same token, sent twice at once: the other send won the index. Ours is undone. The same
                # words: theirs is the answer. Other words: ours goes in again without the token.
                conn.rollback()
                held = _ticket_by_token(conn, user_id, token) if token else None
                if not held:
                    raise
                if held[1] == (subject, message):
                    return held[0]
                token = None
        # Return the message_id too — the frontend uses it as the target for
        # image attachment uploads on the new-ticket form.
        return {"id": ticket_id, "subject": subject, "category": category,
                "status": "open", "message_id": msg_id, "public_no": public_no, "kind": kind, "created": True}
    finally:
        conn.close()


_CLOSED_WORD = {"fixed": "Fixed", "planned": "Planned", "not_planned": "Not planned"}


def member_status_word(status, outcome, seen_at, last_sender, has_admin_reply) -> str:
    """The ONE word a member reads for where their report stands. The first rule that matches wins. Pure.

    ⛔ The server derives it and the pages print it: a page that mapped `status` to words itself would be a second
    authority, and a member must never read "ticket", "resolved" or "in progress" from us."""
    if status == "resolved":
        return _CLOSED_WORD.get(outcome, "Answered")     # the member closed it, an old row, or closed as answered
    if last_sender == "admin":
        return "We replied"
    if status == "in_progress" or has_admin_reply:
        return "Looking into it"
    if seen_at:
        return "Seen"
    return "Sent"


# ⛔ WHAT A MEMBER'S OWN JSON CARRIES, KEY BY KEY. A whitelist: exactly what app/src/pages/Support.jsx (the only
# reader; app/src/components/help reads the report route's own answer and the unread count) reads from each
# shape, and nothing a later column or join adds. ⚰️ Until 2026-12-23 the row went out whole less two keys, so
# the member's browser held seen_at, priority, user_id, the outcome's raw word, and the address of whichever
# admin replied. tests/test_support_reports.py pins each set with ==, so a new key is a decision, not a leak.
# (admin_seen_at and resolved_by ARE read: "Seen by support" under the member's last message, and "You marked
# this solved". status_note is on the thread as well as the list because the four member fields are one contract
# for both shapes (spec-r2, section D): the thread page does not print it today.)
# fix_confirmed (2026-12-26): the member has pressed "Yes, it's fixed" on this closing, so neither page asks again.
MEMBER_LIST_FIELDS = ("id", "subject", "status", "kind", "public_no", "status_word", "status_note", "updated_at",
                      "unread", "last_sender", "last_message", "fix_confirmed")
MEMBER_TICKET_FIELDS = ("id", "subject", "category", "status", "kind", "public_no", "status_word", "status_note",
                        "created_at", "updated_at", "resolved_by", "rating", "admin_seen_at", "fix_confirmed",
                        # 2026-12-27: how many pictures the conversation holds. The open conversation looks for
                        # something new every few seconds by message count and status; a picture we attach to a
                        # reply arrives a moment AFTER the reply, and changed neither. The count is what tells
                        # the page to read the pictures again. (Named for the route the page reads them from,
                        # /attachments: a member's thread never says "picture", the name of what the team is
                        # told about a report's own picture. tests/test_support_pictures.py holds that.)
                        "attachment_count")
MEMBER_MESSAGE_FIELDS = ("id", "message", "sender_role", "display_name", "created_at")


def _member_words(ticket: dict, last_sender, has_admin_reply) -> dict:
    """The four member fields (kind, public_no, status_word, status_note) worked out on a support_tickets row, in
    place. The row keeps its other columns: the routes read them. What is SENT is _for_member's."""
    if ticket.get("kind") not in TICKET_KINDS:           # a row an older writer made since the last migration
        ticket["kind"] = kind_for_category(ticket.get("category"))
    ticket.setdefault("public_no", None)
    ticket["status_word"] = member_status_word(
        ticket.get("status"), ticket.get("outcome"), ticket.get("seen_at"), last_sender, bool(has_admin_reply))
    closed_with_a_reason = ticket.get("status") == "resolved" and ticket.get("outcome") in IDEA_OUTCOMES
    ticket["status_note"] = (ticket.get("outcome_reason") or None) if closed_with_a_reason else None
    # Only while it stands closed as fixed: a reopen clears the stamp, and a closing of another kind never reads it.
    ticket["fix_confirmed"] = bool(ticket.get("status") == "resolved" and ticket.get("outcome") == "fixed"
                                   and ticket.get("fix_confirmed_at"))
    return ticket


def _for_member(row: dict, fields: tuple) -> dict:
    """A row as its member gets it: the listed keys and no other."""
    return {key: row.get(key) for key in fields}


def _message_for_member(message: dict) -> dict:
    """One message of a member's own thread. Ours carries the name the page prints beside "UCT support" and
    never an address: not the admin's email, and not a display name that is one (some people type theirs).
    The member's own messages read "You" on the page, so they carry no name at all."""
    out = _for_member(message, MEMBER_MESSAGE_FIELDS)
    name = str(out.get("display_name") or "").strip()
    out["display_name"] = name if (message.get("sender_role") == "admin" and name and "@" not in name) else None
    return out


def member_thread(thread: dict) -> dict:
    """What a member's own thread route answers: get_ticket_thread(ticket_id, user_id=...) cut to the whitelist."""
    return {"ticket": _for_member(thread["ticket"], MEMBER_TICKET_FIELDS),
            "messages": [_message_for_member(m) for m in thread.get("messages") or []]}


def get_user_tickets(user_id: str) -> list[dict]:
    """A member's own conversations, newest first, as they are sent: MEMBER_LIST_FIELDS and no other key (the
    member fields public_no, kind, status_word and status_note, the last message's preview and who wrote it,
    and whether we wrote since they last looked)."""
    conn = get_connection()
    try:
        rows = conn.execute(
            # The team's internal notes (sender_role 'note') are never the member's to see: not counted, not previewed.
            # `unread`: we wrote after the member last opened the thread (on any device: it is kept on the server).
            "SELECT t.*, "
            "(SELECT COUNT(*) FROM ticket_messages WHERE ticket_id = t.id AND sender_role != 'note') as message_count, "
            "(SELECT message FROM ticket_messages WHERE ticket_id = t.id AND sender_role != 'note' ORDER BY created_at DESC, rowid DESC LIMIT 1) as last_message, "
            "(SELECT sender_role FROM ticket_messages WHERE ticket_id = t.id AND sender_role != 'note' ORDER BY created_at DESC, rowid DESC LIMIT 1) as last_sender, "
            "EXISTS (SELECT 1 FROM ticket_messages a WHERE a.ticket_id = t.id AND a.sender_role = 'admin' "
            "        AND a.created_at > COALESCE(t.member_seen_at, '')) as unread, "
            # Have we ever answered: with last_sender it decides "We replied" and "Looking into it".
            "EXISTS (SELECT 1 FROM ticket_messages r WHERE r.ticket_id = t.id AND r.sender_role = 'admin') as has_admin_reply "
            "FROM support_tickets t WHERE t.user_id = ? ORDER BY t.updated_at DESC",
            (user_id,),
        ).fetchall()
        tickets = [dict(r) for r in rows]
        return [_for_member(_member_words(t, t.get("last_sender"), t.get("has_admin_reply")), MEMBER_LIST_FIELDS)
                for t in tickets]
    finally:
        conn.close()


def get_ticket_thread(ticket_id: str, user_id: str = None) -> dict | None:
    """Get a ticket with all messages. If user_id provided, verify ownership, leave out the team's internal notes
    (a member's view never carries them), and work out the member's words on the ticket (_member_words).

    ⛔ This is the ROUTES' read: whole rows, because they need columns a member is never sent (whose message a
    picture hangs under, the last rating, the seen stamps). What a member is SENT is member_thread(this)."""
    conn = get_connection()
    try:
        ticket = conn.execute(
            "SELECT t.*, u.email, u.display_name as user_display_name, "
            "(SELECT COUNT(*) FROM ticket_attachments pa WHERE pa.ticket_id = t.id) AS attachment_count "
            "FROM support_tickets t LEFT JOIN users u ON t.user_id = u.id WHERE t.id = ?",
            (ticket_id,),
        ).fetchone()
        if not ticket:
            return None
        if user_id and ticket["user_id"] != user_id:
            return None
        messages = conn.execute(
            "SELECT tm.*, u.email, u.display_name FROM ticket_messages tm "
            "LEFT JOIN users u ON tm.sender_id = u.id "
            "WHERE tm.ticket_id = ? " + ("AND tm.sender_role != 'note' " if user_id else "") +
            "ORDER BY tm.created_at ASC, tm.rowid ASC",
            (ticket_id,),
        ).fetchall()
        ticket, messages = dict(ticket), [dict(m) for m in messages]
        if user_id:
            roles = [m.get("sender_role") for m in messages]            # notes are already left out
            _member_words(ticket, roles[-1] if roles else None, "admin" in roles)
        return {"ticket": ticket, "messages": messages}
    finally:
        conn.close()


def _report_picture_said(ticket_id: str, stored, flags: str) -> dict | None:
    """`picture` in the admin's "What was sent" (Release 3). `stored` is the ticket_attachments row the report
    points at, or None. Three answers:
      * a stored picture: where it is, its size, whether the member's amounts were hidden in it
        (`amounts_hidden`) and whether it is a picture of the page or one the member chose (`source`);
      * {"expired": True, ...}: it was deleted 180 days after the conversation closed
        (support_attachments.sweep_expired), and what it was is still said;
      * None: the report never had one, or the member took it off again."""
    words = {f for f in (flags or "").split(",") if f}
    what = {"amounts_hidden": "redacted" in words, "source": "chosen" if "chosen" in words else "page"}
    if stored:
        return {"id": stored["id"], "url": f"/api/auth/tickets/{ticket_id}/attachments/{stored['filename']}",
                "width": stored["width"], "height": stored["height"], "bytes": stored["bytes"], **what}
    if "expired" in words:
        return {"expired": True, **what}
    return None


def get_report_context(ticket_id: str) -> dict | None:
    """What was sent with a report (the admin's "What was sent"): the page, symbol, timeframe and build as their
    own values, `client` (what the browser sent, cleaned), `server` (what we attached), `picture`
    (_report_picture_said), `recording` (support_recordings.report_recording_said: the stored recording, that it
    has expired, or None). A report on one chart bar (Release 4) also has `bar` (the bar as the member's chart
    drew it, report_context.clean_bar) and `bar_line` (the sentence the member read above the text box,
    bar_words.sentence); every other report has neither key. None for a conversation that has no context row
    (everything before Release 2, and what the team opens itself).

    ⛔ For the team only: the one caller is the admin's thread. A member's own thread is a whitelist
    (member_thread) and carries no context at all."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT page_path, page_name, symbol, timeframe, build_id, client_json, server_json, flags, attachment_id, "
            "payload_json FROM report_context WHERE ticket_id = ?", (ticket_id,)).fetchone()
        # A pointer whose row is gone (or is on another conversation) reads as no picture.
        stored = conn.execute(
            "SELECT id, filename, width, height, bytes FROM ticket_attachments WHERE id = ? AND ticket_id = ?",
            (row["attachment_id"], ticket_id)).fetchone() if row and row["attachment_id"] else None
    finally:
        conn.close()
    if not row:
        return None

    def _dict(text) -> dict:
        try:
            value = json.loads(text or "{}")
        except (TypeError, ValueError):
            return {}
        return value if isinstance(value, dict) else {}

    # The stored bar goes through the cleaner again on the way out: what the owner's screen and the check read
    # is the declared shape whatever a row holds.
    from api.services import bar_words, report_context, support_recordings
    bar = report_context.clean_bar(_dict(row["payload_json"]).get("bar"))
    said = {"page_path": row["page_path"], "page_name": row["page_name"], "symbol": row["symbol"],
            "timeframe": row["timeframe"], "build_id": row["build_id"],
            "client": _dict(row["client_json"]), "server": _dict(row["server_json"]), "flags": row["flags"] or "",
            "picture": _report_picture_said(ticket_id, stored, row["flags"] or ""),
            # Its own read, after the context's: a database from before recordings answers None, not an error.
            "recording": support_recordings.report_recording_said(ticket_id)}
    if bar:
        said.update(bar=bar, bar_line=bar_words.sentence(bar))
    return said


def mark_ticket_first_seen(ticket_id: str) -> None:
    """The first time a real admin opened the conversation: what the member's "Seen" is read from. Written once
    and never moved (admin_seen_at is rewritten on every read), and `updated_at` stays put: being read is not
    news. The caller keeps the smoke account away from it."""
    from api.services.auth_db import ensure_support_ready
    ensure_support_ready()            # seen_at is Release 2's column: see create_ticket
    conn = get_connection()
    try:
        conn.execute("UPDATE support_tickets SET seen_at = CURRENT_TIMESTAMP WHERE id = ? AND seen_at IS NULL", (ticket_id,))
        conn.commit()
    finally:
        conn.close()


def mark_ticket_seen(ticket_id: str, who: str) -> None:
    """Stamp when the member (`who='member'`) or the team (`who='admin'`) last read a thread. Written only when there is
    something newer than the last stamp, so a thread left open and polling does not write on every poll."""
    col = {"member": "member_seen_at", "admin": "admin_seen_at"}[who]
    conn = get_connection()
    try:
        conn.execute(
            f"UPDATE support_tickets SET {col} = CURRENT_TIMESTAMP WHERE id = ? AND "
            f"({col} IS NULL OR {col} <= (SELECT MAX(created_at) FROM ticket_messages WHERE ticket_id = ?) "
            f" OR {col} <= updated_at)",
            (ticket_id, ticket_id),
        )
        conn.commit()
    finally:
        conn.close()


def count_unread_tickets(user_id: str) -> int:
    """How many of a member's conversations have a reply from us they have not opened yet (the Support badge)."""
    conn = get_connection()
    try:
        return conn.execute(
            "SELECT COUNT(*) FROM support_tickets t WHERE t.user_id = ? AND EXISTS ("
            " SELECT 1 FROM ticket_messages a WHERE a.ticket_id = t.id AND a.sender_role = 'admin'"
            " AND a.created_at > COALESCE(t.member_seen_at, ''))",
            (user_id,),
        ).fetchone()[0]
    finally:
        conn.close()


RATINGS = {1: "Not good", 2: "Okay", 3: "Great"}


def rate_ticket(ticket_id: str, rating: int, comment: str | None = "") -> dict:
    """The member's rating of how we handled a resolved conversation (3 great, 2 okay, 1 not good).

    `comment=None`: no comment was offered (the one tap in the report panel has no box for one). The comment on
    file stays while the rating is the same, and goes with a rating that changed: it was said of the other one."""
    if rating not in RATINGS:
        raise ValueError("rating must be 1, 2 or 3")
    from api.services.support_notices import clean_typed
    conn = get_connection()
    try:
        if comment is None:
            # every right-hand side reads the row as it was, so the CASE compares with the rating being replaced
            conn.execute(
                "UPDATE support_tickets SET rating_comment = CASE WHEN rating = ? THEN rating_comment ELSE NULL END, "
                "rating = ?, rated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (rating, rating, ticket_id),
            )
            conn.commit()
            return {"ok": True, "rating": rating}
        conn.execute(
            "UPDATE support_tickets SET rating = ?, rating_comment = ?, rated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (rating, clean_typed(comment).strip()[:2000] or None, ticket_id),
        )
        conn.commit()
        return {"ok": True, "rating": rating}
    finally:
        conn.close()


def confirm_fix(ticket_id: str) -> dict:
    """The member pressed "Yes, it's fixed" on a report we closed as fixed. Written once per closing: a reopen
    clears it (update_ticket_status), so the next fix asks again. `updated_at` is left alone: the list's order
    and "New reply" must not move for a press that tells the member nothing new."""
    from api.services.auth_db import ensure_support_ready
    ensure_support_ready()            # fix_confirmed_at is a later column: see create_ticket
    conn = get_connection()
    try:
        conn.execute(
            "UPDATE support_tickets SET fix_confirmed_at = CURRENT_TIMESTAMP "
            "WHERE id = ? AND status = 'resolved' AND outcome = 'fixed' AND fix_confirmed_at IS NULL",
            (ticket_id,),
        )
        conn.commit()
        return {"ok": True, "fix_confirmed": True}
    finally:
        conn.close()


def _parse_ts(v):
    try:
        d = datetime.fromisoformat(str(v).replace(" ", "T"))
    except (TypeError, ValueError):
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def response_time_summary(days: int = 30, now: datetime | None = None) -> dict:
    """Median time from a member writing in to our first reply, over conversations opened in the last `days` days that
    we have answered. This is what a member is told to expect, so it is measured, never typed.

    Left out, as answered_within_business_day below leaves them out (2026-12-27: the owner's own test conversation,
    answered by himself in a minute, was the inbox's "Typical first reply"): a conversation an admin account
    opened, and one our reply to feedback opened (it is born answered: its first reply is seconds after it)."""
    now = now or datetime.now(timezone.utc)
    since = (now - timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT t.created_at, (SELECT MIN(a.created_at) FROM ticket_messages a"
            "  WHERE a.ticket_id = t.id AND a.sender_role = 'admin') AS first_reply "
            "FROM support_tickets t LEFT JOIN users u ON t.user_id = u.id "
            "WHERE t.created_at >= ? AND COALESCE(u.role, '') != 'admin' "
            # (the list is read once for the whole question: feedback has no index on ticket_id, and this runs
            # on every load of a member's Support page)
            "AND t.id NOT IN (SELECT f.ticket_id FROM feedback f WHERE f.ticket_id IS NOT NULL)",
            (since,),
        ).fetchall()
    finally:
        conn.close()
    waits = []
    for r in rows:
        a, b = _parse_ts(r["created_at"]), _parse_ts(r["first_reply"])
        if a and b and b >= a:
            waits.append((b - a).total_seconds() / 60)
    waits.sort()
    if not waits:
        return {"median_minutes": None, "sample": 0}
    mid = len(waits) // 2
    median = waits[mid] if len(waits) % 2 else (waits[mid - 1] + waits[mid]) / 2
    return {"median_minutes": round(median, 1), "sample": len(waits)}


def answered_within_business_day(days: int = 90, now: datetime | None = None) -> dict | None:
    """Of the conversations members opened in the last `days` days, the share we first answered within one business
    day (24 business hours; weekends do not count: support_digest.business_hours_waited).

    The median above counts only what we answered, so a conversation nobody answered reads as "no sample". Here it
    is a MISS once it has waited more than a business day. Left out: a conversation still inside its first business
    day; one the member closed themselves inside that day before we replied (nobody was kept waiting); an admin's
    own conversation; and one our reply to feedback opened (it is born answered, so counting it would flatter the
    number). None when nothing counts."""
    from api.services.support_digest import BUSINESS_DAY_HOURS, business_hours_waited   # it imports this module
    now = now or datetime.now(timezone.utc)
    since = (now - timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT t.created_at, t.updated_at, t.status, t.resolved_by, (SELECT MIN(a.created_at) FROM ticket_messages a"
            "  WHERE a.ticket_id = t.id AND a.sender_role = 'admin') AS first_reply "
            "FROM support_tickets t LEFT JOIN users u ON t.user_id = u.id "
            "WHERE t.created_at >= ? AND COALESCE(u.role, '') != 'admin' "
            "AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.ticket_id = t.id)",
            (since,),
        ).fetchall()
    finally:
        conn.close()
    in_time = total = 0
    for r in rows:
        opened = _parse_ts(r["created_at"])
        if not opened:
            continue
        replied = _parse_ts(r["first_reply"])
        if replied:
            total += 1
            if business_hours_waited(opened, replied) <= BUSINESS_DAY_HOURS:
                in_time += 1
            continue
        withdrawn = r["status"] == "resolved" and r["resolved_by"] == "member"
        waited_until = (_parse_ts(r["updated_at"]) if withdrawn else None) or now
        if business_hours_waited(opened, waited_until) > BUSINESS_DAY_HOURS:
            total += 1
    if not total:
        return None
    return {"pct": round(100 * in_time / total), "answered_in_time": in_time, "total": total}


def satisfaction_summary(days: int = 90) -> dict:
    """Ratings members gave resolved conversations in the last `days` days: how many, and the share rated Great."""
    since = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
    conn = get_connection()
    try:
        r = conn.execute(
            "SELECT COUNT(*) AS n, SUM(rating = 3) AS great, SUM(rating = 1) AS bad FROM support_tickets "
            "WHERE rating IS NOT NULL AND rated_at >= ?",
            (since,),
        ).fetchone()
    finally:
        conn.close()
    n = r["n"] or 0
    return {"rated": n, "great": r["great"] or 0, "not_good": r["bad"] or 0,
            "great_pct": round(100 * (r["great"] or 0) / n) if n else None}


def member_support_context(user_id: str, exclude_ticket: str | None = None) -> dict:
    """Who the team is answering: plan, when they joined, and their other conversations."""
    conn = get_connection()
    try:
        u = conn.execute("SELECT created_at, last_login_at FROM users WHERE id = ?", (user_id,)).fetchone()
        s = conn.execute(
            "SELECT plan, status FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1", (user_id,)
        ).fetchone()
        others = conn.execute(
            # public_no: the drawer names each one by the number its member quotes ("R-1042").
            "SELECT id, subject, status, created_at, rating, public_no FROM support_tickets WHERE user_id = ? AND id != ? "
            "ORDER BY created_at DESC LIMIT 10",
            (user_id, exclude_ticket or ""),
        ).fetchall()
        return {
            "joined_at": u["created_at"] if u else None,
            "last_login_at": u["last_login_at"] if u else None,
            "plan": s["plan"] if s else None,
            "plan_status": s["status"] if s else None,
            "other_tickets": [dict(o) for o in others],
        }
    finally:
        conn.close()


def list_saved_replies() -> list[dict]:
    conn = get_connection()
    try:
        return [dict(r) for r in conn.execute(
            "SELECT id, title, body, created_at FROM support_saved_replies ORDER BY title COLLATE NOCASE").fetchall()]
    finally:
        conn.close()


def create_saved_reply(title: str, body: str, created_by: str) -> dict:
    from api.services.support_notices import clean_typed
    title, body = clean_typed(title), clean_typed(body)
    rid = str(uuid.uuid4())
    conn = get_connection()
    try:
        conn.execute("INSERT INTO support_saved_replies (id, title, body, created_by) VALUES (?, ?, ?, ?)",
                     (rid, title, body, created_by))
        conn.commit()
        return {"id": rid, "title": title, "body": body}
    finally:
        conn.close()


def delete_saved_reply(reply_id: str) -> bool:
    conn = get_connection()
    try:
        cur = conn.execute("DELETE FROM support_saved_replies WHERE id = ?", (reply_id,))
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def add_ticket_message(ticket_id: str, sender_id: str, message: str, sender_role: str = "user") -> dict:
    """Add a message to a ticket thread and update ticket timestamp. The words are cleaned on the way in
    (support_notices.clean_typed): a lone surrogate could not be written, or sent back."""
    from api.services.support_notices import clean_typed
    message = clean_typed(message)
    msg_id = str(uuid.uuid4())
    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, message) VALUES (?, ?, ?, ?, ?)",
            (msg_id, ticket_id, sender_id, sender_role, message),
        )
        if sender_role != "note":   # an internal note is not news to the member: their "Updated" time stays put
            conn.execute(
                "UPDATE support_tickets SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (ticket_id,),
            )
        conn.commit()
        return {"id": msg_id, "message": message, "sender_role": sender_role}
    finally:
        conn.close()


# What happened to the email one of our replies was to send (ticket_messages.email_state): it went out, the
# provider refused it or was not there, or it was held back because the member had been emailed within the last
# ten minutes. "pending": the send has started and has not ended, so it is neither yet. It is written the moment
# the reply is stored (api/routers/auth.py, _reply_email_on_its_way: the owner's screen reads the conversation
# at once, and says the email is on its way), and it stays while a send outlives the wait for the provider; the
# true result replaces it when the send ends (_send_reply_email_owed, _late_reply_email). NULL: nothing was
# owed (an internal note, a member's message, a member with no address).
# ⛔ For the team only: a member's JSON is a whitelist and never carries it.
EMAIL_STATES = ("sent", "failed", "quiet", "pending")


def set_message_email_state(message_id: str, state: str | None) -> None:
    """Write what happened to one reply's email. `updated_at` stays put: it is not news to the member."""
    if state is not None and state not in EMAIL_STATES:
        raise ValueError("email state must be sent, failed, quiet, pending or None")
    from api.services.auth_db import ensure_support_ready
    ensure_support_ready()            # email_state is a later column: see create_ticket
    conn = get_connection()
    try:
        conn.execute("UPDATE ticket_messages SET email_state = ? WHERE id = ?", (state, message_id))
        conn.commit()
    finally:
        conn.close()


def set_message_closed_as(message_id: str, outcome: str) -> None:
    """Write that one of our replies closed its conversation, and as what (ticket_messages.closed_as, one of
    OUTCOMES). Written once, when the reply is stored, and never moved: the conversation's own outcome says how
    it stands NOW, and this says which reply said so. It is how "Send the email again" tells the reply that
    closed a report as fixed from one that is merely the newest in a report closed later with an empty box.
    `updated_at` stays put."""
    if outcome not in OUTCOMES:
        raise ValueError("a reply closes a conversation as one of OUTCOMES")
    from api.services.auth_db import ensure_support_ready
    ensure_support_ready()            # closed_as is a later column: see create_ticket
    conn = get_connection()
    try:
        conn.execute("UPDATE ticket_messages SET closed_as = ? WHERE id = ?", (outcome, message_id))
        conn.commit()
    finally:
        conn.close()


def update_ticket_status(ticket_id: str, status: str, priority: str = None, resolved_by: str = "admin", *,
                         outcome: str | None = None, outcome_reason: str | None = None) -> dict:
    """Update ticket status and optionally priority. `resolved_by` records who closed it ('admin' or 'member').

    `outcome` (OUTCOMES) is how the team closed it, with `outcome_reason` for planned / not planned. Both live
    only on a closed conversation: any status but 'resolved' clears them (a member's reply reopens it, and the
    word they read must not stay "Fixed"). Closing again without naming an outcome keeps the one it has."""
    from api.services.auth_db import ensure_support_ready
    from api.services.support_notices import clean_typed
    ensure_support_ready()            # outcome and outcome_reason are Release 2's columns: see create_ticket
    outcome_reason = clean_typed(outcome_reason) if outcome_reason else outcome_reason
    who = resolved_by if status == "resolved" else None
    conn = get_connection()
    try:
        was = conn.execute("SELECT status, outcome, outcome_reason FROM support_tickets WHERE id = ?", (ticket_id,)).fetchone()
        if status != "resolved":
            outcome = outcome_reason = None
        elif outcome is None:
            if was and was["status"] == "resolved":
                outcome, outcome_reason = was["outcome"], was["outcome_reason"]
        if outcome is None:
            outcome_reason = None
        reason = (outcome_reason or "")[:OUTCOME_REASON_MAX] or None
        if priority:
            conn.execute(
                "UPDATE support_tickets SET status = ?, priority = ?, resolved_by = ?, outcome = ?, outcome_reason = ?, "
                "updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (status, priority, who, outcome, reason, ticket_id),
            )
        else:
            conn.execute(
                "UPDATE support_tickets SET status = ?, resolved_by = ?, outcome = ?, outcome_reason = ?, "
                "updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (status, who, outcome, reason, ticket_id),
            )
        # "Yes, it's fixed" was said of ONE closing as fixed, and stands only while that closing does. Open again, or
        # closed again as something else, and it goes: the next closing as fixed asks its member again.
        same_fix = bool(status == "resolved" and outcome == "fixed"
                        and was and was["status"] == "resolved" and was["outcome"] == "fixed")
        if not same_fix:
            conn.execute("UPDATE support_tickets SET fix_confirmed_at = NULL WHERE id = ? AND fix_confirmed_at IS NOT NULL",
                         (ticket_id,))
        conn.commit()
        return {"ok": True}
    finally:
        conn.close()


_WAITING_SINCE_SQL = (
    # When an unresolved ticket started waiting on us: the member's FIRST message after our last reply (or ever, if we
    # never replied). NULL when we spoke last. A member who writes twice has not waited less. Internal notes are
    # neither: they do not answer the member and are not the member writing.
    "(SELECT MIN(m.created_at) FROM ticket_messages m"
    "  WHERE m.ticket_id = t.id AND m.sender_role = 'user'"
    "    AND m.created_at > COALESCE((SELECT MAX(a.created_at) FROM ticket_messages a"
    "                                 WHERE a.ticket_id = t.id AND a.sender_role = 'admin'), ''))"
)
# Release 5: a report an admin account filed is never waiting on us. The owner's own reports go to the
# developers' queue, and without this every one of them would sit in the digest and the overdue alarm for good.
# The same test answered_within_business_day makes. It needs the reporter's row joined as `u`.
_NOT_AN_ADMINS_OWN = "COALESCE(u.role, '') != 'admin'"


def _with_handoff_marks(tickets: list[dict]) -> list[dict]:
    """Release 5: each row of the admin list says where its hand-off to the developers stands: `handoff_state`
    (None when it was never sent), `handoff_at` (that state's stamp) and `handoff_self` (an admin's own
    report). The stored JSON is never sent. A hand-off store that cannot be read costs the marks, never the list."""
    try:
        from api.services import support_handoff       # it imports this module
        marks = support_handoff.list_marks()
    except Exception:  # noqa: BLE001
        marks = {}
    for ticket in tickets:
        ticket.update(marks.get(ticket["id"]) or {"handoff_state": None, "handoff_at": None, "handoff_self": False})
    return tickets


TICKET_SEARCH_MAX = 100               # characters of a search the admin list reads

# The admin list's `new_from_member`: the newest thing said (the team's notes aside) is the member's, and the
# team has not opened the conversation since it arrived. Times are kept to the second, and a look in the same
# second as the message does not count as having read it (>=): the list would rather say "new" once too often
# than miss a message, and an open conversation stamps again a few seconds later (mark_ticket_seen). A
# conversation we answered last is not new (one born from a reply to feedback, for one). An admin's own report
# is never new to the team (_NOT_AN_ADMINS_OWN).
_NEW_FROM_MEMBER_SQL = (
    "CASE WHEN " + _NOT_AN_ADMINS_OWN + " THEN COALESCE(("
    "  SELECT n.sender_role = 'user' AND n.created_at >= COALESCE(t.admin_seen_at, '')"
    "  FROM ticket_messages n WHERE n.ticket_id = t.id AND n.sender_role != 'note'"
    "  ORDER BY n.created_at DESC, n.rowid DESC LIMIT 1), 0) ELSE 0 END"
)
# What a search looks through: the subject, the member's name and address, and every message of the
# conversation (the team's notes included: the list is the team's). One bound pattern, four times.
_TICKET_SEARCH_SQL = (
    "(t.subject LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\'"
    " OR EXISTS (SELECT 1 FROM ticket_messages s WHERE s.ticket_id = t.id AND s.message LIKE ? ESCAPE '\\'))"
)


def ticket_search_term(q) -> str:
    """What the admin list searches for: `q` trimmed and cut to TICKET_SEARCH_MAX characters. "" for nothing."""
    return q.strip()[:TICKET_SEARCH_MAX].strip() if isinstance(q, str) else ""


def _contains_pattern(term: str) -> str:
    """`term` as a LIKE pattern that finds it anywhere, its own %, _ and backslash read as themselves."""
    return "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def get_all_tickets(status_filter: str = None, limit: int = 200, public_no: int | None = None,
                    q: str | None = None) -> list[dict]:
    """Admin: get all tickets with user info.

    `public_no`: the ONE conversation with that member-facing number, in the same row shape, or nothing. It looks
    at every conversation, whatever its status and however old: a number a member quotes must find it, and the
    list's newest `limit` is the first thing to have dropped it. `status_filter`, `q` and `limit` are not applied.

    `q`: only the conversations that hold these words (ticket_search_term, _TICKET_SEARCH_SQL), in any letter
    case, with the same order and `limit` as the list and inside `status_filter` when both are given. ⛔ The
    words are bound, never written into the statement.

    Each row says `new_from_member` (_NEW_FROM_MEMBER_SQL), as a bool: the member wrote last and the team has
    not opened the conversation since. And `picture_count`: how many pictures the conversation holds (the
    member's, the team's, a report's own), counted in the same statement by the index on ticket_id."""
    if public_no is not None and not (isinstance(public_no, int) and not isinstance(public_no, bool)
                                      and 0 < public_no < 2 ** 53):
        return []                     # no conversation has it (and SQLite cannot take an integer past 64 bits)
    term = ticket_search_term(q)
    conn = get_connection()
    try:
        query = (
            "SELECT t.*, u.email, u.display_name, "
            "(SELECT COUNT(*) FROM ticket_messages WHERE ticket_id = t.id AND sender_role != 'note') as message_count, "
            "(SELECT sender_role FROM ticket_messages WHERE ticket_id = t.id AND sender_role != 'note' ORDER BY created_at DESC, rowid DESC LIMIT 1) as last_sender, "
            "CASE WHEN t.status != 'resolved' AND " + _NOT_AN_ADMINS_OWN + " THEN " + _WAITING_SINCE_SQL + " END as waiting_since, "
            + _NEW_FROM_MEMBER_SQL + " as new_from_member, "
            "(SELECT COUNT(*) FROM ticket_attachments pa WHERE pa.ticket_id = t.id) as picture_count "
            # LEFT JOIN (not INNER) so a ticket whose user row is missing — e.g. a
            # deleted account that left an orphaned row — still surfaces in the admin
            # list instead of silently vanishing. Matches get_ticket_thread/get_user_tickets.
            "FROM support_tickets t LEFT JOIN users u ON t.user_id = u.id "
        )
        where, params = [], []
        if public_no is not None:
            where.append("t.public_no = ?")
            params.append(public_no)
        else:
            if status_filter:
                where.append("t.status = ?")
                params.append(status_filter)
            if term:
                where.append(_TICKET_SEARCH_SQL)
                params.extend([_contains_pattern(term)] * 4)
        if where:
            query += " WHERE " + " AND ".join(where) + " "
        query += " ORDER BY t.updated_at DESC LIMIT ?"
        params.append(1 if public_no is not None else limit)
        rows = conn.execute(query, params).fetchall()
        tickets = [dict(r) for r in rows]
    finally:
        conn.close()
    for ticket in tickets:
        ticket["new_from_member"] = bool(ticket.get("new_from_member"))
    return _with_handoff_marks(tickets)


def get_waiting_tickets() -> list[dict]:
    """Admin: every unresolved conversation that is waiting on us, longest wait first. The same test as
    get_ticket_stats' `waiting` (one SQL fragment), and no LIMIT: the oldest wait is the one that matters, and the
    admin list's newest 200 would be the first to drop it. Carries the member's display name, never their email.
    An admin's own report is never waiting (_NOT_AN_ADMINS_OWN)."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM ("
            "  SELECT t.id, t.subject, t.category, t.public_no, t.kind, u.display_name, " + _WAITING_SINCE_SQL + " AS waiting_since"
            "  FROM support_tickets t LEFT JOIN users u ON t.user_id = u.id"
            "  WHERE t.status != 'resolved' AND " + _NOT_AN_ADMINS_OWN +
            ") WHERE waiting_since IS NOT NULL ORDER BY waiting_since ASC"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_admin_user_ids() -> list[str]:
    """Every admin's user id (the support digest pushes to each)."""
    conn = get_connection()
    try:
        return [r[0] for r in conn.execute("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at").fetchall()]
    finally:
        conn.close()


def get_ticket_stats() -> dict:
    """Admin: ticket overview stats."""
    conn = get_connection()
    try:
        total = conn.execute("SELECT COUNT(*) FROM support_tickets").fetchone()[0]
        open_count = conn.execute("SELECT COUNT(*) FROM support_tickets WHERE status = 'open'").fetchone()[0]
        in_progress = conn.execute("SELECT COUNT(*) FROM support_tickets WHERE status = 'in_progress'").fetchone()[0]
        resolved = conn.execute("SELECT COUNT(*) FROM support_tickets WHERE status = 'resolved'").fetchone()[0]
        # Waiting = an unresolved ticket where the member has written since our last reply (or we never replied).
        # It has waited since the member's FIRST message after that reply, not their latest: a member who writes
        # twice has not waited less. This is the number that says how members are being treated; a count of
        # "open" tickets cannot (an open ticket we answered an hour ago is not waiting on us).
        # An admin's own report is never waiting (_NOT_AN_ADMINS_OWN).
        waiting, oldest = conn.execute(
            "SELECT COUNT(ws), MIN(ws) FROM ("
            "  SELECT " + _WAITING_SINCE_SQL + " AS ws"
            "  FROM support_tickets t LEFT JOIN users u ON t.user_id = u.id"
            "  WHERE t.status != 'resolved' AND " + _NOT_AN_ADMINS_OWN +
            ")"
        ).fetchone()
    finally:
        conn.close()
    return {"total": total, "open": open_count, "in_progress": in_progress, "resolved": resolved,
            "waiting": waiting or 0, "oldest_waiting_at": oldest,
            "first_reply": response_time_summary(), "on_time": answered_within_business_day(),
            "satisfaction": satisfaction_summary()}


# ── FAQ helpfulness votes ────────────────────────────────────────────────────
#
# One row per (user_id, faq_id). The vote UI shows a running total to any
# user viewing the article; owners use the same data to see which help topics
# actually land and which need rewriting.

def set_faq_vote(user_id: str, faq_id: str, helpful: bool) -> dict:
    """Upsert a vote. `helpful` True = up, False = down."""
    conn = get_connection()
    try:
        conn.execute(
            "INSERT INTO faq_votes (user_id, faq_id, helpful) VALUES (?, ?, ?) "
            "ON CONFLICT(user_id, faq_id) DO UPDATE SET helpful = excluded.helpful, "
            "created_at = CURRENT_TIMESTAMP",
            (user_id, faq_id, 1 if helpful else 0),
        )
        conn.commit()
    finally:
        conn.close()
    return get_faq_vote_summary(faq_id, user_id=user_id)


def clear_faq_vote(user_id: str, faq_id: str) -> dict:
    """Remove the user's vote on an article."""
    conn = get_connection()
    try:
        conn.execute("DELETE FROM faq_votes WHERE user_id = ? AND faq_id = ?", (user_id, faq_id))
        conn.commit()
    finally:
        conn.close()
    return get_faq_vote_summary(faq_id, user_id=user_id)


def get_faq_vote_summary(faq_id: str, user_id: str = None) -> dict:
    """Aggregate helpfulness counts + the caller's own vote (if any)."""
    conn = get_connection()
    try:
        up = conn.execute(
            "SELECT COUNT(*) FROM faq_votes WHERE faq_id = ? AND helpful = 1",
            (faq_id,),
        ).fetchone()[0]
        down = conn.execute(
            "SELECT COUNT(*) FROM faq_votes WHERE faq_id = ? AND helpful = 0",
            (faq_id,),
        ).fetchone()[0]
        own = None
        if user_id:
            r = conn.execute(
                "SELECT helpful FROM faq_votes WHERE user_id = ? AND faq_id = ?",
                (user_id, faq_id),
            ).fetchone()
            if r is not None:
                own = "up" if r[0] else "down"
        return {"faq_id": faq_id, "up": up, "down": down, "own": own}
    finally:
        conn.close()


def get_all_faq_vote_summaries(user_id: str = None) -> list[dict]:
    """List every article that has ever been voted on. Used by the Support
    UI to show running totals + the caller's own vote in one round-trip.
    """
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT faq_id, "
            "  SUM(CASE WHEN helpful = 1 THEN 1 ELSE 0 END) as up, "
            "  SUM(CASE WHEN helpful = 0 THEN 1 ELSE 0 END) as down "
            "FROM faq_votes GROUP BY faq_id"
        ).fetchall()
        out = []
        own_map = {}
        if user_id:
            own_rows = conn.execute(
                "SELECT faq_id, helpful FROM faq_votes WHERE user_id = ?",
                (user_id,),
            ).fetchall()
            own_map = {r["faq_id"]: ("up" if r["helpful"] else "down") for r in own_rows}
        for r in rows:
            out.append({
                "faq_id": r["faq_id"],
                "up": r["up"] or 0,
                "down": r["down"] or 0,
                "own": own_map.get(r["faq_id"]),
            })
        return out
    finally:
        conn.close()


# ── User preferences ─────────────────────────────────────────────────────────

def get_user_preferences(user_id: str) -> dict:
    """Return all preferences for a user as a flat dict."""
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT pref_key, pref_value FROM user_preferences WHERE user_id = ?",
            (user_id,),
        ).fetchall()
        return {row["pref_key"]: row["pref_value"] for row in rows}
    finally:
        conn.close()


def set_user_preference(user_id: str, key: str, value: str) -> None:
    """Upsert a single preference."""
    pref_id = str(uuid.uuid4())
    execute_with_retry(
        """INSERT INTO user_preferences (id, user_id, pref_key, pref_value)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, pref_key) DO UPDATE SET pref_value = excluded.pref_value""",
        (pref_id, user_id, key, value),
    )


def delete_user_preference(user_id: str, key: str) -> None:
    """Remove a single preference."""
    execute_with_retry(
        "DELETE FROM user_preferences WHERE user_id = ? AND pref_key = ?",
        (user_id, key),
    )

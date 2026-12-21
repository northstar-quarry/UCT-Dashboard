"""Device-bound re-login for the UCT phone app ("stay signed in", Face ID as the lock).

iOS app program PR-10 (website-build-spec section 3; protocol: uct-ios `docs/server-endpoints.md`).
iOS can drop the WebView's cookies when it suspends the app (Apple DTS: cookie durability across a
NetworkProcess restart is the app's job). So right after a full sign-in the app enrols a per-device
credential, keeps its secret in the Keychain (never in page JS), and when the cookie is gone it
trades the secret for a one-time code that the WebView opens as a top-level navigation, which sets
the normal `uct_session` cookie first-party.

  enrol    POST /api/app/device-login/enroll   (cookie; the session must be <= 10 minutes old)
  login    POST /api/app/device-login          {credential_id, secret} -> {code, secret (rotated)}
  claim    GET  /api/app/session/claim?code&next  -> Set-Cookie + 303 to a same-origin path
  list     GET  /api/app/device-login          (cookie)  Settings
  revoke   DELETE /api/app/device-login/{id}   (cookie)  204

SECURITY (each is a rail in tests/test_device_login.py, mutation-proved):
  * the secret is 256 bits from `secrets`, stored ONLY as sha256 (the capture_auth._hash pattern);
    compared with `hmac.compare_digest`;
  * it ROTATES on every login; presenting the PREVIOUS secret is a replay (a copy of the
    Keychain is in someone else's hands): the credential is revoked, its sessions are deleted and
    the owner is told;
  * 5 wrong secrets revoke it; it expires absolutely `APP_DEVICE_LOGIN_DAYS` (90) after enrolment;
  * the one-time code is single use (an atomic `used_at IS NULL` claim), 60 s, stored hashed, and
    claimed only by the app (UCTApp user agent: defence in depth against login CSRF; universal links
    exclude /api/* so a link cannot open it in the app);
  * enrolment needs a session minted in the last 10 minutes (the full password + 2FA sign-in) and
    the app's user agent; at most 3 live credentials per member, one per device;
  * revoked by: sign-out of that device, removing that session in Settings, a password change or
    reset and "sign out other devices" (all but the caller's own), turning 2FA on or off, a deletion
    request, the sharing alarm, and the account's deletion (foreign key cascade);
  * a re-login REPLACES that device's own session row (the 2-device limit never grows) and is
    logged `device_login`, never `login` (session_guard's sharing alarm counts only `login`);
  * the device secret is never a bearer: `get_current_user` reads only the `uct_session` cookie.

DARK: `APP_DEVICE_LOGIN_ENABLED` (read per call, unset = off; every route 404). Revocation hooks run
whatever the flag says (a credential minted while it was on must still die with a password change)
but cost one `sqlite_master` read when the table was never created.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import os
import re
import secrets
import threading
import time
from typing import Optional

from api.services import auth_db

_logger = logging.getLogger(__name__)

ENABLED_ENV = "APP_DEVICE_LOGIN_ENABLED"
MAX_ACTIVE_PER_USER = 3
MAX_FAILURES = 5
CODE_TTL_SECONDS = 60
FRESH_SESSION_MINUTES = 10
_DEVICE_ID = re.compile(r"^[0-9a-f]{32}$")
_OPAQUE = re.compile(r"^[A-Za-z0-9_-]{8,256}$")
_VERSION = re.compile(r"^\d{1,4}\.\d{1,4}\.\d{1,4}$")
_LABELS = ("UCT iPhone app", "UCT iPad app", "UCT Android app")
_DEFAULT_LABEL = {"android": "UCT Android app"}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS app_device_credentials (
  id               TEXT    PRIMARY KEY,
  user_id          TEXT    NOT NULL REFERENCES users(id),
  device_id        TEXT    NOT NULL,
  secret_hash      TEXT    NOT NULL,
  prev_secret_hash TEXT,
  platform         TEXT    NOT NULL,
  device_label     TEXT,
  app_version      TEXT,
  created_at       INTEGER NOT NULL,
  last_used_at     INTEGER,
  last_ip          TEXT,
  expires_at       INTEGER NOT NULL,
  revoked_at       INTEGER,
  revoked_reason   TEXT,
  failures         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_app_device_credentials_user ON app_device_credentials(user_id);
CREATE TABLE IF NOT EXISTS app_session_handoffs (
  code_hash     TEXT    PRIMARY KEY,
  credential_id TEXT    NOT NULL,
  user_id       TEXT    NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  used_at       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_app_session_handoffs_user ON app_session_handoffs(user_id);
"""


class DeviceLoginError(Exception):
    """A refusal. `status` is the HTTP status the router answers (401/403 make the app wipe its
    stored credential; 400 and 429 keep it)."""

    def __init__(self, status: int, reason: str):
        super().__init__(reason)
        self.status = status
        self.reason = reason


def is_enabled() -> bool:
    """Read PER CALL. Unset means OFF."""
    return os.environ.get(ENABLED_ENV, "0").strip().lower() in ("1", "true", "yes", "on")


def lifetime_days() -> int:
    try:
        return max(1, min(365, int(str(os.environ.get("APP_DEVICE_LOGIN_DAYS", "90")).strip())))
    except (TypeError, ValueError):
        return 90


def totp_reauth_days() -> int:
    """0 (default) = off. N > 0: a 2FA member's credential older than N days stops working, so they
    sign in fully (password + code) again."""
    try:
        return max(0, min(365, int(str(os.environ.get("APP_DEVICE_LOGIN_TOTP_REAUTH_DAYS", "0")).strip())))
    except (TypeError, ValueError):
        return 0


def _hash(secret: str) -> str:
    return hashlib.sha256((secret or "").encode("utf-8")).hexdigest()


# ── schema ──────────────────────────────────────────────────────────────────────────────────────

_ensured: set = set()
_ensure_lock = threading.Lock()


def ensure_session_column(conn) -> None:
    """`sessions.device_credential_id` (also added by auth_db.init_db). Self-healing here so a
    database that never ran init_db cannot make a revocation fail."""
    cols = [r[1] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()]
    if cols and "device_credential_id" not in cols:
        conn.execute("ALTER TABLE sessions ADD COLUMN device_credential_id TEXT")
        conn.commit()


def _conn():
    conn = auth_db.get_connection()
    key = auth_db._DB_PATH
    if key not in _ensured:
        with _ensure_lock:
            conn.executescript(_SCHEMA)
            ensure_session_column(conn)
            _ensured.add(key)
    return conn


def _table_exists(conn) -> bool:
    return conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='app_device_credentials'"
                        ).fetchone() is not None


# ── enrol ───────────────────────────────────────────────────────────────────────────────────────

def session_is_fresh(conn, session_token: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sessions WHERE token = ? AND created_at >= datetime('now', ?)",
        (session_token or "", f"-{FRESH_SESSION_MINUTES} minutes")).fetchone()
    return row is not None


def enroll(user: dict, session_token: str, *, device_id: str, platform: str = "ios",
           device_label: Optional[str] = None, app_version: Optional[str] = None,
           ip: Optional[str] = None, now: Optional[int] = None) -> dict:
    uid = str(user.get("id") or "")
    if not uid or not session_token:
        raise DeviceLoginError(401, "not_signed_in")
    if platform not in ("ios", "android"):
        raise DeviceLoginError(400, "platform")
    did = str(device_id or "").strip().lower()
    if not _DEVICE_ID.match(did):
        raise DeviceLoginError(400, "device_id")
    # the shell sends its own label; an Android shell that sends none (or an unknown one) is still
    # "UCT Android app" in Settings (an iOS one stays unlabelled: iPhone or iPad cannot be told apart)
    label = device_label if device_label in _LABELS else _DEFAULT_LABEL.get(platform)
    ver = app_version if isinstance(app_version, str) and _VERSION.match(app_version) else None
    t = int(now if now is not None else time.time())
    secret = secrets.token_urlsafe(32)
    cred_id = secrets.token_hex(8)
    expires = t + lifetime_days() * 86400
    conn = _conn()
    try:
        if not session_is_fresh(conn, session_token):
            raise DeviceLoginError(401, "reauth_required")
        # one live credential per device: a re-enrol replaces it
        conn.execute("UPDATE app_device_credentials SET revoked_at=?, revoked_reason='replaced' "
                     "WHERE user_id=? AND device_id=? AND revoked_at IS NULL", (t, uid, did))
        conn.execute(
            "INSERT INTO app_device_credentials (id, user_id, device_id, secret_hash, platform, device_label, "
            "app_version, created_at, last_ip, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (cred_id, uid, did, _hash(secret), platform, label, ver, t, (ip or None), expires))
        # at most MAX_ACTIVE_PER_USER live credentials: the oldest go
        live = conn.execute("SELECT id FROM app_device_credentials WHERE user_id=? AND revoked_at IS NULL "
                            "AND expires_at > ? ORDER BY created_at DESC, rowid DESC", (uid, t)).fetchall()
        for (old,) in live[MAX_ACTIVE_PER_USER:]:
            conn.execute("UPDATE app_device_credentials SET revoked_at=?, revoked_reason='limit' WHERE id=?",
                         (t, old))
        conn.execute("UPDATE sessions SET device_credential_id=? WHERE token=?", (cred_id, session_token))
        conn.commit()
    finally:
        conn.close()
    _activity(uid, "device_credential_created", ip, label or platform)
    return {"credential_id": cred_id, "secret": secret, "expires_at": expires}


# ── login (secret -> one-time code) ─────────────────────────────────────────────────────────────

def _revoke_one(conn, cred_id: str, reason: str, t: int, *, delete_sessions: bool) -> None:
    conn.execute("UPDATE app_device_credentials SET revoked_at=?, revoked_reason=? "
                 "WHERE id=? AND revoked_at IS NULL", (t, reason, cred_id))
    conn.execute("UPDATE app_session_handoffs SET used_at=? WHERE credential_id=? AND used_at IS NULL",
                 (t, cred_id))
    if delete_sessions:
        conn.execute("DELETE FROM sessions WHERE device_credential_id=?", (cred_id,))


def login(credential_id: str, secret: str, *, device_id: str, ip: Optional[str] = None,
          app_version: Optional[str] = None, now: Optional[int] = None) -> dict:
    """Verify and ROTATE the secret, mint a one-time code. Raises DeviceLoginError.

    ⛔ No grace for a lost response: if the rotated secret never reached the device, the next
    try presents the previous one and is treated as a replay (revoked, member signs in fully).
    Spec section 3: reuse of the previous secret revokes. The shell writes the new secret to the
    Keychain before it uses the code, so only a response lost in flight costs a full sign-in."""
    did = str(device_id or "").strip().lower()
    if not _DEVICE_ID.match(did):
        raise DeviceLoginError(400, "device_id")
    if not isinstance(credential_id, str) or not _OPAQUE.match(credential_id) \
            or not isinstance(secret, str) or not _OPAQUE.match(secret):
        raise DeviceLoginError(401, "invalid")
    t = int(now if now is not None else time.time())
    presented = _hash(secret)
    conn = _conn()
    alarm = None
    try:
        row = conn.execute("SELECT * FROM app_device_credentials WHERE id=?", (credential_id,)).fetchone()
        if row is None:
            raise DeviceLoginError(401, "invalid")
        uid = row["user_id"]
        if row["revoked_at"] is not None:
            raise DeviceLoginError(401, "revoked")
        if int(row["expires_at"]) <= t:
            _revoke_one(conn, credential_id, "expired", t, delete_sessions=False)
            conn.commit()
            raise DeviceLoginError(401, "expired")
        secret_ok = hmac.compare_digest(presented, row["secret_hash"])
        device_ok = hmac.compare_digest(did, row["device_id"])
        if not (secret_ok and device_ok):
            if device_ok and row["prev_secret_hash"] and hmac.compare_digest(presented, row["prev_secret_hash"]):
                # ⛔ REPLAY: the secret this credential already rotated away from. Two holders exist.
                _revoke_one(conn, credential_id, "reuse", t, delete_sessions=True)
                conn.commit()
                alarm = uid
                raise DeviceLoginError(401, "reuse")
            failures = int(row["failures"]) + 1
            conn.execute("UPDATE app_device_credentials SET failures=? WHERE id=?", (failures, credential_id))
            if failures >= MAX_FAILURES:
                _revoke_one(conn, credential_id, "failures", t, delete_sessions=False)
            conn.commit()
            raise DeviceLoginError(401, "invalid")
        user = conn.execute("SELECT id, role, email_verified FROM users WHERE id=?", (uid,)).fetchone()
        if user is None:
            _revoke_one(conn, credential_id, "no_account", t, delete_sessions=True)
            conn.commit()
            raise DeviceLoginError(401, "no_account")
        if not user["email_verified"] and user["role"] != "admin":
            raise DeviceLoginError(403, "email_unverified")
        reauth = totp_reauth_days()
        if reauth and t - int(row["created_at"]) > reauth * 86400 and _totp_on(uid):
            _revoke_one(conn, credential_id, "totp_reauth", t, delete_sessions=False)
            conn.commit()
            raise DeviceLoginError(401, "totp_reauth")
        new_secret = secrets.token_urlsafe(32)
        ver = app_version if isinstance(app_version, str) and _VERSION.match(app_version) else row["app_version"]
        cur = conn.execute(
            "UPDATE app_device_credentials SET prev_secret_hash=secret_hash, secret_hash=?, failures=0, "
            "last_used_at=?, last_ip=?, app_version=? WHERE id=? AND secret_hash=? AND revoked_at IS NULL",
            (_hash(new_secret), t, (ip or None), ver, credential_id, row["secret_hash"]))
        if cur.rowcount != 1:     # a concurrent login rotated it first: this one is now stale
            conn.rollback()
            raise DeviceLoginError(409, "busy")
        code = secrets.token_urlsafe(32)
        conn.execute("DELETE FROM app_session_handoffs WHERE expires_at < ?", (t - 3600,))
        conn.execute("INSERT INTO app_session_handoffs (code_hash, credential_id, user_id, created_at, expires_at) "
                     "VALUES (?,?,?,?,?)", (_hash(code), credential_id, uid, t, t + CODE_TTL_SECONDS))
        conn.commit()
        return {"code": code, "secret": new_secret, "expires_at": int(row["expires_at"]),
                "credential_id": credential_id}
    finally:
        conn.close()
        if alarm:
            _activity(alarm, "device_credential_reuse", ip, credential_id)
            _ops_ping(alarm, credential_id)


def _totp_on(uid: str) -> bool:
    try:
        from api.services import totp_service
        return bool(totp_service.is_enabled(uid))
    except Exception:
        return False


# ── claim (one-time code -> session row) ────────────────────────────────────────────────────────

def claim(code: str, *, user_agent: str = "", ip: Optional[str] = None,
          now: Optional[int] = None) -> tuple[str, dict]:
    """Burn the code and create the device's ONE session. Returns (session token, user row dict)."""
    if not isinstance(code, str) or not _OPAQUE.match(code):
        raise DeviceLoginError(401, "invalid")
    t = int(now if now is not None else time.time())
    conn = _conn()
    try:
        row = conn.execute("SELECT credential_id, user_id, expires_at FROM app_session_handoffs "
                           "WHERE code_hash=?", (_hash(code),)).fetchone()
        if row is None or int(row["expires_at"]) < t:
            raise DeviceLoginError(401, "invalid")
        # ONE single-use guard, atomic: a code already used matches no row here (rowcount 0).
        cur = conn.execute("UPDATE app_session_handoffs SET used_at=? WHERE code_hash=? AND used_at IS NULL",
                           (t, _hash(code)))
        if cur.rowcount != 1:
            raise DeviceLoginError(401, "invalid")
        cred = conn.execute("SELECT revoked_at, expires_at FROM app_device_credentials WHERE id=?",
                            (row["credential_id"],)).fetchone()
        if cred is None or cred["revoked_at"] is not None or int(cred["expires_at"]) <= t:
            conn.commit()
            raise DeviceLoginError(401, "revoked")
        # the device keeps ONE session row: the old one goes before the new one is made
        conn.execute("DELETE FROM sessions WHERE device_credential_id=?", (row["credential_id"],))
        conn.commit()
        cred_id, uid = row["credential_id"], row["user_id"]
    finally:
        conn.close()
    from api.services.auth_service import create_session, get_user_by_id
    user = get_user_by_id(uid)
    if not user:
        raise DeviceLoginError(401, "no_account")
    token = create_session(uid, user_agent=(user_agent or "")[:512], ip_address=ip,
                           device_credential_id=cred_id)
    _activity(uid, "device_login", ip, "")
    return token, user


# ── list / revoke ───────────────────────────────────────────────────────────────────────────────

def list_for_user(user_id: str, current_session: Optional[str] = None, now: Optional[int] = None) -> list[dict]:
    t = int(now if now is not None else time.time())
    conn = _conn()
    try:
        cur_id = None
        if current_session:
            r = conn.execute("SELECT device_credential_id FROM sessions WHERE token=?", (current_session,)).fetchone()
            cur_id = r[0] if r else None
        rows = conn.execute(
            "SELECT id, platform, device_label, app_version, created_at, last_used_at, expires_at "
            "FROM app_device_credentials WHERE user_id=? AND revoked_at IS NULL AND expires_at > ? "
            "ORDER BY created_at DESC", (str(user_id), t)).fetchall()
    finally:
        conn.close()
    return [{**dict(r), "is_current": r["id"] == cur_id} for r in rows]


def revoke(user_id: str, credential_id: str, *, keep_session: Optional[str] = None,
           reason: str = "member", now: Optional[int] = None) -> bool:
    """Revoke one of the member's own credentials and sign out its sessions, except the caller's."""
    t = int(now if now is not None else time.time())
    conn = _conn()
    try:
        row = conn.execute("SELECT 1 FROM app_device_credentials WHERE id=? AND user_id=? AND revoked_at IS NULL",
                           (credential_id, str(user_id))).fetchone()
        if row is None:
            return False
        _revoke_one(conn, credential_id, reason, t, delete_sessions=False)
        conn.execute("DELETE FROM sessions WHERE device_credential_id=? AND token != ?",
                     (credential_id, keep_session or ""))
        conn.execute("UPDATE sessions SET device_credential_id=NULL WHERE device_credential_id=?", (credential_id,))
        conn.commit()
        return True
    finally:
        conn.close()


def revoke_linked(conn, session_tokens, reason: str, now: Optional[int] = None) -> int:
    """Revoke the credentials linked to these session rows, on the caller's connection (call it
    BEFORE the rows are deleted). Used by sign-out, removing a session in Settings and the
    device limit's kick. Never creates the table; the caller commits."""
    toks = [t for t in (session_tokens or []) if t]
    if not toks or not _table_exists(conn):
        return 0
    ensure_session_column(conn)
    t = int(now if now is not None else time.time())
    n = 0
    for tok in toks:
        r = conn.execute("SELECT device_credential_id FROM sessions WHERE token=?", (tok,)).fetchone()
        if r and r[0]:
            _revoke_one(conn, r[0], reason, t, delete_sessions=False)
            n += 1
    return n


def revoke_for_session(session_token: Optional[str], reason: str, now: Optional[int] = None) -> int:
    """`revoke_linked` for one session on its own connection."""
    if not session_token:
        return 0
    conn = auth_db.get_connection()
    try:
        n = revoke_linked(conn, [session_token], reason, now)
        conn.commit()
        return n
    finally:
        conn.close()


def revoke_all_for_user(user_id: str, reason: str, *, except_session: Optional[str] = None,
                        now: Optional[int] = None, conn=None) -> int:
    """Every live credential of the member, except the one linked to `except_session` (the device
    the member is acting from). Used by password change/reset, revoke-others, 2FA changes, a
    deletion request and the sharing alarm. Never creates the table."""
    t = int(now if now is not None else time.time())
    own = conn is None
    c = conn or auth_db.get_connection()
    try:
        if not _table_exists(c):
            return 0
        keep = None
        if except_session:
            ensure_session_column(c)
            r = c.execute("SELECT device_credential_id FROM sessions WHERE token=?", (except_session,)).fetchone()
            keep = r[0] if r else None
        ids = [r[0] for r in c.execute(
            "SELECT id FROM app_device_credentials WHERE user_id=? AND revoked_at IS NULL", (str(user_id),))]
        n = 0
        for cid in ids:
            if cid == keep:
                continue
            _revoke_one(c, cid, reason, t, delete_sessions=False)
            n += 1
        if own:
            c.commit()
        return n
    finally:
        if own:
            c.close()


# ── side effects ────────────────────────────────────────────────────────────────────────────────

def _activity(uid: str, action: str, ip: Optional[str], details: str) -> None:
    try:
        from api.services.auth_service import log_activity
        log_activity(uid, action, details=details or "", ip_address=ip or "")
    except Exception as e:  # noqa: BLE001 -- the audit line never costs a sign-in
        _logger.warning("device login: activity log failed (%s)", type(e).__name__)


def _ops_ping(uid: str, cred_id: str) -> None:
    try:
        from api.services import session_guard
        text = (f"App sign-in credential REUSED for member {uid[:8]} (credential {cred_id[:6]}): a previous "
                f"secret came back after it was rotated, so two copies exist. The credential is revoked and "
                f"its sessions signed out. Check the account in Admin.")
        # off the serving CPU, as session_guard's own alerts (tests/test_bars_spawns_leave_serving_cpu.py census)
        from api.services import bars_cpu_pin as _cpu_pin
        threading.Thread(target=_cpu_pin.bg(session_guard._post_owner_alert), args=(text,), daemon=True).start()
    except Exception as e:  # noqa: BLE001
        _logger.warning("device login: ops ping failed (%s)", type(e).__name__)

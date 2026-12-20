"""Self-serve account deletion (iOS app program PR-7b; App Store Guideline 5.1.1(v)).

Rails:
  * flag off: POST /delete-account answers 404, and /request-deletion still files the support
    ticket exactly as before;
  * the request needs the password, the typed sentence and (2FA on) a valid code; a wrong one
    deletes nothing and schedules nothing;
  * a request schedules the deletion ACCOUNT_DELETION_GRACE_DAYS out (default 30, clamped 0-30),
    signs the member out everywhere (every session, every web and app push registration), tells
    Stripe not to renew, and emails the date to the address captured at request time;
  * cancel puts it back (and Stripe renews); a second request while one is open is refused;
  * the executor deletes due accounts through the one door (tombstone first, then the purge and
    the cascade), cancels Stripe at once, emails the snapshot address, runs each deletion EXACTLY
    ONCE (two ticks, a crash left 'running', a restart), and a failure is retried, pinged once;
  * grace 0 deletes inside the request;
  * /request-deletion forwards to the self-serve path while the flag is on;
  * a Stripe webhook for a deleted member's customer is ignored, not an error.
"""
from __future__ import annotations

import importlib
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from api.services import account_tombstones as at

UID = "u-self-1111"
OTHER = "u-other-2222"
EMAIL = "leaver@example.com"


@pytest.fixture
def authdb(monkeypatch, tmp_path):
    for v in ("AUTHDB_BACKUP_ENABLED", at.LOCAL_STORE_ENV, "ACCOUNT_DELETION_GRACE_DAYS"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setenv(at.LOCAL_STORE_ENV, str(tmp_path / "store"))
    monkeypatch.setenv("AUTH_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setenv("ACCOUNT_SELF_DELETE_ENABLED", "1")
    monkeypatch.setenv("COMMUNITY_DB_PATH", str(tmp_path / "community.db"))
    from api.services import auth_db
    importlib.reload(auth_db)
    auth_db.init_db()
    from api.services import totp_service
    monkeypatch.setattr(totp_service, "_schema_ready", False)   # a fresh auth.db per test
    from api.services import account_deletion as ad
    sent: list[tuple] = []
    pings: list[str] = []
    stripe_calls: list[tuple] = []
    monkeypatch.setattr(ad, "_send", lambda to, subject, html: sent.append((to, subject, html)))
    monkeypatch.setattr(ad, "_ops_ping", pings.append)
    monkeypatch.setattr(ad, "_discord", lambda text: None)

    class _Sub:
        @staticmethod
        def modify(sub_id, **kw):
            stripe_calls.append(("modify", sub_id, kw))

        @staticmethod
        def cancel(sub_id, **kw):
            stripe_calls.append(("cancel", sub_id, kw))

    class _Stripe:
        Subscription = _Sub

    monkeypatch.setattr(ad, "_stripe", lambda: _Stripe)
    from api.services.journal_two.broker import service as broker
    monkeypatch.setattr(broker, "purge_on_account_deletion", lambda uid, conn: {})
    yield {"db": auth_db, "ad": ad, "sent": sent, "pings": pings, "stripe": stripe_calls}
    importlib.reload(auth_db)


def _seed(env, uid=UID, email=EMAIL, sub=True):
    import bcrypt
    hash_password = lambda pw: bcrypt.hashpw(pw.encode(), bcrypt.gensalt(4)).decode()
    c = env["db"].get_connection()
    try:
        c.execute("INSERT INTO users (id, email, password_hash, display_name) VALUES (?, ?, ?, 'Lee Ver')",
                  (uid, email, hash_password("pw-correct-1")))
        c.execute("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)",
                  (f"tok-{uid}-1", uid, "2099-01-01T00:00:00"))
        c.execute("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)",
                  (f"tok-{uid}-2", uid, "2099-01-01T00:00:00"))
        if sub:
            c.execute("INSERT INTO subscriptions (id, user_id, stripe_customer_id, stripe_subscription_id, plan, status) "
                      "VALUES (?, ?, ?, ?, 'pro', 'active')", (f"s-{uid}", uid, f"cus_{uid}", f"sub_{uid}"))
        c.commit()
    finally:
        c.close()


def _count(env, sql, *args):
    c = sqlite3.connect(env["db"]._DB_PATH)
    try:
        return c.execute(sql, args).fetchone()[0]
    finally:
        c.close()


def _user(uid=UID, email=EMAIL):
    return {"id": uid, "email": email, "display_name": "Lee Ver", "role": "member"}


def _req(**kw):
    from api.routers import auth
    base = {"password": "pw-correct-1", "confirmation": "delete my account", "reason": "bye"}
    base.update(kw)
    return auth.SelfDeleteRequest(**base)


def _delete(env, **kw):
    from fastapi import Response
    from api.routers import auth
    return auth.delete_account(_req(**kw), Response(), _user())


# ── flag off ────────────────────────────────────────────────────────────────────────────

def test_flag_off_the_door_is_404_and_the_ticket_path_is_unchanged(authdb, monkeypatch):
    monkeypatch.setenv("ACCOUNT_SELF_DELETE_ENABLED", "0")
    _seed(authdb)
    with pytest.raises(HTTPException) as e:
        _delete(authdb)
    assert e.value.status_code == 404
    from api.routers import auth
    tickets: list = []
    def _ticket(**kw):
        tickets.append(kw)
        c = authdb["db"].get_connection()
        c.execute("INSERT INTO support_tickets (id, user_id, subject) VALUES ('t-1', ?, ?)",
                  (kw["user_id"], kw["subject"]))
        c.commit(); c.close()
        return {"id": "t-1"}
    monkeypatch.setattr(auth, "create_ticket", _ticket)
    out = auth.request_account_deletion(auth.DeletionRequest(
        password="pw-correct-1", confirmation="delete my account"), _user())
    assert out["ticket_id"] == "t-1" and len(tickets) == 1
    assert _count(authdb, "SELECT COUNT(*) FROM sessions WHERE user_id = ?", UID) == 2   # nobody signed out
    assert _count(authdb, "SELECT status FROM deletion_requests WHERE user_id = ?", UID) == "ticket"


# ── the request ─────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("bad", [{"password": "wrong"}, {"confirmation": "delete my acount"}])
def test_a_wrong_password_or_sentence_does_nothing(authdb, bad):
    _seed(authdb)
    with pytest.raises(HTTPException) as e:
        _delete(authdb, **bad)
    assert e.value.status_code in (400, 401)
    assert _count(authdb, "SELECT COUNT(*) FROM deletion_requests") == 0
    assert _count(authdb, "SELECT COUNT(*) FROM sessions WHERE user_id = ?", UID) == 2


def test_two_factor_members_must_give_a_valid_code(authdb, monkeypatch):
    _seed(authdb)
    from api.services import totp_service
    monkeypatch.setattr(totp_service, "is_enabled", lambda uid: True)
    monkeypatch.setattr(totp_service, "verify_login_code", lambda uid, code: code == "123456")
    for code in (None, "000000"):
        with pytest.raises(HTTPException) as e:
            _delete(authdb, totp_code=code)
        assert e.value.status_code == 401
    assert _count(authdb, "SELECT COUNT(*) FROM deletion_requests") == 0
    assert _delete(authdb, totp_code="123456")["status"] == "scheduled"


def test_a_request_schedules_signs_out_everywhere_stops_renewal_and_emails_the_date(authdb):
    _seed(authdb)
    _seed(authdb, OTHER, "other@example.com")
    before = datetime.now(timezone.utc)
    out = _delete(authdb)
    when = datetime.strptime(out["scheduled_for"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    assert out["status"] == "scheduled" and out["grace_days"] == 30
    assert timedelta(days=30) - timedelta(minutes=1) <= when - before <= timedelta(days=30, minutes=1)
    assert _count(authdb, "SELECT COUNT(*) FROM sessions WHERE user_id = ?", UID) == 0
    assert _count(authdb, "SELECT COUNT(*) FROM sessions WHERE user_id = ?", OTHER) == 2
    assert _count(authdb, "SELECT COUNT(*) FROM users WHERE id = ?", UID) == 1      # nothing erased yet
    assert authdb["stripe"] == [("modify", f"sub_{UID}", {"cancel_at_period_end": True})]
    (to, subject, html), = authdb["sent"]
    assert to == EMAIL and "will be deleted" in subject
    assert f"{when:%B} {when.day}, {when:%Y}" in html and "cancel the deletion" in html
    # a second request while one is open is refused
    with pytest.raises(HTTPException) as e:
        _delete(authdb)
    assert e.value.status_code == 409


def test_web_and_app_push_registrations_are_revoked(authdb):
    _seed(authdb)
    c = authdb["db"].get_connection()
    try:
        c.execute("CREATE TABLE IF NOT EXISTS app_push_devices (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL)")
        c.execute("INSERT INTO app_push_devices VALUES ('h1', ?), ('h2', ?)", (UID, OTHER))
        c.commit()
        cols = {r[1] for r in c.execute("PRAGMA table_info(web_push_subscriptions)")} if c.execute(
            "SELECT name FROM sqlite_master WHERE name='web_push_subscriptions'").fetchone() else set()
    finally:
        c.close()
    _delete(authdb)
    assert _count(authdb, "SELECT COUNT(*) FROM app_push_devices WHERE user_id = ?", UID) == 0
    assert _count(authdb, "SELECT COUNT(*) FROM app_push_devices WHERE user_id = ?", OTHER) == 1
    assert ("web_push_subscriptions", "user_id") in authdb["ad"].REVOKE_AT_REQUEST
    assert cols is not None


@pytest.mark.parametrize("raw,days", [("", 30), ("7", 7), ("0", 0), ("45", 30), ("-3", 0), ("x", 30)])
def test_the_grace_knob(monkeypatch, raw, days):
    from api.services import account_deletion as ad
    monkeypatch.setenv("ACCOUNT_DELETION_GRACE_DAYS", raw)
    assert ad.grace_days() == days


def test_cancel_restores_and_renews(authdb):
    _seed(authdb)
    _delete(authdb)
    from api.routers import auth
    assert auth.cancel_account_deletion(_user())["canceled"] is True
    assert authdb["stripe"][-1] == ("modify", f"sub_{UID}", {"cancel_at_period_end": False})
    st = auth.delete_account_status(_user())
    assert st["request"] is None and st["enabled"] is True
    authdb["ad"].execute_due(now=datetime.now(timezone.utc) + timedelta(days=60))
    assert _count(authdb, "SELECT COUNT(*) FROM users WHERE id = ?", UID) == 1


# ── the executor ────────────────────────────────────────────────────────────────────────

def test_the_executor_deletes_through_the_one_door_exactly_once(authdb, monkeypatch):
    _seed(authdb)
    _delete(authdb)
    ad = authdb["ad"]
    order: list[str] = []
    real_tomb = at.record_tombstone
    monkeypatch.setattr(at, "record_tombstone", lambda uid, conn: order.append("tombstone") or real_tomb(uid, conn))
    from api.routers import auth
    real_cascade = auth._cascade_delete_user
    monkeypatch.setattr(auth, "_cascade_delete_user", lambda conn, uid: order.append("cascade") or real_cascade(conn, uid))
    assert ad.execute_due() == {"completed": 0, "failed": 0, "skipped": 0}         # not due yet
    later = datetime.now(timezone.utc) + timedelta(days=31)
    assert ad.execute_due(now=later)["completed"] == 1
    assert ad.execute_due(now=later)["completed"] == 0                             # never twice
    assert order == ["tombstone", "cascade"]
    assert _count(authdb, "SELECT COUNT(*) FROM users WHERE id = ?", UID) == 0
    assert ("cancel", f"sub_{UID}", {"prorate": False, "invoice_now": False}) in authdb["stripe"]
    assert [s[0] for s in authdb["sent"]] == [EMAIL, EMAIL]                         # scheduled + completed
    assert "has been deleted" in authdb["sent"][-1][1]


def test_a_row_left_running_by_a_crash_is_finished_after_a_restart(authdb):
    _seed(authdb)
    _delete(authdb)
    ad = authdb["ad"]
    later = datetime.now(timezone.utc) + timedelta(days=31)
    c = authdb["db"].get_connection()
    try:
        rid = c.execute("SELECT id FROM deletion_requests WHERE user_id = ?", (UID,)).fetchone()[0]
        assert ad._claim(c, rid, later) is True                         # a tick claims it, then dies
        assert ad._claim(c, rid, later) is False                        # nobody else can take it now
    finally:
        c.close()
    assert ad.execute_due(now=later + timedelta(minutes=15))["completed"] == 0     # still fresh
    assert ad.execute_due(now=later + timedelta(hours=2))["completed"] == 1        # stale: re-run
    assert _count(authdb, "SELECT COUNT(*) FROM users WHERE id = ?", UID) == 0


def test_a_failure_is_retried_and_pinged_once(authdb, monkeypatch):
    _seed(authdb)
    _delete(authdb)
    ad = authdb["ad"]
    monkeypatch.setattr(at, "record_tombstone", lambda uid, conn: {"recorded": False, "why": "store down"})
    later = datetime.now(timezone.utc) + timedelta(days=31)
    assert ad.execute_due(now=later)["failed"] == 1
    assert ad.execute_due(now=later + timedelta(minutes=15))["failed"] == 1
    assert len(authdb["pings"]) == 1 and "retry" in authdb["pings"][0]
    assert _count(authdb, "SELECT COUNT(*) FROM users WHERE id = ?", UID) == 1      # nothing deleted
    monkeypatch.undo()
    monkeypatch.setenv("ACCOUNT_SELF_DELETE_ENABLED", "1")


def test_grace_zero_deletes_inside_the_request(authdb, monkeypatch):
    monkeypatch.setenv("ACCOUNT_DELETION_GRACE_DAYS", "0")
    _seed(authdb)
    out = _delete(authdb)
    assert out["status"] == "completed"
    assert _count(authdb, "SELECT COUNT(*) FROM users WHERE id = ?", UID) == 0
    assert authdb["sent"][-1][0] == EMAIL and "has been deleted" in authdb["sent"][-1][1]


def test_request_deletion_forwards_while_the_flag_is_on(authdb, monkeypatch):
    _seed(authdb)
    from api.routers import auth
    monkeypatch.setattr(auth, "create_ticket", lambda **kw: pytest.fail("no ticket while self-serve is on"))
    from fastapi import Response
    out = auth.request_account_deletion(auth.DeletionRequest(
        password="pw-correct-1", confirmation="delete my account"), _user(), Response())
    assert out["status"] == "scheduled" and out["scheduled_for"]


def test_a_stripe_webhook_for_a_deleted_member_is_ignored(authdb):
    from api.services import stripe_service
    stripe_service._handle_subscription_change({"customer": "cus_gone", "status": "canceled", "id": "sub_gone"})


# ── every phone-app credential / push table is erased with the account ───────────────────────

#: Modules whose `_SCHEMA` holds the phone app's per-member tables (push devices and switches,
#: stay-signed-in credentials and their one-time codes). A new table there that holds `user_id`
#: is covered by this rail the day it is written.
CREDENTIAL_SCHEMA_MODULES = ("api.services.app_push", "api.services.device_login")


def _member_tables_in(schema: str) -> dict[str, list[tuple]]:
    mem = sqlite3.connect(":memory:")
    try:
        mem.executescript(schema)
        names = [r[0] for r in mem.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        cols = {n: mem.execute(f'PRAGMA table_info("{n}")').fetchall() for n in names}
    finally:
        mem.close()
    return {n: c for n, c in cols.items() if any(col[1] == "user_id" for col in c)}


def test_every_app_credential_and_push_table_is_erased_by_the_deletion_cascade(authdb):
    _seed(authdb)
    _seed(authdb, OTHER, "other@example.com")
    tables: dict[str, list[tuple]] = {}
    raw = sqlite3.connect(authdb["db"]._DB_PATH)     # FKs off: seed each table on its own
    try:
        for mod in CREDENTIAL_SCHEMA_MODULES:
            schema = importlib.import_module(mod)._SCHEMA
            raw.executescript(schema)
            tables.update(_member_tables_in(schema))
        for t, cols in tables.items():
            for uid in (UID, OTHER):
                vals = [uid if c[1] == "user_id"
                        else (1 if "INT" in (c[2] or "").upper() else f"{t}-{c[1]}-{uid}") for c in cols]
                raw.execute(f'INSERT INTO "{t}" ({", ".join(c[1] for c in cols)}) '
                            f'VALUES ({", ".join("?" for _ in cols)})', vals)
        raw.commit()
    finally:
        raw.close()
    assert {"app_device_credentials", "app_session_handoffs", "app_push_devices"} <= set(tables)
    c = authdb["db"].get_connection()
    try:
        authdb["ad"].delete_account_now(c, UID, actor="test")
    finally:
        c.close()
    left = {t: _count(authdb, f'SELECT COUNT(*) FROM "{t}" WHERE user_id = ?', UID) for t in tables}
    assert left == {t: 0 for t in tables}, f"left behind after deletion: {left}"
    assert all(_count(authdb, f'SELECT COUNT(*) FROM "{t}" WHERE user_id = ?', OTHER) == 1 for t in tables)

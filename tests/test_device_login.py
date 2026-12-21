"""iOS app PR-10: the phone app stays signed in (device-bound re-login).

Protocol: uct-ios docs/server-endpoints.md. Security: website-build-spec section 3. Each security
rail here is mutation-proved (the PR body lists them)."""
from __future__ import annotations

import hashlib
import time
import uuid

import pytest
from fastapi.testclient import TestClient

from api.services import auth_db, auth_service, device_login as dl

APP_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 UCTApp/ios/1.0.0"
WEB_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1"
DEV = "0123456789abcdef0123456789abcdef"
DEV2 = "fedcba9876543210fedcba9876543210"


@pytest.fixture(autouse=True)
def _db(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(dl, "_ensured", set())
    for k in ("APP_DEVICE_LOGIN_ENABLED", "APP_DEVICE_LOGIN_DAYS", "APP_DEVICE_LOGIN_TOTP_REAUTH_DAYS",
              "SESSION_DEVICE_LIMIT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(dl, "_ops_ping", lambda uid, cid: None)
    auth_db.init_db()
    yield


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv("APP_DEVICE_LOGIN_ENABLED", "1")


def _member(verified=True) -> dict:
    email = f"{uuid.uuid4().hex[:10]}@example.test"
    u = auth_service.create_user(email, "Correct-Horse-9", "M")
    if verified:
        c = auth_db.get_connection()
        c.execute("UPDATE users SET email_verified=1 WHERE id=?", (u["id"],))
        c.commit()
        c.close()
    return {**u, "email": email}


def _session(uid, age_minutes=0) -> str:
    tok = auth_service.create_session(uid, user_agent=APP_UA, ip_address="203.0.113.5")
    if age_minutes:
        c = auth_db.get_connection()
        c.execute("UPDATE sessions SET created_at=datetime('now', ?) WHERE token=?", (f"-{age_minutes} minutes", tok))
        c.commit()
        c.close()
    return tok


def _rows(sql, args=()):
    c = auth_db.get_connection()
    try:
        return [dict(r) for r in c.execute(sql, args).fetchall()]
    finally:
        c.close()


def _enrolled(dev=DEV):
    u = _member()
    tok = _session(u["id"])
    cred = dl.enroll(u, tok, device_id=dev, device_label="UCT iPhone app", app_version="1.0.0")
    return u, tok, cred


# ── enrol ───────────────────────────────────────────────────────────────────────────────────────

class TestEnroll:
    def test_returns_an_opaque_secret_and_stores_only_its_hash(self):
        u, tok, cred = _enrolled()
        assert set(cred) == {"credential_id", "secret", "expires_at"}
        row = _rows("SELECT * FROM app_device_credentials WHERE id=?", (cred["credential_id"],))[0]
        assert row["secret_hash"] == hashlib.sha256(cred["secret"].encode()).hexdigest()
        assert cred["secret"] not in repr(_rows("SELECT * FROM app_device_credentials"))
        assert _rows("SELECT device_credential_id FROM sessions WHERE token=?", (tok,))[0]["device_credential_id"] \
            == cred["credential_id"]

    def test_needs_a_session_from_the_last_ten_minutes(self):
        u = _member()
        old = _session(u["id"], age_minutes=11)
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.enroll(u, old, device_id=DEV)
        assert e.value.status == 401 and e.value.reason == "reauth_required"
        dl.enroll(u, _session(u["id"], age_minutes=9), device_id=DEV)

    def test_expires_after_the_configured_days(self, monkeypatch):
        monkeypatch.setenv("APP_DEVICE_LOGIN_DAYS", "30")
        u = _member()
        cred = dl.enroll(u, _session(u["id"]), device_id=DEV, now=1_000_000)
        assert cred["expires_at"] == 1_000_000 + 30 * 86400

    @pytest.mark.parametrize("bad", ["", "XYZ", "0123456789ABCDEF0123456789ABCDEF0", "g" * 32])
    def test_device_id_must_be_32_hex(self, bad):
        u = _member()
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.enroll(u, _session(u["id"]), device_id=bad)
        assert e.value.status == 400

    def test_one_live_credential_per_device_and_three_per_member(self, monkeypatch):
        monkeypatch.setenv("SESSION_LIMIT_MODE", "flat")   # the device limit's kick is not under test here:
        monkeypatch.setenv("SESSION_DEVICE_LIMIT", "20")   # a flat pool of 20 keeps every session
        u = _member()
        a = dl.enroll(u, _session(u["id"]), device_id=DEV)
        b = dl.enroll(u, _session(u["id"]), device_id=DEV)
        live = _rows("SELECT id FROM app_device_credentials WHERE revoked_at IS NULL")
        assert [r["id"] for r in live] == [b["credential_id"]]
        for i in range(4):
            dl.enroll(u, _session(u["id"]), device_id=f"{i:032x}")
        assert len(_rows("SELECT id FROM app_device_credentials WHERE revoked_at IS NULL")) == dl.MAX_ACTIVE_PER_USER
        assert a["credential_id"] not in [r["id"] for r in _rows(
            "SELECT id FROM app_device_credentials WHERE revoked_at IS NULL")]


# ── login (secret -> code), rotation, replay ────────────────────────────────────────────────────

class TestLogin:
    def test_rotates_the_secret_and_mints_a_code(self):
        u, tok, cred = _enrolled()
        out = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        assert out["secret"] != cred["secret"] and out["code"]
        assert dl.login(cred["credential_id"], out["secret"], device_id=DEV)["code"]

    def test_the_previous_secret_coming_back_revokes_and_signs_the_device_out(self):
        u, tok, cred = _enrolled()
        dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        assert e.value.status == 401 and e.value.reason == "reuse"
        row = _rows("SELECT revoked_reason FROM app_device_credentials")[0]
        assert row["revoked_reason"] == "reuse"
        assert _rows("SELECT token FROM sessions WHERE token=?", (tok,)) == []        # linked session gone
        acts = [r["action"] for r in _rows("SELECT action FROM activity_log WHERE user_id=?", (u["id"],))]
        assert "device_credential_reuse" in acts

    def test_replay_also_kills_the_rotated_secret(self):
        u, tok, cred = _enrolled()
        new = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        with pytest.raises(dl.DeviceLoginError):
            dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.login(cred["credential_id"], new["secret"], device_id=DEV)
        assert e.value.reason == "revoked"

    def test_replay_burns_an_unclaimed_code(self):
        u, tok, cred = _enrolled()
        out = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        with pytest.raises(dl.DeviceLoginError):
            dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        with pytest.raises(dl.DeviceLoginError):
            dl.claim(out["code"])

    def test_five_wrong_secrets_revoke(self):
        u, tok, cred = _enrolled()
        for _ in range(dl.MAX_FAILURES):
            with pytest.raises(dl.DeviceLoginError):
                dl.login(cred["credential_id"], "w" * 43, device_id=DEV)
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        assert e.value.reason == "revoked"

    def test_a_right_secret_resets_the_failure_count(self):
        u, tok, cred = _enrolled()
        sec = cred["secret"]
        for _ in range(3):
            for _ in range(dl.MAX_FAILURES - 1):
                with pytest.raises(dl.DeviceLoginError):
                    dl.login(cred["credential_id"], "w" * 43, device_id=DEV)
            sec = dl.login(cred["credential_id"], sec, device_id=DEV)["secret"]

    def test_another_device_cannot_use_the_secret(self):
        u, tok, cred = _enrolled()
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.login(cred["credential_id"], cred["secret"], device_id=DEV2)
        assert e.value.status == 401
        assert _rows("SELECT failures FROM app_device_credentials")[0]["failures"] == 1

    def test_expired_is_401(self):
        u = _member()
        cred = dl.enroll(u, _session(u["id"]), device_id=DEV, now=int(time.time()) - 91 * 86400)
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        assert e.value.reason == "expired"

    def test_unverified_member_is_403(self):
        u = _member(verified=False)
        cred = dl.enroll(u, _session(u["id"]), device_id=DEV)
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        assert e.value.status == 403

    def test_totp_reauth_window(self, monkeypatch):
        monkeypatch.setenv("APP_DEVICE_LOGIN_TOTP_REAUTH_DAYS", "7")
        monkeypatch.setattr(dl, "_totp_on", lambda uid: True)
        u = _member()
        cred = dl.enroll(u, _session(u["id"]), device_id=DEV, now=int(time.time()) - 8 * 86400)
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
        assert e.value.reason == "totp_reauth"


# ── claim (code -> session) ─────────────────────────────────────────────────────────────────────

class TestClaim:
    def test_single_use(self):
        u, tok, cred = _enrolled()
        code = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)["code"]
        new_tok, user = dl.claim(code)
        assert user["id"] == u["id"] and new_tok
        with pytest.raises(dl.DeviceLoginError):
            dl.claim(code)

    def test_expires_after_60_seconds(self):
        u, tok, cred = _enrolled()
        t = int(time.time())
        code = dl.login(cred["credential_id"], cred["secret"], device_id=DEV, now=t)["code"]
        with pytest.raises(dl.DeviceLoginError):
            dl.claim(code, now=t + dl.CODE_TTL_SECONDS + 1)

    def test_codes_are_stored_hashed(self):
        u, tok, cred = _enrolled()
        code = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)["code"]
        assert code not in repr(_rows("SELECT * FROM app_session_handoffs"))

    def test_replaces_the_devices_own_session_and_logs_device_login(self):
        u, tok, cred = _enrolled()
        code = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)["code"]
        new_tok, _ = dl.claim(code, user_agent=APP_UA)
        toks = [r["token"] for r in _rows("SELECT token FROM sessions WHERE user_id=?", (u["id"],))]
        assert toks == [new_tok]
        assert _rows("SELECT device_credential_id FROM sessions WHERE token=?", (new_tok,))[0][
            "device_credential_id"] == cred["credential_id"]
        acts = [r["action"] for r in _rows("SELECT action FROM activity_log WHERE user_id=?", (u["id"],))]
        assert "device_login" in acts and "login" not in acts

    def test_a_credential_that_expires_inside_the_code_window_is_refused(self, monkeypatch):
        monkeypatch.setenv("APP_DEVICE_LOGIN_DAYS", "1")
        u = _member()
        t = int(time.time())
        cred = dl.enroll(u, _session(u["id"]), device_id=DEV, now=t - 86400 + 30)   # expires at t + 30
        code = dl.login(cred["credential_id"], cred["secret"], device_id=DEV, now=t)["code"]
        with pytest.raises(dl.DeviceLoginError) as e:
            dl.claim(code, now=t + 40)                                              # the code still lives
        assert e.value.reason == "revoked"

    def test_a_code_from_a_revoked_credential_is_refused(self):
        u, tok, cred = _enrolled()
        code = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)["code"]
        dl.revoke(u["id"], cred["credential_id"])
        with pytest.raises(dl.DeviceLoginError):
            dl.claim(code)


# ── the boundary: the device secret is never a session ──────────────────────────────────────────

def test_the_secret_and_the_code_are_never_accepted_as_a_session_cookie(on):
    from api.main import app
    u, tok, cred = _enrolled()
    code = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)
    c = TestClient(app)
    for value in (cred["secret"], code["secret"], code["code"], cred["credential_id"]):
        c.cookies.set("uct_session", value)
        assert c.get("/api/auth/me").status_code == 401, value[:6]
    assert auth_service.validate_session(code["secret"]) is None


# ── revocation hooks ────────────────────────────────────────────────────────────────────────────

def _live(cid):
    return _rows("SELECT revoked_at FROM app_device_credentials WHERE id=?", (cid,))[0]["revoked_at"] is None


class TestRevocation:
    def test_password_change_revokes_every_other_device_but_keeps_the_callers(self, monkeypatch):
        monkeypatch.setenv("SESSION_LIMIT_MODE", "flat")   # two phone apps at once: the flat pool keeps both (Lane X12)
        u = _member()
        t1, t2 = _session(u["id"]), _session(u["id"])
        mine = dl.enroll(u, t1, device_id=DEV)
        other = dl.enroll(u, t2, device_id=DEV2)
        assert auth_service.change_password(u["id"], "Correct-Horse-9", "Another-Horse-10", keep_token=t1)
        assert _live(mine["credential_id"]) and not _live(other["credential_id"])

    def test_password_reset_revokes_all(self):
        u = _member()
        a = dl.enroll(u, _session(u["id"]), device_id=DEV)
        auth_service.revoke_sessions(u["id"], keep_token=None)
        assert not _live(a["credential_id"])

    def test_the_device_limit_kick_revokes_the_kicked_phone(self, monkeypatch):
        monkeypatch.setenv("SESSION_DEVICE_LIMIT", "2")
        u = _member()
        phone = _session(u["id"])
        cred = dl.enroll(u, phone, device_id=DEV)
        c = auth_db.get_connection()            # the phone is the least recently used device
        c.execute("UPDATE sessions SET last_seen_at=datetime('now','-1 hour') WHERE token=?", (phone,))
        c.commit()
        c.close()
        _session(u["id"])
        _session(u["id"])                          # third sign-in: the phone's (oldest) session is kicked
        assert _rows("SELECT token FROM sessions WHERE token=?", (phone,)) == []
        assert not _live(cred["credential_id"])

    def test_the_sharing_alarm_revokes_all_but_the_new_session(self, monkeypatch):
        from api.services import session_guard
        u = _member()
        cred = dl.enroll(u, _session(u["id"]), device_id=DEV)
        keep = _session(u["id"])
        monkeypatch.setattr(session_guard, "sharing_guard_enabled", lambda: True)
        monkeypatch.setattr(session_guard, "recent_login_networks", lambda c, uid: (9, ["a", "b", "c", "d"]))
        monkeypatch.setattr(session_guard, "_post_owner_alert", lambda text: None)
        c = auth_db.get_connection()
        try:
            assert session_guard.check_sharing(c, u["id"], u["email"], keep)
            c.commit()
        finally:
            c.close()
        assert not _live(cred["credential_id"])

    def test_unknown_table_never_breaks_a_password_change(self, tmp_path, monkeypatch):
        monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "fresh.db"))
        auth_db.init_db()
        u = _member()
        assert dl.revoke_all_for_user(u["id"], "x") == 0
        assert _rows("SELECT name FROM sqlite_master WHERE name='app_device_credentials'") == []

    def test_routes(self, on, monkeypatch):
        from api.main import app
        monkeypatch.setenv("SESSION_LIMIT_MODE", "flat")   # two phone apps at once: the flat pool keeps both (Lane X12)
        u = _member()
        t_this, t_other = _session(u["id"]), _session(u["id"])
        this = dl.enroll(u, t_this, device_id=DEV)
        other = dl.enroll(u, t_other, device_id=DEV2)
        c = TestClient(app)
        c.cookies.set("uct_session", t_this)
        # removing the other phone's session in Settings revokes its credential
        assert c.delete(f"/api/auth/sessions/{t_other[-6:]}").status_code == 200
        assert not _live(other["credential_id"]) and _live(this["credential_id"])
        # logout on this phone revokes this credential
        assert c.post("/api/auth/logout").status_code == 200
        assert not _live(this["credential_id"])

    def test_totp_and_deletion_request_routes_revoke(self, on, monkeypatch):
        from api.main import app
        from api.routers import auth as auth_router
        u = _member()
        tok = _session(u["id"])
        a = dl.enroll(u, tok, device_id=DEV)
        # the deletion route goes on to file a support ticket the fake id cannot satisfy (a 500 AFTER
        # the revoke); only the revoke is under test
        c = TestClient(app, raise_server_exceptions=False)
        c.cookies.set("uct_session", tok)
        monkeypatch.setattr(auth_router.totp_service, "confirm_setup", lambda uid, code: ["x"])
        assert c.post("/api/auth/totp/verify-setup", json={"code": "123456"}).status_code == 200
        assert not _live(a["credential_id"])
        b = dl.enroll(u, tok, device_id=DEV2)
        monkeypatch.setattr(auth_router, "create_ticket", lambda **k: {"id": "t1"}, raising=False)
        r = c.post("/api/auth/request-deletion", json={"confirmation": "delete my account",
                                                         "password": "Correct-Horse-9"})
        assert not _live(b["credential_id"]), r.text

    def test_a_scheduled_self_deletion_refuses_the_phones_saved_secret(self, on, monkeypatch):
        """POST /api/auth/delete-account (the one self-serve door, account_deletion.schedule) must
        revoke every phone credential, or a Keychain secret signs straight back in during the
        30-day grace. The row stays, revoked, until the account is erased."""
        from api.main import app
        from api.services import account_deletion as ad
        monkeypatch.setenv("ACCOUNT_SELF_DELETE_ENABLED", "1")
        monkeypatch.delenv("ACCOUNT_DELETION_GRACE_DAYS", raising=False)
        monkeypatch.setattr(ad, "_send", lambda *a, **k: None)
        monkeypatch.setattr(ad, "_discord", lambda *a, **k: None)
        monkeypatch.setattr(ad, "_ops_ping", lambda *a, **k: None)
        u = _member()
        tok = _session(u["id"])
        cred = dl.enroll(u, tok, device_id=DEV)
        c = TestClient(app)
        c.cookies.set("uct_session", tok)
        r = c.post("/api/auth/delete-account", json={"confirmation": "delete my account",
                                                      "password": "Correct-Horse-9"})
        assert r.status_code == 200 and r.json()["status"] == "scheduled", r.text
        c.cookies.clear()
        r = c.post("/api/app/device-login", headers={"User-Agent": APP_UA},
                   json={"credential_id": cred["credential_id"], "secret": cred["secret"],
                         "device_id": DEV})
        assert r.status_code == 401, r.text
        row, = _rows("SELECT revoked_reason FROM app_device_credentials WHERE id=?", (cred["credential_id"],))
        assert row["revoked_reason"] == "deletion_requested"
        assert _rows("SELECT id FROM users WHERE id=?", (u["id"],))      # nothing erased yet


# ── routes ──────────────────────────────────────────────────────────────────────────────────────

class TestRoutes:
    @pytest.fixture
    def client(self):
        from api.main import app
        return TestClient(app)

    def test_every_route_is_404_while_off(self, client):
        assert client.post("/api/app/device-login/enroll", json={"device_id": DEV}).status_code == 404
        assert client.post("/api/app/device-login", json={}).status_code == 404
        assert client.get("/api/app/session/claim?code=x").status_code == 404
        assert client.get("/api/app/device-login").status_code == 404
        assert client.delete("/api/app/device-login/abcdefgh").status_code == 404

    def test_full_round_trip_through_the_app(self, client, on):
        u = _member()
        tok = _session(u["id"])
        client.cookies.set("uct_session", tok)
        r = client.post("/api/app/device-login/enroll", headers={"User-Agent": APP_UA},
                        json={"device_id": DEV, "platform": "ios", "device_label": "UCT iPhone app",
                              "app_version": "1.0.0"})
        assert r.status_code == 200, r.text
        cred = r.json()
        assert r.headers["cache-control"] == "no-store"
        client.cookies.clear()
        r = client.post("/api/app/device-login", headers={"User-Agent": APP_UA},
                        json={"credential_id": cred["credential_id"], "secret": cred["secret"],
                              "device_id": DEV, "app_version": "1.0.1"})
        assert r.status_code == 200, r.text
        out = r.json()
        assert set(out) >= {"code", "secret", "expires_at"}
        r = client.get(f"/api/app/session/claim?code={out['code']}&next=/charts?sym=NVDA",
                       headers={"User-Agent": APP_UA}, follow_redirects=False)
        assert r.status_code == 303 and r.headers["location"] == "/charts?sym=NVDA"
        assert r.headers["referrer-policy"] == "no-referrer" and r.headers["cache-control"] == "no-store"
        set_cookie = r.headers.get_list("set-cookie") if hasattr(r.headers, "get_list") else [r.headers["set-cookie"]]
        assert any(h.startswith("uct_session=") and "HttpOnly" in h and "SameSite=lax" in h for h in set_cookie)
        new_tok = r.cookies.get("uct_session")
        client.cookies.set("uct_session", new_tok)
        assert client.get("/api/auth/me").status_code == 200
        lst = client.get("/api/app/device-login").json()["credentials"]
        assert lst[0]["is_current"] is True and lst[0]["app_version"] == "1.0.1"
        assert client.delete(f"/api/app/device-login/{cred['credential_id']}").status_code == 204
        assert not _live(cred["credential_id"])

    def test_the_browser_cannot_use_the_doors(self, client, on):
        u, tok, cred = _enrolled()
        # the browser's own session (a web session: per device class it does not replace the phone app's, Lane X12)
        client.cookies.set("uct_session", auth_service.create_session(u["id"], user_agent=WEB_UA,
                                                                      ip_address="203.0.113.5"))
        assert client.post("/api/app/device-login/enroll", headers={"User-Agent": WEB_UA},
                           json={"device_id": DEV2}).status_code == 403
        code = dl.login(cred["credential_id"], cred["secret"], device_id=DEV)["code"]
        r = client.get(f"/api/app/session/claim?code={code}", headers={"User-Agent": WEB_UA},
                       follow_redirects=False)
        assert r.status_code == 403
        assert dl.claim(code)                       # the code was not spent by the refused try

    def test_a_bad_code_lands_on_sign_in(self, client, on):
        r = client.get("/api/app/session/claim?code=nonsense-code-xyz&next=/journal",
                       headers={"User-Agent": APP_UA}, follow_redirects=False)
        assert r.status_code == 303 and r.headers["location"] == "/login?next=/journal"
        assert "uct_session" not in r.headers.get("set-cookie", "")

    def test_wrong_secret_is_401_so_the_shell_wipes_only_on_a_real_refusal(self, client, on):
        u, tok, cred = _enrolled()
        r = client.post("/api/app/device-login", headers={"User-Agent": APP_UA},
                        json={"credential_id": cred["credential_id"], "secret": "w" * 43, "device_id": DEV})
        assert r.status_code == 401
        r = client.post("/api/app/device-login", headers={"User-Agent": APP_UA},
                        json={"credential_id": cred["credential_id"], "secret": cred["secret"], "device_id": "x"})
        assert r.status_code == 400                 # malformed: the shell keeps its credential

    def test_cannot_revoke_someone_elses(self, client, on):
        u, tok, cred = _enrolled()
        v = _member()
        client.cookies.set("uct_session", _session(v["id"]))
        assert client.delete(f"/api/app/device-login/{cred['credential_id']}").status_code == 404
        assert _live(cred["credential_id"])

    @pytest.mark.parametrize("nxt,expect", [("/charts", "/charts"), ("https://evil.example/", "/"),
                                            ("//evil.example", "/"), ("/\\evil.example", "/"),
                                            ("/api/auth/logout", "/"), ("", "/"), ("/a\nb", "/")])
    def test_next_is_same_origin_only(self, nxt, expect):
        from api.routers.device_login import safe_next
        assert safe_next(nxt) == expect


# ── Android (the twin shell, same protocol and gate) ────────────────────────────────────────────

ANDROID_UA = ("Mozilla/5.0 (Linux; Android 15; Pixel 8 Build/AP3A; wv) AppleWebKit/537.36 (KHTML, like Gecko) "
              "Version/4.0 Chrome/131.0.6778.200 Mobile Safari/537.36 UCTApp/android/1.0.0")


class TestAndroid:
    @pytest.fixture
    def client(self):
        from api.main import app
        return TestClient(app)

    def test_android_is_404_while_the_gate_is_off(self, client):
        r = client.post("/api/app/device-login/enroll", headers={"User-Agent": ANDROID_UA},
                        json={"device_id": DEV, "platform": "android", "device_label": "UCT Android app"})
        assert r.status_code == 404

    def test_round_trip_and_settings_label(self, client, on):
        u = _member()
        tok = auth_service.create_session(u["id"], user_agent=ANDROID_UA, ip_address="203.0.113.7")
        client.cookies.set("uct_session", tok)
        r = client.post("/api/app/device-login/enroll", headers={"User-Agent": ANDROID_UA},
                        json={"device_id": DEV, "platform": "android", "device_label": "UCT Android app",
                              "app_version": "1.0.0"})
        assert r.status_code == 200, r.text
        cred = r.json()
        client.cookies.clear()
        r = client.post("/api/app/device-login", headers={"User-Agent": ANDROID_UA},
                        json={"credential_id": cred["credential_id"], "secret": cred["secret"],
                              "device_id": DEV, "app_version": "1.0.0"})
        assert r.status_code == 200, r.text
        r = client.get(f"/api/app/session/claim?code={r.json()['code']}&next=/charts",
                       headers={"User-Agent": ANDROID_UA}, follow_redirects=False)
        assert r.status_code == 303
        client.cookies.set("uct_session", r.cookies.get("uct_session"))
        (row,) = client.get("/api/app/device-login").json()["credentials"]
        assert row["platform"] == "android" and row["device_label"] == "UCT Android app"
        # Settings > Active sessions: the claimed session reads as the Android app, not "Chrome on Android"
        sessions = client.get("/api/auth/sessions").json()["sessions"]
        current = [s for s in sessions if s["is_current"]]
        assert current and current[0]["app_label"] == "UCT Android app 1.0.0"

    def test_an_unlabelled_android_enrol_still_reads_as_the_android_app(self):
        u = _member()
        tok = _session(u["id"])
        dl.enroll(u, tok, device_id=DEV, platform="android", device_label="something else")
        assert _rows("SELECT device_label FROM app_device_credentials")[0]["device_label"] == "UCT Android app"
        tok2 = _session(u["id"])
        dl.enroll(u, tok2, device_id=DEV2, platform="ios")
        labels = {r["device_label"] for r in _rows("SELECT device_label FROM app_device_credentials")}
        assert labels == {"UCT Android app", None}

    def test_a_browser_session_has_no_app_label(self, client):
        u = _member()
        tok = auth_service.create_session(u["id"], user_agent=WEB_UA, ip_address="203.0.113.8")
        client.cookies.set("uct_session", tok)
        (s,) = client.get("/api/auth/sessions").json()["sessions"]
        assert s["app_label"] is None

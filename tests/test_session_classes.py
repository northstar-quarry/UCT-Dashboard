"""One session per KIND of device (owner decision D2, 2026-12-20; Lane X12).

The device limit counts the desktop app, a web browser and the phone/tablet app separately: a member signed in on
all three never loses one, and a second browser signs out the first browser only. A device the guard signed out
is TOLD why at its next request (401 detail `signed_out_elsewhere`), never dropped to a bare sign-in form. The App
Review demo account and our own App Review check never sign a reviewer out.

Every case drives the real `auth_service.create_session` (the one call site every sign-in door goes through).
"""
from __future__ import annotations

import uuid

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user
from api.services import auth_db, auth_service, session_guard

CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36"
SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18 Safari/605.1.15"
DESKTOP = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130 Electron/33.2.0 Safari/537.36"
DESKTOP_TAGGED = "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36 UCTApp/desktop/1.4.0"
IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 UCTApp/ios/0.1.0"
IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 UCTApp/ios/0.1.0"
ANDROID = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36 UCTApp/android/0.1.0"
IPHONE_SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18 Mobile Safari/604.1"
PROBE = "Mozilla/5.0 (compatible; UCT-AppReviewCheck/1; +https://uctintelligence.com)"


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    auth_db.init_db()
    monkeypatch.setattr(session_guard, "_post_owner_alert", lambda _t: None)
    for k in ("SESSION_DEVICE_LIMIT", "SESSION_LIMIT_MODE", "SESSION_PER_CLASS_LIMIT", "SESSION_CLASS_LIMITS",
              "APP_REVIEW_EMAIL",
              "SESSION_SHARING_GUARD_ENABLED", "SESSION_SHARING_MIN_LOGINS", "SESSION_SHARING_MIN_NETWORKS"):
        monkeypatch.delenv(k, raising=False)


def _user(email=None):
    return auth_service.create_user(email or f"m{uuid.uuid4().hex[:8]}@example.com", "pw-123456!")["id"]


def _tokens(uid):
    conn = auth_db.get_connection()
    try:
        return {r[0] for r in conn.execute("SELECT token FROM sessions WHERE user_id = ?", (uid,))}
    finally:
        conn.close()


def _age(uid):
    conn = auth_db.get_connection()
    try:
        conn.execute("UPDATE sessions SET last_seen_at = datetime(COALESCE(last_seen_at, created_at), '-1 hour') "
                     "WHERE user_id = ?", (uid,))
        conn.commit()
    finally:
        conn.close()


def _sign_in(uid, ua, ip="10.0.0.1"):
    _age(uid)
    return auth_service.create_session(uid, user_agent=ua, ip_address=ip)


@pytest.mark.parametrize("ua,cls", [
    (CHROME, "web"), (SAFARI, "web"), (IPHONE_SAFARI, "web"), (None, "web"), ("", "web"),
    (DESKTOP, "desktop_app"), (DESKTOP_TAGGED, "desktop_app"),
    (IPHONE, "phone_app"), (IPAD, "phone_app"), (ANDROID, "phone_app"),
    (PROBE, "probe"),
])
def test_session_class(ua, cls):
    assert session_guard.session_class(ua) == cls


def test_the_default_mode_is_per_class():
    assert session_guard.limit_mode() == "class" and session_guard.per_class_limit() == 1
    limits = {c: session_guard.class_limit(c) for c in ("phone_app", "desktop_app", "web", "probe")}
    assert limits == {"phone_app": 2, "desktop_app": 1, "web": 1, "probe": 1}, "app:2,desktop:1,web:1 by default"


@pytest.mark.parametrize("knob,expect", [
    ("app:1", {"phone_app": 1, "desktop_app": 1, "web": 1}),
    ("app:3, Desktop:2 ,web:1", {"phone_app": 3, "desktop_app": 2, "web": 1}),
    ("web:2", {"phone_app": 1, "desktop_app": 1, "web": 2}),   # unnamed classes: SESSION_PER_CLASS_LIMIT (1)
    ("app:x,desktop:0", {"phone_app": 1, "desktop_app": 1, "web": 1}),  # malformed / below 1: never 0 kept
    ("garbage", {"phone_app": 1, "desktop_app": 1, "web": 1}),
])
def test_the_class_limits_knob(monkeypatch, knob, expect):
    monkeypatch.setenv("SESSION_CLASS_LIMITS", knob)
    monkeypatch.delenv("SESSION_PER_CLASS_LIMIT", raising=False)
    assert {c: session_guard.class_limit(c) for c in expect} == expect


def test_an_unnamed_class_falls_back_to_the_per_class_limit(monkeypatch):
    monkeypatch.delenv("SESSION_CLASS_LIMITS", raising=False)
    monkeypatch.setenv("SESSION_PER_CLASS_LIMIT", "3")
    assert session_guard.class_limit("probe") == 3
    assert session_guard.class_limit("web") == 1, "a named class ignores the fallback"


def test_desktop_app_browser_and_phone_all_stay_signed_in(db):
    uid = _user()
    d = _sign_in(uid, DESKTOP)
    w = _sign_in(uid, CHROME)
    p = _sign_in(uid, IPHONE)
    assert _tokens(uid) == {d, w, p}, "one of each kind: nobody is signed out (D2)"


def test_a_second_browser_signs_out_the_first_browser_only(db):
    uid = _user()
    d = _sign_in(uid, DESKTOP)
    p = _sign_in(uid, IPHONE)
    w1 = _sign_in(uid, CHROME)
    w2 = _sign_in(uid, SAFARI)
    assert _tokens(uid) == {d, p, w2}


def test_a_second_desktop_app_replaces_the_first(db):
    uid = _user()
    w = _sign_in(uid, CHROME)
    d1 = _sign_in(uid, DESKTOP)
    d2 = _sign_in(uid, DESKTOP_TAGGED)
    assert _tokens(uid) == {w, d2}


def test_an_iphone_and_an_ipad_stay_signed_in_together(db):
    uid = _user()
    w = _sign_in(uid, CHROME)
    d = _sign_in(uid, DESKTOP)
    p = _sign_in(uid, IPHONE)
    t = _sign_in(uid, IPAD)
    assert _tokens(uid) == {w, d, p, t}, "iPhone + iPad is a normal member setup: neither signs the other out"


def test_a_third_app_replaces_the_oldest_app_and_revokes_its_credential(db, monkeypatch):
    uid = _user()
    w = _sign_in(uid, CHROME)
    p = _sign_in(uid, IPHONE)
    t = _sign_in(uid, IPAD)
    revoked = []
    from api.services import device_login
    monkeypatch.setattr(device_login, "revoke_linked", lambda conn, toks, why: revoked.extend((t, why) for t in toks))
    a = _sign_in(uid, ANDROID)
    assert _tokens(uid) == {w, t, a}
    assert revoked == [(p, "device_limit")], "the replaced phone app must not sign itself straight back in"


def test_app_one_puts_back_a_single_app_session(db, monkeypatch):
    monkeypatch.setenv("SESSION_CLASS_LIMITS", "app:1,desktop:1,web:1")
    uid = _user()
    w = _sign_in(uid, CHROME)
    _sign_in(uid, IPHONE)
    t = _sign_in(uid, IPAD)
    assert _tokens(uid) == {w, t}


def test_web_two_keeps_two_browsers(db, monkeypatch):
    monkeypatch.setenv("SESSION_CLASS_LIMITS", "app:2,desktop:1,web:2")
    uid = _user()
    w1, w2 = _sign_in(uid, CHROME), _sign_in(uid, SAFARI)
    w3 = _sign_in(uid, CHROME)
    assert _tokens(uid) == {w2, w3}


def test_flat_mode_puts_back_the_single_pool(db, monkeypatch):
    monkeypatch.setenv("SESSION_LIMIT_MODE", "flat")
    uid = _user()
    d = _sign_in(uid, DESKTOP)
    w = _sign_in(uid, CHROME)
    p = _sign_in(uid, IPHONE)
    assert _tokens(uid) == {w, p}, "flat: the oldest of ANY kind goes"


def test_limit_zero_still_turns_it_off_in_class_mode(db, monkeypatch):
    monkeypatch.setenv("SESSION_DEVICE_LIMIT", "0")
    uid = _user()
    a, b = _sign_in(uid, CHROME), _sign_in(uid, SAFARI)
    assert _tokens(uid) == {a, b}


def test_our_app_review_check_never_replaces_a_reviewer(db):
    uid = _user()
    w = _sign_in(uid, CHROME)
    p = _sign_in(uid, IPHONE)
    probe = _sign_in(uid, PROBE)
    assert _tokens(uid) == {w, p, probe}
    probe2 = _sign_in(uid, PROBE)
    assert _tokens(uid) == {w, p, probe2}, "a probe replaces only a probe"


def test_the_app_review_account_is_exempt(db, monkeypatch):
    monkeypatch.setenv("APP_REVIEW_EMAIL", "Reviewer@Example.com")
    uid = _user("reviewer@example.com")
    a, b, c = _sign_in(uid, IPHONE), _sign_in(uid, IPAD), _sign_in(uid, CHROME)
    d = _sign_in(uid, SAFARI)
    assert _tokens(uid) == {a, b, c, d}
    assert session_guard.is_exempt("reviewer@example.com")
    assert not session_guard.is_exempt("someone@example.com")
    assert not session_guard.is_exempt("")
    monkeypatch.setenv("APP_REVIEW_EMAIL", "")
    assert not session_guard.is_exempt("reviewer@example.com"), "an unset variable exempts nobody"


def test_the_check_reports_the_review_account_exempt(monkeypatch):
    from api.services import app_review_check
    monkeypatch.setenv("APP_REVIEW_EMAIL", "reviewer@example.com")
    assert app_review_check.evaluate({}, {}, [], [], "reviewer@example.com")["guard_exempt"][0] is True
    assert app_review_check.evaluate({}, {}, [], [], "other@example.com")["guard_exempt"][0] is False


def _app():
    app = FastAPI()

    @app.get("/who")
    def who(user: dict = Depends(get_current_user)):
        return {"id": user["id"]}
    return TestClient(app)


def test_the_replaced_browser_is_told_why(db):
    uid = _user()
    w1 = _sign_in(uid, CHROME)
    _sign_in(uid, SAFARI)
    c = _app()
    r = c.get("/who", cookies={"uct_session": w1})
    assert r.status_code == 401
    assert r.json()["detail"] == {"code": "signed_out_elsewhere", "reason": "device_limit", "by": "web",
                                  "message": "Not authenticated"}
    # every request of that device says the same (not consumed by the first)
    assert c.get("/who", cookies={"uct_session": w1}).json()["detail"]["code"] == "signed_out_elsewhere"


def test_an_unknown_or_signed_out_cookie_is_the_plain_401(db):
    uid = _user()
    t = _sign_in(uid, CHROME)
    auth_service.delete_session(t)                # the member signed out: no guard note
    c = _app()
    assert c.get("/who", cookies={"uct_session": t}).json()["detail"] == "Not authenticated"
    assert c.get("/who", cookies={"uct_session": "nope"}).json()["detail"] == "Not authenticated"
    assert c.get("/who").json()["detail"] == "Not authenticated"


def test_the_note_never_holds_a_usable_token(db):
    uid = _user()
    w1 = _sign_in(uid, CHROME)
    _sign_in(uid, SAFARI)
    conn = auth_db.get_connection()
    try:
        rows = conn.execute("SELECT token_hash FROM session_evictions").fetchall()
    finally:
        conn.close()
    assert rows and all(w1 not in r[0] for r in rows)

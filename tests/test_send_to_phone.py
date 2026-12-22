"""Lane P (roadmap X8): Send to my phone. `api/services/send_to_phone.py`, `api/routers/send_to_phone.py` and
`app_push.send_direct`.

Everything runs on generated test keys and fake Apple / Google transports: no developer account exists and no request
leaves the box. Here:
* the target allow-list: a rebuilt VIEW URL, never an arbitrary one;
* the notification for an iPhone (APNs) and for Android (FCM), byte for byte, and that its link is the deep link the
  phone app already routes (`uct.url` / `data.url`);
* the member's own phones only, a chosen one or all, and another member's device is never reachable;
* how the member's notification settings apply (no sound; quiet hours and category switches do not hold it back,
  proven against the alert path, which they DO hold back);
* the answers when push is not armed, when no phone is registered, when the flag is off;
* auth, the paid gate, the burst limit, and that nothing is stored.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa

from api.services import apns, app_push as ap, auth_db, fcm, member_places as mp, send_to_phone as svc

TOKEN = "a1" * 32
TOKEN2 = "b2" * 32
OTHER = "c3" * 32
FTOKEN = "fAk3_T0ken:APA91b" + "Xy-_9" * 28
BUNDLE = "com.uctintelligence.app"
PROJECT = "uct-intelligence-test"
DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/142.0 Electron/39.0 UCTApp/desktop/0.1.22"

PAID = {"id": "u1", "role": "user", "plan": "pro", "email": "m@example.com"}
FREE = {"id": "u1", "role": "user", "plan": "free", "email": "m@example.com"}

_ENV = ("APP_PUSH_ENABLED", "APNS_KEY_ID", "APNS_TEAM_ID", "APPLE_TEAM_ID", "APNS_PRIVATE_KEY", "APNS_TOPIC",
        "IOS_BUNDLE_ID", "APNS_ENV", "APP_PUSH_DEDUPE_DAYS", "APP_PUSH_BADGE", "FCM_SERVICE_ACCOUNT_JSON",
        "FCM_SERVICE_ACCOUNT_JSON_B64", "FCM_PROJECT_ID", "ANDROID_PACKAGE_NAME", svc.ENABLED_ENV)


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ap, "_ensured", set())
    monkeypatch.setattr(apns, "_inert_logged", False)
    monkeypatch.setattr(fcm, "_inert_logged", False)
    mp._reset_for_tests()
    for k in _ENV:
        monkeypatch.delenv(k, raising=False)
    # nothing may reach the network: a test that forgets a fake fails loudly
    monkeypatch.setattr(apns, "_get_client", lambda: pytest.fail("a test reached the real APNs client"))
    monkeypatch.setattr(fcm, "_get_client", lambda: pytest.fail("a test reached the real FCM client"))
    # the badge reads the member's bell; a hand-off must never ask for it
    monkeypatch.setattr(ap, "unread_alert_count", lambda user_id: pytest.fail("a hand-off read the badge"))
    apns._reset_token_cache_for_tests()
    fcm._reset_token_cache_for_tests()
    from api.limiter import limiter
    limiter.reset()
    yield
    limiter.reset()
    mp._reset_for_tests()
    apns._reset_token_cache_for_tests()
    fcm._reset_token_cache_for_tests()


class _Apple:
    """Fake APNs: answers per token, records (url, headers, body)."""
    def __init__(self):
        self.answers: dict = {}
        self.calls = []

    def __call__(self, url, body, headers):
        self.calls.append((url, dict(headers), json.loads(body)))
        return self.answers.get(url.rsplit("/", 1)[-1], (200, None))


class _Google:
    def __init__(self):
        self.sends = []
        self.answers: dict = {}

    def post_form(self, url, form):
        return 200, {"access_token": "ya29.fake", "expires_in": 3599, "token_type": "Bearer"}

    def post_json(self, url, doc, headers):
        self.sends.append((url, dict(headers), doc))
        return self.answers.get(doc["message"]["token"], (200, None))


def _arm_apns(monkeypatch, *, enabled=True):
    pem = ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    if enabled:
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
    monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
    monkeypatch.setenv("APNS_PRIVATE_KEY", pem)


_RSA = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _arm_fcm(monkeypatch):
    pem = _RSA.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption()).decode()
    monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON", json.dumps({
        "type": "service_account", "project_id": PROJECT, "private_key_id": "kid123", "private_key": pem,
        "client_email": f"fcm-sender@{PROJECT}.iam.gserviceaccount.com"}))
    monkeypatch.setenv("FCM_PROJECT_ID", PROJECT)


@pytest.fixture
def apple(monkeypatch):
    _arm_apns(monkeypatch)
    a = _Apple()
    monkeypatch.setattr(apns, "_post", a)
    return a


@pytest.fixture
def google(monkeypatch):
    _arm_fcm(monkeypatch)
    g = _Google()
    monkeypatch.setattr(fcm, "_post_form", g.post_form)
    monkeypatch.setattr(fcm, "_post_json", g.post_json)
    return g


def _iphone(uid="u1", token=TOKEN):
    ap.register(uid, token, platform="ios", bundle_id=BUNDLE)
    return ap.token_hash(token)[:ap.PUBLIC_ID_CHARS]


def _android(uid="u1", token=FTOKEN):
    ap.register(uid, token, platform="android", bundle_id=BUNDLE)
    return ap.token_hash(token)[:ap.PUBLIC_ID_CHARS]


def _client(user=PAID):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user_with_plan
    from api.routers import send_to_phone as router
    app = FastAPI()
    app.include_router(router.router)
    if user is not None:
        app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app)


# ── the target: an allow-list of view URLs ───────────────────────────────────────────────────────

@pytest.mark.parametrize("raw, want", [
    ("/charts?sym=nvda&tf=D", "/charts?sym=NVDA&tf=D"),
    ("/charts?symbol=NVDA&tf=15&token=SECRET", "/charts?sym=NVDA&tf=15"),
    # an alert row: the chart with that alert (D3), which a place never keeps
    ("/charts?sym=NVDA&alert=a_1-b", "/charts?sym=NVDA&alert=a_1-b"),
    ("/charts?sym=NVDA&alert=../../x", "/charts?sym=NVDA"),
    # the ticker hub: always Today's spelling, whatever page it was open over
    ("/today?hub=nvda", "/today?hub=NVDA"),
    ("/screener?s=abc&hub=BRK.B", "/today?hub=BRK.B"),
    ("/today?hub=../x", "/today"),
    ("/research/BRK.B?utm=x", "/research/BRK.B"),
    ("/morning-wire?date=2026-12-18&auth=abc#wire-top-picks", "/morning-wire?date=2026-12-18#wire-top-picks"),
    ("/journal/notebook?note=n_123&x=1", "/journal/notebook?note=n_123"),
    ("/screener?s=eyJmIjoxfQ&apiKey=k", "/screener?s=eyJmIjoxfQ"),
    ("/alerts", "/alerts"),
])
def test_the_target_is_a_rebuilt_view_url(raw, want):
    got = svc.target_url(raw)
    assert got == want
    assert "SECRET" not in got and "token" not in got and "auth=" not in got and "apiKey" not in got
    # what both phone shells accept as a path to open (uct-ios shell/src/lib/origin.js `safePath`): one leading
    # slash, no backslash, no control character, at most 2048 characters. Anything else they open as "/".
    assert got.startswith("/") and not got.startswith("//") and "\\" not in got and len(got) <= 2048
    assert not any(ord(c) < 32 or ord(c) == 127 for c in got)
    assert apns.safe_path(got) == got


@pytest.mark.parametrize("raw", [
    "", None, 42, "/", "https://evil.example/charts", "https://uctintelligence.com/charts?sym=NVDA",
    "//evil.example/charts", "/a\\b", "javascript:alert(1)", "uct://charts",
    "/login", "/login?hub=NVDA", "/smoke-login#token=abc", "/share/abc123", "/checkout", "/billing",
    "/reset-password", "/admin/users", "/settings/privacy", "/device-login", "/oauth/callback?hub=NVDA",
])
def test_never_a_target(raw):
    assert svc.target_url(raw) is None


def test_a_target_longer_than_a_notification_carries_is_refused_not_cut():
    # every view URL the site keeps fits (a cut link would open the wrong page)
    assert apns.MAX_PATH_CHARS >= mp.URL_MAX
    long_spec = "/screener?s=" + "a" * 400
    assert svc.target_url(long_spec) == long_spec
    assert len(apns.safe_path(svc.target_url(long_spec))) == len(long_spec)


@pytest.mark.parametrize("url, title, want", [
    ("/charts?sym=NVDA&tf=D", "ignored", "Open NVDA 1D chart"),
    ("/charts?sym=NVDA&tf=60", None, "Open NVDA 1h chart"),
    ("/charts?sym=NVDA", None, "Open NVDA chart"),
    ("/charts?sym=NVDA&alert=a1", "ignored", "Open your NVDA alert"),
    ("/today?hub=NVDA", "Today", "Open NVDA"),
    ("/research/brk.b", None, "Open BRK.B research"),
    ("/morning-wire#wire-top-picks", "Morning Wire,  Top picks\n", "Open Morning Wire, Top picks"),
    ("/journal/notebook?note=n1", "NVDA thesis", "Open NVDA thesis"),
    ("/screener", None, "Open in UCT"),
])
def test_the_notification_names_what_the_tap_opens(url, title, want):
    assert svc.notification(url, title, "browser") == (want, "Sent from your browser.")


def test_the_second_line_says_where_it_came_from():
    assert svc.notification("/alerts", "Price alerts", "desktop")[1] == "Sent from the UCT desktop app."
    assert svc.notification("/alerts", "Price alerts", "ios")[1] == "Sent from your other device."


# ── the payload: iPhone and Android, and the deep link ───────────────────────────────────────────

def test_the_iphone_notification_shape(apple):
    _iphone()
    out = svc.send("u1", "/charts?sym=nvda&tf=D&junk=1", "NVDA 1D chart", client="desktop")
    assert out == {"sent": True, "count": 1, "label": "iPhone", "url": "/charts?sym=NVDA&tf=D",
                   "title": "Open NVDA 1D chart",
                   "phones": [{"id": ap.token_hash(TOKEN)[:12], "platform": "ios", "label": "iPhone"}]}
    (url, h, body), = apple.calls
    assert url == f"https://api.push.apple.com/3/device/{TOKEN}"
    assert body == {
        "aps": {"alert": {"title": "Open NVDA 1D chart", "body": "Sent from the UCT desktop app."},
                "thread-id": "send_to_phone", "interruption-level": "active"},
        # the deep link the phone app routes on a tap (uct-ios bridge `routeFromPush` reads uct.url)
        "uct": {"v": 1, "kind": "send_to_phone", "url": "/charts?sym=NVDA&tf=D"},
    }
    # no sound, no badge, no buttons: quiet, and the unread-alert badge is not this notification's to set
    assert "sound" not in body["aps"] and "badge" not in body["aps"] and "category" not in body["aps"]
    assert h["apns-topic"] == BUNDLE and h["apns-push-type"] == "alert" and h["apns-priority"] == "10"
    assert h["apns-collapse-id"].startswith("stp-")
    assert 0 < int(h["apns-expiration"]) - time.time() <= ap.DIRECT_TTL_SECONDS + 1


def test_the_android_notification_shape(google):
    _android()
    out = svc.send("u1", "/today?hub=nvda", None, client="browser")
    assert out["sent"] is True and out["label"] == "Android phone" and out["url"] == "/today?hub=NVDA"
    (url, _h, doc), = google.sends
    assert url == f"https://fcm.googleapis.com/v1/projects/{PROJECT}/messages:send"
    msg = doc["message"]
    tag = msg["android"]["collapse_key"]
    assert tag.startswith("stp-")
    assert msg == {
        "token": FTOKEN,
        "notification": {"title": "Open NVDA", "body": "Sent from your browser."},
        # the deep link: the Android shell's `routeFromPush` reads data.url (data.uct is a JSON string there)
        "data": {"url": "/today?hub=NVDA", "kind": "send_to_phone",
                 "uct": json.dumps({"v": 1, "kind": "send_to_phone", "url": "/today?hub=NVDA"}, separators=(",", ":"))},
        "android": {"priority": "HIGH", "ttl": f"{ap.DIRECT_TTL_SECONDS}s", "collapse_key": tag,
                    # a channel the app really has (uct-ios UCTChannels creates one per member category only)
                    "notification": {"channel_id": "account_security", "tag": tag}},
    }
    assert ap.DIRECT_ANDROID_CHANNEL in ap.CATEGORIES and ap.DIRECT_KIND not in ap.CATEGORIES


def test_the_same_view_replaces_itself_and_another_view_stacks(apple):
    _iphone()
    for u in ("/charts?sym=NVDA", "/charts?sym=NVDA", "/charts?sym=AMD"):
        svc.send("u1", u)
    ids = [h["apns-collapse-id"] for _u, h, _b in apple.calls]
    assert ids[0] == ids[1] != ids[2]


# ── whose phones ─────────────────────────────────────────────────────────────────────────────────

def test_only_the_members_own_phones_all_of_them_by_default(apple):
    _iphone("u1", TOKEN)
    _iphone("u1", TOKEN2)
    _iphone("u2", OTHER)
    out = svc.send("u1", "/charts?sym=NVDA")
    assert out["sent"] is True and out["count"] == 2 and out["label"] == "2 devices"
    assert sorted(u.rsplit("/", 1)[-1] for u, _h, _b in apple.calls) == sorted([TOKEN, TOKEN2])


def test_a_chosen_phone_gets_it_alone(apple):
    _iphone("u1", TOKEN)
    second = _iphone("u1", TOKEN2)
    out = svc.send("u1", "/charts?sym=NVDA", device=second)
    assert out["count"] == 1 and [u.rsplit("/", 1)[-1] for u, _h, _b in apple.calls] == [TOKEN2]


def test_another_members_phone_cannot_be_chosen(apple):
    _iphone("u1", TOKEN)
    theirs = _iphone("u2", OTHER)
    with pytest.raises(svc.UnknownDevice):
        svc.send("u1", "/charts?sym=NVDA", device=theirs)
    assert apple.calls == []


def test_an_iphone_is_not_sent_through_google_nor_an_android_phone_through_apple(apple, monkeypatch):
    # APNs only: the member's Android row (registered while FCM was armed) is not a phone this server can reach
    _iphone()
    g = _Google()
    monkeypatch.setattr(fcm, "_post_form", g.post_form)
    monkeypatch.setattr(fcm, "_post_json", g.post_json)
    _arm_fcm(monkeypatch)
    _android()
    for k in ("FCM_SERVICE_ACCOUNT_JSON", "FCM_PROJECT_ID"):
        monkeypatch.delenv(k)
    assert [p["platform"] for p in svc.status("u1", paid=True)["phones"]] == ["ios"]
    assert svc.send("u1", "/alerts", "Price alerts")["count"] == 1
    assert len(apple.calls) == 1 and g.sends == []


def test_ipad_is_named_when_that_is_where_the_app_was_seen(apple):
    from api.services.auth_service import create_user
    auth_db.init_db()
    user = create_user(f"stp_{uuid.uuid4().hex}@example.com", "password123")
    uid = user["id"]
    _iphone(uid)
    assert svc.status(uid, paid=True)["phones"][0]["label"] == "iPhone"      # nothing known: the common case
    mp.record(uid, device_id="pad-0123456789", device_class="tablet", client="ios", url="/charts?sym=NVDA")
    assert svc.status(uid, paid=True)["phones"][0]["label"] == "iPad"
    mp.record(uid, device_id="phone-0123456789", device_class="phone", client="ios", url="/charts?sym=AMD")
    assert svc.status(uid, paid=True)["phones"][0]["label"] == "iPhone"      # both: cannot tell, so the usual name


# ── the member's notification settings ───────────────────────────────────────────────────────────

def test_quiet_hours_and_category_switches_hold_alerts_back_but_not_a_hand_off(apple, monkeypatch):
    monkeypatch.setattr(ap, "unread_alert_count", lambda user_id: None)
    _iphone()
    ap.set_prefs("u1", categories={c: False for c in ap.CATEGORIES if c != "price_alerts"},
                 quiet_hours={"enabled": True, "start": "00:00", "end": "23:59", "tz": "UTC"})
    # control: the alert path IS held back by both (so the next assertion is not vacuous)
    noon = datetime(2026, 12, 21, 12, 0, tzinfo=timezone.utc)   # a pinned clock: never a function of the hour
    assert ap.send_to_user("u1", "T", "B", category="price_alerts", now=noon)["skipped"] == "quiet_hours"
    assert ap.send_to_user("u1", "T", "B", category="account_security", now=noon)["skipped"] == "category_off"
    assert apple.calls == []
    assert svc.send("u1", "/charts?sym=NVDA")["sent"] is True
    assert "sound" not in apple.calls[0][2]["aps"]


def test_an_alert_still_has_its_sound(apple, monkeypatch):
    monkeypatch.setattr(ap, "unread_alert_count", lambda user_id: None)
    _iphone()
    ap.send_to_user("u1", "AAPL 200", "crossed", category="price_alerts")
    assert apple.calls[0][2]["aps"]["sound"] == "default"


# ── when it cannot be sent ───────────────────────────────────────────────────────────────────────

def test_push_not_armed_is_a_clean_not_available(monkeypatch):
    # production today: no APP_PUSH_ENABLED, no keys
    assert svc.is_enabled() is True
    assert svc.status("u1", paid=True) == {"available": False, "reason": "push_off", "phones": [],
                                           "message": "Send to my phone is not available yet."}
    assert svc.send("u1", "/charts?sym=NVDA") == {"sent": False, "reason": "push_off",
                                                  "message": "Send to my phone is not available yet."}
    # armed with no keys (the flag alone) is the same answer
    monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    assert svc.status("u1", paid=True)["reason"] == "push_off"
    assert svc.send("u1", "/charts?sym=NVDA")["reason"] == "push_off"


def test_keys_without_the_push_flag_send_nothing(apple, monkeypatch):
    _iphone()
    monkeypatch.delenv("APP_PUSH_ENABLED")
    assert svc.status("u1", paid=True)["reason"] == "push_off"
    assert svc.send("u1", "/charts?sym=NVDA")["reason"] == "push_off" and apple.calls == []


def test_send_direct_on_its_own_is_inert_without_a_sender_and_skips_what_it_cannot_reach(monkeypatch):
    # the push channel's own answers, for any caller that is not the route (nothing configured: fixture default)
    assert ap.send_direct("u1", "T", "B", url="/alerts") == {
        "sent": 0, "pruned": 0, "failed": 0, "skipped": "inert", "reached": []}
    _arm_apns(monkeypatch)
    monkeypatch.setattr(apns, "_post", lambda *a, **k: pytest.fail("nothing to send to"))
    assert ap.send_direct("u1", "T", "B", url="/alerts")["skipped"] == "no_devices"
    _iphone()
    assert ap.send_direct("u1", "T", "B", url="/alerts", device="000000000000")["skipped"] == "unknown_device"


def test_no_phone_registered_is_a_clear_answer(apple):
    st = svc.status("u1", paid=True)
    assert st["available"] is False and st["reason"] == "no_phone" and st["phones"] == []
    assert "Open the UCT app on your phone" in st["message"]
    assert svc.send("u1", "/charts?sym=NVDA") == {"sent": False, "reason": "no_phone", "message": st["message"]}
    assert apple.calls == []


def test_a_dead_token_is_pruned_and_reported_as_no_phone(apple):
    _iphone()
    apple.answers[TOKEN] = (410, "Unregistered")
    assert svc.send("u1", "/charts?sym=NVDA")["reason"] == "no_phone"
    assert ap.list_devices("u1") == []


def test_a_refusal_from_apple_is_a_failure_with_a_sentence(apple):
    _iphone()
    apple.answers[TOKEN] = (503, "ServiceUnavailable")
    out = svc.send("u1", "/charts?sym=NVDA")
    assert out == {"sent": False, "reason": "failed", "message": svc.MESSAGES["failed"]}
    assert len(ap.list_devices("u1")) == 1


def test_a_slow_vendor_answers_sending_instead_of_holding_the_request(monkeypatch):
    _arm_apns(monkeypatch)
    release, entered = threading.Event(), threading.Event()

    def slow(url, body, headers):
        entered.set()
        release.wait(5)
        return 200, None
    monkeypatch.setattr(apns, "_post", slow)
    _iphone()
    try:
        out = svc.send("u1", "/charts?sym=NVDA", wait_s=0.05)
        assert out == {"sent": False, "queued": True, "message": svc.SENDING}
        assert entered.wait(5)
    finally:
        release.set()


def test_a_bad_target_is_refused_before_anything_is_sent(apple):
    _iphone()
    with pytest.raises(svc.BadTarget):
        svc.send("u1", "https://evil.example/x")
    assert apple.calls == []


def test_nothing_is_stored_beyond_the_push_channels_own_stamp(apple, tmp_path):
    _iphone()
    mp._conn().close()      # the places tables exist on every real database; the phone's name is read from them

    def snapshot():
        conn = sqlite3.connect(str(tmp_path / "auth.db"))
        try:
            tables = sorted(r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'"))
            dump = "\n".join(conn.iterdump())
        finally:
            conn.close()
        return tables, dump
    before, _ = snapshot()
    assert svc.send("u1", "/journal/notebook?note=n_secret_42", "My private thesis")["sent"] is True
    after, dump = snapshot()
    assert after == before, "a send must not create a table"
    assert "n_secret_42" not in dump and "My private thesis" not in dump
    row = ap.list_devices("u1")[0]
    assert row["last_status"] == 200 and row["last_sent_at"]      # the stamp every push already writes


# ── the routes ───────────────────────────────────────────────────────────────────────────────────

def test_signed_out_is_401_on_both_routes():
    auth_db.init_db()
    c = _client(user=None)
    assert c.get("/api/me/send-to-phone").status_code == 401
    assert c.post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA"}).status_code == 401


def test_status_is_always_200_and_says_why(apple, monkeypatch):
    c = _client()
    r = c.get("/api/me/send-to-phone")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert r.json()["reason"] == "no_phone"
    pid = _iphone()
    assert c.get("/api/me/send-to-phone").json() == {
        "available": True, "reason": None, "message": None,
        "phones": [{"id": pid, "platform": "ios", "label": "iPhone"}]}
    assert _client(FREE).get("/api/me/send-to-phone").json()["reason"] == "plan"
    monkeypatch.delenv("APP_PUSH_ENABLED")
    r = c.get("/api/me/send-to-phone")
    assert r.status_code == 200 and r.json()["reason"] == "push_off" and r.json()["phones"] == []


def test_the_status_never_carries_a_device_token(apple):
    _iphone()
    assert TOKEN not in _client().get("/api/me/send-to-phone").text


def test_flag_off_status_says_off_and_the_send_is_404_before_identity(apple, monkeypatch):
    _iphone()
    monkeypatch.setenv(svc.ENABLED_ENV, "0")
    r = _client().get("/api/me/send-to-phone")
    assert r.status_code == 200 and r.json()["available"] is False and r.json()["reason"] == "off"
    auth_db.init_db()
    assert _client(user=None).post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA"}).status_code == 404
    assert _client().post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA"}).status_code == 404
    assert apple.calls == []


@pytest.mark.parametrize("value, on", [("0", False), ("false", False), ("off", False), ("no", False),
                                       ("1", True), ("", True), ("yes", True)])
def test_the_switch_is_on_unless_turned_off(monkeypatch, value, on):
    monkeypatch.setenv(svc.ENABLED_ENV, value)
    assert svc.is_enabled() is on


def test_send_route_happy_path(apple):
    _iphone()
    r = _client().post("/api/me/send-to-phone", json={"url": "/charts?sym=nvda&tf=D", "title": "NVDA 1D chart"},
                       headers={"user-agent": DESKTOP_UA})
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    j = r.json()
    assert j["sent"] is True and j["count"] == 1 and j["label"] == "iPhone" and j["title"] == "Open NVDA 1D chart"
    assert apple.calls[0][2]["aps"]["alert"]["body"] == "Sent from the UCT desktop app."
    assert apple.calls[0][2]["uct"]["url"] == "/charts?sym=NVDA&tf=D"


def test_send_route_push_not_armed_and_no_phone_are_200_answers(apple, monkeypatch):
    c = _client()
    r = c.post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA"})
    assert r.status_code == 200 and r.json()["sent"] is False and r.json()["reason"] == "no_phone"
    monkeypatch.delenv("APP_PUSH_ENABLED")
    r = c.post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA"})
    assert r.status_code == 200 and r.json() == {"sent": False, "reason": "push_off",
                                                 "message": "Send to my phone is not available yet."}
    assert apple.calls == []


def test_send_route_needs_a_paid_plan(apple):
    _iphone()
    r = _client(FREE).post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA"})
    assert r.status_code == 402 and apple.calls == []


@pytest.mark.parametrize("url", ["https://evil.example/charts", "//evil.example", "/login", "/settings", "/admin",
                                 "/share/abc", "javascript:alert(1)", ""])
def test_send_route_refuses_anything_but_a_view(apple, url):
    _iphone()
    r = _client().post("/api/me/send-to-phone", json={"url": url})
    assert r.status_code == 400 and r.json()["detail"] == svc.BAD_TARGET
    assert apple.calls == []


def test_send_route_refuses_a_body_without_a_url(apple):
    assert _client().post("/api/me/send-to-phone", json={"title": "x"}).status_code == 422


def test_send_route_another_members_device_is_404(apple):
    _iphone("u1", TOKEN)
    theirs = _iphone("u2", OTHER)
    r = _client().post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA", "device": theirs})
    assert r.status_code == 404 and r.json()["detail"] == svc.UNKNOWN_DEVICE
    assert apple.calls == []


def test_send_route_is_rate_limited_per_member_and_a_refused_page_spends_nothing(apple, monkeypatch):
    from api.limiter import limiter
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    _iphone("u1", TOKEN)
    _iphone("u2", OTHER)
    c = _client()
    for _ in range(5):
        assert c.post("/api/me/send-to-phone", json={"url": "/login"}).status_code == 400
    codes = [c.post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA"}).status_code for _ in range(7)]
    assert codes[:6] == [200] * 6 and codes[6] == 429
    assert len(apple.calls) == 6
    # another member has their own budget
    other = _client({**PAID, "id": "u2"})
    assert other.post("/api/me/send-to-phone", json={"url": "/charts?sym=NVDA"}).status_code == 200


def test_the_routes_are_in_the_rate_limit_policy():
    from api import rate_limit_policy as rlp
    hit = rlp.classify("/api/me/send-to-phone")
    assert hit is not None and hit[0] == rlp.KIND_FAMILY and hit[1] == "member-workspace"

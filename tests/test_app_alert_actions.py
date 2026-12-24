"""uct-ios lane N (roadmap X10): the buttons on an alert notification in the phone apps.

  View chart / Dismiss / Snooze 1 hour   api/services/app_alert_actions.py
  POST /api/app/alerts/action            api/routers/app_extensions.py (the widgets' scoped token, scope app:alerts:act)

Protocol: uct-ios docs/server-endpoints.md "Notification buttons". What these rails hold:
  * WHICH alerts get buttons (one real ticker; Snooze only where the server has a snooze);
  * the two payload shapes (APNs `aps.category` + `uct` keys; FCM data-only for a phone that draws it,
    the unchanged notification message for every other phone);
  * the buttons never change WHO is notified (category switch, quiet hours);
  * the action door is the member's own rows only, behind the scoped token, never the cookie.
"""
from __future__ import annotations

import json
import time
import uuid

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from fastapi.testclient import TestClient

from api.services import alerts as alerts_svc
from api.services import app_alert_actions as aa
from api.services import app_extensions as ax
from api.services import app_push as ap
from api.services import apns, auth_db, auth_service, fcm
from api.services import indicator_alert_service as ias
from api.services import push_fanout as pf
from api.services import watchlist_alert_service as wls
from api.services import web_push as wp
from api.services.cache import cache

APP_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 UCTApp/ios/1.0.0"
DEV = "0123456789abcdef0123456789abcdef"
APNS_TOKEN = "a1" * 32
FTOKEN = "fAk3_T0ken:APA91b" + "Xy-_9" * 28
FTOKEN_OLD = "gB4_T0ken:APA91b" + "Qz_-8" * 28
PACKAGE = "com.uctintelligence.app"
PROJECT = "uct-intelligence-test"

INDICATOR = {"category": aa.CATEGORY_SNOOZE, "chart": "/charts?sym=NVDA&tf=D",
             "alert": "indicator_alert_1766332800123_ab12cd34", "snooze": "indicator:123"}
PRICE = {"category": aa.CATEGORY_ALERT, "chart": "/charts?sym=AKAM&alert=a1b2c3d4e5f6",
         "alert": "price_alert_1766332800123_ab12cd34"}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    db = str(tmp_path / "auth.db")
    monkeypatch.setattr(auth_db, "_DB_PATH", db)
    monkeypatch.setattr(ias, "_DB_PATH", db)
    monkeypatch.setattr(ap, "_ensured", set())
    monkeypatch.setattr(ax, "_ensured", set())
    monkeypatch.setattr(wp, "_ensured", set())
    monkeypatch.setenv("DISCORD_ALERT_WEBHOOK", "")
    monkeypatch.setenv("SESSION_LIMIT_MODE", "flat")
    monkeypatch.setenv("SESSION_DEVICE_LIMIT", "20")
    for k in ("APP_PUSH_ENABLED", "APNS_KEY_ID", "APNS_TEAM_ID", "APPLE_TEAM_ID", "APNS_PRIVATE_KEY", "APNS_TOPIC",
              "IOS_BUNDLE_ID", "APNS_ENV", "FCM_SERVICE_ACCOUNT_JSON", "FCM_SERVICE_ACCOUNT_JSON_B64", "FCM_PROJECT_ID",
              "ANDROID_PACKAGE_NAME", "APP_PUSH_BADGE", ax.ENABLED_ENV, wp.ENABLED_ENV):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(fcm, "_get_client", lambda: pytest.fail("a test reached the real FCM client"))
    monkeypatch.setattr(apns, "_get_client", lambda: pytest.fail("a test reached the real APNs client"))
    fcm._reset_token_cache_for_tests()
    apns._reset_token_cache_for_tests()
    auth_db.init_db()
    ias.init_schema()
    cache.invalidate("alerts")
    cache.delete_prefix("alerts:")
    yield
    cache.invalidate("alerts")
    cache.delete_prefix("alerts:")


def _arm_apns(monkeypatch):
    pem = ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
    monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
    monkeypatch.setenv("APNS_PRIVATE_KEY", pem)


_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _arm_fcm(monkeypatch):
    pem = _KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption()).decode()
    monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON", json.dumps({
        "type": "service_account", "project_id": PROJECT, "private_key_id": "kid123", "private_key": pem,
        "client_email": f"fcm-sender@{PROJECT}.iam.gserviceaccount.com"}))
    monkeypatch.setenv("FCM_PROJECT_ID", PROJECT)


@pytest.fixture
def wire(monkeypatch):
    """Both phone transports faked. Returns (apple payloads, google messages)."""
    apple, google = [], []
    monkeypatch.setattr(apns, "_post", lambda url, body, headers: apple.append(json.loads(body)) or (200, None))
    monkeypatch.setattr(fcm, "_post_form", lambda url, form: (200, {"access_token": "ya29.fake", "expires_in": 3600}))
    monkeypatch.setattr(fcm, "_post_json", lambda url, doc, headers: google.append(doc["message"]) or (200, None))
    return apple, google


class _Sync:
    def __init__(self):
        self.results = []

    def submit(self, fn, *a):
        self.results.append(fn(*a))


def _member() -> dict:
    u = auth_service.create_user(f"{uuid.uuid4().hex[:10]}@example.test", "Correct-Horse-9", "M")
    c = auth_db.get_connection()
    c.execute("UPDATE users SET email_verified=1 WHERE id=?", (u["id"],))
    c.commit()
    c.close()
    return u


def _minted():
    u = _member()
    s = auth_service.create_session(u["id"], user_agent=APP_UA, ip_address="203.0.113.5")
    return u, s, ax.mint(u, s, device_id=DEV, platform="ios")["token"]


def _client(cookie=None):
    from api.main import app
    c = TestClient(app, raise_server_exceptions=False)
    c.headers["User-Agent"] = APP_UA
    if cookie:
        c.cookies.set("uct_session", cookie)
    return c


def _bell(uid, title="Alert: NVDA 140.02", source="price_alert") -> str:
    return alerts_svc.add_alert(source, title, "m", severity="info", data={"symbol": "NVDA"}, user_id=uid)["id"]


def _indicator(uid, sym="NVDA") -> int:
    return ias.create(user_id=uid, sym=sym, indicator="rsi", condition="above", threshold=70.0, tf="D")


# ── which alerts get buttons ────────────────────────────────────────────────────────────────────

class TestDescribe:
    def test_an_indicator_alert_gets_view_chart_snooze_and_dismiss(self):
        out = aa.describe(source="indicator_alert", alert={"id": "indicator_alert_1_ab"}, sym="nvda",
                          data={"alert_id": 123, "tf": "D"})
        assert out == {"category": "UCT_ALERT_SNOOZE", "chart": "/charts?sym=NVDA&tf=D",
                       "alert": "indicator_alert_1_ab", "snooze": "indicator:123"}

    def test_a_price_alert_gets_no_snooze_and_keeps_its_own_chart_link(self):
        """One-shot: it switched itself off when it fired, so there is nothing left to silence."""
        out = aa.describe(source="price_alert", alert={"id": "price_alert_1_ab"}, sym="AKAM",
                          chart="/charts?sym=AKAM&alert=a1b2c3d4e5f6", data={"alert_id": 9})
        assert out == {"category": "UCT_ALERT", "chart": "/charts?sym=AKAM&alert=a1b2c3d4e5f6",
                       "alert": "price_alert_1_ab"}

    @pytest.mark.parametrize("source", ["catalyst_alert", "calendar_alert", "awareness_engine", "news_match"])
    def test_any_other_alert_about_one_ticker_gets_view_chart_and_dismiss(self, source):
        out = aa.describe(source=source, alert={"id": f"{source}_1_ab"}, sym="AMD", data={"alert_id": 5})
        assert out["category"] == "UCT_ALERT" and out["chart"] == "/charts?sym=AMD" and "snooze" not in out

    @pytest.mark.parametrize("sym", [None, "", "MARKET", "../etc", "A B"])
    def test_no_real_ticker_means_no_buttons(self, sym):
        assert aa.describe(source="catalyst_digest", alert={"id": "x_1_ab"}, sym=sym, data={}) is None

    def test_a_failed_bell_write_still_offers_view_chart(self):
        out = aa.describe(source="price_alert", alert=None, sym="NVDA")
        assert out == {"category": "UCT_ALERT", "chart": "/charts?sym=NVDA"}

    @pytest.mark.parametrize("bad", [None, "", "abc", 0, -4, "12 ", "1;DROP", 1.5, True])
    def test_snooze_needs_a_real_indicator_alert_id(self, bad):
        out = aa.describe(source="indicator_alert", alert={"id": "a_1"}, sym="NVDA", data={"alert_id": bad})
        assert out["category"] == "UCT_ALERT" and "snooze" not in out

    def test_a_foreign_or_non_chart_link_is_never_the_chart(self):
        for bad in ("https://evil.example/charts?sym=NVDA", "//evil.example", "/settings", "/charts/../api/x"):
            assert aa.describe(source="price_alert", alert=None, sym="NVDA", chart=bad)["chart"] == "/charts?sym=NVDA"

    def test_it_never_raises(self, monkeypatch):
        from api.services import view_urls
        monkeypatch.setattr(view_urls, "chart_url", lambda *a, **k: 1 / 0)
        assert aa.describe(source="price_alert", alert={"id": "a"}, sym="NVDA") is None

    def test_clean_rechecks_every_key_and_drops_a_snooze_with_no_target(self):
        assert aa.clean(dict(INDICATOR)) == INDICATOR
        assert aa.clean({**INDICATOR, "snooze": "indicator:1:2"}) == {
            "category": "UCT_ALERT", "chart": INDICATOR["chart"], "alert": INDICATOR["alert"]}
        assert aa.clean({**INDICATOR, "alert": 'a"b'}) == {
            "category": "UCT_ALERT_SNOOZE", "chart": INDICATOR["chart"], "snooze": "indicator:123"}
        for bad in (None, "x", {}, {"category": "UCT_WIRE", "chart": "/charts"},
                    {"category": "UCT_ALERT", "chart": "https://evil.example/charts"}):
            assert aa.clean(bad) is None


# ── the two payload shapes ──────────────────────────────────────────────────────────────────────

class TestPayloads:
    def test_apns_names_the_category_and_carries_the_ids(self):
        doc = json.loads(apns.build_payload("NVDA RSI", "above 70", url="/charts?sym=NVDA&tf=D", category="scan_alerts",
                                            actions=INDICATOR))
        assert doc["aps"]["category"] == "UCT_ALERT_SNOOZE"
        assert doc["uct"] == {"v": 1, "kind": "scan_alerts", "url": "/charts?sym=NVDA&tf=D",
                              "alert": INDICATOR["alert"], "chart": INDICATOR["chart"], "snooze": "indicator:123"}
        assert doc["aps"]["thread-id"] == "scan_alerts"  # the member's category is still the thread

    def test_apns_without_actions_is_byte_for_byte_what_it_was(self):
        plain = apns.build_payload("T", "B", url="/x", category="catalysts", badge=2)
        assert plain == apns.build_payload("T", "B", url="/x", category="catalysts", badge=2, actions=None)
        assert plain == apns.build_payload("T", "B", url="/x", category="catalysts", badge=2, actions={"category": "NOPE"})
        doc = json.loads(plain)
        assert "category" not in doc["aps"] and set(doc["uct"]) == {"v", "kind", "url"}

    def test_apns_still_fits_the_payload_limit(self):
        raw = apns.build_payload("T", "x" * 20000, url="/charts?sym=NVDA", category="scan_alerts", actions=INDICATOR)
        assert len(raw) <= apns.MAX_PAYLOAD_BYTES and json.loads(raw)["uct"]["snooze"] == "indicator:123"

    def test_fcm_with_actions_is_data_only(self):
        """No `notification` block anywhere: Android would draw that itself, with no buttons."""
        m = fcm.build_message(FTOKEN, "NVDA RSI", "above 70", url="/charts?sym=NVDA&tf=D", category="scan_alerts",
                              tag="123", ttl_seconds=900, actions=INDICATOR)
        assert "notification" not in m and "notification" not in m["android"]
        assert m["android"] == {"priority": "HIGH", "ttl": "900s", "collapse_key": "123"}
        d = m["data"]
        assert all(isinstance(v, str) for v in d.values())
        assert (d["title"], d["body"], d["kind"], d["tag"], d["url"]) == \
            ("NVDA RSI", "above 70", "scan_alerts", "123", "/charts?sym=NVDA&tf=D")
        assert (d["category"], d["alert"], d["chart"], d["snooze"]) == \
            ("UCT_ALERT_SNOOZE", INDICATOR["alert"], INDICATOR["chart"], "indicator:123")
        assert json.loads(d["uct"]) == {"v": 1, "kind": "scan_alerts", "url": "/charts?sym=NVDA&tf=D"}

    def test_fcm_without_actions_is_the_notification_message_it_was(self):
        m = fcm.build_message(FTOKEN, "AAPL 200", "crossed", url="/charts/AAPL", category="price_alerts", tag="price-1")
        assert m == {
            "token": FTOKEN,
            "notification": {"title": "AAPL 200", "body": "crossed"},
            "data": {"url": "/charts/AAPL", "kind": "price_alerts",
                     "uct": json.dumps({"v": 1, "kind": "price_alerts", "url": "/charts/AAPL"}, separators=(",", ":"))},
            "android": {"priority": "HIGH", "ttl": "3600s", "collapse_key": "price-1",
                        "notification": {"channel_id": "price_alerts", "tag": "price-1"}},
        }
        assert m == fcm.build_message(FTOKEN, "AAPL 200", "crossed", url="/charts/AAPL", category="price_alerts",
                                      tag="price-1", actions={"category": "NOPE"})

    def test_fcm_data_only_still_fits_the_limit_and_keeps_its_words_in_step(self):
        m = fcm.build_message(FTOKEN, "T", "x" * 20000, category="scan_alerts", actions=INDICATOR)
        assert len(json.dumps(m, separators=(",", ":")).encode()) - len(FTOKEN) <= fcm.MAX_PAYLOAD_BYTES
        assert m["data"]["body"] and len(m["data"]["body"]) <= 400


# ── which phone is sent which shape ─────────────────────────────────────────────────────────────

class TestDevices:
    def test_registration_stores_the_bridge_version_and_clears_it_when_absent(self, monkeypatch):
        _arm_fcm(monkeypatch)
        ap.register("u1", FTOKEN, platform="android", bundle_id=PACKAGE, bridge_version=6)
        assert ap.list_devices("u1")[0]["bridge_version"] == 6
        ap.register("u1", FTOKEN, platform="android", bundle_id=PACKAGE)  # an older binary re-registers
        assert ap.list_devices("u1")[0]["bridge_version"] is None

    @pytest.mark.parametrize("junk", ["6", 6.0, True, 0, -1, 10000, [6], {"v": 6}, None])
    def test_a_junk_bridge_version_is_null_never_an_error(self, junk):
        assert ap.clean_bridge_version(junk) is None
        assert aa.device_draws_buttons({"bridge_version": ap.clean_bridge_version(junk)}) is False

    def test_only_bridge_6_and_up_draws_buttons(self):
        assert [aa.device_draws_buttons({"bridge_version": v}) for v in (None, 5, 6, 7)] == [False, False, True, True]
        assert aa.device_draws_buttons(None) is False and aa.device_draws_buttons({}) is False

    def test_the_column_is_added_to_a_table_that_predates_it(self):
        conn = auth_db.get_connection()
        conn.executescript(ap._SCHEMA.replace("CREATE TABLE IF NOT EXISTS app_push_devices", "CREATE TABLE app_push_devices"))
        cols = {r[1] for r in conn.execute("PRAGMA table_info(app_push_devices)").fetchall()}
        assert "bridge_version" not in cols, "the base schema must stay the pre-lane-N one: the ALTER is the migration"
        conn.execute("INSERT INTO app_push_devices (token_hash, user_id, platform, token, bundle_id, created_at, "
                     "last_registered_at) VALUES ('h','u1','ios','t','b',1,1)")
        conn.commit()
        conn.close()
        assert ap.list_devices("u1")[0]["bridge_version"] is None       # migrated on first use, the row kept
        ap._ensured.clear()
        assert ap.list_devices("u1")[0]["token_hash"] == "h"            # and a second pass is a no-op

    def test_the_route_takes_the_shells_own_object(self, monkeypatch):
        """`uctNative.push.getToken()` is posted as is: camelCase, with bridgeVersion from bridge v6."""
        _arm_apns(monkeypatch)
        from api.main import app
        from api.middleware.auth_middleware import get_current_user_with_plan
        app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "u9", "role": "admin", "plan": "pro"}
        try:
            c = TestClient(app, raise_server_exceptions=False)
            body = {"value": APNS_TOKEN.upper(), "platform": "ios", "environment": "production",
                    "bundleId": PACKAGE, "appVersion": "0.1.0", "bridgeVersion": 6}
            assert c.post("/api/app/push/register", json=body).status_code == 200
            assert ap.list_devices("u9")[0]["bridge_version"] == 6
            assert c.post("/api/app/push/register", json={**body, "bridgeVersion": "six"}).status_code == 200
            assert ap.list_devices("u9")[0]["bridge_version"] is None
            body.pop("bridgeVersion")
            assert c.post("/api/app/push/register", json=body).status_code == 200  # a shell older than v6
        finally:
            app.dependency_overrides.pop(get_current_user_with_plan, None)

    def test_each_phone_gets_the_shape_its_binary_can_draw(self, monkeypatch, wire):
        apple, google = wire
        _arm_apns(monkeypatch)
        _arm_fcm(monkeypatch)
        ap.register("u1", APNS_TOKEN, platform="ios", bundle_id=PACKAGE)                       # iPhone, any version
        ap.register("u1", FTOKEN, platform="android", bundle_id=PACKAGE, bridge_version=6)     # draws buttons
        ap.register("u1", FTOKEN_OLD, platform="android", bundle_id=PACKAGE, bridge_version=5)  # does not
        out = ap.send_to_user("u1", "NVDA RSI", "above 70", url="/charts?sym=NVDA&tf=D", tag="123",
                              category="scan_alerts", actions=INDICATOR)
        assert out["sent"] == 3
        assert apple[0]["aps"]["category"] == "UCT_ALERT_SNOOZE" and apple[0]["uct"]["snooze"] == "indicator:123"
        by_token = {m["token"]: m for m in google}
        new, old = by_token[FTOKEN], by_token[FTOKEN_OLD]
        assert "notification" not in new and new["data"]["category"] == "UCT_ALERT_SNOOZE"
        assert old["notification"] == {"title": "NVDA RSI", "body": "above 70"}
        assert old["android"]["notification"] == {"channel_id": "scan_alerts", "tag": "123"}
        assert set(old["data"]) == {"url", "kind", "uct"}, "an older binary gets exactly the message it got before"

    def test_no_actions_means_every_phone_gets_what_it_always_got(self, monkeypatch, wire):
        apple, google = wire
        _arm_apns(monkeypatch)
        _arm_fcm(monkeypatch)
        ap.register("u1", APNS_TOKEN, platform="ios", bundle_id=PACKAGE)
        ap.register("u1", FTOKEN, platform="android", bundle_id=PACKAGE, bridge_version=6)
        ap.send_to_user("u1", "Morning Wire", "is out", url="/morning-wire", category="morning_wire")
        assert "category" not in apple[0]["aps"]
        assert google[0]["notification"] == {"title": "Morning Wire", "body": "is out"}

    def test_buttons_never_get_past_a_member_setting(self, monkeypatch, wire):
        """The category switch and quiet hours are decided before any payload exists."""
        apple, google = wire
        _arm_apns(monkeypatch)
        ap.register("u1", APNS_TOKEN, platform="ios", bundle_id=PACKAGE)
        ap.set_prefs("u1", categories={"scan_alerts": False})
        assert ap.send_to_user("u1", "T", "B", category="scan_alerts", actions=INDICATOR)["skipped"] == "category_off"
        ap.set_prefs("u1", categories={"scan_alerts": True},
                     quiet_hours={"enabled": True, "start": "00:00", "end": "23:59", "tz": "America/New_York"})
        assert ap.send_to_user("u1", "T", "B", category="scan_alerts", actions=INDICATOR)["skipped"] == "quiet_hours"
        assert apple == [] and google == []


# ── the push door and the alert producers ───────────────────────────────────────────────────────

class TestFanOut:
    def test_the_door_hands_the_buttons_to_the_phones_only(self, monkeypatch, wire):
        apple, _google = wire
        _arm_apns(monkeypatch)
        monkeypatch.setattr(ap, "_get_executor", lambda: _Sync())
        seen = {}
        monkeypatch.setattr(wp, "is_enabled", lambda: True)
        monkeypatch.setattr(wp, "vapid_config", lambda: {"k": 1})
        monkeypatch.setattr(wp, "build_payload", lambda *a: seen.setdefault("web_args", a) and b"{}")
        monkeypatch.setattr(wp, "send_to_user", lambda *a, **k: {})
        ap.register("u1", APNS_TOKEN, platform="ios", bundle_id=PACKAGE)
        assert pf.dispatch("u1", "T", "B", url="/charts?sym=NVDA", tag="t", category="scan_alerts", actions=INDICATOR)
        assert apple[0]["aps"]["category"] == "UCT_ALERT_SNOOZE"
        assert seen["web_args"] == ("T", "B", "/charts?sym=NVDA", "t"), "web push is built from the same four values as before"

    def test_off_is_still_exactly_web_push_dispatch(self, monkeypatch):
        got = []
        monkeypatch.setattr(wp, "dispatch", lambda uid, t, b, url=None, tag=None, category=None:
                            got.append((uid, t, b, url, tag)) or True)
        assert pf.dispatch("u1", "T", "B", url="/x", tag="t", category="scan_alerts", actions=INDICATOR) is True
        assert got == [("u1", "T", "B", "/x", "t")]

    @pytest.fixture
    def door(self, monkeypatch):
        calls = []
        monkeypatch.setattr(pf, "dispatch", lambda *a, **k: calls.append((a, k)) or True)
        monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
        return calls

    def test_an_indicator_alert_push_carries_its_buttons(self, door, monkeypatch):
        monkeypatch.setattr(ias, "claim_delivery", lambda alert_id: True)
        aid = _indicator("u1")
        wls.deliver_alert_payload("u1", "NVDA", "NVDA RSI above 70", "RSI is 71", source="indicator_alert",
                                  extra_data={"alert_id": aid, "tf": "D"})
        (args, kw), = door
        bell = alerts_svc.get_alerts(user_id="u1")[0]
        assert kw["actions"] == {"category": "UCT_ALERT_SNOOZE", "chart": "/charts?sym=NVDA&tf=D",
                                 "alert": bell["id"], "snooze": f"indicator:{aid}"}
        assert kw["category"] == "scan_alerts" and kw["url"] == "/charts?sym=NVDA&tf=D" and kw["tag"] == str(aid)

    def test_a_catalyst_alert_opens_the_hub_on_tap_and_the_chart_on_the_button(self, door):
        wls.deliver_alert_payload("u1", "AMD", "AMD: guidance raised", "…", source="catalyst_alert")
        (_args, kw), = door
        assert kw["url"] == "/today?hub=AMD" and kw["actions"]["chart"] == "/charts?sym=AMD"
        assert kw["actions"]["category"] == "UCT_ALERT" and "snooze" not in kw["actions"]

    def test_a_notice_about_no_single_ticker_makes_the_call_it_always_made(self, door):
        wls.deliver_alert_payload("u1", "MARKET", "3 catalysts on your lists", "…", source="catalyst_digest")
        (_args, kw), = door
        assert "actions" not in kw

    def test_a_price_alert_push_carries_view_chart_and_dismiss(self, door):
        wls._deliver_alert({"id": "a1b2c3d4e5f6", "user_id": "u2", "sym": "AKAM", "direction": "above",
                            "target_price": 95.0}, 96.25)
        (_args, kw), = door
        bell = alerts_svc.get_alerts(user_id="u2")[0]
        assert kw["actions"] == {"category": "UCT_ALERT", "chart": "/charts?sym=AKAM&alert=a1b2c3d4e5f6", "alert": bell["id"]}

    def test_broken_buttons_never_cost_the_alert(self, door, monkeypatch):
        monkeypatch.setattr(aa, "describe", lambda **k: 1 / 0)
        out = wls.deliver_alert_payload("u1", "AMD", "T", "M", source="catalyst_alert")
        assert out["channels"]["in_app"] == "ok" and len(door) == 1 and "actions" not in door[0][1]


# ── the two background buttons ──────────────────────────────────────────────────────────────────

class TestPerform:
    def test_dismiss_marks_the_members_own_bell_row_read_and_reports_the_badge(self):
        a, b = _bell("u1"), _bell("u1", "Alert: AMD 150")
        out = aa.perform({"id": "u1"}, action="dismiss", alert_id=a)
        assert out == {"ok": True, "read": True, "unread": 1}
        rows = {r["id"]: r["read"] for r in alerts_svc.get_alerts(user_id="u1")}
        assert rows == {a: True, b: False}

    def test_dismiss_cannot_touch_another_members_row(self):
        theirs = _bell("u2")
        out = aa.perform({"id": "u1"}, action="dismiss", alert_id=theirs)
        assert out["ok"] is True and out["read"] is False
        assert alerts_svc.get_alerts(user_id="u2")[0]["read"] is False

    def test_snooze_silences_the_members_own_indicator_alert_for_an_hour(self):
        aid = _indicator("u1")
        bell = _bell("u1", source="indicator_alert")
        before = int(time.time())
        out = aa.perform({"id": "u1"}, action="snooze", target=f"indicator:{aid}", alert_id=bell)
        assert out["ok"] is True and out["read"] is True and out["unread"] == 0
        assert before + 3600 <= out["snooze_until"] <= int(time.time()) + 3600
        row = ias.get(aid)
        assert row["state"] == ias.STATE_SNOOZED and row["snooze_until"] == out["snooze_until"]
        assert ias.snooze_active(row) is True

    def test_snooze_of_another_members_alert_is_the_same_404_as_no_such_alert(self):
        theirs = _indicator("u2")
        for target in (f"indicator:{theirs}", "indicator:999999"):
            with pytest.raises(aa.ActionError) as e:
                aa.perform({"id": "u1"}, action="snooze", target=target)
            assert (e.value.status, e.value.reason) == (404, "Alert not found")
        assert ias.get(theirs)["snooze_until"] is None

    @pytest.mark.parametrize("target", [None, "", "indicator", "indicator:", "indicator:abc", "price:5", "indicator:1:2",
                                        "indicator:1 OR 1=1", 5])
    def test_snooze_refuses_anything_that_is_not_an_indicator_alert(self, target):
        with pytest.raises(aa.ActionError) as e:
            aa.perform({"id": "u1"}, action="snooze", target=target)
        assert e.value.status == 400

    @pytest.mark.parametrize("minutes", [0, 1, 59, 61, 100000, True, "60", 60.0])
    def test_snooze_length_is_one_of_the_offered_ones_never_clamped(self, minutes):
        aid = _indicator("u1")
        with pytest.raises(aa.ActionError) as e:
            aa.perform({"id": "u1"}, action="snooze", target=f"indicator:{aid}", minutes=minutes)
        assert e.value.status == 400 and ias.get(aid)["snooze_until"] is None

    def test_the_other_offered_lengths_work(self):
        aid = _indicator("u1")
        out = aa.perform({"id": "u1"}, action="snooze", target=f"indicator:{aid}", minutes=15)
        assert abs(out["snooze_until"] - (int(time.time()) + 900)) <= 2

    @pytest.mark.parametrize("kw", [{"action": "delete", "alert_id": "a_1"}, {"action": "dismiss"},
                                    {"action": "dismiss", "alert_id": "a b"}, {"action": "dismiss", "alert_id": 7},
                                    {"action": None}])
    def test_bad_requests_are_400(self, kw):
        with pytest.raises(aa.ActionError) as e:
            aa.perform({"id": "u1"}, **kw)
        assert e.value.status == 400

    def test_no_member_is_401(self):
        with pytest.raises(aa.ActionError) as e:
            aa.perform({}, action="dismiss", alert_id="a_1")
        assert e.value.status == 401


# ── the door ────────────────────────────────────────────────────────────────────────────────────

class TestDoor:
    URL = "/api/app/alerts/action"

    def test_a_new_token_carries_the_scope(self):
        u, s, tok = _minted()
        assert ax.SCOPES == ("app:widget:read", "app:share:write", "app:alerts:act") and aa.SCOPE == ax.SCOPE_ALERTS_ACT
        assert ax.resolve(tok, ax.SCOPE_ALERTS_ACT)["user"]["id"] == u["id"]

    def test_dismiss_and_snooze_with_the_bearer_and_no_cookie(self):
        u, s, tok = _minted()
        bell = _bell(u["id"])
        aid = _indicator(u["id"])
        c = _client()
        r = c.post(self.URL, json={"action": "dismiss", "alert_id": bell}, headers={"Authorization": f"Bearer {tok}"})
        assert r.status_code == 200 and r.json() == {"ok": True, "read": True, "unread": 0}
        assert r.headers["cache-control"] == "no-store"
        r = c.post(self.URL, json={"action": "snooze", "target": f"indicator:{aid}", "minutes": 60},
                   headers={"Authorization": f"Bearer {tok}"})
        assert r.status_code == 200 and r.json()["snooze_until"] > time.time()
        assert ias.snooze_active(ias.get(aid)) is True

    def test_the_cookie_alone_does_not_open_it(self):
        """A page (or anything holding the session cookie) has the website's own routes; this door is the token's."""
        u, s, tok = _minted()
        bell = _bell(u["id"])
        assert _client(cookie=s).post(self.URL, json={"action": "dismiss", "alert_id": bell}).status_code == 401
        assert alerts_svc.get_alerts(user_id=u["id"])[0]["read"] is False

    def test_a_token_minted_before_the_scope_existed_is_403(self):
        u, s, tok = _minted()
        c = auth_db.get_connection()
        c.execute("UPDATE app_extension_tokens SET scopes=?", (f"{ax.SCOPE_WIDGET_READ} {ax.SCOPE_SHARE_WRITE}",))
        c.commit()
        c.close()
        r = _client().post(self.URL, json={"action": "dismiss", "alert_id": _bell(u["id"])},
                           headers={"Authorization": f"Bearer {tok}"})
        assert r.status_code == 403

    def test_sign_out_kills_it(self):
        u, s, tok = _minted()
        bell = _bell(u["id"])
        auth_service.delete_session(s)
        r = _client().post(self.URL, json={"action": "dismiss", "alert_id": bell}, headers={"Authorization": f"Bearer {tok}"})
        assert r.status_code == 401 and alerts_svc.get_alerts(user_id=u["id"])[0]["read"] is False

    def test_another_members_token_cannot_snooze_my_alert(self):
        me, _s, _tok = _minted()
        mine = _indicator(me["id"])
        other = _member()
        s2 = auth_service.create_session(other["id"], user_agent=APP_UA, ip_address="203.0.113.6")
        tok2 = ax.mint(other, s2, device_id="fedcba9876543210fedcba9876543210", platform="android")["token"]
        r = _client().post(self.URL, json={"action": "snooze", "target": f"indicator:{mine}"},
                           headers={"Authorization": f"Bearer {tok2}"})
        assert r.status_code == 404 and ias.get(mine)["snooze_until"] is None

    def test_the_kill_switch_makes_it_404(self, monkeypatch):
        u, s, tok = _minted()
        monkeypatch.setenv(ax.ENABLED_ENV, "0")
        r = _client().post(self.URL, json={"action": "dismiss", "alert_id": "a_1"}, headers={"Authorization": f"Bearer {tok}"})
        assert r.status_code == 404

    @pytest.mark.parametrize("body,status", [
        ({"action": "dismiss"}, 400), ({"action": "nope", "alert_id": "a_1"}, 400), ({}, 422),
        ({"action": "snooze", "target": "price:1"}, 400), ({"action": "snooze", "target": "indicator:1", "minutes": 7}, 400),
        ({"action": "dismiss", "alert_id": "x" * 200}, 422),
    ])
    def test_bad_bodies(self, body, status):
        u, s, tok = _minted()
        assert _client().post(self.URL, json=body, headers={"Authorization": f"Bearer {tok}"}).status_code == status


# ── the desktop app (uct-desktop `notification-actions`, 0.1.23) ────────────────────────────────────

class TestDesktop:
    """The desktop app draws the SAME buttons on its own Windows toast. Its bell reads `actions` from each
    `GET /api/alerts` row (`for_bell_row`), and its shell runs Dismiss / Snooze with the member's session cookie
    through `POST /api/alerts/action`, which calls the same `perform`."""
    URL = "/api/alerts/action"

    @pytest.fixture
    def door(self, monkeypatch):
        calls = []
        monkeypatch.setattr(pf, "dispatch", lambda *a, **k: calls.append((a, k)) or True)
        monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
        return calls

    def test_the_bell_row_gets_the_buttons_its_push_got(self, door, monkeypatch):
        """One rule: what the phone push carried is what the desktop toast draws, for every kind of fire."""
        monkeypatch.setattr(ias, "claim_delivery", lambda alert_id: True)
        aid = _indicator("u1")
        wls.deliver_alert_payload("u1", "NVDA", "NVDA RSI above 70", "RSI is 71", source="indicator_alert",
                                  extra_data={"alert_id": aid, "tf": "D"})
        wls.deliver_alert_payload("u1", "AMD", "AMD: guidance raised", "…", source="catalyst_alert")
        wls._deliver_alert({"id": "a1b2c3d4e5f6", "user_id": "u1", "sym": "AKAM", "direction": "above",
                            "target_price": 95.0}, 96.25)
        rows = alerts_svc.get_alerts(user_id="u1")
        pushed = {kw["actions"]["alert"]: kw["actions"] for _a, kw in door}
        assert len(pushed) == 3
        for row in rows:
            assert aa.for_bell_row(row) == pushed[row["id"]]
        snoozable = [aa.for_bell_row(r) for r in rows if r["type"] == "indicator_alert"]
        assert snoozable == [{"category": "UCT_ALERT_SNOOZE", "chart": "/charts?sym=NVDA&tf=D",
                              "alert": snoozable[0]["alert"], "snooze": f"indicator:{aid}"}]

    def test_no_single_ticker_no_buttons_and_never_raises(self, door):
        wls.deliver_alert_payload("u1", "MARKET", "3 catalysts on your lists", "…", source="catalyst_digest")
        assert aa.for_bell_row(alerts_svc.get_alerts(user_id="u1")[0]) is None
        for bad in (None, "x", 7, {"type": "price_alert", "data": "nope"}, {"data": {"symbol": "../etc"}}):
            assert aa.for_bell_row(bad) is None

    def test_the_feed_serves_actions_without_touching_the_shared_rows(self, door):
        u = _member()
        s = auth_service.create_session(u["id"], user_agent=APP_UA, ip_address="203.0.113.5")
        wls._deliver_alert({"id": "a1b2c3d4e5f6", "user_id": u["id"], "sym": "AKAM", "direction": "above",
                            "target_price": 95.0}, 96.25)
        wls.deliver_alert_payload(u["id"], "MARKET", "digest", "…", source="catalyst_digest")
        r = _client(cookie=s).get("/api/alerts?limit=20")
        assert r.status_code == 200
        by_type = {row["type"]: row["actions"] for row in r.json()}
        assert by_type["price_alert"] == {"category": "UCT_ALERT", "chart": "/charts?sym=AKAM&alert=a1b2c3d4e5f6",
                                          "alert": next(x["id"] for x in r.json() if x["type"] == "price_alert")}
        assert by_type["catalyst_digest"] is None
        assert all("actions" not in row for row in cache.get(alerts_svc._user_key(u["id"])) or [])

    def test_dismiss_and_snooze_with_the_cookie(self):
        u = _member()
        s = auth_service.create_session(u["id"], user_agent=APP_UA, ip_address="203.0.113.5")
        bell, other = _bell(u["id"]), _bell(u["id"], "Alert: AMD 150")
        aid = _indicator(u["id"])
        c = _client(cookie=s)
        r = c.post(self.URL, json={"action": "dismiss", "alert_id": bell})
        assert r.status_code == 200 and r.json() == {"ok": True, "read": True, "unread": 1}
        assert r.headers["cache-control"] == "no-store"
        r = c.post(self.URL, json={"action": "snooze", "target": f"indicator:{aid}", "minutes": 60, "alert_id": other})
        assert r.status_code == 200 and r.json()["read"] is True and r.json()["unread"] == 0
        assert ias.snooze_active(ias.get(aid)) is True

    def test_no_cookie_is_401_and_another_members_alert_is_404(self):
        me = _member()
        mine = _indicator(me["id"])
        bell = _bell(me["id"])
        assert _client().post(self.URL, json={"action": "dismiss", "alert_id": bell}).status_code == 401
        other = _member()
        s2 = auth_service.create_session(other["id"], user_agent=APP_UA, ip_address="203.0.113.6")
        c = _client(cookie=s2)
        r = c.post(self.URL, json={"action": "snooze", "target": f"indicator:{mine}"})
        assert r.status_code == 404 and r.json() == {"detail": "Alert not found"}
        assert ias.get(mine)["snooze_until"] is None
        r = c.post(self.URL, json={"action": "dismiss", "alert_id": bell})
        assert r.status_code == 200 and r.json()["read"] is False
        assert alerts_svc.get_alerts(user_id=me["id"])[0]["read"] is False

    def test_bad_requests_are_400_like_the_phones_door(self):
        u = _member()
        s = auth_service.create_session(u["id"], user_agent=APP_UA, ip_address="203.0.113.5")
        c = _client(cookie=s)
        for body in ({"action": "delete", "alert_id": "a_1"}, {"action": "dismiss"}, {"action": "snooze", "target": "price:5"}):
            assert c.post(self.URL, json=body).status_code == 400

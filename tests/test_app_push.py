"""iOS app PR-8: native push (APNs) for the UCT phone app. Everything here runs on a generated test
key and a fake HTTP/2 transport: no Apple account exists, and no request leaves the box."""
from __future__ import annotations

import base64
import json
import logging
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

from api.services import apns, app_push as ap, auth_db

TOKEN = "a1" * 32           # 64 hex chars, an APNs device token
_REAL_UNREAD = ap.unread_alert_count   # before the autouse fixture stubs it
TOKEN2 = "b2" * 32
BUNDLE = "com.uctintelligence.app"


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ap, "_ensured", set())
    monkeypatch.setattr(apns, "_inert_logged", False)
    # The badge reads the member's bell (api/services/alerts.py); never the box's real alert stores here.
    monkeypatch.setattr(ap, "unread_alert_count", lambda user_id: None)
    for k in ("APP_PUSH_ENABLED", "APNS_KEY_ID", "APNS_TEAM_ID", "APPLE_TEAM_ID", "APNS_PRIVATE_KEY",
              "APNS_TOPIC", "IOS_BUNDLE_ID", "APNS_ENV", "APP_PUSH_DEDUPE_DAYS", "APP_PUSH_BADGE"):
        monkeypatch.delenv(k, raising=False)
    apns._reset_token_cache_for_tests()
    yield
    apns._reset_token_cache_for_tests()


def _pem(key=None) -> tuple:
    key = key or ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption()).decode()
    return key, pem


def _arm(monkeypatch, *, enabled=True, pem=None):
    key, p = _pem() if pem is None else (None, pem)
    if enabled:
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
    monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
    monkeypatch.setenv("APNS_PRIVATE_KEY", p)
    return key


def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


# ── config ──────────────────────────────────────────────────────────────────────────────────────

class TestConfig:
    def test_default_off_and_inert(self):
        assert ap.is_enabled() is False
        assert apns.config() is None

    def test_on_without_keys_is_inert_with_one_log_line(self, monkeypatch, caplog):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        with caplog.at_level(logging.WARNING):
            assert apns.config() is None
            assert apns.config() is None
        assert sum("INERT" in r.message for r in caplog.records) == 1

    def test_pem_base64_and_escaped_newlines_all_load(self, monkeypatch):
        _key, pem = _pem()
        for form in (pem, pem.replace("\n", "\\n"), base64.b64encode(pem.encode()).decode()):
            monkeypatch.setenv("APNS_PRIVATE_KEY", form)
            monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
            monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
            assert apns.config() is not None, form[:20]

    def test_team_id_falls_back_to_apple_team_id(self, monkeypatch):
        _arm(monkeypatch)
        monkeypatch.delenv("APNS_TEAM_ID")
        assert apns.config() is None
        monkeypatch.setenv("APPLE_TEAM_ID", "TEAM999999")
        assert apns.config()["team_id"] == "TEAM999999"

    def test_a_non_p256_key_is_refused(self, monkeypatch):
        k = ec.generate_private_key(ec.SECP384R1())
        _arm(monkeypatch, pem=k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                             serialization.NoEncryption()).decode())
        assert apns.config() is None

    def test_malformed_ids_are_refused(self, monkeypatch):
        _arm(monkeypatch)
        monkeypatch.setenv("APNS_KEY_ID", "short")
        assert apns.config() is None

    def test_topic_and_environments(self, monkeypatch):
        assert apns.topic() == BUNDLE
        monkeypatch.setenv("IOS_BUNDLE_ID", "com.example.beta")
        assert apns.topic() == "com.example.beta"
        monkeypatch.setenv("APNS_TOPIC", "com.example.other")
        assert apns.topic() == "com.example.other"
        assert apns.allowed_environments() == ("production",)
        monkeypatch.setenv("APNS_ENV", "both")
        assert apns.allowed_environments() == ("production", "sandbox")
        monkeypatch.setenv("APNS_ENV", "nonsense")
        assert apns.allowed_environments() == ("production",)


# ── the provider token ──────────────────────────────────────────────────────────────────────────

class TestProviderToken:
    def test_jwt_header_claims_and_signature_verify_with_the_public_key(self, monkeypatch):
        key = _arm(monkeypatch)
        tok = apns.provider_jwt("ABC123DEFG", "TEAM123456", key, now=1_700_000_000)
        h, c, sig = tok.split(".")
        assert json.loads(_b64d(h)) == {"alg": "ES256", "kid": "ABC123DEFG"}
        assert json.loads(_b64d(c)) == {"iss": "TEAM123456", "iat": 1_700_000_000}
        raw = _b64d(sig)
        assert len(raw) == 64
        der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
        key.public_key().verify(der, f"{h}.{c}".encode(), ec.ECDSA(hashes.SHA256()))   # raises if wrong

    def test_cached_for_50_minutes_then_reminted(self, monkeypatch):
        _arm(monkeypatch)
        cfg = apns.config()
        a = apns.provider_token(cfg, now=1000)
        assert apns.provider_token(cfg, now=1000 + 49 * 60) == a
        b = apns.provider_token(cfg, now=1000 + 50 * 60)
        assert b != a

    def test_a_forced_remint_respects_apples_20_minute_floor(self, monkeypatch):
        _arm(monkeypatch)
        cfg = apns.config()
        a = apns.provider_token(cfg, now=1000)
        assert apns.provider_token(cfg, force=True, now=1000 + 60) == a        # too soon: Apple would 429
        assert apns.provider_token(cfg, force=True, now=1000 + 20 * 60) != a

    def test_a_new_key_never_reuses_the_old_token(self, monkeypatch):
        _arm(monkeypatch)
        a = apns.provider_token(apns.config(), now=1000)
        _arm(monkeypatch)                                                       # rotated key
        assert apns.provider_token(apns.config(), now=1001) != a


# ── payload ─────────────────────────────────────────────────────────────────────────────────────

class TestPayload:
    def test_shape_the_shell_routes_from(self):
        doc = json.loads(apns.build_payload("T", "B", url="/charts/NVDA", category="price_alerts",
                                            interruption_level="time-sensitive"))
        assert doc["aps"]["alert"] == {"title": "T", "body": "B"}
        assert doc["aps"]["thread-id"] == "price_alerts"
        assert doc["aps"]["interruption-level"] == "time-sensitive"
        assert doc["uct"] == {"v": 1, "kind": "price_alerts", "url": "/charts/NVDA"}
        assert set(doc["aps"]) <= {"alert", "sound", "thread-id", "interruption-level", "badge"}

    @pytest.mark.parametrize("bad", ["https://evil.example/x", "//evil.example", "javascript:x", None, "/\\evil"])
    def test_url_is_same_origin_only(self, bad):
        assert json.loads(apns.build_payload("T", "B", url=bad))["uct"]["url"] == "/"

    def test_oversized_is_truncated_not_refused(self):
        raw = apns.build_payload("T", "x" * 20000)
        assert len(raw) <= apns.MAX_PAYLOAD_BYTES


# ── devices ─────────────────────────────────────────────────────────────────────────────────────

class TestDevices:
    def _reg(self, uid="u1", token=TOKEN, **kw):
        kw.setdefault("platform", "ios")
        kw.setdefault("bundle_id", BUNDLE)
        return ap.register(uid, token, **kw)

    def test_register_normalises_uppercase_hex_and_lists_without_the_token(self):
        self._reg(token=TOKEN.upper(), app_version="1.0.0")
        rows = ap.list_devices("u1")
        assert len(rows) == 1 and rows[0]["token"] == TOKEN
        pub = ap.public_devices("u1")
        assert TOKEN not in json.dumps(pub) and pub[0]["app_version"] == "1.0.0"

    @pytest.mark.parametrize("bad", ["", "zz" * 32, "a1" * 10, "a1" * 120, "<script>"])
    def test_non_hex_or_wrong_size_token_is_refused(self, bad):
        with pytest.raises(ValueError):
            self._reg(token=bad)

    def test_wrong_bundle_is_refused(self):
        with pytest.raises(ValueError, match="not the one"):
            self._reg(bundle_id="com.someone.else")

    def test_sandbox_refused_unless_the_server_allows_it(self, monkeypatch):
        with pytest.raises(ValueError, match="sandbox"):
            self._reg(environment="sandbox")
        monkeypatch.setenv("APNS_ENV", "both")
        self._reg(environment="sandbox")
        assert ap.list_devices("u1")[0]["environment"] == "sandbox"

    def test_android_is_refused_until_it_has_a_sender(self):
        with pytest.raises(ValueError, match="Android"):
            self._reg(platform="android", token="x" * 150)

    def test_a_device_moves_to_whoever_registered_it_last(self):
        self._reg("u1")
        self._reg("u2")
        assert ap.list_devices("u1") == [] and len(ap.list_devices("u2")) == 1

    def test_owner_scoped_unregister(self):
        self._reg("u1")
        assert ap.unregister("u2", TOKEN) is False
        assert ap.unregister("u1", TOKEN.upper()) is True
        assert ap.list_devices("u1") == []

    def test_device_cap(self, monkeypatch):
        monkeypatch.setattr(ap, "MAX_DEVICES_PER_USER", 3)
        for i in range(5):
            self._reg(token=f"{i:02x}" * 32)
        assert len(ap.list_devices("u1")) == 3


# ── preferences ─────────────────────────────────────────────────────────────────────────────────

class TestPrefs:
    def test_defaults_community_off_everything_else_on(self):
        p = ap.get_prefs("u1")
        assert p["categories"]["community"] is False
        assert all(v for k, v in p["categories"].items() if k != "community")
        assert p["time_sensitive"] is True and p["quiet_hours"]["enabled"] is False

    def test_partial_update_merges(self):
        ap.set_prefs("u1", categories={"catalysts": False})
        ap.set_prefs("u1", quiet_hours={"enabled": True, "start": "21:30"})
        p = ap.get_prefs("u1")
        assert p["categories"]["catalysts"] is False and p["categories"]["price_alerts"] is True
        assert p["quiet_hours"] == {"enabled": True, "start": "21:30", "end": "07:00", "tz": "America/New_York"}
        assert ap.get_prefs("u2")["categories"]["catalysts"] is True                    # owner-scoped

    @pytest.mark.parametrize("kw", [{"categories": {"nope": True}}, {"categories": {"catalysts": "yes"}},
                                    {"quiet_hours": {"start": "25:00"}}, {"quiet_hours": {"tz": "Mars/Base"}}])
    def test_bad_input_is_refused(self, kw):
        with pytest.raises(ValueError):
            ap.set_prefs("u1", **kw)

    @pytest.mark.parametrize("hhmm,expect", [("23:00", True), ("03:00", True), ("07:00", False),
                                             ("12:00", False), ("22:00", True), ("21:59", False)])
    def test_quiet_window_wraps_midnight(self, hhmm, expect):
        q = {"enabled": True, "start": "22:00", "end": "07:00", "tz": "America/New_York"}
        h, m = map(int, hhmm.split(":"))
        now = datetime(2026, 12, 18, h, m, tzinfo=ZoneInfo("America/New_York"))
        assert ap.in_quiet_hours(q, now) is expect

    def test_quiet_window_off_or_empty(self):
        now = datetime(2026, 12, 18, 23, 0, tzinfo=ZoneInfo("America/New_York"))
        assert ap.in_quiet_hours({"enabled": False, "start": "22:00", "end": "07:00"}, now) is False
        assert ap.in_quiet_hours({"enabled": True, "start": "22:00", "end": "22:00"}, now) is False


# ── sending ─────────────────────────────────────────────────────────────────────────────────────

class _Apple:
    """Fake APNs: answers per token, records (url, headers, body)."""
    def __init__(self, answers=None):
        self.answers = answers or {}
        self.calls = []

    def __call__(self, url, body, headers):
        self.calls.append((url, dict(headers), json.loads(body)))
        tok = url.rsplit("/", 1)[-1]
        a = self.answers.get(tok, (200, None))
        return a.pop(0) if isinstance(a, list) else a


class TestSend:
    @pytest.fixture
    def apple(self, monkeypatch):
        _arm(monkeypatch)
        a = _Apple()
        monkeypatch.setattr(apns, "_post", a)
        return a

    def _reg(self, uid="u1", token=TOKEN):
        ap.register(uid, token, platform="ios", bundle_id=BUNDLE)

    def test_headers_and_host(self, apple):
        self._reg()
        out = ap.send_to_user("u1", "AAPL 200", "crossed", url="/research/AAPL", tag="price-1",
                              category="price_alerts")
        assert out["sent"] == 1
        url, h, body = apple.calls[0]
        assert url == f"https://api.push.apple.com/3/device/{TOKEN}"
        assert h["apns-topic"] == BUNDLE and h["apns-push-type"] == "alert" and h["apns-priority"] == "10"
        assert h["apns-collapse-id"] == "price-1" and h["authorization"].startswith("bearer ")
        assert body["aps"]["interruption-level"] == "time-sensitive"

    def test_badge_is_the_unread_bell_count(self, apple, monkeypatch):
        # Owner decision D4 (2026-12-20): the app icon shows the member's unread alerts.
        self._reg()
        asked = []
        monkeypatch.setattr(ap, "unread_alert_count", lambda uid: asked.append(uid) or 3)
        ap.send_to_user("u1", "T", "B", category="price_alerts")
        assert apple.calls[0][2]["aps"]["badge"] == 3 and asked == ["u1"]

    def test_no_badge_when_the_count_is_unreadable_or_switched_off(self, apple, monkeypatch):
        self._reg()
        ap.send_to_user("u1", "T", "B", category="price_alerts")          # fixture: unreadable (None)
        assert "badge" not in apple.calls[-1][2]["aps"]
        monkeypatch.setattr(ap, "unread_alert_count", lambda uid: 5)
        monkeypatch.setenv("APP_PUSH_BADGE", "0")
        ap.send_to_user("u1", "T", "B", category="price_alerts")
        assert "badge" not in apple.calls[-1][2]["aps"]

    def test_unread_count_reads_the_bells_window_and_never_raises(self, monkeypatch):
        from api.services import alerts
        seen = {}

        def fake(limit, user_id=None):
            seen.update(limit=limit, user_id=user_id)
            return [{"read": False}, {"read": True}, {"read": False}, "junk"]
        monkeypatch.setattr(alerts, "get_alerts", fake)
        # the fixture stubs ap.unread_alert_count; the real one was kept before it ran
        assert _REAL_UNREAD("u9") == 2 and seen == {"limit": ap.BADGE_WINDOW, "user_id": "u9"}
        monkeypatch.setattr(alerts, "get_alerts", lambda *a, **k: 1 / 0)
        assert _REAL_UNREAD("u9") is None

    def test_collapse_id_is_capped_at_64_bytes(self, apple):
        self._reg()
        ap.send_to_user("u1", "T", "B", tag="x" * 200, category="catalysts")
        assert len(apple.calls[0][1]["apns-collapse-id"].encode()) == 64

    def test_member_can_downgrade_time_sensitive(self, apple):
        self._reg()
        ap.set_prefs("u1", time_sensitive=False)
        ap.send_to_user("u1", "T", "B", category="price_alerts")
        assert apple.calls[0][2]["aps"]["interruption-level"] == "active"

    def test_category_off_sends_nothing(self, apple):
        self._reg()
        ap.set_prefs("u1", categories={"catalysts": False})
        assert ap.send_to_user("u1", "T", "B", category="catalysts")["skipped"] == "category_off"
        assert apple.calls == []

    def test_community_is_off_until_turned_on(self, apple):
        self._reg()
        assert ap.send_to_user("u1", "T", "B", category="community")["skipped"] == "category_off"
        ap.set_prefs("u1", categories={"community": True})
        assert ap.send_to_user("u1", "T", "B", category="community")["sent"] == 1

    def test_quiet_hours_hold_everything_but_security(self, apple):
        self._reg()
        ap.set_prefs("u1", quiet_hours={"enabled": True, "start": "00:00", "end": "23:59"})
        night = datetime(2026, 12, 18, 12, 0, tzinfo=ZoneInfo("America/New_York"))
        assert ap.send_to_user("u1", "T", "B", category="price_alerts", now=night)["skipped"] == "quiet_hours"
        assert ap.send_to_user("u1", "T", "B", category="account_security", now=night)["sent"] == 1

    @pytest.mark.parametrize("answer,pruned", [((410, "Unregistered"), True), ((400, "BadDeviceToken"), True),
                                               ((400, "DeviceTokenNotForTopic"), True), ((400, "Unregistered"), True),
                                               ((400, "PayloadTooLarge"), False), ((429, "TooManyRequests"), False),
                                               ((500, "InternalServerError"), False), ((503, None), False)])
    def test_pruning_by_apples_answer(self, apple, answer, pruned):
        self._reg()
        apple.answers[TOKEN] = answer
        out = ap.send_to_user("u1", "T", "B", category="catalysts")
        rows = ap.list_devices("u1")
        if pruned:
            assert out["pruned"] == 1 and rows == []
        else:
            assert out["failed"] == 1 and rows[0]["last_status"] == answer[0]
            assert rows[0]["last_reason"] == answer[1]

    def test_expired_provider_token_is_reminted_once(self, apple, monkeypatch):
        self._reg()
        apple.answers[TOKEN] = [(403, "ExpiredProviderToken"), (200, None)]
        forced = []
        real = apns.provider_token
        monkeypatch.setattr(apns, "provider_token", lambda cfg, force=False, now=None: forced.append(force) or real(cfg))
        assert ap.send_to_user("u1", "T", "B", category="catalysts")["sent"] == 1
        assert forced == [False, True] and len(apple.calls) == 2

    def test_a_sandbox_row_is_never_sent_when_the_server_is_production_only(self, apple, monkeypatch):
        monkeypatch.setenv("APNS_ENV", "both")
        ap.register("u1", TOKEN, platform="ios", environment="sandbox", bundle_id=BUNDLE)
        monkeypatch.setenv("APNS_ENV", "production")
        ap.send_to_user("u1", "T", "B", category="catalysts")
        assert apple.calls == []

    def test_a_raising_transport_is_counted_never_raised(self, monkeypatch):
        _arm(monkeypatch)
        self._reg()

        def boom(*a):
            raise OSError("network down")
        monkeypatch.setattr(apns, "_post", boom)
        assert ap.send_to_user("u1", "T", "B", category="catalysts")["failed"] == 1
        assert len(ap.list_devices("u1")) == 1

    def test_logs_never_carry_the_token(self, apple, caplog):
        self._reg()
        apple.answers[TOKEN] = (500, "InternalServerError")
        with caplog.at_level(logging.WARNING):
            ap.send_to_user("u1", "T", "B", category="catalysts")
        assert caplog.records and not any(TOKEN in r.getMessage() for r in caplog.records)


# ── dispatch (the app-only channel) ─────────────────────────────────────────────────────────────

class _Ex:
    def __init__(self):
        self.jobs = []

    def submit(self, fn, *a):
        self.jobs.append((fn, a))


class TestDispatch:
    def test_off_touches_nothing_and_starts_no_thread(self, monkeypatch):
        monkeypatch.setattr(ap, "_executor", None)
        monkeypatch.setattr(ap, "_conn", lambda: pytest.fail("flag off reached the database"))
        _arm(monkeypatch, enabled=False)
        assert ap.dispatch("u1", "T", "B") is False
        assert ap._executor is None

    def test_on_without_keys_is_inert(self, monkeypatch):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        monkeypatch.setattr(ap, "_executor", None)
        assert ap.dispatch("u1", "T", "B") is False and ap._executor is None

    def test_on_with_keys_queues(self, monkeypatch):
        _arm(monkeypatch)
        ex = _Ex()
        monkeypatch.setattr(ap, "_get_executor", lambda: ex)
        assert ap.dispatch("u1", "T", "B", category="calendar") is True
        assert ex.jobs and ex.jobs[0][1][5] == "calendar"

    def test_never_raises(self, monkeypatch):
        _arm(monkeypatch)

        def boom():
            raise RuntimeError("executor gone")
        monkeypatch.setattr(ap, "_get_executor", boom)
        assert ap.dispatch("u1", "T", "B") is False


# ── routes ──────────────────────────────────────────────────────────────────────────────────────

class TestRoutes:
    PAID = {"id": "u1", "role": "user", "plan": "pro", "email": "m@example.com"}

    @pytest.fixture
    def client(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from api.middleware.auth_middleware import get_current_user_with_plan
        from api.routers import app_push as router
        app = FastAPI()
        app.include_router(router.router)
        app.dependency_overrides[get_current_user_with_plan] = lambda: dict(self.PAID)
        return TestClient(app)

    def _body(self, **kw):
        b = {"token": TOKEN.upper(), "platform": "ios", "environment": "production", "bundle_id": BUNDLE,
             "app_version": "1.0.0"}
        b.update(kw)
        return b

    def test_off_is_404_before_identity(self):
        from fastapi.testclient import TestClient
        from api.main import app
        c = TestClient(app)
        assert c.get("/api/app/push/config").status_code == 404
        assert c.post("/api/app/push/register", json=self._body()).status_code == 404
        assert c.post("/api/app/push/unregister", json={"token": TOKEN}).status_code == 404
        assert c.get("/api/app/push/prefs").status_code == 404
        assert c.put("/api/app/push/prefs", json={}).status_code == 404
        assert c.post("/api/app/push/test").status_code == 404

    def test_available_is_always_200_and_true_only_when_config_would_be_200(self, client, monkeypatch):
        # QA pass 3 follow-up: the page asks /available (never a 404) before /config.
        assert client.get("/api/app/push/available").json() == {"available": False}      # dark
        assert client.get("/api/app/push/config").status_code == 404
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        assert client.get("/api/app/push/available").json() == {"available": True}
        android = {"User-Agent": "Mozilla/5.0 (Linux; Android 15) UCTApp/android/0.1.0"}
        assert client.get("/api/app/push/config", headers=android).status_code == 404  # no FCM sender
        assert client.get("/api/app/push/available", headers=android).json() == {"available": False}

    def test_available_is_false_for_a_free_member(self, monkeypatch):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from api.middleware.auth_middleware import get_current_user_with_plan
        from api.routers import app_push as router
        _arm(monkeypatch)
        app = FastAPI()
        app.include_router(router.router)
        app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "u2", "role": "user", "plan": "free"}
        r = TestClient(app).get("/api/app/push/available")
        assert r.status_code == 200 and r.json() == {"available": False}

    def test_on_but_signed_out_is_401(self, monkeypatch):
        from fastapi.testclient import TestClient
        from api.main import app
        _arm(monkeypatch)
        assert TestClient(app).get("/api/app/push/config").status_code == 401

    def test_free_member_is_402(self, monkeypatch):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from api.middleware.auth_middleware import get_current_user_with_plan
        from api.routers import app_push as router
        _arm(monkeypatch)
        app = FastAPI()
        app.include_router(router.router)
        app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": "u2", "role": "user", "plan": "free"}
        assert TestClient(app).get("/api/app/push/config").status_code == 402

    def test_register_unconfigured_is_503(self, client, monkeypatch):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        assert client.get("/api/app/push/config").json()["configured"] is False
        assert client.post("/api/app/push/register", json=self._body()).status_code == 503

    def test_register_is_owner_scoped_to_the_session(self, client, monkeypatch):
        _arm(monkeypatch)
        r = client.post("/api/app/push/register", json=self._body())
        assert r.status_code == 200, r.text
        assert len(ap.list_devices("u1")) == 1
        cfg = client.get("/api/app/push/config").json()
        assert cfg["configured"] is True and cfg["devices"][0]["platform"] == "ios"
        assert TOKEN not in json.dumps(cfg)
        assert client.post("/api/app/push/unregister", json={"token": TOKEN}).json() == {"removed": True}

    def test_register_takes_the_shells_get_token_object_verbatim(self, client, monkeypatch):
        _arm(monkeypatch)
        r = client.post("/api/app/push/register", json={"value": TOKEN.upper(), "platform": "ios",
                        "environment": "production", "bundleId": BUNDLE, "appVersion": "1.2.0"})
        assert r.status_code == 200, r.text
        assert ap.list_devices("u1")[0]["app_version"] == "1.2.0"

    def test_bad_register_is_400(self, client, monkeypatch):
        _arm(monkeypatch)
        assert client.post("/api/app/push/register", json=self._body(bundle_id="x.y.z")).status_code == 400
        assert client.post("/api/app/push/register", json=self._body(token="nothex")).status_code == 400

    def test_prefs_round_trip_and_400(self, client, monkeypatch):
        _arm(monkeypatch)
        r = client.put("/api/app/push/prefs", json={"categories": {"community": True},
                                                    "quiet_hours": {"enabled": True, "start": "23:00"}})
        assert r.status_code == 200, r.text
        got = client.get("/api/app/push/prefs").json()
        assert got["categories"]["community"] is True and got["quiet_hours"]["start"] == "23:00"
        assert {c["id"] for c in got["available"]} == set(ap.offered_categories())
        assert client.put("/api/app/push/prefs", json={"categories": {"nope": True}}).status_code == 400

    # Top-tier audit round 2, R-6 (App Store 2.3.1): a switch for a notification nothing sends is not offered. Lane P
    # wired the three that had no sender (api/services/push_senders.py), so every switch is offered now, and a sender's
    # kill switch takes its switch out again: the switch and the sender answer to one authority.
    LANE_P = {"morning_wire", "uct20", "community"}
    # Round 3, T-4: nothing sends these two yet, so their switches are hidden. Pinned by name: a new category without a
    # sender, or a sender shipping without deleting its flag here, fails `test_the_unsent_kinds_are_exactly_these`.
    NO_SENDER = {"account_security", "market_regime"}

    def _offered(self, client):
        return {c["id"] for c in client.get("/api/app/push/prefs").json()["available"]}

    def test_every_switch_has_a_sender_now(self, client, monkeypatch):
        _arm(monkeypatch)
        for k in ("MORNING_WIRE_PUSH_ENABLED", "UCT20_PUSH_ENABLED", "COMMUNITY_PUSH_ENABLED"):
            monkeypatch.delenv(k, raising=False)
        assert self._offered(client) == set(ap.CATEGORIES) - self.NO_SENDER
        assert {c["id"] for c in client.get("/api/app/push/config").json()["categories"]} >= self.LANE_P

    def test_a_senders_kill_switch_takes_its_switch_out_of_settings(self, client, monkeypatch):
        _arm(monkeypatch)
        monkeypatch.setenv("UCT20_PUSH_ENABLED", "0")
        offered = self._offered(client)
        assert "uct20" not in offered and {"morning_wire", "community"} <= offered
        assert "uct20" not in {c["id"] for c in client.get("/api/app/push/config").json()["categories"]}
        put = client.put("/api/app/push/prefs", json={"categories": {"catalysts": False}}).json()
        assert "uct20" not in {c["id"] for c in put["available"]}

    def test_a_category_flagged_without_a_sender_is_not_offered(self, client, monkeypatch):
        _arm(monkeypatch)
        monkeypatch.setitem(ap.CATEGORIES, "catalysts", {**ap.CATEGORIES["catalysts"], "has_sender": False})
        offered = self._offered(client)
        assert "catalysts" not in offered and "price_alerts" in offered

    def test_has_sender_reads_absent_as_true_and_unknown_as_false(self, monkeypatch):
        monkeypatch.delenv("MORNING_WIRE_PUSH_ENABLED", raising=False)
        assert ap.has_sender("price_alerts") is True
        assert ap.has_sender("morning_wire") is True
        assert ap.has_sender("nope") is False
        monkeypatch.setenv("MORNING_WIRE_PUSH_ENABLED", "off")
        assert ap.has_sender("morning_wire") is False

    def test_test_route_queues(self, client, monkeypatch):
        _arm(monkeypatch)
        ex = _Ex()
        monkeypatch.setattr(ap, "_get_executor", lambda: ex)
        assert client.post("/api/app/push/test").json() == {"queued": True}

    def test_the_unsent_kinds_are_exactly_these(self):
        assert {c for c, m in ap.CATEGORIES.items() if m.get("has_sender", True) is False} == self.NO_SENDER
        assert not any(ap.has_sender(c) for c in self.NO_SENDER)

    def test_the_unsent_kinds_are_hidden_on_every_list(self, client, monkeypatch):
        _arm(monkeypatch)
        assert not (self._offered(client) & self.NO_SENDER)
        assert not ({c["id"] for c in client.get("/api/app/push/config").json()["categories"]} & self.NO_SENDER)

    def test_a_choice_stored_before_the_switch_was_hidden_holds_nothing_back(self):
        # A member who turned "Account and security" off before T-4 can no longer see its switch, so their "Send a
        # test" (category account_security) must still arrive: a hidden kind reads as its default. Control: a kind
        # that IS offered keeps the member's off.
        ap.set_prefs("u_hidden", categories={"account_security": False, "market_regime": False, "catalysts": False})
        cats = ap.get_prefs("u_hidden")["categories"]
        assert cats["account_security"] is True and cats["market_regime"] is True
        assert cats["catalysts"] is False

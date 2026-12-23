"""Android push (FCM HTTP v1) for the UCT Android app: `api/services/fcm.py` and its use by
`app_push` / `push_fanout` / the /api/app/push routes. Everything runs on a generated RSA key and a
fake Google (token endpoint + FCM send endpoint): no Firebase project exists, and no request leaves
the box."""
from __future__ import annotations

import base64
import json
import logging

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from api.services import apns, app_push as ap, auth_db, fcm, push_fanout as pf, web_push as wp

FTOKEN = "fAk3_T0ken:APA91b" + "Xy-_9" * 28          # case-sensitive, ~157 chars, the FCM alphabet
FTOKEN2 = "gB4_T0ken:APA91b" + "Qz_-8" * 28
PACKAGE = "com.uctintelligence.app"
PROJECT = "uct-intelligence-test"
APNS_TOKEN = "a1" * 32
ANDROID_UA = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36 UCTApp/android/1.0.0"
IOS_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 UCTApp/ios/1.0.0"


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ap, "_ensured", set())
    monkeypatch.setattr(apns, "_inert_logged", False)
    monkeypatch.setattr(fcm, "_inert_logged", False)
    for k in ("APP_PUSH_ENABLED", "APNS_KEY_ID", "APNS_TEAM_ID", "APPLE_TEAM_ID", "APNS_PRIVATE_KEY",
              "APNS_TOPIC", "IOS_BUNDLE_ID", "APNS_ENV", "APP_PUSH_DEDUPE_DAYS", "FCM_SERVICE_ACCOUNT_JSON",
              "FCM_SERVICE_ACCOUNT_JSON_B64", "FCM_PROJECT_ID", "ANDROID_PACKAGE_NAME", "WEB_PUSH_ENABLED"):
        monkeypatch.delenv(k, raising=False)
    # nothing may reach the network: a test that forgets the fake fails loudly
    monkeypatch.setattr(fcm, "_get_client", lambda: pytest.fail("a test reached the real HTTP client"))
    fcm._reset_token_cache_for_tests()
    apns._reset_token_cache_for_tests()
    yield
    fcm._reset_token_cache_for_tests()
    apns._reset_token_cache_for_tests()


_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _sa(key=None, **over) -> dict:
    key = key or _KEY
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption()).decode()
    doc = {"type": "service_account", "project_id": PROJECT, "private_key_id": "kid123",
           "private_key": pem, "client_email": f"fcm-sender@{PROJECT}.iam.gserviceaccount.com",
           "token_uri": "https://evil.example/token"}
    doc.update(over)
    return doc


def _arm_fcm(monkeypatch, *, enabled=True, sa=None, project=PROJECT):
    if enabled:
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON", json.dumps(sa or _sa()))
    if project:
        monkeypatch.setenv("FCM_PROJECT_ID", project)


def _arm_apns(monkeypatch):
    from cryptography.hazmat.primitives.asymmetric import ec
    pem = ec.generate_private_key(ec.SECP256R1()).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
    monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
    monkeypatch.setenv("APNS_PRIVATE_KEY", pem)


def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class _Google:
    """Fake token endpoint + FCM v1. `answers[token]` = (status, error body) or a list of them."""
    def __init__(self):
        self.token_calls = []
        self.sends = []
        self.answers: dict = {}
        self.minted = 0

    def post_form(self, url, form):
        self.token_calls.append((url, dict(form)))
        self.minted += 1
        return 200, {"access_token": f"ya29.fake-{self.minted}", "expires_in": 3599, "token_type": "Bearer"}

    def post_json(self, url, doc, headers):
        self.sends.append((url, dict(headers), doc))
        a = self.answers.get(doc["message"]["token"], (200, None))
        return a.pop(0) if isinstance(a, list) else a


@pytest.fixture
def google(monkeypatch):
    g = _Google()
    monkeypatch.setattr(fcm, "_post_form", g.post_form)
    monkeypatch.setattr(fcm, "_post_json", g.post_json)
    return g


def _fcm_error(status_code, status, error_code=None, message="", field=None):
    details = []
    if error_code:
        details.append({"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": error_code})
    if field:
        details.append({"@type": "type.googleapis.com/google.rpc.BadRequest",
                        "fieldViolations": [{"field": field, "description": "bad"}]})
    return status_code, {"error": {"code": status_code, "message": message, "status": status, "details": details}}


# ── config ──────────────────────────────────────────────────────────────────────────────────────

class TestConfig:
    def test_default_inert(self):
        assert fcm.config() is None

    def test_one_log_line_per_process(self, caplog):
        with caplog.at_level(logging.WARNING):
            assert fcm.config() is None
            assert fcm.config() is None
        assert sum("FCM, Android) is INERT" in r.getMessage() for r in caplog.records) == 1

    def test_json_and_b64_and_escaped_newlines_all_load(self, monkeypatch):
        raw = json.dumps(_sa())
        monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON", raw)
        assert fcm.config()["project_id"] == PROJECT
        monkeypatch.delenv("FCM_SERVICE_ACCOUNT_JSON")
        monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON_B64", base64.b64encode(raw.encode()).decode())
        assert fcm.config()["client_email"].startswith("fcm-sender@")
        sa = _sa()
        sa["private_key"] = sa["private_key"].replace("\n", "\\n")
        monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON_B64", base64.b64encode(json.dumps(sa).encode()).decode())
        assert fcm.config() is not None

    def test_project_id_env_wins_and_falls_back_to_the_key_file(self, monkeypatch):
        monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON", json.dumps(_sa()))
        assert fcm.config()["project_id"] == PROJECT
        monkeypatch.setenv("FCM_PROJECT_ID", "other-project-1")
        assert fcm.config()["project_id"] == "other-project-1"
        monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON", json.dumps(_sa(project_id="")))
        monkeypatch.delenv("FCM_PROJECT_ID")
        assert fcm.config() is None

    @pytest.mark.parametrize("bad", [
        "not json", json.dumps({"type": "authorized_user"}), json.dumps(_sa(client_email="nope")),
        json.dumps(_sa(private_key="-----BEGIN PRIVATE KEY-----\ngarbage\n-----END PRIVATE KEY-----\n")),
    ])
    def test_unusable_service_accounts_stay_inert(self, monkeypatch, bad):
        monkeypatch.setenv("FCM_SERVICE_ACCOUNT_JSON", bad)
        monkeypatch.setenv("FCM_PROJECT_ID", PROJECT)
        assert fcm.config() is None

    def test_a_non_rsa_key_is_refused(self, monkeypatch):
        from cryptography.hazmat.primitives.asymmetric import ec
        pem = ec.generate_private_key(ec.SECP256R1()).private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
        _arm_fcm(monkeypatch, sa=_sa(private_key=pem))
        assert fcm.config() is None

    def test_package_defaults_and_follows_the_assetlinks_knob(self, monkeypatch):
        _arm_fcm(monkeypatch)
        assert fcm.config()["package"] == PACKAGE
        monkeypatch.setenv("ANDROID_PACKAGE_NAME", "com.uctintelligence.beta")
        assert fcm.config()["package"] == "com.uctintelligence.beta"
        monkeypatch.setenv("ANDROID_PACKAGE_NAME", "not a package")
        assert fcm.config()["package"] == PACKAGE


# ── access token ────────────────────────────────────────────────────────────────────────────────

class TestAccessToken:
    def test_assertion_is_an_rs256_jwt_google_accepts(self, monkeypatch):
        _arm_fcm(monkeypatch)
        cfg = fcm.config()
        jwt = fcm.assertion_jwt(cfg, now=1_700_000_000)
        h, c, sig = jwt.split(".")
        assert json.loads(_b64d(h)) == {"alg": "RS256", "typ": "JWT", "kid": "kid123"}
        claims = json.loads(_b64d(c))
        assert claims == {"iss": cfg["client_email"], "scope": "https://www.googleapis.com/auth/firebase.messaging",
                          "aud": "https://oauth2.googleapis.com/token", "iat": 1_700_000_000, "exp": 1_700_003_600}
        _KEY.public_key().verify(_b64d(sig), f"{h}.{c}".encode(), padding.PKCS1v15(), hashes.SHA256())

    def test_the_token_endpoint_is_pinned_not_read_from_the_json(self, monkeypatch, google):
        _arm_fcm(monkeypatch)
        fcm.access_token(fcm.config(), now=1000)
        url, form = google.token_calls[0]
        assert url == "https://oauth2.googleapis.com/token"
        assert form["grant_type"] == "urn:ietf:params:oauth:grant-type:jwt-bearer"

    def test_cached_until_five_minutes_before_expiry(self, monkeypatch, google):
        _arm_fcm(monkeypatch)
        cfg = fcm.config()
        a = fcm.access_token(cfg, now=1000)
        assert fcm.access_token(cfg, now=1000 + 3599 - 301) == a
        assert fcm.access_token(cfg, now=1000 + 3599 - 299) != a
        assert google.minted == 2

    def test_force_and_key_change_remint(self, monkeypatch, google):
        _arm_fcm(monkeypatch)
        a = fcm.access_token(fcm.config(), now=1000)
        assert fcm.access_token(fcm.config(), force=True, now=1001) != a
        other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        _arm_fcm(monkeypatch, sa=_sa(other))
        b = fcm.access_token(fcm.config(), now=1002)
        assert google.minted == 3 and b == "ya29.fake-3"

    def test_a_refusal_raises_without_the_key(self, monkeypatch):
        _arm_fcm(monkeypatch)
        monkeypatch.setattr(fcm, "_post_form", lambda url, form: (400, {"error": "invalid_grant"}))
        with pytest.raises(fcm.FcmAuthError) as e:
            fcm.access_token(fcm.config(), now=1000)
        assert "invalid_grant" in str(e.value) and "PRIVATE KEY" not in str(e.value)


# ── message ─────────────────────────────────────────────────────────────────────────────────────

class TestMessage:
    def test_shape_the_android_shell_routes_from(self):
        m = fcm.build_message(FTOKEN, "AAPL 200", "crossed", url="/charts/AAPL", category="price_alerts",
                              tag="price-1", ttl_seconds=900, high_priority=True)
        assert m["token"] == FTOKEN
        assert m["notification"] == {"title": "AAPL 200", "body": "crossed"}
        # FCM data values must all be strings; the facade routes from data.url on Android
        assert all(isinstance(v, str) for v in m["data"].values())
        assert m["data"]["url"] == "/charts/AAPL" and m["data"]["kind"] == "price_alerts"
        assert json.loads(m["data"]["uct"]) == {"v": 1, "kind": "price_alerts", "url": "/charts/AAPL"}
        a = m["android"]
        assert a["priority"] == "HIGH" and a["ttl"] == "900s" and a["collapse_key"] == "price-1"
        assert a["notification"] == {"channel_id": "price_alerts", "tag": "price-1"}

    def test_every_category_is_its_own_channel(self):
        for cat in ap.CATEGORIES:
            assert fcm.build_message(FTOKEN, "T", "B", category=cat)["android"]["notification"]["channel_id"] == cat

    @pytest.mark.parametrize("bad", ["https://evil.example/x", "//evil.example", "javascript:alert(1)", None])
    def test_url_is_same_origin_only(self, bad):
        assert fcm.build_message(FTOKEN, "T", "B", url=bad)["data"]["url"] == "/"

    def test_no_tag_no_collapse(self):
        m = fcm.build_message(FTOKEN, "T", "B", high_priority=False)
        assert "collapse_key" not in m["android"] and "tag" not in m["android"]["notification"]
        assert m["android"]["priority"] == "NORMAL"

    def test_oversized_is_truncated_not_refused(self):
        m = fcm.build_message(FTOKEN, "T", "x" * 20000)
        assert len(json.dumps(m).encode()) - len(FTOKEN) <= fcm.MAX_PAYLOAD_BYTES


# ── registration ────────────────────────────────────────────────────────────────────────────────

class TestRegister:
    def _reg(self, **kw):
        a = {"platform": "android", "environment": "production", "bundle_id": PACKAGE}
        a.update(kw)
        return ap.register("u1", kw.pop("token", FTOKEN), **{k: v for k, v in a.items() if k != "token"})

    def test_refused_exactly_as_before_while_fcm_is_unset(self):
        with pytest.raises(ValueError, match="Android push is not available yet"):
            self._reg()
        assert ap.list_devices("u1") == []

    def test_registered_case_preserved_when_configured(self, monkeypatch):
        _arm_fcm(monkeypatch)
        assert self._reg()["registered"] is True
        (row,) = ap.list_devices("u1")
        assert row["platform"] == "android" and row["token"] == FTOKEN   # NOT lowercased
        assert row["environment"] == "production" and row["bundle_id"] == PACKAGE

    @pytest.mark.parametrize("bad", ["short", "has space " * 10, "a1" * 32 + "!", "x" * 5000])
    def test_malformed_tokens_are_refused(self, monkeypatch, bad):
        _arm_fcm(monkeypatch)
        with pytest.raises(ValueError):
            self._reg(token=bad)

    def test_wrong_package_or_environment_is_refused(self, monkeypatch):
        _arm_fcm(monkeypatch)
        with pytest.raises(ValueError, match="not the one"):
            self._reg(bundle_id="com.example.other")
        with pytest.raises(ValueError, match="environment"):
            self._reg(environment="sandbox")

    def test_unregister_finds_a_case_sensitive_token(self, monkeypatch):
        _arm_fcm(monkeypatch)
        self._reg()
        assert ap.unregister("u1", FTOKEN.lower()) is False      # another token, not this one
        assert ap.unregister("u1", FTOKEN) is True
        assert ap.list_devices("u1") == []

    def test_ios_unregister_still_matches_uppercase_hex(self, monkeypatch):
        _arm_apns(monkeypatch)
        ap.register("u1", APNS_TOKEN.upper(), platform="ios", bundle_id=PACKAGE)
        assert ap.unregister("u1", APNS_TOKEN.upper()) is True


# ── sending ─────────────────────────────────────────────────────────────────────────────────────

class TestSend:
    @pytest.fixture
    def armed(self, monkeypatch, google):
        _arm_fcm(monkeypatch)
        ap.register("u1", FTOKEN, platform="android", bundle_id=PACKAGE)
        return google

    def test_sends_through_fcm_v1_with_a_bearer(self, armed):
        out = ap.send_to_user("u1", "AAPL 200", "crossed", url="/research/AAPL", tag="price-1",
                              category="price_alerts")
        assert out == {"sent": 1, "pruned": 0, "failed": 0, "skipped": None}
        url, h, doc = armed.sends[0]
        assert url == f"https://fcm.googleapis.com/v1/projects/{PROJECT}/messages:send"
        assert h["authorization"] == "Bearer ya29.fake-1"
        assert doc["message"]["token"] == FTOKEN and doc["message"]["android"]["ttl"] == "900s"
        assert ap.list_devices("u1")[0]["last_status"] == 200

    def test_low_priority_categories_are_normal(self, armed):
        ap.set_prefs("u1", categories={"community": True})
        ap.send_to_user("u1", "T", "B", category="community")
        assert armed.sends[0][2]["message"]["android"]["priority"] == "NORMAL"

    def test_one_access_token_for_many_sends(self, armed):
        for _ in range(3):
            ap.send_to_user("u1", "T", "B", category="catalysts")
        assert armed.minted == 1 and len(armed.sends) == 3

    @pytest.mark.parametrize("answer,pruned", [
        (_fcm_error(404, "NOT_FOUND", "UNREGISTERED"), True),
        (_fcm_error(403, "PERMISSION_DENIED", "SENDER_ID_MISMATCH"), True),
        (_fcm_error(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT",
                    "The registration token is not a valid FCM registration token"), True),
        (_fcm_error(400, "INVALID_ARGUMENT", None, "Invalid value", field="message.token"), True),
        # a payload problem of OURS must never prune every Android member at once
        (_fcm_error(400, "INVALID_ARGUMENT", "INVALID_ARGUMENT", "Invalid JSON payload received."), False),
        (_fcm_error(429, "RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED"), False),
        (_fcm_error(503, "UNAVAILABLE", "UNAVAILABLE"), False),
        ((500, None), False),
    ])
    def test_pruning_by_fcms_answer(self, armed, answer, pruned):
        armed.answers[FTOKEN] = answer
        out = ap.send_to_user("u1", "T", "B", category="catalysts")
        rows = ap.list_devices("u1")
        if pruned:
            assert out["pruned"] == 1 and rows == []
        else:
            assert out["failed"] == 1 and rows[0]["last_status"] == answer[0]

    def test_a_401_remints_once(self, armed):
        armed.answers[FTOKEN] = [_fcm_error(401, "UNAUTHENTICATED"), (200, None)]
        assert ap.send_to_user("u1", "T", "B", category="catalysts")["sent"] == 1
        assert armed.minted == 2
        assert [s[1]["authorization"] for s in armed.sends] == ["Bearer ya29.fake-1", "Bearer ya29.fake-2"]

    def test_quiet_hours_and_category_off_apply_to_android_too(self, armed):
        ap.set_prefs("u1", categories={"catalysts": False})
        assert ap.send_to_user("u1", "T", "B", category="catalysts")["skipped"] == "category_off"
        assert armed.sends == []

    def test_a_token_endpoint_failure_is_counted_never_raised(self, monkeypatch, armed):
        monkeypatch.setattr(fcm, "_post_form", lambda url, form: (500, None))
        assert ap.send_to_user("u1", "T", "B", category="catalysts")["failed"] == 1
        assert len(ap.list_devices("u1")) == 1

    def test_android_rows_wait_while_fcm_is_unset_even_when_apns_sends(self, monkeypatch, armed):
        _arm_apns(monkeypatch)
        apple = []
        monkeypatch.setattr(apns, "_post", lambda url, body, headers: apple.append(url) or (200, None))
        ap.register("u1", APNS_TOKEN, platform="ios", bundle_id=PACKAGE)
        monkeypatch.delenv("FCM_SERVICE_ACCOUNT_JSON")
        out = ap.send_to_user("u1", "T", "B", category="catalysts")
        assert out["sent"] == 1 and apple and armed.sends == []
        assert len(ap.list_devices("u1")) == 2                     # the Android row is kept

    def test_both_platforms_in_one_send(self, monkeypatch, armed):
        _arm_apns(monkeypatch)
        apple = []
        monkeypatch.setattr(apns, "_post", lambda url, body, headers: apple.append(url) or (200, None))
        ap.register("u1", APNS_TOKEN, platform="ios", bundle_id=PACKAGE)
        assert ap.send_to_user("u1", "T", "B", category="catalysts")["sent"] == 2
        assert len(apple) == 1 and len(armed.sends) == 1

    def test_a_row_for_another_package_is_never_sent(self, monkeypatch, armed):
        monkeypatch.setenv("ANDROID_PACKAGE_NAME", "com.uctintelligence.beta")   # the server now sends for another app
        out = ap.send_to_user("u1", "T", "B", category="catalysts")
        assert armed.sends == [] and out["sent"] == 0
        assert len(ap.list_devices("u1")) == 1                     # kept, not pruned

    def test_logs_never_carry_the_token(self, armed, caplog):
        armed.answers[FTOKEN] = (500, None)
        with caplog.at_level(logging.WARNING):
            ap.send_to_user("u1", "T", "B", category="catalysts")
        assert caplog.records and not any(FTOKEN in r.getMessage() for r in caplog.records)


# ── dispatch / fan-out ──────────────────────────────────────────────────────────────────────────

class _Sync:
    def __init__(self):
        self.results = []

    def submit(self, fn, *a):
        self.results.append(fn(*a))


class TestDispatch:
    def test_fcm_alone_arms_the_app_channel(self, monkeypatch, google):
        _arm_fcm(monkeypatch)
        ap.register("u1", FTOKEN, platform="android", bundle_id=PACKAGE)
        s = _Sync()
        monkeypatch.setattr(ap, "_get_executor", lambda: s)
        assert ap.dispatch("u1", "T", "B", category="calendar") is True
        assert len(google.sends) == 1

    def test_flag_off_with_fcm_keys_set_touches_nothing(self, monkeypatch):
        _arm_fcm(monkeypatch, enabled=False)
        monkeypatch.setattr(ap, "_get_executor", lambda: pytest.fail("flag off queued an app job"))
        assert ap.dispatch("u1", "T", "B") is False
        seen = []
        monkeypatch.setattr(wp, "dispatch", lambda uid, t, b, url=None, tag=None, category=None: seen.append(uid) or True)
        assert pf.dispatch("u1", "T", "B") is True and seen == ["u1"]

    def test_fanout_sends_android_and_keeps_web_push(self, monkeypatch, google):
        _arm_fcm(monkeypatch)
        ap.register("u1", FTOKEN, platform="android", bundle_id=PACKAGE)
        s = _Sync()
        monkeypatch.setattr(ap, "_get_executor", lambda: s)
        assert pf.dispatch("u1", "T", "B", category="catalysts") is True
        assert s.results[0]["app"]["sent"] == 1
        # an Android app is not an iPhone: Apple web push is never deduped for it
        assert s.results[0]["deduped"] is False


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
        b = {"value": FTOKEN, "platform": "android", "environment": "production", "bundleId": PACKAGE,
             "appVersion": "1.0.0"}
        b.update(kw)
        return b

    def test_android_shell_is_told_not_to_ask_until_fcm_exists(self, monkeypatch, client):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        _arm_apns(monkeypatch)
        assert client.get("/api/app/push/config", headers={"user-agent": ANDROID_UA}).status_code == 404
        r = client.get("/api/app/push/config", headers={"user-agent": IOS_UA})
        assert r.status_code == 200 and r.json()["configured"] is True
        assert r.json()["platforms"] == {"ios": True, "android": False}

    def test_android_config_answers_for_fcm(self, monkeypatch, client):
        _arm_fcm(monkeypatch)
        r = client.get("/api/app/push/config", headers={"user-agent": ANDROID_UA})
        assert r.status_code == 200 and r.json()["configured"] is True
        r = client.get("/api/app/push/config", headers={"user-agent": IOS_UA})
        assert r.json()["configured"] is False and r.json()["platforms"]["android"] is True

    def test_register_refused_while_unset_then_accepted(self, monkeypatch, client):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        r = client.post("/api/app/push/register", json=self._body())
        assert r.status_code == 400 and r.json()["detail"] == "Android push is not available yet"
        _arm_fcm(monkeypatch)
        r = client.post("/api/app/push/register", json=self._body())
        assert r.status_code == 200, r.text
        assert client.post("/api/app/push/unregister", json={"token": FTOKEN}).json() == {"removed": True}

    def test_ios_without_apns_is_still_503(self, monkeypatch, client):
        _arm_fcm(monkeypatch)
        r = client.post("/api/app/push/register",
                        json={"token": APNS_TOKEN, "platform": "ios", "bundle_id": PACKAGE})
        assert r.status_code == 503

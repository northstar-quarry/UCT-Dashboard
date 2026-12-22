"""Server half of the phone-app billing gate: the knobs, the auth payload, and the checkout/portal refusal."""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user
from api.routers import auth as auth_router
from api.services import billing_mode

IOS_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 UCTApp/ios/1.0.0"
ANDROID_UA = "Mozilla/5.0 (Linux; Android 15) UCTApp/android/1.0.0"
BROWSER_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"
DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0) UCTApp/desktop/1.4.0"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("APP_BILLING_MODE_IOS", raising=False)
    monkeypatch.delenv("APP_BILLING_MODE_ANDROID", raising=False)
    monkeypatch.setattr(auth_router, "coming_soon_mode", lambda: False)
    monkeypatch.setattr(auth_router, "create_checkout_session", lambda **kw: "https://checkout.example/session")
    monkeypatch.setattr(auth_router, "create_portal_session", lambda **kw: "https://portal.example/session")
    from api.services import stripe_service
    monkeypatch.setattr(stripe_service, "is_trial_eligible", lambda uid: False)
    app = FastAPI()
    app.include_router(auth_router.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1", "email": "m@example.test", "role": "member"}
    return TestClient(app)


def _post(client, path, ua):
    return client.post(path, headers={"user-agent": ua}, json={})


@pytest.mark.parametrize("path", ["/api/auth/checkout", "/api/auth/portal"])
def test_the_ios_app_is_refused_by_default(client, path):
    r = _post(client, path, IOS_UA)
    assert r.status_code == 403 and r.json()["detail"] == billing_mode.REFUSAL


@pytest.mark.parametrize("path", ["/api/auth/checkout", "/api/auth/portal"])
@pytest.mark.parametrize("ua", [BROWSER_UA, DESKTOP_UA])
def test_browsers_and_the_desktop_app_are_unchanged(client, path, ua):
    assert _post(client, path, ua).status_code == 200


def test_android_is_refused_and_web_mode_opens_the_checkout(client, monkeypatch):
    assert _post(client, "/api/auth/checkout", ANDROID_UA).status_code == 403
    monkeypatch.setenv("APP_BILLING_MODE_IOS", "web")
    assert _post(client, "/api/auth/checkout", IOS_UA).status_code == 200
    for mode in ("linkout", "iap", "none"):                     # only `web` opens Stripe from inside the app
        monkeypatch.setenv("APP_BILLING_MODE_IOS", mode)
        assert _post(client, "/api/auth/checkout", IOS_UA).status_code == 403, mode


@pytest.mark.parametrize("raw, mode", [(None, "none"), ("", "none"), ("WEB", "web"), (" iap ", "iap"),
                                       ("linkout", "linkout"), ("free", "none"), ("1", "none")])
def test_knob_values_are_validated_and_fail_closed(monkeypatch, raw, mode):
    if raw is None:
        monkeypatch.delenv("APP_BILLING_MODE_IOS", raising=False)
    else:
        monkeypatch.setenv("APP_BILLING_MODE_IOS", raw)
    assert billing_mode.app_mode("ios") == mode
    assert billing_mode.app_mode("browser") == "web" and billing_mode.app_mode("desktop") == "web"


def test_the_auth_payload_carries_the_app_modes(monkeypatch):
    monkeypatch.setenv("APP_BILLING_MODE_ANDROID", "iap")
    monkeypatch.delenv("APP_BILLING_MODE_IOS", raising=False)
    payload = auth_router._access_payload({"id": "u1", "role": "member", "created_at": None}, "pro")
    assert payload["billing"]["app_modes"] == {"ios": "none", "android": "iap"}
    assert "annual_available" in payload["billing"]


def test_the_payload_never_raises_when_the_gate_breaks(monkeypatch):
    def boom():
        raise RuntimeError("x")
    monkeypatch.setattr(billing_mode, "app_modes", boom)
    assert auth_router._billing_app_modes() == {"ios": "none", "android": "none"}

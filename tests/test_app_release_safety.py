"""Rails for the iOS app lane E server pieces (2026-12): the minimum app version knob, the weekly
three-client scorecard, the App Review demo-account check, and the dark Sentry forwarder."""
from __future__ import annotations

import json
import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import app_config, app_review_check, client_errors, client_scorecard, sentry_forward

ET = ZoneInfo("America/New_York")


# ── minimum app version ──────────────────────────────────────────────────────────────────────

def test_min_version_is_read_per_request_and_a_typo_never_blocks(monkeypatch):
    monkeypatch.delenv("APP_MIN_VERSION_IOS", raising=False)
    assert app_config.min_version("ios") is None
    assert app_config.update_required("ios", "0.0.1") is False
    monkeypatch.setenv("APP_MIN_VERSION_IOS", "1.2.0")
    assert app_config.update_required("ios", "1.1.9") is True
    assert app_config.update_required("ios", "1.10.0") is False      # numeric, not text
    assert app_config.update_required("ios", "garbage") is False      # unreadable shell version
    monkeypatch.setenv("APP_MIN_VERSION_IOS", "one.two")              # a typo in Railway
    assert app_config.min_version("ios") is None
    assert app_config.update_required("ios", "0.0.1") is False
    assert app_config.min_version("windows") is None


def test_store_url_accepts_https_only(monkeypatch):
    monkeypatch.setenv("APP_STORE_URL_IOS", "javascript:alert(1)")
    assert app_config.store_url("ios") == app_config.DEFAULT_STORE_URL["ios"]
    monkeypatch.setenv("APP_STORE_URL_IOS", "https://apps.apple.com/us/app/id1")
    assert app_config.store_url("ios") == "https://apps.apple.com/us/app/id1"


def test_the_config_door_is_anonymous_and_carries_no_member_data(monkeypatch):
    from api.routers import app_config as router
    monkeypatch.setenv("APP_MIN_VERSION_ANDROID", "2.0.0")
    monkeypatch.delenv("APP_PUSH_ENABLED", raising=False)
    monkeypatch.delenv("APP_DEVICE_LOGIN_ENABLED", raising=False)
    app = FastAPI()
    app.include_router(router.router)
    r = TestClient(app).get("/api/app/config")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"min_version", "store_url", "features"}
    assert body["features"] == {"push": False, "device_login": False}   # both flags unset = off
    assert body["min_version"] == {"ios": app_config.min_version("ios"), "android": "2.0.0",
                                   "desktop": app_config.min_version("desktop")}


def test_the_desktop_app_has_its_own_floor_and_installer_page(monkeypatch):
    # the desktop shell (uct-desktop checkMinShell) and the page (PhoneAppUpdate) read min_version.desktop
    monkeypatch.delenv("APP_MIN_VERSION_DESKTOP", raising=False)
    monkeypatch.delenv("APP_STORE_URL_DESKTOP", raising=False)
    monkeypatch.setenv("APP_MIN_VERSION_IOS", "9.0.0")               # another platform's floor never leaks
    assert app_config.min_version("desktop") is None
    assert app_config.update_required("desktop", "0.1.0") is False
    monkeypatch.setenv("APP_MIN_VERSION_DESKTOP", "0.1.22")
    assert app_config.min_version("desktop") == "0.1.22"
    assert app_config.update_required("desktop", "0.1.21") is True
    assert app_config.update_required("desktop", "0.1.22") is False
    monkeypatch.setenv("APP_MIN_VERSION_DESKTOP", "latest")           # a typo never blocks
    assert app_config.min_version("desktop") is None
    assert app_config.store_url("desktop").startswith("https://github.com/") and "uct-desktop-releases" in app_config.store_url("desktop")
    monkeypatch.setenv("APP_STORE_URL_DESKTOP", "http://example.com/x.exe")   # https only
    assert app_config.store_url("desktop") == app_config.DEFAULT_STORE_URL["desktop"]
    cfg = app_config.public_config()
    assert set(cfg["min_version"]) == set(cfg["store_url"]) == {"ios", "android", "desktop"}


def test_me_carries_the_app_block():
    import inspect
    from api.routers import auth
    assert '"app": app_config.public_config()' in inspect.getsource(auth.me)


def test_the_config_door_is_mounted():
    import pathlib
    main = (pathlib.Path(__file__).resolve().parents[1] / "api" / "main.py").read_text(encoding="utf-8")
    assert "app.include_router(app_config_router.router)" in main


# ── client classification and the scorecard ─────────────────────────────────────────────────

@pytest.mark.parametrize("ua,client", [
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 UCTApp/ios", "ios"),
    ("Mozilla/5.0 (Linux; Android 15) Chrome/131 Mobile Safari/537.36 UCTApp/android", "android"),
    ("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 uct-desktop/1.4.0 Chrome/138 Electron/37.2.0 Safari/537.36", "desktop"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Version/18.2 Mobile Safari/604.1", "browser"),
    (None, "browser"),
])
def test_client_of_user_agent(ua, client):
    assert client_errors.client_of_user_agent(ua) == client


@pytest.fixture
def stores(tmp_path, monkeypatch):
    monkeypatch.setenv("PERF_BEACON_DB_PATH", str(tmp_path / "perf.db"))
    monkeypatch.setenv("CLIENT_ERRORS_DB_PATH", str(tmp_path / "errors.db"))
    monkeypatch.setenv("DESKTOP_EVENTS_DB_PATH", str(tmp_path / "events.db"))
    return tmp_path


def test_the_scorecard_splits_errors_and_app_health_by_client(stores):
    now = time.time()
    conn = client_errors._connect()
    for ua in ("x UCTApp/ios", "x UCTApp/ios", "x Electron/37", "Safari"):
        conn.execute("INSERT INTO client_errors (created_at, rate_key, kind, user_agent) VALUES (?, 'k', 'error', ?)",
                     (now - 60, ua))
    conn.commit()
    conn.close()
    from api.services import desktop_events
    conn = desktop_events._connect()
    for ev in ("launch_ok", "renderer_crash", "load_failed"):
        conn.execute("INSERT INTO desktop_events (created_at, event, shell_version, os, install_hash, rate_key)"
                     " VALUES (?, ?, '1.0.0', 'win32', 'abc', 'k')", (now - 60, ev))
    conn.commit()
    conn.close()
    card = client_scorecard.build(7, now)
    assert card["errors"]["ios"]["errors"] == 2
    assert card["errors"]["desktop"]["errors"] == 1 and card["errors"]["browser"]["errors"] == 1
    assert card["app_health"]["desktop"] == {"launches": 1, "load_failed": 1, "crashes": 1, "signin_failed": 0,
                                             "installs": 1}
    text = client_scorecard.text(card)
    assert "ios 2" in text and "desktop app: 1 launches" in text
    assert "wrong passwords are not recorded" in text or card["totp_failures"] is None


def test_the_scorecard_posts_once_a_week_on_monday_morning_only_when_on(stores, monkeypatch):
    posts = []
    monday_9 = datetime(2026, 12, 21, 9, 0, tzinfo=ET).timestamp()
    monday_7 = datetime(2026, 12, 21, 7, 0, tzinfo=ET).timestamp()
    tuesday = datetime(2026, 12, 22, 9, 0, tzinfo=ET).timestamp()
    monkeypatch.delenv(client_scorecard.FLAG, raising=False)
    assert client_scorecard.weekly_tick(now=monday_9, post=posts.append) is False   # dark
    monkeypatch.setenv(client_scorecard.FLAG, "1")
    assert client_scorecard.weekly_tick(now=monday_7, post=posts.append) is False   # before 08:00
    assert client_scorecard.weekly_tick(now=tuesday, post=posts.append) is False
    assert client_scorecard.weekly_tick(now=monday_9, post=posts.append) is True
    assert client_scorecard.weekly_tick(now=monday_9 + 3600, post=posts.append) is False  # claimed
    assert len(posts) == 1 and posts[0].startswith("Weekly client scorecard")


# ── the App Review demo account ─────────────────────────────────────────────────────────────

GOOD_ME = {"user": {"role": "member", "email_verified": True}, "plan": "pro", "paid_equiv": True}


def test_evaluate_names_each_failure():
    ok = app_review_check.evaluate(GOOD_ME, {}, [{"id": 1}], {"notes": [{"id": "n"}]}, "appreview@uctintelligence.internal")
    assert all(v[0] for v in ok.values())
    bad = app_review_check.evaluate(
        {"user": {"role": "admin", "email_verified": False}, "plan": "free", "paid_equiv": False},
        {"joystick_hub": json.dumps({"enabled": True})}, [], {"notes": []}, "appreview@uctintelligence.com")
    assert {k for k, v in bad.items() if not v[0]} == {"paid", "verified", "not_admin", "joystick_off", "has_data",
                                                       "guard_exempt"}


class _Resp:
    def __init__(self, status, body, headers=None):
        self.status_code, self._body = status, body
        self.headers = {"content-type": "application/json", **(headers or {})}

    def json(self):
        return self._body


class _Client:
    def __init__(self, routes):
        self.routes, self.calls = routes, []

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def post(self, path, **kw):
        self.calls.append(("POST", path))
        return self.routes.get(("POST", path), _Resp(200, {}))

    def get(self, path, **kw):
        self.calls.append(("GET", path))
        return self.routes[("GET", path)]


def _routes(over=None):
    r = {("POST", "/api/auth/login"): _Resp(200, {"user": {}}),
         ("GET", "/api/auth/me"): _Resp(200, GOOD_ME),
         ("GET", "/api/auth/preferences"): _Resp(200, {}),
         ("GET", "/api/watchlists"): _Resp(200, [{"id": 1}]),
         ("GET", "/api/j2/notes"): _Resp(200, {"notes": [{"id": "n"}]})}
    r.update(over or {})
    return r


def test_run_check_signs_in_reads_and_always_signs_out(monkeypatch):
    monkeypatch.setenv("APP_REVIEW_EMAIL", "appreview@uctintelligence.internal")
    monkeypatch.setenv("APP_REVIEW_PASSWORD", "x")
    c = _Client(_routes())
    res = app_review_check.run_check(client_factory=lambda: c)
    assert res["ok"] and res["failed"] == []
    assert c.calls[-1] == ("POST", "/api/auth/logout")


def test_run_check_fails_on_a_2fa_challenge_and_on_missing_credentials(monkeypatch):
    monkeypatch.setenv("APP_REVIEW_EMAIL", "a@b.c")
    monkeypatch.setenv("APP_REVIEW_PASSWORD", "x")
    c = _Client(_routes({("POST", "/api/auth/login"): _Resp(200, {"requires_totp": True})}))
    res = app_review_check.run_check(client_factory=lambda: c)
    assert not res["ok"] and res["failed"] == ["sign_in"]
    monkeypatch.delenv("APP_REVIEW_PASSWORD")
    res = app_review_check.run_check()
    assert not res["ok"] and res["failed"] == ["sign_in"] and "not set" in res["checks"]["sign_in"][1]


def test_a_read_that_raises_after_sign_in_is_a_failure_not_a_pass(monkeypatch):
    monkeypatch.setenv("APP_REVIEW_EMAIL", "a@b.c")
    monkeypatch.setenv("APP_REVIEW_PASSWORD", "x")
    routes = _routes()
    del routes[("GET", "/api/j2/notes")]
    c = _Client(routes)
    res = app_review_check.run_check(client_factory=lambda: c)
    assert not res["ok"]
    assert ("POST", "/api/auth/logout") in c.calls


def test_daily_tick_alerts_once_a_day_and_stops_after_a_pass(stores, monkeypatch):
    monkeypatch.setenv(app_review_check.FLAG, "1")
    posts, runs = [], []
    fail = {"ok": False, "failed": ["paid"], "checks": {"sign_in": (True, ""), "paid": (False, "plan=free")}}
    good = {"ok": True, "failed": [], "checks": {"sign_in": (True, "")}}
    t = datetime(2026, 12, 21, 7, 0, tzinfo=ET).timestamp()
    early = datetime(2026, 12, 21, 5, 0, tzinfo=ET).timestamp()
    assert app_review_check.daily_tick(now=early, post=posts.append, runner=lambda: runs.append(1) or fail) is None
    app_review_check.daily_tick(now=t, post=posts.append, runner=lambda: runs.append(1) or fail)
    app_review_check.daily_tick(now=t + 3600, post=posts.append, runner=lambda: runs.append(1) or fail)
    assert len(posts) == 1 and "paid: plan=free" in posts[0] and len(runs) == 2
    app_review_check.daily_tick(now=t + 7200, post=posts.append, runner=lambda: runs.append(1) or good)
    app_review_check.daily_tick(now=t + 10800, post=posts.append, runner=lambda: runs.append(1) or good)
    assert len(runs) == 3   # passed once: not run again that day


# ── Sentry forwarder ────────────────────────────────────────────────────────────────────────

# A synthetic DSN key, built at run time so no key-shaped literal sits in this public repo
# (gitleaks' generic-api-key rule flags a 32-hex literal next to a DSN, whatever it is).
_FAKE_KEY = "ab" * 16
_FAKE_DSN = "https://" + _FAKE_KEY + "@o1.ingest.sentry.io/42"


def test_sentry_is_off_unless_the_flag_and_a_valid_dsn_are_both_set(monkeypatch):
    monkeypatch.delenv(sentry_forward.FLAG, raising=False)
    monkeypatch.setenv(sentry_forward.DSN_KNOB, _FAKE_DSN)
    assert not sentry_forward.enabled()
    monkeypatch.setenv(sentry_forward.FLAG, "1")
    assert sentry_forward.enabled()
    monkeypatch.setenv(sentry_forward.DSN_KNOB, "not a dsn")
    assert not sentry_forward.enabled()
    assert sentry_forward.forward([{"kind": "error"}], client="ios") == 0


def test_sentry_dsn_parses_to_the_envelope_endpoint():
    url, key = sentry_forward.parse_dsn(_FAKE_DSN)
    assert url == "https://o1.ingest.sentry.io/api/42/envelope/" and key == _FAKE_KEY


def test_a_sentry_event_carries_only_the_scrubbed_row_and_no_identity():
    row = {"kind": "error", "name": "TypeError", "message": "{id} is not a function", "template": "jsc-x",
           "stack": "at f (assets/index-#.js:#:#)", "page": "/journal/:id", "user_id": "SECRET-ID",
           "rate_key": "SECRET-KEY"}
    ev = sentry_forward.build_event(row, "ios", 1.0)
    blob = json.dumps(ev)
    assert "SECRET" not in blob
    assert ev["user"] is None and ev["request"] is None
    assert ev["tags"]["client"] == "ios" and ev["tags"]["route"] == "/journal/:id"

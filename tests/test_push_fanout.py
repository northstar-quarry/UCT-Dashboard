"""iOS app PR-8: the one push door (`push_fanout.dispatch`): app first, then web push, and while a
member's iPhone runs the app their home-screen web push (*.push.apple.com) is skipped."""
from __future__ import annotations

import time

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from api.services import apns, app_push as ap, auth_db, push_fanout as pf, web_push as wp

TOKEN = "c3" * 32
BUNDLE = "com.uctintelligence.app"
FCM = "https://fcm.googleapis.com/fcm/send/abc"
APPLE = "https://web.push.apple.com/QWxhZGRpbjpvcGVu"
MOZ = "https://updates.push.services.mozilla.com/wpush/v2/x"


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ap, "_ensured", set())
    monkeypatch.setattr(wp, "_ensured", set())
    for k in ("APP_PUSH_ENABLED", "APNS_KEY_ID", "APNS_TEAM_ID", "APPLE_TEAM_ID", "APNS_PRIVATE_KEY",
              "APNS_TOPIC", "IOS_BUNDLE_ID", "APNS_ENV", "APP_PUSH_DEDUPE_DAYS",
              wp.ENABLED_ENV, wp.PUBLIC_KEY_ENV, wp.PRIVATE_KEY_ENV, wp.SUBJECT_ENV):
        monkeypatch.delenv(k, raising=False)
    apns._reset_token_cache_for_tests()
    yield


def _arm_app(monkeypatch, enabled=True):
    k = ec.generate_private_key(ec.SECP256R1())
    if enabled:
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
    monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
    monkeypatch.setenv("APNS_PRIVATE_KEY", k.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())


def _arm_web(monkeypatch):
    k = ec.generate_private_key(ec.SECP256R1())
    monkeypatch.setenv(wp.ENABLED_ENV, "1")
    monkeypatch.setenv(wp.PUBLIC_KEY_ENV, wp.b64u_encode(wp._public_raw(k)))
    monkeypatch.setenv(wp.PRIVATE_KEY_ENV, wp.b64u_encode(k.private_numbers().private_value.to_bytes(32, "big")))
    monkeypatch.setenv(wp.SUBJECT_ENV, "mailto:ops@example.com")


def _browser_sub(uid, ep):
    import os
    k = ec.generate_private_key(ec.SECP256R1())
    wp.subscribe(uid, ep, wp.b64u_encode(wp._public_raw(k)), wp.b64u_encode(os.urandom(16)))


@pytest.fixture
def wire(monkeypatch):
    """Both transports faked; returns (apple_calls, web_calls)."""
    apple, web = [], []
    monkeypatch.setattr(apns, "_post", lambda url, body, headers: apple.append(url) or (200, None))
    monkeypatch.setattr(wp, "_post", lambda ep, body, headers: web.append(ep) or 201)
    return apple, web


class _Sync:
    """Runs a submitted job at once, so a test reads its effect."""
    def __init__(self):
        self.results = []

    def submit(self, fn, *a):
        self.results.append(fn(*a))


class TestOff:
    def test_off_is_exactly_web_push_dispatch(self, monkeypatch):
        seen = []
        monkeypatch.setattr(wp, "dispatch", lambda uid, t, b, url=None, tag=None, category=None:
                            seen.append((uid, t, b, url, tag, category)) or True)
        monkeypatch.setattr(ap, "_conn", lambda: pytest.fail("flag off reached the app tables"))
        monkeypatch.setattr(ap, "_executor", None)
        assert pf.dispatch("u1", "T", "B", url="/x", tag="t", category="catalysts") is True
        # the same values, plus the kind: browser push answers to the member's switch for it (Lane E2)
        assert seen == [("u1", "T", "B", "/x", "t", "catalysts")]
        assert ap._executor is None

    def test_off_with_keys_set_still_never_touches_the_app_channel(self, monkeypatch):
        """Keys may be on Railway before the flag flips: the flag alone decides."""
        _arm_app(monkeypatch, enabled=False)
        seen = []
        monkeypatch.setattr(wp, "dispatch", lambda uid, t, b, url=None, tag=None, category=None: seen.append(uid) or True)
        monkeypatch.setattr(ap, "_get_executor", lambda: pytest.fail("flag off queued an app job"))
        assert pf.dispatch("u1", "T", "B") is True and seen == ["u1"]

    def test_on_but_apns_unconfigured_is_also_web_push_dispatch(self, monkeypatch):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        seen = []
        monkeypatch.setattr(wp, "dispatch", lambda uid, t, b, url=None, tag=None, category=None: seen.append(uid) or True)
        assert pf.dispatch("u1", "T", "B") is True and seen == ["u1"]

    def test_never_raises(self, monkeypatch):
        def boom(*a, **k):
            raise RuntimeError("x")
        monkeypatch.setattr(wp, "dispatch", boom)
        assert pf.dispatch("u1", "T", "B") is False


class TestArmed:
    @pytest.fixture
    def sync(self, monkeypatch):
        _arm_app(monkeypatch)
        _arm_web(monkeypatch)
        s = _Sync()
        monkeypatch.setattr(ap, "_get_executor", lambda: s)
        return s

    def test_member_with_the_app_gets_the_app_and_desktop_but_not_apple_web_push(self, sync, wire):
        apple, web = wire
        ap.register("u1", TOKEN, platform="ios", bundle_id=BUNDLE)
        for ep in (FCM, APPLE, MOZ):
            _browser_sub("u1", ep)
        assert pf.dispatch("u1", "T", "B", category="catalysts") is True
        assert apple == [f"https://api.push.apple.com/3/device/{TOKEN}"]
        assert sorted(web) == sorted([FCM, MOZ])
        assert sync.results[0]["deduped"] is True
        assert sorted(s["endpoint"] for s in wp.list_subscriptions("u1")) == sorted([FCM, APPLE, MOZ])  # kept

    def test_phones_false_reaches_browsers_only_and_never_that_iphone(self, sync, wire):
        """An alert about a post on X: the phone apps do not show it (app/src/lib/xPosts.js), so none is told of it."""
        apple, web = wire
        ap.register("u1", TOKEN, platform="ios", bundle_id=BUNDLE)
        for ep in (FCM, APPLE):
            _browser_sub("u1", ep)
        assert pf.dispatch("u1", "T", "B", category="scan_alerts", phones=False) is True
        assert apple == [] and web == [FCM] and sync.results[0]["app"] is None

    def test_member_without_the_app_behaves_exactly_as_before(self, sync, wire):
        apple, web = wire
        for ep in (FCM, APPLE):
            _browser_sub("u1", ep)
        pf.dispatch("u1", "T", "B", category="catalysts")
        assert apple == [] and sorted(web) == sorted([FCM, APPLE])
        assert sync.results[0]["deduped"] is False

    def test_a_stale_app_device_no_longer_silences_web_push(self, sync, wire, monkeypatch):
        apple, web = wire
        ap.register("u1", TOKEN, platform="ios", bundle_id=BUNDLE)
        with ap._conn() as c:
            c.execute("UPDATE app_push_devices SET last_registered_at=?", (int(time.time()) - 15 * 86400,))
        _browser_sub("u1", APPLE)
        pf.dispatch("u1", "T", "B", category="catalysts")
        assert web == [APPLE]

    def test_dedupe_days_zero_never_dedupes(self, sync, wire, monkeypatch):
        apple, web = wire
        monkeypatch.setenv("APP_PUSH_DEDUPE_DAYS", "0")
        ap.register("u1", TOKEN, platform="ios", bundle_id=BUNDLE)
        _browser_sub("u1", APPLE)
        pf.dispatch("u1", "T", "B", category="catalysts")
        assert web == [APPLE]

    def test_a_kind_switched_off_is_off_on_every_device(self, sync, wire):
        """One set of switches (Lane E2): a kind switched off, in the app or in Settings on the website, reaches
        neither the phone nor any browser (it once still reached desktop browsers: the switches were the phone's
        alone). Another kind still reaches both."""
        apple, web = wire
        ap.register("u1", TOKEN, platform="ios", bundle_id=BUNDLE)
        ap.set_prefs("u1", categories={"catalysts": False})
        _browser_sub("u1", APPLE)
        _browser_sub("u1", FCM)
        pf.dispatch("u1", "T", "B", category="catalysts")
        assert apple == [] and web == []
        pf.dispatch("u1", "T", "B", category="calendar")
        assert len(apple) == 1 and web == [FCM]

    def test_app_goes_before_web(self, sync, monkeypatch):
        order = []
        monkeypatch.setattr(ap, "send_to_user", lambda *a, **k: order.append("app") or {})
        monkeypatch.setattr(wp, "send_to_user", lambda *a, **k: order.append("web") or {})
        pf.dispatch("u1", "T", "B")
        assert order == ["app", "web"]

    def test_a_failing_app_leg_still_sends_web_push(self, sync, wire, monkeypatch):
        apple, web = wire

        def boom(*a, **k):
            raise RuntimeError("apns down")
        monkeypatch.setattr(ap, "send_to_user", boom)
        _browser_sub("u1", FCM)
        pf.dispatch("u1", "T", "B")
        assert web == [FCM]


class TestHelpers:
    @pytest.mark.parametrize("ep,expect", [(APPLE, True), ("https://api.push.apple.com/x", True),
                                           (FCM, False), (MOZ, False), ("https://push.apple.com.evil.example/x", False),
                                           ("not a url", False)])
    def test_is_apple_web_push(self, ep, expect):
        assert pf.is_apple_web_push(ep) is expect

    @pytest.mark.parametrize("source,cat", [("indicator_alert", "scan_alerts"), ("calendar_alert", "calendar"),
                                            ("catalyst_mustknow", "catalysts"), ("catalyst_digest", "catalysts"),
                                            ("awareness_engine", "awareness"), ("ai_briefing", "awareness"),
                                            ("indicator_alert_migration", "scan_alerts"), (None, "scan_alerts"),
                                            ("s7", "scan_alerts")])
    def test_category_for_source(self, source, cat):
        assert pf.category_for_source(source) == cat
        assert cat in ap.CATEGORIES


class TestCallSites:
    """The producers reach the door with the right category (and never web_push directly)."""

    def test_price_alert_and_payload_paths_pass_a_category(self, monkeypatch):
        from api.services import watchlist_alert_service as wls
        seen = []
        monkeypatch.setattr(pf, "dispatch", lambda *a, **k: seen.append(k.get("category")) or True)
        wls._push_channel("u1", "T", "B", "/x", tag="t", category="price_alerts")
        assert seen == ["price_alerts"]
        import inspect
        src = inspect.getsource(wls)
        assert "web_push.dispatch(" not in src
        assert src.count('category="price_alerts"') == 2
        assert "category=category_for_source(source)" in src

    def test_study_reminders_default_goes_through_the_door(self, monkeypatch):
        from datetime import datetime, timezone
        from api.services import study_jobs as sj
        seen = []
        monkeypatch.setattr(pf, "dispatch", lambda *a, **k: seen.append((a, k)) or True)
        monkeypatch.setattr(sj.study_store, "list_reminder_profiles",
                            lambda: [{"user_id": "u1", "reminder_time": "09:00", "reminder_tz": None}])
        monkeypatch.setattr(sj.study_store, "daily_session_finished", lambda uid, day: False)
        monkeypatch.setattr(sj.study_store, "claim_reminder", lambda uid, day: True)
        out = sj.run_reminders(datetime(2026, 10, 14, 14, 0, tzinfo=timezone.utc),
                               add_alert=lambda *a, **k: None)
        assert out["sent"] == 1
        assert seen == [(("u1", sj.REMINDER_TITLE, sj.REMINDER_BODY, sj.REMINDER_URL, sj.REMINDER_TAG),
                         {"category": "study_reminders"})]

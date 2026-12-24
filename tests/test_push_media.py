"""uct-ios lane RN: rich phone notifications. The signed chart URL (scope + expiry), the chart image, the words of a
price alert, the payload each platform gets, the fallback to words, and the icon badge that follows the bell.
No request leaves the box: APNs and FCM are fakes, the bars are made up."""
from __future__ import annotations

import base64
import json
import struct
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import apns, app_alert_actions, app_push as ap, auth_db, fcm, push_media as pm

ET = ZoneInfo("America/New_York")
TOKEN = "a1" * 32
BUNDLE = "com.uctintelligence.app"
NOW = 1_766_500_000  # a fixed clock
PRICE_ACTIONS = {"category": "UCT_ALERT", "chart": "/charts?sym=NVDA&alert=abc", "alert": "bell-1"}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ap, "_ensured", set())
    monkeypatch.setattr(apns, "_inert_logged", False)
    monkeypatch.setattr(ap, "unread_alert_count", lambda user_id: None)
    for k in ("APP_PUSH_ENABLED", "APNS_KEY_ID", "APNS_TEAM_ID", "APPLE_TEAM_ID", "APNS_PRIVATE_KEY", "APNS_TOPIC",
              "IOS_BUNDLE_ID", "APNS_ENV", "APP_PUSH_BADGE", "APP_PUSH_MEDIA_ENABLED", "APP_PUSH_MEDIA_SECRET"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("PUSH_SECRET", "test-push-secret")
    pm._reset_cache_for_tests()
    apns._reset_token_cache_for_tests()
    yield
    pm._reset_cache_for_tests()
    apns._reset_token_cache_for_tests()


def _q(path: str) -> dict:
    from urllib.parse import parse_qs, urlsplit
    return {k: v[0] for k, v in parse_qs(urlsplit(path).query).items()}


def _bars(day=(2026, 12, 22), closes=(100.0, 101.0, 102.5, 101.8, 103.0)):
    """5-minute bars from 9:30 ET on `day`, plus a pre-market bar and a bar of the session before."""
    y, m, d = day
    start = datetime(y, m, d, 9, 30, tzinfo=ET)
    rows = [{"t": int(start.timestamp()) - 3600, "c": 50.0}]  # 8:30 pre-market: never drawn
    rows.append({"t": int(start.timestamp()) - 86400, "c": 60.0})  # yesterday 9:30: another session
    for i, c in enumerate(closes):
        rows.append({"t": int(start.timestamp()) + i * 300, "c": c})
    return rows


def _fetch(intraday=None, daily=None, calls=None):
    def get(sym, tf, n):
        if calls is not None:
            calls.append((sym, tf))
        if tf == "D":
            return daily if daily is not None else [{"t": "2026-12-19", "c": 97.0}, {"t": "2026-12-21", "c": 99.0},
                                                     {"t": "2026-12-22", "c": 103.0}]
        return intraday if intraday is not None else _bars()
    return get


# ── the signed URL ────────────────────────────────────────────────────────────────────────────

class TestSignedUrl:
    def test_url_shape_and_valid(self):
        url = pm.media_url("NVDA", "user-1", now=NOW)
        assert url.startswith("https://uctintelligence.com/api/app/push/chart/NVDA.png?")
        q = _q(url)
        assert int(q["e"]) == NOW + pm.MEDIA_TTL_SECONDS and q["u"] == "user-1" and len(q["s"]) == 22
        assert pm.verify("NVDA", q["e"], q["u"], q["s"], now=NOW + 5, member_exists=lambda u: True) == pm.VALID

    @pytest.mark.parametrize("field,value", [("sym", "TSLA"), ("u", "user-2"), ("e", str(NOW + 900)),
                                             ("s", "A" * 22)])
    def test_any_edit_breaks_the_signature(self, field, value):
        q = _q(pm.media_path("NVDA", "user-1", now=NOW))
        args = {"sym": "NVDA", **q}
        args[field] = value
        assert pm.verify(args["sym"], args["e"], args["u"], args["s"], now=NOW + 5,
                         member_exists=lambda u: True) == pm.BAD_SIGNATURE

    def test_expired_and_too_far_out(self, monkeypatch):
        q = _q(pm.media_path("NVDA", "user-1", now=NOW))
        ok = lambda u: True  # noqa: E731
        assert pm.verify("NVDA", q["e"], q["u"], q["s"], now=NOW + pm.MEDIA_TTL_SECONDS, member_exists=ok) == pm.EXPIRED
        assert pm.verify("NVDA", q["e"], q["u"], q["s"], now=NOW + pm.MEDIA_TTL_SECONDS - 1,
                         member_exists=ok) == pm.VALID
        # a correctly signed link minted far into the future (a stolen key) is still refused
        far = _q(pm.media_path("NVDA", "user-1", now=NOW + 3600))
        assert pm.verify("NVDA", far["e"], far["u"], far["s"], now=NOW, member_exists=ok) == pm.EXPIRED

    def test_member_scope(self):
        q = _q(pm.media_path("NVDA", "user-1", now=NOW))
        assert pm.verify("NVDA", q["e"], q["u"], q["s"], now=NOW, member_exists=lambda u: False) == pm.UNKNOWN_MEMBER
        seen = []
        pm.verify("NVDA", q["e"], q["u"], q["s"], now=NOW, member_exists=lambda u: seen.append(u) or True)
        assert seen == ["user-1"]

    def test_signature_checked_before_the_member(self):
        asked = []
        pm.verify("NVDA", str(NOW + 60), "user-1", "B" * 22, now=NOW, member_exists=lambda u: asked.append(u) or True)
        assert asked == []

    def test_no_key_no_url_and_route_off(self, monkeypatch):
        monkeypatch.delenv("PUSH_SECRET")
        assert pm.media_url("NVDA", "user-1") is None
        assert pm.verify("NVDA", str(NOW + 60), "user-1", "B" * 22, now=NOW) == pm.NOT_FOUND

    def test_own_secret_wins_and_derived_key_is_not_push_secret(self, monkeypatch):
        derived = pm._key()
        assert derived != b"test-push-secret" and len(derived) == 32
        monkeypatch.setenv("APP_PUSH_MEDIA_SECRET", "own")
        assert pm._key() == b"own"
        q = _q(pm.media_path("NVDA", "user-1", now=NOW))
        monkeypatch.delenv("APP_PUSH_MEDIA_SECRET")
        assert pm.verify("NVDA", q["e"], q["u"], q["s"], now=NOW, member_exists=lambda u: True) == pm.BAD_SIGNATURE

    def test_kill_switch(self, monkeypatch):
        monkeypatch.setenv("APP_PUSH_MEDIA_ENABLED", "0")
        assert pm.media_url("NVDA", "user-1") is None
        assert pm.verify("NVDA", str(NOW + 60), "u", "B" * 22) == pm.NOT_FOUND

    @pytest.mark.parametrize("sym", ["", "nv da", "../x", "A" * 30, None])
    def test_bad_symbols_refused(self, sym):
        assert pm.media_url(sym, "user-1") is None

    def test_caret_symbol_is_quoted_in_the_path(self):
        assert "/chart/%5EVIX.png?" in pm.media_path("^VIX", "user-1", now=NOW)


# ── the words ─────────────────────────────────────────────────────────────────────────────────

class TestWords:
    T = datetime(2026, 12, 22, 15, 42, tzinfo=timezone.utc)  # 10:42 AM ET

    def test_level_alert(self):
        title, body = pm.price_alert_text("NVDA", direction="above", level=189.0, price=189.2, prev_close=184.93,
                                          now=self.T)
        assert title == "NVDA crossed above 189.00"
        assert body == "Now 189.20 · +2.31% today · 10:42 AM ET"

    def test_below_and_no_prev_close(self):
        title, body = pm.price_alert_text("TSLA", direction="below", level=1234.5, price=1230, now=self.T)
        assert title == "TSLA dropped below 1,234.50"
        assert body == "Now 1,230.00 · 10:42 AM ET"

    def test_move_alert(self):
        title, body = pm.price_alert_text("AMD", direction="below", level=5, price=95, prev_close=100, is_move=True,
                                          now=self.T)
        assert title == "AMD down 5% today" and body.startswith("Now 95.00 · -5.00% today")

    def test_pm_time(self):
        assert pm.et_time(datetime(2026, 12, 22, 20, 5, tzinfo=timezone.utc)) == "3:05 PM ET"
        assert pm.et_time(datetime(2026, 12, 22, 17, 0, tzinfo=timezone.utc)) == "12:00 PM ET"


# ── the image ─────────────────────────────────────────────────────────────────────────────────

def _png_size(raw: bytes):
    assert raw[:8] == b"\x89PNG\r\n\x1a\n"
    return struct.unpack(">II", raw[16:24])


class TestImage:
    def test_session_series_is_the_newest_regular_session(self):
        s = pm.session_series("NVDA", fetch=_fetch())
        assert [c for _, c in s["points"]] == [100.0, 101.0, 102.5, 101.8, 103.0]
        assert s["points"][0][0] == 9 * 60 + 30 and s["date"] == "2026-12-22"
        assert s["prev_close"] == 99.0  # the session BEFORE the newest, never today's own daily bar

    def test_too_few_points_draws_nothing(self):
        assert pm.session_series("NVDA", fetch=_fetch(intraday=_bars(closes=(1.0, 2.0)))) is None

    def test_render_png(self):
        raw = pm.render_png("NVDA", pm.session_series("NVDA", fetch=_fetch()))
        assert _png_size(raw) == (pm.WIDTH, pm.HEIGHT) and len(raw) <= pm.MAX_PNG_BYTES

    def test_color_follows_the_prev_close(self):
        from io import BytesIO
        from PIL import Image

        def has(raw, rgb):
            img = Image.open(BytesIO(raw)).convert("RGB")
            return any(abs(p[0] - rgb[0]) + abs(p[1] - rgb[1]) + abs(p[2] - rgb[2]) < 30 for p in img.getdata())
        pts = [(570 + 5 * i, c) for i, c in enumerate((100, 101, 102, 103))]
        up = pm.render_png("NVDA", {"points": pts, "prev_close": 99.0})
        down = pm.render_png("NVDA", {"points": pts, "prev_close": 110.0})
        assert has(up, pm._BULL) and not has(up, pm._BEAR)
        assert has(down, pm._BEAR) and not has(down, pm._BULL)

    def test_cache_per_symbol_and_minute(self):
        calls = []
        f = _fetch(calls=calls)
        a = pm.chart_png("NVDA", now=NOW, fetch=f)
        b = pm.chart_png("NVDA", now=NOW + 1, fetch=f)
        assert a is b and len([c for c in calls if c[1] == "5"]) == 1
        pm.chart_png("NVDA", now=NOW + 61, fetch=f)
        pm.chart_png("AMD", now=NOW + 61, fetch=f)
        assert len([c for c in calls if c[1] == "5"]) == 3

    def test_nothing_to_draw_is_cached_too(self):
        calls = []
        f = _fetch(intraday=[], calls=calls)
        assert pm.chart_png("ZZZZ", now=NOW, fetch=f) is None
        assert pm.chart_png("ZZZZ", now=NOW, fetch=f) is None
        assert len(calls) == 1

    def test_for_push_offers_a_url_only_with_a_picture(self):
        assert pm.for_push("NVDA", "user-1", now=NOW, fetch=_fetch(intraday=[])) is None
        url = pm.for_push("AMD", "user-1", now=NOW, fetch=_fetch())
        assert url and "/chart/AMD.png?" in url

    def test_a_failing_bars_read_costs_only_the_picture(self):
        def boom(*a):
            raise RuntimeError("bars down")
        assert pm.for_push("NVDA", "user-1", now=NOW, fetch=boom) is None


# ── the payloads ──────────────────────────────────────────────────────────────────────────────

MEDIA = "https://uctintelligence.com/api/app/push/chart/NVDA.png?e=1&u=x&s=" + "A" * 22


class TestPayloads:
    def test_apns_thread_and_media(self):
        doc = json.loads(apns.build_payload("t", "b", url="/charts?sym=NVDA", category="price_alerts",
                                            actions=PRICE_ACTIONS, thread="sym:NVDA", media=MEDIA))
        assert doc["aps"]["thread-id"] == "sym:NVDA" and doc["aps"]["mutable-content"] == 1
        assert doc["uct"]["media"] == MEDIA and doc["uct"]["kind"] == "price_alerts"
        assert doc["aps"]["category"] == "UCT_ALERT"

    def test_apns_without_media_is_the_old_payload(self):
        doc = json.loads(apns.build_payload("t", "b", category="morning_wire"))
        assert "mutable-content" not in doc["aps"] and "media" not in doc["uct"]
        assert doc["aps"]["thread-id"] == "morning_wire"

    @pytest.mark.parametrize("bad", ["http://uctintelligence.com/x.png", "/api/app/push/chart/NVDA.png",
                                     "https://x/" + "a" * 500])
    def test_apns_refuses_a_non_https_or_huge_media(self, bad):
        doc = json.loads(apns.build_payload("t", "b", media=bad))
        assert "mutable-content" not in doc["aps"]

    def test_fcm_data_message_carries_image_and_group(self):
        msg = fcm.build_message("tok" * 12, "t", "b", url="/charts?sym=NVDA", category="price_alerts",
                                actions=PRICE_ACTIONS, image=MEDIA, group="sym:NVDA")
        assert "notification" not in msg
        assert msg["data"]["image"] == MEDIA and msg["data"]["group"] == "sym:NVDA"
        assert all(isinstance(v, str) for v in msg["data"].values())

    def test_fcm_notification_message_uses_androids_own_big_picture(self):
        msg = fcm.build_message("tok" * 12, "t", "b", category="price_alerts", image=MEDIA)
        assert msg["android"]["notification"]["image"] == MEDIA and "image" not in msg["data"]

    def test_symbol_and_thread_of_actions(self):
        assert app_alert_actions.symbol_of(PRICE_ACTIONS) == "NVDA"
        assert app_alert_actions.thread_of(PRICE_ACTIONS) == "sym:NVDA"
        assert app_alert_actions.thread_of(None) is None
        assert app_alert_actions.symbol_of({"category": "UCT_ALERT", "chart": "/charts"}) is None


# ── send_to_user end to end ───────────────────────────────────────────────────────────────────

def _arm(monkeypatch):
    key = ec.generate_private_key(ec.SECP256R1())
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                            serialization.NoEncryption()).decode()
    monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
    monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
    monkeypatch.setenv("APNS_PRIVATE_KEY", pem)


class _Apple:
    def __init__(self):
        self.calls = []

    def __call__(self, url, body, headers):
        self.calls.append((url, dict(headers), json.loads(body)))
        return 200, None


@pytest.fixture
def apple(monkeypatch):
    _arm(monkeypatch)
    a = _Apple()
    monkeypatch.setattr(apns, "_post", a)
    ap.register("u1", TOKEN, platform="ios", bundle_id=BUNDLE)
    return a


class TestSend:
    def test_a_ticker_alert_gets_its_thread_and_chart(self, apple, monkeypatch):
        monkeypatch.setattr(pm, "for_push", lambda sym, uid, **k: f"https://uctintelligence.com/c/{sym}.png?u={uid}")
        ap.send_to_user("u1", "NVDA crossed above 189.00", "Now 189.20", url="/charts?sym=NVDA",
                        category="price_alerts", actions=PRICE_ACTIONS)
        body = apple.calls[0][2]
        assert body["aps"]["thread-id"] == "sym:NVDA" and body["aps"]["mutable-content"] == 1
        assert body["uct"]["media"].endswith("/c/NVDA.png?u=u1")  # minted for THIS member

    def test_no_chart_falls_back_to_words(self, apple, monkeypatch):
        monkeypatch.setattr(pm, "for_push", lambda *a, **k: None)
        ap.send_to_user("u1", "T", "B", category="price_alerts", actions=PRICE_ACTIONS)
        body = apple.calls[0][2]
        assert "mutable-content" not in body["aps"] and body["aps"]["alert"] == {"title": "T", "body": "B"}
        assert body["aps"]["thread-id"] == "sym:NVDA"

    def test_a_raising_media_module_still_sends(self, apple, monkeypatch):
        def boom(*a, **k):
            raise RuntimeError("x")
        monkeypatch.setattr(pm, "for_push", boom)
        assert ap.send_to_user("u1", "T", "B", category="price_alerts", actions=PRICE_ACTIONS)["sent"] == 1

    def test_no_ticker_no_chart_and_the_category_thread(self, apple, monkeypatch):
        asked = []
        monkeypatch.setattr(pm, "for_push", lambda *a, **k: asked.append(a) or "https://x")
        ap.send_to_user("u1", "Morning Wire", "is out", url="/morning-wire", category="morning_wire")
        assert asked == [] and apple.calls[0][2]["aps"]["thread-id"] == "morning_wire"

    def test_a_member_who_is_not_notified_costs_no_render(self, apple, monkeypatch):
        asked = []
        monkeypatch.setattr(pm, "for_push", lambda *a, **k: asked.append(a))
        ap.set_prefs("u1", categories={"price_alerts": False})
        assert ap.send_to_user("u1", "T", "B", category="price_alerts", actions=PRICE_ACTIONS)["skipped"]
        assert asked == []

    def test_interruption_levels(self, apple, monkeypatch):
        monkeypatch.setattr(pm, "for_push", lambda *a, **k: None)
        ap.send_to_user("u1", "T", "B", category="price_alerts", actions=PRICE_ACTIONS)
        ap.set_prefs("u1", time_sensitive=False)
        ap.send_to_user("u1", "T", "B", category="price_alerts", actions=PRICE_ACTIONS)
        ap.send_to_user("u1", "MW", "out", category="morning_wire")
        ap.send_to_user("u1", "Study", "x", category="study_reminders")
        levels = [c[2]["aps"]["interruption-level"] for c in apple.calls]
        assert levels == ["time-sensitive", "active", "active", "passive"]


# ── the badge follows the bell ────────────────────────────────────────────────────────────────

class TestBadge:
    def test_badge_only_payload(self, apple):
        out = ap.send_badge("u1", count=0)
        assert out["sent"] == 1 and out["unread"] == 0
        url, h, body = apple.calls[0]
        assert body == {"aps": {"badge": 0}}
        assert h["apns-priority"] == "5" and h["apns-push-type"] == "alert" and h["apns-collapse-id"] == "uct-badge"

    def test_unknown_count_sends_nothing(self, apple):
        assert ap.send_badge("u1")["skipped"] == "unknown_count" and apple.calls == []

    def test_badge_off(self, apple, monkeypatch):
        monkeypatch.setenv("APP_PUSH_BADGE", "0")
        assert ap.send_badge("u1", count=3)["skipped"] == "badge_off"
        assert ap.sync_badge("u1") is False

    def test_android_message_has_no_title(self):
        msg = ap.badge_message("tok", 0)
        assert msg["data"] == {"kind": "badge", "unread": "0"} and "notification" not in msg
        from api.services import app_alert_actions as aa  # noqa: F401 -- the app draws only titled data messages
        assert "title" not in msg["data"]

    def test_sync_is_dark_and_coalesces(self, monkeypatch):
        assert ap.sync_badge("u1") is False  # APP_PUSH_ENABLED unset
        _arm(monkeypatch)
        started = []

        class _T:
            def __init__(self, delay, fn):
                self.fn = fn
                self.daemon = False
                started.append(self)

            def start(self):
                pass
        monkeypatch.setattr(ap.threading, "Timer", _T)
        monkeypatch.setattr(ap, "_badge_pending", set())
        assert ap.sync_badge("u1") and ap.sync_badge("u1") and ap.sync_badge("u2")
        assert len(started) == 2  # one per member, however many reads
        sent = []
        monkeypatch.setattr(ap, "send_badge", lambda uid: sent.append(uid))
        ap._badge_job("u1")
        assert sent == ["u1"] and "u1" not in ap._badge_pending

    def test_reading_the_bell_syncs(self, monkeypatch):
        from api.routers import alerts as alerts_router
        synced = []
        monkeypatch.setattr(ap, "sync_badge", lambda uid: synced.append(uid))
        monkeypatch.setattr(alerts_router, "mark_read", lambda aid, uid: True)
        monkeypatch.setattr(alerts_router, "mark_all_read", lambda uid: 2)
        alerts_router.read_alert("x", user={"id": "u9"})
        alerts_router.read_all(user={"id": "u9"})
        monkeypatch.setattr(alerts_router, "mark_read", lambda aid, uid: False)
        alerts_router.read_alert("y", user={"id": "u9"})
        assert synced == ["u9", "u9"]

    def test_dismiss_syncs_the_other_phones(self, monkeypatch):
        synced = []
        monkeypatch.setattr(ap, "sync_badge", lambda uid: synced.append(uid))
        monkeypatch.setattr(app_alert_actions, "_mark_read", lambda aid, uid: True)
        monkeypatch.setattr(app_alert_actions, "_unread", lambda uid: 0)
        out = app_alert_actions.perform({"id": "u3"}, action="dismiss", alert_id="bell-1")
        assert out["unread"] == 0 and synced == ["u3"]


# ── the route ─────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def client(monkeypatch):
    from api.routers import app_push as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    monkeypatch.setattr(pm, "_member_exists", lambda uid: uid == "user-1")
    return TestClient(app)


class TestRoute:
    def test_dark_404(self, client):
        assert client.get("/api/app/push/chart/NVDA.png?e=1&u=x&s=y").status_code == 404

    def test_valid_png(self, client, monkeypatch):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        monkeypatch.setattr(pm, "_serve", _fetch())
        path = pm.media_path("NVDA", "user-1")
        r = client.get(path)
        assert r.status_code == 200 and r.headers["content-type"] == "image/png"
        assert _png_size(r.content) == (pm.WIDTH, pm.HEIGHT)
        assert "private" in r.headers["cache-control"]

    def test_dotted_symbol(self, client, monkeypatch):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        monkeypatch.setattr(pm, "_serve", _fetch())
        assert client.get(pm.media_path("BRK.B", "user-1")).status_code == 200

    def test_forged_expired_and_unknown_member_are_403(self, client, monkeypatch):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        monkeypatch.setattr(pm, "_serve", _fetch())
        good = pm.media_path("NVDA", "user-1")
        assert client.get(good.replace("/NVDA.png", "/TSLA.png")).status_code == 403
        old = pm.media_path("NVDA", "user-1", now=time.time() - 3600)
        assert client.get(old).status_code == 403
        assert client.get(pm.media_path("NVDA", "user-2")).status_code == 403
        r = client.get(old)
        assert r.headers["cache-control"] == "no-store"

    def test_nothing_to_draw_404(self, client, monkeypatch):
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        monkeypatch.setattr(pm, "_serve", _fetch(intraday=[]))
        assert client.get(pm.media_path("NVDA", "user-1")).status_code == 404


# ── the price alert's words reach the push ────────────────────────────────────────────────────

def test_price_alert_push_words(monkeypatch):
    from api.services import watchlist_alert_service as wls
    pushed = []
    monkeypatch.setattr(wls, "add_alert", lambda *a, **k: {"id": "bell-1"})
    monkeypatch.setattr(wls, "_get_user_email", lambda uid: None)
    monkeypatch.setattr(wls, "_push_channel", lambda uid, title, msg, url, **k: pushed.append((title, msg, k)))
    alert = {"id": "a1", "sym": "NVDA", "direction": "above", "target_price": 189.0, "user_id": "u1"}
    wls._deliver_alert(alert, 189.2, prev_close=184.93)
    title, body, extra = pushed[0]
    assert title == "NVDA crossed above 189.00"
    assert body.startswith("Now 189.20 · +2.31% today · ") and body.endswith(" ET")
    assert extra["category"] == "price_alerts" and extra["actions"]["chart"].startswith("/charts?sym=NVDA")

"""uct-ios lane L (roadmap X14): the server side of the phone apps' lock-screen "Watch a ticker".

Everything here runs on a generated test key and fake transports: no Apple or Google account exists,
and no request leaves the box. What these tests can prove is the part that is ours: who may register
what, what is sent and how often, that it never costs a price alert its cycle, and that a member's
rows go when the member does. What they cannot prove is Apple's side (that a real device applies the
payload); the payload shape is pinned to the fixture the app's own Swift tests decode
(uct-ios native/uct-widget-core/Tests/UCTWidgetCoreTests/UCTLiveWatchTests.swift `serverPush`).
"""
from __future__ import annotations

import json
import logging

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from api.services import apns, app_live_activity as la, auth_db, fcm

#: Monday 2026-12-21, 3:42:00 PM in New York (the Swift tests use the same instant).
T = 1_797_885_720
BUNDLE = "com.uctintelligence.app"
TOKEN = "ab" * 80            # an ActivityKit push token: hex, longer than a device token
TOKEN2 = "cd" * 80
FCM_TOKEN = "f" * 150 + ":APA91b-_x"
WATCH = "w0123456789abcdef"
WATCH2 = "wfedcba9876543210"

APNS_CFG = {"key_id": "ABC123DEFG", "team_id": "TEAM123456", "private_key": None, "topic": BUNDLE,
            "environments": ("production",)}
FCM_CFG = {"project_id": "uct-test", "package": BUNDLE}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(la, "_ensured", set())
    monkeypatch.setattr(la, "_executor", None)
    for k in ("APP_LIVE_ACTIVITY_ENABLED", "APP_PUSH_ENABLED", "APNS_KEY_ID", "APNS_TEAM_ID", "APPLE_TEAM_ID",
              "APNS_PRIVATE_KEY", "APNS_TOPIC", "IOS_BUNDLE_ID", "APNS_ENV", "FCM_SERVICE_ACCOUNT_JSON",
              "FCM_SERVICE_ACCOUNT_JSON_B64", "FCM_PROJECT_ID", "ANDROID_PACKAGE_NAME",
              "PRICE_ALERT_EVALUATOR_ENABLED"):
        monkeypatch.delenv(k, raising=False)
    # nothing may reach the network: a test that forgets its fake fails loudly
    monkeypatch.setattr(apns, "_get_client", lambda: pytest.fail("a test reached the real APNs client"))
    monkeypatch.setattr(fcm, "_get_client", lambda: pytest.fail("a test reached the real FCM client"))
    apns._reset_token_cache_for_tests()
    yield
    apns._reset_token_cache_for_tests()


def _arm(monkeypatch, *, ios=True, android=False):
    """Both switches on, and a sender per platform as asked (configs handed in, no real keys)."""
    monkeypatch.setenv("APP_LIVE_ACTIVITY_ENABLED", "1")
    monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    monkeypatch.setattr(apns, "config", lambda: dict(APNS_CFG) if ios else None)
    monkeypatch.setattr(fcm, "config", lambda: dict(FCM_CFG) if android else None)


def _reg(user="u1", activity_id=WATCH, **kw):
    args = dict(activity_id=activity_id, platform="ios", token=TOKEN, environment="production", bundle_id=BUNDLE,
                symbol="NVDA", level=185.0, level_kind="above", now=T)
    args.update(kw)
    return la.register(user, **args)


def _quote(price=181.25, change_pct=2.41, at=T, **kw):
    q = {"price": price, "change_pct": change_pct, "observed_at": at}
    q.update(kw)
    return q


class _Sends:
    """A fake for `apns.send` / `fcm.send` that records what it was asked to send."""

    def __init__(self, status=200, reason=None):
        self.status, self.reason = status, reason
        self.apns: list[dict] = []
        self.fcm: list[dict] = []

    def apns_send(self, cfg, token, environment, payload, *, priority=10, expiration=None, collapse_id=None,
                  push_type="alert"):
        self.apns.append({"topic": cfg["topic"], "token": token, "environment": environment,
                          "doc": json.loads(payload), "priority": priority, "expiration": expiration,
                          "push_type": push_type})
        return self.status, self.reason

    def fcm_send(self, cfg, message):
        self.fcm.append(message)
        return self.status, self.reason

    def install(self, monkeypatch):
        monkeypatch.setattr(apns, "send", self.apns_send)
        monkeypatch.setattr(fcm, "send", self.fcm_send)
        return self


# ── dark by default ─────────────────────────────────────────────────────────────────────────────

class TestDark:
    def test_off_by_default_and_the_evaluator_doors_never_touch_the_database(self, monkeypatch):
        assert la.is_enabled() is False
        assert la.push_armed() is False
        monkeypatch.setattr(la, "_conn", lambda: pytest.fail("the database was opened while the feature is off"))
        assert la.watched_symbols(T) == []
        assert la.on_quotes({"NVDA": _quote()}, T) == 0
        assert la.sweep(T) == 0

    def test_the_flag_alone_sends_nothing_without_the_phone_push_switch(self, monkeypatch):
        monkeypatch.setenv("APP_LIVE_ACTIVITY_ENABLED", "1")
        monkeypatch.setattr(apns, "config", lambda: dict(APNS_CFG))
        assert la.is_enabled() is True
        assert la.push_armed() is False
        sends = _Sends().install(monkeypatch)
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        _reg()
        monkeypatch.delenv("APP_PUSH_ENABLED")
        assert la.watched_symbols(T) == []
        assert la.on_quotes({"NVDA": _quote()}, T, run_inline=True) == 0
        assert sends.apns == []

    def test_armed_but_no_sender_is_inert(self, monkeypatch):
        _arm(monkeypatch, ios=False, android=False)
        assert la.watched_symbols(T) == []
        assert la.on_quotes({"NVDA": _quote()}, T, run_inline=True) == 0

    @pytest.mark.parametrize("value", ["0", "", "off", "no", "2", "enabled"])
    def test_only_a_clear_yes_turns_it_on(self, monkeypatch, value):
        monkeypatch.setenv("APP_LIVE_ACTIVITY_ENABLED", value)
        assert la.is_enabled() is False


# ── register / unregister ───────────────────────────────────────────────────────────────────────

class TestRegister:
    def test_a_watch_is_stored_for_its_member_and_ends_within_eight_hours(self, monkeypatch):
        _arm(monkeypatch)
        out = _reg()
        assert out == {"registered": True, "expires_at": T + 8 * 3600}
        row = la.list_for_user("u1")[0]
        assert (row["symbol"], row["level"], row["level_kind"], row["platform"]) == ("NVDA", 185.0, "above", "ios")
        assert row["token"] == TOKEN and row["sent_count"] == 0 and row["last_sent_at"] is None
        assert la.list_for_user("u2") == []
        # the page's own end time is honoured when it is sooner, and never stretched past 8 hours
        assert _reg(ends_at=T + 3600)["expires_at"] == T + 3600
        assert _reg(ends_at=(T + 3600) * 1000)["expires_at"] == T + 3600      # milliseconds
        assert _reg(ends_at=T + 99 * 3600)["expires_at"] == T + 8 * 3600
        assert _reg(ends_at=T - 5)["expires_at"] == T + 8 * 3600              # already over: ours
        assert len(la.list_for_user("u1")) == 1, "the same watch id replaces its row"

    def test_a_watch_without_an_alert_level_is_price_and_change_only(self, monkeypatch):
        _arm(monkeypatch)
        _reg(level=None, level_kind=None)
        row = la.list_for_user("u1")[0]
        assert row["level"] is None and row["level_kind"] is None

    @pytest.mark.parametrize("kw,status,words", [
        (dict(activity_id="1234"), 400, "watch id"),
        (dict(activity_id="w0123456789ABCDEF"), 400, "watch id"),
        (dict(platform="windows"), 400, "platform"),
        (dict(token="not-hex"), 400, "push token"),
        (dict(token="ab" * 10), 400, "push token"),
        (dict(environment="sandbox"), 400, "not enabled"),
        (dict(environment="moon"), 400, "not enabled"),
        (dict(bundle_id="com.evil.app"), 400, "not the one"),
        (dict(symbol="QQQ/SPY"), 400, "cannot be watched"),
        (dict(symbol="$SPX"), 400, "cannot be watched"),
        (dict(symbol=""), 400, "cannot be watched"),
        (dict(level=0), 400, "not a price"),
        (dict(level=float("nan")), 400, "not a price"),
        (dict(level=185.0, level_kind=None), 400, "above or below"),
        (dict(level=185.0, level_kind="sideways"), 400, "above or below"),
    ])
    def test_refusals(self, monkeypatch, kw, status, words):
        _arm(monkeypatch)
        with pytest.raises(la.LiveActivityError) as e:
            _reg(**kw)
        assert e.value.status == status and words in e.value.reason
        assert la.list_for_user("u1") == []

    def test_no_member_is_401_and_no_sender_is_503(self, monkeypatch):
        _arm(monkeypatch)
        with pytest.raises(la.LiveActivityError) as e:
            _reg(user="")
        assert e.value.status == 401
        _arm(monkeypatch, ios=False, android=True)
        with pytest.raises(la.LiveActivityError) as e:
            _reg()
        assert e.value.status == 503
        _arm(monkeypatch, ios=True, android=False)
        with pytest.raises(la.LiveActivityError) as e:
            _reg(platform="android", token=FCM_TOKEN)
        assert e.value.status == 503

    def test_a_currency_pair_and_a_breadth_series_are_never_watchable(self, monkeypatch):
        from api.routers import live_prices
        from api.services import breadth_symbols
        assert la.watchable("NVDA") is True
        assert la.watchable("BRK.B") is True
        assert la.watchable("nvda") is False
        monkeypatch.setattr(live_prices, "_is_pair", lambda s: s == "BTCUSD")
        assert la.watchable("BTCUSD") is False
        monkeypatch.setattr(breadth_symbols, "is_breadth_symbol", lambda s: s == "UCTA50")
        assert la.watchable("UCTA50") is False
        # an unreadable helper never WIDENS what is watchable
        monkeypatch.setattr(live_prices, "_is_pair", lambda s: (_ for _ in ()).throw(RuntimeError("x")))
        assert la.watchable("NVDA") is False

    def test_a_member_keeps_two_watches_and_the_oldest_goes(self, monkeypatch):
        _arm(monkeypatch)
        _reg(activity_id="w" + "1" * 16, token="11" * 80, now=T)
        _reg(activity_id="w" + "2" * 16, token="22" * 80, now=T + 1)
        _reg(activity_id="w" + "3" * 16, token="33" * 80, now=T + 2)
        assert [r["activity_id"][1] for r in la.list_for_user("u1")] == ["3", "2"]
        assert la.MAX_PER_USER == 2

    def test_an_android_phone_has_one_watch_its_fcm_token_is_the_phone(self, monkeypatch):
        _arm(monkeypatch, android=True)
        _reg(platform="android", token=FCM_TOKEN, activity_id=WATCH, symbol="NVDA")
        _reg(platform="android", token=FCM_TOKEN, activity_id=WATCH2, symbol="AMD", now=T + 5)
        rows = la.list_for_user("u1")
        assert [(r["activity_id"], r["symbol"]) for r in rows] == [(WATCH2, "AMD")]
        assert rows[0]["token"] == FCM_TOKEN, "an FCM token keeps its case"
        # the same phone signed in as another member: the watch moves with the phone
        _reg(user="u2", platform="android", token=FCM_TOKEN, activity_id=WATCH, now=T + 9)
        assert la.list_for_user("u1") == [] and len(la.list_for_user("u2")) == 1

    def test_unregister_is_owner_scoped(self, monkeypatch):
        _arm(monkeypatch)
        _reg()
        assert la.unregister("u2", WATCH) is False
        assert len(la.list_for_user("u1")) == 1
        assert la.unregister("u1", WATCH) is True
        assert la.unregister("u1", WATCH) is False
        _reg()
        _reg(activity_id=WATCH2, token=TOKEN2)
        assert la.unregister_all("u1") == 2


# ── the wire format ─────────────────────────────────────────────────────────────────────────────

class TestWireFormat:
    ROW = {"activity_id": WATCH, "symbol": "NVDA", "level": 185.0, "level_kind": "above", "token": FCM_TOKEN}

    def test_the_push_is_the_payload_the_apps_swift_tests_decode(self):
        """⛔ The fixture in uct-ios UCTLiveWatchTests.serverPush is this document. Change one, change both:
        ActivityKit decodes `content-state` by these exact key names and drops a push it cannot decode."""
        state = la.state_of(self.ROW, _quote(), now=T, session="rth")
        doc = json.loads(la.apns_payload(state, event="update", now=T))
        assert doc == {"aps": {
            "timestamp": 1797885720, "event": "update", "stale-date": 1797885900,
            "content-state": {"last": 181.25, "changePct": 2.41, "asOf": 1797885720, "level": 185.0,
                              "levelKind": "above", "phase": "live", "session": "rth"}}}
        assert "alert" not in doc["aps"], "the member's own price alert is the notification; this only redraws"
        assert len(la.apns_payload(state, event="update", now=T)) < 4096

    def test_an_end_carries_its_dismissal_date_and_no_stale_date(self):
        state = la.state_of(self.ROW, _quote(price=185.1), now=T + 60, phase="hit")
        aps = json.loads(la.apns_payload(state, event="end", now=T + 60))["aps"]
        assert aps["event"] == "end"
        assert aps["dismissal-date"] == T + 60 + 15 * 60
        assert "stale-date" not in aps
        assert aps["content-state"]["phase"] == "hit"

    def test_state_reads_a_live_prices_row_the_way_a_widget_row_does(self):
        # the price's OWN time: observed_at, else the fetch time, never later than now
        assert la.state_of(self.ROW, _quote(at=T - 9), now=T)["asOf"] == T - 9
        assert la.state_of(self.ROW, {"price": 181.25, "fetched_at_ms": (T - 4) * 1000 + 250}, now=T)["asOf"] == T - 4
        assert la.state_of(self.ROW, {"price": 181.25}, now=T)["asOf"] == T
        assert la.state_of(self.ROW, _quote(at=T + 500), now=T)["asOf"] == T
        # no usable price: nothing to send
        for bad in (None, 0, -1, "x", float("nan"), float("inf"), 2e7, True):
            assert la.state_of(self.ROW, {"price": bad}, now=T) is None, bad
        # no alert on the symbol: the level keys are left out entirely
        s = la.state_of({"symbol": "NVDA", "level": None, "level_kind": None}, _quote(), now=T)
        assert "level" not in s and "levelKind" not in s and s["phase"] == "live"
        # a change the feed does not carry is left out, never sent as zero
        assert "changePct" not in la.state_of(self.ROW, {"price": 181.25, "observed_at": T}, now=T)
        assert set(la.state_of(self.ROW, _quote(), now=T, session="rth")) == {
            "last", "changePct", "asOf", "level", "levelKind", "phase", "session"}

    def test_reaching_the_level_is_a_hit_from_either_side(self):
        up = {"level": 185.0, "level_kind": "above"}
        down = {"level": 175.0, "level_kind": "below"}
        assert la.is_hit(la.state_of(up, _quote(price=185.0), now=T)) is True
        assert la.is_hit(la.state_of(up, _quote(price=184.99), now=T)) is False
        assert la.is_hit(la.state_of(down, _quote(price=174.9), now=T)) is True
        assert la.is_hit(la.state_of(down, _quote(price=175.01), now=T)) is False
        assert la.is_hit(la.state_of({"level": None}, _quote(), now=T)) is False

    def test_the_android_message_is_data_only_strings(self):
        state = la.state_of(self.ROW, _quote(), now=T, session="rth")
        msg = la.fcm_message(self.ROW, state, event="update", high_priority=False)
        assert "notification" not in msg and "notification" not in msg["android"]
        assert msg["token"] == FCM_TOKEN
        assert msg["android"] == {"priority": "NORMAL", "ttl": "180s", "collapse_key": f"uct-live-{WATCH}"}
        assert msg["data"] == {"kind": "live_watch", "watch": WATCH, "symbol": "NVDA", "event": "update",
                               "last": "181.25", "changePct": "2.41", "asOf": "1797885720", "level": "185.0",
                               "levelKind": "above", "phase": "live", "session": "rth"}
        assert all(isinstance(v, str) for v in msg["data"].values())
        assert la.fcm_message(self.ROW, state, event="end", high_priority=True)["android"]["priority"] == "HIGH"

    def test_two_states_that_print_the_same_have_the_same_key(self):
        a = la.state_of(self.ROW, _quote(price=181.25), now=T)
        b = la.state_of(self.ROW, _quote(price=181.2501, at=T + 30), now=T + 30)
        c = la.state_of(self.ROW, _quote(price=181.26), now=T)
        assert la.shown_key(a) == la.shown_key(b) != la.shown_key(c)
        penny = la.state_of(self.ROW, _quote(price=0.4312), now=T)
        assert la.shown_key(penny).startswith("0.4312|"), "a sub-dollar name keeps four places"


# ── the plan for one cycle ──────────────────────────────────────────────────────────────────────

def _row(**kw):
    r = {"user_id": "u1", "activity_id": WATCH, "platform": "ios", "token": TOKEN, "environment": "production",
         "bundle_id": BUNDLE, "symbol": "NVDA", "level": 185.0, "level_kind": "above", "created_at": T,
         "expires_at": T + 8 * 3600, "last_sent_at": None, "last_shown": None, "sent_count": 0}
    r.update(kw)
    return r


class TestPlan:
    def test_a_first_quote_is_an_update_at_low_priority(self):
        jobs = la.plan([_row()], {"NVDA": _quote()}, now=T, session="rth")
        assert [(j["event"], j["priority"]) for j in jobs] == [("update", 5)]
        assert jobs[0]["state"]["last"] == 181.25

    def test_at_most_one_routine_update_a_minute(self):
        row = _row(last_sent_at=T - 59, last_shown="x")
        assert la.plan([row], {"NVDA": _quote()}, now=T) == []
        row["last_sent_at"] = T - 60
        assert len(la.plan([row], {"NVDA": _quote()}, now=T)) == 1
        assert la.MIN_PUSH_SECONDS == 60

    def test_nothing_shown_changed_waits_for_the_keep_fresh_interval(self):
        shown = json.dumps(la.state_of(_row(), _quote(), now=T))
        row = _row(last_sent_at=T - 149, last_shown=shown)
        assert la.plan([row], {"NVDA": _quote()}, now=T) == []
        row["last_sent_at"] = T - 150
        assert len(la.plan([row], {"NVDA": _quote()}, now=T)) == 1
        # before the app would mark the price stale
        assert la.KEEP_FRESH_SECONDS < la.STALE_SECONDS

    def test_a_hit_is_one_end_at_high_priority_whatever_the_throttle_says(self):
        row = _row(last_sent_at=T - 1, sent_count=la.MAX_PUSHES_PER_WATCH)
        jobs = la.plan([row], {"NVDA": _quote(price=185.3)}, now=T)
        assert [(j["event"], j["priority"], j["state"]["phase"]) for j in jobs] == [("end", 10, "hit")]

    def test_a_watch_stops_at_its_ceiling(self):
        row = _row(sent_count=la.MAX_PUSHES_PER_WATCH)
        assert la.plan([row], {"NVDA": _quote()}, now=T) == []
        row["sent_count"] -= 1
        assert len(la.plan([row], {"NVDA": _quote()}, now=T)) == 1
        assert la.MAX_PUSHES_PER_WATCH == 8 * 60

    def test_a_quote_that_is_not_a_live_price_sends_nothing(self):
        row = _row()
        for bad in ({"price": 181.25, "market_closed": True}, {"price": 181.25, "stale": True}, {"price": None},
                    181.25, None):
            assert la.plan([row], {"NVDA": bad}, now=T) == [], bad
        assert la.plan([row], {"AMD": _quote()}, now=T) == [], "no quote for the watched symbol"

    def test_one_cycle_never_sends_more_than_its_ceiling_and_hits_go_first(self):
        rows = [_row(activity_id=f"w{i:016x}", symbol="NVDA", last_sent_at=T - 1000 + i) for i in range(150)]
        rows.append(_row(activity_id="w" + "f" * 16, symbol="AMD", level=100.0, level_kind="above"))
        jobs = la.plan(rows, {"NVDA": _quote(), "AMD": _quote(price=101.0)}, now=T)
        assert len(jobs) == la.MAX_PUSHES_PER_CYCLE == 100
        assert jobs[0]["event"] == "end" and jobs[0]["row"]["symbol"] == "AMD"
        waited = [j["row"]["last_sent_at"] for j in jobs[1:]]
        assert waited == sorted(waited), "the watch that waited longest goes first"


# ── delivery ────────────────────────────────────────────────────────────────────────────────────

class TestDeliver:
    def test_an_update_goes_to_the_liveactivity_topic_and_is_recorded(self, monkeypatch):
        _arm(monkeypatch)
        sends = _Sends().install(monkeypatch)
        _reg()
        assert la.on_quotes({"NVDA": _quote()}, T, run_inline=True) == 1
        (req,) = sends.apns
        assert req["topic"] == BUNDLE + ".push-type.liveactivity"
        assert req["push_type"] == "liveactivity"
        assert req["priority"] == 5
        assert req["token"] == TOKEN and req["environment"] == "production"
        assert req["expiration"] == T + 180
        assert req["doc"]["aps"]["event"] == "update"
        assert req["doc"]["aps"]["content-state"]["last"] == 181.25
        row = la.list_for_user("u1")[0]
        assert (row["sent_count"], row["last_sent_at"], row["last_status"]) == (1, T, 200)
        assert la.last_state_of(row) == req["doc"]["aps"]["content-state"], "the row remembers what it showed"
        # the very next cycle is inside the minute: nothing more
        assert la.on_quotes({"NVDA": _quote(price=181.9)}, T + 30, run_inline=True) == 0
        assert len(sends.apns) == 1

    def test_the_real_apns_client_sends_those_headers(self, monkeypatch):
        """Through `apns.send` itself (only the socket is faked): Apple's three requirements for a Live
        Activity push are the topic suffix, the push type and a priority."""
        key = ec.generate_private_key(ec.SECP256R1())
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
        monkeypatch.setenv("APP_LIVE_ACTIVITY_ENABLED", "1")
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
        monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
        monkeypatch.setenv("APNS_PRIVATE_KEY", pem)
        posted = []
        monkeypatch.setattr(apns, "_post", lambda url, body, headers: (posted.append((url, body, headers)), (200, None))[1])
        _reg()
        assert la.on_quotes({"NVDA": _quote()}, T, run_inline=True) == 1
        (url, body, headers), = posted
        assert url == f"https://api.push.apple.com/3/device/{TOKEN}"
        assert headers["apns-topic"] == BUNDLE + ".push-type.liveactivity"
        assert headers["apns-push-type"] == "liveactivity"
        assert headers["apns-priority"] == "5"
        assert headers["apns-expiration"] == str(T + 180)
        assert "apns-collapse-id" not in headers
        assert json.loads(body)["aps"]["content-state"]["levelKind"] == "above"
        # the app-push topic itself is untouched (the same config object serves ordinary alerts)
        assert apns.config()["topic"] == BUNDLE

    def test_a_hit_ends_the_watch_and_its_row_goes(self, monkeypatch):
        _arm(monkeypatch)
        sends = _Sends().install(monkeypatch)
        _reg()
        assert la.on_quotes({"NVDA": _quote(price=185.2)}, T + 60, run_inline=True) == 1
        (req,) = sends.apns
        assert req["priority"] == 10
        assert req["doc"]["aps"]["event"] == "end"
        assert req["doc"]["aps"]["content-state"]["phase"] == "hit"
        assert req["doc"]["aps"]["dismissal-date"] == T + 60 + 900
        assert la.list_for_user("u1") == []
        assert la.on_quotes({"NVDA": _quote(price=186.0)}, T + 200, run_inline=True) == 0

    @pytest.mark.parametrize("status,reason,gone", [
        (410, "Unregistered", True), (410, None, True), (400, "BadDeviceToken", True),
        (400, "DeviceTokenNotForTopic", True), (400, "ExpiredToken", True),
        (400, "BadTopic", False), (403, "BadCertificate", False), (429, "TooManyRequests", False),
        (500, "InternalServerError", False),
    ])
    def test_a_dead_token_is_pruned_and_any_other_failure_is_kept_and_recorded(self, monkeypatch, caplog, status, reason, gone):
        _arm(monkeypatch)
        _Sends(status, reason).install(monkeypatch)
        _reg()
        with caplog.at_level(logging.WARNING):
            assert la.on_quotes({"NVDA": _quote()}, T, run_inline=True) == 1
        rows = la.list_for_user("u1")
        assert (rows == []) is gone
        if not gone:
            assert (rows[0]["last_status"], rows[0]["last_reason"], rows[0]["sent_count"]) == (status, reason, 0)
            assert rows[0]["last_sent_at"] is None, "a failed send does not count against the minute"
        assert TOKEN not in caplog.text, "a token never reaches a log"

    def test_a_transport_error_is_swallowed_and_the_watch_survives(self, monkeypatch, caplog):
        _arm(monkeypatch)
        monkeypatch.setattr(apns, "send", lambda *a, **k: (_ for _ in ()).throw(OSError("connection reset")))
        _reg()
        with caplog.at_level(logging.WARNING):
            assert la.on_quotes({"NVDA": _quote()}, T, run_inline=True) == 1
        assert len(la.list_for_user("u1")) == 1
        assert "send failed (OSError)" in caplog.text and TOKEN not in caplog.text

    def test_android_goes_through_fcm_and_never_through_apns(self, monkeypatch):
        _arm(monkeypatch, ios=True, android=True)
        sends = _Sends().install(monkeypatch)
        _reg(platform="android", token=FCM_TOKEN)
        assert la.on_quotes({"NVDA": _quote()}, T, run_inline=True) == 1
        assert sends.apns == []
        (msg,) = sends.fcm
        assert msg["data"]["kind"] == "live_watch" and msg["data"]["last"] == "181.25"
        assert la.list_for_user("u1")[0]["sent_count"] == 1
        # FCM says the phone is gone: the row goes
        _Sends(404, "UNREGISTERED").install(monkeypatch)
        assert la.on_quotes({"NVDA": _quote(price=182.0)}, T + 61, run_inline=True) == 1
        assert la.list_for_user("u1") == []

    def test_a_row_for_another_app_or_environment_is_never_sent(self, monkeypatch):
        _arm(monkeypatch)
        sends = _Sends().install(monkeypatch)
        _reg()
        # the server's bundle id moves after the row was written
        monkeypatch.setattr(apns, "config", lambda: {**APNS_CFG, "topic": "com.uctintelligence.beta"})
        assert la.on_quotes({"NVDA": _quote()}, T, run_inline=True) == 1
        assert sends.apns == [] and la.list_for_user("u1")[0]["sent_count"] == 0

    def test_queued_work_runs_off_the_callers_thread(self, monkeypatch):
        """The evaluator's thread only plans; every send runs on this module's own one-thread executor."""
        import threading
        _arm(monkeypatch)
        seen = []
        done = threading.Event()

        def send(*a, **k):
            seen.append(threading.current_thread().name)
            done.set()
            return 200, None
        monkeypatch.setattr(apns, "send", send)
        _reg()
        assert la.on_quotes({"NVDA": _quote()}, T) == 1
        assert done.wait(10)
        assert seen and seen[0].startswith("live-activity") and seen[0] != threading.current_thread().name


# ── expiry ──────────────────────────────────────────────────────────────────────────────────────

class TestSweep:
    def test_an_expired_watch_is_ended_once_with_the_last_numbers_it_showed(self, monkeypatch):
        _arm(monkeypatch)
        sends = _Sends().install(monkeypatch)
        _reg(ends_at=T + 3600)
        _reg(activity_id=WATCH2, token=TOKEN2, symbol="AMD", level=None, level_kind=None, now=T)
        assert la.on_quotes({"NVDA": _quote(price=183.4, change_pct=3.6, at=T + 600)}, T + 600, run_inline=True) == 1
        assert la.sweep(T + 3599, run_inline=True) == 0
        assert la.sweep(T + 3600, run_inline=True) == 1
        _update, req = sends.apns
        assert req["token"] == TOKEN and req["priority"] == 5
        aps = req["doc"]["aps"]
        assert aps["event"] == "end"
        # ⛔ a push REPLACES the whole state on iPhone: the end carries the price, not an empty state
        state = dict(aps["content-state"])
        state.pop("session", None)   # the session word of the last update rides along when the clock gave one
        assert state == {"last": 183.4, "changePct": 3.6, "asOf": T + 600, "level": 185.0, "levelKind": "above",
                         "phase": "closed"}
        assert aps["dismissal-date"] == T + 3600 + 15 * 60, "'Session ended' stays readable for 15 minutes"
        assert [r["activity_id"] for r in la.list_for_user("u1")] == [WATCH2]
        assert la.sweep(T + 3601, run_inline=True) == 0
        assert len(sends.apns) == 2, "one update, one end, and nothing after"
        # an expired watch is no longer a watched symbol, and gets no update
        assert la.watched_symbols(T + 9 * 3600) == []

    def test_a_watch_the_server_never_pushed_to_is_removed_at_once_never_blanked(self, monkeypatch):
        """Fed only by the page (no evaluator cycle ever reached it): the server holds no numbers for it. An end
        with an empty state would replace a real price with "--" on the Lock Screen, so it dismisses at once."""
        _arm(monkeypatch)
        sends = _Sends().install(monkeypatch)
        _reg(ends_at=T + 3600)
        assert la.sweep(T + 3600, run_inline=True) == 1
        (req,) = sends.apns
        aps = req["doc"]["aps"]
        assert aps["event"] == "end" and aps["content-state"] == {"phase": "closed"}
        assert aps["dismissal-date"] == T + 3600, "now: removed, not lingering"
        assert la.list_for_user("u1") == []

    def test_what_a_row_remembers_is_read_back_checked(self):
        assert la.last_state_of({"last_shown": None}) is None
        for junk in ("", "181.25|2.41|185.0|live", "{not json", "[1]", '{"last":"x"}', '{"last":-1}', 7):
            assert la.last_state_of({"last_shown": junk}) is None, junk
        got = la.last_state_of({"last_shown": json.dumps({"last": 181.25, "changePct": 9999, "asOf": 12, "level": 185.0,
                                                         "levelKind": "sideways", "phase": "exploded", "session": "lunch",
                                                         "extra": "<script>"})})
        assert got == {"last": 181.25, "phase": "live"}

    def test_with_push_off_expired_rows_still_go_and_nothing_is_sent(self, monkeypatch):
        _arm(monkeypatch)
        sends = _Sends().install(monkeypatch)
        _reg(ends_at=T + 3600)
        monkeypatch.delenv("APP_PUSH_ENABLED")
        assert la.sweep(T + 3700, run_inline=True) == 1
        assert sends.apns == [] and la.list_for_user("u1") == []

    def test_sweep_never_raises(self, monkeypatch):
        monkeypatch.setenv("APP_LIVE_ACTIVITY_ENABLED", "1")
        monkeypatch.setattr(la, "_conn", lambda: (_ for _ in ()).throw(RuntimeError("disk")))
        assert la.sweep(T) == 0
        assert la.watched_symbols(T) == []
        assert la.on_quotes({"NVDA": _quote()}, T) == 0


# ── the price-alert evaluator carries it, and is never hurt by it ───────────────────────────────

class TestEvaluator:
    @pytest.fixture
    def pae(self, monkeypatch):
        from api.services import price_alert_evaluator as pae
        pae._reset_for_tests()
        monkeypatch.setenv("PRICE_ALERT_EVALUATOR_ENABLED", "1")
        monkeypatch.setattr(pae, "_market_open_now", lambda: True)
        monkeypatch.setattr(pae, "_armed_symbols", lambda: [])
        from api.services import watchlist_alert_service as was
        monkeypatch.setattr(was, "check_alerts_against_prices", lambda prices, reports=None, prev_closes=None: [])
        return pae

    def test_a_watched_symbol_joins_the_cycle_and_its_rows_are_handed_on(self, pae, monkeypatch):
        _arm(monkeypatch)
        sends = _Sends().install(monkeypatch)
        _reg()
        asked = []

        def fetch(symbols):
            asked.append(list(symbols))
            return {s: _quote() for s in symbols}
        handed = []
        real = la.on_quotes
        monkeypatch.setattr(la, "on_quotes", lambda quotes, now=None: handed.append(quotes) or real(quotes, now, run_inline=True))
        report = pae.run_cycle(fetch, T)
        assert asked == [["NVDA"]] and report["skipped"] is None and report["fetched"] == 1
        assert list(handed[0]) == ["NVDA"] and handed[0]["NVDA"]["price"] == 181.25
        assert len(sends.apns) == 1

    def test_armed_symbols_keep_their_order_and_a_watched_one_is_not_asked_twice(self, pae, monkeypatch):
        monkeypatch.setattr(la, "watched_symbols", lambda now=None: ["ZS", "AMD", "NVDA"])
        assert pae._with_watched(["TSLA", "NVDA"]) == ["TSLA", "NVDA", "AMD", "ZS"]
        monkeypatch.setattr(la, "watched_symbols", lambda now=None: [])
        armed = ["TSLA", "NVDA"]
        assert pae._with_watched(armed) is armed

    def test_with_the_feature_off_the_evaluator_is_exactly_as_before(self, pae, monkeypatch):
        monkeypatch.setattr(la, "_conn", lambda: pytest.fail("the database was opened while the feature is off"))
        report = pae.run_cycle(lambda s: pytest.fail("fetched with nothing armed"), T)
        assert report["skipped"] == "no_armed_alerts"

    def test_a_failure_in_either_door_never_costs_an_alert_its_cycle(self, pae, monkeypatch):
        from api.services import watchlist_alert_service as was
        monkeypatch.setattr(pae, "_armed_symbols", lambda: ["TSLA"])
        monkeypatch.setattr(la, "watched_symbols", lambda now=None: (_ for _ in ()).throw(RuntimeError("boom")))
        monkeypatch.setattr(la, "on_quotes", lambda quotes, now=None: (_ for _ in ()).throw(RuntimeError("boom")))
        checked = []
        monkeypatch.setattr(was, "check_alerts_against_prices",
                            lambda prices, reports=None, prev_closes=None: checked.append(dict(prices)) or [])
        report = pae.run_cycle(lambda syms: {s: _quote(price=400.0) for s in syms}, T)
        assert report["error"] is None and report["fetched"] == 1
        assert checked == [{"TSLA": 400.0}]

    def test_the_tick_sweeps_expired_watches_even_when_the_evaluator_is_off(self, pae, monkeypatch):
        monkeypatch.delenv("PRICE_ALERT_EVALUATOR_ENABLED")
        swept = []
        monkeypatch.setattr(la, "sweep", lambda now=None: swept.append(now) or 0)
        pae._tick()
        assert len(swept) == 1
        monkeypatch.setattr(la, "sweep", lambda now=None: (_ for _ in ()).throw(RuntimeError("boom")))
        pae._tick()   # never raises


# ── routes ──────────────────────────────────────────────────────────────────────────────────────

class TestRoutes:
    PAID = {"id": "u1", "role": "user", "plan": "pro", "email": "m@example.com"}
    IOS = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) UCTApp/ios/0.1.0"}
    ANDROID = {"User-Agent": "Mozilla/5.0 (Linux; Android 15) UCTApp/android/0.1.0"}

    def _app(self, user):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient
        from api.middleware.auth_middleware import get_current_user_with_plan
        from api.routers import app_live_activity as router
        app = FastAPI()
        app.include_router(router.router)
        app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
        return TestClient(app)

    @pytest.fixture
    def client(self):
        return self._app(self.PAID)

    def _body(self, **kw):
        # exactly what the page posts: the shell's `push` object next to the watch it belongs to
        b = {"id": WATCH, "symbol": "NVDA", "level": 185.0, "levelKind": "above", "endsAt": T + 3600,
             "token": TOKEN, "platform": "ios", "environment": "production", "bundleId": BUNDLE}
        b.update(kw)
        return b

    def test_off_is_404_before_identity_and_the_router_is_mounted(self):
        from fastapi.testclient import TestClient
        from api.main import app
        c = TestClient(app)
        assert c.post("/api/app/live-activity/register", json=self._body()).status_code == 404
        assert c.post("/api/app/live-activity/unregister", json={"id": WATCH}).status_code == 404
        # /available is the page's question: it answers a signed-in member, so signed out is 401, never 404
        assert c.get("/api/app/live-activity/available").status_code == 401

    def test_available_is_always_200_and_true_only_when_register_would_work(self, client, monkeypatch):
        assert client.get("/api/app/live-activity/available", headers=self.IOS).json() == {"available": False}
        _arm(monkeypatch)
        assert client.get("/api/app/live-activity/available", headers=self.IOS).json() == {"available": True}
        assert client.get("/api/app/live-activity/available", headers=self.ANDROID).json() == {"available": False}
        assert client.get("/api/app/live-activity/available").json() == {"available": False}, "a browser has no watch"
        monkeypatch.delenv("APP_PUSH_ENABLED")
        assert client.get("/api/app/live-activity/available", headers=self.IOS).json() == {"available": False}
        _arm(monkeypatch)
        free = self._app({"id": "u2", "role": "user", "plan": "free"})
        r = free.get("/api/app/live-activity/available", headers=self.IOS)
        assert r.status_code == 200 and r.json() == {"available": False}

    def test_register_takes_the_shells_own_object_and_is_owner_scoped(self, client, monkeypatch):
        _arm(monkeypatch)
        r = client.post("/api/app/live-activity/register", json=self._body(user_id="someone-else"))
        assert r.status_code == 200, r.text
        assert r.json()["registered"] is True
        (row,) = la.list_for_user("u1")
        assert (row["activity_id"], row["symbol"], row["level"], row["level_kind"]) == (WATCH, "NVDA", 185.0, "above")
        assert la.list_for_user("someone-else") == []
        assert client.post("/api/app/live-activity/unregister", json={"id": WATCH}).json() == {"removed": True}
        assert client.post("/api/app/live-activity/unregister", json={"id": WATCH}).json() == {"removed": False}

    def test_register_refusals_carry_their_status(self, client, monkeypatch):
        _arm(monkeypatch)
        assert client.post("/api/app/live-activity/register", json=self._body(symbol="QQQ/SPY")).status_code == 400
        assert client.post("/api/app/live-activity/register", json=self._body(token="zz")).status_code == 400
        assert client.post("/api/app/live-activity/register", json={"id": WATCH}).status_code == 422
        _arm(monkeypatch, ios=False)
        assert client.post("/api/app/live-activity/register", json=self._body()).status_code == 503
        monkeypatch.delenv("APP_PUSH_ENABLED")
        assert client.post("/api/app/live-activity/register", json=self._body()).status_code == 503
        assert la.list_for_user("u1") == []

    def test_a_free_member_is_402(self, monkeypatch):
        _arm(monkeypatch)
        free = self._app({"id": "u2", "role": "user", "plan": "free"})
        assert free.post("/api/app/live-activity/register", json=self._body()).status_code == 402
        assert free.post("/api/app/live-activity/unregister", json={"id": WATCH}).status_code == 402

    def test_register_is_rate_limited(self):
        from api.routers import app_live_activity as router
        assert router.REGISTER_RATE == "10/minute"
        assert getattr(router.live_activity_register, "__wrapped__", None) is not None, "the limiter decorator is gone"


# ── a member's rows go when the member does ─────────────────────────────────────────────────────

class TestErasure:
    def test_the_table_is_in_every_deletion_list(self):
        from api.services import account_deletion, tombstone_sweep
        from api.services.journal_two import account_purge
        assert "app_live_activities" in account_purge._DIRECT_USER_TABLES
        assert account_purge._DIRECT_USER_TABLES[-1] == "j2_data_version", "the change counter stays last"
        assert ("app_live_activities", "user_id") in account_deletion.REVOKE_AT_REQUEST
        assert ("app_live_activities", "DELETE FROM app_live_activities WHERE user_id = ?") in tombstone_sweep.AUTH_SWEEP

    def test_the_sweeps_delete_runs_and_takes_only_that_members_rows(self, monkeypatch):
        from api.services import tombstone_sweep
        _arm(monkeypatch)
        _reg(user="gone")
        _reg(user="stays", activity_id=WATCH2, token=TOKEN2)
        sql = dict(tombstone_sweep.AUTH_SWEEP)["app_live_activities"]
        with la._conn() as conn:
            plan = " ".join(str(r[3]) for r in conn.execute("EXPLAIN QUERY PLAN " + sql, ("gone",)).fetchall())
            conn.execute(sql, ("gone",))
        assert "SCAN" not in plan.upper() or "USING" in plan.upper(), plan
        assert la.list_for_user("gone") == [] and len(la.list_for_user("stays")) == 1

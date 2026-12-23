"""Lane P: the three notification switches no alert fed ("Morning Wire published", "UCT 20 changes", "Community
replies and mentions") now have senders (api/services/push_senders.py).

Driven through the REAL doors (POST /api/push, the Floor comment route, the chat send route), so each sender's hook
going missing turns its tests red. Phones are faked at the transport (`apns._post`), never a real network call.
"""
from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

import api.main  # noqa: F401 -- every product module bound to its real functions BEFORE a test patches one
from api.services import alerts, apns, app_push as ap, auth_db, push_fanout as pf, push_senders as ps, web_push as wp

ET = ZoneInfo("America/New_York")
SECRET = "lane-p-test-secret"
TOKEN = "d4" * 32
BUNDLE = "com.uctintelligence.app"
_REAL_DISPATCH = pf.dispatch
TWENTY = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG", "HHH", "III", "JJJ",
          "KKK", "LLL", "MMM", "NNN", "OOO", "PPP", "QQQ", "RRR", "SSS", "TTT"]


def _today() -> str:
    return datetime.now(ET).date().isoformat()


def _yesterday() -> str:
    return (datetime.now(ET).date() - timedelta(days=1)).isoformat()


@pytest.fixture
def env(tmp_path, monkeypatch):
    """A private auth.db with three members (paid, paid, free), the senders run inline, and every push door call
    recorded."""
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ap, "_ensured", set())
    monkeypatch.setattr(ps, "_ensured", set())
    monkeypatch.setattr(wp, "_ensured", set())
    for k in ("APP_PUSH_ENABLED", "APNS_KEY_ID", "APNS_TEAM_ID", "APPLE_TEAM_ID", "APNS_PRIVATE_KEY", "APNS_TOPIC",
              "IOS_BUNDLE_ID", "APNS_ENV", wp.ENABLED_ENV, ps.MORNING_WIRE_ENV, ps.UCT20_ENV, ps.COMMUNITY_ENV,
              "UGC_BLOCK_ENABLED", "UGC_FILTER_ENABLED"):
        monkeypatch.delenv(k, raising=False)
    apns._reset_token_cache_for_tests()
    auth_db.init_db()
    tag = uuid.uuid4().hex[:8]
    people = {}
    with auth_db.get_connection() as c:
        for n, plan, role in (("pat", "pro", "member"), ("ann", "pro", "member"), ("fay", None, "member")):
            uid = f"u-{n}-{tag}"
            c.execute("INSERT INTO users (id, email, password_hash, display_name, role, created_at) "
                      "VALUES (?,?,?,?,?,?)", (uid, f"{n}-{tag}@x.test", "x", n.capitalize(), role, "2020-01-01"))
            if plan:
                c.execute("INSERT INTO subscriptions (id, user_id, plan, status) VALUES (?,?,?,?)",
                          (f"s-{uid}", uid, plan, "active"))
            people[n] = uid
    monkeypatch.setattr(ps, "_submit", lambda fn, *a, **k: fn(*a, **k) is not None or True)
    ps._reset_throttle_for_tests()
    pushes: list[dict] = []
    monkeypatch.setattr(pf, "dispatch", lambda uid, title, body, url=None, tag=None, category=None, actions=None:
                        pushes.append({"uid": uid, "title": title, "body": body, "url": url, "tag": tag,
                                       "category": category}) or True)
    bells: list[dict] = []
    real_add = alerts.add_alert

    def add(alert_type, title, message, severity=None, data=None, user_id=None, channels=None):
        row = real_add(alert_type, title, message, severity=severity, data=data, user_id=user_id, channels=channels)
        bells.append(row)
        return row

    monkeypatch.setattr(alerts, "add_alert", add)
    comps = tmp_path / "uct20_compositions.json"
    from api.services import uct20_nav
    monkeypatch.setattr(uct20_nav, "_COMPOSITIONS_FILE", str(comps))
    monkeypatch.setenv("PUSH_SECRET", SECRET)
    yield {"people": people, "pushes": pushes, "bells": bells, "comps": comps, "tmp": tmp_path}


def _to(env, who):
    uid = env["people"][who]
    return [p for p in env["pushes"] if p["uid"] == uid], [b for b in env["bells"] if b["user_id"] == uid]


def _wire_push(env, date=None, leadership=None):
    from api.main import app
    payload = {"date": date or _today(), "rundown_html": "", "leadership": leadership or [{"sym": s} for s in TWENTY]}
    r = TestClient(app).post("/api/push", json=payload, headers={"Authorization": f"Bearer {SECRET}"})
    assert r.status_code == 200


def _seed_yesterday(env, holdings=TWENTY):
    env["comps"].write_text(json.dumps([{"date": _yesterday(), "holdings": list(holdings)}]), encoding="utf-8")


# ── Morning Wire published ──────────────────────────────────────────────────────────────────────────────────────

class TestMorningWire:
    def test_a_publish_reaches_each_paid_member_once_on_both_legs(self, env):
        _wire_push(env)
        for who in ("pat", "ann"):
            pushes, bells = _to(env, who)
            assert [(p["category"], p["url"], p["tag"]) for p in pushes] == \
                [("morning_wire", "/morning-wire", f"uct-wire-{_today()}")]
            assert [b["type"] for b in bells] == ["morning_wire_published"]
            assert bells[0]["data"]["research_url"] == "/morning-wire"
            assert pushes[0]["title"] == "The Morning Wire is out"
        assert _to(env, "fay") == ([], []), "a free member is not told about a paid surface"

    def test_the_afternoon_refresh_and_an_engine_retry_send_nothing_more(self, env):
        _wire_push(env)
        _wire_push(env)
        _wire_push(env)
        assert len(_to(env, "pat")[0]) == 1 and len(_to(env, "pat")[1]) == 1

    def test_a_re_push_of_an_older_wire_is_not_a_publish(self, env):
        _wire_push(env, date=_yesterday())
        assert env["pushes"] == [] and env["bells"] == []

    def test_the_members_switch_decides_both_legs(self, env):
        ap.set_prefs(env["people"]["pat"], categories={"morning_wire": False})
        _wire_push(env)
        assert _to(env, "pat") == ([], [])
        assert len(_to(env, "ann")[0]) == 1

    def test_the_kill_switch_stops_it_and_settings_hear_it(self, env, monkeypatch):
        assert ps.has_sender("morning_wire") is True
        monkeypatch.setenv(ps.MORNING_WIRE_ENV, "0")
        assert ps.has_sender("morning_wire") is False
        _wire_push(env)
        assert [p for p in env["pushes"] if p["category"] == "morning_wire"] == []


# ── UCT 20 changes ──────────────────────────────────────────────────────────────────────────────────────────────

class TestUct20:
    def test_a_rebalance_is_ONE_notification_naming_the_change(self, env):
        _seed_yesterday(env)
        new = [s for s in TWENTY if s not in ("BBB", "KKK")] + ["NVDA", "AMD"]
        _wire_push(env, leadership=[{"sym": s} for s in new])
        pushes, bells = _to(env, "pat")
        u = [p for p in pushes if p["category"] == "uct20"]
        assert len(u) == 1, "a change set of four names is one push, not four"
        assert u[0]["body"] == "In: NVDA, AMD. Out: BBB, KKK."
        assert (u[0]["url"], u[0]["title"]) == ("/uct-20", "UCT 20 changes")
        assert [b["type"] for b in bells if b["type"] == "uct20_change"] == ["uct20_change"]
        assert _to(env, "fay") == ([], [])

    def test_a_big_rebalance_names_six_a_side_and_counts_the_rest(self, env):
        _seed_yesterday(env)
        new = TWENTY[:12] + [f"N{i}" for i in range(8)]
        _wire_push(env, leadership=[{"sym": s} for s in new])
        u = [p for p in _to(env, "ann")[0] if p["category"] == "uct20"]
        assert len(u) == 1
        assert u[0]["body"] == ("In: N0, N1, N2, N3, N4, N5 and 2 more. "
                                "Out: MMM, NNN, OOO, PPP, QQQ, RRR and 2 more.")

    def test_the_same_list_again_is_silent_and_so_is_an_unchanged_list(self, env):
        _seed_yesterday(env)
        new = TWENTY[:19] + ["NVDA"]
        _wire_push(env, leadership=[{"sym": s} for s in new])
        _wire_push(env, leadership=[{"sym": s} for s in new])     # the 15:20 CT refresh re-pushes it
        assert len([p for p in _to(env, "pat")[0] if p["category"] == "uct20"]) == 1
        assert ps.uct20_event({"date": _today(), "leadership": [{"sym": s} for s in TWENTY]},
                              [{"date": _yesterday(), "holdings": TWENTY}]) is None

    def test_no_earlier_list_means_no_announcement(self, env):
        _wire_push(env)            # no composition file: the first list ever
        assert [p for p in env["pushes"] if p["category"] == "uct20"] == []

    def test_the_switch_and_the_kill_switch(self, env, monkeypatch):
        _seed_yesterday(env)
        ap.set_prefs(env["people"]["pat"], categories={"uct20": False})
        monkeypatch.setenv(ps.MORNING_WIRE_ENV, "0")
        _wire_push(env, leadership=[{"sym": s} for s in TWENTY[:19] + ["NVDA"]])
        assert _to(env, "pat") == ([], [])
        assert len(_to(env, "ann")[0]) == 1
        monkeypatch.setenv(ps.UCT20_ENV, "off")
        assert ps.has_sender("uct20") is False
        _wire_push(env, leadership=[{"sym": s} for s in TWENTY[:18] + ["NVDA", "AMD"]])
        assert len(_to(env, "ann")[0]) == 1

    def test_event_rules(self):
        today, yday = "2026-12-22", "2026-12-21"
        now = datetime(2026, 12, 22, 7, 35, tzinfo=ET)
        base = [{"date": yday, "holdings": ["A", "B"]}, {"date": today, "holdings": ["Z"]}]
        ev = ps.uct20_event({"date": today, "leadership": [{"sym": "a"}, {"sym": "C"}, {"sym": "C"}]}, base, now)
        assert ev["body"] == "In: C. Out: B." and ev["key"].startswith(today)
        assert ps.uct20_event({"date": yday, "leadership": [{"sym": "C"}]}, base, now) is None
        assert ps.uct20_event({"date": today, "leadership": []}, base, now) is None
        assert ps.morning_wire_event({"date": today}, now)["body"] == \
            "Tuesday, December 22: today's Morning Wire is ready to read."
        assert ps.morning_wire_event({}, now) is None


# ── the phone leg, end to end with a faked Apple ────────────────────────────────────────────────────────────────

class TestPhone:
    @pytest.fixture
    def phone(self, env, monkeypatch):
        monkeypatch.setattr(pf, "dispatch", _REAL_DISPATCH)
        k = ec.generate_private_key(ec.SECP256R1())
        monkeypatch.setenv("APP_PUSH_ENABLED", "1")
        monkeypatch.setenv("APNS_KEY_ID", "ABC123DEFG")
        monkeypatch.setenv("APNS_TEAM_ID", "TEAM123456")
        monkeypatch.setenv("APNS_PRIVATE_KEY", k.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode())

        class Sync:
            def submit(self, fn, *a):
                fn(*a)
        monkeypatch.setattr(ap, "_get_executor", lambda: Sync())
        sent: list = []
        monkeypatch.setattr(apns, "_post", lambda url, body, headers: sent.append(json.loads(body)) or (200, None))
        ap.register(env["people"]["pat"], TOKEN, platform="ios", bundle_id=BUNDLE)
        return sent

    def test_the_iphone_gets_it_with_the_deep_link_and_its_category(self, env, phone):
        _wire_push(env)
        assert len(phone) == 1
        assert phone[0]["uct"]["url"] == "/morning-wire"
        assert phone[0]["uct"]["kind"] == "morning_wire"

    def test_quiet_hours_hold_the_phone_back_but_the_bell_still_records(self, env, phone):
        ap.set_prefs(env["people"]["pat"], quiet_hours={"enabled": True, "start": "00:00", "end": "23:59",
                                                        "tz": "America/New_York"})
        _wire_push(env)
        assert phone == []
        assert [b["type"] for b in _to(env, "pat")[1]] == ["morning_wire_published"]


# ── the desktop toast: the bell row it reads ────────────────────────────────────────────────────────────────────

def test_the_desktop_toast_opens_the_screen_and_draws_no_buttons(env):
    """The desktop shell toasts each new bell row (AlertBell `alert-notify`) and opens `data.research_url`; its buttons
    are `for_bell_row`'s. These name no ticker, so there is no chart to view and no button: the tap is the action."""
    from api.services import app_alert_actions
    _seed_yesterday(env)
    _wire_push(env, leadership=[{"sym": s} for s in TWENTY[:19] + ["NVDA"]])
    rows = alerts.get_alerts(20, user_id=env["people"]["pat"])
    mine = {r["type"]: r for r in rows if r["type"] in ("morning_wire_published", "uct20_change")}
    assert set(mine) == {"morning_wire_published", "uct20_change"}
    assert mine["morning_wire_published"]["data"]["research_url"] == "/morning-wire"
    assert mine["uct20_change"]["data"]["research_url"] == "/uct-20"
    for r in mine.values():
        assert app_alert_actions.for_bell_row(r) is None
        assert r["read"] is False and r["user_id"] == env["people"]["pat"]
    assert all(r["user_id"] != env["people"]["fay"] for r in env["bells"])


# ── Community replies and mentions ──────────────────────────────────────────────────────────────────────────────

def _doc(text, mention=None):
    content = [{"type": "text", "text": text}]
    if mention:
        content.append({"type": "userMention", "attrs": {"userId": mention, "label": "x"}})
    return json.dumps({"type": "doc", "content": [{"type": "paragraph", "content": content}]})


@pytest.fixture
def floor(env, monkeypatch, tmp_path):
    monkeypatch.setenv("COMMUNITY_DB_PATH", str(tmp_path / "community.db"))
    monkeypatch.setenv("COMMUNITY_ENABLED", "1")
    monkeypatch.setenv("COMMUNITY_CHAT_ENABLED", "1")
    from api.services import community_store
    community_store._init_db()
    from api.routers import community
    monkeypatch.setattr(community, "_notify_offline_mentions", lambda ids, sender, slug: None)
    from api.main import app
    from api.middleware.auth_middleware import get_current_user, get_current_user_with_plan
    users = {n: {"id": uid, "email": f"{n}@x.test", "display_name": n.capitalize(), "role": "member",
                 "plan": "pro", "email_verified": True} for n, uid in env["people"].items()}
    for u in users.values():
        community_store.set_ack(u["id"])

    def as_(who):
        app.dependency_overrides[get_current_user] = lambda: users[who]
        app.dependency_overrides[get_current_user_with_plan] = lambda: users[who]
        return TestClient(app)

    for who in ("pat", "ann", "fay"):
        ap.set_prefs(env["people"][who], categories={"community": True})
    yield {"as": as_, "store": community_store, **env}
    app.dependency_overrides.clear()


def _comment(floor, who, tid, text="nice read on NVDA", parent=None):
    r = floor["as"](who).post(f"/api/community/floor/threads/{tid}/posts",
                              json={"body": _doc(text), "parent_post_id": parent})
    assert r.status_code == 200, r.text
    return r.json()["id"]


class TestCommunity:
    def test_a_comment_on_my_post_reaches_me_on_both_legs_with_the_post_link(self, floor):
        tid = floor["store"].create_floor_thread(floor["people"]["pat"], "Pat's post", body=_doc("x"))
        _comment(floor, "ann", tid)
        pushes, bells = _to(floor, "pat")
        assert [(p["category"], p["url"], p["title"]) for p in pushes] == \
            [("community", f"/community?thread={tid}", "Ann commented on your post")]
        assert pushes[0]["body"] == "nice read on NVDA"
        assert [b["type"] for b in bells] == ["community_reply"]
        assert bells[0]["data"]["research_url"] == f"/community?thread={tid}"

    def test_a_reply_reaches_the_comments_author_not_the_posts(self, floor):
        tid = floor["store"].create_floor_thread(floor["people"]["pat"], "Pat's post", body=_doc("x"))
        cid = _comment(floor, "ann", tid)
        floor["pushes"].clear()
        _comment(floor, "fay", tid, text="agreed", parent=cid)
        assert [p["title"] for p in _to(floor, "ann")[0]] == ["Fay replied to your comment"]
        assert _to(floor, "pat")[0] == []

    def test_never_my_own_comment(self, floor):
        tid = floor["store"].create_floor_thread(floor["people"]["pat"], "Pat's post", body=_doc("x"))
        _comment(floor, "pat", tid)
        assert floor["pushes"] == [] and floor["bells"] == []

    def test_never_from_someone_i_blocked_even_with_block_reads_off(self, floor):
        tid = floor["store"].create_floor_thread(floor["people"]["pat"], "Pat's post", body=_doc("x"))
        floor["store"].block_member(floor["people"]["pat"], floor["people"]["ann"])
        _comment(floor, "ann", tid)
        assert floor["pushes"] == [] and floor["bells"] == []

    def test_off_by_default_until_the_member_turns_it_on(self, floor):
        ap.set_prefs(floor["people"]["pat"], categories={"community": False})
        tid = floor["store"].create_floor_thread(floor["people"]["pat"], "Pat's post", body=_doc("x"))
        _comment(floor, "ann", tid)
        assert floor["pushes"] == []
        assert ap.CATEGORIES["community"]["default"] is False

    def test_a_busy_thread_is_one_notification_per_window(self, floor):
        tid = floor["store"].create_floor_thread(floor["people"]["pat"], "Pat's post", body=_doc("x"))
        for _ in range(4):
            _comment(floor, "ann", tid)
        _comment(floor, "fay", tid)
        assert len(_to(floor, "pat")[0]) == 1

    def test_the_hourly_cap(self, env):
        ps._reset_throttle_for_tests()
        got = [ps._throttle_ok("m", f"t{i}", now=1000.0 + i) for i in range(ps.COMMUNITY_HOURLY_MAX + 3)]
        assert got.count(True) == ps.COMMUNITY_HOURLY_MAX
        assert ps._throttle_ok("m", "t-new", now=1000.0 + 3700) is True     # the hour has passed

    def test_a_held_post_and_a_muted_author_notify_nobody(self, floor):
        s = floor["store"]
        tid = s.create_floor_thread(floor["people"]["pat"], "Pat's post", body=_doc("x"))
        pid = s.create_floor_post(tid, floor["people"]["ann"], _doc("held words"))
        s.hold_item("post", pid)
        assert ps.run_floor_post(kind="comment", actor_id=floor["people"]["ann"], target_id=floor["people"]["pat"],
                                 thread_id=tid, post_id=pid) == "gone"
        pid2 = s.create_floor_post(tid, floor["people"]["ann"], _doc("live words"))
        s.set_muted(floor["people"]["ann"], True)
        assert ps.run_floor_post(kind="comment", actor_id=floor["people"]["ann"], target_id=floor["people"]["pat"],
                                 thread_id=tid, post_id=pid2) == "refused"
        assert floor["pushes"] == []

    def test_chat_a_mention_and_a_reply_each_once_and_never_myself(self, floor):
        pat, ann, fay = (floor["people"][k] for k in ("pat", "ann", "fay"))
        r = floor["as"]("pat").post("/api/community/chat/channels/trading-floor/messages", json={"body": _doc("gm")})
        assert r.status_code == 200, r.text
        parent = r.json()["id"]
        floor["pushes"].clear()
        body = json.dumps({"type": "doc", "content": [{"type": "paragraph", "content": [
            {"type": "text", "text": "watching it"},
            {"type": "userMention", "attrs": {"userId": pat, "label": "p"}},
            {"type": "userMention", "attrs": {"userId": fay, "label": "f"}},
            {"type": "userMention", "attrs": {"userId": ann, "label": "a"}}]}]})
        r = floor["as"]("ann").post("/api/community/chat/channels/trading-floor/messages",
                                    json={"body": body, "reply_to_message_id": parent})
        assert r.status_code == 200, r.text
        assert [p["title"] for p in _to(floor, "pat")[0]] == ["Ann replied to you in #trading-floor"]
        assert [p["title"] for p in _to(floor, "fay")[0]] == ["Ann mentioned you in #trading-floor"]
        assert _to(floor, "ann")[0] == []
        assert {b["type"] for b in floor["bells"]} == {"community_reply", "community_mention"}
        assert all(p["url"] == "/community" for p in floor["pushes"])

    def test_chat_skips_a_member_watching_live(self, floor, monkeypatch):
        monkeypatch.setattr(ps, "_watching_live", lambda: {floor["people"]["fay"]})
        body = _doc("hey", mention=floor["people"]["fay"])
        r = floor["as"]("ann").post("/api/community/chat/channels/trading-floor/messages", json={"body": body})
        assert r.status_code == 200, r.text
        assert _to(floor, "fay") == ([], [])

    def test_the_kill_switch(self, floor, monkeypatch):
        monkeypatch.setenv(ps.COMMUNITY_ENV, "0")
        assert ps.has_sender("community") is False
        tid = floor["store"].create_floor_thread(floor["people"]["pat"], "Pat's post", body=_doc("x"))
        _comment(floor, "ann", tid)
        assert floor["pushes"] == []


# ── the parts underneath ────────────────────────────────────────────────────────────────────────────────────────

def test_the_audience_is_the_paid_gate(env):
    with auth_db.get_connection() as c:
        c.execute("INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?,?,?,?,?)",
                  ("u-boss", "boss@x.test", "x", "admin", "2020-01-01"))
    got = set(ps.paid_members())
    assert {env["people"]["pat"], env["people"]["ann"], "u-boss"} <= got
    assert env["people"]["fay"] not in got


def test_the_ledger_claims_once_and_forgets_old_events(env):
    assert ps.claim("morning_wire", "2026-12-22", now=1_000_000) is True
    assert ps.claim("morning_wire", "2026-12-22", now=1_000_001) is False
    assert ps.claim("uct20", "2026-12-22", now=1_000_001) is True
    later = 1_000_000 + (ps.LEDGER_KEEP_DAYS + 1) * 86400
    assert ps.claim("x", "y", now=later) is True
    assert ps.claim("morning_wire", "2026-12-22", now=later) is True


def test_has_sender_only_for_the_three(monkeypatch):
    for k in (ps.MORNING_WIRE_ENV, ps.UCT20_ENV, ps.COMMUNITY_ENV):
        monkeypatch.delenv(k, raising=False)
    assert {c for c in ap.CATEGORIES if ps.has_sender(c)} == {"morning_wire", "uct20", "community"}
    assert ps.CATEGORIES <= set(ap.CATEGORIES)


def test_the_hooks_never_raise(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("x")
    monkeypatch.setattr(ps, "_submit", boom)
    assert ps.on_wire_push({"date": "x"}) is False
    assert ps.on_floor_post(kind="comment", actor_id="a", target_id="b", thread_id=1, post_id=1) is False
    assert ps.on_chat_message(actor_id="a", channel_slug="trading-floor", message_id=1) is False


# ── the Community throttle is ONE count for every process (Lane E2, 2026-12-23) ───────────────────────────────────
# Web runs four processes (serve_dual: a leader and three followers) and restarts on every deploy. The throttle was
# two dicts in memory, so each process (and each deploy) had its own window and its own hourly cap. These tests ask
# a SECOND copy of the module (a fresh process's state) and a real second Python process: with the in-memory version
# each of them passes a send the first one already used.

def _fresh_module_copy():
    """push_senders as another process would have it: its own module-level state, the same auth.db."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("push_senders_other_process", ps.__file__)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class TestCommunityThrottleIsShared:
    def test_a_second_process_sees_the_conversation_window(self, env):
        ps._reset_throttle_for_tests()
        other = _fresh_module_copy()
        assert ps._throttle_ok("m", "thread:1", now=5000.0) is True
        assert other._throttle_ok("m", "thread:1", now=5001.0) is False      # same member, same conversation
        assert other._throttle_ok("m", "thread:2", now=5002.0) is True       # another conversation is its own
        assert ps._throttle_ok("m", "thread:2", now=5003.0) is False
        assert ps._throttle_ok("m", "thread:1", now=5000.0 + ps.COMMUNITY_CONVERSATION_SECONDS) is True

    def test_the_hourly_cap_is_one_cap_across_processes_and_a_restart(self, env):
        ps._reset_throttle_for_tests()
        half = ps.COMMUNITY_HOURLY_MAX // 2
        a = [ps._throttle_ok("m", f"a{i}", now=9000.0 + i) for i in range(half)]
        restarted = _fresh_module_copy()                                        # a deploy: new process, empty memory
        b = [restarted._throttle_ok("m", f"b{i}", now=9100.0 + i) for i in range(ps.COMMUNITY_HOURLY_MAX)]
        assert a.count(True) + b.count(True) == ps.COMMUNITY_HOURLY_MAX
        assert ps._throttle_ok("x", "a0", now=9200.0) is True                  # another member has their own cap

    def test_a_real_second_python_process_is_refused(self, env, tmp_path):
        import subprocess
        import sys
        ps._reset_throttle_for_tests()
        assert ps._throttle_ok("m", "thread:9", now=7000.0) is True
        code = ("from api.services import push_senders as ps;"
                "print(ps._throttle_ok('m', 'thread:9', now=7010.0), ps._throttle_ok('m', 'thread:10', now=7011.0))")
        out = subprocess.run([sys.executable, "-c", code], cwd=str(Path(__file__).resolve().parents[1]),
                             env={**os.environ, "AUTH_DB_PATH": auth_db._DB_PATH}, capture_output=True, text=True,
                             timeout=120)
        assert out.returncode == 0, out.stderr[-2000:]
        assert out.stdout.strip().splitlines()[-1] == "False True"

    def test_old_sends_are_pruned_and_the_rows_carry_no_words(self, env):
        ps._reset_throttle_for_tests()
        assert ps._throttle_ok("m", "thread:1", now=1000.0) is True
        assert ps._throttle_ok("m", "thread:2", now=1000.0 + 4000) is True      # prunes the first, an hour gone
        with auth_db.get_connection() as c:
            rows = [tuple(r) for r in c.execute("SELECT user_id, conversation FROM push_community_sends")]
            cols = [r[1] for r in c.execute("PRAGMA table_info(push_community_sends)")]
        assert rows == [("m", "thread:2")]
        assert cols == ["user_id", "conversation", "sent_at"]

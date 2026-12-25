"""Lane E2: the "which notifications" switches on the website and the desktop app (Settings > Notifications).

What this file makes impossible:
  1. Two sources of truth: a switch set here must be the phone app's switch (`/api/app/push/prefs`), and the other
     way round. Read through BOTH doors on one database.
  2. A switch for something nothing sends: a kind whose sender's kill switch is off is not listed and cannot be set.
  3. A switch that changes nothing on the surface it is drawn on: browser push (the web and desktop leg) answers to
     it, through the one push door `push_fanout.dispatch`, on the dark path production runs today.
  4. The page going dark with the phone app: the routes answer while APP_PUSH_ENABLED is unset.
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.services import app_push as ap, auth_db, push_fanout as pf, push_senders as ps, web_push as wp

PAID = {"id": "u1", "role": "user", "plan": "pro", "email": "m@example.com"}
FREE = {"id": "u2", "role": "user", "plan": "free", "email": "f@example.com"}


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.setattr(ap, "_ensured", set())
    monkeypatch.setattr(wp, "_ensured", set())
    for k in ("APP_PUSH_ENABLED", ps.MORNING_WIRE_ENV, ps.UCT20_ENV, ps.COMMUNITY_ENV, wp.ENABLED_ENV):
        monkeypatch.delenv(k, raising=False)


def _client(user=PAID, *, with_app_push=False):
    from api.routers import notification_kinds
    app = FastAPI()
    app.include_router(notification_kinds.router)
    if with_app_push:
        from api.routers import app_push
        app.include_router(app_push.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app)


def _by_id(body):
    return {k["id"]: k for k in body["kinds"]}


def test_lists_every_offered_kind_with_its_default_in_catalogue_order():
    r = _client().get("/api/notifications/kinds")
    assert r.status_code == 200
    kinds = r.json()["kinds"]
    assert [k["id"] for k in kinds] == list(ap.offered_categories())
    got = _by_id(r.json())
    for wanted in ("morning_wire", "uct20", "community", "price_alerts", "scan_alerts"):
        assert wanted in got, wanted
    assert got["community"]["on"] is False and got["morning_wire"]["on"] is True
    assert got["morning_wire"]["label"] == ap.CATEGORIES["morning_wire"]["label"]


def test_one_source_of_truth_with_the_phone_app(monkeypatch):
    monkeypatch.setenv("APP_PUSH_ENABLED", "1")
    c = _client(with_app_push=True)
    r = c.put("/api/notifications/kinds", json={"categories": {"community": True, "uct20": False}})
    assert r.status_code == 200
    assert _by_id(r.json())["community"]["on"] is True and _by_id(r.json())["uct20"]["on"] is False
    phone = c.get("/api/app/push/prefs").json()["categories"]
    assert phone["community"] is True and phone["uct20"] is False
    c.put("/api/app/push/prefs", json={"categories": {"uct20": True}})
    assert _by_id(c.get("/api/notifications/kinds").json())["uct20"]["on"] is True
    assert ps.wants("u1", "community") is True                       # the senders read the same row


def test_a_kind_whose_sender_is_switched_off_is_not_offered_or_settable(monkeypatch):
    monkeypatch.setenv(ps.COMMUNITY_ENV, "0")
    c = _client()
    assert "community" not in _by_id(c.get("/api/notifications/kinds").json())
    assert c.put("/api/notifications/kinds", json={"categories": {"community": True}}).status_code == 400
    assert ap.get_prefs("u1")["categories"]["community"] is False    # nothing was written
    assert c.put("/api/notifications/kinds", json={"categories": {"no_such": True}}).status_code == 400


def test_answers_while_the_phone_app_is_dark_and_is_paid_gated():
    assert not ap.is_enabled()
    assert _client().get("/api/notifications/kinds").status_code == 200
    assert _client(FREE).get("/api/notifications/kinds").status_code == 402
    assert _client(FREE).put("/api/notifications/kinds", json={"categories": {"uct20": False}}).status_code == 402


def test_mounted_on_the_real_app():
    from api.main import app
    paths = {(m, r.path) for r in app.routes for m in getattr(r, "methods", ())}
    assert ("GET", "/api/notifications/kinds") in paths and ("PUT", "/api/notifications/kinds") in paths


# ── the switch holds browser push (the web and desktop leg) ────────────────────────────────────────────────────

class _Inline:
    def submit(self, fn, *a):
        fn(*a)


def _arm_web(monkeypatch):
    monkeypatch.setenv(wp.ENABLED_ENV, "1")
    monkeypatch.setattr(wp, "vapid_config", lambda: {"public_key": "k", "private_key": "p", "subject": "s"})
    monkeypatch.setattr(wp, "_get_executor", lambda: _Inline())
    monkeypatch.setattr(wp, "list_subscriptions",
                        lambda uid: [{"endpoint": "https://fcm.googleapis.com/x", "endpoint_hash": "h",
                                      "p256dh": "a", "auth": "b"}])
    sent = []
    monkeypatch.setattr(wp, "encrypt", lambda payload, p, a: payload)
    monkeypatch.setattr(wp, "vapid_jwt", lambda *a: "jwt")
    monkeypatch.setattr(wp, "_post", lambda ep, body, headers: sent.append(ep) or 201)
    monkeypatch.setattr(wp, "_stamp", lambda h, s: None)
    return sent


def test_browser_push_answers_to_the_switch(monkeypatch):
    sent = _arm_web(monkeypatch)
    assert pf.dispatch("u1", "T", "B", url="/x", category="price_alerts") is True
    assert len(sent) == 1                                            # on by default: sent
    _client().put("/api/notifications/kinds", json={"categories": {"price_alerts": False}})
    pf.dispatch("u1", "T", "B", url="/x", category="price_alerts")
    assert len(sent) == 1                                            # off: nothing more
    pf.dispatch("u1", "T", "B", url="/x", category="catalysts")
    assert len(sent) == 2                                            # another kind is its own switch


def test_community_browser_push_is_off_until_the_member_turns_it_on(monkeypatch):
    sent = _arm_web(monkeypatch)
    pf.dispatch("u1", "T", "B", category="community")
    assert sent == []
    _client().put("/api/notifications/kinds", json={"categories": {"community": True}})
    pf.dispatch("u1", "T", "B", category="community")
    assert len(sent) == 1


def test_the_test_push_the_member_asks_for_is_not_held_by_a_switch(monkeypatch):
    sent = _arm_web(monkeypatch)
    for c in ap.CATEGORIES:
        ap.set_prefs("u1", categories={c: False})
    out = wp.send_to_user("u1", b"{}", wp.vapid_config())
    assert out["sent"] == 1 and len(sent) == 1

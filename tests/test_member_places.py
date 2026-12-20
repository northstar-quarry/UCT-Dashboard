"""Lane Y4 (2026-12-20, owner decision D5): the member's last places, for "Pick up where you left off".

The record and its privacy rules: api/services/member_places.py. Here:
* the URL allow-list: a place is a VIEW URL rebuilt from known parts, never the address bar (no token survives);
* the record: per device class the newest 10, one row per place per device, 30 days;
* the read: other devices only, newest first, one per URL, minus what this device opened since;
* the opt-out stops recording AND deletes; deleting the account deletes the rows (the FK cascade);
* the routes act as the session's member only.
"""
from __future__ import annotations

import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import member_places as mp

NOW = 1_800_000_000
DESK = "desk-0123456789"
PHONE = "phone-0123456789"


@pytest.fixture(autouse=True)
def _fresh():
    from api.services.auth_db import init_db
    init_db()
    mp._reset_for_tests()
    yield
    mp._reset_for_tests()


def _member():
    from api.services.auth_service import create_session, create_user
    user = create_user(f"places_{uuid.uuid4().hex}@example.com", "password123")
    return user, create_session(user["id"])


def _rec(uid, url, *, dev=DESK, cls="desktop", client="browser", title=None, at=NOW):
    return mp.record(uid, device_id=dev, device_class=cls, client=client, url=url, title=title, now=at)


# ── the view URL ──────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("raw, want", [
    ("/charts?sym=nvda&tf=D", "/charts?sym=NVDA&tf=D"),
    ("/charts?symbol=NVDA&tf=15&alert=a1&token=SECRET", "/charts?sym=NVDA&tf=15"),
    ("/charts", "/charts"),
    ("/research/NVDA", "/research/NVDA"),
    ("/research/BRK.B?utm=x", "/research/BRK.B"),
    ("/morning-wire#top-picks", "/morning-wire#top-picks"),
    ("/morning-wire?date=2026-12-18&auth=abc#top-picks", "/morning-wire?date=2026-12-18#top-picks"),
    ("/morning-wire?date=2026-13-45", "/morning-wire"),
    ("/journal/notebook?note=n_123&x=1", "/journal/notebook?note=n_123"),
    ("/options-flow?ticker=nvda&view=gex&apiKey=k", "/options-flow?view=gex&ticker=NVDA"),
    ("/today/", "/today"),
    ("/breadth#Bad Anchor!", "/breadth"),
])
def test_a_place_is_a_rebuilt_view_url(raw, want):
    got = mp.place_url(raw)
    assert got is not None and (got == want or sorted(got.split("?")[1].split("&")) == sorted(want.split("?")[1].split("&")))
    assert "SECRET" not in got and "token" not in got and "auth=" not in got and "apiKey" not in got


@pytest.mark.parametrize("raw", [
    "/", "", None, 42, "https://evil.example/charts", "//evil.example/charts", "/a\\b",
    "/login", "/login?next=/charts", "/smoke-login#token=abc", "/share/abc123", "/s/abc", "/checkout",
    "/billing", "/reset-password", "/verify-email", "/subscribe", "/admin", "/admin/users", "/settings/privacy",
    "/device-login", "/oauth/callback", "/" + "a" * 60, "/x/y/z/w/v",
])
def test_never_a_place(raw):
    assert mp.place_url(raw) is None


# ── the record ────────────────────────────────────────────────────────────────────────────────────

def test_record_then_read_from_another_device():
    u, _ = _member()
    assert _rec(u["id"], "/charts?sym=NVDA&tf=D", title="NVDA 1D chart")["recorded"] is True
    out = mp.recent(u["id"], PHONE, now=NOW + 300)
    assert out["enabled"] is True
    assert out["places"] == [{"url": "/charts?sym=NVDA&tf=D", "title": "NVDA 1D chart", "at": NOW,
                              "device_class": "desktop", "client": "browser", "device_label": "your computer"}]
    assert mp.recent(u["id"], DESK, now=NOW + 300)["places"] == [], "a device is never offered its own place"


def test_the_same_place_again_moves_its_time_not_a_second_row():
    u, _ = _member()
    _rec(u["id"], "/charts?sym=NVDA", at=NOW)
    _rec(u["id"], "/charts?sym=NVDA", at=NOW + 60, title="NVDA again")
    rows = mp.export_rows(u["id"])
    assert len(rows) == 1 and rows[0]["at"] == NOW + 60 and rows[0]["title"] == "NVDA again"


def test_the_newest_ten_per_device_class_are_kept():
    u, _ = _member()
    for i in range(14):
        _rec(u["id"], f"/research/T{i}", at=NOW + i)
    _rec(u["id"], "/charts?sym=AMD", dev=PHONE, cls="phone", client="ios", at=NOW)
    rows = mp.export_rows(u["id"])
    desk = [r for r in rows if r["device_class"] == "desktop"]
    assert len(desk) == mp.KEEP_PER_CLASS
    assert {r["url"] for r in desk} == {f"/research/T{i}" for i in range(4, 14)}
    assert [r["url"] for r in rows if r["device_class"] == "phone"] == ["/charts?sym=AMD"], \
        "one class's cap never evicts another class's places"


def test_rows_older_than_thirty_days_are_swept_and_never_read():
    u, _ = _member()
    old = NOW - (mp.RETENTION_DAYS + 1) * 86400
    _rec(u["id"], "/research/OLD", at=old)
    other, _ = _member()
    _rec(other["id"], "/research/OLD", at=old)
    _rec(u["id"], "/research/NEW", at=NOW)
    assert [r["url"] for r in mp.export_rows(u["id"])] == ["/research/NEW"]
    assert mp.export_rows(other["id"]) == [], "the sweep covers every member, not only the writer"


@pytest.mark.parametrize("kw, reason", [
    ({"dev": "short"}, "device"), ({"dev": "bad id with spaces"}, "device"),
    ({"cls": "watch"}, "device_class"),
])
def test_bad_device_fields_record_nothing(kw, reason):
    u, _ = _member()
    out = _rec(u["id"], "/charts?sym=NVDA", **kw)
    assert out == {"recorded": False, "reason": reason}
    assert mp.export_rows(u["id"]) == []


def test_an_unknown_client_is_a_browser_and_a_missing_title_is_the_path():
    u, _ = _member()
    _rec(u["id"], "/breadth#daily", client="toaster", title="   ")
    assert mp.export_rows(u["id"])[0] | {} == {"url": "/breadth#daily", "title": "/breadth", "at": NOW,
                                                "device_class": "desktop", "client": "browser"}


# ── the read ──────────────────────────────────────────────────────────────────────────────────────

def test_read_is_newest_first_one_per_url_limited_and_windowed():
    u, _ = _member()
    _rec(u["id"], "/research/A", at=NOW - 13 * 3600)                      # outside the 12 h window
    _rec(u["id"], "/research/B", at=NOW - 60)
    _rec(u["id"], "/research/B", dev="tablet-0123456789", cls="tablet", client="ios", at=NOW - 30)
    _rec(u["id"], "/research/C", at=NOW - 20)
    _rec(u["id"], "/research/D", at=NOW - 10)
    _rec(u["id"], "/research/E", at=NOW - 5)
    places = mp.recent(u["id"], PHONE, now=NOW)["places"]
    assert [p["url"] for p in places] == ["/research/E", "/research/D", "/research/C"]
    every = mp.recent(u["id"], PHONE, limit=10, now=NOW)["places"]
    assert [p["url"] for p in every] == ["/research/E", "/research/D", "/research/C", "/research/B"]
    assert every[3]["device_label"] == "your iPad", "the newest of a URL's rows names its device"


def test_a_place_this_device_opened_since_is_not_offered():
    u, _ = _member()
    _rec(u["id"], "/research/NVDA", at=NOW - 100)
    _rec(u["id"], "/research/NVDA", dev=PHONE, cls="phone", client="ios", at=NOW - 50)
    assert mp.recent(u["id"], PHONE, now=NOW)["places"] == []
    _rec(u["id"], "/research/NVDA", at=NOW - 10)                            # the desktop went back to it
    assert [p["url"] for p in mp.recent(u["id"], PHONE, now=NOW)["places"]] == ["/research/NVDA"]


@pytest.mark.parametrize("client, cls, label", [
    ("ios", "phone", "your iPhone"), ("ios", "tablet", "your iPad"), ("android", "phone", "your Android phone"),
    ("android", "tablet", "your Android tablet"), ("desktop", "desktop", "the desktop app"),
    ("browser", "desktop", "your computer"), ("browser", "phone", "your phone"), ("browser", "tablet", "your tablet"),
])
def test_device_labels(client, cls, label):
    assert mp._label(client, cls) == label


def test_members_never_see_each_others_places():
    a, _ = _member()
    b, _ = _member()
    _rec(a["id"], "/research/NVDA")
    assert mp.recent(b["id"], PHONE, now=NOW)["places"] == []


# ── the opt-out and the account ───────────────────────────────────────────────────────────────────

def test_opting_out_deletes_every_place_and_stops_recording_and_reading():
    u, _ = _member()
    _rec(u["id"], "/research/NVDA")
    _rec(u["id"], "/charts?sym=AMD", dev=PHONE, cls="phone")
    assert mp.set_enabled(u["id"], False) == {"enabled": False}
    assert mp.export_rows(u["id"]) == []
    assert mp.is_enabled(u["id"]) is False
    assert _rec(u["id"], "/research/TSLA") == {"recorded": False, "reason": "off"}
    assert mp.export_rows(u["id"]) == []
    assert mp.recent(u["id"], PHONE, now=NOW) == {"enabled": False, "places": []}
    mp.set_enabled(u["id"], True)
    assert _rec(u["id"], "/research/TSLA")["recorded"] is True


def test_deleting_the_account_deletes_its_places_and_its_switch():
    from api.routers.auth import _cascade_delete_user
    from api.services.auth_db import get_connection
    u, _ = _member()
    other, _ = _member()
    _rec(u["id"], "/research/NVDA")
    _rec(u["id"], "/charts?sym=AMD", dev=PHONE, cls="phone")
    _rec(other["id"], "/research/NVDA")
    conn = get_connection()
    try:
        conn.execute("INSERT INTO member_places_off (user_id, at) VALUES (?, ?)", (u["id"], NOW))
        conn.commit()
        _cascade_delete_user(conn, u["id"])
        left = conn.execute("SELECT COUNT(*) FROM member_places WHERE user_id = ?", (u["id"],)).fetchone()[0]
        off = conn.execute("SELECT COUNT(*) FROM member_places_off WHERE user_id = ?", (u["id"],)).fetchone()[0]
    finally:
        conn.close()
    assert (left, off) == (0, 0)
    assert len(mp.export_rows(other["id"])) == 1, "another member's places are untouched"


def test_both_tables_reference_the_account_row():
    """The cascade finds tables by their foreign key to users(id): without it, deletion would leave the rows."""
    from api.services.auth_db import get_connection
    mp.is_enabled("x")
    conn = get_connection()
    try:
        for t in ("member_places", "member_places_off"):
            fks = conn.execute(f'PRAGMA foreign_key_list("{t}")').fetchall()
            assert any(fk[2] == "users" and fk[3] == "user_id" for fk in fks), t
    finally:
        conn.close()


# ── the routes ────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def client():
    from api.routers import member_places as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    return TestClient(app)


def test_routes_are_the_sessions_member_only(client):
    u, tok = _member()
    v, tok_v = _member()
    assert client.get("/api/me/places").status_code == 401
    assert client.post("/api/me/places", json={"device_id": DESK, "device_class": "desktop",
                                               "url": "/research/NVDA"}).status_code == 401
    r = client.post("/api/me/places", cookies={"uct_session": tok},
                    headers={"user-agent": "Mozilla/5.0 Electron/30"},
                    json={"device_id": DESK, "device_class": "desktop", "url": "/charts?sym=NVDA&tf=D&token=x",
                          "title": "NVDA 1D chart", "user_id": v["id"]})
    assert r.status_code == 200 and r.json() == {"recorded": True}
    assert r.headers["cache-control"] == "no-store"
    got = client.get(f"/api/me/places?device_id={PHONE}", cookies={"uct_session": tok}).json()
    assert [(p["url"], p["client"], p["device_label"]) for p in got["places"]] == \
        [("/charts?sym=NVDA&tf=D", "desktop", "the desktop app")]
    assert client.get(f"/api/me/places?device_id={PHONE}", cookies={"uct_session": tok_v}).json()["places"] == [], \
        "a body naming another member writes as the session's member, never theirs"


def test_a_place_we_do_not_keep_is_a_quiet_no(client):
    _, tok = _member()
    r = client.post("/api/me/places", cookies={"uct_session": tok},
                    json={"device_id": DESK, "device_class": "desktop", "url": "/login?next=/charts"})
    assert r.status_code == 200 and r.json() == {"recorded": False, "reason": "url"}


def test_the_settings_switch(client):
    u, tok = _member()
    c = {"uct_session": tok}
    assert client.get("/api/me/places/settings", cookies=c).json() == {"enabled": True, "retention_days": 30}
    client.post("/api/me/places", cookies=c, json={"device_id": DESK, "device_class": "desktop", "url": "/research/A"})
    assert client.put("/api/me/places/settings", cookies=c, json={"enabled": False}).json() == \
        {"enabled": False, "retention_days": 30}
    assert mp.export_rows(u["id"]) == []
    assert client.get("/api/me/places", cookies=c).json() == {"enabled": False, "places": []}
    assert client.put("/api/me/places/settings", cookies=c, json={"enabled": "maybe"}).status_code == 422

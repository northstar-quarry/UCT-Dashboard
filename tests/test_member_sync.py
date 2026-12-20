"""Lane X2: the member's change counter and the freshness probe (api/services/member_sync.py).

Every case drives the REAL schema (auth_db.init_db on a fresh file) and the real writers: set_user_preference,
delete_user_preference, the flagged-list sync, a watchlist edit, and the router's POST / GET. The counter is SQLite
triggers, so a writer nobody edited is covered too (the journal tour merge writes raw SQL: covered by the trigger).
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import auth as auth_router
from api.services import auth_db, auth_service, member_sync, watchlist_service
from tests.authclients import PAID_MEMBER, authorize

UID = PAID_MEMBER["id"]
IPHONE = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) "
          "Mobile/15E148 UCTApp/ios/0.1.0")


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth.db"))
    monkeypatch.delenv("MEMBER_SYNC_TRIGGERS", raising=False)
    monkeypatch.delenv("MEMBER_SYNC_PROBE_ENABLED", raising=False)
    auth_db.init_db()
    # the router's caller is PAID_MEMBER; watchlists name a real users row
    u = auth_service.create_user("sync-member@example.test", "pw-123456!")
    conn = auth_db.get_connection()
    try:
        conn.execute("UPDATE users SET id = ? WHERE id = ?", (UID, u["id"]))
        conn.commit()
    finally:
        conn.close()
    yield


def _changes(**kw):
    conn = auth_db.get_connection()
    try:
        return member_sync.changes(conn, UID, **kw)
    finally:
        conn.close()


def _client():
    app = FastAPI()
    app.include_router(auth_router.router)
    authorize(app, PAID_MEMBER)
    return TestClient(app)


def test_a_preference_write_is_counted_and_named(db):
    v0 = _changes()["v"]
    auth_service.set_user_preference(UID, "today_layout", '{"a":1}')
    out = _changes(since=v0)
    assert out["changed"] == ["today_layout"] and out["v"] > v0


def test_writing_the_same_value_back_is_not_a_change(db):
    auth_service.set_user_preference(UID, "theme", "oled")
    v = _changes()["v"]
    auth_service.set_user_preference(UID, "theme", "oled")
    assert _changes(since=v) == {"v": v, "changed": []}


def test_a_delete_is_a_change(db):
    auth_service.set_user_preference(UID, "theme", "oled")
    v = _changes()["v"]
    auth_service.delete_user_preference(UID, "theme")
    assert _changes(since=v)["changed"] == ["theme"]


def test_each_key_is_named_once_however_often_it_changed(db):
    v = _changes()["v"]
    for i in range(5):
        auth_service.set_user_preference(UID, "charts_workspace_groups", f'{{"A":"S{i}"}}')
    auth_service.set_user_preference(UID, "theme", "midnight")
    assert _changes(since=v)["changed"] == ["charts_workspace_groups", "theme"]


def test_another_members_change_is_not_this_members(db):
    v = _changes()["v"]
    auth_service.set_user_preference("someone-else", "theme", "oled")
    assert _changes(since=v)["changed"] == []


def test_flags_and_lists_are_their_own_scopes(db):
    v = _changes()["v"]
    watchlist_service.apply_flagged_ops(UID, ["NVDA"], [])
    assert "@flagged" in _changes(since=v)["changed"]
    v = _changes()["v"]
    wl = watchlist_service.create_watchlist(UID, "Swing")
    assert _changes(since=v)["changed"] == ["@watchlists"]
    v = _changes()["v"]
    watchlist_service.add_item(UID, wl["id"], "AAPL")
    assert _changes(since=v)["changed"] == ["@watchlists"]
    # a writer that touches only the row (a note, a reorder) and not the list is counted by the item triggers
    v = _changes()["v"]
    conn = auth_db.get_connection()
    try:
        conn.execute("UPDATE watchlist_items SET notes = 'breakout' WHERE watchlist_id = ?", (wl["id"],))
        conn.commit()
    finally:
        conn.close()
    assert _changes(since=v)["changed"] == ["@watchlists"]


def test_the_first_probe_asks_by_time(db):
    auth_service.set_user_preference(UID, "theme", "oled")
    assert "theme" in _changes(at=0)["changed"]
    assert _changes(at=2**62)["changed"] == []


def test_a_long_list_is_paged(db):
    v = _changes()["v"]
    conn = auth_db.get_connection()
    try:
        for i in range(member_sync.MAX_CHANGED + 5):
            conn.execute("INSERT INTO user_preferences (id, user_id, pref_key, pref_value) VALUES (?, ?, ?, ?)",
                         (f"id{i}", UID, f"k{i:03d}", "x"))
        conn.commit()
    finally:
        conn.close()
    first = _changes(since=v)
    assert first["more"] is True and len(first["changed"]) == member_sync.MAX_CHANGED
    rest = _changes(since=first["v"])
    assert len(rest["changed"]) == 5 and "more" not in rest


def test_the_router_stamps_who_made_the_change_and_the_probe_says_so(db):
    c = _client()
    v = c.get("/api/auth/preferences/version").json()["v"]
    r = c.post("/api/auth/preferences", json={"key": "charts_workspace_groups", "value": '{"A":"AAPL"}'},
               headers={"user-agent": IPHONE})
    assert r.status_code == 200
    out = c.get(f"/api/auth/preferences/version?since={v}").json()
    assert out["changed"] == ["charts_workspace_groups"]
    assert out["src"] == {"charts_workspace_groups": "iphone"}
    # a later change by a writer that does not stamp (a script, another router) clears the label: never stale words
    auth_service.set_user_preference(UID, "charts_workspace_groups", '{"A":"MSFT"}')
    out = c.get(f"/api/auth/preferences/version?since={v}").json()
    assert "src" not in out


def test_the_kill_switch_answers_404(db, monkeypatch):
    monkeypatch.setenv("MEMBER_SYNC_PROBE_ENABLED", "0")
    assert _client().get("/api/auth/preferences/version").status_code == 404


def test_triggers_off_drops_them_and_on_puts_them_back(db, monkeypatch):
    monkeypatch.setenv("MEMBER_SYNC_TRIGGERS", "0")
    auth_db.init_db()
    v = _changes()["v"]
    auth_service.set_user_preference(UID, "theme", "light")
    assert _changes(since=v)["changed"] == []          # nothing counted: the recovery path
    monkeypatch.setenv("MEMBER_SYNC_TRIGGERS", "1")
    auth_db.init_db()
    auth_service.set_user_preference(UID, "theme", "oled")
    assert _changes(since=v)["changed"] == ["theme"]   # the re-enable path


@pytest.mark.parametrize("ua,want", [
    (IPHONE, "iphone"),
    ("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) UCTApp/ios/0.1.0", "ipad"),
    ("Mozilla/5.0 (Linux; Android 15) UCTApp/android/0.1.0", "android"),
    ("Mozilla/5.0 (Windows NT 10.0) Chrome/130 Electron/33.0.0 Safari/537.36", "desktop"),
    ("Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537.36", "browser"),
    (None, "browser"),
])
def test_client_class(ua, want):
    assert member_sync.client_class(ua) == want

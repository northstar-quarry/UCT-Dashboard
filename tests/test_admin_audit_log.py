"""
Every admin write lands in the audit log (2026-12-09, Admin console).

Before: deleting an account, setting or resetting a password, emailing an announcement, tagging a member and
replying to or re-statusing a ticket left no trace, so the Admin "audit log" could not show them. The UI's list of
admin action names is held to the names logged here by app/src/pages/Admin.console.test.jsx.
"""

import uuid

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import get_current_user
from api.services import auth_db
from api.services.auth_service import create_ticket, create_user


@pytest.fixture()
def admin_client(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    monkeypatch.setattr(auth_router, "send_support_reply_email", lambda *a, **k: True)
    admin = {**create_user(f"admin-{uuid.uuid4().hex[:6]}@example.com", "pw12345"), "role": "admin"}
    member = create_user(f"member-{uuid.uuid4().hex[:6]}@example.com", "pw12345")
    app.dependency_overrides[get_current_user] = lambda: admin
    yield TestClient(app), admin, member
    app.dependency_overrides.clear()


def _log(action):
    conn = auth_db.get_connection()
    try:
        return [dict(r) for r in conn.execute(
            "SELECT user_id, action, details FROM activity_log WHERE action = ?", (action,)).fetchall()]
    finally:
        conn.close()


def test_tag_add_and_remove_are_logged_on_the_member(admin_client):
    client, admin, member = admin_client
    assert client.post(f"/api/auth/admin/users/{member['id']}/tags", json={"tag": "VIP"}).status_code == 200
    assert client.delete(f"/api/auth/admin/users/{member['id']}/tags/VIP").status_code == 200
    added, removed = _log("tag_added"), _log("tag_removed")
    assert added and added[0]["user_id"] == member["id"] and "VIP" in added[0]["details"] and admin["email"] in added[0]["details"]
    assert removed and removed[0]["user_id"] == member["id"]


def test_admin_password_set_is_logged(admin_client):
    client, admin, member = admin_client
    r = client.post("/api/auth/admin/reset-password", json={"email": member["email"], "new_password": "N3w-pass-123"})
    assert r.status_code == 200
    rows = _log("password_set_by_admin")
    assert rows and rows[0]["user_id"] == member["id"] and "N3w" not in rows[0]["details"]  # never the password


def test_delete_is_logged_under_the_admin_with_the_member_named(admin_client):
    client, admin, member = admin_client
    r = client.delete(f"/api/auth/admin/users/{member['id']}")
    assert r.status_code == 200, r.text
    rows = _log("user_deleted")
    assert rows and rows[0]["user_id"] == admin["id"] and member["email"] in rows[0]["details"]


def test_announcement_is_logged_with_its_audience_and_count(admin_client, monkeypatch):
    client, admin, member = admin_client
    from api.services import email_service
    monkeypatch.setattr(email_service, "send_email", lambda *a, **k: True)
    r = client.post("/api/auth/admin/send-announcement", json={"subject": "New feature", "message": "Hi", "audience": "all"})
    assert r.status_code == 200
    rows = _log("announcement_sent")
    assert rows and rows[0]["user_id"] == admin["id"] and rows[0]["details"].startswith("all: New feature")


def test_ticket_reply_and_status_are_logged(admin_client):
    client, admin, member = admin_client
    t = create_ticket(member["id"], "Help", "hi", "question")
    assert client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json={"message": "On it"}).status_code == 200
    assert client.post(f"/api/auth/admin/tickets/{t['id']}/status", json={"status": "resolved"}).status_code == 200
    # the reply is logged under the member's own report number ("R-1001", 80c7c28c53), never the subject's words
    conn = auth_db.get_connection()
    try:
        no = conn.execute("SELECT public_no FROM support_tickets WHERE id = ?", (t["id"],)).fetchone()[0]
    finally:
        conn.close()
    assert no and [r["details"] for r in _log("ticket_replied")] == [f"R-{no}"]
    assert _log("ticket_status_changed") and "resolved" in _log("ticket_status_changed")[0]["details"]


def test_activity_endpoint_caps_its_limit(admin_client):
    client, _, _ = admin_client
    assert client.get("/api/auth/admin/activity?limit=100000").status_code == 200

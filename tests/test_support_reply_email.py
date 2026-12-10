"""
A member hears about a reply from support (2026-12-09, Support rebuild).

Before this, an admin reply reached the member only if they happened to open Support again: no email, no notice.
Now the reply route emails the ticket's owner, once per burst of replies, with the reply quoted (HTML-escaped) and a
link to the conversation. Also pinned here: a member's ticket list names the LAST message even when two land in the
same second (SQLite stamps have one-second resolution; the tie used to pick either).
"""

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import _should_email_reply, get_current_user
from api.services import auth_db, email_service
from api.services.auth_service import add_ticket_message, create_ticket, create_user, get_user_tickets


@pytest.fixture()
def temp_auth_db(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()


@pytest.fixture()
def sent(monkeypatch):
    """Every email the reply route asks for, captured instead of sent."""
    out = []
    monkeypatch.setattr(auth_router, "send_support_reply_email",
                        lambda email, name, subject, text, url: out.append(dict(email=email, name=name, subject=subject, text=text, url=url)) or True)
    return out


@pytest.fixture()
def admin_client(temp_auth_db):
    member = create_user(f"member-{uuid.uuid4().hex[:6]}@example.com", "pw12345", display_name="Pat")
    admin = create_user(f"admin-{uuid.uuid4().hex[:6]}@example.com", "pw12345")
    admin = {**admin, "role": "admin"}
    app.dependency_overrides[get_current_user] = lambda: admin
    yield TestClient(app), member
    app.dependency_overrides.clear()


def _stamp(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S")


NOW = datetime(2026, 12, 9, 15, 0, 0, tzinfo=timezone.utc)


def test_first_reply_emails():
    assert _should_email_reply([{"sender_role": "user", "created_at": _stamp(NOW)}], now=NOW) is True
    assert _should_email_reply([], now=NOW) is True


def test_a_second_reply_in_the_same_burst_does_not():
    recent = [{"sender_role": "user", "created_at": _stamp(NOW - timedelta(hours=1))},
              {"sender_role": "admin", "created_at": _stamp(NOW - timedelta(minutes=3))}]
    assert _should_email_reply(recent, now=NOW) is False


def test_a_reply_after_the_quiet_window_does():
    old = [{"sender_role": "admin", "created_at": _stamp(NOW - timedelta(minutes=11))}]
    assert _should_email_reply(old, now=NOW) is True


def test_a_member_message_between_two_replies_resets_the_burst():
    msgs = [{"sender_role": "admin", "created_at": _stamp(NOW - timedelta(minutes=2))},
            {"sender_role": "user", "created_at": _stamp(NOW - timedelta(minutes=1))}]
    assert _should_email_reply(msgs, now=NOW) is True


def test_the_route_emails_the_owner_with_a_link(admin_client, sent):
    client, member = admin_client
    t = create_ticket(member["id"], "[URGENT] Chart froze", "help", "bug")
    r = client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json={"message": "Fixed, try now."})
    assert r.status_code == 200
    assert len(sent) == 1
    assert sent[0]["email"] == member["email"]
    assert sent[0]["text"] == "Fixed, try now."
    assert sent[0]["url"].endswith(f"/support?t={t['id']}")


def test_the_route_sends_one_email_per_burst(admin_client, sent):
    client, member = admin_client
    t = create_ticket(member["id"], "Question", "help", "question")
    client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json={"message": "One."})
    client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json={"message": "And two."})
    assert [m["text"] for m in sent] == ["One."]


def test_the_email_escapes_what_people_typed(monkeypatch):
    captured = {}
    monkeypatch.setattr(email_service, "send_email", lambda to, subject, html: captured.update(to=to, subject=subject, html=html) or True)
    email_service.send_support_reply_email("m@example.com", "<b>Pat</b>", "[URGENT] <script>x</script>",
                                           "Line one\n<img src=x onerror=alert(1)>", "https://x/support?t=1")
    html = captured["html"]
    assert "<script>" not in html and "<img src=x" not in html and "<b>Pat</b>" not in html
    assert "&lt;img src=x onerror=alert(1)&gt;" in html
    assert "Line one<br>" in html
    assert captured["subject"].startswith("Re: <script>x</script>")  # a subject line is plain text, never HTML
    assert "[URGENT]" not in captured["subject"]


def test_the_last_message_wins_a_same_second_tie(temp_auth_db):
    member = create_user("tie@example.com", "pw12345")
    t = create_ticket(member["id"], "Tie", "first words", "bug")
    add_ticket_message(t["id"], member["id"], "we replied", sender_role="admin")
    conn = auth_db.get_connection()
    try:  # both messages in the same second, as two quick writes are
        conn.execute("UPDATE ticket_messages SET created_at = '2026-12-09 15:00:00' WHERE ticket_id = ?", (t["id"],))
        conn.commit()
    finally:
        conn.close()
    row = next(x for x in get_user_tickets(member["id"]) if x["id"] == t["id"])
    assert row["last_sender"] == "admin"
    assert row["last_message"] == "we replied"

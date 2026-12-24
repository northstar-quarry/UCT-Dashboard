"""
A member hears about a reply from support (2026-12-09, Support rebuild).

Before this, an admin reply reached the member only if they happened to open Support again: no email, no notice.
Now the reply route emails the ticket's owner, once per burst of replies, with the reply quoted (HTML-escaped) and a
link to the conversation. Also pinned here: a member's ticket list names the LAST message even when two land in the
same second (SQLite stamps have one-second resolution; the tie used to pick either).

Release 2 (2026-12-23): the email calls the conversation what the member's own pages call it, its kind and its
number ("Report 1042", "Idea 1042", "Question 1042", "Message 1042"), and never says "ticket", "resolved" or
"in progress". The link is the one it always was.

The fix round of 2026-12-23: the email says each thing once (heading "Report 1042: we replied", then "Hey Pat,
here is our reply."), the member's own first words are in the subject line only, cut the way every subject made
from words is cut, and there is no em dash in the subject or in anything this email writes itself.
"""

import re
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
                        lambda email, name, subject, text, url, label="": out.append(
                            dict(email=email, name=name, subject=subject, text=text, url=url, label=label)) or True)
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
    assert sent[0]["label"] == "Report 1001"                # a bug is a "Report", and this is the first conversation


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


def _rendered(monkeypatch, **kw):
    captured = {}
    monkeypatch.setattr(email_service, "send_email",
                        lambda to, subject, html: captured.update(to=to, subject=subject, html=html) or True)
    email_service.send_support_reply_email("m@local.dev", "Pat", "[URGENT] Chart froze", "Fixed, try it now.",
                                           "https://dash.test/support?t=abc", **kw)
    return captured


@pytest.mark.parametrize("label", ["Report 1042", "Idea 1042", "Question 1042", "Message 1042"])
def test_the_email_calls_it_what_the_members_pages_do(monkeypatch, label):
    mail = _rendered(monkeypatch, label=label)
    assert mail["to"] == "m@local.dev"
    assert mail["subject"] == f"Re: {label}: Chart froze"                      # the member's own first words
    assert f">{label}: we replied</h1>" in mail["html"]                        # the headline
    assert ">Hey Pat, here is our reply.</p>" in mail["html"]                  # and the one line under it
    assert ">Reply in the app. We don&rsquo;t read replies to this email.</p>" in mail["html"]
    assert 'href="https://dash.test/support?t=abc"' in mail["html"]            # the same link as before
    assert "Fixed, try it now." in mail["html"]
    assert "Chart froze" not in mail["html"]                                   # said once: in the subject line
    # No em dash in the subject or in what this email writes; the one "&mdash;" is the frame every email shares.
    assert (chr(0x2014) in mail["subject"] + mail["html"], mail["html"].count("&mdash;")) == (False, 1)
    for said in (mail["subject"], re.sub(r"<[^>]+>", " ", mail["html"])):      # what a member reads, tags aside
        assert not re.search(r"ticket|resolved|in progress", said, re.I), said


def test_the_email_for_a_conversation_with_no_number_still_never_says_ticket(monkeypatch):
    # A row no migration has numbered yet has no label: the email says "your message", never the old word.
    mail = _rendered(monkeypatch)
    assert mail["subject"] == "Re: Chart froze"
    assert ">We replied</h1>" in mail["html"]
    assert not re.search(r"ticket|resolved|in progress", re.sub(r"<[^>]+>", " ", mail["html"]), re.I)
    captured = {}
    monkeypatch.setattr(email_service, "send_email",
                        lambda to, subject, html: captured.update(subject=subject, html=html) or True)
    email_service.send_support_reply_email("m@local.dev", "", "", "Hello.", "https://dash.test/support?t=abc")
    assert captured["subject"] == "Re: your message"
    assert "your ticket" not in captured["html"] and "your support ticket" not in captured["html"]
    # A label is plain text in the subject and escaped in the page, like everything else in this email.
    email_service.send_support_reply_email("m@local.dev", "Pat", "Chart froze", "Hello.", "https://dash.test/s",
                                           label="<b>Report</b> 7")
    assert "<b>Report</b>" not in captured["html"] and "&lt;b&gt;Report&lt;/b&gt; 7" in captured["html"]


def test_the_subject_line_keeps_the_members_first_words_cut_the_one_way(monkeypatch):
    # A subject typed into the Support form may be 200 characters, and a report's is its first words already.
    typed = "The screener froze when I sorted by relative volume and it never came back for me today or yesterday"
    captured = {}
    monkeypatch.setattr(email_service, "send_email",
                        lambda to, subject, html: captured.update(subject=subject, html=html) or True)
    email_service.send_support_reply_email("m@local.dev", "Pat", "[URGENT] " + typed, "Hello.", "https://dash.test/s",
                                           label="Report 1042")
    words = "The screener froze when I sorted by relative volume and it never came back for" + chr(0x2026)
    assert captured["subject"] == "Re: Report 1042: " + words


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

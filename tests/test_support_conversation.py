"""
The support conversation, upgraded (2026-12-10).

Pinned here, member side and team side:
- the team's internal notes never reach the member (not in their thread, not counted, not previewed, nothing emailed),
  and a note neither ends nor starts a member's wait;
- "unread" is kept on the server (any device): our reply is unread until the member opens the thread, and the
  nav badge counts those conversations;
- read receipts both ways, written only when something new arrived (a thread left open and polling does not write);
- a member can mark a conversation solved and rate it (only once resolved, only their own); a "not good" pings the team;
- the reply time a member is promised is the measured median;
- feedback is no longer one-way: a reply opens a conversation in the member's Support page and emails them;
- saved replies, and the member context beside a ticket.
"""

import uuid

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import _needs_seen_stamp, get_current_user
from api.services import auth_db
from api.services.auth_db import get_connection
from api.services.auth_service import (
    add_ticket_message, create_ticket, create_user, get_ticket_stats, response_time_summary, submit_feedback,
)


class Who:
    """Which account the test client is signed in as; switch with `.as_(...)`."""
    def __init__(self, member, admin, other):
        self.member, self.admin, self.other = member, admin, other
        self.current = member

    def as_(self, who):
        self.current = getattr(self, who)
        return self


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    sent, pings = [], []
    monkeypatch.setattr(auth_router, "send_support_reply_email",
                        lambda email, name, subject, text, url: sent.append(dict(email=email, text=text, url=url)) or True)
    from api.services import discord_notify
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda payload: pings.append(payload))
    member = create_user(f"member-{uuid.uuid4().hex[:6]}@example.com", "pw12345", display_name="Pat Member")
    other = create_user(f"other-{uuid.uuid4().hex[:6]}@example.com", "pw12345")
    admin = {**create_user(f"admin-{uuid.uuid4().hex[:6]}@example.com", "pw12345"), "role": "admin"}
    who = Who(member, admin, other)
    app.dependency_overrides[get_current_user] = lambda: who.current
    yield TestClient(app), who, sent, pings
    app.dependency_overrides.clear()


def _row(ticket_id):
    conn = get_connection()
    try:
        return dict(conn.execute("SELECT * FROM support_tickets WHERE id = ?", (ticket_id,)).fetchone())
    finally:
        conn.close()


def _set(ticket_id, **cols):
    conn = get_connection()
    try:
        for k, v in cols.items():
            conn.execute(f"UPDATE support_tickets SET {k} = ? WHERE id = ?", (v, ticket_id))
        conn.commit()
    finally:
        conn.close()


def _restamp(ticket_id, stamps):
    conn = get_connection()
    try:
        rows = conn.execute("SELECT id FROM ticket_messages WHERE ticket_id = ? ORDER BY rowid", (ticket_id,)).fetchall()
        for (mid,), at in zip(rows, stamps):
            conn.execute("UPDATE ticket_messages SET created_at = ? WHERE id = ?", (at, mid))
        conn.commit()
    finally:
        conn.close()


# ── Internal notes ───────────────────────────────────────────────────────────

def test_an_internal_note_is_the_teams_alone(env):
    client, who, sent, _ = env
    t = create_ticket(who.member["id"], "Chart froze", "It froze at the open", "bug")
    _set(t["id"], updated_at="2026-01-01 00:00:00")
    who.as_("admin")
    r = client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json={"message": "Repro on Safari 17 only", "note": True})
    assert r.status_code == 200
    assert sent == []                                       # nothing emailed
    assert _row(t["id"])["updated_at"] == "2026-01-01 00:00:00"   # not news to the member
    assert _row(t["id"])["status"] == "open"                # a note is not an answer

    admin_view = client.get(f"/api/auth/admin/tickets/{t['id']}").json()
    assert [m["sender_role"] for m in admin_view["messages"]] == ["user", "note"]

    who.as_("member")
    mine = client.get(f"/api/auth/tickets/{t['id']}").json()
    assert [m["message"] for m in mine["messages"]] == ["It froze at the open"]
    listed = client.get("/api/auth/tickets").json()[0]
    assert listed["message_count"] == 1 and listed["last_sender"] == "user"
    assert "Safari" not in (listed["last_message"] or "")


def test_a_note_neither_ends_nor_starts_a_wait(env):
    _, who, _, _ = env
    t = create_ticket(who.member["id"], "Q", "first", "question")
    add_ticket_message(t["id"], who.admin["id"], "looking", sender_role="note")
    _restamp(t["id"], ["2026-12-10 10:00:00", "2026-12-10 11:00:00"])
    stats = get_ticket_stats()
    assert stats["waiting"] == 1 and stats["oldest_waiting_at"] == "2026-12-10 10:00:00"


# ── Unread on the server, and read receipts ─────────────────────────────────

def test_our_reply_is_unread_until_the_member_opens_it(env):
    client, who, _, _ = env
    t = create_ticket(who.member["id"], "Billing", "charged twice?", "account")
    who.as_("admin")
    client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json={"message": "Refunded."})
    _restamp(t["id"], ["2026-12-10 10:00:00", "2026-12-10 11:00:00"])
    who.as_("member")
    assert client.get("/api/auth/tickets/unread-count").json() == {"count": 1}
    assert client.get("/api/auth/tickets").json()[0]["unread"] == 1
    client.get(f"/api/auth/tickets/{t['id']}")
    assert client.get("/api/auth/tickets/unread-count").json() == {"count": 0}
    assert client.get("/api/auth/tickets").json()[0]["unread"] == 0


def test_read_receipts_both_ways(env):
    client, who, _, _ = env
    t = create_ticket(who.member["id"], "Q", "hello", "question")
    assert _row(t["id"])["admin_seen_at"] is None
    who.as_("admin")
    client.get(f"/api/auth/admin/tickets/{t['id']}")
    assert _row(t["id"])["admin_seen_at"] is not None       # the member's thread can say "Seen by support"
    assert _row(t["id"])["member_seen_at"] is None
    who.as_("member")
    client.get(f"/api/auth/tickets/{t['id']}")
    assert _row(t["id"])["member_seen_at"] is not None


def test_another_members_unread_and_threads_are_not_yours(env):
    client, who, _, _ = env
    t = create_ticket(who.member["id"], "Mine", "x", "question")
    add_ticket_message(t["id"], who.admin["id"], "answer", sender_role="admin")
    who.as_("other")
    assert client.get("/api/auth/tickets/unread-count").json() == {"count": 0}
    assert client.get(f"/api/auth/tickets/{t['id']}").status_code == 404
    assert client.post(f"/api/auth/tickets/{t['id']}/resolve").status_code == 404
    assert client.post(f"/api/auth/tickets/{t['id']}/rating", json={"rating": 3}).status_code == 404


def test_an_open_thread_that_polls_does_not_write_until_something_new_arrives():
    thread = {"ticket": {"member_seen_at": "2026-12-10 12:00:05", "updated_at": "2026-12-10 12:00:00"},
              "messages": [{"created_at": "2026-12-10 11:59:00"}, {"created_at": "2026-12-10 12:00:00"}]}
    assert _needs_seen_stamp(thread, "member_seen_at") is False
    thread["messages"].append({"created_at": "2026-12-10 12:01:00"})       # we replied
    assert _needs_seen_stamp(thread, "member_seen_at") is True
    assert _needs_seen_stamp({"ticket": {}, "messages": []}, "member_seen_at") is True   # never stamped


# ── Solved, and how did we do ────────────────────────────────────────────────

def test_a_member_marks_it_solved_then_rates_it(env):
    client, who, _, pings = env
    t = create_ticket(who.member["id"], "Q", "hello", "question")
    assert client.post(f"/api/auth/tickets/{t['id']}/rating", json={"rating": 3}).status_code == 400   # not resolved yet
    assert client.post(f"/api/auth/tickets/{t['id']}/resolve").status_code == 200
    row = _row(t["id"])
    assert row["status"] == "resolved" and row["resolved_by"] == "member"
    assert client.post(f"/api/auth/tickets/{t['id']}/rating", json={"rating": 4}).status_code == 400
    r = client.post(f"/api/auth/tickets/{t['id']}/rating", json={"rating": 3, "comment": "fast"})
    assert r.status_code == 200
    row = _row(t["id"])
    assert row["rating"] == 3 and row["rating_comment"] == "fast" and row["rated_at"]
    assert pings == []                                       # a good rating pings no one
    client.post(f"/api/auth/tickets/{t['id']}/rating", json={"rating": 1, "comment": "slow"})
    assert _row(t["id"])["rating"] == 1                     # a rating can be changed
    assert len(pings) == 1 and "slow" in pings[0]["description"]
    sat = get_ticket_stats()["satisfaction"]
    assert sat["rated"] == 1 and sat["not_good"] == 1 and sat["great_pct"] == 0


def test_replying_to_a_resolved_conversation_reopens_it_and_clears_who_closed_it(env):
    client, who, _, _ = env
    t = create_ticket(who.member["id"], "Q", "hello", "question")
    client.post(f"/api/auth/tickets/{t['id']}/resolve")
    client.post(f"/api/auth/tickets/{t['id']}/messages", json={"message": "actually, one more thing"})
    row = _row(t["id"])
    assert row["status"] == "open" and row["resolved_by"] is None


def test_reply_and_resolve_in_one_step(env):
    client, who, sent, _ = env
    t = create_ticket(who.member["id"], "Q", "hello", "question")
    who.as_("admin")
    client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json={"message": "Done.", "resolve": True})
    row = _row(t["id"])
    assert row["status"] == "resolved" and row["resolved_by"] == "admin"
    assert [m["text"] for m in sent] == ["Done."]


# ── The promised reply time is measured ─────────────────────────────────────

def test_the_reply_time_is_the_median_of_first_replies(env):
    _, who, _, _ = env
    from datetime import datetime, timezone
    now = datetime(2026, 12, 10, 18, 0, tzinfo=timezone.utc)
    for opened, replied in [("2026-12-09 10:00:00", "2026-12-09 11:00:00"),     # 60 min
                            ("2026-12-09 12:00:00", "2026-12-09 15:00:00"),     # 180 min
                            ("2026-12-08 09:00:00", "2026-12-08 09:30:00")]:    # 30 min
        t = create_ticket(who.member["id"], "Q", "x", "question")
        add_ticket_message(t["id"], who.admin["id"], "a", sender_role="note")     # a note is not a reply
        add_ticket_message(t["id"], who.admin["id"], "b", sender_role="admin")
        _set(t["id"], created_at=opened)
        _restamp(t["id"], [opened, opened, replied])
    unanswered = create_ticket(who.member["id"], "Q", "x", "question")
    _set(unanswered["id"], created_at="2026-12-10 09:00:00")
    old = create_ticket(who.member["id"], "Q", "x", "question")
    add_ticket_message(old["id"], who.admin["id"], "late", sender_role="admin")
    _set(old["id"], created_at="2026-10-01 09:00:00")
    _restamp(old["id"], ["2026-10-01 09:00:00", "2026-10-05 09:00:00"])        # outside the 30 days
    assert response_time_summary(now=now) == {"median_minutes": 60.0, "sample": 3}


def test_with_nothing_answered_there_is_no_number(env):
    assert response_time_summary() == {"median_minutes": None, "sample": 0}


# ── Feedback gets an answer ─────────────────────────────────────────────────

def test_a_reply_to_feedback_opens_a_conversation_in_the_members_support_page(env):
    client, who, sent, _ = env
    fb = submit_feedback(who.member["id"], who.member["email"], "/charts", "Please add a weekly RS line", kind="idea")
    who.as_("admin")
    r = client.post(f"/api/auth/admin/feedback/{fb['id']}/reply", json={"message": "Good idea, it is on the list."})
    assert r.status_code == 200
    ticket_id = r.json()["ticket_id"]
    assert [m["url"].endswith(f"/support?t={ticket_id}") for m in sent] == [True]
    listed = client.get("/api/auth/admin/feedback").json()
    assert listed[0]["status"] == "replied" and listed[0]["ticket_id"] == ticket_id and listed[0]["kind"] == "idea"

    who.as_("member")
    thread = client.get(f"/api/auth/tickets/{ticket_id}").json()
    assert thread["ticket"]["subject"].startswith("Your feedback: Please add a weekly RS line")
    assert thread["ticket"]["category"] == "feature"
    assert [m["sender_role"] for m in thread["messages"]] == ["user", "admin"]
    assert thread["messages"][0]["message"].startswith("Please add a weekly RS line")
    assert "/charts" in thread["messages"][0]["message"]

    who.as_("admin")
    r2 = client.post(f"/api/auth/admin/feedback/{fb['id']}/reply", json={"message": "Shipped."})
    assert r2.json()["ticket_id"] == ticket_id               # the same conversation, not a second one


def test_unknown_feedback_kinds_are_kept_as_none(env):
    _, who, _, _ = env
    fb = submit_feedback(who.member["id"], who.member["email"], "/", "hi", kind="spam<script>")
    conn = get_connection()
    try:
        assert conn.execute("SELECT kind FROM feedback WHERE id = ?", (fb["id"],)).fetchone()[0] is None
    finally:
        conn.close()


# ── Saved replies, member context, and who may use them ─────────────────────

def test_saved_replies_and_member_context(env):
    client, who, _, _ = env
    first = create_ticket(who.member["id"], "Earlier one", "x", "question")
    t = create_ticket(who.member["id"], "Now", "y", "question")
    who.as_("admin")
    made = client.post("/api/auth/admin/support/saved-replies", json={"title": "Refund done", "body": "Hi {name}, refunded."})
    assert made.status_code == 200
    assert [r["title"] for r in client.get("/api/auth/admin/support/saved-replies").json()["replies"]] == ["Refund done"]
    assert client.post("/api/auth/admin/support/saved-replies", json={"title": " ", "body": "x"}).status_code == 400
    ctx = client.get(f"/api/auth/admin/tickets/{t['id']}").json()["member"]
    assert [o["id"] for o in ctx["other_tickets"]] == [first["id"]]
    assert ctx["joined_at"]
    assert client.delete(f"/api/auth/admin/support/saved-replies/{made.json()['id']}").status_code == 200
    assert client.get("/api/auth/admin/support/saved-replies").json()["replies"] == []

    who.as_("member")
    assert client.get("/api/auth/admin/support/saved-replies").status_code == 403
    assert client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json={"message": "x", "note": True}).status_code == 403

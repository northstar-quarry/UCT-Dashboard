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

import asyncio
import io
import json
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


@pytest.fixture(autouse=True)
def fresh_rate_limits():
    """The member's support posts are rate limited by address, and every TestClient request comes from one:
    without this, what another test already sent counts against these."""
    from api.limiter import limiter
    from tests._support_limits import fresh
    fresh(limiter)
    yield
    limiter.reset()


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    sent, pings = [], []
    monkeypatch.setattr(auth_router, "send_support_reply_email",
                        lambda email, name, subject, text, url, label="": sent.append(
                            dict(email=email, text=text, url=url, label=label)) or True)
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
    # (the count of messages is no longer in a member's JSON: their page never read it)
    assert "message_count" not in listed and listed["last_sender"] == "user"
    assert listed["last_message"] == "It froze at the open"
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
    # 2026-12-26: the notice is the number, the rating and the link. The comment stays in the inbox.
    assert len(pings) == 1 and "slow" not in json.dumps(pings[0])
    assert pings[0]["description"] == f"R-{row['public_no']} · rated not good"
    client.post(f"/api/auth/tickets/{t['id']}/rating", json={"rating": 1, "comment": "slow"})
    assert len(pings) == 1                                   # said again: the team is not told twice
    client.post(f"/api/auth/tickets/{t['id']}/rating", json={"rating": 1, "comment": "slow, and no answer"})
    assert len(pings) == 2 and "no answer" not in json.dumps(pings[1])   # something new was said: told, not quoted
    assert _row(t["id"])["rating_comment"] == "slow, and no answer"      # ...and it is kept for the inbox
    sat = get_ticket_stats()["satisfaction"]
    assert sat["rated"] == 1 and sat["not_good"] == 1 and sat["great_pct"] == 0


def test_a_rating_is_limited_and_its_comment_is_capped(env):
    client, who, _, pings = env
    t = create_ticket(who.member["id"], "Q", "hello", "question")
    client.post(f"/api/auth/tickets/{t['id']}/resolve")
    door = f"/api/auth/tickets/{t['id']}/rating"
    long = client.post(door, json={"rating": 1, "comment": "x" * 2001})
    assert (long.status_code, long.json()["detail"]) == (400, "Comment must be 2000 characters or fewer")
    assert _row(t["id"])["rating"] is None and pings == []                # refused: nothing kept, nobody told
    assert client.post(door, json={"rating": 1, "comment": "x" * 2000}).status_code == 200
    assert [client.post(door, json={"rating": 2}).status_code for _ in range(18)] == [200] * 18
    assert client.post(door, json={"rating": 2}).status_code == 429      # twenty an hour, the refused one included


def test_a_member_attaches_a_picture_only_to_their_own_message(env, monkeypatch):
    client, who, _, _ = env
    from api.services import support_attachments as att
    saved = []
    monkeypatch.setattr(att, "save_attachment", lambda user_id, ticket_id, message_id, raw: saved.append(message_id) or {
        "id": "a", "filename": "f.webp", "width": 1, "height": 1})
    t = create_ticket(who.member["id"], "Chart froze", "see this", "bug")
    ours = add_ticket_message(t["id"], who.admin["id"], "Thanks, looking.", sender_role="admin")["id"]
    shot = {"file": ("shot.png", b"not decoded here", "image/png")}
    assert client.post(f"/api/auth/tickets/{t['id']}/messages/{ours}/attachments", files=shot).status_code == 404
    assert client.post(f"/api/auth/tickets/{t['id']}/messages/{t['message_id']}/attachments", files=shot).status_code == 200
    assert saved == [t["message_id"]]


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
    assert sent[0]["label"] == "Question 1001"                  # the email calls it what the member's page does
    assert row["outcome"] is None                               # "resolve" alone names no outcome (Release 2)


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
    assert sent[0]["label"] == "Idea 1001"                      # numbered like any conversation (Release 2)
    listed = client.get("/api/auth/admin/feedback").json()
    assert listed[0]["status"] == "replied" and listed[0]["ticket_id"] == ticket_id and listed[0]["kind"] == "idea"

    who.as_("member")
    thread = client.get(f"/api/auth/tickets/{ticket_id}").json()
    assert thread["ticket"]["subject"].startswith("Your feedback: Please add a weekly RS line")
    assert thread["ticket"]["category"] == "feature"
    assert (thread["ticket"]["kind"], thread["ticket"]["public_no"], thread["ticket"]["status_word"]) == (
        "idea", 1001, "We replied")
    assert [m["sender_role"] for m in thread["messages"]] == ["user", "admin"]
    assert thread["messages"][0]["message"].startswith("Please add a weekly RS line")
    assert "/charts" in thread["messages"][0]["message"]

    who.as_("admin")
    r2 = client.post(f"/api/auth/admin/feedback/{fb['id']}/reply", json={"message": "Shipped."})
    assert r2.json()["ticket_id"] == ticket_id               # the same conversation, not a second one


def test_feedback_that_needs_no_reply_is_put_aside_by_an_admin(env):
    # Without this the only way out of "new" was a reply, so a thank-you note sat in the digest for 30 days.
    from api.services.auth_service import get_unanswered_feedback
    client, who, sent, _ = env
    fb = submit_feedback(who.member["id"], who.member["email"], "/charts", "Love the new charts", kind="praise")
    assert [f["id"] for f in get_unanswered_feedback()] == [fb["id"]]

    assert client.post(f"/api/auth/admin/feedback/{fb['id']}/read").status_code == 403         # a member cannot
    assert [f["id"] for f in get_unanswered_feedback()] == [fb["id"]]
    who.as_("admin")
    assert client.post("/api/auth/admin/feedback/no-such-feedback/read").status_code == 404
    r = client.post(f"/api/auth/admin/feedback/{fb['id']}/read")
    assert (r.status_code, r.json()) == (200, {"ok": True})
    assert {f["id"]: f["status"] for f in client.get("/api/auth/admin/feedback").json()} == {fb["id"]: "read"}
    assert get_unanswered_feedback() == [] and sent == []                                       # off the digest; no email
    assert client.post(f"/api/auth/admin/feedback/{fb['id']}/read").status_code == 200          # twice is fine

    # Put aside is not closed: it can still be answered, and then it reads as answered.
    reply = client.post(f"/api/auth/admin/feedback/{fb['id']}/reply", json={"message": "Thank you!"})
    assert reply.status_code == 200
    assert client.get("/api/auth/admin/feedback").json()[0]["status"] == "replied"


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


# ── Release 1, "Nobody waits" (2026-12-23): notices without the email, limits, the digest doors ──
# The digest itself (what waits, once a day, the alarm, the switch) is tests/test_support_digest.py.

def _count(table, where="1 = 1", args=()):
    conn = get_connection()
    try:
        return conn.execute(f"SELECT COUNT(*) FROM {table} WHERE {where}", args).fetchone()[0]
    finally:
        conn.close()


def test_no_support_notice_carries_the_members_email(env):
    client, who, _, pings = env
    made = client.post("/api/auth/tickets", json={"subject": "Chart froze", "message": "It froze", "category": "bug"}).json()
    client.post(f"/api/auth/tickets/{made['id']}/messages", json={"message": "still frozen"})
    _set(made["id"], status="resolved")
    client.post(f"/api/auth/tickets/{made['id']}/messages", json={"message": "and again"})        # reopens it
    _set(made["id"], status="resolved")
    client.post(f"/api/auth/tickets/{made['id']}/rating", json={"rating": 1, "comment": "write to pat@example.com"})
    client.post("/api/auth/feedback", json={"message": "love it", "page": "/charts?sym=NVDA", "kind": "praise"})

    titles = [p["title"] for p in pings]
    assert len(titles) == 5
    # One name for one thing: the team reads "report" and "reply" where the member does. The symbol in front stays.
    assert [t.split(" ", 1)[1] for t in titles[:3]] == ["New report", "New reply", "Reopened"]
    assert [len(t.split(" ", 1)[0]) for t in titles[:3]] == [1, 1, 1] and titles[3:] == ["Support rated: not good", "New feedback"]
    for p in pings:
        assert "@" not in json.dumps(p), p                    # not the member's address, nor one they typed
    the_way_in = {"name": "Open", "value": f"{auth_router.DASHBOARD_URL}/admin?section=support&t={made['id']}", "inline": False}
    for p in pings[:3]:
        assert p["description"].startswith("**Pat** ") and "Chart froze" in p["description"]
    for p in pings[:4]:
        assert the_way_in in p["fields"]
    for p in pings[:3]:
        assert {"name": "Category", "value": "bug", "inline": True} in p["fields"]
    # A rating's comment is never posted (support_notices): the number, the rating and the way in.
    assert pings[3]["description"] == f"R-{_row(made['id'])['public_no']} · rated not good"
    assert pings[3]["fields"] == [the_way_in] and "write to" not in json.dumps(pings[3])
    assert pings[4]["description"] == "**Pat** sent feedback"   # who and where, not their words
    assert {f["name"]: f["value"] for f in pings[4]["fields"]} == {
        "Kind": "Praise", "Page": "/charts", "Open": f"{auth_router.DASHBOARD_URL}/admin?section=support"}


def test_a_member_can_open_ten_conversations_an_hour(env):
    client, _, _, _ = env
    body = {"subject": "Q", "message": "hello", "category": "question"}
    assert [client.post("/api/auth/tickets", json=body).status_code for _ in range(10)] == [200] * 10
    assert client.post("/api/auth/tickets", json=body).status_code == 429
    assert _count("support_tickets") == 10


def test_a_member_can_send_feedback_ten_times_an_hour(env):
    client, _, _, pings = env
    body = {"message": "an idea", "page": "/screener", "kind": "idea"}
    assert [client.post("/api/auth/feedback", json=body).status_code for _ in range(10)] == [200] * 10
    assert client.post("/api/auth/feedback", json=body).status_code == 429
    assert _count("feedback") == 10 and len(pings) == 10


def test_feedback_keeps_a_page_no_longer_than_a_path(env):
    client, _, _, _ = env
    assert client.post("/api/auth/feedback", json={"message": "hi", "page": "/" + "p" * 5000}).status_code == 200
    conn = get_connection()
    try:
        assert conn.execute("SELECT LENGTH(page) FROM feedback").fetchone()[0] == 300
    finally:
        conn.close()


def test_sixty_replies_an_hour_across_every_conversation(env):
    client, who, _, _ = env
    a = create_ticket(who.member["id"], "A", "x", "question")["id"]
    b = create_ticket(who.member["id"], "B", "x", "question")["id"]
    codes = [client.post(f"/api/auth/tickets/{(a, b)[n % 2]}/messages", json={"message": "m"}).status_code for n in range(60)]
    assert codes == [200] * 60
    # ⛔ ONE budget, not one per conversation: the id in the path must not open a bucket of its own.
    assert client.post(f"/api/auth/tickets/{a}/messages", json={"message": "m"}).status_code == 429
    assert client.post(f"/api/auth/tickets/{b}/messages", json={"message": "m"}).status_code == 429


def test_sixty_screenshots_an_hour_across_every_message(env, monkeypatch):
    client, who, _, _ = env
    from api.services import support_attachments as att
    monkeypatch.setattr(att, "save_attachment", lambda user_id, ticket_id, message_id, raw: {
        "id": "a", "filename": "f.webp", "width": 1, "height": 1})
    t = create_ticket(who.member["id"], "Chart froze", "see these", "bug")
    second = add_ticket_message(t["id"], who.member["id"], "and these")["id"]
    doors = [f"/api/auth/tickets/{t['id']}/messages/{mid}/attachments" for mid in (t["message_id"], second)]
    shot = {"file": ("shot.png", b"not decoded here", "image/png")}
    assert [client.post(doors[n % 2], files=shot).status_code for n in range(60)] == [200] * 60
    assert client.post(doors[0], files=shot).status_code == 429
    assert client.post(doors[1], files=shot).status_code == 429


def test_over_long_support_text_is_refused_with_a_sentence_never_cut(env):
    client, who, _, _ = env
    ok = {"subject": "S" * 200, "message": "m" * 5000, "category": "question"}
    made = client.post("/api/auth/tickets", json=ok)
    assert made.status_code == 200
    r = client.post("/api/auth/tickets", json={**ok, "subject": "S" * 201})
    assert (r.status_code, r.json()["detail"]) == (400, "Subject must be 1-200 characters")
    r = client.post("/api/auth/tickets", json={**ok, "message": "m" * 5001})
    assert (r.status_code, r.json()["detail"]) == (400, "Message must be 1-5000 characters")
    assert _count("support_tickets") == 1

    door = f"/api/auth/tickets/{made.json()['id']}/messages"
    assert client.post(door, json={"message": "m" * 5000}).status_code == 200
    r = client.post(door, json={"message": "m" * 5001})
    assert (r.status_code, r.json()["detail"]) == (400, "Message must be 1-5000 characters")
    assert _count("ticket_messages") == 2

    assert client.post("/api/auth/feedback", json={"message": "m" * 5000}).status_code == 200
    r = client.post("/api/auth/feedback", json={"message": "m" * 5001})
    assert (r.status_code, r.json()["detail"]) == (400, "Message must be 1-5000 characters")
    assert _count("feedback") == 1


def test_what_the_support_form_adds_does_not_count_against_the_member(env):
    # Support.jsx puts "[URGENT] " in front of a subject marked urgent and a diagnostics block after the first
    # message. Its subject box takes 200 characters, so the server must take 200 + the mark.
    client, who, _, _ = env
    diagnostics = "\n\n```diagnostics\nPlan: pro\nFrom: /charts\nViewport: 390x844 @ 3x\n```"
    full = {"subject": "[URGENT] " + "S" * 200, "message": "m" * 5000 + diagnostics, "category": "bug"}
    made = client.post("/api/auth/tickets", json=full)
    assert made.status_code == 200
    kept = client.get(f"/api/auth/tickets/{made.json()['id']}").json()
    assert kept["ticket"]["subject"] == full["subject"] and kept["messages"][0]["message"] == full["message"]
    # ...and it is the form's allowance, not a way round the limit.
    assert client.post("/api/auth/tickets", json={**full, "subject": "[URGENT] " + "S" * 201}).status_code == 400
    assert client.post("/api/auth/tickets", json={**full, "message": "m" * 5001 + diagnostics}).status_code == 400
    oversized = "m\n\n```diagnostics\n" + "d" * 2001
    assert client.post("/api/auth/tickets", json={**full, "message": oversized}).status_code == 400
    assert _count("support_tickets") == 1


def test_the_boxes_stop_where_the_server_does():
    # ONE FACT IN TWO FILES: the server refuses a longer subject or message with a sentence, so the forms must not
    # let one be typed. The limits live in app/src/lib/supportLimits.js for the forms and in the router for the server.
    import pathlib
    import re
    src = pathlib.Path(__file__).parents[1] / "app" / "src"
    js = (src / "lib" / "supportLimits.js").read_text(encoding="utf-8")
    declared = {name: int(value) for name, value in re.findall(r"export const (SUPPORT_\w+_MAX) = (\d+)", js)}
    assert declared == {"SUPPORT_SUBJECT_MAX": auth_router.SUPPORT_SUBJECT_MAX,
                        "SUPPORT_MESSAGE_MAX": auth_router.SUPPORT_MESSAGE_MAX}
    support = (src / "pages" / "Support.jsx").read_text(encoding="utf-8")
    assert support.count("maxLength={SUPPORT_MESSAGE_MAX}") == 2 and "maxLength={SUPPORT_SUBJECT_MAX}" in support
    # Release 2: the report panel took the old feedback box's place, and stops at the same length.
    panel = (src / "components" / "help" / "ReportPanel.jsx").read_text(encoding="utf-8")
    assert "maxLength={SUPPORT_MESSAGE_MAX}" in panel


def test_an_unknown_category_is_filed_as_general(env):
    client, who, _, pings = env
    odd = client.post("/api/auth/tickets", json={"subject": "Q", "message": "hello", "category": "<b>urgent@all</b>"})
    assert odd.status_code == 200 and odd.json()["category"] == "general"
    assert (odd.json()["kind"], odd.json()["public_no"]) == ("message", 1001)     # Release 2: every conversation has both
    assert _row(odd.json()["id"])["category"] == "general"
    assert {"name": "Category", "value": "general", "inline": True} in pings[0]["fields"]
    known = client.post("/api/auth/tickets", json={"subject": "Q", "message": "hello", "category": "account"})
    assert _row(known.json()["id"])["category"] == "account"
    assert create_ticket(who.member["id"], "Q", "hello", "nonsense")["category"] == "general"   # every caller


def test_the_digest_doors_are_the_admins(env, monkeypatch):
    client, who, _, pings = env
    from api.services import discord_notify, push_fanout
    pushes = []
    monkeypatch.setattr(push_fanout, "dispatch",
                        lambda user_id, title, body, url=None, **kw: pushes.append((user_id, title, url)) or True)
    monkeypatch.setattr(discord_notify, "DISCORD_ADMIN_WEBHOOK", "https://discord.test/hook")
    conn = get_connection()
    try:   # the fixture's admin is one by its session only; the push goes to who the database says is an admin
        conn.execute("UPDATE users SET role = 'admin' WHERE id = ?", (who.admin["id"],))
        conn.commit()
    finally:
        conn.close()
    t = create_ticket(who.member["id"], "Chart froze", "It froze at the open", "bug")

    assert client.get("/api/auth/admin/support/digest").status_code == 403            # a member
    assert client.post("/api/auth/admin/support/digest/send", json={}).status_code == 403
    assert pings == [] and pushes == []

    who.as_("admin")
    d = client.get("/api/auth/admin/support/digest").json()
    assert set(d) == {"day", "waiting", "feedback", "overdue", "oldest_waiting_since", "items", "more", "handoff",
                      "discord", "whats_new"}                                      # the last two: Release 6
    assert d["handoff"] == {"queued": 0, "picked": 0, "merged": 0, "live_untold": [], "stuck": []}   # Release 5
    assert (d["waiting"], d["feedback"], d["overdue"], d["more"], len(d["items"])) == (1, 0, 0, 0, 1)
    item = d["items"][0]
    assert set(item) == {"id", "kind", "no", "name", "subject", "waiting_since", "business_hours_waited", "overdue", "url"}
    assert item["no"] == 1001                                                         # the member's own number
    assert (item["id"], item["kind"], item["name"], item["subject"], item["url"]) == (
        t["id"], "conversation", "Pat", "Chart froze", f"/admin?section=support&t={t['id']}")
    assert d["oldest_waiting_since"] == item["waiting_since"] and item["waiting_since"].endswith("Z")
    assert "@" not in json.dumps(d)
    assert pings == [] and pushes == []                                               # the GET only looks

    first = client.post("/api/auth/admin/support/digest/send", json={})
    again = client.post("/api/auth/admin/support/digest/send", json={})               # a person asked: no once-a-day
    assert first.status_code == again.status_code == 200
    assert first.json() == again.json() == {"ok": True, "discord": True, "pushed": 1}
    assert [p["title"] for p in pings] == ["Support: 1 waiting on us"] * 2
    assert pushes == [(who.admin["id"], "Support: 1 waiting on us", f"/admin?section=support&t={t['id']}")] * 2
    assert _count("activity_log", "action = 'support_digest_sent' AND user_id = ?", (who.admin["id"],)) == 2


def test_a_screenshot_is_converted_off_the_event_loop_and_never_cached(env, monkeypatch, tmp_path):
    from PIL import Image
    from api.services import support_attachments as att
    client, who, _, _ = env
    monkeypatch.setattr(att, "ATTACH_DIR", tmp_path / "attachments")
    ran_on = []

    def watched(name, real):
        def call(*args, **kwargs):
            try:
                asyncio.get_running_loop()
                ran_on.append((name, "the event loop"))
            except RuntimeError:
                ran_on.append((name, "a worker thread"))
            return real(*args, **kwargs)
        return call

    monkeypatch.setattr(att, "save_attachment", watched("convert", att.save_attachment))
    monkeypatch.setattr(auth_router, "get_ticket_thread", watched("ownership read", auth_router.get_ticket_thread))
    t = create_ticket(who.member["id"], "Chart froze", "see the picture", "bug")
    shot = io.BytesIO()
    Image.new("RGB", (40, 30), (200, 30, 30)).save(shot, format="PNG")

    r = client.post(f"/api/auth/tickets/{t['id']}/messages/{t['message_id']}/attachments",
                    files={"file": ("shot.png", shot.getvalue(), "image/png")})

    assert r.status_code == 200 and (r.json()["width"], r.json()["height"]) == (40, 30)
    assert ran_on == [("ownership read", "a worker thread"), ("convert", "a worker thread")]
    served = client.get(r.json()["url"])
    assert served.status_code == 200 and served.headers["content-type"] == "image/webp"
    assert served.headers["cache-control"] == "private, no-store"


# ── Release 5: a reply that is not "fixed" is what it always was ─────────────

def test_an_ordinary_reply_is_emailed_the_way_it_always_was(env):
    # Release 5 gave the reply email a "fixed" form, sent even inside the quiet ten minutes. Every other reply
    # must reach the sender exactly as before. This file's sender takes no "fixed" at all: handed one by mistake,
    # it would refuse the call and the email would be lost.
    client, who, sent, pings = env
    t = create_ticket(who.member["id"], "Chart froze", "It froze at the open", "bug")
    who.as_("admin")
    reply = lambda **body: client.post(f"/api/auth/admin/tickets/{t['id']}/reply", json=body)   # noqa: E731

    assert reply(message="Which browser is it?").status_code == 200
    assert [(m["text"], m["label"]) for m in sent] == [("Which browser is it?", "Report 1001")]
    # Closing as answered a minute later, with words: still inside the quiet window, so no second email.
    assert reply(message="Try it now.", outcome="answered").status_code == 200
    assert [m["text"] for m in sent] == ["Which browser is it?"]
    assert (_row(t["id"])["status"], _row(t["id"])["outcome"]) == ("resolved", "answered")

    # None of that made a hand-off to the developers: only the owner's own tap does.
    conn = get_connection()
    try:
        assert conn.execute("SELECT COUNT(*) FROM report_context WHERE handoff_json IS NOT NULL").fetchone()[0] == 0
    finally:
        conn.close()
    view = client.get(f"/api/auth/admin/tickets/{t['id']}").json()["handoff"]
    assert (view["state"], view["can"]["send"], view["report_open"]) == ("none", True, False)   # a closed one can be sent
    assert pings == []

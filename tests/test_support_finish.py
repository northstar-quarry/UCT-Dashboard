"""
The support system, finished (2026-12-26). An audit of the server side found nine things; each has a section here.

1. BODY SIZE   the five member doors (feedback, a new conversation, a report, a reply, a rating) read their JSON
               body with a cap, and only after the session check;
2. LOGS        a reply email's log lines carry a masked address and no subject;
3. TWICE       a member's reply that arrives twice is stored once;
4. UNSEEN      the owner cannot close a conversation over a message his screen has not shown him;
5. LIGHTS      the status board lists only what is measured (tests/test_support_status.py);
6. RATING      a "not good" rating posts the number, the rating and the link; the comment stays in the inbox;
7. EMAIL       the owner is told what happened to each reply's email, and can send one again;
8. LIST        the admin list can be searched, and says which conversations are new from the member;
9. PUSH        an admin's phone is told when a member writes; a member's phone is told nothing.

A review of that work (2026-12-26) found five more, tested in the sections they belong to: a reply that is only
a picture, and words sent again after a closing, are stored (3); a send whose wait ran out is "pending" and
never "failed", and is not sent a second time while it is still going (7); a reply sent again is the ordinary
email unless that reply closed the report as fixed (7); the list answers with 1 to 500 rows (8). The fifth,
the search words and Sentry, is in tests/test_sentry_redaction.py.

Nothing leaves the process: the mail provider, Discord and push are stood in for, and the database is a file
in the test's own temporary folder.
"""
from __future__ import annotations

import concurrent.futures
import json
import logging
import pathlib
import re
import sqlite3
import threading
import time
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from api.limiter import limiter
from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import get_current_user
from api.services import auth_db, auth_service, email_service, push_fanout, support_digest, support_notices
from api.services.auth_db import get_connection
from api.services.auth_service import add_ticket_message, create_ticket, create_user, submit_feedback

JSON = {"content-type": "application/json"}
DOT = chr(0xb7)                                      # the middle dot the team's notices put between two parts


class Who:
    """Which account the test client is signed in as; switch with .as_("admin")."""
    def __init__(self, **accounts):
        self.__dict__.update(accounts)
        self.current = accounts["member"]

    def as_(self, who):
        self.current = getattr(self, who)
        return self


def _sql(statement, args=()):
    conn = get_connection()
    try:
        rows = [tuple(r) for r in conn.execute(statement, args).fetchall()]
        conn.commit()
        return rows
    finally:
        conn.close()


def _account(address, name=None, role="member"):
    """An account as the session hands it to a route. The role is in the database too: who is an admin (for a
    push, for "an admin's own report") is read from there."""
    user = create_user(address, "pw12345", display_name=name)
    if role != "member":
        _sql("UPDATE users SET role = ? WHERE id = ?", (role, user["id"]))
    return {**user, "role": role}


@pytest.fixture(autouse=True)
def fresh_rate_limits():
    from tests._support_limits import fresh
    fresh(limiter)
    yield
    limiter.reset()


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    # Five accounts a test, and nobody here signs in with a password: the cheapest hash the library makes.
    slow_salt = auth_service.bcrypt.gensalt
    monkeypatch.setattr(auth_service.bcrypt, "gensalt", lambda *args, **kw: slow_salt(rounds=4))
    sent, pings, pushes = [], [], []
    mail = {"answer": True}          # what the mail provider does next: True, False, or an exception it raises

    def send(email, name, subject, text, url, **kw):
        sent.append(dict(email=email, subject=subject, text=text, url=url, **kw))
        if isinstance(mail["answer"], BaseException):
            raise mail["answer"]
        return mail["answer"]

    def push(user_id, title, body, url=None, tag=None, category=None, actions=None):
        pushes.append(dict(user_id=user_id, title=title, body=body, url=url, tag=tag, category=category))
        return True

    monkeypatch.setattr(auth_router, "send_support_reply_email", send)
    from api.services import discord_notify
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda payload: pings.append(payload))
    monkeypatch.setattr(push_fanout, "dispatch", push)
    member = _account("m@local.dev", "Sam Member")
    other = _account("m2@local.dev", "Lee Other")
    admin = _account("admin@local.dev", "Owner Person", role="admin")
    admin2 = _account("admin2@local.dev", "Second Admin", role="admin")
    # The synthetic account automation signs in as: an admin like any other, known to the server by its id alone.
    smoke = _account("smoke@local.dev", role="admin")
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    who = Who(member=member, other=other, admin=admin, admin2=admin2, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: who.current
    yield SimpleNamespace(client=TestClient(app), who=who, sent=sent, pings=pings, pushes=pushes, mail=mail)
    app.dependency_overrides.clear()


def _draft(n=0):
    return f"draft-number-{n:08d}"                   # what a report's draft is told apart by: 21 plain characters


def _open(env, subject="Chart froze", message="It froze at the open", category="bug", by="member"):
    """A conversation as it is stored (not through the door: nobody is told). id, message_id, public_no, kind."""
    return create_ticket(getattr(env.who, by)["id"], subject, message, category)


def _ticket(ticket_id):
    conn = get_connection()
    try:
        return dict(conn.execute("SELECT * FROM support_tickets WHERE id = ?", (ticket_id,)).fetchone())
    finally:
        conn.close()


def _messages(ticket_id):
    return [dict(id=i, role=r, message=m, email_state=e) for i, r, m, e in _sql(
        "SELECT id, sender_role, message, email_state FROM ticket_messages WHERE ticket_id = ? "
        "ORDER BY created_at, rowid", (ticket_id,))]


def _earlier(ticket_id, seconds):
    """Everything this conversation holds a time for, moved that far into the past (times are kept to the second,
    and a test runs inside one)."""
    back = f"-{int(seconds)} seconds"
    _sql("UPDATE ticket_messages SET created_at = datetime(created_at, ?) WHERE ticket_id = ?", (back, ticket_id))
    _sql("UPDATE support_tickets SET created_at = datetime(created_at, ?), updated_at = datetime(updated_at, ?), "
         "admin_seen_at = datetime(admin_seen_at, ?), member_seen_at = datetime(member_seen_at, ?) WHERE id = ?",
         (back, back, back, back, ticket_id))


def _say(env, ticket_id, message, as_="member"):
    env.who.as_(as_)
    return env.client.post(f"/api/auth/tickets/{ticket_id}/messages", json={"message": message})


def _reply(env, ticket_id, as_="admin", **body):
    env.who.as_(as_)
    return env.client.post(f"/api/auth/admin/tickets/{ticket_id}/reply", json=body)


def _admin_view(env, ticket_id, as_="admin"):
    env.who.as_(as_)
    answer = env.client.get(f"/api/auth/admin/tickets/{ticket_id}")
    assert answer.status_code == 200, answer.text
    return answer.json()


def _keys(value, found=None):
    """Every key anywhere in a JSON answer."""
    found = set() if found is None else found
    if isinstance(value, dict):
        for key, inner in value.items():
            found.add(key)
            _keys(inner, found)
    elif isinstance(value, list):
        for inner in value:
            _keys(inner, found)
    return found


# ── 1. BODY SIZE ─────────────────────────────────────────────────────────────

DOOR_PATHS = ("/api/auth/feedback", "/api/auth/tickets", "/api/auth/reports",
              "/api/auth/tickets/{ticket_id}/messages", "/api/auth/tickets/{ticket_id}/rating",
              "/api/auth/faq-vote/{faq_id}")


def _route(path):
    found = [r for r in app.routes if getattr(r, "path", None) == path and "POST" in (getattr(r, "methods", None) or ())]
    assert len(found) == 1, path
    return found[0]


def _doors(env):
    """Each door's address and a body it takes, on a closed conversation of the member's (a rating needs one)."""
    t = _open(env)
    _sql("UPDATE support_tickets SET status = 'resolved' WHERE id = ?", (t["id"],))
    env.who.as_("member")
    return t, {
        "feedback": ("/api/auth/feedback", {"message": "love it", "kind": "praise"}),
        "conversation": ("/api/auth/tickets", {"subject": "Billing date", "message": "Please move it", "category": "billing"}),
        "report": ("/api/auth/reports", {"kind": "problem", "message": "The screener froze", "token": _draft(1)}),
        "rating": (f"/api/auth/tickets/{t['id']}/rating", {"rating": 3}),
        "vote": ("/api/auth/faq-vote/getting-started", {"helpful": True}),
        "reply": (f"/api/auth/tickets/{t['id']}/messages", {"message": "one more thing"}),      # (it reopens: last)
    }


def _stored():
    return tuple(_sql(f"SELECT COUNT(*) FROM {table}")[0][0] for table in ("support_tickets", "ticket_messages", "feedback"))


def test_no_member_support_door_declares_a_json_body():
    # FastAPI reads a DECLARED body whole, before the session check and with no limit.
    for path in DOOR_PATHS:
        assert _route(path).body_field is None, path
    # The control: a door that does declare one says so.
    assert _route("/api/auth/admin/tickets/{ticket_id}/reply").body_field is not None


def test_a_body_past_the_cap_is_refused_before_it_is_parsed(env):
    _, doors = _doors(env)
    before = _stored()
    assert auth_router.SUPPORT_BODY_MAX_BYTES == 64 * 1024
    # Not JSON at all: had it been parsed, the answer would be 422.
    too_big = b'{"message": "' + b"x" * auth_router.SUPPORT_BODY_MAX_BYTES
    for name, (door, _) in doors.items():
        answer = env.client.post(door, content=too_big, headers=JSON)
        assert (answer.status_code, answer.json()["detail"]) == (413, auth_router.SUPPORT_BODY_TOO_LARGE), name
        # ...and sent in pieces with no length announced, it is stopped while it is read.
        pieces = env.client.post(door, content=iter([too_big[:40_000], too_big[40_000:]]), headers=JSON)
        assert (pieces.status_code, pieces.json()["detail"]) == (413, auth_router.SUPPORT_BODY_TOO_LARGE), name
    assert _stored() == before and env.pings == [] and env.pushes == []
    # The member reads that sentence (the page prints a 413's detail): plain words, no dash.
    said = auth_router.SUPPORT_BODY_TOO_LARGE
    assert said == "That is too long to send. Shorten it and try again."
    assert chr(0x2014) not in said and chr(0x2013) not in said
    # The control: the same broken JSON under the cap is parsed, and refused the way it always was.
    small = env.client.post(doors["reply"][0], content=b'{"message": "', headers=JSON)
    assert small.status_code == 422 and small.json()["detail"][0]["type"] == "json_invalid"


def test_a_vote_on_a_help_article_is_taken_and_refused_as_it_always_was(env):
    # The Support page's "Was this helpful?" door (2026-12-26 review: it was the one member door on that page
    # still declaring its body). Capped like the rest, and the same answers as before for what it is sent.
    env.who.as_("member")
    door = "/api/auth/faq-vote/getting-started"
    assert env.client.post(door, json={"helpful": True}).status_code == 200
    assert env.client.post(door, json={"helpful": False}).status_code == 200
    assert env.client.post(door, json={}).status_code == 422
    assert env.client.post(door, json={"helpful": "perhaps"}).status_code == 422
    assert env.client.post("/api/auth/faq-vote/" + "x" * 65, json={"helpful": True}).status_code == 400


def test_the_session_is_checked_before_the_body_is_read(env):
    _, doors = _doors(env)
    before = _stored()

    def nobody():
        raise HTTPException(401, "Not authenticated")
    app.dependency_overrides[get_current_user] = nobody
    too_big = b"x" * (auth_router.SUPPORT_BODY_MAX_BYTES + 1)
    for name, (door, body) in doors.items():
        assert env.client.post(door, content=too_big, headers=JSON).status_code == 401, name       # not 413
        assert env.client.post(door, content=b"not json", headers=JSON).status_code == 401, name   # not 422
        assert env.client.post(door, json=body).status_code == 401, name
    assert _stored() == before


def test_the_doors_take_and_refuse_what_they_always_did(env):
    t, doors = _doors(env)
    for name in ("feedback", "conversation", "report", "rating", "reply"):
        door, body = doors[name]
        # A field this server does not know (a newer page) is ignored, as before.
        answer = env.client.post(door, json={**body, "from_a_newer_page": True})
        assert answer.status_code == 200, (name, answer.text)
    assert _stored() == (3, 4, 1)          # the closed one and two new; their first messages and a reply; one feedback
    reply = doors["reply"][0]
    # The longest message the page allows, in a script that takes three bytes a character, is far under the cap.
    longest = env.client.post(reply, json={"message": chr(0x3042) * auth_router.SUPPORT_MESSAGE_MAX})
    assert longest.status_code == 200 and len(longest.json()["message"]) == auth_router.SUPPORT_MESSAGE_MAX

    missing = env.client.post(reply, json={})
    assert missing.status_code == 422
    assert (missing.json()["detail"][0]["type"], missing.json()["detail"][0]["loc"]) == ("missing", ["body", "message"])
    nothing = env.client.post(reply)
    assert nothing.status_code == 422 and nothing.json()["detail"][0]["loc"] == ["body"]
    wrong = env.client.post(doors["rating"][0], json={"rating": "great"})
    assert wrong.status_code == 422 and wrong.json()["detail"][0]["loc"] == ["body", "rating"]
    over = env.client.post(reply, json={"message": "x" * (auth_router.SUPPORT_MESSAGE_MAX + 1)})
    assert (over.status_code, over.json()["detail"]) == (400, auth_router._MESSAGE_TOO_LONG)
    empty = env.client.post(reply, json={"message": "   "})
    assert (empty.status_code, empty.json()["detail"]) == (400, "Message is required")
    assert len(_messages(t["id"])) == 3    # the first, "one more thing" and the longest: no refusal stored a thing


# ── 2. LOGS ──────────────────────────────────────────────────────────────────

ADDRESS = "sam.member@local.dev"
SUBJECT = "My broker login stopped working"
WORDS = "It works again. Thank you for telling us."


class _Provider:
    """Stands in for the mail provider's client (email_service._resend): keeps what it was asked to send, and
    can refuse it or sit on it."""
    def __init__(self, fails=None, hold=None, patience=5):
        self.asked, self.fails, self.hold, self.patience = [], fails, hold, patience
        self.Emails = self

    def send(self, message):
        self.asked.append(message)
        if self.hold is not None:
            self.hold.wait(self.patience)
        if self.fails is not None:
            raise self.fails


def _reply_email(address=ADDRESS, **over):
    return email_service.send_support_reply_email(
        address, "Sam Member", SUBJECT, WORDS, "https://uct.local.dev/support?t=t1", **{"label": "Report 1042", **over})


@pytest.fixture()
def lines(caplog):
    caplog.set_level(logging.INFO, logger=email_service.logger.name)

    def read():
        return [r.getMessage() for r in caplog.records if r.name == email_service.logger.name]
    return read


def _nothing_of_the_member(logged):
    said = "\n".join(logged)
    for part in (ADDRESS, "sam.member", SUBJECT, "broker", "Sam"):
        assert part not in said, part


def test_a_masked_address_is_a_first_letter_three_stars_and_the_domain():
    mask = email_service.masked_address
    assert mask("sam.member@local.dev") == "s***@local.dev"
    assert mask("  Sam@Local.Dev ") == "S***@Local.Dev"
    assert mask("s@local.dev") == "s***@local.dev"             # a one-letter name reads like a long one
    for nothing in (None, "", "   ", "no-at-sign", "sam@"):
        assert mask(nothing) == "***", nothing


def test_the_mail_service_masks_with_the_pattern_support_masks_with():
    # One pattern in two files, on purpose: the mail service is in the bars-api service's import closure and may
    # not import support code (tests/test_bars_api_closure.py). This holds the two equal.
    assert email_service._ADDRESS_IN_TEXT.pattern == support_notices.EMAIL_PATTERN.pattern
    said = email_service._logged_error(RuntimeError("could not deliver to sam@local.dev: mailbox full"), ())
    assert said == "RuntimeError: could not deliver to (email) mailbox full"


def test_a_reply_emails_log_lines_carry_neither_the_address_nor_the_subject(monkeypatch, lines):
    provider = _Provider()
    monkeypatch.setattr(email_service, "_resend", provider)
    assert _reply_email() is True
    assert _reply_email(fixed=True) is True
    assert _reply_email(label="") is True                        # a conversation no migration has numbered
    assert _reply_email(label="Sam's broker 12") is True         # a label that is not a kind and a number is not logged
    # What was SENT is whole: the member's address, and the subject line with their words.
    assert [m["to"] for m in provider.asked] == [[ADDRESS]] * 4
    assert [m["subject"] for m in provider.asked[:3]] == [
        f"Re: Report 1042: {SUBJECT}", "Fixed: Report 1042", f"Re: {SUBJECT}"]
    assert lines() == ["[email] Sent support reply (Report 1042) to s***@local.dev"] * 2 + [
        "[email] Sent support reply to s***@local.dev"] * 2
    _nothing_of_the_member(lines())


def test_a_reply_email_that_fails_says_why_without_the_member(monkeypatch, lines):
    refusal = RuntimeError(f"550 mailbox {ADDRESS} refused 'Re: Report 1042: {SUBJECT}' ({SUBJECT})")
    monkeypatch.setattr(email_service, "_resend", _Provider(fails=refusal))
    assert _reply_email() is False
    assert lines() == ["[email] Failed to send support reply (Report 1042) to s***@local.dev: "
                       "RuntimeError: 550 mailbox (email) refused '(subject)' ((subject))"]
    _nothing_of_the_member(lines())


def test_a_reply_email_that_is_not_sent_is_logged_the_same_way(monkeypatch, lines):
    monkeypatch.setattr(email_service, "_resend", None)
    assert _reply_email() is False                               # no provider configured
    monkeypatch.setattr(email_service, "_resend", _Provider())
    assert _reply_email("robot@uct.internal") is False           # an address no mail can reach
    hold = threading.Event()
    monkeypatch.setattr(email_service, "_resend", _Provider(hold=hold))
    monkeypatch.setattr(email_service, "_SEND_TIMEOUT_S", 0.05)
    try:
        assert _reply_email() is False                           # the provider did not answer in time
    finally:
        hold.set()
    assert lines() == [
        "[email] Skipping email to s***@local.dev (Resend not configured)",
        "[email] Not sending support reply (Report 1042) to r***@uct.internal: the domain cannot receive mail",
        "[email] Timed out (>0.05s) sending support reply (Report 1042) to s***@local.dev"]
    _nothing_of_the_member(lines())


def test_every_other_email_logs_what_it_always_did(monkeypatch, lines):
    monkeypatch.setattr(email_service, "_resend", _Provider())
    assert email_service.send_email("m@local.dev", "Verify your email", "<p>x</p>") is True
    assert _reply_email() is True
    assert email_service.send_email("m@local.dev", "Verify your email", "<p>x</p>") is True    # the mask ends with the reply
    monkeypatch.setattr(email_service, "_resend", _Provider(fails=RuntimeError("the provider said no")))
    assert email_service.send_email("m@local.dev", "Verify your email", "<p>x</p>") is False
    assert lines() == [
        "[email] Sent 'Verify your email' to m@local.dev",
        "[email] Sent support reply (Report 1042) to s***@local.dev",
        "[email] Sent 'Verify your email' to m@local.dev",
        "[email] Failed to send 'Verify your email' to m@local.dev: the provider said no"]

    # ...and it ends with a reply that could not even be handed over.
    def broken(*args):
        raise RuntimeError("no")
    monkeypatch.setattr(email_service, "send_email", broken)
    with pytest.raises(RuntimeError):
        _reply_email()
    assert email_service._LOGGED_AS.get() is None


# ── 3. TWICE ─────────────────────────────────────────────────────────────────

def test_a_members_reply_sent_twice_is_stored_once(env):
    t = _open(env)
    first = _say(env, t["id"], "It is still frozen")
    again = _say(env, t["id"], "  It is still frozen ")            # the same words, as they are stored
    assert first.status_code == again.status_code == 200
    assert again.json() == first.json() and set(first.json()) == {"id", "message", "sender_role"}
    assert [m["message"] for m in _messages(t["id"])] == ["It froze at the open", "It is still frozen"]
    # The team is told once: one post, and one push to each admin's phone.
    assert [p["title"].split(" ", 1)[1] for p in env.pings] == ["New reply"]
    assert len(env.pushes) == 2
    # It is a REPLY sent twice that is one message. The words the conversation opened with, sent as a reply,
    # are a reply (that door has its own guard: the draft's token).
    fresh = _open(env, subject="Another one", message="Is it down?")
    assert _say(env, fresh["id"], "Is it down?").json()["id"] != fresh["message_id"]
    assert [m["message"] for m in _messages(fresh["id"])] == ["Is it down?", "Is it down?"]


def test_only_the_same_words_a_moment_ago_are_a_repeat(env):
    t = _open(env)
    one = _say(env, t["id"], "Still frozen").json()
    other_words = _say(env, t["id"], "Still frozen!").json()
    assert other_words["id"] != one["id"]
    two = _say(env, t["id"], "Still frozen").json()                # no longer the newest thing said
    assert two["id"] not in (one["id"], other_words["id"])
    add_ticket_message(t["id"], env.who.admin["id"], "seen on Safari only", sender_role="note")
    assert _say(env, t["id"], "Still frozen").json() == two        # a note of ours in between is not theirs to see
    assert _reply(env, t["id"], message="Try it now").status_code == 200
    three = _say(env, t["id"], "Still frozen").json()              # we answered in between
    assert three["id"] != two["id"]
    _earlier(t["id"], auth_router.REPLY_REPEAT_S + 1)
    four = _say(env, t["id"], "Still frozen").json()               # the same words, half a minute on
    assert four["id"] != three["id"]
    assert [m["role"] for m in _messages(t["id"])] == ["user", "user", "user", "user", "note", "admin", "user", "user"]


def test_a_double_press_reopens_once_and_the_same_words_after_a_closing_are_news(env):
    t = _open(env)
    _sql("UPDATE support_tickets SET status = 'resolved', outcome = 'answered' WHERE id = ?", (t["id"],))
    first = _say(env, t["id"], "It is back")                       # this one reopens it
    assert _ticket(t["id"])["status"] == "open" and len(env.pings) == 1 and len(env.pushes) == 2
    again = _say(env, t["id"], "It is back")                       # the press arrives twice: nothing in between
    assert again.json() == first.json()
    assert len(_messages(t["id"])) == 2 and len(env.pings) == 1 and len(env.pushes) == 2

    # We close it, and THEN the same words arrive, still inside the half minute. That is not the press arriving
    # twice: something happened in between, so it is stored, it reopens the conversation and the team is told.
    # (Until the 2026-12-26 review it was answered with the first message, and the conversation stayed closed.)
    assert _reply(env, t["id"], outcome="answered").status_code == 200        # closed with an empty box: no message
    assert (_ticket(t["id"])["status"], _ticket(t["id"])["outcome"], len(_messages(t["id"]))) == ("resolved", "answered", 2)
    told = (len(env.pings), len(env.pushes))
    news = _say(env, t["id"], "It is back")
    assert news.status_code == 200 and news.json()["id"] != first.json()["id"]
    assert [m["message"] for m in _messages(t["id"])] == ["It froze at the open", "It is back", "It is back"]
    assert (_ticket(t["id"])["status"], _ticket(t["id"])["outcome"]) == ("open", None)
    assert (len(env.pings), len(env.pushes)) == (told[0] + 1, told[1] + 2)
    # The member closing it themselves is a closing like ours.
    assert env.client.post(f"/api/auth/tickets/{t['id']}/resolve").status_code == 200
    assert _say(env, t["id"], "It is back").json()["id"] not in (first.json()["id"], news.json()["id"])
    assert _ticket(t["id"])["status"] == "open" and len(_messages(t["id"])) == 4
    # ...and with it open again, the press arriving twice is one message once more.
    assert len(_messages(t["id"])) == 4 and _say(env, t["id"], "It is back").status_code == 200
    assert len(_messages(t["id"])) == 4
    # Somebody else's conversation is still not theirs to write in.
    assert _say(env, t["id"], "It is back", as_="other").status_code == 404


def test_two_replies_that_are_only_a_picture_are_two_replies(env):
    # A reply with a picture and no words carries the same words every time, so "the same words twice" says
    # nothing about it: each one has a picture of its own.
    t = _open(env)
    words = auth_router.PICTURE_ONLY_WORDS
    one = _say(env, t["id"], words).json()
    two = _say(env, t["id"], f"  {words} ").json()                 # trimmed like any reply
    assert two["id"] != one["id"] and two["message"] == one["message"] == words
    assert [m["message"] for m in _messages(t["id"])] == ["It froze at the open", words, words]
    assert len(env.pings) == 2 and len(env.pushes) == 4            # the team is told of each
    # The member's own words are still one message when the press arrives twice, right after a picture too.
    typed = _say(env, t["id"], "See the picture").json()
    assert _say(env, t["id"], "See the picture").json() == typed
    assert len(_messages(t["id"])) == 4


def test_the_picture_only_words_are_the_ones_the_page_sends():
    # One fact in two files: the page's constant is read here, not typed again.
    page = (pathlib.Path(__file__).resolve().parents[1] / "app" / "src" / "lib" / "supportWords.js").read_text(encoding="utf-8")
    found = re.findall(r"^export const PICTURE_ONLY_WORDS = '([^']*)'$", page, flags=re.M)
    assert found == [auth_router.PICTURE_ONLY_WORDS] == ["(picture attached)"]


def test_a_members_reply_is_stored_under_the_lock_the_teams_replies_are(env, monkeypatch):
    # Two presses that land together are settled in one order: look, then store, with nobody in between.
    t = _open(env)
    held, real = [], auth_router.add_ticket_message

    def watched(*args, **kw):
        held.append((kw.get("sender_role"), auth_router._REPLY_STORE_LOCK.locked()))
        return real(*args, **kw)
    monkeypatch.setattr(auth_router, "add_ticket_message", watched)
    assert _say(env, t["id"], "Still frozen").status_code == 200
    assert _reply(env, t["id"], message="Try it now").status_code == 200
    assert held == [("user", True), ("admin", True)]
    assert _say(env, "no-such-conversation", "hello").status_code == 404
    assert not auth_router._REPLY_STORE_LOCK.locked()             # and a refusal lets go of it


# ── 4. UNSEEN ────────────────────────────────────────────────────────────────

def test_closing_over_a_message_the_owner_has_not_seen_is_refused(env):
    t = _open(env)
    seen = _admin_view(env, t["id"])["messages"][-1]["id"]          # the newest message on his screen
    assert seen == t["message_id"]
    _say(env, t["id"], "Wait, it happens on the screener too")       # the member writes while he types
    before = (_messages(t["id"]), _ticket(t["id"])["status"], _ticket(t["id"])["outcome"])
    for body in ({"message": "Fixed in today's release", "outcome": "fixed"},
                 {"outcome": "answered"},                                          # closed with nothing to add
                 {"message": "Done", "resolve": True}):
        refused = _reply(env, t["id"], **body, seen_message_id=seen)
        assert (refused.status_code, refused.json()) == (409, {"detail": "member_wrote_again"}), body
    assert (_messages(t["id"]), _ticket(t["id"])["status"], _ticket(t["id"])["outcome"]) == before
    assert env.sent == [] and auth_router.MEMBER_WROTE_AGAIN == "member_wrote_again"

    # A reply that closes nothing is not held up: it goes under the member's message, and he reads both.
    assert _reply(env, t["id"], message="Looking into it", seen_message_id=seen).status_code == 200
    # Neither is a note (a note never closes anything, whatever outcome is sent with it).
    note = _reply(env, t["id"], message="check the screener", note=True, outcome="fixed", seen_message_id=seen)
    assert note.status_code == 200 and _ticket(t["id"])["status"] == "in_progress"
    # Once his screen shows the newest message, the same press closes it.
    newest = _admin_view(env, t["id"])["messages"][-1]["id"]
    done = _reply(env, t["id"], message="Fixed in today's release", outcome="fixed", seen_message_id=newest)
    assert done.status_code == 200
    assert (_ticket(t["id"])["status"], _ticket(t["id"])["outcome"]) == ("resolved", "fixed")


def test_only_a_members_message_holds_a_close(env):
    t = _open(env)
    add_ticket_message(t["id"], env.who.admin2["id"], "I told him by phone", sender_role="note")   # a colleague's note
    add_ticket_message(t["id"], env.who.admin2["id"], "We are on it", sender_role="admin")         # and reply
    closed = _reply(env, t["id"], outcome="answered", seen_message_id=t["message_id"])
    assert closed.status_code == 200 and _ticket(t["id"])["status"] == "resolved"


def test_without_the_field_closing_is_what_it_was(env):
    for n, blank in enumerate(({}, {"seen_message_id": None}, {"seen_message_id": ""})):
        t = _open(env, subject=f"Conversation {n}")
        _say(env, t["id"], "One more thing")
        closed = _reply(env, t["id"], message="Fixed", outcome="fixed", **blank)      # every page before 2026-12-26
        assert closed.status_code == 200 and _ticket(t["id"])["status"] == "resolved", blank


def test_an_id_that_is_not_in_the_conversation_is_a_screen_out_of_date(env):
    t, other = _open(env), _open(env, subject="Another one")
    # A number is taken too (and read as its digits): no client is answered 422 for sending one.
    for unknown in ("no-such-message", other["message_id"], 12345, 0):
        refused = _reply(env, t["id"], outcome="answered", seen_message_id=unknown)
        assert (refused.status_code, refused.json()["detail"]) == (409, "member_wrote_again"), unknown
    assert _ticket(t["id"])["status"] == "open"
    assert _reply(env, t["id"], outcome="answered", seen_message_id=f"  {t['message_id']} ").status_code == 200


# ── 6. RATING ────────────────────────────────────────────────────────────────

def test_a_not_good_rating_posts_the_number_the_rating_and_the_link(env):
    t = _open(env, subject=SUBJECT)
    _sql("UPDATE support_tickets SET status = 'resolved' WHERE id = ?", (t["id"],))
    env.who.as_("member")
    comment = "Nobody answered for a week. Write to me at sam.member@local.dev"
    rated = env.client.post(f"/api/auth/tickets/{t['id']}/rating", json={"rating": 1, "comment": comment})
    assert rated.status_code == 200
    assert env.pings == [{
        "title": "Support rated: not good",
        "description": f"R-{t['public_no']} {DOT} rated not good",
        "fields": [{"name": "Open", "value": f"{auth_router.DASHBOARD_URL}/admin?section=support&t={t['id']}",
                    "inline": False}],
        "color": support_notices.RED}]
    posted = json.dumps(env.pings)
    for typed in ("Nobody", "week", "Sam", "broker", "@"):
        assert typed not in posted, typed
    # The comment is where the owner reads it: in the inbox.
    assert _admin_view(env, t["id"])["ticket"]["rating_comment"] == comment
    assert env.pushes == []


# ── 7. EMAIL ─────────────────────────────────────────────────────────────────

def _emails(view):
    """What the admin's read says about the email of each of our replies, oldest first."""
    return [m["email"] for m in view["messages"] if m["sender_role"] == "admin"]


def _again(env, ticket_id, message_id, as_="admin"):
    env.who.as_(as_)
    return env.client.post(f"/api/auth/admin/tickets/{ticket_id}/messages/{message_id}/email")


def _columns(table):
    return {name: (kind, notnull, default) for _, name, kind, notnull, default, _ in _sql(f"PRAGMA table_info({table})")}


def test_each_reply_says_what_happened_to_its_email(env, capsys):
    t = _open(env)
    assert _emails(_admin_view(env, t["id"])) == []
    assert _reply(env, t["id"], message="Looking into it").status_code == 200           # emailed
    assert _reply(env, t["id"], message="Found it").status_code == 200                  # inside ten minutes: held back
    assert len(env.sent) == 1
    _earlier(t["id"], 11 * 60)
    env.mail["answer"] = False
    assert _reply(env, t["id"], message="A fix is on its way").status_code == 200       # the provider refused it
    env.mail["answer"] = True
    assert _reply(env, t["id"], message="It is out").status_code == 200                 # the last one never went: emailed
    _earlier(t["id"], 11 * 60)
    env.mail["answer"] = RuntimeError("no route to m@local.dev")
    assert _reply(env, t["id"], message="Tell us if it comes back").status_code == 200  # the send blew up: the reply stands
    assert _reply(env, t["id"], message="call him on Monday", note=True).status_code == 200
    assert len(env.sent) == 4

    view = _admin_view(env, t["id"])
    assert _emails(view) == ["sent", "quiet", "failed", "sent", "failed"]
    assert [m["email_state"] for m in _messages(t["id"])] == [None, "sent", "quiet", "failed", "sent", "failed", None]
    # The stored column is never sent, and the member's own message still carries the member's address.
    assert all("email_state" not in m for m in view["messages"])
    assert view["messages"][0]["email"] == "m@local.dev"
    # What the server's own log says of the failure names no address.
    assert "m@local.dev" not in capsys.readouterr().err


def test_the_admin_is_told_until_when_a_reply_sends_no_email(env):
    t = _open(env)

    def until():
        return _admin_view(env, t["id"])["email_quiet_until"]

    assert until() is None                                        # the member wrote last: a reply now is emailed
    reply = _reply(env, t["id"], message="Looking into it").json()
    at = datetime.fromisoformat(_sql("SELECT created_at FROM ticket_messages WHERE id = ?", (reply["id"],))[0][0])
    assert until() == (at + timedelta(seconds=auth_router.REPLY_EMAIL_QUIET_S)).strftime("%Y-%m-%dT%H:%M:%SZ")
    assert auth_router.REPLY_EMAIL_QUIET_S == 600
    add_ticket_message(t["id"], env.who.admin["id"], "a note changes nothing", sender_role="note")
    assert until() is not None
    _sql("UPDATE ticket_messages SET email_state = 'failed' WHERE id = ?", (reply["id"],))
    assert until() is None                                        # that email never went out: nothing to keep quiet after
    _sql("UPDATE ticket_messages SET email_state = 'sent' WHERE id = ?", (reply["id"],))
    _earlier(t["id"], auth_router.REPLY_EMAIL_QUIET_S)
    assert until() is None                                        # ten minutes on
    _reply(env, t["id"], message="Found it")
    assert until() is not None
    _say(env, t["id"], "Thanks")
    assert until() is None                                        # the member wrote last again


def test_a_reply_whose_email_failed_can_be_sent_again(env):
    t = _open(env)
    env.mail["answer"] = False
    reply = _reply(env, t["id"], message="Looking into it").json()
    assert _emails(_admin_view(env, t["id"])) == ["failed"]
    still = _again(env, t["id"], reply["id"])
    assert (still.status_code, still.json()) == (200, {"email": "failed"})           # still down: said, and kept
    assert _emails(_admin_view(env, t["id"])) == ["failed"]
    env.mail["answer"] = True
    went = _again(env, t["id"], reply["id"])
    assert (went.status_code, went.json()) == (200, {"email": "sent"})
    assert _emails(_admin_view(env, t["id"])) == ["sent"]
    # The same email each time: the member's address, the reply's words, the link, what the conversation is called.
    assert len(env.sent) == 3 and env.sent[0] == env.sent[1] == env.sent[2] == dict(
        email="m@local.dev", subject="Chart froze", text="Looking into it",
        url=f"{auth_router.DASHBOARD_URL}/support?t={t['id']}", label=f"Report {t['public_no']}")
    # It went: there is nothing to send again.
    refused = _again(env, t["id"], reply["id"])
    assert (refused.status_code, refused.json()["detail"]) == (400, auth_router.EMAIL_AGAIN_NOT_THIS_ONE)
    assert len(env.sent) == 3 and len(_messages(t["id"])) == 2                       # and no message was added
    # The team's record of the two presses: the number and what happened, no address and none of the words.
    assert [d for (d,) in _sql("SELECT details FROM activity_log WHERE action = 'ticket_reply_email_again' "
                                "ORDER BY rowid")] == [f"R-{t['public_no']}: failed", f"R-{t['public_no']}: sent"]


def test_a_reply_held_back_by_the_quiet_window_can_be_sent(env):
    t = _open(env)
    _reply(env, t["id"], message="Looking into it")
    held = _reply(env, t["id"], message="Found it").json()
    assert len(env.sent) == 1 and _emails(_admin_view(env, t["id"])) == ["sent", "quiet"]
    assert _again(env, t["id"], held["id"]).json() == {"email": "sent"}
    assert env.sent[-1]["text"] == "Found it" and "fixed" not in env.sent[-1]
    assert _emails(_admin_view(env, t["id"])) == ["sent", "sent"]


def test_the_fixed_email_sent_again_says_fixed_while_the_report_stands_fixed(env):
    t = _open(env)
    env.mail["answer"] = False
    told = _reply(env, t["id"], message="Fixed in today's release", outcome="fixed").json()
    assert env.sent[-1].get("fixed") is True and _emails(_admin_view(env, t["id"])) == ["failed"]
    env.mail["answer"] = True
    assert _again(env, t["id"], told["id"]).json() == {"email": "sent"}
    assert env.sent[-1].get("fixed") is True and env.sent[-1]["text"] == "Fixed in today's release"

    # The member wrote back and it is open again: the same words go as an ordinary reply.
    t = _open(env, subject="Another one")
    env.mail["answer"] = False
    told = _reply(env, t["id"], message="Fixed in today's release", outcome="fixed").json()
    _say(env, t["id"], "It is not fixed for me")
    env.mail["answer"] = True
    assert _again(env, t["id"], told["id"]).json() == {"email": "sent"}
    assert "fixed" not in env.sent[-1] and env.sent[-1]["text"] == "Fixed in today's release"


def test_a_reply_sent_again_is_the_ordinary_email_unless_that_reply_closed_the_report_as_fixed(env):
    # The reply asked a question and its email failed. Later the report is closed as fixed with an empty box.
    # Sent again, it is still the question it was. (Until the 2026-12-26 review it went out titled "Fixed".)
    t = _open(env)
    env.mail["answer"] = False
    asked = _reply(env, t["id"], message="Can you send a screenshot?").json()
    assert _reply(env, t["id"], outcome="fixed").status_code == 200
    assert (_ticket(t["id"])["status"], _ticket(t["id"])["outcome"], len(_messages(t["id"]))) == ("resolved", "fixed", 2)
    env.mail["answer"] = True
    assert _again(env, t["id"], asked["id"]).json() == {"email": "sent"}
    assert env.sent[-1] == dict(email="m@local.dev", subject="Chart froze", text="Can you send a screenshot?",
                                url=f"{auth_router.DASHBOARD_URL}/support?t={t['id']}", label=f"Report {t['public_no']}")

    # The other way round: closed as fixed with an empty box first, and a reply after it.
    t = _open(env, subject="Another one")
    assert _reply(env, t["id"], outcome="fixed").status_code == 200
    env.mail["answer"] = False
    later = _reply(env, t["id"], message="Clear your cache as well").json()
    assert (_ticket(t["id"])["status"], _ticket(t["id"])["outcome"]) == ("resolved", "fixed")
    env.mail["answer"] = True
    assert _again(env, t["id"], later["id"]).json() == {"email": "sent"}
    assert "fixed" not in env.sent[-1] and env.sent[-1]["text"] == "Clear your cache as well"

    # Which reply closed a conversation is written on that reply, once, and is what decides.
    t = _open(env, subject="A third one")
    env.mail["answer"] = False
    plain = _reply(env, t["id"], message="Looking into it").json()
    _earlier(t["id"], 11 * 60)
    told = _reply(env, t["id"], message="Fixed in today's release", outcome="fixed").json()
    assert _sql("SELECT id, closed_as FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at, rowid", (t["id"],)) == [
        (t["message_id"], None), (plain["id"], None), (told["id"], "fixed")]
    assert _columns("ticket_messages")["closed_as"] == ("TEXT", 0, None)             # nullable, no default
    with pytest.raises(ValueError):
        auth_service.set_message_closed_as(told["id"], "done")
    env.mail["answer"] = True
    assert _again(env, t["id"], plain["id"]).json() == {"email": "sent"}             # not the newest, and it closed nothing
    assert "fixed" not in env.sent[-1]
    # It is the team's bookkeeping: the admin's read does not send it, and a member's never could.
    assert all("closed_as" not in m for m in _admin_view(env, t["id"])["messages"])
    # A database from before the column reads as "no reply closed anything": the ordinary email.
    raw = sqlite3.connect(auth_db._DB_PATH)
    raw.execute("ALTER TABLE ticket_messages DROP COLUMN closed_as")
    raw.commit()
    raw.close()
    assert _again(env, t["id"], told["id"]).json() == {"email": "sent"}
    assert "fixed" not in env.sent[-1] and env.sent[-1]["text"] == "Fixed in today's release"


def test_only_our_reply_with_a_failed_or_held_email_is_sent_again(env):
    t, theirs = _open(env), _open(env, subject="Billing date", by="other")
    went = _reply(env, t["id"], message="Looking into it").json()
    note = _reply(env, t["id"], message="call him", note=True).json()
    said = _say(env, t["id"], "Thanks").json()
    for ticket_id, message_id, status in (
            (t["id"], went["id"], 400),                    # its email was sent
            (t["id"], note["id"], 400),                    # a note is never emailed
            (t["id"], said["id"], 400),                    # the member's own message
            (t["id"], t["message_id"], 400),
            (t["id"], "no-such-message", 404),
            (t["id"], theirs["message_id"], 404),          # a message of another conversation
            ("no-such-conversation", went["id"], 404)):
        limiter.reset()
        assert _again(env, ticket_id, message_id).status_code == status, (message_id, status)
    assert len(env.sent) == 1


def test_sending_again_is_a_real_admins_press_a_few_times_a_minute(env):
    t = _open(env)
    env.mail["answer"] = False
    reply = _reply(env, t["id"], message="Looking into it").json()
    env.mail["answer"] = True
    for who in ("member", "other", "smoke"):                     # the smoke account is an admin, and not a person
        assert _again(env, t["id"], reply["id"], as_=who).status_code == 403, who
    assert len(env.sent) == 1 and _messages(t["id"])[-1]["email_state"] == "failed"
    limiter.reset()
    assert auth_router.REPLY_EMAIL_AGAIN_LIMIT == "6/minute"
    assert [_again(env, t["id"], reply["id"]).status_code for _ in range(7)] == [200] + [400] * 5 + [429]
    assert len(env.sent) == 2


def test_a_conversation_with_no_address_is_owed_no_email(env):
    t = _open(env)
    # The account is gone and the conversation is still here: there is no address to write to.
    raw = sqlite3.connect(auth_db._DB_PATH)
    raw.execute("UPDATE support_tickets SET user_id = 'gone' WHERE id = ?", (t["id"],))
    raw.commit()
    raw.close()
    reply = _reply(env, t["id"], message="Looking into it").json()
    assert env.sent == [] and _emails(_admin_view(env, t["id"])) == [None]
    assert _again(env, t["id"], reply["id"]).status_code == 400
    _sql("UPDATE ticket_messages SET email_state = 'failed' WHERE id = ?", (reply["id"],))
    refused = _again(env, t["id"], reply["id"])
    assert (refused.status_code, refused.json()["detail"]) == (400, auth_router.EMAIL_AGAIN_NO_ADDRESS)
    assert env.sent == []


# A send whose wait ran out (2026-12-26 review). The mail service waits ten seconds for the provider and then
# answers False, with the send still going. That False was stored as "failed": the owner read "The email didn't
# go", pressed "Send the email again", and the member could be sent the reply twice.

def _until(true, seconds=10.0):
    """Wait for something another thread does. False when it did not happen in time."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if true():
            return True
        time.sleep(0.01)
    return bool(true())


@pytest.fixture()
def slow_mail(env, monkeypatch):
    """The real mail service in place of the stand-in, over a provider that sits on every send until it is let
    go, and a wait short enough to run out. On the way out it lets go and waits for every late result to be
    written, so no send outlives its test (or the test's database)."""
    hold = threading.Event()
    provider = _Provider(hold=hold, patience=120)          # it is let go by the test, never by the clock
    monkeypatch.setattr(auth_router, "send_support_reply_email", email_service.send_support_reply_email)
    monkeypatch.setattr(email_service, "_resend", provider)
    monkeypatch.setattr(email_service, "_SEND_TIMEOUT_S", 0.05)

    def let_go():
        hold.set()
        monkeypatch.setattr(email_service, "_SEND_TIMEOUT_S", 10.0)      # from here on a send ends inside its wait

    yield SimpleNamespace(provider=provider, let_go=let_go)
    hold.set()
    assert _until(lambda: not auth_router._REPLY_EMAILS_SENDING)


def _email_state(message_id):
    return _sql("SELECT email_state FROM ticket_messages WHERE id = ?", (message_id,))[0][0]


def test_the_mail_service_hands_over_a_send_that_outlived_its_wait(monkeypatch):
    hold = threading.Event()
    monkeypatch.setattr(email_service, "_resend", _Provider(hold=hold))
    monkeypatch.setattr(email_service, "_SEND_TIMEOUT_S", 0.05)
    try:
        with email_service.still_sending() as jobs:
            assert _reply_email() is False                       # what every caller is answered: not sent, so far
        assert len(jobs) == 1 and not jobs[0].done()             # ...and the caller that asked holds the send itself
    finally:
        hold.set()
    concurrent.futures.wait(jobs, timeout=10)
    assert jobs[0].done() and email_service.job_went(jobs[0]) is True

    # One that the provider refuses in the end did not go.
    hold = threading.Event()
    monkeypatch.setattr(email_service, "_resend", _Provider(hold=hold, fails=RuntimeError("the provider said no")))
    try:
        with email_service.still_sending() as jobs:
            assert _reply_email() is False
    finally:
        hold.set()
    concurrent.futures.wait(jobs, timeout=10)
    assert jobs[0].done() and email_service.job_went(jobs[0]) is False

    # A send that ends inside its wait, or is never started, leaves nothing to hold.
    monkeypatch.setattr(email_service, "_SEND_TIMEOUT_S", 10.0)
    monkeypatch.setattr(email_service, "_resend", _Provider())
    with email_service.still_sending() as jobs:
        assert _reply_email() is True and _reply_email("robot@uct.internal") is False
    assert jobs == [] and email_service._STILL_SENDING.get() is None


def test_a_send_whose_wait_ran_out_is_pending_and_never_failed(env, slow_mail):
    t = _open(env)
    reply = _reply(env, t["id"], message="Looking into it").json()
    # Not "failed": the send is still going and may arrive.
    assert _email_state(reply["id"]) == "pending" and _emails(_admin_view(env, t["id"])) == ["pending"]
    assert len(slow_mail.provider.asked) == 1
    # While it is going, "Send the email again" starts no second send.
    refused = _again(env, t["id"], reply["id"])
    assert (refused.status_code, refused.json()) == (409, {"detail": "email_still_sending"})
    assert auth_router.EMAIL_STILL_SENDING == "email_still_sending"
    assert len(slow_mail.provider.asked) == 1 and _email_state(reply["id"]) == "pending"

    slow_mail.let_go()                                           # the provider answers at last: it took the email
    assert _until(lambda: _email_state(reply["id"]) == "sent")   # the late result is written on the reply
    assert _emails(_admin_view(env, t["id"])) == ["sent"]
    # It went: there is nothing to send again, and the member was sent it once.
    refused = _again(env, t["id"], reply["id"])
    assert (refused.status_code, refused.json()["detail"]) == (400, auth_router.EMAIL_AGAIN_NOT_THIS_ONE)
    assert len(slow_mail.provider.asked) == 1
    assert auth_service.EMAIL_STATES == ("sent", "failed", "quiet", "pending")


def test_a_late_failure_is_written_as_failed_and_can_then_be_sent_again(env, slow_mail, capsys):
    t = _open(env)
    reply = _reply(env, t["id"], message="Looking into it").json()
    assert _email_state(reply["id"]) == "pending"
    slow_mail.provider.fails = RuntimeError("550 mailbox m@local.dev refused")
    slow_mail.let_go()                                           # the provider answers at last: it refused
    assert _until(lambda: _email_state(reply["id"]) == "failed")
    assert _emails(_admin_view(env, t["id"])) == ["failed"]
    # What the server's own log says of it names the conversation and the kind of error, no address.
    logged = capsys.readouterr().err
    assert f"reply email for {t['id']} failed: RuntimeError, after the wait for it ran out" in logged
    assert "m@local.dev" not in logged
    # Now it did fail, so it can be sent again, and that one goes.
    slow_mail.provider.fails = None
    went = _again(env, t["id"], reply["id"])
    assert (went.status_code, went.json()) == (200, {"email": "sent"})
    assert len(slow_mail.provider.asked) == 2 and _email_state(reply["id"]) == "sent"


def test_a_second_press_while_the_first_is_still_sending_does_not_send_twice(env, slow_mail):
    t = _open(env)
    reply = add_ticket_message(t["id"], env.who.admin["id"], "Looking into it", sender_role="admin")
    _sql("UPDATE ticket_messages SET email_state = 'failed' WHERE id = ?", (reply["id"],))      # its first email failed
    first = _again(env, t["id"], reply["id"])
    assert (first.status_code, first.json()) == (200, {"email": "pending"})         # the route's own wait ran out
    assert _email_state(reply["id"]) == "pending"
    for _ in range(2):
        second = _again(env, t["id"], reply["id"])
        assert (second.status_code, second.json()) == (409, {"detail": "email_still_sending"})
    assert len(slow_mail.provider.asked) == 1 and _email_state(reply["id"]) == "pending"
    # The mark is the reply's own: another reply of the same conversation is sent as usual (and waits its turn).
    other = add_ticket_message(t["id"], env.who.admin["id"], "Found it", sender_role="admin")
    _sql("UPDATE ticket_messages SET email_state = 'quiet' WHERE id = ?", (other["id"],))
    assert _again(env, t["id"], other["id"]).json() == {"email": "pending"}
    assert len(slow_mail.provider.asked) == 2

    slow_mail.let_go()
    assert _until(lambda: (_email_state(reply["id"]), _email_state(other["id"])) == ("sent", "sent"))
    third = _again(env, t["id"], reply["id"])
    assert (third.status_code, third.json()["detail"]) == (400, auth_router.EMAIL_AGAIN_NOT_THIS_ONE)
    sent = [m["html"] for m in slow_mail.provider.asked]
    assert len(sent) == 2 and "Looking into it" in sent[0] and "Found it" in sent[1]           # each of them once
    # The team's record: the presses that sent, and what was known when they answered.
    assert [d for (d,) in _sql("SELECT details FROM activity_log WHERE action = 'ticket_reply_email_again' "
                                "ORDER BY rowid")] == [f"R-{t['public_no']}: pending"] * 2


def test_a_send_that_ended_as_its_wait_ran_out_is_answered_with_what_happened(env, monkeypatch):
    # The provider's own timeout error reads to the mail service like its wait running out, with the send
    # already over. What is stored and answered is how it ended, and never "pending": nothing is still going.
    provider = _Provider(fails=TimeoutError("the provider timed out"))
    monkeypatch.setattr(auth_router, "send_support_reply_email", email_service.send_support_reply_email)
    monkeypatch.setattr(email_service, "_resend", provider)
    t = _open(env)
    reply = _reply(env, t["id"], message="Looking into it").json()
    assert _email_state(reply["id"]) == "failed" and not auth_router._REPLY_EMAILS_SENDING
    assert _again(env, t["id"], reply["id"]).json() == {"email": "failed"}
    assert _email_state(reply["id"]) == "failed" and not auth_router._REPLY_EMAILS_SENDING
    provider.fails = None
    assert _again(env, t["id"], reply["id"]).json() == {"email": "sent"}
    assert len(provider.asked) == 3 and _email_state(reply["id"]) == "sent"


def test_a_reply_left_pending_by_a_restart_can_be_sent_again(env):
    # The set of sends still going is the process's memory. A reply left "pending" by a send that died with the
    # old process has no send going, and nothing will ever write its result: the owner can send it again.
    t = _open(env)
    env.mail["answer"] = False
    reply = _reply(env, t["id"], message="Looking into it").json()
    _sql("UPDATE ticket_messages SET email_state = 'pending' WHERE id = ?", (reply["id"],))
    assert _emails(_admin_view(env, t["id"])) == ["pending"] and not auth_router._REPLY_EMAILS_SENDING
    env.mail["answer"] = True
    assert _again(env, t["id"], reply["id"]).json() == {"email": "sent"}
    assert _emails(_admin_view(env, t["id"])) == ["sent"]


def test_a_member_is_sent_none_of_it(env):
    t = _open(env)
    env.mail["answer"] = False
    _reply(env, t["id"], message="Looking into it")
    env.mail["answer"] = True
    _reply(env, t["id"], message="Found it")
    _reply(env, t["id"], message="It is out")
    assert [m["email_state"] for m in _messages(t["id"])] == [None, "failed", "sent", "quiet"]

    env.who.as_("member")
    thread = env.client.get(f"/api/auth/tickets/{t['id']}").json()
    assert set(thread) == {"ticket", "messages"}
    assert all(set(m) == set(auth_service.MEMBER_MESSAGE_FIELDS) for m in thread["messages"])
    listed = env.client.get("/api/auth/tickets").json()
    said = _say(env, t["id"], "Thanks").json()
    for answer in (thread, listed, said):
        assert not {key for key in _keys(answer) if "email" in key or key == "new_from_member"}, answer
    # ...and the way to send one again is not a member's.
    assert _again(env, t["id"], thread["messages"][1]["id"], as_="member").status_code == 403


def test_the_column_is_added_to_a_database_from_before(env, monkeypatch):
    t = _open(env)
    assert _columns("ticket_messages")["email_state"] == ("TEXT", 0, None)           # nullable, no default
    raw = sqlite3.connect(auth_db._DB_PATH)
    raw.execute("ALTER TABLE ticket_messages DROP COLUMN email_state")               # a database from before today
    raw.commit()
    raw.close()
    assert "email_state" not in _columns("ticket_messages")
    # Reading still works without it (a server that has not migrated yet): nothing is said about any email.
    assert _emails(_admin_view(env, t["id"])) == [] and _admin_view(env, t["id"])["email_quiet_until"] is None
    monkeypatch.setattr(auth_db, "_SUPPORT_READY_FOR", None)
    auth_service.set_message_email_state(t["message_id"], None)                      # a write brings it up to date first
    assert _columns("ticket_messages")["email_state"] == ("TEXT", 0, None)
    assert [m["email_state"] for m in _messages(t["id"])] == [None]                  # the rows it had say nothing
    auth_db.init_db()                                                                # again is a no-op
    assert list(_columns("ticket_messages")).count("email_state") == 1
    for word in auth_service.EMAIL_STATES:
        auth_service.set_message_email_state(t["message_id"], word)
        assert _messages(t["id"])[0]["email_state"] == word
    with pytest.raises(ValueError):
        auth_service.set_message_email_state(t["message_id"], "delivered")
    assert auth_service.EMAIL_STATES == ("sent", "failed", "quiet", "pending")


# ── 8. LIST ──────────────────────────────────────────────────────────────────

def _list(env, as_="admin", **params):
    env.who.as_(as_)
    answer = env.client.get("/api/auth/admin/tickets", params=params)
    assert answer.status_code == 200, answer.text
    return answer.json()


def _found(env, **params):
    return {row["subject"] for row in _list(env, **params)}


EVERY = {"Chart froze", "Billing date", "A 50%_off code"}


@pytest.fixture()
def three(env):
    froze = _open(env, "Chart froze", "It froze at the open", "bug")                              # Sam Member
    billing = _open(env, "Billing date", "Please move my renewal", "billing", by="other")         # Lee Other
    add_ticket_message(billing["id"], env.who.other["id"], "The INVOICE is wrong too")
    code = _open(env, "A 50%_off code", "Does SAVE50 work? It is in C:\\temp", "question")
    for day, ticket in enumerate((froze, billing, code)):                                         # newest: the code
        _sql("UPDATE support_tickets SET updated_at = ? WHERE id = ?", (f"2026-12-2{day} 10:00:00", ticket["id"]))
    return SimpleNamespace(froze=froze, billing=billing, code=code)


def test_the_list_is_searched_by_subject_name_address_and_words(env, three):
    assert _found(env) == EVERY
    for q, expected in (
            ("froze", {"Chart froze"}),                           # a subject
            ("CHART FROZE", {"Chart froze"}),                     # in any letter case
            ("lee", {"Billing date"}),                            # a member's name
            ("m2@LOCAL", {"Billing date"}),                       # a member's address
            ("invoice", {"Billing date"}),                        # the words of a later message
            ("  renewal \n", {"Billing date"}),                   # trimmed
            ("sam member", {"Chart froze", "A 50%_off code"}),
            ("nothing says this", set())):
        assert _found(env, q=q) == expected, q
    for blank in ("", "   "):
        assert _found(env, q=blank) == EVERY, blank               # nothing to look for is the whole list
    # The team's own notes are looked through too: the list is the team's.
    add_ticket_message(three.froze["id"], env.who.admin["id"], "Repro on Safari only", sender_role="note")
    assert _found(env, q="safari") == {"Chart froze"}
    # The list is not a member's, searched or not.
    env.who.as_("member")
    assert env.client.get("/api/auth/admin/tickets", params={"q": "froze"}).status_code == 403


def test_a_search_is_words_and_never_sql(env, three):
    assert _found(env, q="50%_off") == {"A 50%_off code"}
    assert _found(env, q="%") == {"A 50%_off code"}               # a percent sign, not "anything"
    assert _found(env, q="_") == {"A 50%_off code"}               # an underscore, not "any one character"
    assert _found(env, q="\\") == {"A 50%_off code"}
    for attack in ("' OR '1'='1", "'; DROP TABLE support_tickets; --", '") OR 1=1 --', "%' ESCAPE '", "x' UNION SELECT 1 --"):
        assert _found(env, q=attack) == set(), attack
    assert _found(env) == EVERY


def test_a_search_keeps_the_lists_filter_order_and_limit(env, three):
    assert [row["subject"] for row in _list(env, q="o")] == ["A 50%_off code", "Billing date", "Chart froze"]
    assert [row["subject"] for row in _list(env, q="o", limit=2)] == ["A 50%_off code", "Billing date"]
    _sql("UPDATE support_tickets SET status = 'resolved' WHERE id = ?", (three.billing["id"],))
    assert _found(env, q="o", status="resolved") == {"Billing date"}
    assert _found(env, q="froze", status="resolved") == set()
    assert _found(env, q="o", status="open") == {"A 50%_off code", "Chart froze"}
    # A number finds its one conversation, whatever else is asked for.
    assert _found(env, q="billing", no=three.froze["public_no"]) == {"Chart froze"}
    # The rows are the list's rows: the same keys with a search as without.
    assert set(_list(env, q="froze")[0]) == set(_list(env)[0])


def test_the_list_answers_with_one_to_five_hundred_rows(env, three, monkeypatch):
    assert auth_router.TICKET_LIST_MAX == 500
    # Under 1 is read as 1. (A negative number used to reach the database as "no limit": every conversation.)
    for under in (0, -1, -500):
        assert [row["subject"] for row in _list(env, limit=under)] == ["A 50%_off code"], under
    asked, real = [], auth_router.get_all_tickets

    def watched(**kw):
        asked.append(kw["limit"])
        return real(**kw)
    monkeypatch.setattr(auth_router, "get_all_tickets", watched)
    for limit in (1, 200, 500, 501, 10 ** 9, -3):
        _list(env, limit=limit, q="o")                             # searched or not, the same reading
    _list(env)
    assert asked == [1, 200, 500, 500, 500, 1, 50]
    # What is not a number is refused the way it always was.
    assert env.client.get("/api/auth/admin/tickets", params={"limit": "all"}).status_code == 422


def test_a_search_is_read_to_its_first_hundred_characters(env, three):
    words = "w" * 100
    add_ticket_message(three.froze["id"], env.who.member["id"], f"start {words} end")
    assert auth_service.TICKET_SEARCH_MAX == 100
    assert _found(env, q=words + " and then more that is written nowhere") == {"Chart froze"}
    assert auth_service.ticket_search_term("  " + "x" * 300) == "x" * 100
    assert [auth_service.ticket_search_term(nothing) for nothing in (None, "", "  ", 5)] == [""] * 4


def test_the_list_says_which_conversations_are_new_from_the_member(env):
    t = _open(env)

    def new():
        return {row["id"]: row["new_from_member"] for row in _list(env)}[t["id"]]

    assert new() is True                                          # nobody has opened it
    _earlier(t["id"], 60)
    _admin_view(env, t["id"], as_="smoke")                        # automation's look is not the team's
    assert new() is True
    _admin_view(env, t["id"])                                     # the owner opens it
    assert new() is False
    _say(env, t["id"], "One more thing")                          # the member writes again
    assert new() is True
    _earlier(t["id"], 60)
    assert new() is True
    _admin_view(env, t["id"])
    assert new() is False
    _reply(env, t["id"], message="Looking into it")               # we wrote last
    assert new() is False
    add_ticket_message(t["id"], env.who.admin["id"], "a note is not the member", sender_role="note")
    assert new() is False
    _say(env, t["id"], "Thanks")
    assert new() is True

    # Times are kept to the second. A look in the same second as the message is not counted as having read it;
    # one second later is.
    _sql("UPDATE support_tickets SET admin_seen_at = (SELECT MAX(created_at) FROM ticket_messages WHERE ticket_id = ?) "
         "WHERE id = ?", (t["id"], t["id"]))
    assert new() is True
    _sql("UPDATE support_tickets SET admin_seen_at = datetime(admin_seen_at, '+1 seconds') WHERE id = ?", (t["id"],))
    assert new() is False


def test_what_is_never_new_from_a_member(env):
    # An admin's own report is nobody's news.
    own = _open(env, subject="My own report", by="admin2")
    # A conversation that began as our reply to feedback: we wrote last.
    feedback = submit_feedback(env.who.member["id"], "m@local.dev", "/screener", "The screener is slow", kind="bug")
    env.who.as_("admin")
    born = env.client.post(f"/api/auth/admin/feedback/{feedback['id']}/reply", json={"message": "Thanks, looking"})
    assert born.status_code == 200
    rows = {row["id"]: row for row in _list(env)}
    assert rows[own["id"]]["new_from_member"] is False
    assert rows[born.json()["ticket_id"]]["new_from_member"] is False
    # (That reply's email is accounted for like any other.)
    assert _emails(_admin_view(env, born.json()["ticket_id"])) == ["sent"]


# ── 9. PUSH ──────────────────────────────────────────────────────────────────

def _told(env):
    """(who was pushed, the one push they all got). Every admin gets the same words."""
    said = {json.dumps({k: v for k, v in p.items() if k != "user_id"}, sort_keys=True) for p in env.pushes}
    assert len(said) <= 1, said
    return {p["user_id"] for p in env.pushes}, (json.loads(said.pop()) if said else None)


def test_the_push_title_is_the_number_and_a_first_name():
    title = support_notices.admin_push_title
    assert title("Report 1042", "Sam Member") == "Report 1042: new from Sam"
    assert title("Idea 7", "Sam Member", reply=True) == "Idea 7: reply from Sam"
    assert title("", "Sam") == title(None, "Sam") == "Support: new from Sam"       # a row no migration has numbered
    for nameless in (None, "", "  ", "sam@local.dev", "sam@local.dev Member"):
        assert title("Report 1042", nameless) == "Report 1042: new from a member", nameless
    assert support_notices.ADMIN_PUSH_BODY == "Open the inbox to read it."


def test_admins_phones_are_told_when_a_member_opens_a_conversation(env):
    typed = "My broker password stopped working"
    env.who.as_("member")
    report = env.client.post("/api/auth/reports", json={"kind": "problem", "message": typed, "token": _draft(1)}).json()
    admins = {env.who.admin["id"], env.who.admin2["id"]}          # every admin, and not the synthetic one
    assert _told(env) == (admins, dict(
        title=f"Report {report['public_no']}: new from Sam", body="Open the inbox to read it.",
        url=f"/admin?section=support&t={report['id']}", tag=f"support-{report['id']}",
        category=support_digest.PUSH_CATEGORY))
    # The same draft sent again is the same report: nobody is told twice.
    again = env.client.post("/api/auth/reports", json={"kind": "problem", "message": typed, "token": _draft(1)}).json()
    assert again["created"] is False and len(env.pushes) == 2

    env.pushes.clear()
    asked = env.client.post("/api/auth/tickets", json={
        "subject": "Billing date", "message": "Please move my renewal to the 5th", "category": "question"}).json()
    assert _told(env)[1]["title"] == f"Question {asked['public_no']}: new from Sam"
    assert _told(env)[0] == admins

    env.pushes.clear()
    assert _say(env, report["id"], "It is my Schwab login").status_code == 200
    assert _told(env) == (admins, dict(
        title=f"Report {report['public_no']}: reply from Sam", body="Open the inbox to read it.",
        url=f"/admin?section=support&t={report['id']}", tag=f"support-{report['id']}",
        category=support_digest.PUSH_CATEGORY))


def test_a_push_carries_none_of_the_members_words(env):
    # A push travels through Apple and Google and lands on a lock screen.
    env.who.current = {**env.who.other, "display_name": "lee.other@local.dev"}       # a name that is an address
    made = env.client.post("/api/auth/tickets", json={
        "subject": "My Schwab password", "message": "It is hunter2 and it stopped working", "category": "bug"}).json()
    env.client.post(f"/api/auth/tickets/{made['id']}/messages", json={"message": "Call me on 555 0100"})
    assert len(env.pushes) == 4
    assert {p["title"] for p in env.pushes} == {f"Report {made['public_no']}: new from a member",
                                                f"Report {made['public_no']}: reply from a member"}
    pushed = json.dumps(env.pushes)
    for typed in ("Schwab", "password", "hunter2", "555", "@", "lee", "Lee"):
        assert typed not in pushed, typed


def test_who_is_and_is_not_pushed(env):
    # An admin's own report: the other admin is told, and not the one who wrote it.
    env.who.as_("admin")
    env.client.post("/api/auth/reports", json={"kind": "idea", "message": "A darker theme", "token": _draft(2)})
    assert _told(env)[0] == {env.who.admin2["id"]}
    assert _told(env)[1]["title"].endswith(": new from Owner")
    # The synthetic account's posts are a robot's: nobody's phone rings.
    env.pushes.clear()
    env.who.as_("smoke")
    made = env.client.post("/api/auth/reports", json={"kind": "problem", "message": "smoke check", "token": _draft(3)})
    assert made.status_code == 200
    assert env.client.post(f"/api/auth/tickets/{made.json()['id']}/messages", json={"message": "and a reply"}).status_code == 200
    assert env.pushes == []
    # Feedback and a rating open no conversation and push nothing.
    env.who.as_("member")
    assert env.client.post("/api/auth/feedback", json={"message": "love it", "kind": "praise"}).status_code == 200
    assert env.pushes == []


def test_a_push_that_fails_never_fails_what_the_member_sent(env, monkeypatch):
    def down(*args, **kw):
        raise RuntimeError("push is down")
    monkeypatch.setattr(push_fanout, "dispatch", down)
    env.who.as_("member")
    made = env.client.post("/api/auth/tickets", json={"subject": "Q", "message": "hello", "category": "question"})
    assert made.status_code == 200
    assert _say(env, made.json()["id"], "hello again").status_code == 200
    # ...nor does not knowing whom to tell.
    monkeypatch.setattr(auth_router, "get_admin_user_ids", down)
    sent = env.client.post("/api/auth/reports", json={"kind": "problem", "message": "It froze", "token": _draft(4)})
    assert sent.status_code == 200 and sent.json()["created"] is True
    assert len(_messages(made.json()["id"])) == 2


def test_a_members_phone_is_told_nothing_when_we_reply(env):
    t = _open(env)
    assert _reply(env, t["id"], message="Looking into it").status_code == 200
    assert _reply(env, t["id"], message="Fixed in today's release", outcome="fixed").status_code == 200
    assert env.pushes == []
    # Why: a member may only be pushed under a switch they can turn off, and the one kind that fits a message
    # about their account has no switch in their Settings. The email is how a member hears from us.
    from api.services import app_push
    assert support_digest.PUSH_CATEGORY == "account_security"
    assert app_push.CATEGORIES["account_security"]["has_sender"] is False

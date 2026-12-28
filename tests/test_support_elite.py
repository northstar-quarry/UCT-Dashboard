"""
The support system, four things found by using the live site (2026-12-27). One section each.

1. FIRST REPLY   the inbox's "Typical first reply" leaves out an admin's own conversation and one our reply to
                 feedback opened, as the on-time share beside it already did;
2. TEAM PICTURE  the team attaches a picture under a reply of theirs: who may and where, who then lists, loads
                 and deletes it, how its file is named, and what the 180-day sweep and account deletion do with it;
3. COUNT         each row of the admin list says how many pictures its conversation holds, in the one statement;
5. EMAIL LINE    a reply says its email is on its way from the moment it is stored, and what happened once the
                 send has ended.
(4, the first-run stage, is the owner's screen alone: app/src/components/admin/SupportInbox.elite.test.jsx.)

Nothing leaves the process: the mail provider, Discord and push are stood in for, the database is a file in the
test's own temporary folder, and so are both picture folders. Every address is made up (the m@local.dev style);
every image is drawn in the test.
"""
from __future__ import annotations

import io
import json
import sqlite3
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from api.limiter import limiter
from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import get_current_user
from api.services import auth_db, auth_service, client_errors, push_fanout, support_attachments as att
from api.services.auth_db import get_connection
from api.services.auth_service import (
    add_ticket_message, create_ticket, create_user, get_all_tickets, get_ticket_stats, get_ticket_thread,
    response_time_summary, submit_feedback,
)

NOW = datetime(2026, 12, 27, 9, 0, tzinfo=timezone.utc)          # 04:00 in New York: inside the sweep's window
CONTEXT = {"v": 1, "page": {"path": "/charts", "name": "Charts"}, "symbol": "NVDA", "timeframe": "1D"}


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


def _one(statement, args=()):
    conn = get_connection()
    try:
        row = conn.execute(statement, args).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def _count(table, where="1 = 1", args=()):
    return _one(f"SELECT COUNT(*) AS n FROM {table} WHERE {where}", args)["n"]


def _account(address, name=None, role="member"):
    """An account as the session hands it to a route. The role is in the database too: whose conversation is
    "an admin's own" is read from there."""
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
def env(tmp_path, tmp_path_factory, monkeypatch):
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    monkeypatch.setenv("CLIENT_ERRORS_DB_PATH", str(tmp_path / "client_errors.db"))
    monkeypatch.delenv(client_errors.KILL_SWITCH, raising=False)
    monkeypatch.delenv(att.PICTURE_MODE_ENV, raising=False)
    # Five accounts a test, and nobody here signs in with a password: the cheapest hash the library makes.
    slow_salt = auth_service.bcrypt.gensalt
    monkeypatch.setattr(auth_service.bcrypt, "gensalt", lambda *args, **kw: slow_salt(rounds=4))
    # BOTH picture folders are temporary: the real fallback is a folder in this checkout, which a local backend
    # uses. They sit under a short path of their own (a stored name is 148 characters, and tmp_path carries the
    # test's name: together they pass what Windows takes for a path).
    short = tmp_path_factory.mktemp("p")
    folder, fallback = short / "a", short / "b"
    monkeypatch.setattr(att, "ATTACH_DIR", folder)
    monkeypatch.setattr(att, "_fallback_dir", lambda: fallback)
    sent = []
    # What the mail provider does next (True, False, or an exception it raises), and something to run while it
    # is being asked: that is the moment between a reply being stored and its email having gone.
    mail = {"answer": True, "during": None}

    def send(email, name, subject, text, url, **kw):
        sent.append(dict(email=email, text=text))
        if mail["during"]:
            mail["during"]()
        if isinstance(mail["answer"], BaseException):
            raise mail["answer"]
        return mail["answer"]

    monkeypatch.setattr(auth_router, "send_support_reply_email", send)
    from api.services import discord_notify
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda payload: None)
    monkeypatch.setattr(push_fanout, "dispatch", lambda *args, **kw: True)
    member = _account("m@local.dev", "Sam Member")
    other = _account("m2@local.dev", "Lee Other")
    admin = _account("admin@local.dev", "Owner Person", role="admin")
    admin2 = _account("admin2@local.dev", "Second Admin", role="admin")
    # The synthetic account automation signs in as: an admin like any other, known to the server by its id alone.
    smoke = _account("smoke@local.dev", role="admin")
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    who = Who(member=member, other=other, admin=admin, admin2=admin2, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: who.current
    yield SimpleNamespace(client=TestClient(app), who=who, sent=sent, mail=mail, folder=folder, fallback=fallback,
                          tmp=tmp_path)
    app.dependency_overrides.clear()
    auth_router._REPLY_EMAILS_SENDING.clear()
    auth_router._REPLY_EMAIL_MARKED_AT.clear()


def _png(width=40, height=30, colour=(200, 30, 30)):
    out = io.BytesIO()
    Image.new("RGB", (width, height), colour).save(out, format="PNG")
    return out.getvalue()


def _open(env, subject="Chart froze", message="It froze at the open", category="bug", by="member"):
    """A conversation as it is stored (not through the door: nobody is told). id, message_id, public_no, kind."""
    return create_ticket(getattr(env.who, by)["id"], subject, message, category)


def _reply(env, ticket_id, as_="admin", **body):
    env.who.as_(as_)
    answer = env.client.post(f"/api/auth/admin/tickets/{ticket_id}/reply", json=body)
    assert answer.status_code == 200, answer.text
    return answer.json()


def _upload(env, ticket_id, message_id, as_=None, image=None, kind="image/png", **query):
    if as_:
        env.who.as_(as_)
    return env.client.post(f"/api/auth/tickets/{ticket_id}/messages/{message_id}/attachments", params=query,
                           files={"file": ("page.png", image if image is not None else _png(), kind)})


def _listed(env, ticket_id, as_):
    env.who.as_(as_)
    return env.client.get(f"/api/auth/tickets/{ticket_id}/attachments").json()


def _files(folder):
    return sorted(p.name for p in folder.glob("*.webp")) if folder.exists() else []


def _stamp(t):
    return t.strftime("%Y-%m-%d %H:%M:%S")


def _admin_view(env, ticket_id, as_="admin"):
    env.who.as_(as_)
    answer = env.client.get(f"/api/auth/admin/tickets/{ticket_id}")
    assert answer.status_code == 200, answer.text
    return answer.json()


def _emails(view):
    """What the admin's read says about the email of each of our replies, oldest first."""
    return [m["email"] for m in view["messages"] if m["sender_role"] == "admin"]


def _email_state(message_id):
    return _sql("SELECT email_state FROM ticket_messages WHERE id = ?", (message_id,))[0][0]


def _again(env, ticket_id, message_id, as_="admin"):
    env.who.as_(as_)
    return env.client.post(f"/api/auth/admin/tickets/{ticket_id}/messages/{message_id}/email")


# ── 1. FIRST REPLY ───────────────────────────────────────────────────────────

def _timed(ticket_id, opened, *later):
    """The conversation as it stands when it was opened at `opened` and its later messages came at `later`."""
    _sql("UPDATE support_tickets SET created_at = ? WHERE id = ?", (opened, ticket_id))
    ids = [i for (i,) in _sql("SELECT id FROM ticket_messages WHERE ticket_id = ? ORDER BY rowid", (ticket_id,))]
    for message_id, at in zip(ids, (opened, *later)):
        _sql("UPDATE ticket_messages SET created_at = ? WHERE id = ?", (at, message_id))


def test_the_typical_first_reply_leaves_out_an_admins_own_and_a_feedback_born_conversation(env):
    now = datetime(2026, 12, 27, 18, 0, tzinfo=timezone.utc)
    # A member wrote in and we answered an hour later: this is what a member is told to expect.
    mine = _open(env)
    add_ticket_message(mine["id"], env.who.admin["id"], "Looking", sender_role="admin")
    _timed(mine["id"], "2026-12-26 10:00:00", "2026-12-26 11:00:00")
    assert response_time_summary(now=now) == {"median_minutes": 60.0, "sample": 1}

    # The owner tries the form himself and answers himself a minute later.
    own = _open(env, subject="Trying the form", by="admin")
    add_ticket_message(own["id"], env.who.admin2["id"], "It works", sender_role="admin")
    _timed(own["id"], "2026-12-26 12:00:00", "2026-12-26 12:01:00")
    # Feedback we answered: the conversation is opened BY our reply, so it is answered the moment it exists.
    fb = submit_feedback(env.who.member["id"], "m@local.dev", "/charts", "Please add a weekly line", kind="idea")
    env.who.as_("admin")
    born = env.client.post(f"/api/auth/admin/feedback/{fb['id']}/reply", json={"message": "Good idea."})
    assert born.status_code == 200, born.text
    _timed(born.json()["ticket_id"], "2026-12-26 13:00:00", "2026-12-26 13:00:02")

    # Neither is in it: the same hour, from the same one conversation, in the same shape.
    assert response_time_summary(now=now) == {"median_minutes": 60.0, "sample": 1}
    # (they are conversations like any other everywhere else: the list holds all three)
    assert {t["id"] for t in get_all_tickets()} == {mine["id"], own["id"], born.json()["ticket_id"]}

    # An ordinary member conversation still counts, whoever the member is.
    theirs = _open(env, by="other")
    add_ticket_message(theirs["id"], env.who.admin["id"], "On it", sender_role="admin")
    _timed(theirs["id"], "2026-12-26 14:00:00", "2026-12-26 14:30:00")
    assert response_time_summary(now=now) == {"median_minutes": 45.0, "sample": 2}
    # ...and so does one whose account is gone (the admin list keeps those too).
    gone = _open(env, by="other")
    add_ticket_message(gone["id"], env.who.admin["id"], "On it", sender_role="admin")
    _timed(gone["id"], "2026-12-26 15:00:00", "2026-12-26 15:45:00")
    raw = sqlite3.connect(auth_db._DB_PATH)
    raw.execute("UPDATE support_tickets SET user_id = 'gone' WHERE id = ?", (gone["id"],))
    raw.commit()
    raw.close()
    assert response_time_summary(now=now) == {"median_minutes": 45.0, "sample": 3}


def test_with_only_those_two_answered_there_is_no_number(env):
    own = _open(env, by="admin")
    add_ticket_message(own["id"], env.who.admin["id"], "It works", sender_role="admin")
    fb = submit_feedback(env.who.member["id"], "m@local.dev", "/charts", "Love the charts", kind="praise")
    env.who.as_("admin")
    assert env.client.post(f"/api/auth/admin/feedback/{fb['id']}/reply", json={"message": "Thank you."}).status_code == 200
    assert response_time_summary() == {"median_minutes": None, "sample": 0}
    # The inbox's tile is this very answer.
    assert get_ticket_stats()["first_reply"] == {"median_minutes": None, "sample": 0}


# ── 2. TEAM PICTURE ──────────────────────────────────────────────────────────

def test_the_team_attaches_a_picture_under_its_own_reply_and_the_member_sees_it(env):
    member, admin = env.who.member["id"], env.who.admin["id"]
    t = _open(env)
    reply = _reply(env, t["id"], message="This is the button to press")
    shot = _upload(env, t["id"], reply["id"], as_="admin")
    assert shot.status_code == 200, shot.text
    ours = shot.json()
    assert set(ours) == {"id", "filename", "width", "height", "url", "created"}
    assert (ours["width"], ours["height"], ours["created"]) == (40, 30, True)
    assert ours["url"] == f"/api/auth/tickets/{t['id']}/attachments/{ours['filename']}"
    # The row says who uploaded it. The FILE is named for the member whose conversation it is: the member loads
    # it by that name, and the name never carries a team member's account id.
    row = _one("SELECT * FROM ticket_attachments WHERE id = ?", (ours["id"],))
    assert (row["user_id"], row["ticket_id"], row["message_id"]) == (admin, t["id"], reply["id"])
    assert ours["filename"].startswith(f"{member}_{t['id']}_{reply['id']}_") and admin not in ours["filename"]
    assert _files(env.folder) == [ours["filename"]]

    # The member's own picture, as it always was: named for them, and theirs to delete.
    mine = _upload(env, t["id"], t["message_id"], as_="member").json()
    assert mine["filename"].startswith(f"{member}_{t['id']}_{t['message_id']}_")

    # The member lists both and loads ours. Which account on the team uploaded it is not sent to them.
    listed = {a["id"]: a for a in _listed(env, t["id"], "member")["attachments"]}
    assert set(listed) == {ours["id"], mine["id"]}
    assert (listed[ours["id"]]["message_id"], listed[ours["id"]]["url"]) == (reply["id"], ours["url"])
    assert "user_id" not in listed[ours["id"]] and listed[mine["id"]]["user_id"] == member
    assert admin not in json.dumps(listed)
    served = env.client.get(ours["url"])
    assert (served.status_code, served.headers["content-type"]) == (200, "image/webp")
    assert served.headers["cache-control"] == "private, no-store"
    # It is not theirs to delete.
    assert env.client.delete(f"/api/auth/attachments/{ours['id']}").status_code == 404
    assert _count("ticket_attachments", "id = ?", (ours["id"],)) == 1 and (env.folder / ours["filename"]).exists()

    # Another member, and the smoke account (an admin by role, answered like the member next door): nothing.
    for who in ("other", "smoke"):
        assert _listed(env, t["id"], who) == {"attachments": []}, who
        assert env.client.get(ours["url"]).status_code == 404, who
        assert env.client.delete(f"/api/auth/attachments/{ours['id']}").status_code == 404, who

    # The team's own read says who uploaded each.
    seen = {a["id"]: a["user_id"] for a in _listed(env, t["id"], "admin2")["attachments"]}
    assert seen == {ours["id"]: admin, mine["id"]: member}
    assert env.client.get(ours["url"]).status_code == 200

    # The admin deletes their own: the row and the file. The member's is untouched.
    env.who.as_("admin")
    assert env.client.delete(f"/api/auth/attachments/{ours['id']}").status_code == 200
    assert _count("ticket_attachments", "id = ?", (ours["id"],)) == 0 and _files(env.folder) == [mine["filename"]]
    assert [a["id"] for a in _listed(env, t["id"], "member")["attachments"]] == [mine["id"]]
    assert env.client.get(ours["url"]).status_code == 404


def test_the_members_conversation_says_how_many_pictures_it_holds(env):
    """The member's open conversation looks for something new by message count and status. Our picture goes up a
    moment after our reply, and changes neither: the count is what tells the page to read the pictures again."""
    t = _open(env)

    def count():
        env.who.as_("member")
        return env.client.get(f"/api/auth/tickets/{t['id']}").json()["ticket"]["attachment_count"]

    assert count() == 0
    reply = _reply(env, t["id"], message="This is the button to press")
    assert count() == 0                                   # the reply is there, its picture is not yet
    ours = _upload(env, t["id"], reply["id"], as_="admin").json()
    assert count() == 1                                   # ...and now the page knows to look
    mine = _upload(env, t["id"], t["message_id"], as_="member").json()
    assert count() == 2
    assert env.client.delete(f"/api/auth/attachments/{mine['id']}").status_code == 200
    assert count() == 1
    env.who.as_("admin")
    assert env.client.delete(f"/api/auth/attachments/{ours['id']}").status_code == 200
    assert count() == 0
    # Only the count, and never the word the team's read uses for a report's own picture. Another member: 404 as ever.
    env.who.as_("member")
    sent = env.client.get(f"/api/auth/tickets/{t['id']}")
    assert "picture" not in sent.text and sent.json()["ticket"]["attachment_count"] == 0
    env.who.as_("other")
    assert env.client.get(f"/api/auth/tickets/{t['id']}").status_code == 404


def test_two_replies_that_are_only_pictures_are_two_replies_and_the_second_can_close(env):
    """A reply that is only pictures says the same words every time. The guard against a press that arrived twice
    answered the second one with the first: its pictures landed under the first reply (past five they were refused
    for good), and a "Close as" sent with it closed nothing."""
    t = _open(env)
    first = _reply(env, t["id"], message=auth_router.PICTURE_ONLY_WORDS)
    second = _reply(env, t["id"], message=auth_router.PICTURE_ONLY_WORDS, outcome="answered")
    assert second["id"] != first["id"]
    assert _count("ticket_messages", "ticket_id = ? AND sender_role = 'admin'", (t["id"],)) == 2
    assert _one("SELECT status, outcome FROM support_tickets WHERE id = ?", (t["id"],)) == {"status": "resolved", "outcome": "answered"}
    # each takes its own pictures
    for reply in (first, second):
        assert _upload(env, t["id"], reply["id"], as_="admin").status_code == 200
    assert sorted(a["message_id"] for a in _listed(env, t["id"], "admin")["attachments"]) == sorted([first["id"], second["id"]])
    # CONTROL: the same WORDS twice in a moment are still one reply, and a note is held to it as before
    other = _open(env, subject="Alert late")
    a, b = _reply(env, other["id"], message="On it"), _reply(env, other["id"], message="On it")
    assert a["id"] == b["id"]
    assert _count("ticket_messages", "ticket_id = ? AND sender_role = 'admin'", (other["id"],)) == 1
    n1 = _reply(env, other["id"], message=auth_router.PICTURE_ONLY_WORDS, note=True)
    n2 = _reply(env, other["id"], message=auth_router.PICTURE_ONLY_WORDS, note=True)
    assert n1["id"] == n2["id"]


def test_the_teams_read_of_a_conversation_counts_its_pictures_too(env):
    """The owner's open drawer looks every few seconds and reads the pictures again when the count moved: a member
    who deletes one, or one that arrives late, changes no message."""
    t = _open(env)
    assert _admin_view(env, t["id"])["ticket"]["attachment_count"] == 0
    mine = _upload(env, t["id"], t["message_id"], as_="member").json()
    assert _admin_view(env, t["id"])["ticket"]["attachment_count"] == 1
    env.who.as_("member")
    assert env.client.delete(f"/api/auth/attachments/{mine['id']}").status_code == 200
    assert _admin_view(env, t["id"])["ticket"]["attachment_count"] == 0


def test_where_the_teams_picture_may_not_go(env, monkeypatch):
    saves = []
    real_save = att.save_attachment
    monkeypatch.setattr(att, "save_attachment", lambda *a, **k: saves.append((a, k)) or real_save(*a, **k))
    t = _open(env)
    reply = _reply(env, t["id"], message="Looking into it")
    note = _reply(env, t["id"], message="call him on Monday", note=True)
    theirs = _reply(env, t["id"], as_="admin2", message="I can take this one")
    robots = _reply(env, t["id"], as_="smoke", message="A reply the smoke run left")
    not_found = auth_router._REPORT_NOT_FOUND
    refused = [
        ("admin", t["id"], t["message_id"], {}, 404, "Message not found"),          # the member's own message
        ("admin", t["id"], theirs["id"], {}, 404, "Message not found"),             # another admin's reply
        ("admin", t["id"], "no-such-message", {}, 404, "Message not found"),
        ("admin", t["id"], note["id"], {}, 400, auth_router._NO_PICTURE_UNDER_A_NOTE),
        ("admin", t["id"], reply["id"], {"report": 1}, 404, not_found),             # a report's picture is the reporter's
        ("admin", "no-such-conversation", reply["id"], {}, 404, not_found),
        ("smoke", t["id"], robots["id"], {}, 404, not_found),                       # an admin by role, not a person
        ("other", t["id"], reply["id"], {}, 404, not_found),                        # somebody else's conversation
        ("member", t["id"], reply["id"], {}, 404, "Message not found"),             # never under the team's reply
    ]
    for who, ticket_id, message_id, query, status, detail in refused:
        r = _upload(env, ticket_id, message_id, as_=who, **query)
        assert (r.status_code, r.json()["detail"]) == (status, detail), (who, message_id, query)
    assert "ticket" not in auth_router._NO_PICTURE_UNDER_A_NOTE.lower()
    assert saves == [] and _count("ticket_attachments") == 0 and _files(env.folder) == []

    # The same types and the same size as a member's.
    wrong_kind = _upload(env, t["id"], reply["id"], as_="admin", kind="application/pdf")
    assert (wrong_kind.status_code, wrong_kind.json()["detail"]) == (400, "Only JPEG, PNG, WebP, and GIF images are allowed")
    too_big = _upload(env, t["id"], reply["id"], image=b"x" * (att.MAX_SOURCE_BYTES + 1))
    assert (too_big.status_code, too_big.json()["detail"]) == (413, att.TOO_BIG_SENTENCE)
    not_a_picture = _upload(env, t["id"], reply["id"], image=b"these bytes are no image")
    assert (not_a_picture.status_code, not_a_picture.json()["detail"]) == (400, att.UNREADABLE_SENTENCE)
    assert _count("ticket_attachments") == 0 and _files(env.folder) == []
    # ...and five to a message.
    assert [_upload(env, t["id"], reply["id"]).status_code for _ in range(att.MAX_PER_MESSAGE)] == [200] * 5
    sixth = _upload(env, t["id"], reply["id"])
    assert (sixth.status_code, sixth.json()["detail"]) == (400, "Maximum 5 attachments per message")
    assert _count("ticket_attachments") == 5 and len(_files(env.folder)) == 5
    # The member's own upload is saved with the call it always was; only the team's names whose conversation it is.
    assert all(k == {"filed_under": env.who.member["id"]} for _, k in saves if _[0] == env.who.admin["id"])
    _upload(env, t["id"], t["message_id"], as_="member")
    assert saves[-1][1] == {}


def test_an_admins_own_conversation_takes_their_picture_as_any_members_does(env):
    # The owner files reports too. There he is the member: under his own message, named for him, report=1 allowed.
    admin = env.who.admin["id"]
    own = _open(env, by="admin")
    shot = _upload(env, own["id"], own["message_id"], as_="admin")
    assert shot.status_code == 200 and shot.json()["filename"].startswith(f"{admin}_{own['id']}_")
    assert _one("SELECT user_id FROM ticket_attachments WHERE id = ?", (shot.json()["id"],))["user_id"] == admin
    listed = _listed(env, own["id"], "admin")["attachments"]
    assert [a["user_id"] for a in listed] == [admin]


def test_the_teams_pictures_count_against_the_same_sixty_an_hour(env, monkeypatch):
    monkeypatch.setattr(att, "save_attachment", lambda *a, **k: {"id": "a", "filename": "f.webp", "width": 1, "height": 1})
    t = _open(env)
    reply = _reply(env, t["id"], message="Looking into it")
    ours = f"/api/auth/tickets/{t['id']}/messages/{reply['id']}/attachments"
    shot = {"file": ("shot.png", b"not decoded here", "image/png")}
    env.who.as_("admin")
    assert [env.client.post(ours, files=shot).status_code for _ in range(60)] == [200] * 60
    assert env.client.post(ours, files=shot).status_code == 429
    # One budget: the door a member uploads through is the same door.
    env.who.as_("member")
    assert env.client.post(f"/api/auth/tickets/{t['id']}/messages/{t['message_id']}/attachments", files=shot).status_code == 429


def _report(env, n=0, message="The chart froze at the open"):
    env.who.as_("member")
    r = env.client.post("/api/auth/reports", json={"kind": "problem", "message": message,
                                                   "token": f"draft-number-{n:08d}", "context": CONTEXT})
    assert r.status_code == 200, r.text
    return r.json()


def test_the_180_day_sweep_deletes_the_teams_picture_and_keeps_a_members_own(env):
    # The 03:00 job deletes TWO things (Privacy: "Report pictures, recordings and pictures in our replies"): the
    # picture a report's context points at (ruling R3-1) and, since 2026-12-28 on the owner's go-ahead, a picture
    # the team attached under a reply. The member's OWN screenshot beside them is kept until the conversation
    # goes with their account. (Until that day the team's picture was kept on the member's footing.)
    report = _report(env)
    its = _upload(env, report["id"], report["message_id"], report=1)
    assert its.status_code == 200, its.text
    mine = _upload(env, report["id"], report["message_id"]).json()                    # the member's own, beside it
    reply = _reply(env, report["id"], message="This is the button to press")
    ours = _upload(env, report["id"], reply["id"], as_="admin").json()
    _sql("UPDATE support_tickets SET status = 'resolved', updated_at = ? WHERE id = ?",
         (_stamp(NOW - timedelta(days=180, seconds=1)), report["id"]))

    # a second conversation, closed for 179 days: nothing of it is due, the team's picture included
    young = _report(env, n=1, message="The alert came a minute late")
    assert young["id"] != report["id"]
    young_reply = _reply(env, young["id"], message="Press this one")
    young_ours = _upload(env, young["id"], young_reply["id"], as_="admin").json()
    _sql("UPDATE support_tickets SET status = 'resolved', updated_at = ? WHERE id = ?",
         (_stamp(NOW - timedelta(days=179)), young["id"]))

    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 2, "failed": 0}

    assert _count("ticket_attachments", "id = ?", (its.json()["id"],)) == 0
    assert _count("ticket_attachments", "id = ?", (ours["id"],)) == 0
    assert _files(env.folder) == sorted([mine["filename"], young_ours["filename"]])
    kept = {a["id"] for a in _listed(env, report["id"], "member")["attachments"]}
    assert kept == {mine["id"]}
    assert env.client.get(mine["url"]).status_code == 200
    assert env.client.get(ours["url"]).status_code == 404 and env.client.get(its.json()["url"]).status_code == 404
    # the report's pointer reads "expired"; the reply the picture hung under is still there, without it
    assert _count("ticket_messages", "id = ?", (reply["id"],)) == 1
    assert env.client.get(young_ours["url"]).status_code == 200
    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 0, "failed": 0}


def _delete_account(env, monkeypatch, user_id):
    """The one deletion door, with everything it reaches outside this test's folder stood in for."""
    from api.routers import avatar
    from api.services import account_deletion as ad, account_tombstones as tombstones
    from api.services.journal_two.broker import service as broker
    monkeypatch.delenv("AUTHDB_BACKUP_ENABLED", raising=False)
    monkeypatch.setenv(tombstones.LOCAL_STORE_ENV, str(env.tmp / "tombstones"))
    monkeypatch.setenv("TRADES_FILE", str(env.tmp / "trades.json"))
    monkeypatch.setattr(avatar, "AVATAR_DIR", env.tmp / "avatars")
    monkeypatch.setattr(ad, "_stripe", lambda: None)
    monkeypatch.setattr(broker, "purge_on_account_deletion", lambda uid, conn: {})
    conn = get_connection()
    try:
        return ad.delete_account_now(conn, user_id, actor="test")
    finally:
        conn.close()


def test_deleting_the_members_account_removes_the_teams_picture_with_their_conversation(env, monkeypatch):
    mine = _open(env)
    reply = _reply(env, mine["id"], message="This is the button to press")
    ours = _upload(env, mine["id"], reply["id"], as_="admin").json()
    theirs = _open(env, by="other")
    other_reply = _reply(env, theirs["id"], message="And this is yours")
    kept = _upload(env, theirs["id"], other_reply["id"], as_="admin").json()
    assert _files(env.folder) == sorted([ours["filename"], kept["filename"]])

    report = _delete_account(env, monkeypatch, env.who.member["id"])

    assert report["deleted"] is True and report["files"]["ok"] is True and report["files"]["support_attachments"] == 1
    assert not (env.folder / ours["filename"]).exists()
    assert _count("ticket_attachments", "id = ?", (ours["id"],)) == 0
    assert _count("support_tickets", "id = ?", (mine["id"],)) == 0
    # Nobody else's is touched: the picture we sent the other member is where it was.
    assert _files(env.folder) == [kept["filename"]] and _count("ticket_attachments") == 1
    assert _listed(env, theirs["id"], "other")["attachments"][0]["id"] == kept["id"]


def test_deleting_a_team_members_account_takes_the_pictures_they_attached_and_leaves_nothing_half_there(env, monkeypatch):
    # The row says who uploaded it, and an account's rows go with the account. The file is named for the MEMBER, so
    # no search by the team member's id would find it: the row names it, and both go together. What is left is
    # whole: the member's conversation, their own picture, and our words.
    t = _open(env)
    mine = _upload(env, t["id"], t["message_id"], as_="member").json()
    reply = _reply(env, t["id"], as_="admin2", message="This is the button to press")
    ours = _upload(env, t["id"], reply["id"], as_="admin2").json()
    assert not ours["filename"].startswith(env.who.admin2["id"])

    report = _delete_account(env, monkeypatch, env.who.admin2["id"])

    assert report["deleted"] is True and report["files"]["ok"] is True and report["files"]["support_attachments"] == 1
    assert _files(env.folder) == [mine["filename"]]
    assert [r[0] for r in _sql("SELECT id FROM ticket_attachments")] == [mine["id"]]
    assert [a["id"] for a in _listed(env, t["id"], "member")["attachments"]] == [mine["id"]]
    assert env.client.get(ours["url"]).status_code == 404 and env.client.get(mine["url"]).status_code == 200
    said = [m["message"] for m in env.client.get(f"/api/auth/tickets/{t['id']}").json()["messages"]]
    assert said == ["It froze at the open", "This is the button to press"]


def test_a_name_is_only_ever_started_with_an_account_id(env):
    # save_attachment's `filed_under` goes into a file name: anything that is not an id is not used.
    t = _open(env)
    admin, member = env.who.admin["id"], env.who.member["id"]
    for filed_under, starts in ((member, member), (None, admin), ("", admin), ("../up", admin), ("a/b", admin),
                                ("x" * 65, admin)):
        reply = add_ticket_message(t["id"], admin, "one more", sender_role="admin")
        row = att.save_attachment(admin, t["id"], reply["id"], _png(), filed_under=filed_under)
        assert row["filename"].startswith(f"{starts}_{t['id']}_{reply['id']}_"), filed_under
        assert (env.folder / row["filename"]).is_file()
    assert {p.parent for p in env.folder.rglob("*.webp")} == {env.folder}


# ── 3. COUNT ─────────────────────────────────────────────────────────────────

def test_each_row_of_the_admin_list_counts_its_pictures(env):
    none = _open(env, subject="No pictures here")
    two = _open(env, subject="Two pictures here")
    mine = _upload(env, two["id"], two["message_id"], as_="member").json()
    reply = _reply(env, two["id"], message="This is the button to press")
    ours = _upload(env, two["id"], reply["id"], as_="admin").json()
    counts = {t["id"]: t["picture_count"] for t in get_all_tickets()}
    assert counts == {none["id"]: 0, two["id"]: 2}

    # The route, and its two ways of finding one conversation, answer the same rows.
    env.who.as_("admin")
    door = "/api/auth/admin/tickets"
    assert {t["id"]: t["picture_count"] for t in env.client.get(door).json()} == counts
    by_number = env.client.get(door, params={"no": two["public_no"]}).json()
    assert [(t["id"], t["picture_count"]) for t in by_number] == [(two["id"], 2)]
    by_words = env.client.get(door, params={"q": "Two pictures"}).json()
    assert [(t["id"], t["picture_count"]) for t in by_words] == [(two["id"], 2)]
    # A picture that is deleted is no longer counted.
    assert env.client.delete(f"/api/auth/attachments/{ours['id']}").status_code == 200
    assert {t["id"]: t["picture_count"] for t in env.client.get(door).json()} == {none["id"]: 0, two["id"]: 1}
    # It is the team's number: a member's own list never carries it.
    env.who.as_("member")
    assert "picture_count" not in json.dumps(env.client.get("/api/auth/tickets").json())
    assert mine["id"]


def test_the_count_is_read_in_the_lists_own_statement(env, monkeypatch):
    for n in range(4):
        t = _open(env, subject=f"Conversation {n}")
        for _ in range(n):
            assert _upload(env, t["id"], t["message_id"], as_="member").status_code == 200
    seen = []
    real = auth_service.get_connection

    class Watched:
        """A connection that notes every statement it is handed."""
        def __init__(self, conn):
            self._conn = conn

        def execute(self, statement, *args):
            seen.append(statement)
            return self._conn.execute(statement, *args)

        def __getattr__(self, name):
            return getattr(self._conn, name)

    monkeypatch.setattr(auth_service, "get_connection", lambda: Watched(real()))
    rows = get_all_tickets()
    assert sorted(t["picture_count"] for t in rows) == [0, 1, 2, 3]
    # One statement reads the list, and it is the only one that looks at the pictures: no read per row.
    assert len([s for s in seen if "FROM support_tickets t" in s]) == 1
    assert len([s for s in seen if "ticket_attachments" in s]) == 1


# ── 5. EMAIL LINE ────────────────────────────────────────────────────────────

def _while_sending(env):
    """Notes, while the provider is being asked, what the owner's screen would read about our replies' emails
    and which replies count as sending."""
    noted = {}

    def look():
        said = []
        for (ticket_id,) in _sql("SELECT id FROM support_tickets ORDER BY rowid"):
            thread = get_ticket_thread(ticket_id)
            auth_router._say_reply_emails(thread)                 # the admin's read of a conversation
            said += [m["email"] for m in thread["messages"] if m["sender_role"] == "admin"]
        noted["said"] = said
        noted["sending"] = set(auth_router._REPLY_EMAILS_SENDING)

    env.mail["during"] = look
    return noted


def test_a_reply_says_its_email_is_on_its_way_from_the_moment_it_is_stored(env):
    # On the live site the owner's screen read the conversation the instant the reply was stored, found nothing
    # about its email (the send had not ended), and showed no line until a later read.
    t = _open(env)
    noted = _while_sending(env)
    reply = _reply(env, t["id"], message="Looking into it")
    assert noted == {"said": ["pending"], "sending": {reply["id"]}}
    # The send has ended (a background task ends before the test client answers): what happened replaces it.
    assert _email_state(reply["id"]) == "sent" and not auth_router._REPLY_EMAILS_SENDING
    assert _emails(_admin_view(env, t["id"])) == ["sent"]
    assert len(env.sent) == 1
    # What the reply route answers is what it always answered.
    assert set(reply) == {"id", "message", "sender_role"}


@pytest.mark.parametrize("answer, state", [(True, "sent"), (False, "failed"), (RuntimeError("no route to host"), "failed")])
def test_however_the_send_ends_the_reply_says_so_and_stops_counting_as_sending(env, answer, state):
    t = _open(env)
    env.mail["answer"] = answer
    noted = _while_sending(env)
    reply = _reply(env, t["id"], message="Looking into it")
    assert noted["said"] == ["pending"]
    assert _email_state(reply["id"]) == state and not auth_router._REPLY_EMAILS_SENDING
    assert _emails(_admin_view(env, t["id"])) == [state]


def test_a_reply_that_closes_as_fixed_and_a_reply_to_feedback_say_so_too(env):
    t = _open(env)
    noted = _while_sending(env)
    _reply(env, t["id"], message="Looking into it")
    fixed = _reply(env, t["id"], message="It is fixed now", outcome="fixed")     # emailed inside the quiet window
    assert noted["said"] == ["sent", "pending"] and noted["sending"] == {fixed["id"]}
    assert _emails(_admin_view(env, t["id"])) == ["sent", "sent"]

    fb = submit_feedback(env.who.other["id"], "m2@local.dev", "/charts", "Please add a weekly line", kind="idea")
    env.who.as_("admin")
    born = env.client.post(f"/api/auth/admin/feedback/{fb['id']}/reply", json={"message": "Good idea."})
    assert born.status_code == 200, born.text
    assert noted["said"] == ["sent", "sent", "pending"] and noted["sending"] == {born.json()["id"]}
    assert _email_state(born.json()["id"]) == "sent" and not auth_router._REPLY_EMAILS_SENDING


def test_a_reply_that_owes_no_email_never_says_one_is_on_its_way(env):
    t = _open(env)
    _reply(env, t["id"], message="Looking into it")
    noted = _while_sending(env)
    held = _reply(env, t["id"], message="Found it")                    # inside ten minutes: no email, said at once
    note = _reply(env, t["id"], message="call him on Monday", note=True)
    assert (_email_state(held["id"]), _email_state(note["id"])) == ("quiet", None)
    # The account is gone and the conversation is still here: there is no address to write to.
    gone = _open(env, by="other")
    raw = sqlite3.connect(auth_db._DB_PATH)
    raw.execute("UPDATE support_tickets SET user_id = 'gone' WHERE id = ?", (gone["id"],))
    raw.commit()
    raw.close()
    unsent = _reply(env, gone["id"], message="Looking into it")
    assert _email_state(unsent["id"]) is None and _emails(_admin_view(env, gone["id"])) == [None]
    # The provider was not asked for any of the three, and nothing counts as sending.
    assert noted == {} and len(env.sent) == 1 and not auth_router._REPLY_EMAILS_SENDING


def test_while_it_is_on_its_way_the_email_is_not_sent_a_second_time(env):
    t = _open(env)
    env.mail["answer"] = False
    reply = _reply(env, t["id"], message="Looking into it")
    env.mail["answer"] = True
    assert _email_state(reply["id"]) == "failed" and len(env.sent) == 1
    # As the reply route leaves it between storing the reply and the end of its send:
    auth_router._reply_email_on_its_way(reply["id"])
    assert _email_state(reply["id"]) == "pending" and _emails(_admin_view(env, t["id"])) == ["pending"]
    refused = _again(env, t["id"], reply["id"])
    assert (refused.status_code, refused.json()) == (409, {"detail": auth_router.EMAIL_STILL_SENDING})
    assert len(env.sent) == 1 and _email_state(reply["id"]) == "pending"
    auth_router._reply_email_on_its_way(None)                         # a reply with no id: nothing to mark
    assert auth_router._REPLY_EMAILS_SENDING == {reply["id"]}


def test_a_send_that_never_reports_back_leaves_nothing_counting_as_sending(env, monkeypatch):
    t = _open(env)
    reply = add_ticket_message(t["id"], env.who.admin["id"], "Looking into it", sender_role="admin")
    auth_router._reply_email_on_its_way(reply["id"])

    def broke(*args, **kw):
        raise RuntimeError("it broke before the provider was asked")

    with monkeypatch.context() as patched:
        patched.setattr(auth_router, "_email_support_reply", broke)
        with pytest.raises(RuntimeError):
            auth_router._send_reply_email_owed("m@local.dev", "Sam Member", "Chart froze", "Looking into it", t["id"],
                                               "Report 1001", False, reply["id"])
    # Nobody knows whether it went: it still reads "pending", nothing is going, and so it can be sent again.
    assert _email_state(reply["id"]) == "pending" and not auth_router._REPLY_EMAILS_SENDING
    assert _again(env, t["id"], reply["id"]).json() == {"email": "sent"}
    assert _emails(_admin_view(env, t["id"])) == ["sent"] and len(env.sent) == 1


def test_a_reply_marked_as_sending_whose_send_never_started_can_be_sent_again_after_three_minutes(env, monkeypatch):
    """The mark is made when the reply is stored; the send is a task run after the answer has left. A route that
    failed in between dropped the task with the answer, and the reply counted as sending until the next restart:
    "Send the email again" answered "still sending" for good."""
    t = _open(env)
    reply = add_ticket_message(t["id"], env.who.admin["id"], "Looking into it", sender_role="admin")
    clock = {"now": 1000.0}
    monkeypatch.setattr(auth_router, "_monotonic", lambda: clock["now"])
    auth_router._reply_email_on_its_way(reply["id"])                  # ...and the task that sends it never runs
    refused = _again(env, t["id"], reply["id"])
    assert (refused.status_code, refused.json()) == (409, {"detail": auth_router.EMAIL_STILL_SENDING})
    clock["now"] += auth_router.REPLY_EMAIL_MARK_LOST_S - 1
    assert _again(env, t["id"], reply["id"]).status_code == 409 and len(env.sent) == 0
    clock["now"] += 2
    assert _again(env, t["id"], reply["id"]).json() == {"email": "sent"}
    assert len(env.sent) == 1 and _email_state(reply["id"]) == "sent"
    assert not auth_router._REPLY_EMAILS_SENDING and not auth_router._REPLY_EMAIL_MARKED_AT

    # CONTROL: once the task has STARTED the stamp is gone, and only the send ends the mark, however long it takes.
    other = add_ticket_message(t["id"], env.who.admin["id"], "One more thing", sender_role="admin")
    auth_router._reply_email_on_its_way(other["id"])
    seen = {}

    def look():
        clock["now"] += 10 * auth_router.REPLY_EMAIL_MARK_LOST_S      # a send that takes half an hour
        seen["sending"] = auth_router._reply_email_is_sending(other["id"])
        seen["stamped"] = other["id"] in auth_router._REPLY_EMAIL_MARKED_AT

    env.mail["during"] = look
    auth_router._send_reply_email_owed("m@local.dev", "Sam Member", "Chart froze", "One more thing", t["id"],
                                       "Report 1001", False, other["id"])
    assert seen == {"sending": True, "stamped": False}
    assert not auth_router._REPLY_EMAILS_SENDING and _email_state(other["id"]) == "sent"


def test_the_typical_first_reply_reads_the_feedback_list_once(env, monkeypatch):
    """It runs on every load of a member's Support page, and feedback has no index on ticket_id: the conversations
    born from a feedback reply are listed once for the question, never looked up once per conversation."""
    plan = _sql("EXPLAIN QUERY PLAN SELECT t.id FROM support_tickets t LEFT JOIN users u ON t.user_id = u.id "
                "WHERE t.created_at >= ? AND COALESCE(u.role, '') != 'admin' "
                "AND t.id NOT IN (SELECT f.ticket_id FROM feedback f WHERE f.ticket_id IS NOT NULL)", ("2026-01-01",))
    words = " ".join(str(row[-1]) for row in plan)
    assert "CORRELATED" not in words.upper(), words
    import inspect
    source = inspect.getsource(auth_service.response_time_summary)
    assert "NOT IN (SELECT f.ticket_id FROM feedback f WHERE f.ticket_id IS NOT NULL)" in source
    assert "NOT EXISTS" not in source

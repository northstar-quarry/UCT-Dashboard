"""
Release 2: report a problem, from the page it happened on (the server half).

A report is a support conversation with three things added: a number the member can quote (from 1001, never
reused), what the page knew when they pressed Send (cleaned here, whatever the client did), and a token that
makes a second send of the same draft a no-op. Pinned here:

- POST /api/auth/reports: what is stored, the numbers, the token, the refusals and the hourly limit;
- context: every path loses its query string and its ids, and nothing a client sends as context can refuse
  a report; the server attaches the member's own error count, plan and client;
- the ONE word a member reads for where a report stands (the table in the spec, row by row), and that a member
  never reads "ticket", "resolved" or "in progress" from us, nor gets the draft token back;
- "Seen" is written once, by a real admin, never by the synthetic smoke account;
- how the team closes a report (the outcome rules), and that the admin's thread carries what was sent;
- POST /api/auth/tickets stores context too and still takes a message from a client of before this release;
- the migration: numbers oldest first, a second run changes nothing, two starting together number each once;
- account deletion removes a report's context with it; the Discord notice and the digest carry the number
  and no address.

The fix round of 2026-12-23 added:

- a start that could not migrate: start-up tries again and says what failed, the first report afterwards runs
  the migration, and until it works the write routes answer 503 with words a member can read;
- ten new conversations an hour for a MEMBER, across both doors, and sixty for an address;
- half of a character pair in anything typed is replaced, never a 500;
- a member's own JSON is a whitelist, pinned key by key, and carries no admin's address;
- a subject made from words is cut at a space and marked; a token stands for one exact text;
- a failed request is stored as its route template; "Seen" is not backfilled; a push carries no member words.

Every address here is made up (the m@local.dev style); no real name, address or token.
"""

import json
import logging
import re
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import get_current_user
from api.services import auth_db, auth_service, client_errors, report_context, support_digest, support_notices
from api.services.auth_db import get_connection
from api.services.auth_service import (
    comp_user_access, create_ticket, create_user, get_ticket_thread, kind_for_category, member_label,
    member_status_word,
)

WORDS = {"Sent", "Seen", "Looking into it", "We replied", "Answered", "Fixed", "Planned", "Not planned"}
NEVER_SAID = re.compile(r"ticket|resolved|in progress", re.I)
# What a member's own JSON carries, key by key (auth_service.MEMBER_*_FIELDS). ⛔ Typed out here, never imported:
# a key added to the server's tuple must fail this file until somebody decides the member's page reads it.
LIST_KEYS = {"id", "subject", "status", "kind", "public_no", "status_word", "status_note", "updated_at", "unread",
             "last_sender", "last_message", "fix_confirmed"}
THREAD_KEYS = {"id", "subject", "category", "status", "kind", "public_no", "status_word", "status_note", "created_at",
               "updated_at", "resolved_by", "rating", "admin_seen_at", "fix_confirmed",
               # 2026-12-27, decided: the open conversation reads it to know a picture arrived (Support.jsx and
               # Conversations.jsx, their look every few seconds). A count, never whose picture or its name.
               "attachment_count"}
MESSAGE_KEYS = {"id", "message", "sender_role", "display_name", "created_at"}
ELLIPSIS = chr(0x2026)
FFFD = chr(0xFFFD)                                   # what half of a character pair is replaced with
HALF = "<half>"                                      # where _post_raw puts JSON's escape for half a pair
NOT_SAVED = {"error": "We couldn" + chr(0x2019) + "t save that just now. Try again in a minute."}

# What the report panel sends (the spec's D4 example).
CONTEXT = {
    "v": 1, "page": {"path": "/charts", "name": "Charts"},
    "symbol": "NVDA", "timeframe": "1D", "indicators": ["EMA 9", "EMA 21"], "board": "My board",
    "screen": {"w": 1920, "h": 1080, "dpr": 1.25, "touch": False}, "build": "assets/index-4f2a91c8.js",
    "trail": [{"path": "/screener", "at": 1766500000}],
    "failed": [{"path": "/api/bars/:id", "status": 500, "at": 1766500000}], "crash": False,
}
# As it is stored: a false "crash" says nothing and is left out, and the failed request is its route's TEMPLATE.
CLEANED = {**{k: v for k, v in CONTEXT.items() if k != "crash"},
           "failed": [{"path": "/api/bars/{ticker}", "status": 500, "at": 1766500000}]}


class Who:
    """Which account the test client is signed in as; switch with `.as_(...)`."""
    def __init__(self, **accounts):
        self.__dict__.update(accounts)
        self.current = accounts["member"]

    def as_(self, who):
        self.current = getattr(self, who)
        return self


@pytest.fixture(autouse=True)
def fresh_rate_limits():
    """New conversations are limited by member and, far more loosely, by address; every TestClient request comes
    from one address."""
    from api.limiter import limiter
    from tests._support_limits import fresh
    fresh(limiter)
    yield
    limiter.reset()


@pytest.fixture()
def db(tmp_path, monkeypatch):
    path = str(tmp_path / "auth_test.db")
    monkeypatch.setattr(auth_db, "_DB_PATH", path)
    auth_db.init_db()
    monkeypatch.setenv("CLIENT_ERRORS_DB_PATH", str(tmp_path / "client_errors.db"))
    monkeypatch.delenv(client_errors.KILL_SWITCH, raising=False)
    return path


@pytest.fixture()
def env(db, monkeypatch):
    sent, pings = [], []
    monkeypatch.setattr(auth_router, "send_support_reply_email",
                        lambda email, name, subject, text, url, **kw: sent.append(
                            dict(email=email, subject=subject, text=text, url=url, **kw)) or True)
    from api.services import discord_notify
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda payload: pings.append(payload))
    member = create_user("m@local.dev", "pw12345", display_name="Pat Member")
    other = create_user("m2@local.dev", "pw12345", display_name="Sam Other")
    admin = {**create_user("admin@local.dev", "pw12345"), "role": "admin"}
    # The synthetic account automation signs in as: an admin like any other, known to the server by its id alone.
    smoke = {**create_user("smoke@local.dev", "pw12345"), "role": "admin"}
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    who = Who(member=member, other=other, admin=admin, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: who.current
    yield SimpleNamespace(client=TestClient(app), who=who, sent=sent, pings=pings, db=db)
    app.dependency_overrides.clear()


def _token(n=0):
    return f"draft-token-{n:08d}"                    # 20 of [A-Za-z0-9_-]: a draft's token


def _send(client, message="The chart froze at the open", kind="problem", n=0, headers=None, **over):
    body = {"kind": kind, "message": message, "token": _token(n), "context": CONTEXT}
    body.update(over)
    return client.post("/api/auth/reports", json=body, headers=headers)


def _sql(statement, args=()):
    conn = get_connection()
    try:
        conn.execute(statement, args)
        conn.commit()
    finally:
        conn.close()


def _row(ticket_id):
    conn = get_connection()
    try:
        return dict(conn.execute("SELECT * FROM support_tickets WHERE id = ?", (ticket_id,)).fetchone())
    finally:
        conn.close()


def _context_row(ticket_id):
    conn = get_connection()
    try:
        row = conn.execute("SELECT * FROM report_context WHERE ticket_id = ?", (ticket_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def _count(table, where="1 = 1", args=()):
    conn = get_connection()
    try:
        return conn.execute(f"SELECT COUNT(*) FROM {table} WHERE {where}", args).fetchone()[0]
    finally:
        conn.close()


def _mine(env, ticket_id):
    """The member's own two views of one conversation: its row in their list, and its thread."""
    was = env.who.current
    env.who.as_("member")
    listed = next(t for t in env.client.get("/api/auth/tickets").json() if t["id"] == ticket_id)
    thread = env.client.get(f"/api/auth/tickets/{ticket_id}").json()["ticket"]
    env.who.current = was
    return listed, thread


def _word(env, ticket_id):
    listed, thread = _mine(env, ticket_id)
    assert listed["status_word"] == thread["status_word"]          # the list and the thread never disagree
    return listed["status_word"]


# ── Sending a report ─────────────────────────────────────────────────────────

def test_report_creates_a_numbered_ticket_with_kind_and_context(env):
    typed = "The   chart froze  at the open\nIt happened twice after I changed the timeframe."
    r = _send(env.client, message="  " + typed + "\n")

    assert r.status_code == 200
    body = r.json()
    # message_id (Release 3): the first message, which the report's picture is uploaded under.
    assert set(body) == {"id", "message_id", "public_no", "kind", "status_word", "created"}
    assert (body["public_no"], body["kind"], body["status_word"], body["created"]) == (1001, "problem", "Sent", True)

    row = _row(body["id"])
    assert (row["user_id"], row["public_no"], row["kind"], row["category"], row["status"]) == (
        env.who.member["id"], 1001, "problem", "bug", "open")
    assert row["subject"] == "The chart froze at the open"         # the first line, on one line
    assert row["client_token"] == _token(0)
    thread = get_ticket_thread(body["id"])
    assert [m["message"] for m in thread["messages"]] == [typed]   # the words as typed: nothing fenced on
    assert [m["id"] for m in thread["messages"]] == [body["message_id"]]

    ctx = _context_row(body["id"])
    assert (ctx["page_path"], ctx["page_name"], ctx["symbol"], ctx["timeframe"], ctx["build_id"], ctx["schema_v"]) == (
        "/charts", "Charts", "NVDA", "1D", "assets/index-4f2a91c8.js", 1)
    assert json.loads(ctx["client_json"]) == CLEANED

    # The other two kinds, and how each is filed.
    idea = _send(env.client, "Add a weekly view to the screener", kind="idea", n=1).json()
    question = _send(env.client, "Where do I change the chart colours?", kind="question", n=2).json()
    assert (idea["public_no"], idea["kind"], _row(idea["id"])["category"]) == (1002, "idea", "feature")
    assert (question["public_no"], question["kind"], _row(question["id"])["category"]) == (1003, "question", "question")

    # A subject is never longer than 80 characters: cut at a space, and marked as cut.
    long_line = _send(env.client, "word " * 40, n=3).json()
    assert _row(long_line["id"])["subject"] == ("word " * 16).strip() + ELLIPSIS


def test_a_report_of_another_shape_is_refused_and_nothing_is_stored(env):
    refused = [
        ({"kind": "praise"}, 400, "Unknown kind"),
        ({"kind": "message"}, 400, "Unknown kind"),                # the form's kind, not a report's
        ({"token": "short"}, 400, "Bad token"),
        ({"token": "has spaces in it, sixteen long"}, 400, "Bad token"),
        ({"token": "x" * 65}, 400, "Bad token"),
    ]
    for over, status, detail in refused:
        r = _send(env.client, **over)
        assert (r.status_code, r.json()["detail"]) == (status, detail), over
    for body in ({"kind": "problem", "token": _token()},                                  # no message
                 {"kind": "problem", "message": 5, "token": _token()},
                 {"message": "It froze", "token": _token()},                              # no kind
                 {"kind": "problem", "message": "It froze"}):                             # no token
        assert env.client.post("/api/auth/reports", json=body).status_code == 422, body
    assert _count("support_tickets") == 0 and _count("report_context") == 0 and env.pings == []


def test_numbers_start_at_1001_and_are_not_reused_after_a_delete(env):
    first = _send(env.client, n=1).json()
    second = _send(env.client, n=2).json()
    env.who.as_("other")
    newest = _send(env.client, n=3).json()
    assert [first["public_no"], second["public_no"], newest["public_no"]] == [1001, 1002, 1003]

    # An account deletion removes the newest conversation: its number must not come back for somebody else.
    conn = get_connection()
    try:
        auth_router._cascade_delete_user(conn, env.who.other["id"])
    finally:
        conn.close()
    assert _count("support_tickets", "public_no = 1003") == 0

    env.who.as_("member")
    assert _send(env.client, n=4).json()["public_no"] == 1004
    assert create_ticket(env.who.member["id"], "From the form", "hello", "account")["public_no"] == 1005


# ── The draft's token ────────────────────────────────────────────────────────

def test_same_token_returns_the_first_report_and_sends_one_notice(env, monkeypatch):
    first = _send(env.client, "The chart froze at the open").json()

    # A second send of the same draft: a double tap, or a retry after a timeout whose first try did arrive.
    writes = []
    real = auth_service.get_connection

    def traced():
        conn = real()
        conn.set_trace_callback(lambda sql: writes.append(sql) if sql.lstrip().upper().startswith(
            ("INSERT", "UPDATE", "DELETE")) else None)
        return conn

    monkeypatch.setattr(auth_service, "get_connection", traced)
    again = _send(env.client, "  The chart froze at the open \n", kind="idea")     # the same words, as they are stored
    monkeypatch.setattr(auth_service, "get_connection", real)

    assert again.status_code == 200
    assert again.json() == {**first, "created": False}             # the first report, not a second one
    assert writes == []                                            # found by its token: nothing was written
    assert _count("support_tickets") == 1 and _count("ticket_messages") == 1 and _count("report_context") == 1
    assert len(env.pings) == 1                                     # the team was told once
    assert _send(env.client, n=1).json()["public_no"] == 1002      # the repeat used up no number

    # The repeat says where the first one stands NOW, in the member's word.
    env.who.as_("admin")
    env.client.get(f"/api/auth/admin/tickets/{first['id']}")
    env.who.as_("member")
    assert _send(env.client).json()["status_word"] == "Seen"


def test_the_same_token_with_other_words_is_a_new_report_and_nothing_is_dropped(env):
    # ⚰️ Until 2026-12-23 the second send got the first report back with created false, and its words were
    # stored nowhere. A token stands for one exact text.
    first = _send(env.client, "The chart froze at the open").json()
    second = _send(env.client, "The screener is slow too").json()                  # the same token, other words

    assert (second["created"], second["public_no"], second["id"] != first["id"]) == (True, 1002, True)
    assert [(_row(r["id"])["subject"], _row(r["id"])["client_token"]) for r in (first, second)] == [
        ("The chart froze at the open", _token(0)), ("The screener is slow too", None)]   # the index still holds
    assert [get_ticket_thread(r["id"])["messages"][0]["message"] for r in (first, second)] == [
        "The chart froze at the open", "The screener is slow too"]
    assert (_count("support_tickets"), _count("report_context"), len(env.pings)) == (2, 2, 2)   # the team hears of both

    # The first text again, with its token, is still the first report.
    assert _send(env.client, "The chart froze at the open").json() == {**first, "created": False}
    # The Support form's door follows the same rule, and there a subject is words too.
    form = {"subject": "Billing date", "message": "Please move it", "token": "form-token-0123456789"}
    one = env.client.post("/api/auth/tickets", json=form).json()
    same = env.client.post("/api/auth/tickets", json=form).json()
    other = env.client.post("/api/auth/tickets", json={**form, "subject": "Billing day"}).json()
    assert [(r["id"] == one["id"], r["created"]) for r in (same, other)] == [(True, False), (False, True)]
    assert (_row(one["id"])["client_token"], _row(other["id"])["client_token"]) == ("form-token-0123456789", None)


def _at_once(count, send, monkeypatch):
    """`send(n)` on `count` real threads released together. What each answered, or the error it raised.

    Left to themselves the threads usually miss each other: one has written before the next has looked, and the
    test passes without the unique index ever deciding anything. So each thread's FIRST look for the token (the
    real one, on its own connection) waits until all of them have looked. Every one of them then saw nothing, and
    they all write: the interleaving the index and the retry exist for, every run."""
    gate, all_looked, answers = threading.Barrier(count), threading.Barrier(count), [None] * count
    real, mine = auth_service._ticket_by_token, threading.local()

    def looks_then_waits(conn, user_id, token):
        found = real(conn, user_id, token)
        if not getattr(mine, "looked", False):
            mine.looked = True
            all_looked.wait(timeout=20)
        return found

    def one(n):
        try:
            gate.wait(timeout=20)
            answers[n] = send(n)
        except Exception as e:  # noqa: BLE001 -- the assertion reports it
            answers[n] = repr(e)

    monkeypatch.setattr(auth_service, "_ticket_by_token", looks_then_waits)
    threads = [threading.Thread(target=one, args=(n,)) for n in range(count)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    monkeypatch.setattr(auth_service, "_ticket_by_token", real)
    return answers


def test_eight_sends_of_one_draft_at_the_same_moment_make_one_report(env, monkeypatch):
    # Real threads, each with its own connection, all looking before any has written: the unique index on
    # (member, token) settles it, and every loser's whole write is undone (no second conversation, no orphan
    # message or context, no number used).
    me = env.who.member["id"]
    answers = _at_once(8, lambda n: create_ticket(me, "It froze", "It froze", "bug", client_token=_token(),
                                                  context=CONTEXT), monkeypatch)

    assert all(isinstance(a, dict) for a in answers), answers
    assert (len({a["id"] for a in answers}), sorted(a["created"] for a in answers)) == (1, [False] * 7 + [True])
    assert (_count("support_tickets"), _count("ticket_messages"), _count("report_context")) == (1, 1, 1)
    assert create_ticket(me, "Next", "x", "bug")["public_no"] == 1002      # the seven that lost used up no number


def test_eight_different_texts_under_one_token_at_the_same_moment_are_all_kept(env, monkeypatch):
    me = env.who.member["id"]
    answers = _at_once(8, lambda n: create_ticket(me, f"Text {n}", f"Text {n}", "bug", client_token=_token()),
                       monkeypatch)

    assert all(isinstance(a, dict) for a in answers), answers
    assert (len({a["id"] for a in answers}), [a["created"] for a in answers]) == (8, [True] * 8)
    assert sorted(m["message"] for a in answers for m in get_ticket_thread(a["id"])["messages"]) == [
        f"Text {n}" for n in range(8)]
    assert _count("support_tickets", "client_token IS NOT NULL") == 1      # one of them holds the token, as before


def test_same_token_from_another_member_is_a_new_report(env):
    mine = _send(env.client).json()
    env.who.as_("other")
    theirs = _send(env.client).json()                              # the very same token, another account

    assert theirs["created"] is True and theirs["id"] != mine["id"]
    assert (mine["public_no"], theirs["public_no"]) == (1001, 1002)
    assert _row(theirs["id"])["user_id"] == env.who.other["id"]
    assert len(env.pings) == 2
    # ...and a token never opens somebody else's report to them.
    assert env.client.get(f"/api/auth/tickets/{mine['id']}").status_code == 404


# ── What is refused, and how often ───────────────────────────────────────────

def test_report_needs_three_characters_and_refuses_too_long_with_the_r1_line(env):
    for too_short in ("", "   ", "ab", " a b ", "a\n\nb"):
        r = _send(env.client, too_short)
        assert (r.status_code, r.json()["detail"]) == (400, "Message is required"), repr(too_short)
    assert _send(env.client, "a b c", n=1).status_code == 200      # three characters that are not spaces
    assert _send(env.client, "x" * 5000, n=2).status_code == 200
    assert _send(env.client, "  " + "x" * 5000 + "  ", n=3).status_code == 200   # the spaces around it do not count
    r = _send(env.client, "x" * 5001, n=4)
    assert (r.status_code, r.json()["detail"]) == (400, "Message must be 1-5000 characters")   # Release 1's line
    assert r.json()["detail"] == auth_router._MESSAGE_TOO_LONG
    assert _count("support_tickets") == 3


def _form(client, n):
    return client.post("/api/auth/tickets", json={"subject": f"From the form {n}", "message": "Some words"})


def test_a_member_opens_ten_an_hour_across_both_doors_whoever_else_is_on_their_address(env):
    # ⚰️ Until 2026-12-23 the limit was ten for an ADDRESS on each door: one member in an office locked out
    # everybody else there, and the two doors together gave one member twenty.
    codes = [_send(env.client, n=n).status_code for n in range(6)] + [_form(env.client, n).status_code for n in range(4)]
    assert codes == [200] * 10
    refused = [_send(env.client, n=10), _form(env.client, 10), _send(env.client, n=0)]    # a repeat is a request too
    assert [(r.status_code, set(r.json())) for r in refused] == [(429, {"error"})] * 3     # the limiter's own body
    assert _count("support_tickets") == 10 and len(env.pings) == 10

    # Somebody else, on the very same address, still has their own ten.
    env.who.as_("other")
    theirs = [_send(env.client, n=n).status_code for n in range(10)] + [_form(env.client, 0).status_code]
    assert (theirs, _count("support_tickets")) == ([200] * 10 + [429], 20)


def test_one_address_opens_sixty_an_hour_and_a_refused_member_does_not_spend_them(env):
    members = [env.who.member, env.who.other] + [create_user(f"m{n}@local.dev", "pw12345") for n in range(3, 8)]

    def sends(member, count):
        env.who.current = member
        return [_send(env.client, n=n).status_code for n in range(count)]

    # The first member is refused 25 times after their ten. Those are refused by THEIR limit, which is looked at
    # first, so they are not counted against the address everybody shares...
    assert sends(members[0], 35) == [200] * 10 + [429] * 25
    # ...and five more members still get their ten each: sixty from this address in all.
    assert [sends(m, 10) for m in members[1:6]] == [[200] * 10] * 5
    # The sixty-first is refused whoever sends it, with the limiter's body.
    last = sends(members[6], 1)
    assert (last, _count("support_tickets")) == ([429], 60)


# ── What the page knew: context ──────────────────────────────────────────────

def test_context_paths_lose_query_strings_and_ids(env):
    opaque = "tok-AbC123xyz789"
    context = {
        "page": {"path": "/journal/notebook/8f14e45f-ceea-467f-a0e6-1d2b3c4d5e6f?q=my+private+search#heading-2",
                 "name": "Notebook"},
        "trail": [
            {"path": "/screener?scan=breakouts&owner=m@local.dev", "at": 1766500000},
            {"path": "/share/n/" + opaque, "at": 1766500001},                    # a route whose path IS a token
            {"path": "/share/n/publicword", "at": 1766500002},                  # ...masked whatever it looks like
            {"path": "/reset-password?token=" + opaque, "at": 1766500003},
            {"path": "/charts/NVDA#drawings", "at": 1766500004},
            {"path": "https://elsewhere.example/steal?x=1", "at": 1766500005},   # not a path of ours: left out
            {"path": "charts", "at": 1766500006},
        ],
        "failed": [
            {"path": "/api/bars/12345?since=1766400000", "status": 500, "at": 1766500000},
            {"path": "/api/journal/notes/9001/attachments/77", "status": 404, "at": 1766500001},
            {"path": "/api/auth/tickets/3fa85f64-5717-4562-b3fc-2c963f66afa6", "status": 403, "at": 1766500002},
        ],
    }
    body = _send(env.client, context=context).json()

    row = _context_row(body["id"])
    stored = json.loads(row["client_json"])
    assert row["page_path"] == stored["page"]["path"] == "/journal/notebook/:id"
    assert [t["path"] for t in stored["trail"]] == [
        "/screener", "/share/n/:id", "/share/n/:id", "/reset-password", "/charts/:id"]
    # A failed request is stored as the TEMPLATE of the route that answers it; one no route answers keeps its
    # first two segments (test_a_failed_request_is_stored_as_its_route_template has the rest).
    assert [(f["path"], f["status"]) for f in stored["failed"]] == [
        ("/api/bars/{ticker}", 500), ("/api/journal/:id", 404), ("/api/auth/tickets/{ticket_id}", 403)]
    for leaked in (opaque, "private", "m@local.dev", "?", "#", "8f14e45f", "12345", "9001", "3fa85f64",
                   "elsewhere", "NVDA", "publicword"):
        assert leaked not in row["client_json"], leaked

    # The team reads the same reduced paths.
    env.who.as_("admin")
    sent = env.client.get(f"/api/auth/admin/tickets/{body['id']}").json()["context"]
    assert sent["page_path"] == "/journal/notebook/:id" and sent["client"] == stored

    # The Support form's door cleans what it is sent the same way.
    env.who.as_("member")
    form = env.client.post("/api/auth/tickets", json={
        "subject": "Notebook", "message": "It lost my place", "category": "bug", "context": context}).json()
    assert json.loads(_context_row(form["id"])["client_json"]) == stored

    # A path is cut to 200 characters BEFORE it is reduced, and what is not a path of ours is nothing.
    assert report_context.clean_path("/" + "a" * 300) == "/" + "a" * 199
    for not_a_path in (None, 5, "", "charts", "https://elsewhere.example/a", ["/a"], {"path": "/a"}):
        assert report_context.clean_path(not_a_path) == ""


def _deep(levels):
    node = "the bottom"
    for _ in range(levels):
        node = {"deeper": node}
    return node


BAD_CONTEXTS = {
    "null": None,
    "a string": "the chart froze",
    "a number": 5,
    "true": True,
    "a list": [1, "two", {"three": 3}],
    "an empty object": {},
    "every key the wrong kind": {
        "v": "nine", "page": "charts", "symbol": {"a": 1}, "timeframe": "1D\n", "indicators": "EMA 9",
        "board": 12, "screen": [1920, 1080], "build": "<script>alert(1)</script>", "trail": "x",
        "failed": [{"path": 5}, None, 7, {"path": "/a", "status": "500"}, {"path": "/a", "status": 700}],
        "crash": "yes"},
    "every value out of range": {
        "page": {"path": "charts", "name": ["Charts"]}, "symbol": "nvda", "timeframe": "one day!",
        "screen": {"w": -1, "h": 20001, "dpr": 99, "touch": "no"}, "build": "x" * 81,
        "trail": [{"path": "a", "at": "now"}, {"at": 1}], "indicators": [1, None, {"n": 1}]},
    "keys nobody asked for": {"password": "hunter2-not-real", "cookies": {"session": "abc"}, "html": "<b>x</b>" * 100},
    "forty levels deep": _deep(40),
}


def test_bad_or_huge_context_never_blocks_a_report(env, monkeypatch):
    from api.limiter import limiter

    for n, (name, context) in enumerate(BAD_CONTEXTS.items()):
        limiter.reset()                                            # this test is not about the hourly limit
        r = _send(env.client, f"It froze ({name})", n=n, context=context)
        assert r.status_code == 200 and r.json()["created"] is True, (name, r.text)
        row = _context_row(r.json()["id"])
        assert json.loads(row["client_json"]) == ({"v": 1} if isinstance(context, dict) else {}), name
        assert "hunter2" not in row["client_json"]
        assert get_ticket_thread(r.json()["id"])["messages"][0]["message"] == f"It froze ({name})"

    # No context at all is a report too (an older page, another caller).
    limiter.reset()
    bare = env.client.post("/api/auth/reports", json={"kind": "problem", "message": "It froze", "token": _token(50)})
    assert bare.status_code == 200 and json.loads(_context_row(bare.json()["id"])["client_json"]) == {}

    # Half of a character pair (a str can hold one, the database cannot store it) is replaced, not fatal.
    raw = ('{"kind": "problem", "message": "It froze again", "token": "%s",'
           ' "context": {"board": "a\\ud800b", "page": {"path": "/charts", "name": "x\\udfffy"}}}' % _token(51))
    odd = env.client.post("/api/auth/reports", content=raw.encode("ascii"),
                          headers={"content-type": "application/json"})
    assert odd.status_code == 200, odd.text
    kept = json.loads(_context_row(odd.json()["id"])["client_json"])
    assert (kept["board"], kept["page"]["name"]) == ("a" + chr(0xFFFD) + "b", "x" + chr(0xFFFD) + "y")

    # Far more than we keep: every list is cut to its count, every text to its length, and the whole to 8192 bytes.
    # (2026-12-26: it is several times what is kept and still under the door's own cap. The report panel sends a
    # few thousand bytes: twelve indicators, eight visits, eight failed requests.)
    long_path = "/" + "1/" * 400
    huge = {
        "page": {"path": long_path, "name": "n" * 2000}, "symbol": "NVDA", "board": "b" * 2000,
        "indicators": [chr(0x1F600) * 100] * 16,
        "trail": [{"path": long_path, "at": n} for n in range(15)],
        "failed": [{"path": long_path, "status": 500, "at": n} for n in range(15)],
        "nobody asked for this": "x" * 5_000,
    }
    limiter.reset()
    big = _send(env.client, "It froze, and here is everything", n=52, context=huge)
    assert big.status_code == 200, big.text
    assert 4 * report_context.MAX_CLIENT_BYTES < len(big.request.content) < auth_router.SUPPORT_BODY_MAX_BYTES
    # Past the door's cap the body is not read at all (tests/test_support_finish.py): a sentence, and no report.
    limiter.reset()
    reports = _count("support_tickets")
    over = _send(env.client, "It froze, and here is far too much", n=53,
                 context={**huge, "nobody asked for this": "x" * 100_000})
    assert (over.status_code, over.json()["detail"]) == (413, auth_router.SUPPORT_BODY_TOO_LARGE)
    assert _count("support_tickets") == reports
    row = _context_row(big.json()["id"])
    stored = json.loads(row["client_json"])
    assert len(row["client_json"].encode("utf-8")) <= report_context.MAX_CLIENT_BYTES == 8192
    # A failed request is stored as a route template, or as two segments when no route answers it, so even this
    # fits whole. What is let go first when it does not is just below.
    assert set(stored) == {"v", "page", "symbol", "board", "indicators", "trail", "failed"}
    assert {f["path"] for f in stored["failed"]} == {"/:id/:id/:id"} and len(stored["trail"]) == 8
    assert (len(stored["failed"]), len(stored["indicators"]), len(stored["indicators"][0])) == (8, 12, 40)
    assert (len(stored["board"]), len(stored["page"]["name"])) == (60, 80)
    assert row["page_path"] == stored["page"]["path"] == "/:id" * 100           # 200 characters in, then reduced

    # The order things are let go when it is STILL too large: the trail, the failed requests, the indicators, all.
    def size(context):
        return len(report_context.encoded(context).encode("utf-8"))

    def kept_under(limit):
        monkeypatch.setattr(report_context, "MAX_CLIENT_BYTES", limit)
        return set(report_context.clean_context(huge))

    monkeypatch.setattr(report_context, "MAX_CLIENT_BYTES", 10 ** 9)
    whole = report_context.clean_context(huge)
    everything = set(whole)
    assert {"trail", "failed", "indicators"} <= everything and len(whole["trail"]) == 8

    def without(*keys):
        return size({k: v for k, v in whole.items() if k not in keys})

    assert kept_under(size(whole)) == everything
    assert kept_under(size(whole) - 1) == everything - {"trail"}
    assert kept_under(without("trail") - 1) == everything - {"trail", "failed"}
    assert kept_under(without("trail", "failed") - 1) == everything - {"trail", "failed", "indicators"}
    assert kept_under(without("trail", "failed", "indicators") - 1) == set()

    # Numbers that are not numbers.
    assert report_context.clean_context({
        "screen": {"w": float("nan"), "h": float("inf"), "dpr": float("nan"), "touch": 1},
        "trail": [{"path": "/a", "at": float("inf")}, {"path": "/b", "at": True}]}) == {
            "v": 1, "trail": [{"path": "/a"}, {"path": "/b"}]}


def _page_error(**over):
    report = {"kind": "error", "name": "TypeError", "message": "x is not a function", "page": "/charts", "ts": 1.0}
    report.update(over)
    return report


def _server_json(ticket_id):
    return json.loads(_context_row(ticket_id)["server_json"])


def test_server_attaches_the_members_error_count_by_id(env, monkeypatch):
    me, them = env.who.member["id"], env.who.other["id"]
    now = time.time()
    address = dict(ip="203.0.113.5", user_agent="Mozilla/5.0")
    # Two of this member's pages reported an error in the last day and one the day before. Somebody else, on the
    # same address and browser, had three; one more came from a page with nobody signed in.
    stored = [
        client_errors.record_reports([_page_error(), _page_error(message="y is not a function")],
                                     user_id=me, now=now - 60, **address),
        client_errors.record_reports([_page_error()], user_id=me, now=now - 25 * 3600, **address),
        client_errors.record_reports([_page_error(message=f"z{n} is not a function") for n in range(3)],
                                     user_id=them, now=now - 60, **address),
        client_errors.record_reports([_page_error()], user_id=None, now=now - 60, **address),
    ]
    assert [s["stored"] for s in stored] == [2, 1, 3, 1]

    ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) UCTApp/ios/1.2.0"
    mine = _send(env.client, headers={"user-agent": ua})
    assert _server_json(mine.json()["id"]) == {"errors_24h": 2, "plan": "free", "client": "ios", "ua": ua}

    env.who.as_("other")
    assert _server_json(_send(env.client, n=1).json()["id"])["errors_24h"] == 3

    # The plan is the one the member holds when they send it; a long user agent is cut at 300 characters.
    env.who.as_("member")
    comp_user_access("m@local.dev")
    long_ua = "Mozilla/5.0 " + "x" * 400
    server = _server_json(_send(env.client, n=2, headers={"user-agent": long_ua}).json()["id"])
    assert (server["plan"], server["ua"]) == ("pro", long_ua[:300])
    assert server["client"] == client_errors.client_of_user_agent(long_ua[:300])

    # The beacon's store switched off, or unreadable: the report still goes, and says 0.
    monkeypatch.setenv(client_errors.KILL_SWITCH, "0")
    off = _send(env.client, n=3)
    assert off.status_code == 200 and _server_json(off.json()["id"])["errors_24h"] == 0
    monkeypatch.delenv(client_errors.KILL_SWITCH)

    def unreadable():
        raise sqlite3.OperationalError("unable to open database file")

    monkeypatch.setattr(client_errors, "_connect", unreadable)
    broken = _send(env.client, n=4)
    assert broken.status_code == 200 and broken.json()["created"] is True
    assert _server_json(broken.json()["id"])["errors_24h"] == 0


# ── The one word a member reads ──────────────────────────────────────────────

def _do(env, ticket, actor, verb, body=None):
    """One thing done to a report: by the team ("team"), the smoke account, the member, or straight in the store."""
    if actor == "sql":
        return _sql(verb, (ticket,))
    was = env.who.current
    env.who.as_({"team": "admin"}.get(actor, actor))
    try:
        if verb == "open":
            return env.client.get(f"/api/auth/admin/tickets/{ticket}")
        if verb == "reply":
            return env.client.post(f"/api/auth/admin/tickets/{ticket}/reply", json=body)
        if verb == "status":
            return env.client.post(f"/api/auth/admin/tickets/{ticket}/status", json=body)
        if verb == "say":
            return env.client.post(f"/api/auth/tickets/{ticket}/messages", json=body)
        if verb == "close":
            return env.client.post(f"/api/auth/tickets/{ticket}/resolve")
        raise AssertionError(verb)
    finally:
        env.who.current = was


def _act(env, ticket, actor, verb, body=None):
    r = _do(env, ticket, actor, verb, body)
    assert r is None or r.status_code == 200, (actor, verb, body, r.text)
    return r


# The spec's table, row by row: (the row, the kind of report, what happened to it, the word, the note).
B8 = [
    ("1 closed as fixed", "problem", [("team", "reply", {"outcome": "fixed"})], "Fixed", None),
    ("1 closed as fixed, with a line", "problem",
     [("team", "reply", {"message": "Fixed in today's update.", "outcome": "fixed"})], "Fixed", None),
    ("2 closed as planned", "idea",
     [("team", "reply", {"message": "On the list for spring.", "outcome": "planned"})],
     "Planned", "On the list for spring."),
    ("3 closed as not planned", "idea",
     [("team", "reply", {"message": "It would slow the chart for everyone.", "outcome": "not_planned"})],
     "Not planned", "It would slow the chart for everyone."),
    ("4 closed as answered", "question",
     [("team", "reply", {"message": "Settings, then Chart.", "outcome": "answered"})], "Answered", None),
    ("4 closed with no outcome", "problem",
     [("team", "reply", {"message": "Try it now.", "resolve": True})], "Answered", None),
    ("4 the member closed it", "problem", [("member", "close", None)], "Answered", None),
    ("4 a row closed before outcomes existed", "idea",
     [("sql", "UPDATE support_tickets SET status = 'resolved', outcome = NULL, outcome_reason = 'left over'"
              " WHERE id = ?", None)], "Answered", None),
    ("4 an outcome nobody knows", "problem",
     [("sql", "UPDATE support_tickets SET status = 'resolved', outcome = 'archived' WHERE id = ?", None)],
     "Answered", None),
    ("5 our reply is the last word", "problem", [("team", "reply", {"message": "Which browser?"})],
     "We replied", None),
    ("5 a note after our reply is not a word", "problem",
     [("team", "reply", {"message": "Which browser?"}),
      ("team", "reply", {"message": "Looks like Safari only", "note": True})], "We replied", None),
    ("6 we started on it", "problem", [("team", "status", {"status": "in_progress"})], "Looking into it", None),
    ("6 we replied and they answered", "problem",
     [("team", "reply", {"message": "Which browser?"}), ("member", "say", {"message": "Safari"})],
     "Looking into it", None),
    ("6 we replied once, it was set back to open, they answered", "problem",
     [("team", "reply", {"message": "Which browser?"}), ("team", "status", {"status": "open"}),
      ("member", "say", {"message": "Safari"})], "Looking into it", None),
    ("7 a real admin opened it", "problem", [("team", "open", None)], "Seen", None),
    ("7 opened, and a note left", "problem",
     [("team", "open", None), ("team", "reply", {"message": "Check the logs", "note": True})], "Seen", None),
    ("8 nothing yet", "problem", [], "Sent", None),
    ("8 only the smoke account opened it", "problem", [("smoke", "open", None)], "Sent", None),
    ("8 the member wrote again", "problem", [("member", "say", {"message": "It happened again"})], "Sent", None),
    # A member's reply to a closed report reopens it, and how it was closed is forgotten.
    ("reopened after Fixed", "problem",
     [("team", "reply", {"outcome": "fixed"}), ("member", "say", {"message": "Still frozen"})], "Seen", None),
    ("reopened after Not planned", "idea",
     [("team", "reply", {"message": "Not this year.", "outcome": "not_planned"}),
      ("member", "say", {"message": "Please think again"})], "Looking into it", None),
]


@pytest.mark.parametrize("kind, steps, word, note", [row[1:] for row in B8], ids=[row[0] for row in B8])
def test_status_word_table(env, kind, steps, word, note):
    ticket = _send(env.client, "Something about the chart, in one line", kind=kind).json()["id"]
    for actor, verb, body in steps:
        _act(env, ticket, actor, verb, body)

    listed, thread = _mine(env, ticket)
    assert (listed["status_word"], listed["status_note"]) == (word, note)        # the list
    assert (thread["status_word"], thread["status_note"]) == (word, note)        # and the thread, the same
    row = _row(ticket)
    if row["status"] != "resolved":                 # a report that is open was not "closed as" anything
        assert (row["outcome"], row["outcome_reason"]) == (None, None)


def test_the_first_matching_row_of_the_table_wins():
    word, seen = member_status_word, "2026-12-23 10:00:00"
    assert word("resolved", "fixed", seen, "admin", True) == "Fixed"              # closed comes before everything
    assert word("resolved", "planned", None, "user", False) == "Planned"
    assert word("resolved", "not_planned", None, "user", False) == "Not planned"
    assert word("resolved", "answered", seen, "admin", True) == "Answered"
    assert word("resolved", None, None, "user", False) == "Answered"
    assert word("in_progress", None, seen, "admin", True) == "We replied"         # row 5 before row 6
    assert word("in_progress", None, seen, "user", False) == "Looking into it"    # row 6 before row 7
    assert word("open", None, seen, "user", True) == "Looking into it"
    assert word("open", None, seen, "user", False) == "Seen"                      # row 7 before row 8
    assert word("open", None, None, "user", False) == "Sent"
    assert word("open", "fixed", None, None, False) == "Sent"                     # an outcome means nothing while open
    every = {word(status, outcome, at, last, replied)
             for status in ("open", "in_progress", "resolved")
             for outcome in (None, "fixed", "answered", "planned", "not_planned", "archived")
             for at in (None, seen) for last in (None, "user", "admin") for replied in (False, True)}
    assert every == WORDS                                                         # eight words and no ninth


def test_a_reopen_clears_how_it_was_closed(env):
    idea = _send(env.client, "Add a weekly view to the screener", kind="idea").json()["id"]
    _act(env, idea, "team", "reply", {"message": "On the list for spring.", "outcome": "planned"})
    row = _row(idea)
    assert (row["status"], row["outcome"], row["outcome_reason"]) == ("resolved", "planned", "On the list for spring.")

    _act(env, idea, "member", "say", {"message": "One more thing about it"})
    row = _row(idea)
    assert (row["status"], row["outcome"], row["outcome_reason"]) == ("open", None, None)
    listed, _ = _mine(env, idea)
    assert (listed["status_word"], listed["status_note"]) == ("Looking into it", None)


def _strings(value, key=None):
    """Every (key, text) in a JSON value."""
    if isinstance(value, dict):
        for k, v in value.items():
            yield from _strings(v, k)
    elif isinstance(value, list):
        for v in value:
            yield from _strings(v, key)
    elif isinstance(value, str):
        yield key, value


def test_member_json_never_carries_ticket_words_or_the_token(env):
    from api.limiter import limiter
    client, heard = env.client, []                                   # every answer a member got from us

    def hear(r):
        heard.append(r)
        return r

    # One report in every state the table has, so every word is in what the member is sent.
    states = [
        ("problem", []),
        ("problem", [("team", "open", None)]),
        ("problem", [("team", "status", {"status": "in_progress"})]),
        ("problem", [("team", "reply", {"message": "Which browser?"})]),
        ("question", [("team", "reply", {"message": "Settings, then Chart.", "outcome": "answered"})]),
        ("problem", [("team", "reply", {"outcome": "fixed"})]),
        ("idea", [("team", "reply", {"message": "On the list for spring.", "outcome": "planned"})]),
        ("idea", [("team", "reply", {"message": "Not this year.", "outcome": "not_planned"})]),
    ]
    tokens, mine = [], []
    for n, (kind, steps) in enumerate(states):
        limiter.reset()
        tokens.append(_token(n))
        report = hear(_send(client, f"Report number {n} about the chart", kind=kind, n=n)).json()
        mine.append(report["id"])
        for actor, verb, body in steps:
            _act(env, report["id"], actor, verb, body)
    limiter.reset()
    again = hear(_send(client, "Report number 0 about the chart", n=0))                  # the same draft again
    assert again.json()["created"] is False
    tokens.append("form-token-0123456789")
    form = hear(client.post("/api/auth/tickets", json={
        "subject": "Billing date", "message": "Please move it", "category": "billing", "token": tokens[-1]})).json()
    theirs = create_ticket(env.who.other["id"], "Somebody else's", "Not this member's to read", "bug",
                           client_token="other-token-0123456789")["id"]
    tokens.append("other-token-0123456789")

    listing = hear(client.get("/api/auth/tickets")).json()
    for ticket_id in mine + [form["id"]]:
        hear(client.get(f"/api/auth/tickets/{ticket_id}"))
    hear(client.get("/api/auth/tickets/unread-count"))
    hear(client.post(f"/api/auth/tickets/{mine[0]}/messages", json={"message": "It happened again"}))
    hear(client.post(f"/api/auth/tickets/{mine[1]}/resolve"))
    hear(client.post(f"/api/auth/tickets/{mine[1]}/rating", json={"rating": 3}))
    # ...and every way we say no.
    refusals = [
        hear(client.get(f"/api/auth/tickets/{theirs}")),
        hear(client.post(f"/api/auth/tickets/{theirs}/messages", json={"message": "Let me in"})),
        hear(client.post(f"/api/auth/tickets/{theirs}/resolve")),
        hear(client.post(f"/api/auth/tickets/{theirs}/rating", json={"rating": 3})),
        hear(client.post(f"/api/auth/tickets/{mine[0]}/rating", json={"rating": 3})),            # still open
        hear(client.post(f"/api/auth/tickets/{mine[0]}/messages", json={"message": "x" * 5001})),
        hear(_send(client, "ab", n=20)),
        hear(_send(client, "The chart froze", kind="praise", n=21)),
        hear(_send(client, "The chart froze", n=22, token="short")),
    ]
    assert [r.status_code for r in refusals] == [404, 404, 404, 404, 400, 400, 400, 400, 400]
    assert {r.json()["detail"] for r in refusals[:4]} == {"Report not found"}
    hear(client.get(f"/api/auth/tickets/{theirs}/attachments"))

    assert {t["status_word"] for t in listing} == WORDS and len(listing) == 9
    for ticket in listing:
        assert set(ticket) == LIST_KEYS and ticket["status_word"] in WORDS     # these keys and no other
        assert ticket["kind"] in ("problem", "idea", "question", "message") and isinstance(ticket["public_no"], int)
    for r in heard:
        assert "client_token" not in r.text and "has_admin_reply" not in r.text, r.url
        for token in tokens:
            assert token not in r.text, r.url
        for key, text in _strings(r.json()):
            if key in ("status_word", "detail", "kind"):             # the words WE chose for the member
                assert not NEVER_SAID.search(text), (str(r.url), key, text)


# ── "Seen" ───────────────────────────────────────────────────────────────────

def test_seen_is_written_once_by_a_real_admin_and_never_by_the_smoke_account(env):
    ticket = _send(env.client).json()["id"]
    _sql("UPDATE support_tickets SET updated_at = '2026-12-01 09:00:00' WHERE id = ?", (ticket,))
    assert _word(env, ticket) == "Sent"

    # The synthetic account automation signs in as is an admin, and its look is nobody's: neither receipt.
    env.who.as_("smoke")
    for _ in range(2):
        opened = env.client.get(f"/api/auth/admin/tickets/{ticket}")
        assert opened.status_code == 200 and opened.json()["ticket"]["id"] == ticket
    assert env.client.get("/api/auth/admin/tickets").status_code == 200
    row = _row(ticket)
    assert (row["seen_at"], row["admin_seen_at"]) == (None, None)
    assert _word(env, ticket) == "Sent"

    # A real admin opens it: both receipts, and the member reads "Seen". Being read is not news: the
    # conversation's place in the inbox (updated_at) does not move.
    env.who.as_("admin")
    assert env.client.get(f"/api/auth/admin/tickets/{ticket}").status_code == 200
    row = _row(ticket)
    assert row["seen_at"] and row["admin_seen_at"] and row["updated_at"] == "2026-12-01 09:00:00"
    assert _word(env, ticket) == "Seen"

    # Written once: the member writes again and the team reads again. "Last read" moves; the first look stands.
    then = "2026-12-02 10:00:00"
    _sql("UPDATE support_tickets SET seen_at = ?, admin_seen_at = ? WHERE id = ?", (then, then, ticket))
    _act(env, ticket, "member", "say", {"message": "It happened again"})
    _act(env, ticket, "team", "open")
    row = _row(ticket)
    assert row["seen_at"] == then and row["admin_seen_at"] != then
    auth_service.mark_ticket_first_seen(ticket)
    assert _row(ticket)["seen_at"] == then

    # The smoke account after a real admin: still nothing, though there is something new to read.
    _sql("UPDATE support_tickets SET admin_seen_at = ? WHERE id = ?", (then, ticket))
    _act(env, ticket, "smoke", "open")
    assert _row(ticket)["admin_seen_at"] == then

    # Answering it is having seen it: a reply to a report nobody opened stamps it. Not the smoke account's.
    by_smoke, by_admin = _send(env.client, n=1).json()["id"], _send(env.client, n=2).json()["id"]
    _act(env, by_smoke, "smoke", "reply", {"message": "Automated check"})
    assert _row(by_smoke)["seen_at"] is None
    _act(env, by_admin, "team", "reply", {"message": "Which browser?"})
    assert _row(by_admin)["seen_at"]


# ── How the team closes a report ─────────────────────────────────────────────

def test_outcome_rules(env):
    problem = _send(env.client, "The chart froze at the open", n=1).json()["id"]                       # 1001
    idea = _send(env.client, "Add a weekly view to the screener", kind="idea", n=2).json()["id"]      # 1002
    question = _send(env.client, "Where do I change the chart colours?", kind="question", n=3).json()["id"]
    form = env.client.post("/api/auth/tickets", json={
        "subject": "Billing date", "message": "Please move it", "category": "billing"}).json()["id"]

    def state(ticket):
        return _row(ticket), _count("ticket_messages", "ticket_id = ?", (ticket,)), len(env.sent)

    def refused(ticket, body, detail, door="reply"):
        before = state(ticket)
        r = _do(env, ticket, "team", door, body)
        assert (r.status_code, r.json()["detail"]) == (400, detail), (door, body, r.text)
        assert state(ticket) == before                               # a refusal changes nothing and sends nothing

    # Unknown.
    refused(problem, {"message": "Done", "outcome": "wontfix"}, "Unknown outcome")
    refused(problem, {"message": "Done", "outcome": "Fixed"}, "Unknown outcome")      # the stored word, not its label
    # Planned and Not planned are for ideas.
    for outcome in ("planned", "not_planned"):
        for ticket in (problem, question, form):
            refused(ticket, {"message": "On the list.", "outcome": outcome}, "That outcome is for ideas")
    # ...and need the one line the member will read.
    for outcome in ("planned", "not_planned"):
        for nothing in ("", "   \n"):
            refused(idea, {"message": nothing, "outcome": outcome}, "Add one line for the member")
    # With no outcome a reply needs words, as it always did ("Leave open" may arrive as an empty string).
    refused(problem, {"message": "  "}, "Message is required")
    refused(problem, {"message": "", "resolve": True}, "Message is required")
    refused(problem, {"outcome": ""}, "Message is required")

    # Fixed with nothing to add: closed, and the member is told by the word alone. No message, no email.
    messages, emails = _count("ticket_messages"), len(env.sent)
    r = _act(env, problem, "team", "reply", {"outcome": "fixed"})
    assert r.json() == {"ok": True, "status": "resolved", "outcome": "fixed"}
    row = _row(problem)
    assert (row["status"], row["outcome"], row["outcome_reason"], row["resolved_by"]) == (
        "resolved", "fixed", None, "admin")
    r = _act(env, question, "team", "reply", {"message": "  ", "outcome": "answered"})
    assert r.json() == {"ok": True, "status": "resolved", "outcome": "answered"}
    assert (_row(question)["status"], _row(question)["outcome"]) == ("resolved", "answered")
    assert _count("ticket_messages") == messages and len(env.sent) == emails
    assert (_word(env, problem), _word(env, question)) == ("Fixed", "Answered")

    # Not planned, with its line: the line is our reply AND the note under the member's word (300 characters).
    why = ("It would slow the chart for everyone. " * 10).strip()
    assert len(why) > 300
    _act(env, idea, "team", "reply", {"message": why, "outcome": "not_planned"})
    row = _row(idea)
    assert (row["status"], row["outcome"], row["resolved_by"]) == ("resolved", "not_planned", "admin")
    assert row["outcome_reason"] == why[:300]
    last = get_ticket_thread(idea)["messages"][-1]
    assert (last["sender_role"], last["message"]) == ("admin", why)              # the reply itself is not cut
    assert len(env.sent) == emails + 1 and (env.sent[-1]["label"], env.sent[-1]["text"]) == ("Idea 1002", why)
    listed, _ = _mine(env, idea)
    assert (listed["status_word"], listed["status_note"]) == ("Not planned", why[:300])

    # Fixed WITH a line: sent like any reply. The line is not a "reason".
    slow = _send(env.client, "The screener is slow", n=4).json()["id"]                                # 1005
    _act(env, slow, "team", "reply", {"message": "Fixed in today's update.", "outcome": "fixed"})
    row = _row(slow)
    assert (row["status"], row["outcome"], row["outcome_reason"]) == ("resolved", "fixed", None)
    assert (env.sent[-1]["label"], env.sent[-1]["text"]) == ("Report 1005", "Fixed in today's update.")

    # "resolve" with no outcome works as it did.
    blank = _send(env.client, "The heat map is blank", n=5).json()["id"]
    _act(env, blank, "team", "reply", {"message": "Try it now.", "resolve": True})
    row = _row(blank)
    assert (row["status"], row["outcome"], row["resolved_by"]) == ("resolved", None, "admin")

    # A note ignores the outcome: nothing is closed and the member hears nothing.
    late = _send(env.client, "Alerts arrive late", n=6).json()["id"]
    emails = len(env.sent)
    for outcome in ("fixed", "wontfix"):
        _act(env, late, "team", "reply", {"message": "Same cause as the screener one", "note": True,
                                           "outcome": outcome})
    row = _row(late)
    assert (row["status"], row["outcome"]) == ("open", None) and len(env.sent) == emails

    # The status door keeps the same rules. It carries no message, so it cannot close an idea with a reason.
    dark = _send(env.client, "Dark mode for the journal", kind="idea", n=7).json()["id"]
    refused(late, {"status": "resolved", "outcome": "wontfix"}, "Unknown outcome", door="status")
    refused(late, {"status": "resolved", "outcome": "planned"}, "That outcome is for ideas", door="status")
    refused(dark, {"status": "resolved", "outcome": "not_planned"}, "Add one line for the member", door="status")
    refused(late, {"status": "in_progress", "outcome": "fixed"},
            "An outcome closes the report: send status resolved with it", door="status")
    _act(env, late, "team", "status", {"status": "resolved", "outcome": "answered"})
    row = _row(late)
    assert (row["status"], row["outcome"], row["resolved_by"]) == ("resolved", "answered", "admin")

    # Leaving "resolved" forgets how it was closed.
    for ticket in (late, idea):
        _act(env, ticket, "team", "status", {"status": "open"})
        row = _row(ticket)
        assert (row["status"], row["outcome"], row["outcome_reason"]) == ("open", None, None)
    assert _mine(env, idea)[0]["status_note"] is None


def test_the_reply_email_names_the_report_by_kind_and_number(env):
    sent = {
        "problem": _send(env.client, "The chart froze", n=1).json(),
        "idea": _send(env.client, "Add a weekly view", kind="idea", n=2).json(),
        "question": _send(env.client, "Where are the colours?", kind="question", n=3).json(),
        "message": env.client.post("/api/auth/tickets", json={
            "subject": "Billing date", "message": "Please move it", "category": "billing"}).json(),
    }
    for report in sent.values():
        _act(env, report["id"], "team", "reply", {"message": "We are on it."})
    assert [(e["email"], e["label"], e["url"]) for e in env.sent] == [
        ("m@local.dev", label, f"{auth_router.DASHBOARD_URL}/support?t={sent[kind]['id']}")
        for kind, label in (("problem", "Report 1001"), ("idea", "Idea 1002"), ("question", "Question 1003"),
                            ("message", "Message 1004"))]
    assert member_label("problem", 1042) == "Report 1042" and member_label("idea", 7) == "Idea 7"
    assert member_label(None, 1042) == "Message 1042" and member_label("problem", None) == ""
    assert [kind_for_category(c) for c in ("bug", "feature", "question", "billing", "account", "general", None)] == [
        "problem", "idea", "question", "message", "message", "message", "message"]


def test_admin_thread_carries_what_was_sent(env):
    ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15"
    report = env.client.post("/api/auth/reports", headers={"user-agent": ua}, json={
        "kind": "problem", "message": "The chart froze at the open", "token": _token(),
        "context": {**CONTEXT, "crash": True, "nobody asked for this": "never kept"}}).json()
    older = create_ticket(env.who.member["id"], "From before reports", "An older conversation", "account")

    env.who.as_("admin")
    thread = env.client.get(f"/api/auth/admin/tickets/{report['id']}").json()
    assert thread["context"] == {
        "page_path": "/charts", "page_name": "Charts", "symbol": "NVDA", "timeframe": "1D",
        "build_id": "assets/index-4f2a91c8.js",
        "client": {**CLEANED, "crash": True},
        "server": {"errors_24h": 0, "plan": "free", "client": client_errors.client_of_user_agent(ua), "ua": ua},
        "flags": "",
        "picture": None,                                           # Release 3: tests/test_support_pictures.py
        "recording": None,                                         # the recording: tests/test_support_recordings.py
    }
    assert (thread["ticket"]["public_no"], thread["ticket"]["kind"]) == (1001, "problem")
    # A conversation with nothing stored beside it (every one from before this release): null, not an empty shell.
    assert env.client.get(f"/api/auth/admin/tickets/{older['id']}").json()["context"] is None
    # The inbox rows carry the number, the kind, the outcome and "seen".
    rows = {t["id"]: t for t in env.client.get("/api/auth/admin/tickets").json()}
    assert {"public_no", "kind", "outcome", "seen_at"} <= set(rows[report["id"]])
    assert (rows[report["id"]]["public_no"], rows[report["id"]]["kind"], rows[report["id"]]["outcome"]) == (
        1001, "problem", None)
    assert rows[report["id"]]["seen_at"] and (rows[older["id"]]["public_no"], rows[older["id"]]["kind"]) == (
        1002, "message")

    # What the server attached is the team's: the member's own thread does not carry it.
    env.who.as_("member")
    mine = env.client.get(f"/api/auth/tickets/{report['id']}")
    assert "context" not in mine.json() and ua not in mine.text

    # A stored row that cannot be read back is an empty "What was sent", never a broken thread.
    _sql("UPDATE report_context SET client_json = 'not json', server_json = '[1, 2]' WHERE ticket_id = ?",
         (report["id"],))
    env.who.as_("admin")
    damaged = env.client.get(f"/api/auth/admin/tickets/{report['id']}")
    assert damaged.status_code == 200
    assert (damaged.json()["context"]["client"], damaged.json()["context"]["server"]) == ({}, {})


def test_tickets_route_stores_context_and_still_accepts_the_old_fence(env):
    posted = env.client.post("/api/auth/tickets", json={
        "subject": "Chart froze", "message": "It froze at the open", "category": "bug",
        "context": {**CONTEXT, "page": {"path": "/support?t=abc#new", "name": "Support"}},
        "token": "form-token-0123456789"})
    assert posted.status_code == 200
    body = posted.json()
    assert {"id", "subject", "category", "status", "message_id", "public_no", "kind"} <= set(body)   # the old keys stay
    assert (body["subject"], body["category"], body["status"], body["public_no"], body["kind"]) == (
        "Chart froze", "bug", "open", 1001, "problem")
    row, context = _row(body["id"]), _context_row(body["id"])
    assert (row["public_no"], row["kind"], row["client_token"]) == (1001, "problem", "form-token-0123456789")
    assert (context["page_path"], context["page_name"], context["symbol"]) == ("/support", "Support", "NVDA")
    assert json.loads(context["server_json"])["plan"] == "free"

    # The same draft sent twice is one conversation and one notice.
    again = env.client.post("/api/auth/tickets", json={
        "subject": "Chart froze", "message": "It froze at the open", "category": "bug",
        "token": "form-token-0123456789"}).json()
    assert (again["id"], again["message_id"], again["created"]) == (body["id"], body["message_id"], False)
    assert _count("support_tickets") == 1 and len(env.pings) == 1

    # What each category is called.
    kinds = {}
    for category in ("feature", "question", "billing", "account", "general", "no-such-category"):
        made = env.client.post("/api/auth/tickets", json={
            "subject": f"About {category}", "message": "Some words", "category": category}).json()
        kinds[category] = (made["kind"], _row(made["id"])["kind"])
    assert kinds == {"feature": ("idea", "idea"), "question": ("question", "question"),
                     "billing": ("message", "message"), "account": ("message", "message"),
                     "general": ("message", "message"), "no-such-category": ("message", "message")}

    # A page cached from before this release: no context, no token, and its fenced block after the words.
    fenced = "It froze again\n\n" + chr(96) * 3 + "diagnostics\npage: /charts\nbuild: index-4f2a91c8.js\n" + chr(96) * 3
    old = env.client.post("/api/auth/tickets", json={"subject": "Chart froze again", "message": fenced,
                                                      "category": "bug"})
    assert old.status_code == 200 and (old.json()["public_no"], old.json()["kind"]) == (1008, "problem")
    assert get_ticket_thread(old.json()["id"])["messages"][0]["message"] == fenced
    assert _row(old.json()["id"])["client_token"] is None
    assert _context_row(old.json()["id"]) is None                  # it sent no context: nothing is stored beside it

    # A token that is not a token's shape is left out, never a refusal: two sends are two conversations.
    from api.limiter import limiter
    limiter.reset()
    for _ in range(2):
        odd = env.client.post("/api/auth/tickets", json={"subject": "Odd token", "message": "Some words",
                                                          "token": "not a token"})
        assert odd.status_code == 200 and odd.json()["created"] is True
        assert _row(odd.json()["id"])["client_token"] is None
    # ...and context of the wrong kind does not refuse the message either.
    listed = env.client.post("/api/auth/tickets", json={"subject": "List context", "message": "Some words",
                                                         "context": ["not", "an", "object"]})
    assert listed.status_code == 200 and json.loads(_context_row(listed.json()["id"])["client_json"]) == {}


# ── The migration ────────────────────────────────────────────────────────────

NEW_COLUMNS = ("public_no", "kind", "outcome", "outcome_reason", "seen_at", "client_token")


def _back_to_release_one():
    """The database as Release 1 left it: no numbers, no kinds, no context table."""
    conn = get_connection()
    try:
        conn.execute("DROP INDEX IF EXISTS idx_tickets_public_no")
        conn.execute("DROP INDEX IF EXISTS idx_tickets_client_token")
        for column in NEW_COLUMNS:
            conn.execute(f"ALTER TABLE support_tickets DROP COLUMN {column}")
        conn.execute("DROP TABLE report_context")
        conn.execute("DROP TABLE support_ticket_numbers")
        conn.commit()
    finally:
        conn.close()


def _old_conversation(user_id, created_at, category, admin_seen_at=None):
    """A row as Release 1 wrote it."""
    ticket_id = str(uuid.uuid4())
    _sql("INSERT INTO support_tickets (id, user_id, subject, category, created_at, updated_at, admin_seen_at)"
         " VALUES (?, ?, ?, ?, ?, ?, ?)",
         (ticket_id, user_id, f"About {category}", category, created_at, created_at, admin_seen_at))
    return ticket_id


def _support_tables():
    """Everything the migration owns, as it stands."""
    conn = get_connection()
    try:
        return {
            "conversations": [tuple(r) for r in conn.execute("SELECT * FROM support_tickets ORDER BY id")],
            "numbers": [r[0] for r in conn.execute("SELECT no FROM support_ticket_numbers ORDER BY no")],
            "last_number": conn.execute(
                "SELECT seq FROM sqlite_sequence WHERE name = 'support_ticket_numbers'").fetchone()[0],
            "context_rows": conn.execute("SELECT COUNT(*) FROM report_context").fetchone()[0],
            "schema": [tuple(r) for r in conn.execute(
                "SELECT type, name, sql FROM sqlite_master WHERE tbl_name IN"
                " ('support_tickets', 'report_context', 'support_ticket_numbers') ORDER BY type, name")],
        }
    finally:
        conn.close()


def test_migration_backfills_numbers_oldest_first_and_twice_is_a_no_op(db):
    member = create_user("m@local.dev", "pw12345", display_name="Pat Member")["id"]
    _back_to_release_one()
    conn = get_connection()
    try:
        assert not set(NEW_COLUMNS) & {r[1] for r in conn.execute("PRAGMA table_info(support_tickets)")}
    finally:
        conn.close()
    # Written in an order that is NOT their age, two of them in the same second.
    ids = {
        "third": _old_conversation(member, "2026-12-03 10:00:00", "question"),
        "first": _old_conversation(member, "2026-12-01 10:00:00", "bug", admin_seen_at="2026-12-01 12:00:00"),
        "fifth": _old_conversation(member, "2026-12-04 10:00:00", "account"),
        "second": _old_conversation(member, "2026-12-02 10:00:00", "feature"),
        "second, a moment later": _old_conversation(member, "2026-12-02 10:00:00", "general"),
        "sixth": _old_conversation(member, "2026-12-05 10:00:00", "no-such-category"),
    }

    auth_db.init_db()

    got = {name: _row(ticket_id) for name, ticket_id in ids.items()}
    assert {name: row["public_no"] for name, row in got.items()} == {
        "first": 1001, "second": 1002, "second, a moment later": 1003, "third": 1004, "fifth": 1005, "sixth": 1006}
    assert {name: row["kind"] for name, row in got.items()} == {
        "first": "problem", "second": "idea", "second, a moment later": "message", "third": "question",
        "fifth": "message", "sixth": "message"}
    # ⛔ "Seen" is not copied from admin_seen_at: before this release the smoke-test robot stamped that too.
    assert {name: row["seen_at"] for name, row in got.items()} == dict.fromkeys(ids)
    assert got["first"]["admin_seen_at"] == "2026-12-01 12:00:00"   # the old stamp itself is left as it was
    assert all((row["outcome"], row["outcome_reason"], row["client_token"]) == (None, None, None)
               for row in got.values())
    once = _support_tables()
    assert once["numbers"] == list(range(1000, 1007)) and once["last_number"] == 1006
    assert once["context_rows"] == 0
    assert {name for kind, name, sql in once["schema"] if kind == "index"} >= {
        "idx_tickets_public_no", "idx_tickets_client_token"}

    # Twice is a no-op, and so is three times: not a row, a number or an index is different.
    auth_db.init_db()
    assert _support_tables() == once
    conn = get_connection()
    try:
        auth_db._migrate_support(conn)
    finally:
        conn.close()
    assert _support_tables() == once

    # The next conversation takes the next number, and no number can be held twice.
    assert create_ticket(member, "A new one", "Some words", "bug")["public_no"] == 1007
    with pytest.raises(sqlite3.IntegrityError):
        _sql("UPDATE support_tickets SET public_no = 1001 WHERE id = ?", (ids["sixth"],))

    # A row an older process wrote after the migration ran (no number, no kind) is numbered by the next start,
    # with the NEXT number, however old it says it is: nobody else's number moves.
    late = _old_conversation(member, "2026-11-01 10:00:00", "feature")
    assert (_row(late)["public_no"], _row(late)["kind"]) == (None, None)
    auth_db.init_db()
    assert (_row(late)["public_no"], _row(late)["kind"]) == (1008, "idea")
    assert {name: _row(ticket_id)["public_no"] for name, ticket_id in ids.items()} == {
        name: row["public_no"] for name, row in got.items()}


def test_a_new_database_starts_its_numbers_once(db):
    for _ in range(2):
        auth_db.init_db()
    tables = _support_tables()
    assert (tables["numbers"], tables["last_number"], tables["conversations"]) == ([1000], 1000, [])
    assert auth_db.TICKET_NUMBER_SEED == 1000


class _Watched:
    """A connection that tells the test what is about to run on it."""

    def __init__(self, conn, before):
        self._conn, self._before = conn, before

    def execute(self, sql, *args):
        self._before(sql)
        return self._conn.execute(sql, *args)

    def __getattr__(self, name):
        return getattr(self._conn, name)


def test_the_migration_takes_the_write_lock_before_it_looks(db):
    # Web and jobs start together. If the second could read "which conversations have no number" while the first
    # was still numbering them, both would number the same rows.
    conn, other = get_connection(), get_connection()
    other.execute("PRAGMA busy_timeout = 0")
    lock = []

    def before(sql):
        if sql.startswith("BEGIN"):
            return
        try:
            other.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError:
            lock.append("held")
        else:
            other.rollback()
            lock.append("free")

    try:
        auth_db._migrate_support_reports(_Watched(conn, before))
    finally:
        conn.close()
        other.close()
    assert len(lock) >= 7 and set(lock) == {"held"}                 # seven statements since "Seen" is not backfilled


def test_a_locked_database_is_tried_again_and_then_given_up_on(db):
    holder, conn = get_connection(), get_connection()
    conn.execute("PRAGMA busy_timeout = 20")                         # get_connection waits 3 seconds; not here
    waits = []
    try:
        holder.execute("BEGIN IMMEDIATE")                            # the other process is in the middle of its start

        def lets_go_on_the_third(seconds):
            waits.append(seconds)
            if len(waits) == 3:
                holder.rollback()

        auth_db._migrate_support_reports(conn, sleep=lets_go_on_the_third)
        assert waits == [1.0, 1.0, 1.0]

        # Never released: five tries, a second apart, then the error. A process must not come up half migrated.
        holder.execute("BEGIN IMMEDIATE")
        waits.clear()
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            auth_db._migrate_support_reports(conn, sleep=waits.append)
        assert waits == [1.0] * 4
        holder.rollback()
    finally:
        holder.close()
        conn.close()


class _Rows:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return self._rows


def test_a_column_the_other_process_added_first_is_not_an_error(db):
    conn = get_connection()

    class Behind(_Watched):
        """This process looked at the table a moment before the other one added the columns."""

        def execute(self, sql, *args):
            cursor = self._conn.execute(sql, *args)
            if sql == "PRAGMA table_info(support_tickets)":
                return _Rows([r for r in cursor.fetchall() if r[1] not in NEW_COLUMNS])
            return cursor

    class Failing(_Watched):
        def execute(self, sql, *args):
            if sql.startswith("ALTER TABLE"):
                raise sqlite3.OperationalError("disk I/O error")
            return Behind.execute(self, sql, *args)

    try:
        before = _support_tables()
        auth_db._migrate_support(Behind(conn, None))                 # six "duplicate column name", none fatal
        assert _support_tables() == before
        with pytest.raises(sqlite3.OperationalError, match="disk I/O error"):
            auth_db._migrate_support(Failing(conn, None))            # any other failure still stops the start
    finally:
        conn.close()


def test_two_starts_at_the_same_moment_number_every_conversation_once(db):
    member = create_user("m@local.dev", "pw12345")["id"]
    _back_to_release_one()
    for n in range(40):
        _old_conversation(member, f"2026-12-01 10:{n:02d}:00", "bug")
    gate, errors = threading.Barrier(2), []

    def start():
        conn = get_connection()
        try:
            gate.wait(timeout=10)
            auth_db._migrate_support(conn)
        except Exception as e:  # noqa: BLE001 -- the assertion below reports it
            errors.append(repr(e))
        finally:
            conn.close()

    threads = [threading.Thread(target=start) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    assert errors == []
    tables = _support_tables()
    conn = get_connection()
    try:
        numbers = [r[0] for r in conn.execute("SELECT public_no FROM support_tickets ORDER BY created_at")]
    finally:
        conn.close()
    assert numbers == list(range(1001, 1041))                       # each one once, oldest first
    assert tables["last_number"] == 1040                             # and no number was taken and thrown away


# ── Account deletion ─────────────────────────────────────────────────────────

def test_account_deletion_removes_report_context_with_its_ticket(env):
    mine = _send(env.client).json()["id"]
    env.who.as_("other")
    theirs = _send(env.client).json()["id"]
    assert _context_row(mine) and _context_row(theirs)
    # A context row whose conversation is already gone (an older process, a delete that failed half way).
    conn = get_connection()
    try:
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("INSERT INTO report_context (ticket_id, page_path) VALUES ('no-such-conversation', '/charts')")
        conn.commit()
    finally:
        conn.close()

    conn = get_connection()
    try:
        auth_router._cascade_delete_user(conn, env.who.member["id"])
    finally:
        conn.close()

    assert _count("users", "id = ?", (env.who.member["id"],)) == 0
    assert _count("support_tickets", "id = ?", (mine,)) == 0
    assert _count("ticket_messages", "ticket_id = ?", (mine,)) == 0
    assert _context_row(mine) is None                               # what the page knew went with the report
    assert _context_row("no-such-conversation") is None             # and the sweep took the orphan
    # Nobody else's is touched.
    assert _count("support_tickets", "id = ?", (theirs,)) == 1 and _context_row(theirs)["page_path"] == "/charts"
    assert _count("report_context") == 1

    # The key is declared, so a conversation can never be deleted from under its context.
    conn = get_connection()
    try:
        keys = [(k[2], k[3], k[4], k[6]) for k in conn.execute("PRAGMA foreign_key_list(report_context)")]
    finally:
        conn.close()
    assert keys == [("support_tickets", "ticket_id", "id", "CASCADE")]
    _sql("DELETE FROM support_tickets WHERE id = ?", (theirs,))
    assert _context_row(theirs) is None and _count("ticket_messages", "ticket_id = ?", (theirs,)) == 0


# ── What the team is told ────────────────────────────────────────────────────

def test_notice_and_digest_carry_the_number_and_no_address(env):
    report = _send(env.client, "The chart froze at the open\nTwice today.").json()
    _send(env.client, "Add a weekly view", kind="idea", n=1)
    _send(env.client, "Where are the chart colours", kind="question", n=2)
    env.client.post("/api/auth/tickets", json={"subject": "Billing date", "message": "Please move it",
                                               "category": "billing"})
    assert [p["description"] for p in env.pings] == [
        "**Pat** reported a problem: R-1001 · The chart froze at the open",
        "**Pat** shared an idea: R-1002 · Add a weekly view",
        "**Pat** asked a question: R-1003 · Where are the chart colours",
        "**Pat** submitted: R-1004 · Billing date",
    ]
    # A member's reply says which one it is on.
    _act(env, report["id"], "member", "say", {"message": "It happened again"})
    assert env.pings[-1]["description"] == "**Pat** replied to: R-1001 · The chart froze at the open"

    # The owner's digest: every line leads with the number the member was given.
    now = datetime.now(timezone.utc)
    items = support_digest.waiting_items(now)
    assert {i["no"]: i["subject"] for i in items} == {
        1001: "The chart froze at the open", 1002: "Add a weekly view", 1003: "Where are the chart colours",
        1004: "Billing date"}
    lines = sorted(support_digest._said(i) for i in items)
    assert [line.rsplit(" (", 1)[0] for line in lines] == [
        "R-1001 Pat: The chart froze at the open", "R-1002 Pat: Add a weekly view",
        "R-1003 Pat: Where are the chart colours", "R-1004 Pat: Billing date"]
    digest = support_digest.digest_embed(support_digest.build_digest(now), "https://dash.test")
    assert "R-1001 Pat: The chart froze at the open" in digest["description"]
    # The phone is told the number, the first name and the wait, and not one word the member typed.
    oldest = support_digest._conversations(items)[0]
    assert support_digest.push_body(items) == f"R-{oldest['no']} Pat, under 1 hour, and 3 more"
    # Feedback has no number and is written without one.
    feedback = support_digest._item("f1", support_digest.FEEDBACK, "Sam Other", "Love the heat map", None, now)
    assert feedback["no"] is None and support_digest._said(feedback).startswith("Sam, feedback: Love the heat map (")

    # Nothing that leaves the building carries an address.
    everything = json.dumps([env.pings, digest, support_digest.push_body(items)], ensure_ascii=False)
    assert "local.dev" not in everything and not re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", everything)

    # A conversation with no number is announced as it always was.
    assert support_notices.new_ticket_embed("Pat Member", "Chart froze", "bug", "t1", "https://dash.test")[
        "description"] == "**Pat** submitted: Chart froze"
    assert support_notices.reply_embed("Pat Member", "Chart froze", "bug", "t1", "https://dash.test")[
        "description"] == "**Pat** replied to: Chart froze"
    assert support_notices.number_tag(1042) == "R-1042"
    for not_a_number in (None, 0, -5, True, "1042", 10.5):
        assert support_notices.number_tag(not_a_number) == ""


# ═════════════════════════════════════════════════════════════════════════════
# The fix round of 2026-12-23
# ═════════════════════════════════════════════════════════════════════════════

# ── A start that could not migrate ───────────────────────────────────────────

def _locked(*_args, **_kwargs):
    raise sqlite3.OperationalError("database is locked")


def _errors(caplog):
    return [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR and r.name == auth_db.__name__]


def _as_a_failed_start_left_it(monkeypatch):
    """Release 1's tables, and a process that knows its support tables are not there."""
    _back_to_release_one()
    monkeypatch.setattr(auth_db, "_SUPPORT_READY_FOR", None)
    monkeypatch.setattr(auth_db, "_support_heal_failed", None)
    monkeypatch.setattr(auth_db, "_STARTUP_BUDGET_S", 10 ** 6)      # a slow test machine is not what is tested


def test_start_up_tries_again_and_logs_what_failed(db, monkeypatch, caplog):
    _as_a_failed_start_left_it(monkeypatch)
    real, tries, waits = auth_db._migrate_support_reports, [], []

    def locked_twice(conn, *args):
        tries.append(1)
        if len(tries) <= 2:
            _locked()
        return real(conn, *args)

    monkeypatch.setattr(auth_db, "_migrate_support_reports", locked_twice)
    with caplog.at_level(logging.ERROR, logger=auth_db.__name__):
        started = auth_db.init_db_at_startup(sleep=waits.append)

    assert (started, len(tries), waits) == (True, 3, [1.0, 2.0])     # the third try worked, a second then two apart
    said = _errors(caplog)
    assert [("try %d of 3" % n) in line for n, line in enumerate(said, 1)] == [True, True]
    assert all("OperationalError: database is locked (in _migrate_support)" in line for line in said), said
    assert (auth_db.support_ready(), _support_tables()["numbers"]) == (True, [1000])


def test_a_start_that_never_migrates_gives_up_without_raising_and_says_so(db, monkeypatch, caplog):
    _as_a_failed_start_left_it(monkeypatch)
    monkeypatch.setattr(auth_db, "_migrate_support_reports", _locked)
    waits = []
    with caplog.at_level(logging.ERROR, logger=auth_db.__name__):
        started = auth_db.init_db_at_startup(sleep=waits.append)    # it returns: the rest of the app comes up

    assert (started, waits, auth_db.support_ready()) == (False, [1.0, 2.0], False)
    said = _errors(caplog)
    assert (len(said), "Giving up for this start" in said[-1], "answers 503" in said[-1]) == (3, True, True), said

    # It must not hold the boot: once the budget is spent there is no further try, and no wait.
    monkeypatch.setattr(auth_db, "_STARTUP_BUDGET_S", 0)
    caplog.clear()
    with caplog.at_level(logging.ERROR, logger=auth_db.__name__):
        assert (auth_db.init_db_at_startup(sleep=waits.append), waits, len(_errors(caplog))) == (False, [1.0, 2.0], 1)


def test_main_starts_the_database_that_way_and_answers_not_ready_with_a_503():
    import api.main as main

    # By NAME, not by identity: a test file that ran earlier in the process may have run api/routers/auth.py or
    # auth_db again (importlib.reload), which makes new function and class objects under the same names while the
    # app keeps the ones it was built with. The same function and the same class are what this pins.
    def named(obj):
        return (obj.__module__, obj.__qualname__)

    assert named(main._init_auth_db) == (auth_db.__name__, "init_db_at_startup")     # what the lifespan calls
    handlers = {named(cls): fn for cls, fn in app.exception_handlers.items() if isinstance(cls, type)}
    assert named(handlers[(auth_db.__name__, "SupportNotReady")]) == (auth_router.__name__, "support_not_ready_response")


def test_the_first_report_after_a_failed_start_migrates_and_is_stored(env, monkeypatch, caplog):
    _as_a_failed_start_left_it(monkeypatch)
    real = auth_db._migrate_support_reports
    monkeypatch.setattr(auth_db, "_migrate_support_reports", _locked)
    assert auth_db.init_db_at_startup(sleep=lambda s: None) is False
    monkeypatch.setattr(auth_db, "_migrate_support_reports", real)                 # the other process let go

    with caplog.at_level(logging.WARNING, logger=auth_db.__name__):
        healed = _send(env.client)

    assert (healed.status_code, healed.json()["public_no"], healed.json()["created"]) == (200, 1001, True)
    assert (auth_db.support_ready(), _row(healed.json()["id"])["kind"]) == (True, "problem")
    assert any("migrated by a request" in r.getMessage() for r in caplog.records)
    # Ready: the next one does not look at the database to find that out.
    opened = []
    real_connection = auth_db.get_connection
    monkeypatch.setattr(auth_db, "get_connection", lambda: opened.append(1) or real_connection())
    auth_db.ensure_support_ready()
    assert opened == []


def test_while_it_still_cannot_migrate_every_write_answers_503_in_words_and_stores_nothing(env, monkeypatch, caplog):
    me = env.who.member["id"]
    old = create_ticket(me, "From before", "An older conversation", "bug")["id"]
    _as_a_failed_start_left_it(monkeypatch)
    tries = []
    monkeypatch.setattr(auth_db, "_migrate_support_reports", lambda *a, **k: tries.append(1) or _locked())
    monkeypatch.setattr(auth_db, "_SUPPORT_HEAL_GAP_S", 0)                         # every request may try
    client = TestClient(app, raise_server_exceptions=False)                       # a 500 would be an answer here

    with caplog.at_level(logging.ERROR, logger=auth_db.__name__):
        report = _send(client)
        form = client.post("/api/auth/tickets", json={"subject": "Chart froze", "message": "It froze"})
        env.who.as_("admin")
        outcome = client.post(f"/api/auth/admin/tickets/{old}/status", json={"status": "resolved", "outcome": "fixed"})
        seen = client.get(f"/api/auth/admin/tickets/{old}")
    answers = {"a report": report, "a conversation": form, "an outcome": outcome, "the first seen": seen}

    assert {name: (r.status_code, r.json()) for name, r in answers.items()} == dict.fromkeys(answers, (503, NOT_SAVED))
    assert (_count("support_tickets"), len(tries), auth_db.support_ready()) == (1, 4, False)
    assert all("support tables are NOT ready" in line and "database is locked" in line for line in _errors(caplog))
    assert len(_errors(caplog)) == 4 and all("Traceback" not in r.text for r in answers.values())

    # After a failed try the next requests are refused WITHOUT trying, for five seconds: a stuck database is not
    # also queued on by every request.
    monkeypatch.setattr(auth_db, "_SUPPORT_HEAL_GAP_S", 5.0)
    env.who.as_("member")
    quick = [_send(client, n=n) for n in range(3)]
    assert ([(r.status_code, r.json()) for r in quick], len(tries)) == ([(503, NOT_SAVED)] * 3, 4)


def test_a_locked_database_is_tried_again_while_the_columns_are_added(db):
    # Start-up used to give up here at the first "database is locked": only the backfill was tried again.
    _back_to_release_one()
    conn, waits, tries = get_connection(), [], []

    class LockedTwice(_Watched):
        def execute(self, sql, *args):
            if sql.startswith("ALTER TABLE support_tickets ADD COLUMN public_no"):
                tries.append(sql)
                if len(tries) <= 2:
                    _locked()
            return self._conn.execute(sql, *args)

    class AlwaysLocked(_Watched):
        def execute(self, sql, *args):
            if sql.startswith("ALTER TABLE"):
                tries.append(sql)
                _locked()
            return self._conn.execute(sql, *args)

    try:
        auth_db._migrate_support(LockedTwice(conn, None), sleep=waits.append)
        columns = {r[1] for r in conn.execute("PRAGMA table_info(support_tickets)")}
        assert (waits, len(tries), set(NEW_COLUMNS) <= columns) == ([1.0, 1.0], 3, True)

        # Never released: five tries a second apart, then the error (start-up logs it and tries the whole thing again).
        _back_to_release_one()
        waits.clear(), tries.clear()
        with pytest.raises(sqlite3.OperationalError, match="locked"):
            auth_db._migrate_support(AlwaysLocked(conn, None), sleep=waits.append)
        assert (waits, len(tries)) == ([1.0] * 4, 5)
    finally:
        conn.close()


def test_an_old_conversation_reads_sent_or_we_replied_and_never_seen_from_a_robot(env):
    me, team = env.who.member["id"], env.who.admin["id"]
    _back_to_release_one()
    # Both were "opened by an admin" before this release. For the first that was only the smoke-test robot.
    robot = _old_conversation(me, "2026-12-01 10:00:00", "bug", admin_seen_at="2026-12-01 12:00:00")
    answered = _old_conversation(me, "2026-12-02 10:00:00", "bug", admin_seen_at="2026-12-02 12:00:00")
    for ticket, sender, role, at in ((robot, me, "user", "2026-12-01 10:00:00"),
                                     (answered, me, "user", "2026-12-02 10:00:00"),
                                     (answered, team, "admin", "2026-12-02 11:00:00")):
        _sql("INSERT INTO ticket_messages (id, ticket_id, sender_id, sender_role, message, created_at)"
             " VALUES (?, ?, ?, ?, 'Some words', ?)", (str(uuid.uuid4()), ticket, sender, role, at))

    auth_db.init_db()

    assert (_word(env, robot), _word(env, answered)) == ("Sent", "We replied")


# ── Half of a character pair ─────────────────────────────────────────────────

def _post_raw(client, url, body):
    """A JSON body whose HALF marks are JSON's own escape for a lone surrogate, sent as bytes (a client library
    refuses to encode the str itself). The server's parser makes the lone surrogate of it."""
    raw = json.dumps(body).replace(HALF, chr(92) + "ud800")
    return client.post(url, content=raw.encode("ascii"), headers={"content-type": "application/json"})


def test_half_a_character_pair_in_anything_typed_is_replaced_and_never_a_500(env):
    client = TestClient(app, raise_server_exceptions=False)                       # a 500 would be an answer here
    typed, kept = "froze " + HALF + " again", "froze " + FFFD + " again"

    report = _post_raw(client, "/api/auth/reports", {"kind": "idea", "message": "It " + typed, "token": _token(),
                                                      "context": CONTEXT})
    form = _post_raw(client, "/api/auth/tickets", {"subject": "Chart " + typed, "message": "It " + typed})
    assert (report.status_code, form.status_code) == (200, 200), (report.text, form.text)
    rid, fid = report.json()["id"], form.json()["id"]
    said = _post_raw(client, f"/api/auth/tickets/{rid}/messages", {"message": "Still " + typed})
    env.who.as_("admin")
    note = _post_raw(client, f"/api/auth/admin/tickets/{rid}/reply", {"message": "Note " + typed, "note": True})
    reply = _post_raw(client, f"/api/auth/admin/tickets/{fid}/reply", {"message": "Reply " + typed})
    closed = _post_raw(client, f"/api/auth/admin/tickets/{rid}/reply", {"message": "Why " + typed, "outcome": "planned"})
    saved = _post_raw(client, "/api/auth/admin/support/saved-replies", {"title": "T " + typed, "body": "B " + typed})
    env.who.as_("member")
    rated = _post_raw(client, f"/api/auth/tickets/{rid}/rating", {"rating": 1, "comment": "Bad " + typed})
    feedback = _post_raw(client, "/api/auth/feedback", {"message": "Love it " + typed, "page": "/charts", "kind": "praise"})
    assert [r.status_code for r in (said, note, reply, closed, saved, rated, feedback)] == [200] * 7

    # What was stored is what was typed, with the half replaced.
    assert (_row(rid)["subject"], _row(fid)["subject"], _row(rid)["outcome_reason"], _row(rid)["rating_comment"]) == (
        "It " + kept, "Chart " + kept, "Why " + kept, "Bad " + kept)
    assert [m["message"] for m in get_ticket_thread(rid)["messages"]] == [
        "It " + kept, "Still " + kept, "Note " + kept, "Why " + kept]
    # What left the building could be written too: the two reply emails, and every Discord notice.
    assert [e["text"] for e in env.sent] == ["Reply " + kept, "Why " + kept]
    assert json.dumps(env.pings, ensure_ascii=False).encode("utf-8")
    # ...and every page that reads it back gets an answer.
    reads = [client.get("/api/auth/tickets"), client.get(f"/api/auth/tickets/{rid}"), client.get(f"/api/auth/tickets/{fid}")]
    env.who.as_("admin")
    reads += [client.get("/api/auth/admin/tickets"), client.get(f"/api/auth/admin/tickets/{rid}"),
              client.get("/api/auth/admin/support/saved-replies")]
    assert [r.status_code for r in reads] == [200] * 6
    assert reads[1].json()["messages"][0]["message"] == "It " + kept


def _tried(call, *args, **kwargs):
    try:
        return call(*args, **kwargs)
    except Exception as e:  # noqa: BLE001 -- the assertion reports it
        return type(e).__name__


def test_the_store_cleans_what_it_is_given_whoever_the_caller_is(db):
    # The routes clean as they read a request. A caller that is not a route (a job, the feedback reply, the
    # deletion request) reaches the same tables through these functions.
    me = create_user("m@local.dev", "pw12345")["id"]
    bad, good = "a" + chr(0xD800) + "b", "a" + FFFD + "b"

    made = _tried(create_ticket, me, "S " + bad, "M " + bad, "feature", context={"board": bad})
    assert isinstance(made, dict) and made["subject"] == "S " + good, made
    said = _tried(auth_service.add_ticket_message, made["id"], me, "R " + bad)
    closed = _tried(auth_service.update_ticket_status, made["id"], "resolved", outcome="planned", outcome_reason="W " + bad)
    rated = _tried(auth_service.rate_ticket, made["id"], 1, "C " + bad)
    saved = _tried(auth_service.create_saved_reply, "T " + bad, "B " + bad, me)
    assert (said, closed, rated, saved) == (
        {"id": said["id"], "message": "R " + good, "sender_role": "user"}, {"ok": True}, {"ok": True, "rating": 1},
        {"id": saved["id"], "title": "T " + good, "body": "B " + good})
    row = _row(made["id"])
    assert (row["subject"], row["outcome_reason"], row["rating_comment"]) == ("S " + good, "W " + good, "C " + good)
    assert [m["message"] for m in get_ticket_thread(made["id"])["messages"]] == ["M " + good, "R " + good]
    assert support_notices.clean_typed(None) == "" and support_notices.clean_typed("plain") == "plain"


# ── What a member's own JSON carries ─────────────────────────────────────────

def test_a_members_own_json_is_a_whitelist_and_carries_no_admins_address(env):
    report = _send(env.client).json()["id"]
    _sql("UPDATE users SET display_name = 'Sam Support' WHERE id = ?", (env.who.admin["id"],))
    _act(env, report, "team", "reply", {"message": "Which browser?"})
    _act(env, report, "team", "reply", {"message": "Looks like Safari only", "note": True})

    listed, thread = env.client.get("/api/auth/tickets"), env.client.get(f"/api/auth/tickets/{report}")
    assert "local.dev" not in listed.text + thread.text                            # nobody's address, theirs included
    assert (set(listed.json()[0]), set(thread.json()), set(thread.json()["ticket"])) == (
        LIST_KEYS, {"ticket", "messages"}, THREAD_KEYS)
    messages = thread.json()["messages"]
    assert [set(m) for m in messages] == [MESSAGE_KEYS, MESSAGE_KEYS]              # the note is not the member's
    assert [(m["sender_role"], m["display_name"]) for m in messages] == [("user", None), ("admin", "Sam Support")]

    # Some people type their address as their name: it is not shown either.
    _sql("UPDATE users SET display_name = 'admin@local.dev' WHERE id = ?", (env.who.admin["id"],))
    again = env.client.get(f"/api/auth/tickets/{report}")
    assert (again.json()["messages"][1]["display_name"], "local.dev" in again.text) == (None, False)
    # The team's own view is not cut: it reads who the member is.
    env.who.as_("admin")
    assert env.client.get(f"/api/auth/admin/tickets/{report}").json()["ticket"]["email"] == "m@local.dev"


# ── A subject made from words ────────────────────────────────────────────────

def test_a_subject_made_from_words_is_cut_at_a_space_and_marked():
    cut = support_notices.subject_from_words
    sentence = ("The chart on the screener froze when I clicked the third column header and then nothing came back"
                " at all")
    assert cut(sentence) == "The chart on the screener froze when I clicked the third column header and then" + ELLIPSIS
    assert (len(cut(sentence)), cut("x" * 200)) == (80, "x" * 79 + ELLIPSIS)     # one very long word: a hard cut
    assert cut("  Chart   froze\tat the open \nA second line") == "Chart froze at the open"   # a short line, unmarked
    assert [cut("y" * n) for n in (79, 80, 81)] == ["y" * 79, "y" * 80, "y" * 79 + ELLIPSIS]
    # A space is gone back to only within the last 30 characters; further back than that, the cut is hard.
    assert cut("word " * 11 + "y" * 60) == ("word " * 11).strip() + ELLIPSIS
    assert cut("word " * 9 + "y" * 60) == "word " * 9 + "y" * 34 + ELLIPSIS
    assert (cut(""), cut(None), cut("a" * 100, 60), cut("Wait, what happened here", 9)) == (
        "", "", "a" * 59 + ELLIPSIS, "Wait" + ELLIPSIS)


def test_every_subject_made_from_words_goes_through_the_one_helper(env):
    line = "The screener froze when I sorted by relative volume and it never came back for me today"
    report = _send(env.client, line + "\nIt was fine yesterday.").json()
    assert _row(report["id"])["subject"] == "The screener froze when I sorted by relative volume and it never came back for" + ELLIPSIS
    # The team's reply to feedback opens a conversation whose subject is the member's first words.
    fb = auth_service.submit_feedback(env.who.member["id"], "m@local.dev", "/screener", line + "\nMore.", kind="bug")
    env.who.as_("admin")
    replied = env.client.post(f"/api/auth/admin/feedback/{fb['id']}/reply", json={"message": "Thanks, looking."})
    assert (replied.status_code, _row(replied.json()["ticket_id"])["subject"]) == (
        200, "Your feedback: The screener froze when I sorted by relative volume and it" + ELLIPSIS)


# ── The Support form's "Include diagnostic info" ─────────────────────────────

def test_the_support_form_stores_what_the_server_knows_only_beside_a_context(env):
    ua = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"

    def form(**extra):
        return env.client.post("/api/auth/tickets", headers={"user-agent": ua}, json={
            "subject": "Chart froze", "message": "It froze at the open", "category": "bug", **extra}).json()["id"]

    ticked, unticked, null = form(context=CONTEXT), form(), form(context=None)
    assert json.loads(_context_row(ticked)["server_json"]) == {
        "errors_24h": 0, "plan": "free", "client": client_errors.client_of_user_agent(ua), "ua": ua}
    # Unticked: no browser, no plan, no client type and no error count. Nothing at all is stored beside it.
    assert (_context_row(unticked), _context_row(null), _count("report_context")) == (None, None, 1)


# ── The team's side ──────────────────────────────────────────────────────────

def test_the_activity_log_names_a_reply_by_its_number_never_by_the_members_words(env):
    report = _send(env.client, "My broker login stopped working after the update").json()["id"]
    unnumbered = create_ticket(env.who.member["id"], "Words in a typed subject", "Some words", "bug")["id"]
    _sql("UPDATE support_tickets SET public_no = NULL WHERE id = ?", (unnumbered,))     # a row no migration numbered
    for ticket in (report, unnumbered):
        _act(env, ticket, "team", "reply", {"message": "Which browser?"})

    conn = get_connection()
    try:
        replies = [r[0] for r in conn.execute(
            "SELECT details FROM activity_log WHERE action = 'ticket_replied' ORDER BY rowid")]
        everything = " | ".join(str(r[0]) for r in conn.execute("SELECT details FROM activity_log"))
    finally:
        conn.close()
    assert ("broker login" in everything, "typed subject" in everything) == (False, False)
    assert replies == ["R-1001", unnumbered]


def test_the_team_finds_a_conversation_by_its_number_however_old(env):
    me = env.who.member["id"]
    first = create_ticket(me, "The oldest one", "Some words", "bug")
    _sql("UPDATE support_tickets SET updated_at = '2026-01-01 09:00:00', status = 'resolved' WHERE id = ?", (first["id"],))
    for n in range(201):
        create_ticket(me, f"Newer {n}", "Some words", "bug")

    env.who.as_("admin")
    newest = env.client.get("/api/auth/admin/tickets?limit=200").json()
    found = env.client.get("/api/auth/admin/tickets?no=1001")
    assert (len(newest), first["id"] in {t["id"] for t in newest}) == (200, False)   # the list has dropped it
    assert [(t["id"], t["public_no"], t["subject"]) for t in found.json()] == [(first["id"], 1001, "The oldest one")]
    assert set(found.json()[0]) == set(newest[0])                                    # the list's own row shape
    # Whatever status the inbox is filtered to, a number finds its conversation; a number nobody has finds nothing.
    assert [len(env.client.get(f"/api/auth/admin/tickets?no={no}").json())
            for no in ("1001&status=open", "1202", "1203", "0", "-1", str(10 ** 30))] == [1, 1, 0, 0, 0, 0]

    # A member's account is refused exactly as it is on the list.
    env.who.as_("member")
    refused = [env.client.get("/api/auth/admin/tickets"), env.client.get("/api/auth/admin/tickets?no=1001")]
    assert [(r.status_code, r.json()) for r in refused] == [(403, {"detail": "Admin access required"})] * 2


def test_the_drawer_lists_a_members_other_conversations_with_their_numbers(env):
    one = _send(env.client, "The chart froze", n=1).json()
    two = _send(env.client, "Add a weekly view", kind="idea", n=2).json()
    env.who.as_("admin")
    others = env.client.get(f"/api/auth/admin/tickets/{one['id']}").json()["member"]["other_tickets"]
    assert [(o["id"], o["public_no"], o["subject"]) for o in others] == [(two["id"], 1002, "Add a weekly view")]


# ── Stored paths ─────────────────────────────────────────────────────────────

def test_a_failed_request_is_stored_as_its_route_template(env):
    # ⚰️ A path segment that looks like a lowercase word used to be kept, so the alias a member had named "mom"
    # was stored whole in a report about something else.
    context = {
        "page": {"path": "/terminal", "name": "Terminal"},
        "trail": [{"path": "/charts/NVDA/compare", "at": 1766500000}],
        "failed": [
            {"path": "/api/terminal/aliases/mom", "status": 500},
            {"path": "/api/auth/admin/tickets/12/reply?draft=1#box", "status": 403},
            {"path": "/api/nothing/here/42/deeper", "status": 404},           # no route of ours answers it
            {"path": "/api/nothing", "status": 404},
        ],
    }
    row = _context_row(_send(env.client, context=context).json()["id"])
    stored = json.loads(row["client_json"])

    assert [word in row["client_json"] for word in ("mom", "12", "here", "42", "deeper", "draft")] == [False] * 6
    assert [f["path"] for f in stored["failed"]] == [
        "/api/terminal/aliases/{name}", "/api/auth/admin/tickets/{ticket_id}/reply", "/api/nothing/:id", "/api/nothing"]
    assert [t["path"] for t in stored["trail"]] == ["/charts/:id/compare"]      # a page's path keeps its own rule


def test_the_cleaner_asks_the_callers_resolver_and_survives_a_bad_one():
    stored_as, asked = report_context.failed_path, []

    def route_of(path):
        asked.append(path)
        return "/api/things/{thing_id}" if path.startswith("/api/things/") else None

    def broken(path):
        raise RuntimeError("the routes cannot be read")

    assert [stored_as("/api/things/mine?x=1#y", route_of), stored_as("/api/else/one/two", route_of)] == [
        "/api/things/{thing_id}", "/api/else/:id"]
    assert asked == ["/api/things/mine", "/api/else/one/two"]                  # the query and fragment never reach it
    # No resolver, one that raises, one that answers nonsense: stored the way a path no route answers is.
    assert [stored_as("/api/things/mine/deep", r) for r in (None, broken, lambda p: 5, lambda p: "things")] == [
        "/api/things/:id"] * 4
    assert [stored_as(v, route_of) for v in (None, 5, "", "api/things/mine", ["/a"])] == [""] * 5
    # A caller with no app at all (the service, a job) stores no path whole either.
    cleaned = report_context.clean_context({"failed": [{"path": "/api/terminal/aliases/mom", "status": 500}]})
    assert cleaned == {"v": 1, "failed": [{"path": "/api/terminal/:id", "status": 500}]}


# ── Release 5: the hand-off to the developers is the team's alone ────────────

def test_a_member_never_reads_where_the_hand_off_stands(env):
    from api.services import support_handoff
    report = _send(env.client).json()
    env.who.as_("admin")
    sent = env.client.post(f"/api/auth/admin/tickets/{report['id']}/handoff", json={"note": "DEVNOTE the 30 minute chart"})
    assert sent.status_code == 200 and sent.json()["handoff"]["state"] == "queued"
    support_handoff.mark_picked(report["public_no"], "session one")
    support_handoff.mark_fixed(report["public_no"], 6301, "aa11bb22cc")
    support_handoff.mark_live(report["public_no"], "aa11bb22cc", None, "served")
    stored = _context_row(report["id"])["handoff_json"]
    assert "DEVNOTE" in stored and json.loads(stored)["state"] == "live"           # control: it is all stored

    env.who.as_("member")
    listed, thread = env.client.get("/api/auth/tickets"), env.client.get(f"/api/auth/tickets/{report['id']}")
    assert (set(listed.json()[0]), set(thread.json()), set(thread.json()["ticket"])) == (
        LIST_KEYS, {"ticket", "messages"}, THREAD_KEYS)                            # the same keys as before, and no other
    assert [set(m) for m in thread.json()["messages"]] == [MESSAGE_KEYS]
    for answer in (listed, thread):
        for theirs in ("handoff", "DEVNOTE", "developers", "aa11bb22cc", "session one", "queued", "merged"):
            assert theirs not in answer.text, theirs
    # The one thing they can see: the report is being looked into. Marking the fix live told them nothing.
    assert listed.json()[0]["status_word"] == "Looking into it"
    assert env.sent == [] and listed.json()[0]["unread"] in (0, False)
    # The owner's two routes are not theirs.
    assert env.client.post(f"/api/auth/admin/tickets/{report['id']}/handoff", json={}).status_code == 403
    assert env.client.delete(f"/api/auth/admin/tickets/{report['id']}/handoff").status_code == 403
    assert json.loads(_context_row(report["id"])["handoff_json"])["state"] == "live"


def test_the_support_form_queues_nothing_for_the_developers(env):
    # An admin's problem or idea from the report panel goes to the developers as it is filed. The Support form
    # is for questions: nothing it sends is queued, whoever sends it.
    env.who.as_("admin")
    form = env.client.post("/api/auth/tickets", json={"subject": "Chart froze", "message": "It froze at the open",
                                                      "category": "bug", "context": CONTEXT})
    assert form.status_code == 200
    assert _context_row(form.json()["id"])["handoff_json"] is None
    panel = _send(env.client, message="The digest posts twice on Mondays", n=1).json()
    queued = json.loads(_context_row(panel["id"])["handoff_json"])                 # control: the panel's is queued
    assert (queued["state"], queued["self"], queued["queued_by"]) == ("queued", True, env.who.admin["id"])
    assert panel["status_word"] == "Sent" and panel["created"] is True             # the answer is any member's

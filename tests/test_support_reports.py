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

Every address here is made up (the m@local.dev style); no real name, address or token.
"""

import json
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
MEMBER_FIELDS = {"public_no", "kind", "status_word", "status_note"}

# What the report panel sends (the spec's D4 example).
CONTEXT = {
    "v": 1, "page": {"path": "/charts", "name": "Charts"},
    "symbol": "NVDA", "timeframe": "1D", "indicators": ["EMA 9", "EMA 21"], "board": "My board",
    "screen": {"w": 1920, "h": 1080, "dpr": 1.25, "touch": False}, "build": "assets/index-4f2a91c8.js",
    "trail": [{"path": "/screener", "at": 1766500000}],
    "failed": [{"path": "/api/bars/:id", "status": 500, "at": 1766500000}], "crash": False,
}
CLEANED = {k: v for k, v in CONTEXT.items() if k != "crash"}      # a false "crash" says nothing and is left out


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
    """The report door is limited by address, and every TestClient request comes from one."""
    from api.limiter import limiter
    limiter.reset()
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
    assert set(body) == {"id", "public_no", "kind", "status_word", "created"}
    assert (body["public_no"], body["kind"], body["status_word"], body["created"]) == (1001, "problem", "Sent", True)

    row = _row(body["id"])
    assert (row["user_id"], row["public_no"], row["kind"], row["category"], row["status"]) == (
        env.who.member["id"], 1001, "problem", "bug", "open")
    assert row["subject"] == "The chart froze at the open"         # the first line, on one line
    assert row["client_token"] == _token(0)
    thread = get_ticket_thread(body["id"])
    assert [m["message"] for m in thread["messages"]] == [typed]   # the words as typed: nothing fenced on

    ctx = _context_row(body["id"])
    assert (ctx["page_path"], ctx["page_name"], ctx["symbol"], ctx["timeframe"], ctx["build_id"], ctx["schema_v"]) == (
        "/charts", "Charts", "NVDA", "1D", "assets/index-4f2a91c8.js", 1)
    assert json.loads(ctx["client_json"]) == CLEANED

    # The other two kinds, and how each is filed.
    idea = _send(env.client, "Add a weekly view to the screener", kind="idea", n=1).json()
    question = _send(env.client, "Where do I change the chart colours?", kind="question", n=2).json()
    assert (idea["public_no"], idea["kind"], _row(idea["id"])["category"]) == (1002, "idea", "feature")
    assert (question["public_no"], question["kind"], _row(question["id"])["category"]) == (1003, "question", "question")

    # A subject is never longer than 80 characters.
    long_line = _send(env.client, "word " * 40, n=3).json()
    assert _row(long_line["id"])["subject"] == ("word " * 40).strip()[:80]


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
    again = _send(env.client, "The chart froze at the open (sent again)", kind="idea")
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


def test_two_sends_of_one_draft_at_the_same_moment_make_one_report(env, monkeypatch):
    # Both looked before either wrote: the unique index on (member, token) settles it, and the loser's whole
    # write is undone (no second conversation, no orphan message or context, no number used).
    first = create_ticket(env.who.member["id"], "It froze", "It froze", "bug", client_token=_token(), context=CONTEXT)
    real, looks = auth_service._ticket_by_token, []

    def misses_once(conn, user_id, token):
        looks.append(token)
        return None if len(looks) == 1 else real(conn, user_id, token)

    monkeypatch.setattr(auth_service, "_ticket_by_token", misses_once)
    second = create_ticket(env.who.member["id"], "It froze", "It froze", "bug", client_token=_token(), context=CONTEXT)

    assert len(looks) == 2 and second == {**first, "created": False}
    assert _count("support_tickets") == 1 and _count("ticket_messages") == 1 and _count("report_context") == 1
    monkeypatch.setattr(auth_service, "_ticket_by_token", real)
    assert create_ticket(env.who.member["id"], "Next", "x", "bug")["public_no"] == 1002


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


def test_report_is_limited_to_ten_an_hour(env):
    codes = [_send(env.client, n=n).status_code for n in range(10)]
    assert codes == [200] * 10
    assert _send(env.client, n=10).status_code == 429
    assert _send(env.client, n=0).status_code == 429               # a repeat is a request too
    assert _count("support_tickets") == 10 and len(env.pings) == 10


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
    assert [(f["path"], f["status"]) for f in stored["failed"]] == [
        ("/api/bars/:id", 500), ("/api/journal/notes/:id/attachments/:id", 404), ("/api/auth/tickets/:id", 403)]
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
    long_path = "/" + "1/" * 400
    huge = {
        "page": {"path": long_path, "name": "n" * 9000}, "symbol": "NVDA", "board": "b" * 9000,
        "indicators": [chr(0x1F600) * 100] * 50,
        "trail": [{"path": long_path, "at": n} for n in range(60)],
        "failed": [{"path": long_path, "status": 500, "at": n} for n in range(60)],
        "nobody asked for this": "x" * 100_000,
    }
    limiter.reset()
    big = _send(env.client, "It froze, and here is everything", n=52, context=huge)
    assert big.status_code == 200, big.text
    row = _context_row(big.json()["id"])
    stored = json.loads(row["client_json"])
    assert len(row["client_json"].encode("utf-8")) <= report_context.MAX_CLIENT_BYTES == 8192
    assert set(stored) == {"v", "page", "symbol", "board", "indicators", "failed"}      # the trail went first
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
    hear(_send(client, "Report number 0 about the chart, sent twice", n=0))             # the same draft again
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
        assert MEMBER_FIELDS <= set(ticket) and ticket["status_word"] in WORDS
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
    assert json.loads(_context_row(old.json()["id"])["client_json"]) == {}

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
    assert got["first"]["seen_at"] == "2026-12-01 12:00:00"         # the team had read it: the member reads "Seen"
    assert all(row["seen_at"] is None for name, row in got.items() if name != "first")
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
    assert len(lock) >= 8 and set(lock) == {"held"}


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
    assert support_digest.push_body(items).startswith("R-100")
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

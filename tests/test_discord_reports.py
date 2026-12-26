"""
Release 6: Discord /report. A person in one of our servers tells the team about a problem, an idea or a
question, gets one private reply with a report number, and the owner reads it in the Support inbox.

What this file pins:

- the command is in the DEFAULT set and server-only, it opens the right modal for each kind, and opening the
  modal touches no database and makes no call;
- a submit is acknowledged privately at once and the work runs after the acknowledgement; the job stores ONE
  row with a number from the reports' own sequence and writes the private reply through edit_original, with
  every mention off; a repeat of the same interaction stores nothing new;
- the limits (one person 3 an hour and 10 a day, everybody 200 a day) are counted from the table, and the
  courtesy check in memory stops a fourth modal in an hour;
- a report is never a conversation: no ticket, no email, no notice, no push; it has no app account column;
- WHAT A PERSON TYPED GOES NOWHERE BUT THE OWNER'S LIST: not a log line (a failure logs the kind of error and
  never its text), not the shadow renderer, not the digest, not the machine door (the credential can neither
  read a report nor mark one);
- the owner's list and mark, the body they take, and the two accounts they refuse (a member, the smoke account);
- deletion (ruling R6-2): 180 days after a report was marked, 365 days after it was sent in when nobody marked
  it, on the 03:00 New York support clock, and the day each row says it will be deleted is the day it is.

Nothing here reaches Discord or any network: edit_original, the email sender, the admin webhook and the push
are spies. Every name and id is made up; no real name, address or credential.
"""

import inspect
import json
import logging
import sqlite3
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers.auth import get_current_user
from api.services import (auth_db, auth_service, discord_interactions as di, discord_reports as reports,
                          email_service, support_digest)
from api.services.auth_db import get_connection
from api.services.auth_service import create_user
from tests.discord_harness import UT_GUILD, _app_client, _keypair, _post

BASE = "https://dash.test"
ET = ZoneInfo("America/New_York")
T0 = datetime(2026, 12, 21, 15, 0, tzinfo=timezone.utc)          # a Monday, 10:00 in New York
LIST = "/api/auth/admin/discord-reports"
# A sentence nobody else would write: every "it is not in there" below looks for it.
WORDS = "The orange fox chart froze when I pressed the purple button"
NAME = "Pat in the trading room"
# What PUSH_SECRET is set to here: plain words, joined, so nothing in this file reads as a credential.
OPAQUE = "-".join(("door", "words", "for", "the", "discord", "tests"))

LINK = {kind: f"<{BASE}/support?report={kind}>" for kind in ("problem", "idea", "question")}
TOO_MANY = f"You have sent a lot of reports today. Please wait a while, or use the Help menu in the app: {LINK['problem']}"
# The courtesy check counts forms OPENED, so its sentence says "opened" (review finding 2): nothing may have been sent.
OPENED = ("You have opened this a few times in the last hour. Please wait a while, or use the Help menu in the app: "
          f"{LINK['problem']}")
FLOOD = f"We are getting a lot of reports right now. Please use the Help menu in the app: {LINK['problem']}"
NOT_SAVED = f"We couldn't save that. Please try again, or use the Help menu in the app: {LINK['problem']}"
REAL_EDIT = di.edit_original            # the real one, kept before any fixture puts a spy in its place
COLUMNS = ["id", "public_no", "kind", "words", "discord_user_id", "discord_name", "guild_id", "channel_id",
           "interaction_id", "status", "marked_at", "created_at"]


def _receipt(no, kind="problem"):
    return f"Sent. Report {no}. We read every one.\nWant a reply? Report it in the app: {LINK[kind]}"


def _member(uid="4001", nick=NAME):
    return {"nick": nick, "user": {"id": uid, "username": "pat_g", "global_name": "Pat G"}}


def _command(kind=None, uid="4001", **over):
    options = [] if kind is None else [{"name": "kind", "type": 3, "value": kind}]
    return {"type": 2, "id": "9001", "application_id": "123", "token": "tok", "guild_id": UT_GUILD,
            "channel_id": "5001", "member": _member(uid), "data": {"name": "report", "options": options}, **over}


def _submit(words=WORDS, kind="problem", uid="4001", iid="9100", **over):
    return {"type": 5, "id": iid, "application_id": "123", "token": "tok", "guild_id": UT_GUILD,
            "channel_id": "5001", "member": _member(uid),
            "data": {"custom_id": f"uct_report:{kind}", "components": [
                {"type": 1, "components": [{"type": 4, "custom_id": "words", "value": words}]}]}, **over}


def _rows(where="1 = 1", args=()):
    conn = get_connection()
    try:
        return [dict(r) for r in conn.execute(
            f"SELECT {', '.join(COLUMNS)} FROM discord_reports WHERE {where} ORDER BY public_no", args).fetchall()]
    finally:
        conn.close()


def _count(table, where="1 = 1", args=()):
    conn = get_connection()
    try:
        return conn.execute(f"SELECT COUNT(*) FROM {table} WHERE {where}", args).fetchone()[0]
    finally:
        conn.close()


def _sql(statement, args=()):
    conn = get_connection()
    try:
        cur = conn.execute(statement, args)
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def _last_number():
    conn = get_connection()
    try:
        return conn.execute("SELECT MAX(no) FROM support_ticket_numbers").fetchone()[0]
    finally:
        conn.close()


def _put(n, *, uid="4001", at=T0, status="new", marked_at=None, words=WORDS):
    """A stored row written straight to the table, for the limits and the sweep: no number is taken."""
    stamp = lambda t: t.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S") if t else None    # noqa: E731
    _sql("INSERT INTO discord_reports (id, public_no, kind, words, discord_user_id, discord_name, guild_id, channel_id,"
         " interaction_id, status, marked_at, created_at) VALUES (?, ?, 'problem', ?, ?, ?, ?, '5001', ?, ?, ?, ?)",
         (f"row-{n}", 5000 + n, words, uid, NAME, UT_GUILD, f"7{n:05d}", status, stamp(marked_at), stamp(at)))
    return f"row-{n}"


@pytest.fixture(autouse=True)
def fresh_rate_limits():
    from api.limiter import limiter
    from tests._support_limits import fresh
    fresh(limiter)
    yield
    limiter.reset()


@pytest.fixture()
def desk(tmp_path, monkeypatch):
    """A fresh auth.db, and a spy on everything that could leave the building."""
    monkeypatch.setattr(auth_db, "_DB_PATH", str(tmp_path / "auth_test.db"))
    auth_db.init_db()
    monkeypatch.setenv("DASHBOARD_URL", BASE)
    reports.reset_for_tests()
    from api.services import discord_notify, push_fanout
    edits, emails, pings, pushes = [], [], [], []
    monkeypatch.setattr(di, "edit_original", lambda *a, **kw: edits.append((a, kw)) or True)
    monkeypatch.setattr(email_service, "send_email", lambda *a, **kw: emails.append((a, kw)) or True)
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda *a, **kw: pings.append((a, kw)))
    monkeypatch.setattr(push_fanout, "dispatch", lambda *a, **kw: pushes.append((a, kw)) or True)
    yield SimpleNamespace(edits=edits, emails=emails, pings=pings, pushes=pushes)
    reports.reset_for_tests()


@pytest.fixture()
def wire(desk, monkeypatch):
    """The real interactions route, with a signing key of our own."""
    signer, public = _keypair()
    monkeypatch.setenv("DISCORD_CHART_PUBLIC_KEY", public)
    client, router = _app_client()
    desk.post = lambda payload: _post(client, signer, payload)
    desk.router = router
    return desk


class Who:
    def __init__(self, **accounts):
        self.__dict__.update(accounts)
        self.current = accounts["admin"]

    def as_(self, who):
        self.current = getattr(self, who)
        return self


@pytest.fixture()
def office(desk, monkeypatch):
    """The real app, signed in as the owner (an admin), a member or the smoke account."""
    monkeypatch.setenv("PUSH_SECRET", OPAQUE)
    member = create_user("m@local.dev", "pw12345", display_name="Sam Member")
    admin = {**create_user("admin@local.dev", "pw12345", display_name="Owner Person"), "role": "admin"}
    smoke = {**create_user("smoke@local.dev", "pw12345", display_name="Smoke Robot"), "role": "admin"}
    _sql("UPDATE users SET role = 'admin' WHERE id IN (?, ?)", (admin["id"], smoke["id"]))
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    desk.who = Who(member=member, admin=admin, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: desk.who.current
    desk.client = TestClient(app)
    yield desk
    app.dependency_overrides.clear()


# ── The command ──────────────────────────────────────────────────────────────

def test_report_command_is_in_the_default_set_and_server_only():
    names = [c["name"] for c in di.build_commands()]
    assert names[-1] == "report" and names.count("report") == 1
    assert next(c for c in di.build_commands() if c["name"] == "report") == {
        "name": "report", "type": 1, "description": "Tell the team about a problem, an idea or a question",
        "options": [{"type": 3, "name": "kind", "description": "What is it?", "required": False,
                     "choices": [{"name": "Problem", "value": "problem"}, {"name": "Idea", "value": "idea"},
                                 {"name": "Question", "value": "question"}]}],
        "integration_types": [0], "contexts": [0]}
    # discord_reports writes four of discord_interactions' values itself, so it loads without the chart stack.
    assert (reports.COMMAND, reports.KIND_OPTION, reports.EPHEMERAL, reports.NO_MENTIONS) == (
        di.REPORT_COMMAND, di.REPORT_KIND_OPTION, di.EPHEMERAL, di.NO_MENTIONS)
    assert reports.KINDS == tuple(value for value, _ in di.REPORT_KIND_CHOICES) == auth_service.REPORT_KINDS


@pytest.mark.parametrize("kind,opens,title,label,placeholder", [
    ("problem", "problem", "Report a problem", "What happened?", "What you did, what you expected, what you saw."),
    ("idea", "idea", "Share an idea", "What is your idea?", "What would make this better for you?"),
    ("question", "question", "Ask a question", "What is your question?", "Ask it the way you would ask a person."),
    (None, "problem", "Report a problem", "What happened?", "What you did, what you expected, what you saw."),
    ("nonsense", "problem", "Report a problem", "What happened?", "What you did, what you expected, what you saw."),
])
def test_the_command_opens_the_modal_for_each_kind(wire, kind, opens, title, label, placeholder):
    r = wire.post(_command(kind))
    assert r.status_code == 200
    assert r.json() == {"type": 9, "data": {"custom_id": f"uct_report:{opens}", "title": title, "components": [
        {"type": 1, "components": [{"type": 4, "custom_id": "words", "style": 2, "label": label,
                                    "placeholder": placeholder, "min_length": 3, "max_length": 1500,
                                    "required": True}]}]}}
    assert wire.edits == [] and _rows() == []


def test_opening_the_modal_touches_no_database(wire, monkeypatch):
    def no_database(*a, **kw):
        raise AssertionError("opening the modal opened the database")
    monkeypatch.setattr(reports, "get_connection", no_database)
    monkeypatch.setattr(auth_db, "get_connection", no_database)
    monkeypatch.setattr(auth_db, "ensure_support_ready", no_database)
    assert wire.post(_command("idea")).json()["type"] == 9                 # through the route
    monkeypatch.setattr(sqlite3, "connect", no_database)
    assert reports.open_modal(_command("question"))["data"]["custom_id"] == "uct_report:question"
    assert reports.open_modal(_command(uid="4002"))["type"] == 9
    assert wire.edits == []                                                # and it called nothing


def test_the_in_memory_check_stops_a_fourth_modal(wire):
    refusal = {"type": 4, "data": {"content": OPENED, "flags": 64, "allowed_mentions": {"parse": []}}}
    assert [wire.post(_command()).json()["type"] for _ in range(3)] == [9, 9, 9]
    # The fourth in an hour, privately. The person has sent nothing, and the sentence does not say they have.
    assert wire.post(_command()).json() == refusal
    assert wire.post(_command("idea")).json()["data"]["content"] == OPENED.replace(LINK["problem"], LINK["idea"])
    assert wire.post(_command(uid="4002")).json()["type"] == 9             # somebody else is not held back
    assert _rows() == [] and wire.edits == []                              # it is a courtesy: nothing is stored

    reports.reset_for_tests()
    assert [reports.open_modal(_command(), now=t)["type"] for t in (0.0, 10.0, 20.0)] == [9, 9, 9]
    assert reports.open_modal(_command(), now=3599.0) == refusal
    assert reports.open_modal(_command(), now=3600.0)["type"] == 9         # the first one is an hour old
    assert reports.open_modal(_command(), now=3601.0) == refusal
    assert reports.MODAL_OPENS_PER_HOUR == 3


# ── The submit ───────────────────────────────────────────────────────────────

def test_submit_is_acknowledged_privately_before_any_work(wire, monkeypatch):
    ran = []

    def job(*a, **kw):
        ran.append((a, kw, [frame.function for frame in inspect.stack()]))
    monkeypatch.setattr(reports, "run_submit_job", job)
    monkeypatch.setattr(reports, "store", lambda *a, **kw: pytest.fail("the route stored the report itself"))

    r = wire.post(_submit())
    assert (r.status_code, r.json()) == (200, {"type": 5, "data": {"flags": 64}})
    assert [(a, kw) for a, kw, _ in ran] == [(("123", "tok", _submit()), {})]
    # The job was handed to the background: the route's own frame is not under it.
    assert "_dispatch_interaction" not in ran[0][2]
    assert _rows() == [] and wire.edits == []
    # Without a reply token there is nothing to fill in later, so nothing is started.
    r = wire.post(_submit(token=""))
    assert r.json()["data"] == {"content": "Discord did not supply a reply token.", "flags": 64} and len(ran) == 1


def test_the_job_stores_one_row_and_writes_the_private_reply_with_the_number(desk):
    reports.run_submit_job("123", "tok", _submit(), now=T0)
    [row] = _rows()
    assert desk.edits == [(("123", "tok"), {"content": _receipt(row["public_no"])})]
    assert {k: row[k] for k in COLUMNS if k != "id"} == {
        "public_no": row["public_no"], "kind": "problem", "words": WORDS, "discord_user_id": "4001",
        "discord_name": NAME, "guild_id": UT_GUILD, "channel_id": "5001", "interaction_id": "9100",
        "status": "new", "marked_at": None, "created_at": "2026-12-21 15:00:00"}
    assert len(row["id"]) == 36

    reports.run_submit_job("123", "tok", _submit(kind="idea", iid="9101"), now=T0)
    reports.run_submit_job("123", "tok", _submit(kind="question", iid="9102"), now=T0)
    reports.run_submit_job("123", "tok", _submit(kind="nonsense", iid="9103", uid="4002"), now=T0)
    rows = _rows()
    assert [r["kind"] for r in rows] == ["problem", "idea", "question", "problem"]
    assert [kw["content"] for _, kw in desk.edits[1:]] == [
        _receipt(rows[1]["public_no"], "idea"), _receipt(rows[2]["public_no"], "question"),
        _receipt(rows[3]["public_no"], "problem")]


def test_the_whole_way_through_the_route(wire):
    assert wire.post(_submit(kind="idea")).json() == {"type": 5, "data": {"flags": 64}}
    [row] = _rows()                                                        # the background ran the real job
    assert (row["kind"], row["words"], row["discord_user_id"]) == ("idea", WORDS, "4001")
    assert wire.edits == [(("123", "tok"), {"content": _receipt(row["public_no"], "idea")})]


def test_the_private_reply_goes_out_with_every_mention_off(desk):
    sent = []

    class Discord:
        def patch(self, url, **kw):
            sent.append((url, kw))
            return SimpleNamespace(is_success=True, status_code=200, text="{}", json=lambda: {})

    words = "@everyone look at <@4001> and @here " + WORDS
    reports.run_submit_job("123", "tok", _submit(words=words, iid="9200"), now=T0,
                           edit_fn=lambda a, t, content: REAL_EDIT(a, t, content=content, client=Discord()))
    [(url, kw)] = sent
    assert url.endswith("/webhooks/123/tok/messages/@original")
    assert kw["json"]["allowed_mentions"] == {"parse": []}
    assert kw["json"]["content"] == _receipt(_rows()[0]["public_no"])      # the receipt quotes nothing that was typed
    assert "@everyone" not in kw["json"]["content"] and WORDS not in kw["json"]["content"]


def test_the_name_is_the_one_shown_in_that_server(desk):
    override = chr(0x202E)                                                  # a right-to-left override
    cases = [({"nick": "  Nick" + override + " Name\n two ", "user": {"id": "4101", "username": "pat_g"}}, "Nick Name two"),
             ({"nick": None, "user": {"id": "4102", "username": "pat_g", "global_name": "Pat G"}}, "Pat G"),
             ({"user": {"id": "4103", "username": "pat_g"}}, "pat_g"),
             ({"nick": "N" * 200, "user": {"id": "4104"}}, "N" * 80),
             ({"nick": " ", "user": {"id": "4105", "global_name": 7}}, "")]
    for n, (member, _) in enumerate(cases):
        reports.run_submit_job("123", "tok", _submit(iid=f"93{n:02d}", member=member), now=T0)
    assert [(r["discord_user_id"], r["discord_name"]) for r in _rows()] == [
        (member["user"]["id"], name) for member, name in cases]


def test_the_words_are_stored_as_typed_but_never_past_the_limit(desk):
    typed = "  first line\r\nsecond\tline\x00\x07 end  "
    reports.run_submit_job("123", "tok", _submit(words=typed), now=T0)
    reports.run_submit_job("123", "tok", _submit(words="x" * 4000, iid="9101"), now=T0)
    reports.run_submit_job("123", "tok", _submit(words="lone " + chr(0xD83D) + " half", iid="9102"), now=T0)
    assert [r["words"] for r in _rows()] == ["first line\nsecond\tline end", "x" * 1500, "lone " + chr(0xFFFD) + " half"]


def test_the_number_comes_from_the_ticket_sequence(desk):
    before = _last_number()
    assert before >= 1000
    reports.run_submit_job("123", "tok", _submit(), now=T0)
    taken_by_the_app = _sql("INSERT INTO support_ticket_numbers DEFAULT VALUES")     # an app report in between
    reports.run_submit_job("123", "tok", _submit(iid="9101"), now=T0)
    assert [r["public_no"] for r in _rows()] == [before + 1, before + 3]
    assert taken_by_the_app == before + 2 and _last_number() == before + 3
    assert f"Report {before + 3}." in desk.edits[-1][1]["content"]


def test_a_repeat_of_the_same_interaction_stores_nothing_new(desk):
    reports.run_submit_job("123", "tok", _submit(), now=T0)
    number = _last_number()
    reports.run_submit_job("123", "tok", _submit(words="something else entirely"), now=T0 + timedelta(minutes=1))
    [row] = _rows()
    assert row["words"] == WORDS and _last_number() == number                       # no row, and no number taken
    assert [kw["content"] for _, kw in desk.edits] == [_receipt(number), _receipt(number)]
    assert reports.store("idea", "again", user_id="4001", interaction_id="9100", now=T0) == {"no": number, "created": False}


def test_limits(desk):
    hour, day = timedelta(hours=1), timedelta(hours=24)
    said = lambda: desk.edits[-1][1]["content"]                             # noqa: E731

    # One person: three in any hour.
    for n in range(3):
        reports.run_submit_job("123", "tok", _submit(iid=f"91{n:02d}"), now=T0 + timedelta(minutes=n))
    number = _last_number()
    reports.run_submit_job("123", "tok", _submit(iid="9199", kind="idea"), now=T0 + timedelta(minutes=59))
    assert said() == TOO_MANY.replace(LINK["problem"], LINK["idea"]) and len(_rows()) == 3
    assert _last_number() == number                                         # a refusal takes no number
    reports.run_submit_job("123", "tok", _submit(iid="9198", uid="4002"), now=T0 + timedelta(minutes=59))
    assert said().startswith("Sent. Report") and len(_rows()) == 4          # somebody else is not held back
    reports.run_submit_job("123", "tok", _submit(iid="9197"), now=T0 + hour + timedelta(seconds=1))
    assert said().startswith("Sent. Report") and len(_rows("discord_user_id = '4001'")) == 4   # an hour on

    # One person: ten in any 24 hours.
    for n in range(10):
        _put(n, uid="4003", at=T0 - timedelta(hours=2 + n))
    reports.run_submit_job("123", "tok", _submit(iid="9300", uid="4003"), now=T0)
    assert said() == TOO_MANY and len(_rows("discord_user_id = '4003'")) == 10
    reports.run_submit_job("123", "tok", _submit(iid="9301", uid="4003"), now=T0 + day - timedelta(hours=11))
    assert said().startswith("Sent. Report")                                # the oldest is a day old now

    # Everybody together: two hundred in any 24 hours.
    _sql("DELETE FROM discord_reports")
    for n in range(200):
        _put(n, uid=f"6{n:04d}", at=T0 - timedelta(hours=23))
    reports.run_submit_job("123", "tok", _submit(iid="9400", uid="4004"), now=T0)
    assert said() == FLOOD and len(_rows()) == 200
    reports.run_submit_job("123", "tok", _submit(iid="9401", uid="4004"), now=T0 + timedelta(hours=1, seconds=1))
    assert said().startswith("Sent. Report") and len(_rows()) == 201
    assert (reports.USER_PER_HOUR, reports.USER_PER_DAY, reports.ALL_PER_DAY) == (3, 10, 200)


def test_a_joiner_stays_where_it_joins_and_goes_where_it_does_not():
    zwj, zwnj, zwsp = "\N{ZERO WIDTH JOINER}", "\N{ZERO WIDTH NON-JOINER}", "\N{ZERO WIDTH SPACE}"
    clean = reports.without_invisible
    # Between two characters anybody can see it stays: it shapes Persian and Hindi words and holds an emoji together.
    assert clean("a" + zwj + "b") == "a" + zwj + "b" and clean("a" + zwnj + "b") == "a" + zwnj + "b"
    # At an edge, beside a space, beside another joiner, or alone, it goes.
    assert clean(zwj + "ab" + zwnj) == "ab" and clean("a " + zwj + " b") == "a  b"
    assert clean(zwj * 3) == "" and clean(zwsp + zwj + zwsp) == "" and clean("a" + zwj + zwsp + zwj + "b") == "ab"


def test_invisible_characters_are_taken_out_of_the_words_and_the_name(desk):
    zwsp, override, bom, joiner = ("\N{ZERO WIDTH SPACE}", "\N{RIGHT-TO-LEFT OVERRIDE}",
                                   "\N{ZERO WIDTH NO-BREAK SPACE}", "\N{WORD JOINER}")
    members = {
        "a nickname nobody can see, then a display name": {"nick": zwsp * 4, "user": {"id": "4201", "username": "pat_g", "global_name": "Pat G"}},
        "nothing anybody can see anywhere": {"nick": zwsp + bom, "user": {"id": "4202", "username": joiner, "global_name": override}},
        "inside a name": {"nick": "Sam" + zwsp + "uel" + override, "user": {"id": "4203"}}}
    typed = "The chart" + zwsp + " froze" + override + bom + " today"
    for n, member in enumerate(members.values()):
        reports.run_submit_job("123", "tok", _submit(words=typed, iid=f"94{n:02d}", member=member), now=T0)
    rows = _rows()
    seen = {name: row["discord_name"] for name, row in zip(members, rows)}
    seen["words"] = sorted({row["words"] for row in rows})
    assert seen == {"a nickname nobody can see, then a display name": "Pat G", "nothing anybody can see anywhere": "",
                    "inside a name": "Samuel", "words": ["The chart froze today"]}


def test_a_private_reply_discord_did_not_take_is_logged_by_its_number_and_never_its_words(desk, caplog):
    caplog.set_level(logging.DEBUG)
    ours = lambda: [r.getMessage() for r in caplog.records if r.name == reports.log.name and r.levelno == logging.WARNING]   # noqa: E731
    reports.run_submit_job("123", "tok", _submit(), now=T0, edit_fn=lambda *a, **kw: False)
    [row] = _rows()                                                         # the report is stored all the same
    after_a_stored_one = ours()
    reports.run_submit_job("123", "tok", _submit(words="ab", iid="9101"), now=T0, edit_fn=lambda *a, **kw: False)
    seen = {"one line for the stored report": len(after_a_stored_one),
            "it names the number": [f"R-{row['public_no']}" in line for line in after_a_stored_one],
            "one line for the refusal": len(ours()) - len(after_a_stored_one),
            "the words or the name": WORDS in caplog.text or NAME in caplog.text}
    assert seen == {"one line for the stored report": 1, "it names the number": [True], "one line for the refusal": 1,
                    "the words or the name": False}
    # The controls: a reply that went, and a sender that says nothing either way, warn about nothing.
    caplog.clear()
    reports.run_submit_job("123", "tok", _submit(iid="9102", uid="4002"), now=T0, edit_fn=lambda *a, **kw: True)
    reports.run_submit_job("123", "tok", _submit(iid="9103", uid="4003"), now=T0, edit_fn=lambda *a, **kw: None)
    assert ours() == [] and len(_rows()) == 3


@pytest.mark.parametrize("words", [
    "", "  ", "ab", " a \n ", "\x00\x01\x02\x03", None, 12345,
    # Characters nobody can see are taken out before the words are measured.
    "\N{ZERO WIDTH SPACE}" * 3, "a\N{ZERO WIDTH SPACE}\N{ZERO WIDTH JOINER}", "\N{ZERO WIDTH JOINER}ab\N{ZERO WIDTH NON-JOINER}",
    "\N{RIGHT-TO-LEFT OVERRIDE}\N{WORD JOINER}\N{ZERO WIDTH NO-BREAK SPACE}\N{LEFT-TO-RIGHT MARK}\N{POP DIRECTIONAL ISOLATE}"])
def test_too_short_is_refused(desk, words):
    number = _last_number()
    reports.run_submit_job("123", "tok", _submit(words=words), now=T0)
    assert desk.edits == [(("123", "tok"), {"content": "Write a few words first."})]
    assert _rows() == [] and _last_number() == number


def test_a_storage_failure_answers_politely_and_logs_no_words(desk, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    reports.run_submit_job("123", "tok", _submit(), now=T0)                 # a good one first: it logs the number only
    assert WORDS not in caplog.text and NAME not in caplog.text and f"R-{_rows()[0]['public_no']}" in caplog.text

    def broken(*a, **kw):
        raise RuntimeError(f"could not write {a} {kw}")                    # an error that carries what it was handed
    with monkeypatch.context() as patch:
        patch.setattr(reports, "store", broken)
        reports.run_submit_job("123", "tok", _submit(iid="9101", kind="question"), now=T0)
    assert desk.edits[-1] == (("123", "tok"), {"content": NOT_SAVED.replace(LINK["problem"], LINK["question"])})
    assert "RuntimeError" in caplog.text                                    # the kind of error is logged...
    assert WORDS not in caplog.text and NAME not in caplog.text             # ...and never what was typed
    assert len(_rows()) == 1

    def no_disk():
        raise sqlite3.OperationalError(f"disk I/O error near {WORDS}")
    with monkeypatch.context() as patch:
        patch.setattr(reports, "get_connection", no_disk)
        reports.run_submit_job("123", "tok", _submit(iid="9102"), now=T0)
    assert desk.edits[-1] == (("123", "tok"), {"content": NOT_SAVED})
    assert "OperationalError" in caplog.text and WORDS not in caplog.text
    # A person Discord did not name cannot be stored: the same polite answer, and nothing stored.
    reports.run_submit_job("123", "tok", _submit(iid="9103", member={"user": {}}), now=T0)
    assert desk.edits[-1] == (("123", "tok"), {"content": NOT_SAVED}) and len(_rows()) == 1


@pytest.mark.parametrize("interaction", [
    None, {}, [], "words", {"data": None}, {"data": {"custom_id": "uct_report:idea", "components": "x"}},
    {"type": 5, "data": {"custom_id": "uct_report:problem", "components": [None, 7, {"components": [None]}]}},
])
def test_the_job_never_raises(desk, monkeypatch, interaction):
    reports.run_submit_job("123", "tok", interaction, now=T0)
    assert desk.edits == [(("123", "tok"), {"content": "Write a few words first."})] and _rows() == []

    def refuses(*a, **kw):
        raise RuntimeError(f"Discord is down {a} {kw}")
    reports.run_submit_job("123", "tok", _submit(), now=T0, edit_fn=refuses)         # the reply cannot be written
    assert len(_rows()) == 1                                                         # the report is still kept
    monkeypatch.setattr(reports, "kind_of_submit", refuses)
    reports.run_submit_job("123", "tok", _submit(iid="9101"), now=T0)                # ...and whatever else breaks
    assert desk.edits[-1][1] == {"content": NOT_SAVED}


def test_the_shadow_renderer_never_sees_a_report(wire, monkeypatch):
    from api.services.discord_render import commands, shadow
    seen = []
    monkeypatch.setattr(shadow, "enabled", lambda: True)
    monkeypatch.setattr(commands, "_io_pool", SimpleNamespace(submit=lambda fn, *a: seen.append(a)))
    monkeypatch.setattr(reports, "run_submit_job", lambda *a, **kw: None)

    assert wire.post({"type": 1}).json() == {"type": 1}
    assert len(seen) == 1 and seen[0][0] == {"type": 1}                    # the control: a ping IS handed over
    assert wire.post(_command()).json()["type"] == 9
    assert wire.post(_submit()).json() == {"type": 5, "data": {"flags": 64}}
    assert len(seen) == 1                                                   # neither the command nor the words were


def test_other_commands_and_components_are_untouched(wire, monkeypatch):
    ours = [_command(), _command("idea"), _submit(), _submit(kind="whatever")]
    not_ours = [
        {"type": 2, "data": {"name": "chart"}}, {"type": 2, "data": {"name": "reports"}}, {"type": 2, "data": {}},
        {"type": 4, "data": {"name": "report"}},                                    # an autocomplete
        {"type": 3, "data": {"custom_id": "uct_report:problem"}},                   # a button, not a modal
        {"type": 5, "data": {"custom_id": "lesson:search"}}, {"type": 5, "data": {"custom_id": "xuct_report:problem"}},
        {"type": 5, "data": {}}, {"type": 5}, {"type": 1}, {}, None, "report", 5,
    ]
    assert [reports.is_ours(i) for i in ours] == [True] * 4
    assert [reports.is_ours(i) for i in not_ours] == [False] * len(not_ours)
    ran = []
    monkeypatch.setattr(reports, "run_submit_job", lambda *a, **kw: ran.append(a))
    monkeypatch.setattr(reports, "open_modal", lambda *a, **kw: pytest.fail("a ping opened the report modal"))
    assert wire.post({"type": 1}).json() == {"type": 1} and ran == []


def test_no_ticket_no_email_no_notice_is_created(wire):
    counted = lambda: {t: _count(t) for t in ("support_tickets", "ticket_messages", "report_context", "feedback",   # noqa: E731
                                              "activity_log", "users")}
    before = counted()
    wire.post(_command())
    wire.post(_submit())
    reports.run_submit_job("123", "tok", _submit(iid="9101", kind="question"), now=T0)
    assert len(_rows()) == 2 and counted() == before
    assert wire.emails == [] and wire.pings == [] and wire.pushes == []
    assert len(wire.edits) == 2                                             # the two private receipts, and nothing else


def test_an_interaction_from_another_guild_is_refused_as_today(wire, monkeypatch):
    ran = []
    monkeypatch.setattr(reports, "run_submit_job", lambda *a, **kw: ran.append(a))
    refused = {"type": 4, "data": {"content": di.NOT_ALLOWED_MESSAGE, "flags": 64}}
    for payload in (_command(guild_id="111"), _submit(guild_id="111"), _submit(guild_id=None),
                    _submit(context=1), _command(authorizing_integration_owners={"1": "4001"})):
        assert wire.post(payload).json() == refused
    assert ran == [] and _rows() == [] and wire.edits == []
    assert wire.post(_command()).json()["type"] == 9                        # the control: our own server


# ── Nothing typed in Discord reaches anything but the owner's list ───────────

def test_what_was_typed_is_not_in_the_digest_or_its_post(desk):
    reports.run_submit_job("123", "tok", _submit(), now=T0)
    digest = support_digest.build_digest(T0 + timedelta(days=2))
    assert digest["discord"] == {"new": 1, "oldest": "2026-12-21T15:00:00Z"}
    post = support_digest.digest_embed(digest, BASE)
    assert "From Discord, not marked yet: 1" in post["description"]
    for text in (json.dumps(digest), json.dumps(post), json.dumps(reports.counts())):
        assert WORDS not in text and NAME not in text and "4001" not in text
    support_digest.send_digest_now(T0 + timedelta(days=2))
    assert WORDS not in json.dumps(desk.pings, default=str) + json.dumps(desk.pushes, default=str)
    assert desk.pings and "From Discord" in json.dumps(desk.pings, default=str)     # the control: it did post


def test_the_machine_credential_can_neither_read_nor_mark_a_report(office):
    reports.run_submit_job("123", "tok", _submit(), now=T0)
    [row] = _rows()
    app.dependency_overrides.clear()                                        # nobody is signed in: the bearer alone
    bearer = {"Authorization": f"Bearer {OPAQUE}"}
    for r in (office.client.get(LIST, headers=bearer), office.client.get(f"{LIST}?status=all", headers=bearer),
              office.client.post(f"{LIST}/{row['id']}/mark", headers=bearer, json={"as": "handled"})):
        assert r.status_code == 401 and WORDS not in r.text
    assert _rows()[0]["status"] == "new"
    # No machine door speaks of Discord reports at all, and the What's new door answers with product news only.
    doors = [r.path for r in app.routes if getattr(r, "path", "").startswith("/api/internal")]
    assert doors and not [p for p in doors if "discord-report" in p or "discord_report" in p]
    for r in (office.client.get("/api/internal/whats-new/drafts", headers=bearer),
              office.client.post("/api/internal/whats-new/drafts", headers=bearer,
                                 json={"grp": "fixed", "line": "The chart keeps its place"})):
        assert r.status_code == 200 and WORDS not in r.text and NAME not in r.text and "4001" not in r.text


# ── The owner's list ─────────────────────────────────────────────────────────

def test_admin_list_and_mark(office):
    for n, kind in enumerate(("problem", "idea", "question")):
        reports.run_submit_job("123", "tok", _submit(kind=kind, iid=f"91{n:02d}", uid=f"400{n + 1}"),
                               now=T0 + timedelta(hours=n))
    first, second, third = _rows()
    listed = office.client.get(LIST)
    assert listed.status_code == 200
    body = listed.json()
    assert list(body) == ["new", "reports"] and body["new"] == 3
    assert [r["public_no"] for r in body["reports"]] == [first["public_no"], second["public_no"], third["public_no"]]
    assert body["reports"][0] == {
        "id": first["id"], "public_no": first["public_no"], "kind": "problem", "words": WORDS,
        "discord_user_id": "4001", "discord_name": NAME, "user_url": "https://discord.com/users/4001",
        "channel_url": f"https://discord.com/channels/{UT_GUILD}/5001", "status": "new", "marked_at": None,
        "delete_on": "2027-12-22", "created_at": "2026-12-21 15:00:00"}
    assert office.client.get(f"{LIST}?status=new&limit=2").json()["reports"] == body["reports"][:2]
    assert office.client.get(f"{LIST}?limit=0").json()["reports"] == body["reports"][:1]      # never fewer than one

    marked = office.client.post(f"{LIST}/{second['id']}/mark", json={"as": "handled"})
    assert marked.status_code == 200
    report = marked.json()["report"]
    assert marked.json() == {"ok": True, "report": report}
    assert (report["id"], report["status"]) == (second["id"], "handled") and report["marked_at"]
    then = datetime.fromisoformat(report["marked_at"]).replace(tzinfo=timezone.utc)
    assert report["delete_on"] == reports.delete_on("handled", report["marked_at"], report["created_at"])
    assert report["delete_on"] in {(then + timedelta(days=180 + d)).astimezone(ET).date().isoformat() for d in (0, 1)}
    assert office.client.post(f"{LIST}/{first['id']}/mark", json={"as": "no_reply"}).json()["report"]["status"] == "no_reply"
    _sql("UPDATE discord_reports SET marked_at = '2026-12-22 09:00:00' WHERE id = ?", (first["id"],))

    assert office.client.get(LIST).json() == {"new": 1, "reports": [body["reports"][2]]}
    by_mark = office.client.get(f"{LIST}?status=marked").json()
    assert by_mark["new"] == 1 and [r["id"] for r in by_mark["reports"]] == [second["id"], first["id"]]   # newest mark first
    assert by_mark["reports"][1]["delete_on"] == "2027-06-21"              # 180 days after it was marked
    assert [r["id"] for r in office.client.get(f"{LIST}?status=all").json()["reports"]] == [third["id"], second["id"], first["id"]]

    # Marking again between the two marks keeps the first mark's time; "new" clears it.
    again = office.client.post(f"{LIST}/{first['id']}/mark", json={"as": "handled"}).json()["report"]
    assert (again["status"], again["marked_at"]) == ("handled", "2026-12-22 09:00:00")
    back = office.client.post(f"{LIST}/{first['id']}/mark", json={"as": "new"}).json()["report"]
    assert (back["status"], back["marked_at"], back["delete_on"]) == ("new", None, "2027-12-22")
    assert office.client.get(LIST).json()["new"] == 2

    # What it refuses, each with a sentence the screen shows.
    assert (lambda r: (r.status_code, r.json()))(office.client.get(f"{LIST}?status=open")) == (400, {"detail": "Unknown status"})
    for bad in ({"as": "resolved"}, {"as": None}, {}, {"as": ["handled"]}, {"status": "handled"}):
        r = office.client.post(f"{LIST}/{third['id']}/mark", json=bad)
        assert (r.status_code, r.json()) == (400, {"detail": "Unknown mark"}), bad
    for missing in ("no-such-report", "x" * 300):
        r = office.client.post(f"{LIST}/{missing}/mark", json={"as": "handled"})
        assert (r.status_code, r.json()) == (404, {"detail": "Report not found"})
    assert _rows("id = ?", (third["id"],))[0]["status"] == "new"

    # The activity log holds the number and the mark, never the words or who sent it.
    conn = get_connection()
    try:
        logged = [dict(r) for r in conn.execute(
            "SELECT user_id, action, details FROM activity_log WHERE action = 'discord_report_marked' ORDER BY rowid")]
    finally:
        conn.close()
    assert logged == [
        {"user_id": office.who.admin["id"], "action": "discord_report_marked", "details": f"R-{second['public_no']} handled"},
        {"user_id": office.who.admin["id"], "action": "discord_report_marked", "details": f"R-{first['public_no']} no_reply"},
        {"user_id": office.who.admin["id"], "action": "discord_report_marked", "details": f"R-{first['public_no']} handled"},
        {"user_id": office.who.admin["id"], "action": "discord_report_marked", "details": f"R-{first['public_no']} new"}]
    assert office.emails == [] and office.pings == [] and office.pushes == []        # a mark tells nobody


def test_a_link_is_given_only_for_an_id_discord_could_have_sent(office):
    _put(1)
    _sql("UPDATE discord_reports SET discord_user_id = ?, guild_id = '', channel_id = ? WHERE id = 'row-1'",
         ("4001/../../x", "javascript:alert(1)"))
    [row] = office.client.get(LIST).json()["reports"]
    assert (row["user_url"], row["channel_url"]) == (None, None)


def test_the_mark_takes_a_json_object_only(office):
    row_id = _put(1)
    url = f"{LIST}/{row_id}/mark"
    refused = [office.client.post(url, content='{"as": "handled"}', headers={"Content-Type": "text/plain"}),
               office.client.post(url, data={"as": "handled"}),            # a form
               office.client.post(url),                                    # nothing at all
               office.client.post(url, json=["handled"]), office.client.post(url, json="handled")]
    assert [r.status_code for r in refused] == [422] * 5
    assert _rows()[0]["status"] == "new"
    assert office.client.post(url, json={"as": "handled"}).status_code == 200       # the control


def test_the_list_refuses_a_member(office):
    row_id = _put(1)
    for who, status, detail in (("member", 403, "Admin access required"),
                                ("smoke", 403, "This account cannot open Discord reports")):
        office.who.as_(who)
        for r in (office.client.get(LIST), office.client.get(f"{LIST}?status=all"),
                  office.client.post(f"{LIST}/{row_id}/mark", json={"as": "handled"})):
            assert (r.status_code, r.json()) == (status, {"detail": detail}), who
            assert WORDS not in r.text
    app.dependency_overrides.clear()                                        # and nobody at all
    assert office.client.get(LIST).status_code == 401
    assert office.client.post(f"{LIST}/{row_id}/mark", json={"as": "handled"}).status_code == 401
    assert _rows()[0]["status"] == "new" and _count("activity_log", "action = 'discord_report_marked'") == 0


# ── Deletion (ruling R6-2) ───────────────────────────────────────────────────

def test_sweep_deletes_only_rows_marked_more_than_180_days_ago(desk):
    now = T0 + timedelta(days=400)
    day = timedelta(days=1)
    _put(1, at=now - 300 * day, status="handled", marked_at=now - 181 * day)        # marked long enough ago
    _put(2, at=now - 300 * day, status="no_reply", marked_at=now - 180 * day - timedelta(seconds=1))
    _put(3, at=now - 300 * day, status="handled", marked_at=now - 180 * day + timedelta(minutes=1))   # a minute short
    _put(4, at=now - 364 * day, status="no_reply", marked_at=now - 10 * day)        # old, but marked ten days ago
    _put(5, at=now - 200 * day)                                                     # never marked, 200 days old
    assert reports.sweep(now) == 2
    assert [r["id"] for r in _rows()] == ["row-3", "row-4", "row-5"]
    assert reports.sweep(now) == 0
    assert (reports.KEEP_MARKED_DAYS, reports.KEEP_UNMARKED_DAYS) == (180, 365)


def test_an_unmarked_row_is_swept_after_365_days(desk):
    now = T0 + timedelta(days=800)
    day = timedelta(days=1)
    _put(1, at=now - 366 * day)                                                     # nobody marked it for a year
    _put(2, at=now - 365 * day - timedelta(seconds=1))
    _put(3, at=now - 365 * day + timedelta(minutes=1))                              # a minute short of a year
    _put(4, at=now - 500 * day, status="handled", marked_at=now - 100 * day)        # marked: its own clock runs
    assert reports.sweep(now) == 2
    assert [r["id"] for r in _rows()] == ["row-3", "row-4"]


def test_a_new_row_is_never_swept(desk):
    now = T0 + timedelta(days=30)
    _put(1, at=now - timedelta(minutes=1))
    _put(2, at=now - timedelta(days=29), status="handled", marked_at=now - timedelta(hours=1))
    _put(3, at=now - timedelta(days=364))
    _put(4, at=now - timedelta(days=179), status="no_reply", marked_at=now - timedelta(days=179))
    assert reports.sweep(now) == 0 and len(_rows()) == 4
    assert reports.sweep(now - timedelta(days=5000)) == 0 and len(_rows()) == 4      # a clock that is wrong deletes nothing


@pytest.mark.parametrize("status,marked", [("new", None), ("handled", T0 + timedelta(days=3, hours=20)),
                                           ("no_reply", T0 + timedelta(days=40, hours=13, minutes=30)),
                                           ("handled", T0 + timedelta(days=400, hours=5))])   # marked late: the bound
def test_a_row_is_deleted_on_the_day_it_says(desk, status, marked):
    """delete_on is the day of the first 03:00 New York sweep that finds the row old enough: the night before
    leaves it, that night takes it."""
    _put(1, at=T0, status=status, marked_at=marked)
    said = reports.delete_on(status, marked.strftime("%Y-%m-%d %H:%M:%S") if marked else None, "2026-12-21 15:00:00")
    year, month, day = (int(part) for part in said.split("-"))
    that_night = datetime(year, month, day, 3, 0, tzinfo=ET)
    assert support_digest.sweep_due(that_night) and reports.SWEEP_HOUR_ET == support_digest.SWEEP_WINDOW[0].hour
    assert reports.sweep(that_night - timedelta(days=1)) == 0 and len(_rows()) == 1
    assert reports.sweep(that_night) == 1 and _rows() == []
    assert reports.delete_on("new", None, "not a time") is None


def test_the_support_clock_runs_the_sweep_once_a_night_and_says_nothing(desk, monkeypatch):
    from api.services import support_attachments
    monkeypatch.setattr(support_attachments, "sweep_expired", lambda now: {"ok": True, "deleted": 0, "failed": 0})
    night = datetime(2028, 3, 4, 3, 0, tzinfo=ET)                                   # a Saturday: it does not wait
    _put(1, at=night - timedelta(days=366))
    _put(2, at=night - timedelta(days=3))
    done = {}
    assert support_digest.tick(night - timedelta(minutes=5), done) == {} and len(_rows()) == 2      # 02:55
    ran = support_digest.tick(night, done)
    assert list(ran) == ["sweep"]                                           # what tick returns is not changed
    assert [r["id"] for r in _rows()] == ["row-2"]
    assert done[support_digest.KIND_DISCORD_SWEEP] == "2028-03-04"
    assert support_digest.run_discord_sweep(night) == {"ok": True, "swept": False, "reason": "already-swept"}
    assert support_digest.run_discord_sweep(night + timedelta(days=1)) == {"ok": True, "swept": True, "deleted": 0}
    # It posts nothing, and a night that fails is tried again.
    assert desk.pings == [] and desk.pushes == [] and desk.emails == []
    monkeypatch.setattr(reports, "sweep", lambda now: (_ for _ in ()).throw(RuntimeError(WORDS)))
    later = {}
    assert support_digest.tick(night + timedelta(days=2), later) == {"sweep": {"ok": True, "deleted": 0, "failed": 0, "swept": True}}
    assert support_digest.KIND_DISCORD_SWEEP not in later
    assert support_digest.run_discord_sweep(night + timedelta(days=3)) == {"ok": False, "swept": False}


def test_a_row_is_never_kept_more_than_545_days_after_it_was_sent(desk):
    """A mark adds 180 days, and a late mark (or mark, put back, mark again) used to add them without end. The
    bound: whatever its mark says, a row goes 545 days after it was sent, and the card's date says the same."""
    now = T0 + timedelta(days=900)
    day = timedelta(days=1)
    _put(1, at=now - 546 * day, status="handled", marked_at=now - 10 * day)         # marked ten days ago: the bound takes it
    _put(2, at=now - 545 * day - timedelta(seconds=1), status="no_reply", marked_at=now - 100 * day)
    _put(3, at=now - 545 * day + timedelta(minutes=1), status="handled", marked_at=now - 100 * day)   # a minute short
    _put(4, at=now - 400 * day, status="handled", marked_at=now - 179 * day)
    sent = "2026-12-21 15:00:00"
    seen = {"swept": reports.sweep(now), "left": [r["id"] for r in _rows()],
            "the bound": getattr(reports, "KEEP_AT_MOST_DAYS", None),
            "marked 400 days after it was sent": reports.delete_on("handled", "2028-01-25 15:00:00", sent),
            "marked the day after it was sent": reports.delete_on("handled", "2026-12-22 09:00:00", sent),
            "never marked": reports.delete_on("new", None, sent)}
    assert seen == {"swept": 2, "left": ["row-3", "row-4"], "the bound": 545,
                    "marked 400 days after it was sent": "2028-06-19",      # 545 days after it was sent, not 180 after the mark
                    "marked the day after it was sent": "2027-06-21", "never marked": "2027-12-22"}


def test_a_sweep_that_failed_runs_again_at_the_next_tick_of_the_same_night(desk, monkeypatch):
    """The night is claimed only once the sweep has run without raising, so a failed sweep is not a day late."""
    from api.services import support_attachments
    monkeypatch.setattr(support_attachments, "sweep_expired", lambda now: {"ok": True, "deleted": 0, "failed": 0})
    night = datetime(2028, 3, 4, 3, 0, tzinfo=ET)
    five = timedelta(minutes=5)
    _put(1, at=night - timedelta(days=366))
    done = {}
    with monkeypatch.context() as patch:
        patch.setattr(reports, "sweep", lambda now: (_ for _ in ()).throw(RuntimeError(WORDS)))
        support_digest.tick(night, done)
    after_the_failure = (support_digest.KIND_DISCORD_SWEEP in done, [r["id"] for r in _rows()])
    real, ran = reports.sweep, []
    monkeypatch.setattr(reports, "sweep", lambda now: ran.append(now) or real(now))
    support_digest.tick(night + five, done)
    seen = {"after the failure": after_the_failure,
            "five minutes later": (done.get(support_digest.KIND_DISCORD_SWEEP), [r["id"] for r in _rows()]),
            "asked again that night": support_digest.run_discord_sweep(night + 2 * five)}
    support_digest.tick(night + 3 * five, {})                               # another process, with its own memory
    seen["sweeps that ran after the failure"] = len(ran)
    assert seen == {"after the failure": (False, ["row-1"]), "five minutes later": ("2028-03-04", []),
                    "asked again that night": {"ok": True, "swept": False, "reason": "already-swept"},
                    "sweeps that ran after the failure": 1}


# ── The table ────────────────────────────────────────────────────────────────

def test_the_table_has_no_app_account_column(desk):
    conn = get_connection()
    try:
        columns = [r["name"] for r in conn.execute("PRAGMA table_info(discord_reports)")]
        links = conn.execute("PRAGMA foreign_key_list(discord_reports)").fetchall()
        indexes = {r["name"] for r in conn.execute("PRAGMA index_list(discord_reports)")}
    finally:
        conn.close()
    assert columns == COLUMNS
    assert "user_id" not in columns and not [c for c in columns if c.startswith("user") or c.endswith("account_id")]
    assert links == []                                                      # it points at no other table
    assert {"idx_discord_reports_user", "idx_discord_reports_status"} <= indexes
    # The migration is safe to run again, and keeps what is there.
    _put(1)
    auth_db.init_db()
    auth_db.init_db()
    assert [r["id"] for r in _rows()] == ["row-1"]

"""
Release 3: the picture a problem report can carry (the server half).

A report's picture is an ordinary attachment under the report's FIRST message, and the report's context row
points at it. Pinned here:

- POST /api/auth/reports answers the first message's id, on a first send and on a repeat alike;
- the upload route without ?report=1 is what it was (its answer gains "created": true and nothing else);
- with ?report=1 it stores the pointer and what the picture is (amounts hidden, a picture of the page or one
  the member chose), ONCE: a repeat stores nothing and answers with the first picture, also when two uploads race;
- only under the first message of the caller's own report;
- deleting the picture clears the pointer;
- who opens a picture: the member who owns the conversation and a real admin. The synthetic smoke account, an
  admin by role, gets what any other member gets;
- the admin's thread says what picture went, whether amounts were hidden in it, and when it has expired;
- the sweep: a REPORT'S picture goes 180 days after its conversation closed (file, row, pointer), a Support-form
  screenshot never does, nothing goes early, a file that will not go keeps its row, no folder is ever created;
- the off switch: SUPPORT_PICTURE_MODE, answered by GET /api/auth/reports/options;
- the context's "shot" word is one of six, or dropped;
- account deletion removes a report's picture, file and row.

Every address here is made up (the m@local.dev style); every image is drawn in the test.
"""

import io
import json
import shutil
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import get_current_user
from api.services import auth_db, client_errors, report_context, support_attachments as att, support_digest
from api.services.auth_db import get_connection
from api.services.auth_service import add_ticket_message, create_ticket, create_user, get_ticket_thread

NOW = datetime(2026, 12, 24, 9, 0, tzinfo=timezone.utc)          # 04:00 in New York: inside the sweep's window
NOT_FOUND = "Report not found"
FIRST_ONLY = "A report" + chr(0x2019) + "s picture goes with its first message"
CONTEXT = {"v": 1, "page": {"path": "/charts", "name": "Charts"}, "symbol": "NVDA", "timeframe": "1D"}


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
    from api.limiter import limiter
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
    # ⛔ BOTH folders are temporary: the real fallback is a folder in this checkout, which a local backend uses.
    # They sit under a short path of their own (a stored name is 148 characters, and tmp_path carries the test's
    # name: together they pass what Windows takes for a path).
    short = tmp_path_factory.mktemp("p")
    folder, fallback = short / "a", short / "b"
    monkeypatch.setattr(att, "ATTACH_DIR", folder)
    monkeypatch.setattr(att, "_fallback_dir", lambda: fallback)
    from api.services import discord_notify
    monkeypatch.setattr(discord_notify, "_send_webhook", lambda payload: None)
    member = create_user("m@local.dev", "pw12345", display_name="Pat Member")
    other = create_user("m2@local.dev", "pw12345", display_name="Sam Other")
    admin = {**create_user("admin@local.dev", "pw12345"), "role": "admin"}
    # The synthetic account automation signs in as: an admin like any other, known to the server by its id alone.
    smoke = {**create_user("smoke@local.dev", "pw12345"), "role": "admin"}
    monkeypatch.setenv("SMOKE_USER_ID", smoke["id"])
    who = Who(member=member, other=other, admin=admin, smoke=smoke)
    app.dependency_overrides[get_current_user] = lambda: who.current
    yield SimpleNamespace(client=TestClient(app), who=who, folder=folder, fallback=fallback, tmp=tmp_path, short=short)
    app.dependency_overrides.clear()


def _png(width=40, height=30, colour=(200, 30, 30)):
    out = io.BytesIO()
    Image.new("RGB", (width, height), colour).save(out, format="PNG")
    return out.getvalue()


def _report(env, n=0, message="The chart froze at the open", **over):
    body = {"kind": "problem", "message": message, "token": f"draft-token-{n:08d}", "context": CONTEXT}
    body.update(over)
    r = env.client.post("/api/auth/reports", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _upload(env, ticket_id, message_id, image=None, kind="image/png", **query):
    return env.client.post(f"/api/auth/tickets/{ticket_id}/messages/{message_id}/attachments", params=query,
                           files={"file": ("page.png", image if image is not None else _png(), kind)})


def _picture(env, report, **query):
    """The report's picture, uploaded the way the panel does it."""
    r = _upload(env, report["id"], report["message_id"], report=1, **query)
    assert r.status_code == 200, r.text
    return r.json()


def _sql(statement, args=()):
    conn = get_connection()
    try:
        conn.execute(statement, args)
        conn.commit()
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


def _pointer(ticket_id):
    row = _one("SELECT attachment_id, flags FROM report_context WHERE ticket_id = ?", (ticket_id,))
    return (row["attachment_id"], row["flags"]) if row else None


def _files(folder):
    return sorted(p.name for p in folder.glob("*.webp")) if folder.exists() else []


def _stamp(t):
    return t.strftime("%Y-%m-%d %H:%M:%S")


def _closed(ticket_id, ago, status="resolved"):
    """The conversation as it stands when it was last touched `ago` before NOW, in that status."""
    _sql("UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?", (status, _stamp(NOW - ago), ticket_id))


def _admin_context(env, ticket_id):
    was = env.who.current
    env.who.as_("admin")
    context = env.client.get(f"/api/auth/admin/tickets/{ticket_id}").json()["context"]
    env.who.current = was
    return context


# ── The report's answer ──────────────────────────────────────────────────────

def test_report_answer_carries_the_first_message_id_first_time_and_on_a_repeat(env):
    first = _report(env)
    assert set(first) == {"id", "message_id", "public_no", "kind", "status_word", "created"}
    stored = get_ticket_thread(first["id"])["messages"]
    assert [m["id"] for m in stored] == [first["message_id"]] and first["created"] is True

    # The conversation goes on: we reply, the member writes again. A repeat of the first send still names the
    # FIRST message, which is the one the picture hangs under.
    add_ticket_message(first["id"], env.who.admin["id"], "Thanks, looking.", sender_role="admin")
    add_ticket_message(first["id"], env.who.member["id"], "It did it again.")
    again = _report(env)
    assert (again["id"], again["message_id"], again["created"]) == (first["id"], first["message_id"], False)

    # The id is one the upload route takes.
    assert _upload(env, again["id"], again["message_id"], report=1).status_code == 200


# ── The upload route ─────────────────────────────────────────────────────────

def test_upload_without_the_report_flag_is_unchanged(env):
    report = _report(env)

    r = _upload(env, report["id"], report["message_id"])
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"id", "filename", "width", "height", "url", "created"}
    assert (body["width"], body["height"], body["created"]) == (40, 30, True)
    assert body["url"] == f"/api/auth/tickets/{report['id']}/attachments/{body['filename']}"
    # An ordinary screenshot: the report does not point at it, and a second one is a second one.
    assert _pointer(report["id"]) == (None, "")
    for query in ({}, {"report": 0}, {"report": 2}, {"hidden": 1, "source": "chosen"}):
        assert _upload(env, report["id"], report["message_id"], **query).json()["created"] is True, query
    assert _pointer(report["id"]) == (None, "")
    assert _count("ticket_attachments", "ticket_id = ?", (report["id"],)) == 5 and len(_files(env.folder)) == 5
    # The sixth is refused as it always was (five images a message).
    assert _upload(env, report["id"], report["message_id"]).status_code == 400

    # A conversation from the Support form (no context row) takes a screenshot as before.
    form = create_ticket(env.who.member["id"], "From the form", "see this", "account")
    assert _upload(env, form["id"], form["message_id"]).json()["created"] is True


@pytest.mark.parametrize("query, flags", [
    ({"hidden": 1}, "picture,redacted"),
    ({}, "picture"),
    ({"hidden": 0, "source": "page"}, "picture"),
    ({"source": "chosen"}, "picture,chosen"),
    ({"hidden": 1, "source": "chosen"}, "picture,redacted,chosen"),
    ({"source": "somewhere else"}, "picture"),                    # any other source is the page
    ({"hidden": 2}, "picture"),                                    # only 1 says the amounts were hidden
], ids=["hidden", "not hidden", "the page, said in full", "chosen", "chosen and hidden", "an unknown source",
        "hidden is 1 or it is not"])
def test_report_picture_stores_the_pointer_and_flags(env, query, flags):
    report = _report(env)

    body = _picture(env, report, **query)

    assert set(body) == {"id", "filename", "width", "height", "url", "created"}
    assert (body["width"], body["height"], body["created"]) == (40, 30, True)
    assert body["url"] == f"/api/auth/tickets/{report['id']}/attachments/{body['filename']}"
    assert _pointer(report["id"]) == (body["id"], flags)
    assert _files(env.folder) == [body["filename"]]
    # It is an ordinary attachment under the first message: the member's thread shows it with no new field.
    listed = env.client.get(f"/api/auth/tickets/{report['id']}/attachments").json()["attachments"]
    assert [(a["id"], a["message_id"], a["url"]) for a in listed] == [(body["id"], report["message_id"], body["url"])]


def test_a_second_report_picture_returns_the_first_and_stores_no_file(env, monkeypatch):
    report = _report(env)
    first = _picture(env, report, hidden=1)

    saves = []
    real_save = att.save_attachment
    monkeypatch.setattr(att, "save_attachment", lambda *a, **k: saves.append(a) or real_save(*a, **k))
    # The panel's "Try the picture again", or a retry after a timeout whose first try did arrive: another image,
    # other flags. Nothing of it is kept.
    again = _upload(env, report["id"], report["message_id"], image=_png(64, 48, (0, 90, 200)),
                    report=1, hidden=0, source="chosen")

    assert again.status_code == 200
    assert again.json() == {**first, "created": False}
    assert saves == []                                              # not decoded, not stored
    assert _pointer(report["id"]) == (first["id"], "picture,redacted")
    assert _count("ticket_attachments") == 1 and _files(env.folder) == [first["filename"]]

    # Two uploads at the same moment: both found no picture, both stored one, and the report can point at one.
    # The loser's row and file are taken back, and its answer is the winner's picture.
    monkeypatch.setattr(auth_router, "_report_picture_slot", lambda ticket_id: (True, None))
    raced = _upload(env, report["id"], report["message_id"], image=_png(64, 48, (0, 90, 200)), report=1)
    assert raced.status_code == 200 and raced.json() == {**first, "created": False}
    assert len(saves) == 1                                          # this one WAS stored, then removed
    assert _pointer(report["id"]) == (first["id"], "picture,redacted")
    assert _count("ticket_attachments") == 1 and _files(env.folder) == [first["filename"]]


def test_a_pointer_left_on_a_row_that_is_gone_does_not_block_the_picture(env):
    report = _report(env)
    first = _picture(env, report)
    _sql("DELETE FROM ticket_attachments WHERE id = ?", (first["id"],))      # the row went, the pointer did not
    assert att.report_picture(report["id"]) is None

    again = _picture(env, report, hidden=1)
    assert again["created"] is True and again["id"] != first["id"]
    assert _pointer(report["id"]) == (again["id"], "picture,redacted")

    # A pointer at a row on ANOTHER conversation is no picture of this one either. Nothing writes such a pointer;
    # a row edited by hand must still never show one report's picture on another.
    other = _report(env, n=1)
    _sql("UPDATE report_context SET attachment_id = ?, flags = 'picture' WHERE ticket_id = ?", (again["id"], other["id"]))
    assert att.report_picture(other["id"]) is None
    assert _admin_context(env, other["id"])["picture"] is None
    own = _picture(env, other)
    assert own["created"] is True and own["id"] != again["id"]
    assert _pointer(other["id"]) == (own["id"], "picture") and _pointer(report["id"]) == (again["id"], "picture,redacted")


def test_report_picture_only_on_the_first_message_of_the_callers_own_report(env, monkeypatch):
    saves = []
    real_save = att.save_attachment
    monkeypatch.setattr(att, "save_attachment", lambda *a, **k: saves.append(a) or real_save(*a, **k))
    report = _report(env)
    second = add_ticket_message(report["id"], env.who.member["id"], "It did it again.")["id"]
    ours = add_ticket_message(report["id"], env.who.admin["id"], "Thanks, looking.", sender_role="admin")["id"]
    form = create_ticket(env.who.member["id"], "From the form", "see this", "account")    # no context row
    env.who.as_("other")
    theirs = _report(env, n=1)
    env.who.as_("member")

    refused = [
        (report["id"], second, 400, FIRST_ONLY),                    # their own message, but not the first
        (report["id"], ours, 404, "Message not found"),             # never under the team's reply
        (form["id"], form["message_id"], 404, NOT_FOUND),           # a conversation that is not a report
        (theirs["id"], theirs["message_id"], 404, NOT_FOUND),       # somebody else's report
        ("no-such-conversation", report["message_id"], 404, NOT_FOUND),
    ]
    for ticket_id, message_id, status, detail in refused:
        r = _upload(env, ticket_id, message_id, report=1, hidden=1)
        assert (r.status_code, r.json()["detail"]) == (status, detail), (ticket_id, message_id)
    not_an_image = _upload(env, report["id"], report["message_id"], kind="application/pdf", report=1)
    assert not_an_image.status_code == 400
    assert saves == []                                              # refused before anything was decoded or stored
    assert _count("ticket_attachments") == 0 and _files(env.folder) == []
    assert _pointer(report["id"]) == (None, "") and _pointer(theirs["id"]) == (None, "")
    # None of the member sentences says "ticket".
    assert "ticket" not in (FIRST_ONLY + NOT_FOUND).lower()


def test_deleting_the_picture_clears_the_pointer(env):
    report = _report(env)
    screenshot = _upload(env, report["id"], report["message_id"]).json()      # an ordinary one beside it
    picture = _picture(env, report, hidden=1)
    assert _admin_context(env, report["id"])["picture"]["id"] == picture["id"]

    # Deleting the ordinary screenshot changes nothing about the report's picture.
    assert env.client.delete(f"/api/auth/attachments/{screenshot['id']}").status_code == 200
    assert _pointer(report["id"]) == (picture["id"], "picture,redacted")

    assert env.client.delete(f"/api/auth/attachments/{picture['id']}").status_code == 200
    assert _pointer(report["id"]) == (None, "")                     # the pointer and what it said, both
    assert _count("ticket_attachments") == 0 and _files(env.folder) == []
    assert _admin_context(env, report["id"])["picture"] is None
    # The report can be given a picture again.
    assert _picture(env, report)["created"] is True


# ── Who opens a picture ──────────────────────────────────────────────────────

def test_member_and_real_admin_open_it_and_smoke_and_another_member_do_not(env):
    report = _report(env)
    picture = _picture(env, report, hidden=1)
    listing = f"/api/auth/tickets/{report['id']}/attachments"

    for who in ("member", "admin"):
        env.who.as_(who)
        assert [a["id"] for a in env.client.get(listing).json()["attachments"]] == [picture["id"]], who
        served = env.client.get(picture["url"])
        assert (served.status_code, served.headers["content-type"]) == (200, "image/webp"), who
        assert served.headers["cache-control"] == "private, no-store", who

    # The smoke account is an admin by role. It is answered like the member next door: an empty list and a 404.
    for who in ("smoke", "other"):
        env.who.as_(who)
        assert env.client.get(listing).json() == {"attachments": []}, who
        assert env.client.get(picture["url"]).status_code == 404, who
        assert env.client.delete(f"/api/auth/attachments/{picture['id']}").status_code == 404, who
    assert _pointer(report["id"]) == (picture["id"], "picture,redacted") and _files(env.folder) == [picture["filename"]]

    # What any other member gets includes their OWN conversation's picture.
    env.who.as_("smoke")
    own = _report(env, n=1)
    own_picture = _picture(env, own)
    assert [a["id"] for a in env.client.get(f"/api/auth/tickets/{own['id']}/attachments").json()["attachments"]] == [
        own_picture["id"]]
    assert env.client.get(own_picture["url"]).status_code == 200
    assert env.client.delete(f"/api/auth/attachments/{own_picture['id']}").status_code == 200

    # A real admin can remove a member's picture.
    env.who.as_("admin")
    assert env.client.delete(f"/api/auth/attachments/{picture['id']}").status_code == 200
    assert _pointer(report["id"]) == (None, "") and _files(env.folder) == []


# ── What the team is told ────────────────────────────────────────────────────

def test_admin_thread_says_picture_amounts_hidden_source_and_expired(env):
    plain = _report(env, n=0)
    hidden = _report(env, n=1)
    chosen = _report(env, n=2)
    assert _admin_context(env, plain["id"])["picture"] is None       # no picture, ever

    a = _picture(env, hidden, hidden=1)
    b = _upload(env, chosen["id"], chosen["message_id"], image=_png(64, 48), report=1, source="chosen").json()
    size = lambda p: _one("SELECT bytes FROM ticket_attachments WHERE id = ?", (p["id"],))["bytes"]   # noqa: E731
    assert _admin_context(env, hidden["id"])["picture"] == {
        "id": a["id"], "url": a["url"], "width": 40, "height": 30, "bytes": size(a),
        "amounts_hidden": True, "source": "page"}
    assert _admin_context(env, chosen["id"])["picture"] == {
        "id": b["id"], "url": b["url"], "width": 64, "height": 48, "bytes": size(b),
        "amounts_hidden": False, "source": "chosen"}
    assert size(a) > 0

    # 180 days after it closed the picture is gone, and what it was is still said.
    for report in (hidden, chosen):
        _closed(report["id"], timedelta(days=181))
    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 2, "failed": 0}
    assert _admin_context(env, hidden["id"])["picture"] == {"expired": True, "amounts_hidden": True, "source": "page"}
    assert _admin_context(env, chosen["id"])["picture"] == {"expired": True, "amounts_hidden": False, "source": "chosen"}

    # A pointer whose row is gone reads as no picture.
    lost = _report(env, n=3)
    c = _picture(env, lost)
    _sql("DELETE FROM ticket_attachments WHERE id = ?", (c["id"],))
    assert _admin_context(env, lost["id"])["picture"] is None

    # The member's own thread is what it was: the picture reaches them through the attachments list alone.
    mine = env.client.get(f"/api/auth/tickets/{hidden['id']}").json()
    assert set(mine) == {"ticket", "messages"} and "picture" not in json.dumps(mine)


# ── Keeping: 180 days after the conversation closed ──────────────────────────

def test_sweep_deletes_file_and_row_180_days_after_close_and_marks_expired(env):
    old = _report(env, n=0)
    picture = _picture(env, old, hidden=1)
    beside = _upload(env, old["id"], old["message_id"]).json()                  # an ordinary screenshot on the same report
    form = create_ticket(env.who.member["id"], "From the form", "see this", "account")
    form_shot = _upload(env, form["id"], form["message_id"]).json()             # the Support form's screenshot
    env.fallback.mkdir()
    shutil.copy(env.folder / picture["filename"], env.fallback / picture["filename"])     # a copy in the other folder
    for ticket_id in (old["id"], form["id"]):
        _closed(ticket_id, timedelta(days=180, seconds=1))

    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 1, "failed": 0}

    assert _count("ticket_attachments", "id = ?", (picture["id"],)) == 0
    assert not (env.folder / picture["filename"]).exists() and not (env.fallback / picture["filename"]).exists()
    assert _pointer(old["id"]) == (None, "expired,redacted")
    # ⛔ Report pictures only (ruling R3-1): a screenshot attached through the Support form on an equally old closed
    # conversation stays, and so does an ordinary screenshot on the old report itself.
    assert _files(env.folder) == sorted([beside["filename"], form_shot["filename"]])
    assert _count("ticket_attachments") == 2
    env.who.as_("member")
    assert env.client.get(form_shot["url"]).status_code == 200 and env.client.get(picture["url"]).status_code == 404
    # A second night finds nothing left to do.
    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 0, "failed": 0}
    assert _pointer(old["id"]) == (None, "expired,redacted")


def test_sweep_keeps_day_179_open_and_reopened_conversations(env):
    made = {}
    for n, name in enumerate(("day 179", "to the second", "open", "in progress", "reopened", "closed again")):
        report = _report(env, n=n)
        made[name] = (report, _picture(env, report))
    _closed(made["day 179"][0]["id"], timedelta(days=179))
    _closed(made["to the second"][0]["id"], timedelta(days=180))                 # 180 days exactly is not yet "older than"
    _closed(made["open"][0]["id"], timedelta(days=400), status="open")           # never closed, however old
    _closed(made["in progress"][0]["id"], timedelta(days=400), status="in_progress")
    # Closed 400 days ago, then the member wrote again: the route reopens it.
    _closed(made["reopened"][0]["id"], timedelta(days=400))
    reply = env.client.post(f"/api/auth/tickets/{made['reopened'][0]['id']}/messages", json={"message": "Still broken"})
    assert reply.status_code == 200
    # Closed 400 days ago, reopened, and closed again today: the 180 days start over.
    _closed(made["closed again"][0]["id"], timedelta(days=400))
    env.client.post(f"/api/auth/tickets/{made['closed again'][0]['id']}/messages", json={"message": "Still broken"})
    env.client.post(f"/api/auth/tickets/{made['closed again'][0]['id']}/resolve")

    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 0, "failed": 0}

    assert _count("ticket_attachments") == 6 and len(_files(env.folder)) == 6
    for name, (report, picture) in made.items():
        assert _pointer(report["id"]) == (picture["id"], "picture"), name
    # A shorter keeping time is the caller's to ask for (two of the six are closed and older than 178 days), and
    # the limit is a limit: the oldest picture first, the rest the next time.
    assert att.sweep_expired(NOW, days=178, limit=1) == {"ok": True, "deleted": 1, "failed": 0}
    assert _pointer(made["day 179"][0]["id"]) == (None, "expired")
    assert _pointer(made["to the second"][0]["id"]) == (made["to the second"][1]["id"], "picture")
    assert att.sweep_expired(NOW, days=178) == {"ok": True, "deleted": 1, "failed": 0}
    assert _count("ticket_attachments") == 4


def test_sweep_keeps_the_row_when_the_file_will_not_go(env):
    stuck_report, fine_report = _report(env, n=0), _report(env, n=1)
    stuck, fine = _picture(env, stuck_report, hidden=1), _picture(env, fine_report)
    for report in (stuck_report, fine_report):
        _closed(report["id"], timedelta(days=200))
    # A name the operating system will not remove as a file: a folder stands where the file was.
    in_the_way = env.folder / stuck["filename"]
    in_the_way.unlink()
    in_the_way.mkdir()

    assert att.sweep_expired(NOW) == {"ok": False, "deleted": 1, "failed": 1}

    # The row and the pointer of the one that would not go are kept for the next night; the other one went.
    assert _count("ticket_attachments", "id = ?", (stuck["id"],)) == 1
    assert _pointer(stuck_report["id"]) == (stuck["id"], "picture,redacted")
    assert _count("ticket_attachments", "id = ?", (fine["id"],)) == 0 and _pointer(fine_report["id"]) == (None, "expired")

    in_the_way.rmdir()                                              # whatever held it is gone: a missing file is fine
    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 1, "failed": 0}
    assert _count("ticket_attachments") == 0 and _pointer(stuck_report["id"]) == (None, "expired,redacted")


def test_sweep_never_creates_the_folder(env):
    report = _report(env)
    # A stored picture whose folders are not there (a new machine, a volume that is not mounted): the row is
    # written by hand, because storing one through the route is what creates the folder.
    _sql("INSERT INTO ticket_attachments (id, ticket_id, message_id, user_id, filename, width, height, bytes) "
         "VALUES ('att-1', ?, ?, ?, 'gone.webp', 40, 30, 100)", (report["id"], report["message_id"], env.who.member["id"]))
    _sql("UPDATE report_context SET attachment_id = 'att-1', flags = 'picture' WHERE ticket_id = ?", (report["id"],))
    _closed(report["id"], timedelta(days=200))
    assert not env.folder.exists() and not env.fallback.exists()

    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 1, "failed": 0}

    assert not env.folder.exists() and not env.fallback.exists()    # nothing was made, not even a marker
    assert list(env.short.iterdir()) == [] and list(env.tmp.rglob(".writable")) == []
    assert _count("ticket_attachments") == 0 and _pointer(report["id"]) == (None, "expired")

    # A name that is not a plain file name is not one this module wrote: no path is built from it. (The folder is
    # there this time, so "../outside.webp" would resolve on every operating system.)
    env.folder.mkdir()
    outside = env.short / "outside.webp"
    outside.write_bytes(b"not ours")
    other = _report(env, n=1)
    _sql("INSERT INTO ticket_attachments (id, ticket_id, message_id, user_id, filename, width, height, bytes) "
         "VALUES ('att-2', ?, ?, ?, '../outside.webp', 40, 30, 100)", (other["id"], other["message_id"], env.who.member["id"]))
    _sql("UPDATE report_context SET attachment_id = 'att-2', flags = 'picture' WHERE ticket_id = ?", (other["id"],))
    _closed(other["id"], timedelta(days=200))
    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 1, "failed": 0}
    assert outside.read_bytes() == b"not ours"


def test_a_sweep_that_cannot_read_the_database_says_so_and_never_raises(env, monkeypatch):
    def locked():
        raise RuntimeError("database is locked")
    monkeypatch.setattr(att, "get_connection", locked)
    assert att.sweep_expired(NOW) == {"ok": False, "deleted": 0, "failed": 0}


def test_the_support_clock_runs_the_sweep_at_three_in_new_york(env):
    report = _report(env)
    picture = _picture(env, report)
    _closed(report["id"], timedelta(days=200))
    three = datetime(2026, 12, 26, 8, 0, tzinfo=timezone.utc)       # a Saturday, 03:00 in New York

    assert support_digest.tick(three - timedelta(minutes=5), {}) == {}
    assert _count("ticket_attachments") == 1
    assert support_digest.tick(three, {}) == {"sweep": {"ok": True, "deleted": 1, "failed": 0, "swept": True}}
    assert _count("ticket_attachments") == 0 and not (env.folder / picture["filename"]).exists()
    assert _pointer(report["id"]) == (None, "expired")


# ── The off switch ───────────────────────────────────────────────────────────

def test_the_options_route_answers_the_picture_switch_as_it_is_set_right_now(env, monkeypatch):
    door = "/api/auth/reports/options"
    # The same answer carries the recording's switch (tests/test_support_recordings.py): unset here, so "on".
    monkeypatch.delenv("SUPPORT_RECORDING_MODE", raising=False)
    assert env.client.get(door).json() == {"picture": "auto", "recording": "on"}       # unset is auto
    for value, mode in (("auto", "auto"), ("button", "button"), ("off", "off"), (" OFF ", "off"), ("Button", "button"),
                        ("", "auto"), ("   ", "auto"),
                        ("on", "button"), ("1", "button"), ("0", "button"), ("true", "button"), ("automatic", "button")):
        monkeypatch.setenv(att.PICTURE_MODE_ENV, value)             # read per call: no restart between these
        assert env.client.get(door).json() == {"picture": mode, "recording": "on"}, repr(value)
        assert att.picture_mode() == mode
    assert att.PICTURE_MODE_ENV == "SUPPORT_PICTURE_MODE"

    # Any signed-in member, with or without a plan; nobody without a session.
    monkeypatch.setenv(att.PICTURE_MODE_ENV, "off")
    for who in ("member", "other", "smoke", "admin"):
        env.who.as_(who)
        assert env.client.get(door).json() == {"picture": "off", "recording": "on"}, who
    app.dependency_overrides.clear()
    assert env.client.get(door).status_code == 401


def test_off_refuses_a_report_picture_at_the_server_and_leaves_ordinary_attachments_alone(env, monkeypatch):
    report = _report(env, n=71)
    monkeypatch.setenv(att.PICTURE_MODE_ENV, "off")
    r = _upload(env, report["id"], report["message_id"], report=1)
    assert r.status_code == 403 and r.json()["detail"] == "Pictures are turned off for now"
    assert _pointer(report["id"])[0] is None and _count("ticket_attachments") == 0  # nothing decoded, nothing stored

    # The Support form's own screenshot is not a report picture: the switch does not touch it.
    assert _upload(env, report["id"], report["message_id"]).status_code == 200
    assert _count("ticket_attachments") == 1 and _pointer(report["id"])[0] is None

    # Button and auto are what the panel offers; the server takes the picture under both.
    for n, value in ((72, "button"), (73, "auto")):
        monkeypatch.setenv(att.PICTURE_MODE_ENV, value)
        again = _report(env, n=n, message=f"The chart froze again {n}")
        assert _picture(env, again)["created"] is True, value


# ── The context's "shot" ─────────────────────────────────────────────────────

def test_the_context_keeps_shot_only_as_one_of_its_six_words(env):
    words = ("page", "chosen", "removed", "slow", "unavailable", "none")
    assert report_context.SHOT_WORDS == words
    for word in words:
        assert report_context.clean_context({"shot": word}) == {"v": 1, "shot": word}
    for other in ("PAGE", "page ", "auto", "button", "off", "", "taken", 1, True, None, ["page"], {"page": 1}, 0.5):
        assert report_context.clean_context({"shot": other}) == {"v": 1}, repr(other)

    # Through the door: stored with the rest of what the browser sent, and in the admin's "What was sent".
    kept = _report(env, n=0, context={**CONTEXT, "shot": "slow"})
    dropped = _report(env, n=1, context={**CONTEXT, "shot": "a word nobody declared"})
    stored = lambda r: json.loads(_one("SELECT client_json FROM report_context WHERE ticket_id = ?", (r["id"],))["client_json"])   # noqa: E731
    assert stored(kept) == {**CONTEXT, "shot": "slow"} and stored(dropped) == CONTEXT
    assert _admin_context(env, kept["id"])["client"]["shot"] == "slow"
    # It says what the panel held, not what is stored: the picture is the pointer's to say.
    assert _admin_context(env, kept["id"])["picture"] is None


# ── Account deletion ─────────────────────────────────────────────────────────

def test_account_deletion_removes_a_report_picture_file_and_row(env, monkeypatch):
    from api.routers import avatar
    from api.services import account_deletion as ad, account_tombstones as tombstones
    from api.services.journal_two.broker import service as broker
    monkeypatch.delenv("AUTHDB_BACKUP_ENABLED", raising=False)
    monkeypatch.setenv(tombstones.LOCAL_STORE_ENV, str(env.tmp / "tombstones"))
    monkeypatch.setenv("TRADES_FILE", str(env.tmp / "trades.json"))
    monkeypatch.setattr(avatar, "AVATAR_DIR", env.tmp / "avatars")
    monkeypatch.setattr(ad, "_stripe", lambda: None)
    monkeypatch.setattr(broker, "purge_on_account_deletion", lambda uid, conn: {})

    mine = _report(env, n=0)
    picture = _picture(env, mine, hidden=1)
    env.who.as_("other")
    theirs = _report(env, n=1)
    kept = _picture(env, theirs)

    conn = get_connection()
    try:
        report = ad.delete_account_now(conn, env.who.member["id"], actor="test")
    finally:
        conn.close()

    assert report["deleted"] is True and report["files"]["ok"] is True and report["files"]["support_attachments"] == 1
    assert not (env.folder / picture["filename"]).exists()
    assert _count("ticket_attachments", "id = ?", (picture["id"],)) == 0
    assert _pointer(mine["id"]) is None and _count("support_tickets", "id = ?", (mine["id"],)) == 0
    # Nobody else's picture is touched: the file, the row and the pointer.
    assert _files(env.folder) == [kept["filename"]] and _count("ticket_attachments") == 1
    assert _pointer(theirs["id"]) == (kept["id"], "picture")

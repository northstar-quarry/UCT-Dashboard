"""
The short screen recording a problem report can carry (the server half).

A report can carry ONE recording beside its ONE picture. It is stored as it came (there is no video tool on the
server), under the report's FIRST message, in the pictures' folder, with a row of its own. Pinned here:

- the off switch: SUPPORT_RECORDING_MODE, answered by GET /api/auth/reports/options beside the picture's, which
  is what it was; only "on" and "off" are words, and a typing mistake is off;
- the upload stores WebM and MP4 by what the file's first bytes say, never by what the browser claimed, and
  refuses anything else, anything over 15 MB, and anybody without a session before a byte is read;
- only under the first message of the caller's own report; ONCE: a repeat stores nothing and answers with the
  first recording, and the loser of two uploads that raced removes its own file;
- with the switch off the server refuses it (403) and the picture is not affected;
- who opens a recording: the member who owns the conversation and a real admin. The synthetic smoke account, an
  admin by role, and any other member get a 404;
- the file is served as the stored video type with headers that let it run nothing, and answers Range requests
  (a video element seeks with them) without being compressed on the way out;
- the admin's thread says what recording went, whether amounts were hidden in it, and when it has expired;
- the sweep: a recording goes 180 days after its conversation closed (file, row, the word on the context row),
  nothing goes early, a file that will not go keeps its row, no folder is ever created, and it rides the
  pictures' 03:00 job;
- account deletion removes a report's recording, file and row.

Every address here is made up (the m@local.dev style); every recording is a few bytes typed in this file.
"""

import json
import logging
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import auth as auth_router
from api.routers.auth import get_current_user
from api.services import (auth_db, client_errors, support_attachments as att, support_digest,
                          support_recordings as rec)
from api.services.auth_db import get_connection
from api.services.auth_service import add_ticket_message, create_ticket, create_user

NOW = datetime(2026, 12, 24, 9, 0, tzinfo=timezone.utc)          # 04:00 in New York: inside the sweep's window
NOT_FOUND = "Report not found"
FIRST_ONLY = "A report" + chr(0x2019) + "s recording goes with its first message"
OFF = "Recordings are turned off for now"
TOO_BIG = "Recording must be under 15 MB"
UNREADABLE = "That recording could not be read."
CONTEXT = {"v": 1, "page": {"path": "/charts", "name": "Charts"}, "symbol": "NVDA", "timeframe": "1D"}

# Two recordings, typed by hand: the container's opening bytes, then filler. Nothing here plays.
EBML = bytes((0x1A, 0x45, 0xDF, 0xA3))
WEBM = EBML + bytes(n % 251 for n in range(4092))                 # 4096 bytes: WebM / Matroska
MP4 = bytes((0, 0, 0, 0x18)) + b"ftypmp42" + bytes(n % 13 for n in range(600))
SHAPE = {"id", "url", "bytes", "seconds", "mime", "amounts_hidden", "message_id"}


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
    monkeypatch.delenv(rec.RECORDING_MODE_ENV, raising=False)
    # ⛔ BOTH folders are temporary, and they are the PICTURES' two folders: a recording has none of its own.
    short = tmp_path_factory.mktemp("r")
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


def _report(env, n=0, message="The chart froze at the open", **over):
    body = {"kind": "problem", "message": message, "token": f"draft-token-{n:08d}", "context": CONTEXT}
    body.update(over)
    r = env.client.post("/api/auth/reports", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _upload(env, ticket_id, message_id, video=WEBM, name="screen.webm", kind="video/webm", **query):
    return env.client.post(f"/api/auth/tickets/{ticket_id}/messages/{message_id}/recording", params=query,
                           files={"file": (name, video, kind)})


def _recording(env, report, **kw):
    """The report's recording, uploaded the way the panel does it."""
    r = _upload(env, report["id"], report["message_id"], **kw)
    assert r.status_code == 200, r.text
    return r.json()


def _name(recording):
    return recording["url"].rsplit("/", 1)[1]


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


def _word(ticket_id):
    """What the report's context row says about a recording that is gone."""
    row = _one("SELECT recording_flags FROM report_context WHERE ticket_id = ?", (ticket_id,))
    return row["recording_flags"] if row else None


def _files(folder):
    return sorted(p.name for p in folder.iterdir() if p.suffix in (".webm", ".mp4")) if folder.exists() else []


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


# ── The off switch ───────────────────────────────────────────────────────────

def test_the_mode_is_on_unless_it_says_off_and_a_typing_mistake_is_off(env, monkeypatch):
    door = "/api/auth/reports/options"
    assert env.client.get(door).json() == {"picture": "auto", "recording": "on"}      # unset is on
    for value, mode in (("on", "on"), (" ON ", "on"), ("", "on"), ("   ", "on"), ("off", "off"), (" Off ", "off"),
                        ("of", "off"), ("onn", "off"), ("0", "off"), ("1", "off"), ("true", "off"), ("yes", "off"),
                        ("auto", "off"), ("button", "off")):
        monkeypatch.setenv(rec.RECORDING_MODE_ENV, value)           # read per call: no restart between these
        assert rec.recording_mode() == mode, repr(value)
        assert env.client.get(door).json() == {"picture": "auto", "recording": mode}, repr(value)
    assert rec.RECORDING_MODE_ENV == "SUPPORT_RECORDING_MODE"

    # The two switches are separate, and "picture" answers what it always answered.
    monkeypatch.setenv(rec.RECORDING_MODE_ENV, "off")
    monkeypatch.setenv(att.PICTURE_MODE_ENV, "button")
    assert env.client.get(door).json() == {"picture": "button", "recording": "off"}
    monkeypatch.setenv(rec.RECORDING_MODE_ENV, "on")
    monkeypatch.setenv(att.PICTURE_MODE_ENV, "off")
    assert env.client.get(door).json() == {"picture": "off", "recording": "on"}

    # Any signed-in member, with or without a plan; nobody without a session.
    for who in ("member", "other", "smoke", "admin"):
        env.who.as_(who)
        assert env.client.get(door).json()["recording"] == "on", who
    app.dependency_overrides.clear()
    assert env.client.get(door).status_code == 401


def test_the_switch_is_in_the_ledger_as_on_by_default():
    ledger = json.loads((Path(__file__).resolve().parents[1] / "docs" / "feature_flags.json").read_text(encoding="utf-8"))
    row = ledger["knobs"][rec.RECORDING_MODE_ENV]
    assert (row["repo"], row["status"], row["where"], row["default"]) == ("uct-dashboard", "armed", [], "unset = on")
    assert "recording_mode" in row["read_at"] and any(v.startswith("off = ") for v in row["values"])
    assert rec.RECORDING_MODE_ENV not in ledger["flags"]


def test_off_refuses_a_recording_at_the_server_and_leaves_the_picture_alone(env, monkeypatch):
    report = _report(env, n=71)
    monkeypatch.setenv(rec.RECORDING_MODE_ENV, "off")
    r = _upload(env, report["id"], report["message_id"])
    assert (r.status_code, r.json()["detail"]) == (403, OFF)
    assert _count("report_recordings") == 0 and _files(env.folder) == []      # nothing stored
    assert env.client.get(f"/api/auth/tickets/{report['id']}/recording").json() == {"recording": None}

    # A typing mistake is off at the server too.
    monkeypatch.setenv(rec.RECORDING_MODE_ENV, "onn")
    assert _upload(env, report["id"], report["message_id"]).status_code == 403

    # The picture has its own switch: it is taken while recordings are off.
    monkeypatch.setenv(rec.RECORDING_MODE_ENV, "off")
    from PIL import Image
    import io
    png = io.BytesIO()
    Image.new("RGB", (40, 30), (200, 30, 30)).save(png, format="PNG")
    picture = env.client.post(f"/api/auth/tickets/{report['id']}/messages/{report['message_id']}/attachments",
                              params={"report": 1}, files={"file": ("page.png", png.getvalue(), "image/png")})
    assert picture.status_code == 200 and picture.json()["created"] is True

    # And a recording is taken while pictures are off.
    monkeypatch.setenv(rec.RECORDING_MODE_ENV, "on")
    monkeypatch.setenv(att.PICTURE_MODE_ENV, "off")
    assert _recording(env, report)["created"] is True
    # A recording stored before the switch was thrown is still there to be played.
    monkeypatch.setenv(rec.RECORDING_MODE_ENV, "off")
    held = env.client.get(f"/api/auth/tickets/{report['id']}/recording").json()["recording"]
    assert env.client.get(held["url"]).status_code == 200


# ── The upload ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("video, mime, ext", [(WEBM, "video/webm", "webm"), (MP4, "video/mp4", "mp4")],
                         ids=["webm", "mp4"])
def test_upload_stores_the_file_as_it_came_under_the_type_its_first_bytes_name(env, video, mime, ext):
    report = _report(env)

    # The browser's claim and the file's name are wrong on purpose: neither is read.
    body = _recording(env, report, video=video, name="../../holiday.exe", kind="application/x-msdownload",
                      hidden=1, seconds=12)

    assert set(body) == SHAPE | {"created"}
    stored = _one("SELECT * FROM report_recordings WHERE ticket_id = ?", (report["id"],))
    assert body == {"id": stored["id"], "url": f"/api/auth/tickets/{report['id']}/recordings/{stored['filename']}",
                    "bytes": len(video), "seconds": 12, "mime": mime, "amounts_hidden": True,
                    "message_id": report["message_id"], "created": True}
    assert (stored["message_id"], stored["user_id"], stored["mime"], stored["bytes"], stored["seconds"],
            stored["amounts_hidden"]) == (report["message_id"], env.who.member["id"], mime, len(video), 12, 1)
    # The name is the member, the conversation and a random part, with the stored type's ending: nothing of the
    # browser's.
    start = f"{env.who.member['id']}_{report['id']}_"
    assert stored["filename"].startswith(start) and stored["filename"].endswith("." + ext)
    random_part = stored["filename"][len(start):-len(ext) - 1]
    assert len(random_part) == 32 and set(random_part) <= set("0123456789abcdef")
    assert "holiday" not in stored["filename"] and "exe" not in stored["filename"]
    # Byte for byte what was sent, in the pictures' folder.
    assert _files(env.folder) == [stored["filename"]]
    assert (env.folder / stored["filename"]).read_bytes() == video
    assert _word(report["id"]) == ""


@pytest.mark.parametrize("query, hidden, seconds", [
    ({}, False, 0),                                                # neither said
    ({"hidden": 1, "seconds": 35}, True, 35),
    ({"hidden": 0, "seconds": 1}, False, 1),
    ({"hidden": 2}, False, 0),                                     # only 1 says the amounts were hidden
    ({"seconds": 36}, False, 35),                                  # clamped: the panel stops at 30, give or take
    ({"seconds": 86400}, False, 35),
    ({"seconds": -4}, False, 0),
    ({"seconds": "12.9"}, False, 12),                              # a browser's duration is rarely a whole number
    ({"seconds": "soon"}, False, 0),                               # unreadable is 0, never a refusal
    ({"seconds": "nan"}, False, 0),
    ({"seconds": "inf"}, False, 0),
    ({"seconds": ""}, False, 0),
], ids=["nothing said", "hidden, 35", "not hidden, 1", "hidden is 1 or it is not", "36", "a day", "negative",
        "a fraction", "a word", "nan", "inf", "empty"])
def test_hidden_and_seconds_are_kept_for_display_and_never_refuse_the_upload(env, query, hidden, seconds):
    report = _report(env)
    body = _recording(env, report, **query)
    assert (body["amounts_hidden"], body["seconds"], body["created"]) == (hidden, seconds, True)
    assert rec.MAX_SECONDS == 35


def test_clean_seconds_and_the_container_read():
    assert [rec.clean_seconds(v) for v in (None, "", "x", 0, 1, 35, 36, -1, 7.9, "7.9", " 20 ", True, [3], "1e9")] == [
        0, 0, 0, 0, 1, 35, 35, 0, 7, 7, 20, 0, 0, 35]
    assert rec.container(WEBM) == "video/webm" and rec.container(MP4) == "video/mp4"
    assert rec.container(EBML) == "video/webm"                      # the four bytes are the whole test
    assert rec.container(bytes(4) + b"ftyp") == "video/mp4"
    for other in (b"", EBML[:3], bytes((0x1A, 0x45, 0xDF, 0xA4)), bytes(3) + b"ftyp" + bytes(8), bytes(5) + b"ftyp",
                  bytes(4) + b"ftyP", bytes(4) + b"fty", b"ftyp" + bytes(8), b"RIFF" + bytes(4) + b"AVI ",
                  b"\x89PNG\r\n\x1a\n" + bytes(16), b"GIF89a" + bytes(16), b"<html><script>alert(1)</script>",
                  b"%PDF-1.7 " + bytes(16)):
        assert rec.container(other) is None, other[:12]
    assert rec.EXTENSIONS == {"video/webm": "webm", "video/mp4": "mp4"}


@pytest.mark.parametrize("video", [b"\x89PNG\r\n\x1a\n" + bytes(64), b"<html><script>alert(1)</script></html>",
                                   EBML[:3] + bytes(64), bytes(3) + b"ftyp" + bytes(64), b"", b"GIF89a" + bytes(64)],
                         ids=["a picture", "a page", "three of the four bytes", "ftyp one byte early", "empty", "a gif"])
def test_a_file_that_is_neither_container_is_refused_whatever_it_claims(env, video):
    report = _report(env)
    r = _upload(env, report["id"], report["message_id"], video=video, name="screen.webm", kind="video/webm")
    assert (r.status_code, r.json()["detail"]) == (400, UNREADABLE)
    assert _count("report_recordings") == 0 and _files(env.folder) == []
    assert env.client.get(f"/api/auth/tickets/{report['id']}/recording").json() == {"recording": None}
    # The report can still be given a real one.
    assert _recording(env, report)["created"] is True


def test_over_the_cap_is_refused_with_its_own_sentence(env, monkeypatch):
    assert rec.MAX_RECORDING_BYTES == 15 * 1024 * 1024 and rec.TOO_BIG_SENTENCE == TOO_BIG
    assert auth_router._recording_cap() == rec.MAX_RECORDING_BYTES and auth_router._recording_sentence() == TOO_BIG
    report = _report(env)
    saves = []
    real_save = rec.save_recording
    monkeypatch.setattr(rec, "save_recording", lambda *a, **k: saves.append(a) or real_save(*a, **k))
    # The cap is read per request from the one constant, so a smaller one here is the real machinery at work.
    monkeypatch.setattr(rec, "MAX_RECORDING_BYTES", 2000)

    # The file is over its own cap by one byte (the body is still inside the multipart allowance).
    over = _upload(env, report["id"], report["message_id"], video=EBML + bytes(1997))
    assert (over.status_code, over.json()["detail"]) == (413, TOO_BIG)
    # A body far over the cap says so in its length and is refused before a byte of it is read.
    far = _upload(env, report["id"], report["message_id"], video=EBML + bytes(200_000))
    assert (far.status_code, far.json()["detail"]) == (413, TOO_BIG)
    # The same body with no length declared (chunked): counted while it is read, and stopped.
    boundary = "recordingboundary"
    head = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="screen.webm"\r\n'
            "Content-Type: video/webm\r\n\r\n").encode()

    def parts():
        yield head + EBML
        for _ in range(40):
            yield bytes(5000)
        yield f"\r\n--{boundary}--\r\n".encode()
    chunked = env.client.post(f"/api/auth/tickets/{report['id']}/messages/{report['message_id']}/recording",
                              content=parts(), headers={"content-type": f"multipart/form-data; boundary={boundary}"})
    assert (chunked.status_code, chunked.json()["detail"]) == (413, TOO_BIG)
    assert saves == [] and _count("report_recordings") == 0 and _files(env.folder) == []

    # At the cap exactly it is taken.
    at = _upload(env, report["id"], report["message_id"], video=EBML + bytes(1996))
    assert at.status_code == 200 and at.json()["bytes"] == 2000

    # A direct caller is held to the same cap, in the same words.
    with pytest.raises(ValueError, match=TOO_BIG):
        rec.save_recording(env.who.member["id"], report["id"], report["message_id"], EBML + bytes(1997))


def test_nobody_without_a_session_uploads_or_reads(env):
    report = _report(env)
    recording = _recording(env, report)
    app.dependency_overrides.clear()
    assert _upload(env, report["id"], report["message_id"]).status_code == 401
    assert env.client.get(f"/api/auth/tickets/{report['id']}/recording").status_code == 401
    assert env.client.get(recording["url"]).status_code == 401
    assert _count("report_recordings") == 1 and _files(env.folder) == [_name(recording)]


def test_recording_only_on_the_first_message_of_the_callers_own_report(env, monkeypatch):
    saves = []
    real_save = rec.save_recording
    monkeypatch.setattr(rec, "save_recording", lambda *a, **k: saves.append(a) or real_save(*a, **k))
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
        r = _upload(env, ticket_id, message_id, hidden=1, seconds=9)
        assert (r.status_code, r.json()["detail"]) == (status, detail), (ticket_id, message_id)
    # An admin is not the member: the team does not put a recording on a member's report.
    env.who.as_("admin")
    assert _upload(env, report["id"], report["message_id"]).status_code == 404
    env.who.as_("smoke")
    assert _upload(env, report["id"], report["message_id"]).status_code == 404
    assert saves == []                                              # refused before anything was stored
    assert _count("report_recordings") == 0 and _files(env.folder) == []
    # None of the member sentences says "ticket", and none uses a dash as punctuation.
    for sentence in (FIRST_ONLY, NOT_FOUND, OFF, TOO_BIG, UNREADABLE):
        assert "ticket" not in sentence.lower() and not set(sentence) & {"-", chr(0x2013), chr(0x2014)}, sentence


def test_a_second_recording_answers_the_first_and_leaves_one_file_on_disk(env, monkeypatch):
    report = _report(env)
    first = _recording(env, report, hidden=1, seconds=12)

    saves = []
    real_save = rec.save_recording
    monkeypatch.setattr(rec, "save_recording", lambda *a, **k: saves.append(a) or real_save(*a, **k))
    # A retry after a timeout whose first try did arrive: another file, other values. Nothing of it is kept.
    again = _upload(env, report["id"], report["message_id"], video=MP4, hidden=0, seconds=30)

    assert again.status_code == 200 and again.json() == {**first, "created": False}
    assert saves == []                                              # not read into the store at all
    assert _count("report_recordings") == 1 and _files(env.folder) == [_name(first)]
    assert (env.folder / _name(first)).read_bytes() == WEBM

    # A direct caller that asks again gets the first too, and writes nothing.
    row, created = real_save(env.who.member["id"], report["id"], report["message_id"], MP4)
    assert (row["id"], created) == (first["id"], False) and _files(env.folder) == [_name(first)]

    # Two uploads at the same moment: both found no recording, both wrote a file, and the table takes one row a
    # report. The loser removes its OWN file, and its answer is the winner's recording.
    monkeypatch.setattr(auth_router, "_report_recording_slot", lambda ticket_id: (True, None))
    looks, removed = [], []
    real_row, real_remove = rec._stored_row, att._remove_stored_file

    def nothing_yet_the_first_time(conn, ticket_id):
        looks.append(ticket_id)
        return None if len(looks) == 1 else real_row(conn, ticket_id)

    monkeypatch.setattr(rec, "_stored_row", nothing_yet_the_first_time)
    monkeypatch.setattr(att, "_remove_stored_file", lambda name: removed.append(name) or real_remove(name))
    raced = _upload(env, report["id"], report["message_id"], video=MP4, seconds=30)

    assert raced.status_code == 200 and raced.json() == {**first, "created": False}
    assert len(saves) == 1 and len(looks) == 2                      # this one WAS written, then taken back
    assert len(removed) == 1 and removed[0] != _name(first) and removed[0].endswith(".mp4")
    assert _count("report_recordings") == 1 and _files(env.folder) == [_name(first)]
    assert _files(env.fallback) == []


def test_a_write_that_fails_part_way_leaves_no_file_and_no_row(env, monkeypatch):
    """A full volume stops the write part way: the part that was written is taken back, so nothing is left that no
    row names (no sweep would ever find it), and a second try starts clean."""
    report = _report(env)
    real_write = Path.write_bytes
    written = []

    def half_then_full(self, data):
        real_write(self, data[: len(data) // 2])
        written.append((self.suffix, self.exists()))
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(Path, "write_bytes", half_then_full)
    with pytest.raises(OSError):
        rec.save_recording(env.who.member["id"], report["id"], report["message_id"], WEBM)
    assert written == [(".webm", True)]                             # CONTROL: a part of it WAS on the disk
    assert _files(env.folder) == [] and _files(env.fallback) == []
    assert _count("report_recordings") == 0

    monkeypatch.setattr(Path, "write_bytes", real_write)
    again = _recording(env, report, seconds=5)
    assert _count("report_recordings") == 1 and _files(env.folder) == [_name(again)]
    assert (env.folder / _name(again)).read_bytes() == WEBM


def test_one_row_a_report_is_the_tables_own_rule(env):
    report = _report(env)
    first = _recording(env, report)
    conn = get_connection()
    try:
        columns = {r["name"]: (r["type"], r["notnull"], r["pk"]) for r in conn.execute("PRAGMA table_info(report_recordings)")}
        keys = {(r["from"], r["table"], (r["on_delete"] or "").upper()) for r in conn.execute("PRAGMA foreign_key_list(report_recordings)")}
        context = [r["name"] for r in conn.execute("PRAGMA table_info(report_context)")]
    finally:
        conn.close()
    assert columns == {
        "id": ("TEXT", 0, 1), "ticket_id": ("TEXT", 1, 0), "message_id": ("TEXT", 1, 0), "user_id": ("TEXT", 1, 0),
        "filename": ("TEXT", 1, 0), "mime": ("TEXT", 1, 0), "bytes": ("INTEGER", 1, 0), "seconds": ("INTEGER", 1, 0),
        "amounts_hidden": ("INTEGER", 1, 0), "created_at": ("TIMESTAMP", 1, 0)}
    # The declared keys are what an account deletion follows to the row.
    assert keys == {("ticket_id", "support_tickets", "CASCADE"), ("message_id", "ticket_messages", "CASCADE"),
                    ("user_id", "users", "NO ACTION")}
    assert context[-1] == "recording_flags"
    import sqlite3
    with pytest.raises(sqlite3.IntegrityError):
        _sql("INSERT INTO report_recordings (id, ticket_id, message_id, user_id, filename, mime, bytes) "
             "VALUES ('second', ?, ?, ?, 'second.webm', 'video/webm', 4)",
             (report["id"], report["message_id"], env.who.member["id"]))
    assert _count("report_recordings") == 1 and _one("SELECT id FROM report_recordings")["id"] == first["id"]


def test_a_context_table_from_before_recordings_gets_its_column_once(env):
    report = _report(env)
    # The table as it stood before this change: the same columns without the last one.
    _sql("ALTER TABLE report_context DROP COLUMN recording_flags")
    _sql("DROP TABLE report_recordings")
    # A database in that state has no recording to show, to sweep or to delete, and says so without an error.
    assert rec.get_recording(report["id"]) is None and rec.report_recording_said(report["id"]) is None
    assert rec.stored_file(report["id"], "x.webm") is None and rec.delete_recording(report["id"]) is False
    assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 0, "failed": 0}
    assert _admin_context(env, report["id"])["recording"] is None

    for _ in range(2):                                              # start-up runs it every time
        conn = get_connection()
        try:
            auth_db._migrate_support_reports(conn)
        finally:
            conn.close()
    assert _word(report["id"]) == "" and _count("report_recordings") == 0
    assert _recording(env, report)["created"] is True


def test_the_upload_has_its_own_limit_of_twenty_an_hour(env):
    report = _report(env)
    for n in range(20):
        assert _upload(env, "no-such-conversation", report["message_id"]).status_code == 404, n
    assert _upload(env, report["id"], report["message_id"]).status_code == 429
    assert _count("report_recordings") == 0
    # The count is the recordings' own: reading one and sending a picture are not held back by it.
    assert env.client.get(f"/api/auth/tickets/{report['id']}/recording").status_code == 200
    plain = env.client.post(f"/api/auth/tickets/{report['id']}/messages/{report['message_id']}/attachments",
                            files={"file": ("page.png", b"not an image", "image/png")})
    assert plain.status_code == 400                                 # refused for what it is, not for the limit


# ── Who opens a recording ────────────────────────────────────────────────────

def test_member_and_real_admin_open_it_and_smoke_and_another_member_do_not(env):
    report = _report(env)
    door = f"/api/auth/tickets/{report['id']}/recording"
    assert env.client.get(door).json() == {"recording": None}       # the owner, before there is one
    recording = _recording(env, report, hidden=1, seconds=18)
    said = {k: v for k, v in recording.items() if k != "created"}
    assert set(said) == SHAPE and said["message_id"] == report["message_id"]

    for who in ("member", "admin"):
        env.who.as_(who)
        assert env.client.get(door).json() == {"recording": said}, who
        served = env.client.get(recording["url"])
        assert (served.status_code, served.content) == (200, WEBM), who
        assert served.headers["content-type"] == "video/webm", who

    # The smoke account is an admin by role. It is answered like the member next door: a 404 on both doors.
    for who in ("smoke", "other"):
        env.who.as_(who)
        refused = env.client.get(door)
        assert (refused.status_code, refused.json()["detail"]) == (404, NOT_FOUND), who
        assert env.client.get(recording["url"]).status_code == 404, who
    # A conversation that is not there is a 404 for everybody, an admin included.
    for who in ("member", "admin"):
        env.who.as_(who)
        assert env.client.get("/api/auth/tickets/no-such-conversation/recording").status_code == 404, who
        assert env.client.get(f"/api/auth/tickets/no-such-conversation/recordings/{_name(recording)}").status_code == 404, who

    # What any other member gets includes their OWN report's recording.
    env.who.as_("smoke")
    own = _report(env, n=1)
    own_recording = _recording(env, own, video=MP4)
    assert env.client.get(f"/api/auth/tickets/{own['id']}/recording").json()["recording"]["id"] == own_recording["id"]
    assert env.client.get(own_recording["url"]).status_code == 200

    # The name must be the one this conversation's row holds: another report's file is not served through it,
    # and neither is anything else in the folder or outside it.
    env.who.as_("admin")
    (env.folder / "loose.webm").write_bytes(WEBM)
    outside = env.short / "outside.webm"
    outside.write_bytes(WEBM)
    for name in (_name(own_recording), "loose.webm", "..%2Foutside.webm", "..%5Coutside.webm", "..", ".writable"):
        assert env.client.get(f"/api/auth/tickets/{report['id']}/recordings/{name}").status_code == 404, name
    assert rec.stored_file(report["id"], "../outside.webm") is None
    # A row edited by hand to point outside the folder is still not followed.
    _sql("UPDATE report_recordings SET filename = '../outside.webm' WHERE id = ?", (recording["id"],))
    assert rec.stored_file(report["id"], "../outside.webm") is None
    _sql("UPDATE report_recordings SET filename = ?, mime = 'text/html' WHERE id = ?", (_name(recording), recording["id"]))
    assert rec.stored_file(report["id"], _name(recording)) is None   # never served under a type we did not store


def test_the_file_is_served_as_a_video_that_can_run_nothing(env):
    webm = _recording(env, _report(env, n=0))
    mp4 = _recording(env, _report(env, n=1), video=MP4)
    for recording, mime, name, sent in ((webm, "video/webm", "recording.webm", WEBM), (mp4, "video/mp4", "recording.mp4", MP4)):
        served = env.client.get(recording["url"])
        assert (served.status_code, served.content) == (200, sent)
        assert served.headers["content-type"] == mime
        assert served.headers["cache-control"] == "private, no-store"
        assert served.headers["x-content-type-options"] == "nosniff"
        assert served.headers["content-disposition"] == f'inline; filename="{name}"'
        assert served.headers["content-security-policy"] == "default-src 'none'; sandbox"
        assert served.headers["accept-ranges"] == "bytes" and served.headers["content-length"] == str(len(sent))


def test_a_range_request_gets_that_part_and_is_never_compressed(env):
    recording = _recording(env, _report(env))
    url, size = recording["url"], len(WEBM)
    from api.main import _is_gzip_exempt
    assert _is_gzip_exempt(url) and not _is_gzip_exempt(f"/api/auth/tickets/{recording['id']}/recording")
    assert not _is_gzip_exempt(f"/api/auth/tickets/{recording['id']}/attachments/a.webp")

    # A browser that takes gzip for everything else: the whole file comes as it is stored.
    whole = env.client.get(url, headers={"Accept-Encoding": "gzip"})
    assert (whole.status_code, whole.content) == (200, WEBM) and "content-encoding" not in whole.headers

    # A video element seeking: 206, the part asked for, and where it sits in the file.
    for asked, first, last in (("bytes=1000-2999", 1000, 2999), ("bytes=0-0", 0, 0), ("bytes=4000-", 4000, size - 1),
                               ("bytes=-96", size - 96, size - 1), ("bytes=0-99999", 0, size - 1)):
        part = env.client.get(url, headers={"Range": asked, "Accept-Encoding": "gzip"})
        assert part.status_code == 206, asked
        assert part.content == WEBM[first:last + 1], asked
        assert part.headers["content-range"] == f"bytes {first}-{last}/{size}", asked
        assert part.headers["content-length"] == str(last - first + 1), asked
        assert "content-encoding" not in part.headers, asked
        assert part.headers["content-type"] == "video/webm" and part.headers["x-content-type-options"] == "nosniff"
        assert part.headers["content-security-policy"] == "default-src 'none'; sandbox"
    # A part that starts past the end cannot be given.
    past = env.client.get(url, headers={"Range": f"bytes={size}-"})
    assert past.status_code == 416 and past.headers["content-range"] == f"*/{size}"
    # A stranger's Range request is a stranger's request.
    env.who.as_("other")
    assert env.client.get(url, headers={"Range": "bytes=0-9"}).status_code == 404


# ── What the team is told ────────────────────────────────────────────────────

def test_admin_thread_says_the_recording_whether_amounts_were_hidden_and_when_it_expired(env):
    plain, hidden, shown = _report(env, n=0), _report(env, n=1), _report(env, n=2)
    assert _admin_context(env, plain["id"])["recording"] is None    # no recording, ever

    a = _recording(env, hidden, hidden=1, seconds=21)
    b = _recording(env, shown, video=MP4, seconds=4)
    assert _admin_context(env, hidden["id"])["recording"] == {
        "id": a["id"], "url": a["url"], "bytes": len(WEBM), "seconds": 21, "mime": "video/webm",
        "amounts_hidden": True, "message_id": hidden["message_id"]}
    assert _admin_context(env, shown["id"])["recording"] == {
        "id": b["id"], "url": b["url"], "bytes": len(MP4), "seconds": 4, "mime": "video/mp4",
        "amounts_hidden": False, "message_id": shown["message_id"]}
    # Every other key of "What was sent" is what it was: the recording is one key more.
    context = _admin_context(env, hidden["id"])
    assert set(context) == {"page_path", "page_name", "symbol", "timeframe", "build_id", "client", "server", "flags",
                            "picture", "recording"}
    assert (context["flags"], context["picture"]) == ("", None)

    # 180 days after it closed the recording is gone, and what it was is still said.
    for report in (hidden, shown):
        _closed(report["id"], timedelta(days=181))
    assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 2, "failed": 0}
    assert _admin_context(env, hidden["id"])["recording"] == {"expired": True, "amounts_hidden": True}
    assert _admin_context(env, shown["id"])["recording"] == {"expired": True, "amounts_hidden": False}
    # The picture's own words are not touched by any of it.
    assert _admin_context(env, hidden["id"])["flags"] == "" and _admin_context(env, hidden["id"])["picture"] is None
    # The member and the admin are told there is none to play.
    assert env.client.get(f"/api/auth/tickets/{hidden['id']}/recording").json() == {"recording": None}
    assert env.client.get(a["url"]).status_code == 404

    # The member's own thread is what it was: the recording reaches them through its own door alone.
    mine = env.client.get(f"/api/auth/tickets/{shown['id']}").json()
    assert set(mine) == {"ticket", "messages"} and "recording" not in json.dumps(mine)

    # A report whose recording expired can be given one again, and then it is no longer "expired".
    _closed(hidden["id"], timedelta(days=0), status="open")
    again = _recording(env, hidden, video=MP4)
    assert again["created"] is True and _word(hidden["id"]) == ""
    assert _admin_context(env, hidden["id"])["recording"]["id"] == again["id"]


def test_a_recording_that_was_removed_leaves_no_word_and_can_be_sent_again(env):
    report = _report(env)
    recording = _recording(env, report, hidden=1)
    env.who.as_("other")
    theirs = _report(env, n=1)
    kept = _recording(env, theirs)
    env.who.as_("member")

    assert rec.delete_recording(theirs["id"], user_id=env.who.member["id"]) is False      # not theirs to remove
    assert rec.delete_recording("no-such-conversation") is False
    assert rec.delete_recording(report["id"], user_id=env.who.member["id"]) is True
    assert rec.delete_recording(report["id"], user_id=env.who.member["id"]) is False      # there is none now
    assert _count("report_recordings", "id = ?", (recording["id"],)) == 0 and _files(env.folder) == [_name(kept)]
    assert _word(report["id"]) == "" and _admin_context(env, report["id"])["recording"] is None
    assert _recording(env, report)["created"] is True

    # A file that will not go keeps its row: it is tried again, never forgotten.
    in_the_way = env.folder / _name(kept)
    in_the_way.unlink()
    in_the_way.mkdir()
    assert rec.delete_recording(theirs["id"]) is False and _count("report_recordings", "id = ?", (kept["id"],)) == 1
    in_the_way.rmdir()
    assert rec.delete_recording(theirs["id"]) is True and _count("report_recordings", "id = ?", (kept["id"],)) == 0


# ── Keeping: 180 days after the conversation closed ──────────────────────────

def test_sweep_deletes_file_and_row_180_days_after_close_and_marks_expired(env, caplog):
    old = _report(env, n=0)
    recording = _recording(env, old, hidden=1)
    picture = env.client.post(f"/api/auth/tickets/{old['id']}/messages/{old['message_id']}/attachments",
                              params={"report": 1}, files={"file": ("page.png", _png(), "image/png")}).json()
    env.fallback.mkdir()
    shutil.copy(env.folder / _name(recording), env.fallback / _name(recording))       # a copy in the other folder
    _closed(old["id"], timedelta(days=180, seconds=1))

    with caplog.at_level(logging.INFO, logger="api.services.support_recordings"):
        assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 1, "failed": 0}

    assert _count("report_recordings") == 0
    assert not (env.folder / _name(recording)).exists() and not (env.fallback / _name(recording)).exists()
    assert _word(old["id"]) == "expired,redacted"
    # The log line carries the two counts and nothing else: no id, no name, no member.
    assert [r.getMessage() for r in caplog.records] == ["[support-recordings] sweep: deleted=1 failed=0"]
    # The report's picture is the picture sweep's: this pass leaves its file, its row and its words alone.
    assert _count("ticket_attachments", "id = ?", (picture["id"],)) == 1
    assert (env.folder / picture["filename"]).exists()
    assert _one("SELECT attachment_id, flags FROM report_context WHERE ticket_id = ?", (old["id"],)) == {
        "attachment_id": picture["id"], "flags": "picture"}
    env.who.as_("member")
    assert env.client.get(recording["url"]).status_code == 404
    # A second night finds nothing left to do, and the picture sweep takes the picture without touching the word.
    assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 0, "failed": 0}
    assert att.sweep_expired(NOW) == {"ok": True, "deleted": 1, "failed": 0}
    assert _word(old["id"]) == "expired,redacted"
    assert _one("SELECT flags FROM report_context WHERE ticket_id = ?", (old["id"],))["flags"] == "expired"


def _png():
    import io
    from PIL import Image
    out = io.BytesIO()
    Image.new("RGB", (40, 30), (200, 30, 30)).save(out, format="PNG")
    return out.getvalue()


def test_sweep_keeps_day_179_open_and_reopened_conversations(env):
    made = {}
    for n, name in enumerate(("day 179", "to the second", "open", "in progress", "reopened", "closed again")):
        report = _report(env, n=n)
        made[name] = (report, _recording(env, report))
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

    assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 0, "failed": 0}

    assert _count("report_recordings") == 6 and len(_files(env.folder)) == 6
    for name, (report, recording) in made.items():
        assert _word(report["id"]) == "" and rec.get_recording(report["id"])["id"] == recording["id"], name
    # A shorter keeping time is the caller's to ask for (two of the six are closed and older than 178 days), and
    # the limit is a limit: the oldest recording first, the rest the next time.
    assert rec.sweep_expired_recordings(NOW, days=178, limit=1) == {"ok": True, "deleted": 1, "failed": 0}
    assert _word(made["day 179"][0]["id"]) == "expired" and rec.get_recording(made["day 179"][0]["id"]) is None
    assert rec.get_recording(made["to the second"][0]["id"]) is not None
    assert rec.sweep_expired_recordings(NOW, days=178) == {"ok": True, "deleted": 1, "failed": 0}
    assert _count("report_recordings") == 4
    assert rec.RECORDING_RETAIN_DAYS == att.PICTURE_RETAIN_DAYS == 180


def test_sweep_keeps_the_row_when_the_file_will_not_go(env, caplog):
    stuck_report, fine_report = _report(env, n=0), _report(env, n=1)
    stuck, fine = _recording(env, stuck_report, hidden=1), _recording(env, fine_report, video=MP4)
    for report in (stuck_report, fine_report):
        _closed(report["id"], timedelta(days=200))
    # A name the operating system will not remove as a file: a folder stands where the file was.
    in_the_way = env.folder / _name(stuck)
    in_the_way.unlink()
    in_the_way.mkdir()

    with caplog.at_level(logging.INFO, logger="api.services.support_recordings"):
        assert rec.sweep_expired_recordings(NOW) == {"ok": False, "deleted": 1, "failed": 1}
    assert [r.getMessage() for r in caplog.records] == ["[support-recordings] sweep: deleted=1 failed=1"]

    # The row of the one that would not go is kept for the next night, and it is not called expired; the other went.
    assert _count("report_recordings", "id = ?", (stuck["id"],)) == 1 and _word(stuck_report["id"]) == ""
    assert _admin_context(env, stuck_report["id"])["recording"]["id"] == stuck["id"]
    assert _count("report_recordings", "id = ?", (fine["id"],)) == 0 and _word(fine_report["id"]) == "expired"

    in_the_way.rmdir()                                              # whatever held it is gone: a missing file is fine
    assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 1, "failed": 0}
    assert _count("report_recordings") == 0 and _word(stuck_report["id"]) == "expired,redacted"


def test_sweep_never_creates_the_folder(env):
    report = _report(env)
    # A stored recording whose folders are not there (a new machine, a volume that is not mounted): the row is
    # written by hand, because storing one through the route is what creates the folder.
    _sql("INSERT INTO report_recordings (id, ticket_id, message_id, user_id, filename, mime, bytes) "
         "VALUES ('rec-1', ?, ?, ?, 'gone.webm', 'video/webm', 100)", (report["id"], report["message_id"], env.who.member["id"]))
    _closed(report["id"], timedelta(days=200))
    assert not env.folder.exists() and not env.fallback.exists()
    # Reading one creates nothing either.
    assert rec.stored_file(report["id"], "gone.webm") is None
    assert env.client.get(f"/api/auth/tickets/{report['id']}/recordings/gone.webm").status_code == 404

    assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 1, "failed": 0}

    assert not env.folder.exists() and not env.fallback.exists()    # nothing was made, not even a marker
    assert list(env.short.iterdir()) == [] and list(env.tmp.rglob(".writable")) == []
    assert _count("report_recordings") == 0 and _word(report["id"]) == "expired"

    # A name that is not a plain file name is not one this module wrote: no path is built from it.
    env.folder.mkdir()
    outside = env.short / "outside.webm"
    outside.write_bytes(b"not ours")
    other = _report(env, n=1)
    _sql("INSERT INTO report_recordings (id, ticket_id, message_id, user_id, filename, mime, bytes) "
         "VALUES ('rec-2', ?, ?, ?, '../outside.webm', 'video/webm', 100)", (other["id"], other["message_id"], env.who.member["id"]))
    _closed(other["id"], timedelta(days=200))
    assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 1, "failed": 0}
    assert outside.read_bytes() == b"not ours"


def test_a_sweep_that_cannot_read_the_database_says_so_and_never_raises(env, monkeypatch):
    def locked():
        raise RuntimeError("database is locked")
    monkeypatch.setattr(rec, "get_connection", locked)
    assert rec.sweep_expired_recordings(NOW) == {"ok": False, "deleted": 0, "failed": 0}


def test_the_support_clock_sweeps_recordings_in_the_pictures_job(env, monkeypatch):
    both, only_recording = _report(env, n=0), _report(env, n=1)
    recording = _recording(env, both)
    picture = env.client.post(f"/api/auth/tickets/{both['id']}/messages/{both['message_id']}/attachments",
                              params={"report": 1}, files={"file": ("page.png", _png(), "image/png")}).json()
    alone = _recording(env, only_recording, video=MP4)
    for report in (both, only_recording):
        _closed(report["id"], timedelta(days=200))
    three = datetime(2026, 12, 26, 8, 0, tzinfo=timezone.utc)       # a Saturday, 03:00 in New York

    assert support_digest.tick(three - timedelta(minutes=5), {}) == {}
    assert _count("report_recordings") == 2 and _count("ticket_attachments") == 1
    # One job, one claim, one answer in the shape it always had: the two kinds are counted together.
    assert support_digest.tick(three, {}) == {"sweep": {"ok": True, "deleted": 3, "failed": 0, "swept": True}}
    assert _count("report_recordings") == 0 and _count("ticket_attachments") == 0
    assert _files(env.folder) == [] and not (env.folder / picture["filename"]).exists()
    assert (_word(both["id"]), _word(only_recording["id"])) == ("expired", "expired")
    assert support_digest.tick(three + timedelta(minutes=5), {}) == {
        "sweep": {"ok": True, "swept": False, "reason": "already-swept"}}

    # A recording that will not go makes the night's answer not ok, and the pictures' count is still in it.
    next_night = three + timedelta(days=1)
    stuck_report = _report(env, n=2)
    stuck = _recording(env, stuck_report)
    _closed(stuck_report["id"], timedelta(days=200))
    in_the_way = env.folder / _name(stuck)
    in_the_way.unlink()
    in_the_way.mkdir()
    assert support_digest.run_picture_sweep(next_night) == {"ok": False, "deleted": 0, "failed": 1, "swept": True}
    assert _count("report_recordings") == 1
    # A pass that raises is a night that failed, as it always was, and it never raises into the clock.
    def broken(now=None, **kw):
        raise RuntimeError("volume read-only")
    monkeypatch.setattr(rec, "sweep_expired_recordings", broken)
    assert support_digest.run_picture_sweep(next_night + timedelta(days=1)) == {"ok": False, "swept": False}
    assert alone["id"] != recording["id"]


# ── Account deletion ─────────────────────────────────────────────────────────

def test_account_deletion_removes_a_report_recording_file_and_row(env, monkeypatch):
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
    recording = _recording(env, mine, hidden=1)
    expired = _report(env, n=2)                                     # a report of theirs whose recording expired
    gone = _recording(env, expired)
    _closed(expired["id"], timedelta(days=200))
    assert rec.sweep_expired_recordings(NOW) == {"ok": True, "deleted": 1, "failed": 0}
    env.who.as_("other")
    theirs = _report(env, n=1)
    kept = _recording(env, theirs, video=MP4)
    # A row whose conversation is already gone (deleted with the keys off, by hand): it names nothing anybody
    # can open, and the cascade's own tidy-up takes it whoever is being deleted.
    lost_report = _report(env, n=3)
    lost = _recording(env, lost_report)

    conn = get_connection()
    try:
        assert rec.member_filenames(conn, env.who.member["id"]) == {_name(recording)}
        assert rec.member_filenames(conn, env.who.other["id"]) == {_name(kept), _name(lost)}
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("DELETE FROM support_tickets WHERE id = ?", (lost_report["id"],))
        conn.commit()
        conn.execute("PRAGMA foreign_keys=ON")
        assert conn.execute("SELECT COUNT(*) FROM report_recordings WHERE id = ?", (lost["id"],)).fetchone()[0] == 1
        report = ad.delete_account_now(conn, env.who.member["id"], actor="test")
    finally:
        conn.close()

    assert report["deleted"] is True and report["files"]["ok"] is True and report["files"]["support_attachments"] == 1
    assert not (env.folder / _name(recording)).exists() and not (env.folder / _name(gone)).exists()
    assert _count("report_recordings", "id = ?", (recording["id"],)) == 0
    assert _count("report_recordings", "user_id = ?", (env.who.member["id"],)) == 0
    # The conversation, its context row and the word about the expired recording all left with the member.
    assert _word(mine["id"]) is None and _word(expired["id"]) is None
    assert _count("support_tickets", "id IN (?, ?)", (mine["id"], expired["id"])) == 0
    assert _count("report_recordings", "id = ?", (lost["id"],)) == 0           # the row without a conversation
    # Nobody else's recording is touched: the file, the row and what it says.
    assert (env.folder / _name(kept)).read_bytes() == MP4 and _count("report_recordings") == 1
    assert rec.get_recording(theirs["id"])["id"] == kept["id"] and _word(theirs["id"]) == ""

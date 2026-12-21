"""Lane X13: server drafts (api/services/member_drafts.py, /api/me/drafts).

What this file makes impossible:
  1. One device overwriting another device's draft (each device writes only its own row; the reader takes the newest).
  2. A draft naming a note the member does not own (another account's note, a note in Trash): refused 404.
  3. A draft whose words already equal the note being kept (and that device's stale row survives it).
  4. A settle that races a newer write from the same device removing the newer words (`rev`).
  5. A draft surviving its account (FK cascade through `auth._cascade_delete_user`).
  6. The kill switch deleting anything: off = 404 on every route, every row still there.
  7. One member reading or settling another member's drafts through the routes.
"""
from __future__ import annotations

import json
import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import member_drafts as md

A, B = "member-a-0001", "member-b-0002"
DEV1, DEV2 = "device-one-aaaa", "device-two-bbbb"
BODY = {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "saved words"}]}]}


def _db(path=":memory:") -> sqlite3.Connection:
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT)")
    conn.execute("CREATE TABLE j2_notes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', "
                 "subtitle TEXT, body_json TEXT NOT NULL, deleted_at TEXT)")
    md.ensure_schema(conn)
    for uid in (A, B):
        conn.execute("INSERT INTO users (id, email) VALUES (?, ?)", (uid, f"{uid}@example.test"))
    conn.execute("INSERT INTO j2_notes (id, user_id, title, body_json) VALUES ('note-a', ?, 'Plan', ?)",
                 (A, json.dumps(BODY)))
    conn.execute("INSERT INTO j2_notes (id, user_id, title, body_json) VALUES ('note-b', ?, 'Theirs', ?)",
                 (B, json.dumps(BODY)))
    conn.execute("INSERT INTO j2_notes (id, user_id, title, body_json, deleted_at) "
                 "VALUES ('note-trash', ?, 'Gone', ?, '2026-12-01')", (A, json.dumps(BODY)))
    conn.commit()
    return conn


def _draft(text: str, title: str = "Plan", at: int = 1) -> dict:
    return {"title": title, "subtitle": "", "savedAt": at,
            "bodyJson": {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": text}]}]}}


def test_each_device_keeps_its_own_row_and_the_reader_gets_the_newest():
    conn = _db()
    assert md.write_draft(conn, A, "note", "note-a", DEV1, _draft("desk words", at=100), client_at=100)["stored"]
    assert md.write_draft(conn, A, "note", "note-a", DEV2, _draft("phone words", at=200), client_at=200)["stored"]
    # the desk writes again, OLDER by its own clock: its row moves, the phone's is untouched
    out = md.write_draft(conn, A, "note", "note-a", DEV1, _draft("desk words more", at=150), client_at=150)
    assert out == {"stored": True, "rev": 2}
    rows = {r["device"]: r for r in md.list_drafts(conn, A, "note")}
    assert set(rows) == {DEV1, DEV2} and rows[DEV1]["rev"] == 2 and rows[DEV2]["rev"] == 1
    newest = md.read_draft(conn, A, "note", "note-a")
    assert newest["device"] == DEV2 and newest["payload"]["bodyJson"]["content"][0]["content"][0]["text"] == "phone words"
    assert "payload" not in rows[DEV1]                       # the list never carries words


def test_a_draft_can_only_name_the_members_own_live_note():
    conn = _db()
    for key in ("note-b", "note-trash", "no-such-note"):
        with pytest.raises(md.DraftError) as e:
            md.write_draft(conn, A, "note", key, DEV1, _draft("x"))
        assert e.value.status == 404, key
    assert md.list_drafts(conn, A) == [] and md.list_drafts(conn, B) == []
    assert md.read_draft(conn, B, "note", "note-a") is None   # B cannot see A's (none) nor name it


def test_words_equal_to_the_note_are_not_kept_and_settle_that_devices_row():
    conn = _db()
    md.write_draft(conn, A, "note", "note-a", DEV1, _draft("unsaved"), client_at=5)
    md.write_draft(conn, A, "note", "note-a", DEV2, _draft("other device unsaved"), client_at=6)
    same = {"title": "Plan", "subtitle": "", "bodyJson": BODY, "savedAt": 9}
    assert md.write_draft(conn, A, "note", "note-a", DEV1, same, client_at=9) == {"stored": False, "equal": True,
                                                                                   "rev": None}
    assert [r["device"] for r in md.list_drafts(conn, A)] == [DEV2]   # only DEV1's row went


def test_a_settle_never_removes_words_newer_than_the_revision_it_saw():
    conn = _db()
    md.write_draft(conn, A, "note", "note-a", DEV1, _draft("one"))
    md.write_draft(conn, A, "note", "note-a", DEV1, _draft("two"))            # rev 2
    assert md.settle_draft(conn, A, "note", "note-a", DEV1, upto_rev=1) == 0  # the settle saw rev 1: refused
    assert md.read_draft(conn, A, "note", "note-a")["rev"] == 2
    assert md.settle_draft(conn, A, "note", "note-a", DEV1, upto_rev=2) == 1
    assert md.read_draft(conn, A, "note", "note-a") is None


def test_widget_drafts_and_caps():
    conn = _db()
    assert md.write_draft(conn, A, "widget", "builder", DEV1, {"v": 1, "at": 1, "plan": {}})["stored"]
    with pytest.raises(md.DraftError) as e:
        md.write_draft(conn, A, "widget", "builder", DEV1, {"big": "x" * (md.MAX_PAYLOAD_BYTES + 1)})
    assert e.value.status == 413
    with pytest.raises(md.DraftError):
        md.write_draft(conn, A, "secrets", "builder", DEV1, {})
    with pytest.raises(md.DraftError):
        md.write_draft(conn, A, "widget", "builder", "x", {})                # a device id too short
    with pytest.raises(md.DraftError):
        md.write_draft(conn, A, "widget", "builder", DEV1, ["not", "an", "object"])


def test_at_the_row_cap_a_new_draft_is_refused_and_nothing_is_evicted(monkeypatch):
    conn = _db()
    monkeypatch.setattr(md, "MAX_ROWS_PER_MEMBER", 2)
    md.write_draft(conn, A, "widget", "builder", DEV1, {"v": 1})
    md.write_draft(conn, A, "widget", "builder", DEV2, {"v": 1})
    with pytest.raises(md.DraftError) as e:
        md.write_draft(conn, A, "note", "note-a", DEV1, _draft("third"))
    assert e.value.status == 409
    assert md.write_draft(conn, A, "widget", "builder", DEV1, {"v": 2})["rev"] == 2   # an existing row still updates
    assert len(md.list_drafts(conn, A)) == 2


def test_drafts_go_with_the_account_and_only_that_account(tmp_path):
    from api.routers.auth import _cascade_delete_user
    conn = _db(str(tmp_path / "auth.db"))
    md.write_draft(conn, A, "note", "note-a", DEV1, _draft("mine"))
    md.write_draft(conn, B, "note", "note-b", DEV1, _draft("theirs"))
    _cascade_delete_user(conn, A)
    assert conn.execute("SELECT COUNT(*) FROM member_drafts WHERE user_id = ?", (A,)).fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM member_drafts WHERE user_id = ?", (B,)).fetchone()[0] == 1


# ── the routes ─────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def client(tmp_path, monkeypatch):
    from api.middleware.auth_middleware import get_current_user
    from api.routers import member_drafts as router_mod
    from api.services import auth_db
    path = str(tmp_path / "auth.db")
    _db(path).close()

    def _conn():
        c = sqlite3.connect(path, check_same_thread=False)
        c.execute("PRAGMA foreign_keys=ON")
        return c

    monkeypatch.setattr(auth_db, "get_connection", _conn)
    who = {"id": A}
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[get_current_user] = lambda: dict(who)
    c = TestClient(app)
    c.who = who
    c.path = path
    return c


def test_routes_round_trip_and_scope_to_the_session_member(client):
    r = client.put("/api/me/drafts/note/note-a", json={"device": DEV1, "payload": _draft("typed"), "clientAt": 7},
                   headers={"user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) UCTApp/ios/0.1.0"})
    assert r.status_code == 200 and r.json() == {"stored": True, "rev": 1}
    assert r.headers["cache-control"] == "no-store"
    got = client.get("/api/me/drafts/note/note-a").json()
    assert got["device"] == DEV1 and got["src"] == "iphone" and got["clientAt"] == 7
    assert client.get("/api/me/drafts?kind=note").json()["drafts"][0]["key"] == "note-a"
    client.who["id"] = B                                                   # another member: sees and settles nothing
    assert client.get("/api/me/drafts/note/note-a").status_code == 404
    assert client.delete("/api/me/drafts/note/note-a").json() == {"removed": 0}
    assert client.put("/api/me/drafts/note/note-a", json={"device": DEV1, "payload": _draft("x")}).status_code == 404
    client.who["id"] = A
    assert client.delete(f"/api/me/drafts/note/note-a?device={DEV1}&rev=1").json() == {"removed": 1}
    assert client.get("/api/me/drafts/note/note-a").status_code == 404


def test_the_kill_switch_answers_404_and_deletes_nothing(client, monkeypatch):
    client.put("/api/me/drafts/widget/builder", json={"device": DEV1, "payload": {"v": 1}})
    monkeypatch.setenv("MEMBER_DRAFTS_ENABLED", "0")
    for method, url in (("get", "/api/me/drafts"), ("get", "/api/me/drafts/widget/builder"),
                        ("delete", "/api/me/drafts/widget/builder"), ("put", "/api/me/drafts/widget/builder")):
        kw = {"json": {"device": DEV1, "payload": {"v": 2}}} if method == "put" else {}
        assert getattr(client, method)(url, **kw).status_code == 404, url
    conn = sqlite3.connect(client.path)
    assert conn.execute("SELECT rev FROM member_drafts").fetchall() == [(1,)]
    monkeypatch.setenv("MEMBER_DRAFTS_ENABLED", "1")
    assert client.get("/api/me/drafts/widget/builder").json()["payload"] == {"v": 1}


def test_bad_bodies_are_refused(client):
    assert client.put("/api/me/drafts/note/note-a", content=b"not json",
                      headers={"content-type": "application/json"}).status_code == 400
    assert client.put("/api/me/drafts/note/note-a", json=[1, 2]).status_code == 400
    assert client.put("/api/me/drafts/note/note-a", json={"device": DEV1, "payload": "text"}).status_code == 400

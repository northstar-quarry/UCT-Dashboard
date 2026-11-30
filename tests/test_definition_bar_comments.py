"""H13 (2026-11-29) -- COMMENTS ON A BAR OF A SHARED INDICATOR.

  * the author and the members it is shared with (a copy installed from a share link that is still on) read and
    write ONE thread, keyed by the author's definition id and the bar's time;
  * nobody else reaches it: another member's id in the request names nothing of theirs, and a copy whose link was
    turned off is its holder's own thread;
  * no member id or name is ever served (``by`` is you / author / member);
  * only the author is offered a fix from a comment (``canPropose``); nothing here writes a definition;
  * account deletion takes the leaver's comments, and every comment on the leaver's own indicators.
"""
from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import user_definitions as router_mod
from api.services import definition_bar_comments as bc
from api.services import user_definitions as ud
from api.services import user_definitions_erasure as ude

AUTHOR, MEMBER, OUTSIDER = "u-author-h13", "u-member-h13", "u-outsider-h13"
BAR = "2026-11-20"


def defn(def_id: str) -> dict:
    return {
        "schemaVersion": 1, "id": def_id, "version": 1,
        "meta": {"name": "My Average", "shortName": "MA", "repaint": "non-repainting"},
        "compute": {"kind": "ast", "ast": {"type": "call", "name": "sma", "args": [
            {"type": "series", "name": "close"}, {"type": "num", "value": 20}]}},
        "placement": {"target": "price"},
        "plots": [{"key": "value", "style": "line", "role": "primary"}],
        "inputs": [],
    }


def did(n: int) -> str:
    return "u_%012d" % n


@pytest.fixture()
def shared(tmp_path, monkeypatch):
    monkeypatch.setattr(ud, "_DB_PATH", str(tmp_path / "defs.db"))
    ud._init_db()
    ud.save(AUTHOR, did(1), defn(did(1)))
    token = ud.share(AUTHOR, did(1))["token"]
    copy = ud.install_share(MEMBER, token)["def_id"]
    ud.save(OUTSIDER, did(3), defn(did(3)))
    return {"copy": copy, "token": token}


def test_the_author_and_a_member_holding_a_copy_share_one_thread(shared):
    a = bc.add_comment(AUTHOR, did(1), BAR, "It fired here and should not have.")
    m = bc.add_comment(MEMBER, shared["copy"], BAR, "Same on my chart.")
    assert a["by"] == "you" and m["by"] == "you"
    seen_by_member = bc.list_comments(MEMBER, shared["copy"], BAR)
    assert [(c["body"], c["by"]) for c in seen_by_member["comments"]] == [
        ("It fired here and should not have.", "author"), ("Same on my chart.", "you")]
    assert seen_by_member["role"] == "member" and seen_by_member["canPropose"] is False
    seen_by_author = bc.list_comments(AUTHOR, did(1))
    assert [c["by"] for c in seen_by_author["comments"]] == ["you", "member"]
    assert seen_by_author["canPropose"] is True and seen_by_author["bars"] == [BAR]
    # no member id anywhere in what either side is served
    assert AUTHOR not in json.dumps(seen_by_member) and MEMBER not in json.dumps(seen_by_author)


def test_comments_are_per_bar(shared):
    bc.add_comment(AUTHOR, did(1), BAR, "this bar")
    bc.add_comment(AUTHOR, did(1), "2026-11-21", "the next bar")
    assert [c["body"] for c in bc.list_comments(AUTHOR, did(1), "2026-11-21")["comments"]] == ["the next bar"]
    assert bc.list_comments(AUTHOR, did(1))["bars"] == [BAR, "2026-11-21"]


def test_nobody_else_reaches_the_thread(shared):
    bc.add_comment(AUTHOR, did(1), BAR, "private to the share")
    with pytest.raises(bc.CommentRefused) as e:
        bc.list_comments(OUTSIDER, did(1))                 # the author's id is not the outsider's indicator
    assert e.value.status == 404
    with pytest.raises(bc.CommentRefused):
        bc.add_comment(OUTSIDER, did(1), BAR, "let me in")
    assert bc.list_comments(OUTSIDER, did(3))["comments"] == []       # their own indicator is their own thread


def test_a_copy_whose_link_is_off_is_its_holders_own_thread(shared):
    bc.add_comment(AUTHOR, did(1), BAR, "before the link went off")
    ud.unshare(AUTHOR, did(1))
    out = bc.list_comments(MEMBER, shared["copy"])
    assert out["comments"] == [] and out["role"] == "author"
    bc.add_comment(MEMBER, shared["copy"], BAR, "on my own copy")
    assert [c["body"] for c in bc.list_comments(AUTHOR, did(1))["comments"]] == ["before the link went off"]


def test_who_may_delete(shared):
    a = bc.add_comment(AUTHOR, did(1), BAR, "the author's")
    m = bc.add_comment(MEMBER, shared["copy"], BAR, "the member's")
    assert bc.delete_comment(MEMBER, shared["copy"], a["id"]) is False     # a member cannot delete the author's
    assert bc.delete_comment(AUTHOR, did(1), m["id"]) is True             # the author may clear their own thread
    assert [c["body"] for c in bc.list_comments(AUTHOR, did(1))["comments"]] == ["the author's"]


@pytest.mark.parametrize("bar,body,status", [("yesterday", "x", 400), (BAR, "   ", 400),
                                             (BAR, "x" * (bc.MAX_BODY_CHARS + 1), 400)])
def test_what_is_not_a_comment_is_refused(shared, bar, body, status):
    with pytest.raises(bc.CommentRefused) as e:
        bc.add_comment(AUTHOR, did(1), bar, body)
    assert e.value.status == status


def test_a_member_is_held_to_a_daily_count(shared, monkeypatch):
    monkeypatch.setattr(bc, "PER_MEMBER_PER_DAY", 2)
    bc.add_comment(MEMBER, shared["copy"], BAR, "one", now=1000.0)
    bc.add_comment(MEMBER, shared["copy"], BAR, "two", now=1001.0)
    with pytest.raises(bc.CommentRefused) as e:
        bc.add_comment(MEMBER, shared["copy"], BAR, "three", now=1002.0)
    assert e.value.status == 429
    bc.add_comment(MEMBER, shared["copy"], BAR, "next day", now=1000.0 + 86401)


def _purge(uid):
    with ud._WRITE_LOCK, ud._connect() as c:
        return ude.purge_user_rows(uid, c)


def test_deleting_the_member_takes_their_comments_and_keeps_the_authors(shared):
    bc.add_comment(AUTHOR, did(1), BAR, "the author's")
    bc.add_comment(MEMBER, shared["copy"], BAR, "the member's")
    rep = _purge(MEMBER)
    assert rep["ok"] is True and rep["rows_deleted"]["definition_bar_comments"] == 1
    assert [c["body"] for c in bc.list_comments(AUTHOR, did(1))["comments"]] == ["the author's"]


def test_deleting_the_author_takes_every_comment_on_their_indicator(shared):
    bc.add_comment(AUTHOR, did(1), BAR, "the author's")
    bc.add_comment(MEMBER, shared["copy"], BAR, "the member's")
    bc.add_comment(OUTSIDER, did(3), BAR, "elsewhere")
    rep = _purge(AUTHOR)
    assert rep["ok"] is True and rep["rows_deleted"]["definition_bar_comments"] == 2
    c = ud._connect()
    try:
        left = c.execute("SELECT owner_id, body FROM definition_bar_comments").fetchall()
    finally:
        c.close()
    assert [tuple(r) for r in left] == [(OUTSIDER, "elsewhere")]


@pytest.fixture()
def http(shared):
    who = {"user": {"id": AUTHOR, "role": "user", "plan": "premium"}}
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[router_mod.require_paid] = lambda: dict(who["user"])
    return TestClient(app), who, shared


def test_the_routes(http):
    client, who, shared = http
    r = client.post(f"/api/user-definitions/{did(1)}/comments", json={"barTime": BAR, "body": "check this bar"})
    assert r.status_code == 200 and r.json()["by"] == "you"
    who["user"] = {"id": MEMBER, "role": "user", "plan": "premium"}
    listed = client.get(f"/api/user-definitions/{shared['copy']}/comments?bar={BAR}").json()
    assert [c["by"] for c in listed["comments"]] == ["author"] and listed["canPropose"] is False
    cid = listed["comments"][0]["id"]
    assert client.delete(f"/api/user-definitions/{shared['copy']}/comments/{cid}").status_code == 404
    who["user"] = {"id": OUTSIDER, "role": "user", "plan": "premium"}
    assert client.get(f"/api/user-definitions/{did(1)}/comments").status_code == 404
    assert client.post(f"/api/user-definitions/{did(1)}/comments",
                       json={"barTime": BAR, "body": "x"}).status_code == 404

"""VERSION HISTORY AND UNDO (2026-12-12): restore one saved version of a member's indicator in one click.

A restore is the older version's document saved again through the store's own `save()` door, as a NEW version on top
(`POST /{def_id}/versions/{version}/restore`). Nothing is deleted or rewritten, the history serves which version a
restore came from, and the history lists (and restores from) the newest `MAX_HISTORY_VERSIONS` only.
"""
from __future__ import annotations

import contextlib
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import user_definitions as router_mod
from api.services import user_definitions as svc
from api.services import user_definitions_erasure as erasure
from tests.test_user_definitions import defn, store  # noqa: F401 -- fixture by name

OWNER = "u1"
OTHER = "u2"
BASE = "/api/user-definitions"


def _client(app, uid):
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": uid, "role": "user", "plan": "premium"}
    return TestClient(app)


@pytest.fixture
def app(store):  # noqa: F811
    a = FastAPI()
    a.include_router(router_mod.router)
    return a


@pytest.fixture
def saved(app):
    """The owner's definition with two saved versions (period 20, then 50), through the real routes."""
    c = _client(app, OWNER)
    r = c.post(BASE, json={"definition": defn(20)})
    assert r.status_code == 200, r.text
    def_id = r.json()["def_id"]
    r = c.put(f"{BASE}/{def_id}", json={"definition": defn(50, def_id=def_id)})
    assert r.status_code == 200 and r.json()["version"] == 2, r.text
    return def_id


def _history(c, def_id):
    r = c.get(f"{BASE}/{def_id}/history")
    assert r.status_code == 200, r.text
    return r.json()


def _raw_rows(def_id):
    """The stored version rows, byte for byte (what "nothing is deleted or rewritten" is about)."""
    with contextlib.closing(svc._connect()) as c:
        return [tuple(r) for r in c.execute(
            "SELECT id, version, ast_hash, definition, deleted_at, created_at FROM user_definitions"
            " WHERE user_id=? AND def_id=? ORDER BY version", (OWNER, def_id))]


def test_restore_round_trip_brings_the_old_maths_back_as_a_new_version_and_keeps_every_row(app, saved):
    c = _client(app, OWNER)
    before = _raw_rows(saved)
    h = {v["version"]: v for v in _history(c, saved)["versions"]}
    r = c.post(f"{BASE}/{saved}/versions/1/restore", json={"base_version": 2})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["version"] == 3 and body["restored_from"] == 1
    after = _raw_rows(saved)
    assert after[:2] == before, "a restore rewrote or deleted a stored version"
    h2 = {v["version"]: v for v in _history(c, saved)["versions"]}
    assert h2[3]["ast_hash"] == h[1]["ast_hash"] != h[2]["ast_hash"]
    assert h2[3]["definition"]["compute"]["ast"] == h[1]["definition"]["compute"]["ast"]
    assert h2[3]["restored_from"] == 1 and h2[2]["restored_from"] is None
    assert c.get(f"{BASE}/{saved}").json()["version"] == 3
    # ...and the restore is itself undoable: version 2's maths comes back as version 4
    r = c.post(f"{BASE}/{saved}/versions/2/restore", json={"base_version": 3})
    assert r.status_code == 200, r.text
    h3 = {v["version"]: v for v in _history(c, saved)["versions"]}
    assert h3[4]["ast_hash"] == h[2]["ast_hash"] and h3[4]["restored_from"] == 2
    assert len(h3) == 4


def test_a_stale_base_version_is_a_409_and_writes_nothing(app, saved):
    c = _client(app, OWNER)
    before = _raw_rows(saved)
    r = c.post(f"{BASE}/{saved}/versions/1/restore", json={"base_version": 1})
    assert r.status_code == 409, r.text
    assert r.json()["conflict"]["current_version"] == 2
    assert _raw_rows(saved) == before


def test_another_members_definition_is_a_404_and_nothing_is_written(app, saved):
    before = _raw_rows(saved)
    r = _client(app, OTHER).post(f"{BASE}/{saved}/versions/1/restore", json={})
    assert r.status_code == 404, r.text
    assert _raw_rows(saved) == before


def test_the_current_version_a_missing_version_and_a_deleted_indicator_are_refused(app, saved):
    c = _client(app, OWNER)
    assert c.post(f"{BASE}/{saved}/versions/2/restore", json={}).status_code == 400
    assert c.post(f"{BASE}/{saved}/versions/9/restore", json={}).status_code == 404
    assert c.delete(f"{BASE}/{saved}").status_code == 200
    assert c.post(f"{BASE}/{saved}/versions/1/restore", json={}).status_code == 404


def test_restore_without_base_version_still_appends(app, saved):
    r = _client(app, OWNER).post(f"{BASE}/{saved}/versions/1/restore")
    assert r.status_code == 200, r.text
    assert r.json()["version"] == 3


def test_a_script_version_comes_back_with_its_script(store):  # noqa: F811
    def_id = svc.new_def_id()
    src = "//@version=5\nindicator('My Average')\nplot(ta.sma(close, 20))\n"
    svc.save(OWNER, def_id, defn(20, def_id=def_id), pine_source=src)
    svc.save(OWNER, def_id, defn(50, def_id=def_id))
    assert svc.get(OWNER, def_id, with_source=True).get("pine_source") is None
    out = svc.restore_version(OWNER, def_id, 1, expected_version=2)
    assert out["version"] == 3
    assert svc.get(OWNER, def_id, with_source=True)["pine_source"] == src


def _with_plot(doc, key):
    return dict(doc, plots=[{"key": key, "style": "line", "role": "primary"}])


def test_a_line_keeps_its_identity_only_when_today_holds_the_same_line(store):  # noqa: F811
    def_id = svc.new_def_id()
    svc.save(OWNER, def_id, _with_plot(defn(20, def_id=def_id), "a"))
    a1 = svc.line_identities(OWNER, def_id, 1)["a"]
    svc.save(OWNER, def_id, _with_plot(defn(30, def_id=def_id), "a"))
    assert svc.line_identities(OWNER, def_id, 2)["a"] == a1
    # the same line: restoring version 1 keeps it
    svc.restore_version(OWNER, def_id, 1)
    assert svc.line_identities(OWNER, def_id, 3)["a"] == a1
    # the line is deleted (a different key), then a NEW line takes the key "a": today's "a" is another line, so
    # restoring version 1 brings its "a" back as a new line, neither version 1's nor today's
    svc.save(OWNER, def_id, _with_plot(defn(40, def_id=def_id), "b"))
    svc.save(OWNER, def_id, _with_plot(defn(45, def_id=def_id), "a"))
    a5 = svc.line_identities(OWNER, def_id, 5)["a"]
    assert a5 != a1
    svc.restore_version(OWNER, def_id, 1)
    a6 = svc.line_identities(OWNER, def_id, 6)["a"]
    assert a6 not in (a1, a5)


def test_restored_document_is_pure_and_follows_the_current_stamps():
    old = {"id": "u_000000000001", "version": 1, "compute": {"kind": "ast", "rev": 1, "x": 1},
           "meta": {"name": "Old", "semantics": 1}, "plots": [{"key": "a", "uid": "p_000000000000"}]}
    cur = {"id": "u_000000000001", "version": 2, "compute": {"kind": "ast", "rev": 4},
           "meta": {"name": "New"}, "plots": [{"key": "a"}]}
    snap = json.dumps(old, sort_keys=True)
    out = svc.restored_document(old, cur, {"a": "p_1"}, {"a": "p_1"})
    assert json.dumps(old, sort_keys=True) == snap
    assert out["version"] == 2 and out["compute"] == {"kind": "ast", "rev": 4, "x": 1}
    assert out["meta"] == {"name": "Old"} and out["plots"] == [{"key": "a"}]
    # CONTROL: a different identity today marks the line new
    out = svc.restored_document(old, cur, {"a": "p_1"}, {"a": "p_2"})
    assert out["plots"] == [{"key": "a", svc.NEW_LINE_FLAG: True}]


def test_the_history_cap_lists_the_newest_and_restores_only_those(app, store):  # noqa: F811
    cap = svc.MAX_HISTORY_VERSIONS
    def_id = svc.new_def_id()
    total = cap + 5
    for i in range(total):
        svc.save(OWNER, def_id, defn(10 + i, def_id=def_id))
    c = _client(app, OWNER)
    h = _history(c, def_id)
    versions = [v["version"] for v in h["versions"]]
    assert len(versions) == cap and versions[0] == total - cap + 1 and versions[-1] == total
    assert h["older_versions"] == 5 and h["max_versions"] == cap
    # an older version is still STORED (append-only): readable by its pin, just not listed or restorable
    assert svc.get(OWNER, def_id, version=1) is not None
    r = c.post(f"{BASE}/{def_id}/versions/1/restore", json={"base_version": total})
    assert r.status_code == 400 and str(cap) in r.json()["detail"]
    r = c.post(f"{BASE}/{def_id}/versions/{total - cap + 1}/restore", json={"base_version": total})
    assert r.status_code == 200, r.text
    # CONTROL: under the cap, nothing is held back
    listed, older = svc.history_window([{"version": i} for i in range(1, cap + 1)])
    assert len(listed) == cap and older == 0


def test_the_restore_table_leaves_with_the_member():
    assert "definition_version_restores" in erasure.MEMBER_TABLES

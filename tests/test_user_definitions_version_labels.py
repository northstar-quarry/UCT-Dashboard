"""E4 NAMED VERSIONS: a member's own name for one saved version of their indicator.

The name is stored beside the version (`version_label`, added to existing databases by `_migrate`),
set only by the owner (`PUT /{def_id}/versions/{version}/label`) and served by `GET /{def_id}/history`.
"""
from __future__ import annotations

import contextlib
import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user_with_plan
from api.routers import user_definitions as router_mod
from api.services import user_definitions as svc
from tests.test_user_definitions import defn, store  # noqa: F401 -- fixture by name

OWNER = "u1"
OTHER = "u2"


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
    """The owner's definition with two saved versions, through the real routes."""
    c = _client(app, OWNER)
    r = c.post("/api/user-definitions", json={"definition": defn(20)})
    assert r.status_code == 200, r.text
    def_id = r.json()["def_id"]
    r = c.put(f"/api/user-definitions/{def_id}", json={"definition": defn(50, def_id=def_id)})
    assert r.status_code == 200 and r.json()["version"] == 2, r.text
    return def_id


def _labels(c, def_id):
    r = c.get(f"/api/user-definitions/{def_id}/history")
    assert r.status_code == 200, r.text
    return {v["version"]: v["label"] for v in r.json()["versions"]}


def test_history_serves_an_unnamed_version_as_None(app, saved):
    assert _labels(_client(app, OWNER), saved) == {1: None, 2: None}


def test_the_owner_names_one_version_and_history_serves_it_on_that_version_only(app, saved):
    c = _client(app, OWNER)
    r = c.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "  before the   volume filter "})
    assert r.status_code == 200, r.text
    assert r.json() == {"def_id": saved, "version": 1, "label": "before the volume filter"}
    assert _labels(c, saved) == {1: "before the volume filter", 2: None}


def test_naming_appends_no_version_and_changes_nothing_else_on_the_row(app, saved):
    c = _client(app, OWNER)
    before = c.get(f"/api/user-definitions/{saved}/history").json()["versions"]
    assert c.put(f"/api/user-definitions/{saved}/versions/2/label", json={"label": "wider"}).status_code == 200
    after = c.get(f"/api/user-definitions/{saved}/history").json()["versions"]
    assert len(after) == len(before) == 2
    for b, a in zip(before, after):
        assert {k: v for k, v in a.items() if k != "label"} == {k: v for k, v in b.items() if k != "label"}
    assert c.get(f"/api/user-definitions/{saved}").json()["version"] == 2


def test_a_new_save_starts_unnamed_the_name_is_not_carried(app, saved):
    c = _client(app, OWNER)
    assert c.put(f"/api/user-definitions/{saved}/versions/2/label", json={"label": "keeper"}).status_code == 200
    assert c.put(f"/api/user-definitions/{saved}", json={"definition": defn(60, def_id=saved)}).status_code == 200
    assert _labels(c, saved) == {1: None, 2: "keeper", 3: None}


def test_an_empty_or_null_name_clears_it(app, saved):
    c = _client(app, OWNER)
    c.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "x"})
    assert c.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "   "}).json()["label"] is None
    assert _labels(c, saved)[1] is None
    c.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "y"})
    assert c.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": None}).json()["label"] is None
    assert _labels(c, saved)[1] is None


def test_ANOTHER_member_cannot_name_someone_elses_version(app, saved):
    """The mutation-proving half: the owner's name must survive another member's attempt."""
    owner = _client(app, OWNER)
    assert owner.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "mine"}).status_code == 200
    other = _client(app, OTHER)
    r = other.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "hijacked"})
    assert r.status_code == 404
    r = other.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": None})
    assert r.status_code == 404
    owner = _client(app, OWNER)
    assert _labels(owner, saved) == {1: "mine", 2: None}
    # and the other member cannot read the history to see it either
    assert _client(app, OTHER).get(f"/api/user-definitions/{saved}/history").status_code == 404


def test_a_missing_version_is_404_and_a_bad_one_is_400(app, saved):
    c = _client(app, OWNER)
    assert c.put(f"/api/user-definitions/{saved}/versions/9/label", json={"label": "x"}).status_code == 404
    assert c.put(f"/api/user-definitions/{saved}/versions/0/label", json={"label": "x"}).status_code == 400
    assert c.put("/api/user-definitions/rsi/versions/1/label", json={"label": "x"}).status_code == 400


def test_a_name_over_60_characters_is_refused_with_the_members_sentence(app, saved):
    c = _client(app, OWNER)
    ok = c.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "a" * 60})
    assert ok.status_code == 200 and ok.json()["label"] == "a" * 60
    r = c.put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "a" * 61})
    assert r.status_code == 400
    assert r.json()["detail"] == "A version name is at most 60 characters."
    assert _labels(c, saved)[1] == "a" * 60


def test_a_free_member_is_refused(app, saved):
    app.dependency_overrides[get_current_user_with_plan] = lambda: {"id": OWNER, "role": "user", "plan": "free"}
    r = TestClient(app).put(f"/api/user-definitions/{saved}/versions/1/label", json={"label": "x"})
    assert r.status_code == 402


@pytest.mark.parametrize("raw, want", [
    ("plain", "plain"),
    ("two\nlines\there", "two lines here"),
    ("zero​width", "zerowidth"),
    ("bidi ‮evil‬", "bidi evil"),
    ("bell\x07", "bell"),
    ("<b>tags stay as text</b>", "<b>tags stay as text</b>"),
    ("  nbsp   em ", "nbsp em"),
    ("", None),
    (None, None),
])
def test_the_name_is_cleaned_to_one_line_of_plain_text(raw, want):
    assert svc.clean_version_label(raw) == want


def test_a_non_text_name_is_refused():
    with pytest.raises(ValueError):
        svc.clean_version_label(5)


def test_an_OLDER_database_gains_the_table_and_its_versions_read_as_unnamed(tmp_path, monkeypatch):
    """A database made before this feature: the next ensure creates the table, and every version reads unnamed."""
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "old.db"))
    svc._reset_ensured()
    svc._init_db()
    svc.save(OWNER, "u_0123456789ab", defn(20, def_id="u_0123456789ab"))
    with contextlib.closing(sqlite3.connect(svc._DB_PATH)) as c:
        c.execute("DROP TABLE definition_version_labels")
        c.commit()
    svc._reset_ensured()
    assert [h["label"] for h in svc.history(OWNER, "u_0123456789ab")] == [None]
    assert svc.set_version_label(OWNER, "u_0123456789ab", 1, "named")["label"] == "named"
    assert [h["label"] for h in svc.history(OWNER, "u_0123456789ab")] == ["named"]


def test_naming_is_APPEND_ONLY_the_version_row_is_untouched(store):  # noqa: F811
    """The store's invariant (`test_the_MODULE_ISSUES_NO_UPDATE_STATEMENT...`): a name is a row beside the
    version, so the version row a pin points at is byte-for-byte what it was."""
    svc.save(OWNER, "u_0123456789ab", defn(20, def_id="u_0123456789ab"))
    with contextlib.closing(sqlite3.connect(svc._DB_PATH)) as c:
        before = c.execute("SELECT * FROM user_definitions").fetchall()
    svc.set_version_label(OWNER, "u_0123456789ab", 1, "one")
    svc.set_version_label(OWNER, "u_0123456789ab", 1, "two")
    svc.set_version_label(OWNER, "u_0123456789ab", 1, "")
    svc.set_version_label(OWNER, "u_0123456789ab", 1, "three")
    with contextlib.closing(sqlite3.connect(svc._DB_PATH)) as c:
        assert c.execute("SELECT * FROM user_definitions").fetchall() == before
        assert [r[0] for r in c.execute("SELECT label FROM definition_version_labels ORDER BY id")] == \
            ["one", "two", None, "three"]
    assert [h["label"] for h in svc.history(OWNER, "u_0123456789ab")] == ["three"]


def test_the_names_leave_with_the_member():
    from api.services import user_definitions_erasure as ude
    assert "definition_version_labels" in ude.MEMBER_TABLES

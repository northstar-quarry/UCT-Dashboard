"""(2026-12-29) A shared JavaScript indicator carries its code, and every share answer says so.

A program's document IS its source (``compute.source``): a chart cannot draw it without it, so a link hands it over, as
a pasted Pine indicator's does. ⚰️ The disclosure asked only whether the document was a pasted Pine one, so a program's
author read no warning before making a link or publishing to the library, and the answer said ``includesSource: false``
beside the source itself. Programs here are written for the test.
"""
from __future__ import annotations

import pytest

from api.services import runtime_definitions, script_definitions
from api.services import user_definitions as svc
from tests.test_share_privacy import AUTHOR, VIEWER, _as, _ast_doc, store  # noqa: F401 -- the store fixture is autouse

SRC = "indicator({ outputs: { hit: {} }, compute(bar) { return { hit: bar.close > bar.open } } })"


def _program() -> dict:
    def_id = svc.new_def_id()
    return {"schemaVersion": 1, "id": def_id, "version": 1,
            "compute": {"kind": "script", "fn": f"script:{def_id}", "rev": 1, "source": SRC, "data": []},
            "meta": {"name": "Up day", "shortName": "UP", "repaint": "non-repainting"}, "placement": {"target": "pane"},
            "inputs": [], "plots": [{"key": "hit", "label": "hit", "style": "line"}]}


def test_a_programs_share_says_it_carries_the_source_before_a_link_exists_and_after():
    d = _program()
    svc.save(AUTHOR, d["id"], d)
    me = _as(AUTHOR)
    url = f"/api/user-definitions/{d['id']}/share"
    assert me.get(url).json() == {"token": None, "includesSource": True}       # read-only: no link was made
    minted = me.post(url).json()
    assert minted["includesSource"] is True
    assert me.get(url).json()["includesSource"] is True
    seen = _as(VIEWER).get(f"/api/user-definitions/shared/{minted['token']}").json()
    # the fact the sentence is about: whoever has the link holds the code
    assert seen["definition"]["compute"]["source"] == SRC and seen["includesSource"] is True


def test_publishing_a_program_to_the_library_says_it_too():
    d = _program()
    svc.save(AUTHOR, d["id"], d)
    r = _as(AUTHOR).post(f"/api/user-definitions/{d['id']}/list")
    assert r.status_code == 200, r.text
    assert r.json()["includesSource"] is True


def test_the_disclosure_follows_the_version_the_link_pins():
    d = _program()
    svc.save(AUTHOR, d["id"], d)
    me = _as(AUTHOR)
    url = f"/api/user-definitions/{d['id']}/share"
    token = me.post(url).json()["token"]
    formula = {**_ast_doc(), "id": d["id"]}
    put = me.put(f"/api/user-definitions/{d['id']}", json={"definition": formula})
    assert put.status_code == 200, put.text
    assert me.get(url).json()["includesSource"] is True                         # the link still hands out the program
    assert _as(VIEWER).get(f"/api/user-definitions/shared/{token}").json()["includesSource"] is True
    assert me.post(url).json()["includesSource"] is False                       # re-made: it pins the formula now
    assert me.get(url).json()["includesSource"] is False


@pytest.mark.parametrize("h,carries", [
    (script_definitions.HASH_PREFIX + "ab", True), (runtime_definitions.HASH_PREFIX + "ab", True),
    ("sha256:ab", False), ("", False), (None, False), (7, False)])
def test_a_pinned_versions_lane_is_read_off_its_stored_hash(h, carries):
    assert svc.pinned_shares_source({"ast_hash": h}) is carries


def test_a_formula_and_a_stranger_read_no_disclosure():
    d, p = _ast_doc(), _program()
    svc.save(AUTHOR, d["id"], d)
    svc.save(AUTHOR, p["id"], p)
    assert _as(AUTHOR).get(f"/api/user-definitions/{d['id']}/share").json() == {"token": None, "includesSource": False}
    assert _as(VIEWER).get(f"/api/user-definitions/{p['id']}/share").json() == {"token": None, "includesSource": False}
    assert svc.shares_source(None) is False and svc.shares_source({}) is False

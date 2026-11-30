"""G12 — the community library's CREDIT and REMIX CHAIN.

  * Attribution is the owner's own words, typed at publish (`credit`), never a display name or a
    member id. A listing published without one is unnamed, and no answer carries a member id.
  * A copy installed from a listing and published again names where it was remixed from, but only
    while that source is itself listed: a withdrawn source reads as "not in the library", with no
    name and no credit.
  * Credit is kept through edits: a save that sends no `origin` (the Builder rebuilds the document)
    keeps the stored copy's lineage.
"""
from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import user_definitions as router_mod
from api.services import user_definitions as svc
from api.services import user_definitions_erasure as ude

AUTHOR = "u-author"
REMIXER = "u-remixer"
THIRD = "u-third"


def defn(def_id: str, name: str = "My Average", period: int = 20) -> dict:
    return {
        "schemaVersion": 1, "id": def_id, "version": 1,
        "meta": {"name": name, "shortName": "MA", "repaint": "non-repainting"},
        "compute": {"kind": "ast", "ast": {"type": "call", "name": "sma", "args": [
            {"type": "series", "name": "close"}, {"type": "num", "value": period}]}},
        "placement": {"target": "price"},
        "plots": [{"key": "value", "style": "line", "role": "primary"}],
        "inputs": [],
    }


def did(n: int) -> str:
    return "u_%012d" % n


@pytest.fixture()
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "defs.db"))
    svc._init_db()
    return svc


def _entry(store, token):
    return next(e for e in store.public_library(limit=60)["entries"] if e["token"] == token)


def _remix(store, *, credit_src="Pat Trader", credit_remix="Remixer"):
    """AUTHOR lists did(1); REMIXER installs it, edits it, lists the copy."""
    store.save(AUTHOR, did(1), defn(did(1), name="Base Average"))
    src = store.publish(AUTHOR, did(1), credit=credit_src)
    copy = store.install_share(REMIXER, src["token"])
    edited = dict(store.get(REMIXER, copy["def_id"])["definition"])
    edited.pop("origin", None)                                   # the Builder sends no origin
    edited["meta"] = dict(edited["meta"], name="Faster Average")
    store.save(REMIXER, copy["def_id"], edited)
    out = store.publish(REMIXER, copy["def_id"], credit=credit_remix)
    return src, copy, out


# ─── the credit line ───────────────────────────────────────────────────────

def test_a_listing_carries_the_owners_credit_line_and_unnamed_when_none_was_given(store):
    store.save(AUTHOR, did(1), defn(did(1)))
    named = store.publish(AUTHOR, did(1), credit="  Pat   Trader ")
    store.save(THIRD, did(2), defn(did(2), name="Plain"))
    unnamed = store.publish(THIRD, did(2))
    assert named["credit"] == "Pat Trader"                      # spaces collapsed, nothing else changed
    assert _entry(store, named["token"])["credit"] == "Pat Trader"
    assert _entry(store, unnamed["token"])["credit"] is None
    assert store.listing_credit(AUTHOR, did(1)) == "Pat Trader"


def test_an_empty_line_unnames_a_listing_and_publishing_without_one_keeps_the_last(store):
    store.save(AUTHOR, did(1), defn(did(1)))
    store.publish(AUTHOR, did(1), credit="Pat Trader")
    store.publish(AUTHOR, did(1))                               # no credit sent: unchanged
    assert store.listing_credit(AUTHOR, did(1)) == "Pat Trader"
    store.publish(AUTHOR, did(1), credit="")
    assert store.listing_credit(AUTHOR, did(1)) is None


@pytest.mark.parametrize("bad", ["pat@example.com", "https://x.io", "www.trader.io", "x" * 41,
                                 "<b>me</b>", "-leading", 7])
def test_a_line_that_is_not_a_byline_is_refused_and_nothing_is_listed(store, bad):
    store.save(AUTHOR, did(1), defn(did(1)))
    with pytest.raises(store.ShareRefused) as exc:
        store.publish(AUTHOR, did(1), credit=bad)
    assert exc.value.reason == "credit"
    assert store.listing_status(AUTHOR, did(1))["requested"] is False
    assert store.public_library()["entries"] == []


def test_no_library_answer_carries_a_member_id(store):
    _src, _copy, out = _remix(store)
    text = json.dumps(store.public_library(limit=60))
    assert AUTHOR not in text and REMIXER not in text


# ─── the remix chain ───────────────────────────────────────────────────────

def test_a_published_remix_names_its_listed_source_and_that_sources_credit(store):
    src, _copy, out = _remix(store)
    assert _entry(store, out["token"])["remixed_from"] == [
        {"listed": True, "name": "Base Average", "credit": "Pat Trader"}]
    assert _entry(store, out["token"])["credit"] == "Remixer"
    assert _entry(store, src["token"])["remixed_from"] == []    # an original is no remix


def test_a_withdrawn_source_reads_as_not_in_the_library_with_no_name(store):
    _src, _copy, out = _remix(store)
    store.unpublish(AUTHOR, did(1))
    assert _entry(store, out["token"])["remixed_from"] == [
        {"listed": False, "name": None, "credit": None}]


def test_the_chain_walks_back_through_a_remix_of_a_remix(store):
    _src, copy, out = _remix(store)
    third = store.install_share(THIRD, out["token"])
    held = store.get(THIRD, third["def_id"])["definition"]
    store.save(THIRD, third["def_id"], dict(held, meta={"name": "Third Take"}))
    last = store.publish(THIRD, third["def_id"])
    assert _entry(store, last["token"])["remixed_from"] == [
        {"listed": True, "name": "Faster Average", "credit": "Remixer"},
        {"listed": True, "name": "Base Average", "credit": "Pat Trader"},
    ]


def test_an_author_who_left_ends_the_chain_unnamed(store):
    _src, _copy, out = _remix(store)
    store.purge_user(AUTHOR)
    assert _entry(store, out["token"])["remixed_from"] == [
        {"listed": False, "name": None, "credit": None}]


# ─── credit kept through edits ─────────────────────────────────────────────

def test_an_edit_that_sends_no_origin_keeps_the_copys_lineage(store):
    _src, copy, _out = _remix(store)
    stored = store.get(REMIXER, copy["def_id"])["definition"]
    assert stored["origin"]["def_id"] == did(1)
    assert stored["origin"]["author_id"] == AUTHOR               # the server's, kept
    assert stored["meta"]["name"] == "Faster Average"            # and the edit landed


def test_a_definition_that_was_never_a_copy_gains_no_origin(store):
    store.save(AUTHOR, did(1), defn(did(1)))
    store.save(AUTHOR, did(1), defn(did(1), name="Renamed"))
    assert "origin" not in store.get(AUTHOR, did(1))["definition"]


# ─── erasure and the router ────────────────────────────────────────────────

def test_the_credit_table_leaves_with_its_owner(store):
    assert "definition_listing_credits" in ude.MEMBER_TABLES
    store.save(AUTHOR, did(1), defn(did(1)))
    store.publish(AUTHOR, did(1), credit="Pat Trader")
    store.purge_user(AUTHOR)
    assert store.listing_credit(AUTHOR, did(1)) is None


@pytest.fixture()
def client(store):
    app = FastAPI()
    app.include_router(router_mod.router)
    who = {"id": AUTHOR, "role": "member"}
    app.dependency_overrides[router_mod.require_paid] = lambda: who
    return TestClient(app), who


def test_the_publish_route_takes_an_optional_credit_and_refuses_a_bad_one_by_name(client, store):
    c, _who = client
    store.save(AUTHOR, did(1), defn(did(1)))
    bad = c.post(f"/api/user-definitions/{did(1)}/list", json={"credit": "me@example.com"})
    assert bad.status_code == 400 and bad.json()["detail"]["reason"] == "credit"
    ok = c.post(f"/api/user-definitions/{did(1)}/list", json={"credit": "Pat Trader"})
    assert ok.status_code == 200 and ok.json()["credit"] == "Pat Trader"
    bare = c.post(f"/api/user-definitions/{did(1)}/list")       # no body: still publishes
    assert bare.status_code == 200 and bare.json()["credit"] == "Pat Trader"

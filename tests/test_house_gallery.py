"""E5 — the house starter gallery, and the owner's rule over it.

OWNER RULE: no house indicator reaches a member until the owner approves THAT entry.
So the rails here are on the gate: an unapproved entry never appears (including the
near-misses a hand edit could produce: "true", 1, a missing key), an approved one does and
is marked `house`, a broken file offers NOTHING, and the shipped file passes the schema.
"""
from __future__ import annotations

import json

import pytest

from api.services import house_gallery as hg


def _entry(i: str, approved, **over) -> dict:
    e = {"id": i, "title": f"Title {i}", "summary": "What it shows.", "category": "trend",
         "prompt": "Plot the 21 day EMA on the price chart.", "approved": approved}
    e.update(over)
    return e


def _write(tmp_path, entries, name="g.json"):
    p = tmp_path / name
    p.write_text(json.dumps({"entries": entries}), encoding="utf-8")
    return p


# ─── the gate ────────────────────────────────────────────────────────────────


def test_unapproved_entries_never_appear(tmp_path):
    p = _write(tmp_path, [_entry("a-one", False), _entry("b-two", False)])
    assert hg.approved_entries(p) == []


def test_CONTROL_an_approved_entry_appears_marked_house(tmp_path):
    """Without this, the test above passes for a reader that returns nothing at all."""
    p = _write(tmp_path, [_entry("a-one", False), _entry("b-two", True)])
    got = hg.approved_entries(p)
    assert [e["id"] for e in got] == ["b-two"]
    assert got[0]["house"] is True
    assert got[0]["prompt"] == "Plot the 21 day EMA on the price chart."
    assert "approved" not in got[0]


@pytest.mark.parametrize("almost", ["true", 1, "yes", None])
def test_only_a_literal_true_is_approval(tmp_path, almost):
    """A hand edit that writes "true" or 1 is a schema problem, and a schema problem offers
    nothing at all, not even the entries that WERE approved properly."""
    p = _write(tmp_path, [_entry("a-one", almost), _entry("b-two", True)])
    assert hg.approved_entries(p) == []


def test_a_missing_approved_key_offers_nothing(tmp_path):
    e = _entry("a-one", True)
    del e["approved"]
    p = _write(tmp_path, [e, _entry("b-two", True)])
    assert hg.approved_entries(p) == []


def test_an_unreadable_or_missing_file_offers_nothing(tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text("{not json", encoding="utf-8")
    assert hg.approved_entries(bad) == []
    assert hg.approved_entries(tmp_path / "missing.json") == []


# ─── the schema ──────────────────────────────────────────────────────────────


def test_the_shipped_file_passes_the_schema():
    doc = hg.load()
    assert hg.schema_problems(doc) == []
    assert len(doc["entries"]) >= 20


def test_the_shipped_files_approved_set_is_exactly_what_the_reader_offers():
    doc = hg.load()
    want = [e["id"] for e in doc["entries"] if e["approved"] is True]
    assert [e["id"] for e in hg.approved_entries()] == want


@pytest.mark.parametrize("over,needle", [
    ({"id": "Has Spaces"}, "slug"),
    ({"category": "astrology"}, "category"),
    ({"prompt": "x" * (hg.PROMPT_MAX + 1)}, "cap"),
    ({"title": "  "}, "title"),
    ({"extra": 1}, "keys"),
])
def test_schema_names_each_problem(over, needle):
    assert any(needle in p for p in hg.schema_problems({"entries": [_entry("a-one", False, **over)]}))


def test_schema_refuses_duplicate_ids():
    probs = hg.schema_problems({"entries": [_entry("a-one", False), _entry("a-one", False)]})
    assert any("duplicate" in p for p in probs)


# ─── the library route ───────────────────────────────────────────────────────


@pytest.fixture()
def store(tmp_path, monkeypatch):
    from api.services import user_definitions as svc
    monkeypatch.setattr(svc, "_DB_PATH", str(tmp_path / "defs.db"))
    svc._init_db()
    return svc


def test_the_library_route_carries_approved_house_entries_on_the_first_page_only(store, tmp_path, monkeypatch):
    from api.routers import user_definitions as router
    monkeypatch.setattr(hg, "GALLERY_PATH",
                        _write(tmp_path, [_entry("a-one", False), _entry("b-two", True)]))
    first = router.public_library(limit=24, after=None, user={"id": "u-x"})
    assert [e["id"] for e in first["house"]] == ["b-two"]
    assert all(e["house"] is True for e in first["house"])
    assert first["entries"] == []          # the members' list is untouched
    later = router.public_library(limit=24, after=5, user={"id": "u-x"})
    assert later["house"] == []


def test_CONTROL_with_nothing_approved_the_route_offers_no_house_entries(store, tmp_path, monkeypatch):
    from api.routers import user_definitions as router
    monkeypatch.setattr(hg, "GALLERY_PATH", _write(tmp_path, [_entry("a-one", False)]))
    assert router.public_library(limit=24, after=None, user={"id": "u-x"})["house"] == []

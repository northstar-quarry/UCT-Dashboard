"""The Desk Archive tab is owner-only (owner ruling 2026-12-05)."""
from api.routers import auth


def test_desk_archive_tab_owner_only(monkeypatch):
    monkeypatch.setenv("ADMIN_EMAILS", "owner@example.com,team@example.com")
    monkeypatch.setenv("WISDOM_ARCHIVE_ENABLED", "1")
    assert auth._desk_archive_tab({"email": "owner@example.com"}) is True
    assert auth._desk_archive_tab({"email": "team@example.com"}) is False   # an admin, not the owner
    assert auth._desk_archive_tab({"email": "member@example.com"}) is False
    assert auth._desk_archive_tab({}) is False
    monkeypatch.setenv("WISDOM_ARCHIVE_ENABLED", "0")
    assert auth._desk_archive_tab({"email": "owner@example.com"}) is False  # archive off: dark for all


def test_archive_page_reads_are_owner_only(monkeypatch):
    import pytest
    from fastapi import HTTPException
    from api.routers import wisdom_archive as wa
    monkeypatch.setenv("ADMIN_EMAILS", "owner@example.com,team@example.com")
    wa._require_owner_view({"email": "owner@example.com"})                 # owner passes
    for who in ({"email": "team@example.com"}, {"email": "member@example.com"}, {}):
        with pytest.raises(HTTPException) as e:
            wa._require_owner_view(who)
        assert e.value.status_code == 404
    src = open(wa.__file__, encoding="utf-8").read()
    for fn in ("def member_search", "def member_stats", "def member_trader"):
        body = src.split(fn, 1)[1].split("\n@", 1)[0]
        assert "_require_owner_view(_user)" in body, fn

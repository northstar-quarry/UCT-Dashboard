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

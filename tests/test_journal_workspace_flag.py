"""JOURNAL_WORKSPACE_ENABLED: the Journal as a workspace of boards, read per request.

Three values through the same parse as the Screener and Terminal flags (`_breadth_dc_scope`):
unset / 0 = off, `admin` = admins only, 1 = every member who has the Journal. A value the parse
does not know is OFF. The payload key is present only when on, so with the flag off
`/api/auth/me` is what it was before this flag existed.
"""
import importlib
import json
import pathlib

import pytest

FLAG = "JOURNAL_WORKSPACE_ENABLED"
KEY = "journal_workspace_enabled"
ROOT = pathlib.Path(__file__).resolve().parents[1]


@pytest.fixture
def auth(monkeypatch):
    monkeypatch.delenv(FLAG, raising=False)
    import api.routers.auth as mod
    return importlib.reload(mod)


def test_unset_is_off_for_everyone_and_the_key_is_absent(auth):
    assert auth._journal_workspace_flag(is_admin=True) == {}
    assert auth._journal_workspace_flag(is_admin=False) == {}


@pytest.mark.parametrize("raw", ["1", "true", "yes", "on", " 1 ", "TRUE"])
def test_on_values_are_on_for_members(auth, monkeypatch, raw):
    monkeypatch.setenv(FLAG, raw)
    assert auth._journal_workspace_flag(is_admin=False) == {KEY: True}
    assert auth._journal_workspace_flag(is_admin=True) == {KEY: True}


@pytest.mark.parametrize("raw", ["admin", "ADMIN", " admin "])
def test_admin_means_admins_only_and_a_member_gets_off(auth, monkeypatch, raw):
    monkeypatch.setenv(FLAG, raw)
    assert auth._journal_workspace_flag(is_admin=True) == {KEY: True}
    assert auth._journal_workspace_flag(is_admin=False) == {}


@pytest.mark.parametrize("raw", ["0", "false", "off", "no", "", "flase", "admins", "2", "1;admin"])
def test_off_and_unknown_values_are_off_for_everyone(auth, monkeypatch, raw):
    monkeypatch.setenv(FLAG, raw)
    assert auth._journal_workspace_flag(is_admin=True) == {}
    assert auth._journal_workspace_flag(is_admin=False) == {}


def test_is_admin_defaults_false_so_a_caller_that_forgets_the_role_fails_closed(auth, monkeypatch):
    monkeypatch.setenv(FLAG, "admin")
    assert auth._journal_workspace_flag() == {}


def test_it_does_not_ride_on_a_sibling_flag(auth, monkeypatch):
    monkeypatch.setenv("TERMINAL_BOARD_TABS_ENABLED", "1")
    monkeypatch.setenv("SCREENER_SCAN_BOARD_ENABLED", "1")
    assert auth._journal_workspace_flag(is_admin=True) == {}


def test_the_client_reads_the_key_the_server_sends():
    """One name on both sides: the auth context reads exactly the key this flag puts on the payload."""
    src = (ROOT / "app" / "src" / "context" / "AuthContext.jsx").read_text(encoding="utf-8")
    assert f"d.{KEY} === true" in src


def test_the_flag_is_in_the_ledger_as_dark():
    entry = json.loads((ROOT / "docs" / "feature_flags.json").read_text(encoding="utf-8"))["flags"][FLAG]
    assert entry["status"] == "dark"
    assert entry["where"] == []

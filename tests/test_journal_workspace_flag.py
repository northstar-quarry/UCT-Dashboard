"""JOURNAL_WORKSPACE_ENABLED: the Journal as a workspace of boards, read per request.
JOURNAL_DAY_NOTE_ENABLED: one note for each day, the way back from it.

Three values through the same parse as the Screener and Terminal flags (`_breadth_dc_scope`):
0 = off, `admin` = admins only, 1 = every member who has the Journal. Unset, or a value the parse
does not know, is the flag's default: OFF for the first, ON for the second. The payload keys are
always present, True or False: the first flag is member-facing, and an absent key reads as
"unknown" in the feature list, which announced it while it was off.
"""
import importlib
import json
import pathlib

import pytest

FLAG = "JOURNAL_WORKSPACE_ENABLED"
KEY = "journal_workspace_enabled"
DAY_FLAG, DAY_KEY = "JOURNAL_DAY_NOTE_ENABLED", "journal_day_note_enabled"
ROOT = pathlib.Path(__file__).resolve().parents[1]


@pytest.fixture
def auth(monkeypatch):
    monkeypatch.delenv(FLAG, raising=False)
    monkeypatch.delenv(DAY_FLAG, raising=False)
    import api.routers.auth as mod
    return importlib.reload(mod)


def on(auth, **who):
    """The answer about the boards; that about the day's note is its own case below."""
    out = auth._journal_workspace_flag(**who)
    assert set(out) == {KEY, DAY_KEY}
    return out[KEY]


def test_unset_is_off_for_everyone_and_says_so_explicitly(auth):
    assert on(auth, is_admin=True) is False
    assert on(auth, is_admin=False) is False


@pytest.mark.parametrize("raw", ["1", "true", "yes", "on", " 1 ", "TRUE"])
def test_on_values_are_on_for_members(auth, monkeypatch, raw):
    monkeypatch.setenv(FLAG, raw)
    assert on(auth, is_admin=False) is True
    assert on(auth, is_admin=True) is True


@pytest.mark.parametrize("raw", ["admin", "ADMIN", " admin "])
def test_admin_means_admins_only_and_a_member_gets_off(auth, monkeypatch, raw):
    monkeypatch.setenv(FLAG, raw)
    assert on(auth, is_admin=True) is True
    assert on(auth, is_admin=False) is False


@pytest.mark.parametrize("raw", ["0", "false", "off", "no", "", "flase", "admins", "2", "1;admin"])
def test_off_and_unknown_values_are_off_for_everyone(auth, monkeypatch, raw):
    monkeypatch.setenv(FLAG, raw)
    assert on(auth, is_admin=True) is False
    assert on(auth, is_admin=False) is False


def test_is_admin_defaults_false_so_a_caller_that_forgets_the_role_fails_closed(auth, monkeypatch):
    monkeypatch.setenv(FLAG, "admin")
    monkeypatch.setenv(DAY_FLAG, "admin")
    assert auth._journal_workspace_flag() == {KEY: False, DAY_KEY: False}


def test_it_does_not_ride_on_a_sibling_flag(auth, monkeypatch):
    monkeypatch.setenv("TERMINAL_BOARD_TABS_ENABLED", "1")
    monkeypatch.setenv("SCREENER_SCAN_BOARD_ENABLED", "1")
    monkeypatch.setenv(DAY_FLAG, "0")
    assert auth._journal_workspace_flag(is_admin=True) == {KEY: False, DAY_KEY: False}
    monkeypatch.setenv(FLAG, "1")
    assert auth._journal_workspace_flag(is_admin=True) == {KEY: True, DAY_KEY: False}


@pytest.mark.parametrize("raw, member, admin", [
    (None, True, True), ("1", True, True), ("flase", True, True), ("", True, True),
    ("0", False, False), ("off", False, False), (" FALSE ", False, False), ("admin", False, True),
])
def test_one_note_for_each_day_is_on_until_something_turns_it_off(auth, monkeypatch, raw, member, admin):
    if raw is not None:
        monkeypatch.setenv(DAY_FLAG, raw)
    assert auth._journal_workspace_flag(is_admin=False)[DAY_KEY] is member
    assert auth._journal_workspace_flag(is_admin=True)[DAY_KEY] is admin


@pytest.mark.parametrize("key", [KEY, DAY_KEY])
def test_the_client_reads_the_key_the_server_sends(key):
    """One name on both sides: the auth context reads exactly the keys these flags put on the payload. (A page that meets
    an older server gets no key for the day's note, and `=== true` then draws the four boxes, which that server knows.)"""
    src = (ROOT / "app" / "src" / "context" / "AuthContext.jsx").read_text(encoding="utf-8")
    assert "const on = (key, set) => [key, (d) => d[key] === true, set]" in src
    assert f"d.{key} === true" in src or f"on('{key}', " in src


def test_the_flag_is_in_the_ledger_as_dark():
    entry = json.loads((ROOT / "docs" / "feature_flags.json").read_text(encoding="utf-8"))["flags"][FLAG]
    assert entry["status"] == "dark"
    assert entry["where"] == []

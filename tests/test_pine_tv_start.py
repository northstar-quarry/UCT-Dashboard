"""PINE_TV_START: who sees a script run from TradingView's first bar on an intraday chart.

Off by default, read per request, the same admin test and the same payload as the per-bar pane's own switch
(`tests/test_pine_runtime_switch_on.py`). It decides nothing on the server beyond that one boolean.
"""
import importlib
import json
import pathlib

import pytest

from api.services import runtime_definitions as rt

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _flag(role):
    auth = importlib.import_module("api.routers.auth")
    user = {"id": "u1", "email": "x@example.com", "role": role}
    return auth._access_payload(user, "free")["pine_tv_start_enabled"]


@pytest.fixture(autouse=True)
def _unset(monkeypatch):
    monkeypatch.delenv(rt.TV_START_ENV, raising=False)


def test_unset_is_off_for_everyone():
    assert [_flag(r) for r in ("admin", "member", None)] == [False, False, False]


@pytest.mark.parametrize("value,admin,member", [
    ("off", False, False), ("admins", True, False), ("all", True, True), (" Admins ", True, False),
    ("admin", False, False), ("1", False, False), ("true", False, False), ("cohort", False, False), ("", False, False),
])
def test_each_value_and_every_misspelling(monkeypatch, value, admin, member):
    monkeypatch.setenv(rt.TV_START_ENV, value)
    assert (_flag("admin"), _flag("member"), _flag(None)) == (admin, member, member)


def test_it_is_read_per_request(monkeypatch):
    monkeypatch.setenv(rt.TV_START_ENV, "all")
    assert _flag("member") is True
    monkeypatch.setenv(rt.TV_START_ENV, "off")
    assert _flag("member") is False


def test_it_does_not_open_the_pane_or_move_with_it(monkeypatch):
    monkeypatch.setenv(rt.TV_START_ENV, "all")
    monkeypatch.setenv(rt.STAGE_ENV, "off")
    assert rt.pane_permitted("admin") is False


def test_an_unreadable_switch_is_off_and_never_a_failed_sign_in(monkeypatch):
    monkeypatch.setenv(rt.TV_START_ENV, "all")
    monkeypatch.setattr(rt, "tv_start_permitted", lambda role: 1 / 0)
    assert _flag("admin") is False


def test_the_ledger_says_what_the_code_reads():
    led = json.loads((ROOT / "docs" / "feature_flags.json").read_text(encoding="utf-8"))["flags"]["PINE_TV_START"]
    default, values = rt.PINE_RUNTIME_MODE_FLAGS["PINE_TV_START"]
    assert (led["default"], tuple(led["values"])) == (default, values) == ("off", ("off", "admins", "all"))


def test_no_server_lane_hands_a_run_the_stamp():
    """Alerts, scans and backtests answer such a script as they did: only the page stamps a start."""
    named = [p.relative_to(ROOT).as_posix() for p in (ROOT / "api").rglob("*.py") if "tvRunStart" in p.read_text(encoding="utf-8")]
    assert named == []

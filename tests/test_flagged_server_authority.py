"""P0 2026-12 (Lane M1): the account's flags are server-authoritative.

The page used to post its whole local copy on every load (`{"symbols": [...]}` =
full replace), so a fresh device's EMPTY copy erased the account's flags. The
route now takes CHANGES (`{"add": [...], "remove": [...]}`) and answers with the
full set; the legacy whole-set form refuses the exact shape of the loss (an empty
replace over a non-empty set).
"""
import uuid

import pytest
from fastapi import HTTPException

import api.services.auth_db as _auth_db
from api.routers import watchlists as wl_router
from api.services import watchlist_service


@pytest.fixture(autouse=True)
def auth(tmp_path, monkeypatch):
    p = tmp_path / "auth.db"
    monkeypatch.setenv("AUTH_DB_PATH", str(p))
    monkeypatch.setattr(_auth_db, "_DB_PATH", str(p))
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    _auth_db.init_db()
    return p


def _user() -> dict:
    uid = "u-" + uuid.uuid4().hex[:12]
    conn = _auth_db.get_connection()
    try:
        conn.execute(
            "INSERT INTO users (id, email, password_hash, role) VALUES (?,?,?,?)",
            (uid, f"{uid}@example.test", "x", "member"))
        conn.commit()
    finally:
        conn.close()
    return {"id": uid, "display_name": "T"}


def _syms(result) -> set:
    return {i["sym"] for i in result["items"]}


def _sync(user, **body):
    return wl_router.sync_flagged(wl_router.FlaggedSync(**body), user)


def test_empty_delta_from_a_fresh_device_keeps_and_returns_the_server_set():
    u = _user()
    _sync(u, add=["NVDA", "AAPL"])
    # A new device's first request: nothing to change, just "what are my flags?"
    out = _sync(u)
    assert _syms(out) == {"NVDA", "AAPL"}
    assert _syms(watchlist_service.get_or_create_flagged_list(u["id"])) == {"NVDA", "AAPL"}


def test_delta_adds_and_removes_only_what_it_names():
    u = _user()
    _sync(u, add=["NVDA", "AAPL", "AMD"])
    out = _sync(u, add=["pltr"], remove=["AAPL", "NOT_THERE"])
    assert _syms(out) == {"NVDA", "AMD", "PLTR"}


def test_delta_is_idempotent():
    u = _user()
    _sync(u, add=["NVDA"])
    _sync(u, add=["NVDA"])
    out = _sync(u, remove=["AMD"])
    assert [i["sym"] for i in out["items"]] == ["NVDA"]


def test_legacy_empty_whole_set_cannot_erase_a_non_empty_account():
    u = _user()
    _sync(u, add=["NVDA"])
    with pytest.raises(HTTPException) as e:
        _sync(u, symbols=[])
    assert e.value.status_code == 409
    assert _syms(watchlist_service.get_or_create_flagged_list(u["id"])) == {"NVDA"}


def test_legacy_whole_set_still_works_for_an_older_tab():
    u = _user()
    _sync(u, symbols=["NVDA", "AMD"])
    out = _sync(u, symbols=["AMD"])
    assert _syms(out) == {"AMD"}
    # empty over EMPTY is not a loss: allowed
    u2 = _user()
    assert _syms(_sync(u2, symbols=[])) == set()


def test_accounts_are_isolated():
    a, b = _user(), _user()
    _sync(a, add=["NVDA"])
    _sync(b, add=["AMD"])
    assert _syms(_sync(a)) == {"NVDA"}
    assert _syms(_sync(b)) == {"AMD"}

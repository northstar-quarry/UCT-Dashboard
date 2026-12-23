"""Lane R1 #5 (2026-12-22): the Flagged list can be put in the member's own order ("Edit order").

`PUT /api/watchlists/flagged/reorder {"symbols": [...]}`. ⛔ AN ORDER, NEVER A SET: it only rewrites `sort_order` of
rows that exist, so a device holding an older copy can neither add nor erase a flag through it (the P0 the flagged
sync was rebuilt around, test_flagged_server_authority.py). No new storage: the order is the `sort_order` column of
the list's own `watchlist_items` rows, which an account deletion already removes with the list.
"""
import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api.services.auth_db as _auth_db
from api.middleware.auth_middleware import get_current_user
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
        conn.execute("INSERT INTO users (id, email, password_hash, role) VALUES (?,?,?,?)",
                     (uid, f"{uid}@example.test", "x", "member"))
        conn.commit()
    finally:
        conn.close()
    return {"id": uid, "display_name": "T"}


def _order(result) -> list:
    return [i["sym"] for i in result["items"]]


def _sync(user, **body):
    return wl_router.sync_flagged(wl_router.FlaggedSync(**body), user)


def _client(user):
    app = FastAPI()
    app.include_router(wl_router.router)
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


def test_the_route_puts_the_list_in_the_order_named_and_every_read_says_so():
    u = _user()
    _sync(u, add=["NVDA", "AAPL", "MSFT"])
    r = _client(u).put("/api/watchlists/flagged/reorder", json={"symbols": ["msft", "NVDA", "AAPL"]})
    assert r.status_code == 200, r.text
    assert _order(r.json()) == ["MSFT", "NVDA", "AAPL"]
    assert _order(watchlist_service.get_or_create_flagged_list(u["id"])) == ["MSFT", "NVDA", "AAPL"]
    # ⛔ it is the FLAGGED route, never the generic /{wl_id}/reorder reading "flagged" as a list id
    assert r.json()["is_flagged_list"] == 1


def test_an_order_never_adds_or_removes_a_flag():
    u = _user()
    _sync(u, add=["NVDA", "AAPL", "MSFT"])
    # an older device's copy: it names a flag the account dropped (TSLA) and lacks one it gained (MSFT)
    out = watchlist_service.reorder_flagged(u["id"], ["AAPL", "TSLA", "NVDA"])
    assert _order(out) == ["AAPL", "NVDA", "MSFT"]      # TSLA not added; MSFT kept, after the named ones


def test_a_new_flag_on_a_reordered_list_goes_to_the_end_where_the_page_shows_it():
    u = _user()
    _sync(u, add=["NVDA", "AAPL"])
    watchlist_service.reorder_flagged(u["id"], ["AAPL", "NVDA"])
    out = _sync(u, add=["AMD", "TSLA"])
    assert _order(out) == ["AAPL", "NVDA", "AMD", "TSLA"]
    # and a remove keeps the rest in the member's order
    assert _order(_sync(u, remove=["NVDA"])) == ["AAPL", "AMD", "TSLA"]


def test_CONTROL_a_list_never_reordered_keeps_its_old_order_byte_for_byte():
    u = _user()
    _sync(u, add=["NVDA"])
    _sync(u, add=["AAPL"])
    items = watchlist_service.get_or_create_flagged_list(u["id"])["items"]
    assert [i["sort_order"] for i in items] == [0, 0]   # the default, as before Lane R1


def test_no_flagged_list_is_a_404_and_a_huge_body_is_refused():
    u = _user()
    c = _client(u)
    assert c.put("/api/watchlists/flagged/reorder", json={"symbols": ["NVDA"]}).status_code == 404
    assert c.put("/api/watchlists/flagged/reorder", json={"symbols": ["X"] * 5001}).status_code == 400


def test_one_members_order_never_touches_anothers():
    a, b = _user(), _user()
    _sync(a, add=["NVDA", "AAPL"])
    _sync(b, add=["NVDA", "AAPL"])
    before = _order(watchlist_service.get_or_create_flagged_list(b["id"]))
    watchlist_service.reorder_flagged(a["id"], list(reversed(before)))
    assert _order(watchlist_service.get_or_create_flagged_list(b["id"])) == before

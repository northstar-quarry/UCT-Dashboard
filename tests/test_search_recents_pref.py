"""Lane RC — `search_recents`, the member's recent search picks, follow them to every device.

The list is one server preference, a JSON list of at most 20 distinct symbols, newest first, written by
`app/src/lib/searchRecentsSync.js` and read back on the member's other devices (the command palette and
the phone chart's symbol sheet). It is a NAMED schema, not `_PREF_OPAQUE`: it rides inside every
`GET /api/auth/preferences`, so a crafted value must not grow that blob or carry anything but symbols.

What this file makes impossible:
  1. The server's bounds drifting from the client's (both READ here, never retyped): a list the client
     keeps that the server refuses would be a silent "never syncs" for that member.
  2. A value that is not a list of distinct safe symbols, or is too long, being stored.
  3. The member's recents surviving an account deletion (the purge, then the cascade, the way the admin
     door and the self-delete door run it), or the OTHER member's going with them.
"""
import json
import os
import re
import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import auth as auth_router
from tests.authclients import PAID_MEMBER, authorize

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SYNC_JS = os.path.join(REPO, "app", "src", "lib", "searchRecentsSync.js")
RECENTS_JS = os.path.join(REPO, "app", "src", "pages", "charts", "mobile", "mobileRecents.js")


def _read(path):
    with open(path, encoding="utf-8") as fh:
        return fh.read()


def _js_int(path, pattern):
    m = re.search(pattern, _read(path))
    assert m, f"{pattern} not found in {path}: the read is broken"
    return int(m.group(1))


@pytest.fixture(scope="module")
def client():
    from api.services import auth_db

    auth_db.init_db()
    app = FastAPI()
    app.include_router(auth_router.router)
    authorize(app, PAID_MEMBER)
    return TestClient(app)


def _post(client, value):
    return client.post("/api/auth/preferences", json={"key": "search_recents", "value": value})


def test_the_server_rule_IS_the_clients_rule():
    assert auth_router._PREFERENCE_KEYS["search_recents"] == "search_recents"
    assert auth_router._SEARCH_RECENTS_MAX == _js_int(SYNC_JS, r"export const SEARCH_RECENTS_MAX = (\d+)\b")
    # the local list keeps exactly as many as the server does (mobileRecents CAP)
    assert auth_router._SEARCH_RECENTS_MAX == _js_int(RECENTS_JS, r"\bconst CAP = (\d+)\b")
    m = re.search(r"export const SEARCH_RECENT_SYMBOL = /(.+)/\s*$", _read(SYNC_JS), re.M)
    assert m, "SEARCH_RECENT_SYMBOL not found in searchRecentsSync.js"
    assert auth_router._SEARCH_RECENT_SYMBOL.pattern == m.group(1)
    # the largest list the client can keep fits the byte bound
    longest = json.dumps(["A" * 24] * auth_router._SEARCH_RECENTS_MAX, separators=(",", ":"))
    assert len(longest) <= auth_router._SEARCH_RECENTS_MAX_BYTES


@pytest.mark.parametrize("value", [
    "", "[]", '["AAPL"]', '["BRK.B","^VIX","BTC-USD","ES=F","NASDAQ:AAPL"]',
    json.dumps([f"T{i}" for i in range(20)]),
])
def test_what_the_client_writes_is_stored_and_read_back(client, value):
    r = _post(client, value)
    assert r.status_code == 200, r.text
    got = client.get("/api/auth/preferences", params={"keys": "search_recents"}).json()
    assert got.get("search_recents", "") == value


@pytest.mark.parametrize("value, why", [
    ('{"a":1}', "a list"),
    ("not json", "a list"),
    ('"AAPL"', "a list"),
    (json.dumps([f"T{i}" for i in range(21)]), "At most 20"),
    ('["AAPL","AAPL"]', "twice"),
    ('["aapl"]', "symbol"),
    ('["AA PL"]', "symbol"),
    ('["$IDX:MEMORY"]', "symbol"),
    ('[7]', "symbol"),
    ('["AAPL\\n"]', "symbol"),
    ('["<script>"]', "symbol"),
    ('["' + "A" * 25 + '"]', "symbol"),
    ("[" + " " * 1100 + "]", "too large"),
])
def test_anything_else_is_refused_and_nothing_is_stored(client, value, why):
    assert _post(client, '["KEEP"]').status_code == 200
    r = _post(client, value)
    assert r.status_code == 400, r.text
    assert why in r.json()["detail"]
    assert client.get("/api/auth/preferences", params={"keys": "search_recents"}).json()["search_recents"] == '["KEEP"]'


def test_the_recents_leave_with_the_account_and_the_other_members_stay(tmp_path, monkeypatch):
    """Account deletion ERASES the member's recent searches: they are a `user_preferences` row, and the
    deletion (purge, then the cascade beside the account row) takes every one of the member's rows."""
    from api.routers.auth import _cascade_delete_user
    from api.services import account_tombstones as at
    from api.services.journal_two import account_purge
    from tests.test_alert_erasure import GONE, STAYS, _auth_db

    monkeypatch.setenv(at.LOCAL_STORE_ENV, str(tmp_path / "tombs"))
    conn = _auth_db(tmp_path)

    def recents(uid):
        return conn.execute("SELECT COUNT(*) FROM user_preferences WHERE user_id = ? AND pref_key = 'search_recents'",
                            (uid,)).fetchone()[0]

    try:
        for uid in (GONE, STAYS):
            conn.execute("INSERT INTO user_preferences (id, user_id, pref_key, pref_value) "
                         "VALUES (?, ?, 'search_recents', '[\"AAPL\",\"NVDA\"]')", (f"sr-{uid}", uid))
        conn.commit()
        assert recents(GONE) == 1 and recents(STAYS) == 1   # non-vacuous
        account_purge.purge_user_data(GONE, conn)
        _cascade_delete_user(conn, GONE)
        assert conn.execute("SELECT id FROM users WHERE id = ?", (GONE,)).fetchone() is None
        assert recents(GONE) == 0, "a deleted member's recent searches survived the deletion"
        assert recents(STAYS) == 1
    finally:
        conn.close()

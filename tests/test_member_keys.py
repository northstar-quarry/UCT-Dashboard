"""I4 (2026-11-30) -- a member's own vendor API key feeds only their own links.

Held here (mutation-proved by ci/mutants/g14-i4.json):
  * STORED LIKE BROKER SECRETS: `crypto_box` (the broker family) on the way in, so the at-rest rotation tool's
    inventory carries the column (`tools/reencrypt_at_rest.py`); refused by name, nothing saved, when the box has no key;
  * NEVER BACK OUT: the list, the save answer and every series answer carry at most a masked tail; the routes answer
    `no-store`; a link that uses a key stores no key; no module but the store reads the keys table (so no export can);
  * USED ON THE SERVER ONLY, FOR ONE HOST: https on exactly the key's host, never followed to another address, and a
    failure's words never quote the request (a query-string key is in it);
  * ERASED with the account (`member_store_erasure`), the other member's keys untouched.
Every key here is built at run time (no key-shaped literal in the repo).
"""
from __future__ import annotations

import asyncio
import json
import secrets
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

from api.services import member_series as ms

ROOT = Path(__file__).resolve().parents[1]
A, B = "member-a", "member-b"
HOST = "data.example.com"


def a_key(n: int = 28) -> str:
    return "k" + secrets.token_hex(n)[: n - 1]


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("MEMBER_SERIES_DB_PATH", str(tmp_path / "member_series.db"))
    monkeypatch.setenv("BROKER_ENCRYPTION_KEY", Fernet.generate_key().decode())
    for n in ("BROKER_ENCRYPTION_KEYS_V1", "BROKER_ENCRYPTION_ACTIVE_VERSION"):
        monkeypatch.delenv(n, raising=False)
    yield


def stored(user=A):
    c = ms._connect()
    try:
        return [dict(r) for r in c.execute("SELECT * FROM member_series_keys WHERE user_id = ?", (user,))]
    finally:
        c.close()


# ── in, encrypted ────────────────────────────────────────────────────────────

def test_a_key_is_stored_encrypted_like_a_broker_secret_and_answered_masked():
    from api.services import crypto_box
    k = a_key()
    out = ms.save_key(A, "fmp", k, host="https://Data.Example.com/", param="apikey")
    assert out == {"name": "FMP", "host": HOST, "placement": "query", "param": "apikey", "masked": "••••" + k[-4:],
                   "readable": True, "usedBy": []}
    row = stored()[0]
    assert k not in json.dumps(row) and crypto_box.version_of(row["key_enc"]) == "v1"
    assert crypto_box.decrypt(row["key_enc"]) == k
    listed = ms.list_keys(A)
    assert listed[0]["masked"] == "••••" + k[-4:] and k not in json.dumps(listed)
    assert ms.list_keys(B) == []


def test_a_short_key_shows_no_characters_at_all():
    k = a_key(10)
    assert ms.save_key(A, "S", k, host=HOST)["masked"] == "••••"


def test_with_no_encryption_key_nothing_is_saved(monkeypatch):
    monkeypatch.delenv("BROKER_ENCRYPTION_KEY")
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.save_key(A, "FMP", a_key(), host=HOST)
    assert e.value.status == 503 and "cannot store a key safely" in e.value.message
    assert stored() == []


@pytest.mark.parametrize("kw,words", [
    ({"host": "not a host"}, "vendor's web address"),
    ({"host": HOST, "placement": "cookie"}, "query parameter (query) or as a header"),
    ({"host": HOST, "placement": "header", "param": "Cookie"}, "parameter or header"),
    ({"host": HOST, "param": "api key"}, "parameter or header"),
    ({"host": HOST, "secret": "has a space in it"}, "no spaces"),
    ({"host": HOST, "secret": "short"}, "no spaces"),
    ({"host": HOST, "name": "9bad"}, "Name the key"),
])
def test_each_bad_key_is_refused_by_name_and_nothing_is_saved(kw, words):
    kw = dict(kw)
    secret = kw.pop("secret", a_key())
    name = kw.pop("name", "FMP")
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.save_key(A, name, secret, **kw)
    assert words in e.value.message and secret not in e.value.message
    assert stored() == []


def test_at_most_ten_keys():
    for i in range(ms.MAX_KEYS_PER_MEMBER):
        ms.save_key(A, f"K{i}", a_key(), host=HOST)
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.save_key(A, "ONE_MORE", a_key(), host=HOST)
    assert e.value.status == 409
    ms.save_key(A, "K0", a_key(), host=HOST)                       # replacing one is not a new one


# ── used on the server, for one host ─────────────────────────────────────────

CSV = b"date,value\n2026-11-02,1\n2026-11-03,2\n"


def test_a_keyed_link_sends_the_key_only_in_the_request_and_stores_none_of_it():
    k = a_key()
    ms.save_key(A, "VENDOR", k, host=HOST, param="token")
    seen = []

    def fetcher(url, auth=None):
        seen.append((url, auth))
        return CSV

    out = ms.connect_web(A, "eps", f"https://{HOST}/v1/series?symbol=AAPL", date_field="date", value_field="value",
                         key_name="vendor", fetcher=fetcher)
    url, auth = seen[0]
    assert url == f"https://{HOST}/v1/series?symbol=AAPL" and auth.secret == k and auth.host == HOST
    assert k not in repr(auth)
    assert ms.keyed_request(url, auth) == (f"https://{HOST}/v1/series?symbol=AAPL&token={k}", None)
    assert out["series"]["keyName"] == "VENDOR" and out["placed"] == 2
    everything = json.dumps([out, ms.list_series(A), ms.list_keys(A), ms.describe(A, "EPS")])
    assert k not in everything
    assert ms.list_keys(A)[0]["usedBy"] == ["MY:EPS"]
    # the scheduled refresh uses it again, on the server
    seen.clear()
    assert ms.refresh(A, "eps", fetcher=fetcher)["ok"] is True
    assert seen[0][1].secret == k


def test_a_header_key_rides_a_header_and_replaces_nothing_in_the_link():
    k = a_key()
    auth = ms.KeyedAuth("V", HOST, "header", "X-API-Key", k)
    assert ms.keyed_request(f"https://{HOST}/a?b=1", auth) == (f"https://{HOST}/a?b=1", {"X-API-Key": k})
    q = ms.KeyedAuth("V", HOST, "query", "apikey", k)
    assert ms.keyed_request(f"https://{HOST}/a?apikey=old&b=1", q)[0] == f"https://{HOST}/a?b=1&apikey={k}"


@pytest.mark.parametrize("url,words", [
    (f"http://{HOST}/x.csv", "over https"),
    ("https://elsewhere.example.org/x.csv", "must be on that address"),
    (f"https://evil.{HOST}.attacker.example/x.csv", "must be on that address"),
])
def test_a_keyed_link_is_https_on_the_keys_own_host(url, words):
    ms.save_key(A, "VENDOR", a_key(), host=HOST)
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.connect_web(A, "eps", url, date_field="date", key_name="VENDOR", fetcher=lambda u, auth=None: CSV)
    assert words in e.value.message
    assert ms.list_series(A) == []


def test_a_link_holding_the_key_itself_is_refused_without_quoting_it():
    k = a_key()
    ms.save_key(A, "VENDOR", k, host=HOST)
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.connect_web(A, "eps", f"https://{HOST}/x?apikey={k}", date_field="date", key_name="VENDOR",
                       fetcher=lambda u, auth=None: CSV)
    assert "holds the key itself" in e.value.message and k not in e.value.message


def test_another_members_key_is_not_yours():
    ms.save_key(B, "VENDOR", a_key(), host=HOST)
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.connect_web(A, "eps", f"https://{HOST}/x", date_field="date", key_name="VENDOR",
                       fetcher=lambda u, auth=None: CSV)
    assert "no saved key named VENDOR" in e.value.message


def _run_fetch(monkeypatch, behaviour, auth):
    from api.services.journal_two.note_connectors.providers import base
    seen = {}

    async def fake(client, url, **kw):
        seen.update(url=url, **kw)
        return await behaviour(url)

    monkeypatch.setattr(base, "guarded_media_stream", fake)
    try:
        asyncio.run(ms._fetch_async(f"https://{HOST}/x", auth))
    except ms.FetchFailed as e:
        return str(e), seen
    return None, seen


def test_a_keyed_fetch_is_pinned_to_its_host_never_redirected_and_never_quoted(monkeypatch):
    from api.services.journal_two.note_connectors.errors import NoteConnTransient
    k = a_key()
    auth = ms.KeyedAuth("VENDOR", HOST, "query", "apikey", k)

    async def transient(url):
        raise NoteConnTransient(f"Failed to download {url}")

    msg, seen = _run_fetch(monkeypatch, transient, auth)
    assert seen["allowed_host"] == HOST and seen["max_redirects"] == 0 and seen["allow_http"] is False
    assert k in seen["url"]                                           # the request carries it...
    assert k not in msg and "never followed to another address" in msg   # ...its failure never does

    async def boom(url):
        raise RuntimeError(f"unexpected while reading {url}")

    msg, _ = _run_fetch(monkeypatch, boom, auth)
    assert k not in msg and "could not be read with your key VENDOR" in msg

    class R:
        status_code = 401

    async def refused(url):
        return b"", R()

    msg, _ = _run_fetch(monkeypatch, refused, auth)
    assert msg == "the vendor refused your saved key VENDOR (HTTP 401)"


def test_an_unkeyed_fetch_is_as_before(monkeypatch):
    async def ok(url):
        class R:
            status_code = 200
        return b"x", R()

    msg, seen = _run_fetch(monkeypatch, ok, None)
    assert msg is None and seen["max_redirects"] == 3 and seen["allowed_host"] is None and seen["extra_headers"] is None


def test_the_shared_fetch_refuses_a_header_credential_that_could_follow_a_redirect():
    from api.services.journal_two.note_connectors.providers import base
    with pytest.raises(ValueError):
        asyncio.run(base.guarded_media_stream(None, f"https://{HOST}/x", max_bytes=10, extra_headers={"X": "y"}))
    with pytest.raises(ValueError):
        asyncio.run(base.guarded_media_stream(None, f"https://{HOST}/x", max_bytes=10, extra_headers={"X": "y"},
                                              allowed_host=HOST, max_redirects=2))


def test_a_deleted_or_unreadable_key_is_a_named_failure_of_the_fetch(monkeypatch):
    ms.save_key(A, "VENDOR", a_key(), host=HOST)
    ms.connect_web(A, "eps", f"https://{HOST}/x", date_field="date", key_name="VENDOR",
                   fetcher=lambda u, auth=None: CSV)
    monkeypatch.setenv("BROKER_ENCRYPTION_KEY", Fernet.generate_key().decode())     # the old key is gone
    out = ms.refresh(A, "eps", fetcher=lambda u, auth=None: CSV)
    assert out["ok"] is False and out["error"] == "Your saved key VENDOR can no longer be read; save it again"
    assert ms.list_keys(A)[0]["readable"] is False and ms.list_keys(A)[0]["masked"] == "••••"
    c = ms._connect()
    c.execute("DELETE FROM member_series_keys")
    c.commit()
    c.close()
    out = ms.refresh(A, "eps", fetcher=lambda u, auth=None: CSV)
    assert out["error"] == "You have no saved key named VENDOR"


def test_a_key_in_use_is_not_deleted_until_its_links_go():
    ms.save_key(A, "VENDOR", a_key(), host=HOST)
    ms.connect_web(A, "eps", f"https://{HOST}/x", date_field="date", key_name="VENDOR",
                   fetcher=lambda u, auth=None: CSV)
    with pytest.raises(ms.MemberSeriesError) as e:
        ms.delete_key(A, "vendor")
    assert e.value.status == 409 and "MY:EPS uses the key VENDOR" in e.value.message
    ms.delete_series(A, "eps")
    assert ms.delete_key(A, "vendor") is True and stored() == []


# ── the routes ───────────────────────────────────────────────────────────────

def test_the_routes_act_for_the_session_member_and_never_answer_the_key():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.middleware.auth_middleware import get_current_user
    from api.routers import member_series as router
    app = FastAPI()
    app.include_router(router.router)
    app.dependency_overrides[get_current_user] = lambda: {"id": A}
    c = TestClient(app)
    k = a_key()
    r = c.post("/api/member-series/keys", json={"name": "fmp", "key": k, "host": HOST, "user_id": B})
    assert r.status_code == 200 and k not in r.text and r.headers["cache-control"] == "no-store"
    assert r.json()["key"]["masked"] == "••••" + k[-4:]
    r = c.get("/api/member-series/keys")
    assert r.status_code == 200 and k not in r.text and r.headers["cache-control"] == "no-store"
    assert [x["name"] for x in r.json()["keys"]] == ["FMP"] and ms.list_keys(B) == []
    r = c.get("/api/member-series")
    assert {x["ticker"] for x in r.json()["ownData"]} >= {"MY:OWN_ENTRIES", "MY:OWN_AVG_R"}
    assert c.delete("/api/member-series/keys/fmp").json() == {"deleted": True}
    assert c.delete("/api/member-series/keys/fmp").status_code == 404


# ── never anywhere else, erased with the account ─────────────────────────────

def test_no_module_but_the_store_reads_the_keys_table():
    """So no export, share, log line or model prompt can carry a key: only the store and the erasure name it."""
    allowed = {"api/services/member_series.py", "api/services/member_store_erasure.py"}
    # The address-space census (1ff968658f) must name EVERY owned table, and names this one only to say it may never
    # become an address: a registry KEY, never a query. Allowed on exactly that shape, so a read added there still fails.
    named_only = {"api/services/address_space.py"}
    found = set()
    for p in (ROOT / "api").rglob("*.py"):
        rel = p.relative_to(ROOT).as_posix()
        text = p.read_text(encoding="utf-8", errors="replace")
        if "member_series_keys" not in text:
            continue
        if rel in named_only:
            lines = [ln.strip() for ln in text.splitlines() if "member_series_keys" in ln]
            assert lines and all(ln.startswith('"member_series_keys": "not-a-saved-object:') for ln in lines), lines
            continue
        found.add(rel)
    assert found == allowed


def test_the_rotation_tool_carries_the_keys_column():
    from tools import reencrypt_at_rest as tool
    col = next(c for c in tool.INVENTORY if c.table == "member_series_keys")
    assert (col.family, col.column, col.db) == ("broker", "key_enc", "member_series")
    line = int(col.written_by.split(":")[1].split(" ")[0])
    src = (ROOT / "api/services/member_series.py").read_text(encoding="utf-8").splitlines()
    assert "crypto_box.encrypt(" in src[line - 1]


def test_account_deletion_erases_the_members_keys_and_keeps_the_others():
    from api.services import member_store_erasure as mse
    ms.save_key(A, "VENDOR", a_key(), host=HOST)
    ms.save_key(B, "VENDOR", a_key(), host=HOST)
    assert "member_series_keys" in mse.MEMBER_SERIES_TABLES
    report = mse.purge_user(A)
    assert not report.get("errors"), report
    assert stored(A) == [] and len(stored(B)) == 1

"""M1 PR1 -- the request ledger's server side: the flag (S9 / S10), the /config identity (S1), the content-free statistics
store (closed schema, retention, access), and the pinned schema / prompt hashes with the ledger off.

The hashes below are master's (origin/master 3b60a798e0; PR1 does not touch turn.py). A change in them is an F
regression and needs AUDIT's signature.
"""
from __future__ import annotations

import hashlib
import importlib
import json
import pathlib

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

rx = importlib.import_module("api.routers.uct_agent")
ls = importlib.import_module("api.services.uct_agent.ledger_stats")
turn = importlib.import_module("api.services.uct_agent.turn")

OWNER = {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a01", "plan": "pro", "role": "admin"}
ADMIN2 = {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a09", "plan": "pro", "role": "admin"}
MEMBER = {"id": "5d1f0a9e-7b2c-4e11-9a3d-0c7e2f4b1a02", "plan": "pro", "role": "user"}
SCHEMA = json.loads((pathlib.Path(__file__).resolve().parents[1] / "app/src/agent/ledger/row.schema.json").read_text(encoding="utf-8"))

MASTER_CONFIG_KEYS = {"stream", "nl1", "news", "data", "scan", "data_kinds", "planner", "coach", "routing_v2", "members"}
H = lambda o: hashlib.sha256(json.dumps(o, sort_keys=True, default=str).encode()).hexdigest()  # noqa: E731


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for k in (ls.LEDGER_ENV, ls.LEDGER_USERS_ENV, rx.MEMBERS_ENV):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(rx, "is_paid_user", lambda u: u.get("plan") != "free")


def _client(user):
    from api.middleware.auth_middleware import get_current_user_with_plan
    app = FastAPI()
    app.include_router(rx.router)
    app.dependency_overrides[get_current_user_with_plan] = lambda: dict(user)
    return TestClient(app, raise_server_exceptions=False)


def _on(monkeypatch, value="shadow", users=OWNER["id"]):
    monkeypatch.setenv(ls.LEDGER_ENV, value)
    if users is not None:
        monkeypatch.setenv(ls.LEDGER_USERS_ENV, users)


def _stats(**over):
    s = {"v": 1, "mode": "shadow", "entry": "send", "paths": ["fast"], "steps": 1,
         "outcomes": {"done": 1, "asked": 0, "refused": 0, "unsupported": 0, "unaccounted": 0},
         "causes": {"applied": 1}, "kinds": {"applied": 1}, "unsaved": 0, "final": "done",
         "census": {"pushes": 2, "records": 1, "unattributed": 0, "late": 0}, "ms": {"elapsed": 12, "output": 9, "ledger_us": 140}}
    s.update(over)
    return s


# ── the flag ───────────────────────────────────────────────────────────────────────────────────────────────────────
def test_off_unless_shadow_and_owner_listed(monkeypatch):
    assert ls.ledger_mode(OWNER) == "off"                              # unset
    monkeypatch.setenv(ls.LEDGER_ENV, "shadow")
    assert ls.ledger_mode(OWNER) == "off"                              # no allowlist = nobody (owner-only first, S10)
    monkeypatch.setenv(ls.LEDGER_USERS_ENV, f" {OWNER['id']} , x")
    assert ls.ledger_mode(OWNER) == "shadow"
    assert ls.ledger_mode(ADMIN2) == "off"                             # an admin not on the list


@pytest.mark.parametrize("value", ["1", "true", "", "shadowy", "onn", "enforce"])
def test_S9_anything_but_shadow_or_on_is_off(monkeypatch, value):
    _on(monkeypatch, value)
    assert ls.ledger_mode(OWNER) == "off"


@pytest.mark.parametrize("value", ["on", "ON", " on "])
def test_S9_ON2_on_reaches_only_the_listed_admin(monkeypatch, value):
    # ON-2 lifted S9 for ONE allowlisted admin: `on` is reachable for the owner on the list, and for nobody else
    monkeypatch.setenv(rx.MEMBERS_ENV, "1")
    _on(monkeypatch, value, users=f"{OWNER['id']},{MEMBER['id']}")
    assert ls.ledger_mode(OWNER) == "on"
    assert ls.ledger_mode(MEMBER) == "off"                             # a member, even listed with the door open
    assert ls.ledger_mode(ADMIN2) == "off"                             # an admin not on the list
    assert ls.ledger_mode(None) == "off" and ls.ledger_mode({"id": OWNER["id"]}) == "off"   # no role = not an admin


def test_S10_a_member_is_off_even_with_members_enabled_and_on_the_list(monkeypatch):
    monkeypatch.setenv(rx.MEMBERS_ENV, "1")
    _on(monkeypatch, "shadow", users=f"{OWNER['id']},{MEMBER['id']}")
    assert ls.ledger_mode(MEMBER) == "off"
    c = _client(MEMBER)
    r = c.get("/api/agent/config")
    assert r.status_code == 200 and "ledger" not in r.json()
    assert c.post("/api/agent/ledger", json=_stats()).status_code == 403     # require_admin_always (P4)
    _on(monkeypatch, "on", users=f"{OWNER['id']},{MEMBER['id']}")      # the browser's 'on' request is off too
    assert "ledger" not in c.get("/api/agent/config").json()


def test_read_per_request(monkeypatch):
    c = _client(OWNER)
    assert "ledger" not in c.get("/api/agent/config").json()
    _on(monkeypatch)
    assert c.get("/api/agent/config").json()["ledger"] == "shadow"
    monkeypatch.setenv(ls.LEDGER_ENV, "0")
    assert "ledger" not in c.get("/api/agent/config").json()


# ── S1: off = master ──────────────────────────────────────────────────────────────────────────────────────────────
def test_S1_config_body_has_master_keys_when_off(monkeypatch):
    for who in (OWNER, ADMIN2):
        body = _client(who).get("/api/agent/config").json()
        assert set(body) == MASTER_CONFIG_KEYS, sorted(body)
    _on(monkeypatch)
    assert set(_client(ADMIN2).get("/api/agent/config").json()) == MASTER_CONFIG_KEYS


def test_S1_schema_and_prompt_hashes_are_masters():
    assert H(turn.envelope_schema([])) == "a06696e16c8fabff4fbf9d914c8e35379b250c15afad29631c8e07bdd20ec575"
    assert H(turn.system_parts([])) == "477d38f3fe48714649b6733512a84e3b43d49483f511d82728d001b53dd7c2cf"
    assert H(turn.nl1_system_texts([])) == "b9f8d3cc4f83898bc400352dbf717680f8aa430b0b81f88a824fca8a06b50965"


def test_S1_off_the_ledger_route_does_not_exist(monkeypatch):
    assert _client(OWNER).post("/api/agent/ledger", json=_stats()).status_code == 404
    _on(monkeypatch, users=ADMIN2["id"])
    assert _client(OWNER).post("/api/agent/ledger", json=_stats()).status_code == 404


# ── the store: closed schema, access, retention ─────────────────────────────────────────────────────────────────────
def test_owner_writes_and_admin_reads_a_closed_summary(monkeypatch):
    _on(monkeypatch)
    c = _client(OWNER)
    assert c.post("/api/agent/ledger", json=_stats(entry="approve")).status_code == 200
    got = c.get("/api/agent/ledger/stats").json()
    assert got["retention_days"] == 30
    row = next(r for r in got["rows"] if r["entry"] == "approve")
    assert set(row) == set(ls.TOP_KEYS) | {"at"}
    assert _client(ADMIN2).get("/api/agent/ledger/stats").status_code == 200       # any admin may read
    monkeypatch.setenv(rx.MEMBERS_ENV, "1")
    assert _client(MEMBER).get("/api/agent/ledger/stats").status_code == 403       # a member never
    _on(monkeypatch, users=f"{OWNER['id']},{MEMBER['id']}")
    assert _client(MEMBER).post("/api/agent/ledger", json=_stats()).status_code == 403


@pytest.mark.parametrize("bad", [
    {"text": "add rsi to NVDA"},                               # an extra key (words)
    {"entry": "NVDA"},                                         # not an enum
    {"paths": ["fast", "nvda"]},
    {"causes": {"applied": 1, "NVDA 182.4": 1}},               # a value smuggled as a key
    {"kinds": {"Bought NVDA": 1}},
    {"steps": 65}, {"steps": -1}, {"steps": 1.5}, {"steps": "1"},
    {"census": {"pushes": 1, "records": 1, "unattributed": 0, "late": 0, "id": 3}},
    {"ms": {"elapsed": 1, "output": 1, "ledger_us": 1, "turn": "t-1"}},
    {"mode": "enforce"}, {"mode": "off"},                       # not a ledger mode a row can carry ('on' is: ON-2)
])
def test_the_schema_is_closed(monkeypatch, bad):
    _on(monkeypatch)
    assert _client(OWNER).post("/api/agent/ledger", json=_stats(**bad)).status_code == 400


def test_the_optional_verify_block_is_closed(monkeypatch):
    _on(monkeypatch)
    c = _client(OWNER)
    good = {"verified": 1, "mismatch": 0, "superseded": 0, "unverifiable": 0, "not_saved": 0, "visible_ms": 40, "verified_ms": 90}
    assert c.post("/api/agent/ledger", json=_stats(verify=good)).status_code == 200
    assert c.post("/api/agent/ledger", json=_stats(verify={**good, "ref": "c0"})).status_code == 400
    assert c.post("/api/agent/ledger", json=_stats(verify={**good, "verified": "1"})).status_code == 400
    assert c.post("/api/agent/ledger", json=_stats(extra=1)).status_code == 400


@pytest.mark.parametrize("bad", [
    {"targets": [{"kind": "chart", "ref": "c0", "method": "named"}]},       # never targets in the stats (rev 3)
    {"ref": "c0"}, {"method": "named"}, {"id": "t-1"}, {"step": "s1"},
    {"verified": "1"}, {"mismatch": "NVDA"}, {"visible_ms": "40"}, {"verified_ms": "t"},
    {"superseded": "1"}, {"superseded": 1.5}, {"superseded": -1}, {"superseded": True},
])
def test_rev3_the_verify_block_is_counts_only(monkeypatch, bad):
    _on(monkeypatch)
    good = {"verified": 1, "mismatch": 0, "superseded": 0, "unverifiable": 0, "not_saved": 0, "visible_ms": 40, "verified_ms": 90}
    body = {**good, **bad}
    assert _client(OWNER).post("/api/agent/ledger", json=_stats(verify=body)).status_code == 400
    with pytest.raises(ls.StatsError):
        ls.validate_stats(_stats(verify=body))


def test_no_identifier_is_stored(monkeypatch):
    _on(monkeypatch)
    _client(OWNER).post("/api/agent/ledger", json=_stats(entry="door"))
    row = next(r for r in ls.rows() if r["entry"] == "door")
    flat = json.dumps(row)
    assert OWNER["id"] not in flat and "conversation" not in flat and "user" not in flat


def test_the_scheduled_prune_is_registered_and_never_creates_the_table(monkeypatch):
    import api.main as m
    jobs = []

    class S:
        def add_job(self, func, *a, **kw):
            jobs.append((func, kw))
    assert m.register_agent_ledger_prune_job(S()) is True
    assert jobs[0][1]["id"] == "agent_ledger_prune"
    t0 = 2_100_000_000
    ls.add(ls.validate_stats(_stats(entry="undo")), now=t0)
    assert ls.prune(now=t0 + 31 * 86400) >= 1
    assert not any(r["at"] == t0 for r in ls.rows(now=t0 + 31 * 86400))


def test_retention_purges_after_30_days(monkeypatch):
    t0 = 2_000_000_000
    ls.add(ls.validate_stats(_stats(entry="busy")), now=t0)
    assert any(r["entry"] == "busy" and r["at"] == t0 for r in ls.rows(now=t0 + 29 * 86400))
    assert not any(r["at"] == t0 for r in ls.rows(now=t0 + 31 * 86400))


def test_python_keys_mirror_the_browser_schema():
    st = SCHEMA["$defs"]["stats"]
    assert set(st["required"]) == set(ls.TOP_KEYS)
    assert set(st["properties"]) == set(ls.TOP_KEYS) | set(ls.OPTIONAL_KEYS)
    assert set(st["properties"]["verify"]["required"]) == set(st["properties"]["verify"]["properties"]) == set(ls.VERIFY_KEYS)
    assert set(st["properties"]["outcomes"]["required"]) == set(ls.OUTCOME_KEYS)
    assert set(st["properties"]["census"]["required"]) == set(ls.CENSUS_KEYS)
    assert set(st["properties"]["ms"]["required"]) == set(ls.MS_KEYS)
    assert set(SCHEMA["$defs"]["entry"]["enum"]) == set(ls.ENTRIES)
    assert set(SCHEMA["$defs"]["path"]["enum"]) == set(ls.PATHS)
    assert set(SCHEMA["$defs"]["cause"]["enum"]) == set(ls.CAUSES)
    assert set(st["properties"]["final"]["enum"]) == set(ls.FINALS)


def test_the_new_routes_keep_the_one_door_rule():
    from fastapi.routing import APIRoute
    for r in rx.router.routes:
        if isinstance(r, APIRoute) and r.path.startswith("/api/agent/ledger"):
            calls = {d.call for d in r.dependant.dependencies}
            assert rx.require_admin_always in calls and rx.require_admin_dark not in calls   # AUDIT P4


# ── privacy: the stats table can never be tied to a member (it is KEPT, by name, in test_member_store_erasure) ──────
_MEMBERISH = ("user", "account", "member", "uid", "owner", "email", "conversation", "conv", "turn", "row_id", "session", "ip")


def test_the_stats_table_holds_no_member_key():
    import re
    cols = re.findall(r"^\s+([a-z_]+)\s+(?:INTEGER|TEXT|REAL)", ls._SCHEMA, re.M)
    assert cols == ["id", "created_at", "stats_json"], cols
    keys = set(ls.TOP_KEYS) | set(ls.OPTIONAL_KEYS) | set(ls.OUTCOME_KEYS) | set(ls.CENSUS_KEYS) | set(ls.MS_KEYS) | set(ls.VERIFY_KEYS)
    assert not [k for k in keys if set(k.lower().split("_")) & set(_MEMBERISH)], keys     # whole tokens ("unaccounted" is a count)
    # a summary carrying any identifier is refused before it is stored
    for k in ("user_id", "account", "member", "conversationId", "turn"):
        with pytest.raises(ls.StatsError):
            ls.validate_stats({**_stats(), k: "x"})

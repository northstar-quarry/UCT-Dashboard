"""RATE_LIMIT_POLICY with several web processes: one budget per member and per IP across every process (web capacity 4/4).

Drives the REAL app (the object uvicorn serves) with WEB_WORKERS=3. "Another process" is a second mapping of the
same table file, which is exactly what another web process holds.

Mutation proof (run before calling these done; restore from a saved copy, never `git checkout`):
    1. evaluate() spends limiter.limiter (per process)    -> test_the_app_spends_the_shared_table RED
    2. policy_salt() returns None (per-process IP salt)   -> test_every_process_hashes_an_ip_with_the_same_salt RED
"""
from __future__ import annotations

import hashlib
import socket

import pytest
from fastapi.testclient import TestClient

from api import rate_limit_policy as rlp
from api.limiter import limiter
from api.services import shared_rate_store as srs
from api.services import web_roles

PROBE = "/api/maintenance"
TESTCLIENT_HOST = "testclient"          # starlette TestClient's scope["client"] host


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    real = socket.socket.connect

    def guarded(self, addr):
        host = addr[0] if isinstance(addr, tuple) else str(addr)
        if host in ("127.0.0.1", "::1", "localhost"):
            return real(self, addr)
        raise OSError(f"outbound network refused ({addr})")

    monkeypatch.setattr(socket.socket, "connect", guarded)


@pytest.fixture
def several(monkeypatch, tmp_path):
    monkeypatch.setenv("WEB_WORKERS", "3")
    monkeypatch.setattr(web_roles, "_read_container_memory_bytes", lambda: None)
    web_roles._mem_limit_cache.clear()
    path = str(tmp_path / "policy.tbl")
    monkeypatch.setenv("WEB_RATE_STORE_PATH", path)
    monkeypatch.setattr(srs, "_box", {})
    monkeypatch.setattr(limiter, "enabled", True)
    monkeypatch.setenv("PUSH_SECRET", "push-secret-for-tests")
    limiter.reset()
    rlp._reset_state()
    yield path
    limiter.reset()
    rlp._reset_state()
    web_roles._mem_limit_cache.clear()


def test_every_process_hashes_an_ip_with_the_same_salt(several):
    other = srs.SharedWindowStorage(path=several)            # another process's mapping
    assert srs.policy_salt() == other.salt and len(other.salt) == 16
    want = "ip:" + hashlib.sha256(other.salt + b"203.0.113.9").hexdigest()[:16]
    assert rlp.ip_label("203.0.113.9") == want


def test_the_single_process_keeps_its_own_salt(monkeypatch):
    monkeypatch.delenv("WEB_WORKERS", raising=False)
    web_roles._mem_limit_cache.clear()
    assert srs.policy_salt() is None
    assert rlp.ip_label("203.0.113.9") == "ip:" + hashlib.sha256(rlp._SALT + b"203.0.113.9").hexdigest()[:16]


def test_the_app_spends_the_shared_table(several, monkeypatch):
    from api.main import app
    hit = rlp.classify(PROBE)
    assert hit is not None and hit[0] == rlp.KIND_FAMILY
    fam = hit[1]
    monkeypatch.setitem(rlp.FAMILIES, fam, rlp.FAMILIES[fam]._replace(limit="3/minute"))
    monkeypatch.setenv(rlp.FLAG, "enforce")
    c = TestClient(app, raise_server_exceptions=False)
    assert c.get(PROBE).status_code == 200
    assert c.get(PROBE).status_code == 200
    other = srs.SharedWindowStorage(path=several)
    key = rlp._item("3/minute").key_for(rlp.SCOPE_PREFIX + fam, rlp.ip_label(TESTCLIENT_HOST))
    assert other.get(key) == 2                                # this process's hits are in the shared table
    other.incr(key, 60)                                       # another process spends the third
    r = c.get(PROBE)
    assert r.status_code == 429, r.text[:200]                 # so this process refuses the fourth


def test_the_admin_status_names_the_shared_table(several):
    st = rlp._shared_table_status()
    assert st["shared_table"]["path"] == several and st["shared_table"]["full_fail_open"] == 0

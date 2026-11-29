"""bars-api's public data routes: shadow-count unknown callers, enforce only on purpose (api/services/tier_origin_gate.py).

⛔ The 2026-09-13 receipt (api/bars_api_main.py `_build_app`): a gate here once refused every member, because the edge
forwards member chart reads verbatim. These rails pin the two things that make this one different: the EDGE is a known
caller (its origin secret), and enforcing without that secret configured FAILS OPEN.
"""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.services import tier_origin_gate as G

SECRET = "tier-origin-test-secret"


@pytest.fixture()
def client(monkeypatch):
    G.reset_for_tests()
    monkeypatch.setenv("TIER_ORIGIN_SECRET", SECRET)
    monkeypatch.setenv("PUSH_SECRET", "push-test")
    monkeypatch.delenv("BARS_TIER_GATE", raising=False)
    app = FastAPI()
    G.install(app)

    @app.get("/api/bars/{t}")
    def bars(t: str):
        return {"bars": [1]}

    @app.get("/api/bars-history/{t}")
    def hist(t: str):
        return {"bars": [1]}

    @app.get("/api/health")
    def health():
        return {"ok": True}

    return TestClient(app)


EDGE = {"X-Tier-Origin-Auth": SECRET}
SERVICE = {"Authorization": "Bearer push-test"}


def _count(cls, fam=None):
    return sum(r["n"] for r in G.stats()["counts"] if r["class"] == cls and (fam is None or r["family"] == fam))


def test_SHADOW_is_the_default_and_refuses_NOTHING(client):
    for h in ({}, EDGE, SERVICE, {"X-Tier-Origin-Auth": "wrong"}):
        assert client.get("/api/bars/AAPL", headers=h).status_code == 200
        assert client.get("/api/bars-history/AAPL", headers=h).status_code == 200
    assert G.stats()["mode"] == "shadow"


def test_shadow_COUNTS_each_class(client):
    client.get("/api/bars/AAPL", headers=EDGE)
    client.get("/api/bars/AAPL", headers=SERVICE)
    client.get("/api/bars/AAPL")
    client.get("/api/bars-history/AAPL", headers={"X-Tier-Origin-Auth": "wrong"})
    assert _count("edge") == 1 and _count("service") == 1
    assert _count("unknown", "bars") == 1 and _count("unknown", "bars-history") == 1


def test_ENFORCE_refuses_only_the_unknown(client, monkeypatch):
    monkeypatch.setenv("BARS_TIER_GATE", "enforce")
    assert client.get("/api/bars/AAPL", headers=EDGE).status_code == 200
    assert client.get("/api/bars/AAPL", headers=SERVICE).status_code == 200
    assert client.get("/api/bars/AAPL").status_code == 401
    assert client.get("/api/bars-history/AAPL", headers={"X-Tier-Origin-Auth": "wrong"}).status_code == 401


def test_ENFORCE_WITHOUT_THE_SECRET_FAILS_OPEN_the_2026_09_13_outage_cannot_repeat(client, monkeypatch):
    monkeypatch.setenv("BARS_TIER_GATE", "enforce")
    monkeypatch.delenv("TIER_ORIGIN_SECRET")
    assert client.get("/api/bars/AAPL").status_code == 200
    assert client.get("/api/bars/AAPL", headers={"X-Tier-Origin-Auth": ""}).status_code == 200
    assert _count("enforce-without-secret") >= 2


def test_health_and_other_routes_are_never_watched(client, monkeypatch):
    monkeypatch.setenv("BARS_TIER_GATE", "enforce")
    assert client.get("/api/health").status_code == 200
    assert _count("unknown") == 0


def test_off_counts_nothing(client, monkeypatch):
    monkeypatch.setenv("BARS_TIER_GATE", "off")
    client.get("/api/bars/AAPL")
    assert G.stats()["counts"] == []


def test_an_unknown_mode_is_SHADOW_never_enforce(client, monkeypatch):
    monkeypatch.setenv("BARS_TIER_GATE", "enforced ")
    assert client.get("/api/bars/AAPL").status_code == 200
    assert G.mode() == "shadow"


def test_the_secret_never_appears_in_stats_or_the_refusal(client, monkeypatch):
    monkeypatch.setenv("BARS_TIER_GATE", "enforce")
    r = client.get("/api/bars/AAPL", headers={"X-Tier-Origin-Auth": "wrong"})
    assert SECRET not in r.text and "wrong" not in r.text
    client.get("/api/bars/AAPL", headers=EDGE)
    assert SECRET not in str(G.stats())


def test_the_bars_api_app_installs_the_gate_and_the_stats_route_is_service_only():
    import inspect
    from api import bars_api_main
    src = inspect.getsource(bars_api_main._build_app)
    assert "tier_origin_gate.install(app)" in src
    assert '"/api/tier-gate/stats"' in src and "Depends(require_bars_service)" in src.split('"/api/tier-gate/stats"')[1][:300]


def test_the_WORKER_sends_the_header_on_every_tier_fetch():
    """The edge half: the routed path (worker.js) and the shared-tail entrypoint (tail.js) both add it from the
    Worker secret, under the same header name."""
    import pathlib
    root = pathlib.Path(__file__).resolve().parents[1] / "edge" / "bars-edge-router"
    tail = (root / "tail.js").read_text(encoding="utf-8")
    worker = (root / "worker.js").read_text(encoding="utf-8")
    assert f'export const TIER_ORIGIN_HEADER = "{G.HEADER}";' in tail
    assert "env.TIER_ORIGIN_SECRET" in tail
    assert "tierHeaders: tierAuthHeaders(env)" in worker, "the routed tier fetch must carry it"
    assert "...tierAuthHeaders(env)" in tail, "the shared-tail entrypoint's tier fetch must carry it"


# ── review of #3166: H1 (pure ASGI, no new cancel semantics) and H2 (bounded keys, bounded logs) ─────────────────

def test_H1_the_gate_is_PURE_ASGI_never_BaseHTTPMiddleware():
    import inspect
    from starlette.middleware.base import BaseHTTPMiddleware
    assert not issubclass(G.TierOriginGate, BaseHTTPMiddleware)
    assert inspect.iscoroutinefunction(G.TierOriginGate.__call__)
    assert "add_middleware(TierOriginGate)" in inspect.getsource(G.install)
    assert "@app.middleware" not in inspect.getsource(G)


def test_H1_a_served_request_gets_the_SAME_receive_and_send(monkeypatch):
    """Byte-identical: the app is called with the very callables the server passed in (no wrapper, no stream)."""
    import asyncio
    seen = {}

    async def app(scope, receive, send):
        seen["receive"], seen["send"] = receive, send

    async def receive():
        return {"type": "http.request"}

    async def send(_m):
        pass

    monkeypatch.delenv("BARS_TIER_GATE", raising=False)
    gate = G.TierOriginGate(app)
    for path in ("/api/bars/AAPL", "/api/bars-history/AAPL", "/api/health"):
        seen.clear()
        asyncio.run(gate({"type": "http", "path": path, "headers": []}, receive, send))
        assert seen["receive"] is receive and seen["send"] is send, path


def test_H1_a_lifespan_or_websocket_scope_passes_straight_through():
    import asyncio
    calls = []

    async def app(scope, receive, send):
        calls.append(scope["type"])

    gate = G.TierOriginGate(app)
    for t in ("lifespan", "websocket"):
        asyncio.run(gate({"type": t, "path": "/api/bars/A"}, None, None))
    assert calls == ["lifespan", "websocket"]


def test_H2_the_count_map_is_BOUNDED(client):
    for i in range(G.MAX_KEYS + 50):
        client.get("/api/bars/AAPL", headers={"User-Agent": f"bot-{i:05d}"})
    rows = G.stats()["counts"]
    assert len(rows) <= G.MAX_KEYS + 1
    other = [r for r in rows if r["class"] == "other"]
    assert other and other[0]["n"] >= 50


def test_H2_the_first_unknown_LOGS_are_rate_limited(client, caplog):
    import logging
    with caplog.at_level(logging.WARNING, logger="tier_origin_gate"):
        for i in range(100):
            client.get("/api/bars/AAPL", headers={"User-Agent": f"scan-{i:03d}"})
    lines = [r for r in caplog.records if "first unknown caller" in r.getMessage()]
    assert 1 <= len(lines) <= G.LOG_PER_MINUTE


def test_H2_the_fail_open_error_is_rate_limited_too(client, monkeypatch, caplog):
    import logging
    monkeypatch.setenv("BARS_TIER_GATE", "enforce")
    monkeypatch.delenv("TIER_ORIGIN_SECRET")
    with caplog.at_level(logging.ERROR, logger="tier_origin_gate"):
        for _ in range(100):
            assert client.get("/api/bars/AAPL").status_code == 200
    lines = [r for r in caplog.records if "fail open" in r.getMessage()]
    assert 1 <= len(lines) <= G.LOG_PER_MINUTE

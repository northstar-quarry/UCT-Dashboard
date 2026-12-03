"""A read the edge already sent away from the tier is answered by web at once (2026-12-01).

Measured 2026-12-01 20:44-21:00Z: web's leader served 15 /api/bars reads at p50/p95 10 s (max 8.1 s), lined up with
bars-api's 20:59:28Z swap: the edge's fallback (the tier failed or was out-waited) reached web, and web's own route
then PROXIED the read back to the same restarting tier (BARS_ORIGIN_URL + BARS_PROXY_ENABLED are set; httpx timeout 8 s,
connect 2 s) before serving locally. The Worker now marks every request it sends web for a /api/bars read
(`x-bars-edge-fallback: 1`); web never proxies such a read to the tier, and serves it locally under a 2 s wait budget
(stale-but-honest + Retry-After; the client re-polls the tier).
"""
import json

from starlette.responses import JSONResponse

from api.routers import bars
from api.services import bars_fetch


class _Req:
    def __init__(self, headers):
        self.headers = headers


def _gate_on(mp):
    mp.setenv("BARS_PROXY_ENABLED", "1")
    mp.setenv("BARS_PROXY_PCT", "100")
    mp.setenv("BARS_ORIGIN_URL", "http://bars-api.internal:8080")


async def test_an_edge_fallback_is_never_proxied_back_to_the_tier(monkeypatch):
    _gate_on(monkeypatch)
    seen = {}

    def _fake_serve(t, tf, n, since, to, warm):
        seen["local"] = True
        seen["fallback_budget"] = bars_fetch._budget_cap()
        return JSONResponse({"src": "local"})

    async def _boom(*a, **k):
        seen["proxied"] = True          # (raising here would be swallowed: the route falls back to local on any error)
        raise RuntimeError("tier down")

    monkeypatch.setattr(bars, "serve_bars", _fake_serve)
    monkeypatch.setattr(bars, "_proxy_bars_to_tier", _boom)
    r = await bars.get_bars("NVDA", tf="D", bars=200, since="", to="", warm=0,
                            request=_Req({"x-bars-edge-fallback": "1"}))
    assert json.loads(r.body)["src"] == "local"
    assert "proxied" not in seen, "the edge already left the tier: web asked it again"
    assert seen["fallback_budget"] <= bars_fetch.EDGE_FALLBACK_BUDGET_S <= 2.0


async def test_without_the_mark_the_proxy_gate_is_unchanged(monkeypatch):
    _gate_on(monkeypatch)
    called = {}

    async def _proxy(*a, **k):
        called["proxy"] = True
        return JSONResponse({"src": "tier"})
    monkeypatch.setattr(bars, "_proxy_bars_to_tier", _proxy)
    r = await bars.get_bars("NVDA", tf="D", bars=200, since="", to="", warm=0, request=_Req({}))
    assert called.get("proxy") and json.loads(r.body)["src"] == "tier"


def test_the_fallback_budget_is_only_for_marked_reads(monkeypatch):
    monkeypatch.delenv("BARS_API_ENABLED", raising=False)
    bars_fetch.start_request_budget()
    try:
        assert bars_fetch._budget_cap() > bars_fetch.EDGE_FALLBACK_BUDGET_S
    finally:
        bars_fetch.end_request_budget()
    bars_fetch.start_request_budget(edge_fallback=True)
    try:
        assert bars_fetch._budget_cap() <= bars_fetch.EDGE_FALLBACK_BUDGET_S
    finally:
        bars_fetch.end_request_budget()
    assert not getattr(bars_fetch._req_ctx, "edge_fallback", False), "the mark outlived its request"

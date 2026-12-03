"""The web side of the edge reference reads (edge/bars-edge-router/reference.js, 2026-12-01).

* The member's entitlement cookie is issued on exactly the five reference paths the Worker serves, and the Worker's
  route prefixes are those paths + "/" (read from both files: two lists that must agree, railed against each other).
* A research snapshot with an identity or numbers is marked keepable (what the Worker stores); an empty one never is."""
import asyncio
import re
from pathlib import Path

from starlette.responses import Response

from api import chart_edge_token as cet

REFERENCE_JS = Path(__file__).resolve().parents[1] / "edge" / "bars-edge-router" / "reference.js"
WRANGLER = Path(__file__).resolve().parents[1] / "edge" / "bars-edge-router" / "wrangler.json"


def _worker_prefixes() -> list:
    src = REFERENCE_JS.read_text(encoding="utf-8")
    block = src[src.index("export const REFERENCE_ROUTES"):src.index("];", src.index("export const REFERENCE_ROUTES"))]
    return re.findall(r'prefix:\s*"([^"]+)"', block)


def test_the_cookie_paths_are_the_worker_routes():
    prefixes = _worker_prefixes()
    assert len(prefixes) == 4
    assert "/api/single-stock-etfs/" not in prefixes          # review of #3549 N1: gates differ (comped)
    assert sorted(p.rstrip("/") for p in prefixes) == sorted(cet.REFERENCE_COOKIE_PATHS)
    for p in cet.REFERENCE_COOKIE_PATHS:
        assert p in cet.COOKIE_PATHS                         # issued AND revoked with every other edge path


def test_every_worker_route_has_a_cloudflare_route():
    text = WRANGLER.read_text(encoding="utf-8")
    for p in _worker_prefixes():
        assert f'"uctintelligence.com{p}*"' in text, p


def _snapshot(monkeypatch, snap):
    from api.routers import research
    monkeypatch.setattr(research, "get_snapshot", lambda sym: dict(snap))
    r = Response()
    return research.research_snapshot("ACME", response=r), r.headers.get("cache-control")


def test_a_complete_snapshot_is_keepable(monkeypatch):
    monkeypatch.delenv("REFERENCE_CACHE_ENABLED", raising=False)
    body, cc = _snapshot(monkeypatch, {"sym": "ACME", "name": "Acme Corp", "sector": "Tech", "composite": 80,
                                       "metrics": {"market_cap": 1e9}})
    from api.services import reference_cache
    assert cc == "private, max-age=%d" % reference_cache.RESEARCH_SNAPSHOT_S


def test_an_empty_snapshot_is_never_kept(monkeypatch):
    monkeypatch.delenv("REFERENCE_CACHE_ENABLED", raising=False)
    body, cc = _snapshot(monkeypatch, {"sym": "ACME", "name": "ACME", "sector": None, "composite": None, "metrics": {}})
    assert cc is None


def test_the_route_carries_the_header_through_the_lane(monkeypatch):
    """The async route hands its Response to the lane, so the header reaches the wire (and the Worker)."""
    monkeypatch.delenv("REFERENCE_CACHE_ENABLED", raising=False)
    from api.routers import research
    monkeypatch.setattr(research, "get_snapshot", lambda sym: {"sym": sym, "name": "Acme Corp", "composite": 70,
                                                               "metrics": {}})
    r = Response()
    asyncio.run(research.research_snapshot_route(sym="ACMEX", response=r))
    assert r.headers.get("cache-control", "").startswith("private, max-age=")

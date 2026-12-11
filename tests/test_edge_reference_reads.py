"""The web side of the edge reference reads (edge/bars-edge-router/reference.js, 2026-12-01).

* The member's entitlement cookie is issued on exactly the reference paths the Worker serves, and the Worker's
  route prefixes are those paths + "/" (read from both files: two lists that must agree, railed against each other).
* A research snapshot with an identity or numbers is marked keepable (what the Worker stores); an empty one never is.
* (2026-12-08) The GATED routes (delisted, the single-stock ETF family): the Worker serves their copy only to a token
  whose signed gate class is "paid", and that class is minted from exactly the predicate their origin gate enforces;
  both answers are marked keepable and take no member input."""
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


def _worker_gated_prefixes() -> list:
    src = REFERENCE_JS.read_text(encoding="utf-8")
    block = src[src.index("export const REFERENCE_ROUTES"):src.index("];", src.index("export const REFERENCE_ROUTES"))]
    return re.findall(r'prefix:\s*"([^"]+)"[^}]*gate:\s*GATE_PAID', block)


def test_the_cookie_paths_are_the_worker_routes():
    prefixes = _worker_prefixes()
    assert len(prefixes) == 6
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


# ── the GATED routes (2026-12-08) ───────────────────────────────────────────────────────────────────────────────────

def test_the_gated_routes_are_exactly_the_paid_reads_and_the_class_value_agrees():
    assert sorted(_worker_gated_prefixes()) == ["/api/delisted/", "/api/single-stock-etfs/"]
    src = REFERENCE_JS.read_text(encoding="utf-8")
    m = re.search(r'export const GATE_PAID = "([^"]+)";', src)
    assert m and m.group(1) == cet.GATE_PAID


_USERS = [({"id": "u", "role": "user"}, p) for p in ("pro", "premium", "lifetime", "comped", "free", None)] + [
    ({"id": "u", "role": "admin"}, "free")]


def test_the_paid_class_is_exactly_who_the_origin_gates_admit(monkeypatch):
    """⛔⛔ ONE PREDICATE. For every plan, a token holds the paid class iff BOTH routes' own `require_paid` admits the
    member: the comped member (entitled at the edge) is the case that would otherwise be served a copy the origin refuses."""
    from fastapi import HTTPException
    from api.routers import delisted, single_stock_etfs

    def admits(gate, user):
        try:
            gate(user)
            return True
        except HTTPException as exc:
            assert exc.status_code == 402
            return False

    seen = set()
    for user, plan in _USERS:
        u = {**user, "plan": plan}
        paid = cet.gate_class(user, plan) == cet.GATE_PAID
        assert admits(delisted.require_paid, dict(u)) is paid, plan
        assert admits(single_stock_etfs.require_paid, dict(u)) is paid, plan
        seen.add((cet.is_entitled(user, plan), paid))
    assert (True, False) in seen          # an entitled member with no paid class exists (comped): the rail can tell


def test_the_cookie_carries_the_class_for_a_paid_member_and_not_for_a_comped_one(monkeypatch):
    from starlette.responses import Response as R
    from api.routers import auth
    monkeypatch.setenv("CHART_EDGE_SECRET", "unit-test-edge-secret")
    import base64, json

    def payload(plan):
        r = R()
        auth._set_chart_edge_cookie(r, {"id": "u", "role": "user"}, plan)
        cookies = [v.decode() for k, v in r.raw_headers if k.lower() == b"set-cookie"]
        tok = next(c.split(";")[0].split("=", 1)[1] for c in cookies if c.startswith(cet.COOKIE_NAME + "=")
                   and "Path=/api/delisted" in c)
        body = tok.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))

    assert payload("pro").get("g") == cet.GATE_PAID
    assert "g" not in payload("comped")


def test_the_delisted_answer_is_keepable_and_takes_no_member_input(monkeypatch):
    monkeypatch.delenv("REFERENCE_CACHE_ENABLED", raising=False)
    from api.routers import delisted
    from api.services import reference_cache
    for sym in ("AAPL", "LEH"):
        bodies = []
        for user in ({"id": "a", "plan": "pro"}, {"id": "b", "role": "admin", "plan": "free"}):
            r = Response()
            bodies.append(delisted.delisted_one(sym, response=r, _user=user))
            assert r.headers.get("cache-control") == "private, max-age=%d" % reference_cache.DELISTED_S
        assert bodies[0] == bodies[1]                         # the same answer whoever asks


def test_the_etf_family_answer_is_keepable_and_takes_no_member_input(monkeypatch):
    monkeypatch.delenv("REFERENCE_CACHE_ENABLED", raising=False)
    from api.routers import single_stock_etfs as ssr
    from api.services import reference_cache
    calls = []
    monkeypatch.setattr(ssr.ss, "_enabled", lambda: True)
    monkeypatch.setattr(ssr.ss, "lookup", lambda symbol, *a, **k: calls.append((symbol, a, k)) or {"symbol": symbol})
    r = Response()
    ssr.ssetf_lookup("TSLA", response=r, user={"id": "anyone", "plan": "pro"})
    assert r.headers.get("cache-control") == "private, max-age=%d" % reference_cache.SINGLE_STOCK_ETFS_S
    assert calls == [("TSLA", (), {})]                       # the member is never passed to the lookup



# ── the stale window (2026-12-11): the origin asks (behind REFERENCE_EDGE_SWR), the Worker caps ───────────────────────

def _worker_stale_caps() -> dict:
    src = REFERENCE_JS.read_text(encoding="utf-8")
    block = src[src.index("export const REFERENCE_ROUTES"):src.index("];", src.index("export const REFERENCE_ROUTES"))]
    return {p: int(n) for p, n in re.findall(r'prefix:\s*"([^"]+)"[^}]*staleCapS:\s*(\d+)', block)}


def test_every_route_s_stale_window_is_within_the_worker_s_cap_and_short_where_it_moves_intraday():
    from api.services import reference_cache as rc
    asked = {"/api/ticker-meta/": rc.TICKER_META_EDGE_STALE_S, "/api/ticker-ipo/": rc.TICKER_IPO_EDGE_STALE_S,
             "/api/chart/markers/": rc.CHART_MARKERS_EDGE_STALE_S, "/api/research/snapshot/": rc.RESEARCH_SNAPSHOT_EDGE_STALE_S,
             "/api/delisted/": rc.DELISTED_EDGE_STALE_S, "/api/single-stock-etfs/": rc.SINGLE_STOCK_ETFS_EDGE_STALE_S}
    caps = _worker_stale_caps()
    assert sorted(caps) == sorted(_worker_prefixes()) == sorted(asked)
    for p, s in asked.items():
        assert 0 < s <= caps[p], p
    assert asked["/api/ticker-meta/"] <= 600 and asked["/api/research/snapshot/"] <= 600   # market cap moves intraday


def test_a_complete_snapshot_asks_for_its_short_window_only_with_the_flag_on(monkeypatch):
    monkeypatch.delenv("REFERENCE_CACHE_ENABLED", raising=False)
    from api.services import reference_cache as rc
    snap = {"sym": "ACME", "name": "Acme Corp", "composite": 80, "metrics": {}}
    monkeypatch.delenv(rc.EDGE_SWR_SWITCH, raising=False)
    assert _snapshot(monkeypatch, snap)[1] == "private, max-age=%d" % rc.RESEARCH_SNAPSHOT_S
    monkeypatch.setenv(rc.EDGE_SWR_SWITCH, "1")
    assert _snapshot(monkeypatch, snap)[1] == "private, max-age=%d, stale-while-revalidate=%d" % (
        rc.RESEARCH_SNAPSHOT_S, rc.RESEARCH_SNAPSHOT_EDGE_STALE_S)

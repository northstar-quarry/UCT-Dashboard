"""The per-symbol page reads on a web FOLLOWER: a cache hit is answered there, identical to the leader's answer; a
miss or a stale entry is handed to the leader; the follower never calls a vendor or kicks a refresh; the route-policy
budget is spent once per request.

Why (the 500-member load test, 2026-12-01): these five collapsed on the GIL-bound leader with their caches WARM,
while the one follower process sat idle at ~418 MB."""
from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import time

import httpx
import pytest
from fastapi import FastAPI, Request
from starlette.responses import Response

from api.services import route_lanes, web_follower_proxy as wfp, web_roles


def _boom(*a, **k):
    raise AssertionError("a follower must never build, call a vendor or kick a refresh")


def _call(coro_fn, **kw):
    r = Response()
    out = asyncio.run(coro_fn(response=r, **kw)) if "response" in coro_fn.__code__.co_varnames else asyncio.run(coro_fn(**kw))
    return out, r


def _both(monkeypatch, coro_fn, **kw):
    """(leader body, leader cache-control), (follower body, follower cache-control) for one request."""
    monkeypatch.setattr(web_roles, "_role", "leader")
    lb, lr = _call(coro_fn, **kw)
    monkeypatch.setattr(web_roles, "_role", "follower")
    fb, fr = _call(coro_fn, **kw)
    return (lb, lr.headers.get("cache-control")), (fb, fr.headers.get("cache-control"))


def _is_hand_off(body) -> bool:
    return isinstance(body, Response) and body.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.delenv("REFERENCE_CACHE_ENABLED", raising=False)
    yield
    monkeypatch.setattr(web_roles, "_role", "solo")


# ── ticker-meta ───────────────────────────────────────────────────────────────

@pytest.fixture
def meta(tmp_path, monkeypatch):
    from api.services import ticker_meta as tm
    monkeypatch.setattr(tm, "_CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(tm, "_primary_theme", lambda t: "AI Infra")
    monkeypatch.setattr(tm, "_security_type_field", lambda t: {"security_type": "Stock"})
    monkeypatch.setattr(tm, "_submit_refresh", lambda fn: None)
    tm._mem.clear()
    yield tm
    tm._mem.clear()


def test_ticker_meta_hit_is_identical_on_the_follower(meta, monkeypatch):
    from api.routers import ticker_meta as r
    meta._disk_put("ACME", {"name": "Acme", "sector": "Tech", "industry": "Software", "exchange": "NASDAQ"},
                   {"name": "fmp"})
    monkeypatch.setattr(meta, "_licensed_meta", _boom)
    (lb, lc), (fb, fc) = _both(monkeypatch, r.ticker_meta_route, ticker="acme")
    assert lb == fb and lc == fc and lb["name"] == "Acme" and lc


def test_ticker_meta_miss_and_stale_hand_off(meta, monkeypatch):
    from api.routers import ticker_meta as r
    monkeypatch.setattr(meta, "_licensed_meta", _boom)
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(asyncio.run(r.ticker_meta_route(ticker="NOPE", response=Response())))
    meta._disk_put("OLD", {"name": "Old", "sector": "X", "industry": "Y", "exchange": "NYSE"}, {"name": "fmp"})
    t = time.time() - (meta._fresh_s("OLD") + 60)
    os.utime(meta._disk_path("OLD"), (t, t))
    assert _is_hand_off(asyncio.run(r.ticker_meta_route(ticker="OLD", response=Response())))


# ── ticker-ipo ────────────────────────────────────────────────────────────────

@pytest.fixture
def ipo(tmp_path, monkeypatch):
    from api.services import ticker_ipo as ti
    monkeypatch.setattr(ti, "_CACHE_DIR", str(tmp_path))
    ti._mem.clear()
    yield ti
    ti._mem.clear()


def test_ticker_ipo_final_is_identical_on_the_follower_and_non_final_hands_off(ipo, monkeypatch):
    from api.routers import ticker_meta as r
    from api.services import massive
    monkeypatch.setattr(massive, "get_ticker_details", _boom)
    monkeypatch.setattr(ipo, "_submit_resolve", _boom)
    ipo._disk_put("SPY", {"symbol": "SPY", "list_date": "1993-01-22", "first_trade_date": "1993-01-29",
                          "first_trade_final": True, "history_from_first_trade": True})
    (lb, lc), (fb, fc) = _both(monkeypatch, r.ticker_ipo_route, ticker="spy")
    assert lb == fb and lc == fc and fb["first_trade_final"] is True and fc
    ipo._disk_put("NEW", {"symbol": "NEW", "list_date": "2026-11-01", "first_trade_date": "2026-11-01",
                          "first_trade_final": False})
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(asyncio.run(r.ticker_ipo_route(ticker="NEW", response=Response())))
    assert _is_hand_off(asyncio.run(r.ticker_ipo_route(ticker="NONE", response=Response())))


# ── chart markers ─────────────────────────────────────────────────────────────

@pytest.fixture
def markers(tmp_path, monkeypatch):
    from api.services import earnings_estimates as ee
    from api.services.cache import cache
    monkeypatch.setattr(ee, "_MARKERS_DISK_DIR", str(tmp_path))
    monkeypatch.setattr(ee, "_build_chart_markers", _boom)
    for t in ("ACME", "AGED"):
        cache.delete(f"chart_markers_{t}") if hasattr(cache, "delete") else None
    yield ee
    for t in ("ACME", "AGED"):
        cache.delete(f"chart_markers_{t}") if hasattr(cache, "delete") else None


def test_markers_hit_is_identical_on_the_follower_and_aged_hands_off(markers, monkeypatch):
    from api.routers import earnings as r
    data = {"earnings": [{"date": "2026-10-30", "beat": True}], "splits": [], "dividends": [{"date": "2026-09-01",
                                                                                             "amount": 0.2}]}
    markers._markers_disk_write("ACME", data)
    (lb, lc), (fb, fc) = _both(monkeypatch, r.chart_markers_route, ticker="acme", days=36500)
    assert lb == fb and lc == fc and fb["earnings"] and fc
    markers._markers_disk_write("AGED", data)
    path = markers._markers_disk_path("AGED")
    blob = json.load(open(path))
    blob["saved_at"] = time.time() - markers._MARKERS_REFRESH_SECONDS - 60
    json.dump(blob, open(path, "w"))
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(asyncio.run(r.chart_markers_route(ticker="AGED", days=730, response=Response())))
    assert _is_hand_off(asyncio.run(r.chart_markers_route(ticker="MISSING", days=730, response=Response())))


# ── research snapshot ─────────────────────────────────────────────────────────

@pytest.fixture
def snap(tmp_path, monkeypatch):
    from api.services.research import snapshot as s
    from api.services.cache import cache
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))
    monkeypatch.setattr(s, "_build_snapshot", _boom)
    monkeypatch.setattr(s, "_schedule_refresh", _boom)
    for t in ("ACME", "STALE"):
        cache.delete(f"research_snapshot::{t}") if hasattr(cache, "delete") else None
    yield s


def _payload(sym):
    return {"sym": sym, "name": "Acme", "sector": "Tech", "industry": "Software", "about": None, "composite": 80,
            "components": {}, "checkup": [], "method": "x", "metrics": {"market_cap": 1e9}}


def test_research_snapshot_fresh_is_identical_on_the_follower_stale_is_served_and_missing_hands_off(snap, monkeypatch):
    """(2026-12-25) A stale row within the stale-serve window is the follower's own answer, plus ONE background kick to
    the leader (which rebuilds); it is no longer handed off. Only a missing row hands off."""
    from api.routers import research as r
    from api.services import fundamentals_snapshot_store as store, leader_refresh_kick as k
    kicked = []
    k._reset_for_tests()
    monkeypatch.setattr(k, "_q", type("Q", (), {"put_nowait": staticmethod(kicked.append), "qsize": lambda self: 0})())
    monkeypatch.setattr(k, "_started", [True])
    store.put("research_snapshot", "ACME", _payload("ACME"), ttl=1800)
    monkeypatch.setattr(web_roles, "_role", "leader")
    lb = asyncio.run(r.research_snapshot_route(sym="ACME"))
    monkeypatch.setattr(web_roles, "_role", "follower")
    fb = asyncio.run(r.research_snapshot_route(sym="ACME"))
    assert lb == fb and fb["composite"] == 80
    assert kicked == []                                        # a fresh row asks the leader for nothing
    store.put("research_snapshot", "STALE", _payload("STALE"), ttl=1800, now=time.time() - 3600)
    got = asyncio.run(r.research_snapshot_route(sym="STALE"))
    assert not _is_hand_off(got) and got["composite"] == 80 and got["sym"] == "STALE"
    assert kicked == ["/api/research/snapshot/STALE"]
    assert _is_hand_off(asyncio.run(r.research_snapshot_route(sym="NONE")))
    store.put("research_snapshot", "ANCIENT", _payload("ANCIENT"), ttl=1800, now=time.time() - 3 * 86400)
    assert _is_hand_off(asyncio.run(r.research_snapshot_route(sym="ANCIENT")))   # past the stale-serve window


# ── single-stock ETFs ─────────────────────────────────────────────────────────

def test_ssetf_follower_reads_sqlite_and_never_lags_a_rebuild(tmp_path, monkeypatch):
    from api.routers import single_stock_etfs as r
    from api.services import single_stock_etfs as ss
    db = str(tmp_path / "ss.db")
    monkeypatch.setattr(ss, "_resolve_db_path", lambda: db)
    monkeypatch.setattr(ss, "_INIT_DONE", False)
    monkeypatch.setattr(ss, "_maybe_self_heal", lambda: None)
    ss._LOOKUP_CACHE.clear()
    ss._ensure_init()
    cols = [row[1] for row in sqlite3.connect(db).execute("PRAGMA table_info(etfs)")]
    base = {c: None for c in cols}

    def put(etf, und, direction, adv):
        row = dict(base, etf_ticker=etf, underlying=und, direction=direction, avg_dollar_vol=adv, factor=2.0,
                   name=f"{etf} 2x", updated_at=int(time.time()))
        with sqlite3.connect(db) as c:
            c.execute(f"INSERT OR REPLACE INTO etfs ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
                      list(row.values()))

    put("NVDL", "NVDA", "long", 5e8)
    (lb, lc), (fb, fc) = _both(monkeypatch, r.ssetf_lookup_route, symbol="nvda", user={})
    assert lb == fb and lc == fc and fb["best_long"] == "NVDL"
    put("NVDU", "NVDA", "long", 9e8)                           # a rebuild wrote a bigger fund; no cache clear heard
    monkeypatch.setattr(ss, "_maybe_self_heal", _boom)          # and a follower never self-heals
    monkeypatch.setattr(web_roles, "_role", "follower")
    fresh = asyncio.run(r.ssetf_lookup_route(symbol="NVDA", response=Response(), user={}))
    assert fresh["best_long"] == "NVDU"
    monkeypatch.setattr(ss, "_resolve_db_path", lambda: str(tmp_path / "absent" / "x.db"))
    assert _is_hand_off(asyncio.run(r.ssetf_lookup_route(symbol="NVDA", response=Response(), user={})))


# ── the census ────────────────────────────────────────────────────────────────

SPLIT = ("/api/ticker-meta/{ticker}", "/api/ticker-ipo/{ticker}", "/api/chart/markers/{ticker}",
         "/api/chart-markers/{ticker}", "/api/research/snapshot/{sym}", "/api/single-stock-etfs/{symbol}")


def test_the_split_routes_are_follower_routes_and_nothing_else_lists_them():
    for t in SPLIT:
        assert t in wfp.FOLLOWER_ROUTES and t not in wfp.NOT_ON_FOLLOWER, t
    assert "HIT-ONLY" in wfp.FOLLOWER_ROUTES["/api/live-prices"]


# ── the hand-off through the real middleware ──────────────────────────────────

def _follower_app():
    app = FastAPI()

    @app.get("/api/ticker-meta/{ticker}")
    async def meta(ticker: str):
        if ticker == "HIT":
            return {"who": "follower"}
        return wfp.hand_off_response()

    app.add_middleware(wfp.WebRoleMiddleware)
    return app


def _leader_app(seen):
    app = FastAPI()

    @app.get("/api/ticker-meta/{ticker}")
    async def meta(ticker: str, request: Request):
        seen.append({k.decode(): v.decode() for k, v in request.scope["headers"]})
        return {"who": "leader", "ticker": ticker}
    return app


async def test_a_hand_off_is_answered_by_the_leader_and_the_marker_never_reaches_the_member(monkeypatch):
    from tests.test_web_follower_proxy import _free_port, _serve
    seen: list = []
    lport, fport = _free_port(), _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    monkeypatch.setattr(web_roles, "_role", "follower")
    wfp._template_cached.cache_clear()
    leader, lt = await _serve(_leader_app(seen), lport)
    follower, ft = await _serve(_follower_app(), fport)
    try:
        async with httpx.AsyncClient() as c:
            hit = await c.get(f"http://127.0.0.1:{fport}/api/ticker-meta/HIT")
            miss = await c.get(f"http://127.0.0.1:{fport}/api/ticker-meta/MISS",
                               headers={"x-web-handed": "1", "x-web-hand-to-leader": "1"})
        assert hit.json() == {"who": "follower"} and hit.headers["x-web-served-by"].startswith("follower-")
        assert seen and len(seen) == 1                       # only the miss reached the leader
        assert miss.status_code == 200 and miss.json() == {"who": "leader", "ticker": "MISS"}
        assert "x-web-hand-to-leader" not in miss.headers
        assert seen[0].get("x-web-handed") == "1"            # set by the follower itself ...
        assert seen[0].get("x-web-hand-to-leader") is None   # ... while the member's own copies were dropped
    finally:
        for s in (follower, leader):
            s.should_exit = True
        await asyncio.wait_for(asyncio.gather(lt, ft, return_exceptions=True), 10)
        await wfp.aclose()
        wfp._template_cached.cache_clear()


async def test_a_solo_or_leader_process_never_acts_on_the_marker(monkeypatch):
    """Only the follower branch swallows a hand-off; a leader would pass it through (and no leader body makes one)."""
    monkeypatch.setattr(web_roles, "_role", "leader")
    sent = []

    async def app(scope, receive, send):
        await wfp.hand_off_response()(scope, receive, send)

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(m):
        sent.append(m)
    mw = wfp.WebRoleMiddleware(app, route_app=FastAPI())
    await mw({"type": "http", "method": "GET", "path": "/x", "headers": [], "query_string": b""}, receive, send)
    assert sent[0]["status"] == 204


# ── the budget is spent once ──────────────────────────────────────────────────

def test_the_leader_skips_the_policy_only_for_a_token_gated_hand_off():
    from api.rate_limit_policy import _already_charged
    handed = [(b"x-web-handed", b"1")]
    assert _already_charged({"headers": handed, web_roles.LOOPBACK_SCOPE_KEY: True})
    assert not _already_charged({"headers": handed})                     # the public socket: a member's header
    assert not _already_charged({"headers": [], web_roles.LOOPBACK_SCOPE_KEY: True})   # an ordinary hand-off


async def test_the_loopback_gate_marks_only_a_request_with_the_token():
    seen = []

    async def app(scope, receive, send):
        seen.append(scope.get(web_roles.LOOPBACK_SCOPE_KEY))
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"", "more_body": False})

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(m):
        pass
    gate = web_roles.LoopbackTokenGate(app, "tok")
    await gate({"type": "http", "headers": [(web_roles.TOKEN_HEADER, b"tok")]}, receive, send)
    await gate({"type": "http", "headers": [(web_roles.TOKEN_HEADER, b"bad")]}, receive, send)
    assert seen == [True]

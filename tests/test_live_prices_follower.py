"""/api/live-prices on a web FOLLOWER: answered from the shared quote store the LEADER writes when it fetches, only
when every ticker's row is within the leader's own 15 s; everything else is handed to the leader, which fetches,
publishes and runs the price-alert check. Alerts never run on a follower.

Why (the 500-member load test, 2026-12-01): every member's 5 s poll ran on the GIL-bound leader; p95 25.5 s at 50."""
from __future__ import annotations

import asyncio
import time

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from starlette.responses import Response

from api.middleware.auth_middleware import get_current_user
from api.routers import live_prices as lp
from api.services import shared_quotes, web_roles, web_follower_proxy as wfp
from api.services.cache import TTLCache

MEMBER = {"id": "u1", "email": "m@example.com", "role": "member"}
ROWS = {"AAPL": {"price": 101.5, "change_pct": 0.4, "fetched_at_ms": 1},
        "MSFT": {"price": 410.0, "change_pct": -0.2, "fetched_at_ms": 1}}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("SHARED_QUOTES_PATH", str(tmp_path / "q.db"))
    monkeypatch.setattr(lp, "cache", TTLCache(max_size=256))
    yield
    monkeypatch.setattr(web_roles, "_role", "solo")


@pytest.fixture
def leader_fetches(monkeypatch):
    """The leader's vendor read answers ROWS for what it is asked, and every alert check is recorded."""
    alerts = []

    def fetch(client, still, session):
        lp._FETCH_STATUS.last = {"answered": True, "held_back": []}
        return {t: dict(ROWS[t]) for t in still if t in ROWS}
    monkeypatch.setattr(lp, "_get_client", lambda: object())
    monkeypatch.setattr(lp, "_fetch_snapshots", fetch)
    import api.services.watchlist_alert_service as was
    monkeypatch.setattr(was, "run_alert_check", lambda rows: alerts.append(sorted(rows)))
    return alerts


def _is_hand_off(body) -> bool:
    return isinstance(body, Response) and body.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


def _route(tickers):
    r = Response()
    return asyncio.run(lp.live_prices_route(tickers=tickers, user=MEMBER, response=r)), r


# ── the store ─────────────────────────────────────────────────────────────────

def test_the_store_answers_only_when_every_ticker_is_fresh(store):
    now = time.time()
    shared_quotes.put_many({"AAPL": ROWS["AAPL"]}, now=now - 20)
    shared_quotes.put_many({"MSFT": ROWS["MSFT"]}, now=now)
    assert shared_quotes.get_fresh(["MSFT"], 15, now=now) == {"MSFT": ROWS["MSFT"]}
    assert shared_quotes.get_fresh(["MSFT", "AAPL"], 15, now=now) is None          # AAPL is 20 s old
    assert shared_quotes.get_fresh(["MSFT", "NOPE"], 15, now=now) is None          # NOPE was never fetched
    shared_quotes.put_many({"AAPL": ROWS["AAPL"]}, now=now)
    assert list(shared_quotes.get_fresh(["MSFT", "AAPL"], 15, now=now)) == ["MSFT", "AAPL"]   # the asked order


def test_no_store_means_every_poll_is_the_leaders(monkeypatch):
    monkeypatch.delenv("SHARED_QUOTES_PATH", raising=False)
    monkeypatch.setattr(shared_quotes, "SHM_DIR", "/no/such/dir")
    assert shared_quotes.path() is None
    assert shared_quotes.put_many(ROWS) == 0 and shared_quotes.get_fresh(["AAPL"], 15) is None


# ── leader and follower ───────────────────────────────────────────────────────

def test_the_follower_answers_exactly_what_the_leader_fetched_and_never_runs_alerts(store, leader_fetches,
                                                                                      monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    lbody, lresp = _route("aapl,MSFT,AAPL")
    assert leader_fetches == [["AAPL", "MSFT"]]                       # the leader fetched and checked alerts once
    monkeypatch.setattr(web_roles, "_role", "follower")
    monkeypatch.setattr(lp, "_fetch_snapshots", lambda *a: pytest.fail("a follower fetched"))
    fbody, fresp = _route("aapl,MSFT,AAPL")
    assert fbody == lbody and list(fbody) == list(lbody)
    assert fresp.headers.get("cache-control") == "no-store" == lresp.headers.get("cache-control")
    assert leader_fetches == [["AAPL", "MSFT"]]                       # no alert check on the follower


def test_a_solo_process_publishes_nothing(store, leader_fetches, monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "solo")
    _route("AAPL")
    assert shared_quotes.get_fresh(["AAPL"], 15) is None


@pytest.mark.parametrize("tickers", ["AAPL,MSFT", " , ", ",".join(f"T{i}" for i in range(lp._MAX_TICKERS + 1))])
def test_a_miss_or_a_bad_request_is_the_leaders(store, monkeypatch, tickers):
    shared_quotes.put_many({"AAPL": ROWS["AAPL"]})                    # MSFT missing
    monkeypatch.setattr(web_roles, "_role", "follower")
    body, _ = _route(tickers)
    assert _is_hand_off(body)


def test_a_breadth_pseudo_ticker_is_the_leaders(store, monkeypatch):
    from api.services import breadth_symbols
    shared_quotes.put_many({"AAPL": ROWS["AAPL"], "UCTA50": {"price": 1}})
    monkeypatch.setattr(breadth_symbols, "is_breadth_symbol", lambda t: t == "UCTA50")
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_route("AAPL,UCTA50")[0])


def test_a_stale_row_is_the_leaders(store, monkeypatch):
    shared_quotes.put_many(ROWS, now=time.time() - lp._CACHE_TTL - 1)
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_route("AAPL,MSFT")[0])


def test_the_follower_carries_the_kill_cookies_like_the_leader(store, monkeypatch):
    from api.routers import auth
    shared_quotes.put_many(ROWS)
    monkeypatch.setattr(auth, "_kill_cookie_values", lambda: [("uct_chart_speed", "0")])
    monkeypatch.setattr(web_roles, "_role", "follower")
    _, resp = _route("AAPL")
    assert "uct_chart_speed=0" in resp.headers.get("set-cookie", "")


def test_the_follower_still_needs_a_member():
    """The auth dependency stays on the route: a follower answers no anonymous poll."""
    app = FastAPI()
    app.include_router(lp.router)
    with TestClient(app) as c:
        assert c.get("/api/live-prices", params={"tickers": "AAPL"}).status_code == 401


# ── review of #3542, N1: a handed GET never re-streams a body ───────────────────────────────────────────────────

async def test_N1_a_handed_get_with_a_body_does_not_wait_for_the_client(monkeypatch):
    from tests.test_web_follower_proxy import _free_port, _serve
    import httpx
    lport, fport = _free_port(), _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    monkeypatch.setattr(web_roles, "_role", "follower")
    wfp._template_cached.cache_clear()
    leader_app, follower_app = FastAPI(), FastAPI()

    @leader_app.get("/api/ticker-meta/{ticker}")
    async def on_leader(ticker: str):
        return {"who": "leader"}

    @follower_app.get("/api/ticker-meta/{ticker}")
    async def on_follower(ticker: str, request: Request):
        await request.body()                    # the follower's pass already read the body: nothing is left to relay
        return wfp.hand_off_response()
    follower_app.add_middleware(wfp.WebRoleMiddleware)
    leader, lt = await _serve(leader_app, lport)
    follower, ft = await _serve(follower_app, fport)
    try:
        async with httpx.AsyncClient(timeout=5) as c:
            r = await c.request("GET", f"http://127.0.0.1:{fport}/api/ticker-meta/X", content=b"not-a-real-body")
        assert r.status_code == 200 and r.json() == {"who": "leader"}
    finally:
        for s in (follower, leader):
            s.should_exit = True
        await asyncio.wait_for(asyncio.gather(lt, ft, return_exceptions=True), 10)
        await wfp.aclose()
        wfp._template_cached.cache_clear()

"""Owner-session item (3), 2026-12-01: /api/bars-history on a web FOLLOWER answers only the plain proxied case (a
stock's sealed history from the bars worker), identical to the leader's answer; every case composed from leader-held
stores, and a worker failure, is handed to the leader."""
from __future__ import annotations

import asyncio

import pytest
from starlette.requests import Request
from starlette.responses import Response

from api.routers import bars as bars_router
from api.services import web_follower_proxy as wfp, web_roles

WORKER_BODY = b'{"ticker":"MSFT","bars":[{"t":"2026-11-27","c":420.0}]}' * 40     # > the gzip floor


def _req(accept="gzip"):
    return Request({"type": "http", "method": "GET", "path": "/api/bars-history/MSFT",
                    "headers": [(b"accept-encoding", accept.encode())], "query_string": b""})


def _call(ticker="MSFT"):
    return asyncio.run(bars_router.get_bars_history(ticker, _req(), _access={"kind": "member"}, tf="D", bars=12500,
                                                    v="", d="2026-11-27"))


def _handed(r):
    return isinstance(r, Response) and r.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


@pytest.fixture
def proxied(monkeypatch):
    monkeypatch.setenv("BARS_HISTORY_ORIGIN_URL", "http://worker.internal:8080")
    monkeypatch.setenv("BARS_HISTORY_PROXY_ENABLED", "1")
    calls = []

    async def worker(ticker, tf, bars, v, d, origin):
        calls.append(ticker)
        return Response(WORKER_BODY, status_code=200, media_type="application/json",
                        headers={"cache-control": "public, max-age=31536000, immutable"})
    monkeypatch.setattr(bars_router, "_history_via_proxy", worker)
    from api.routers import crypto
    monkeypatch.setattr(crypto, "serves", lambda t, a: t.endswith("-USD"))
    monkeypatch.setattr(bars_router, "_is_market_indicator", lambda t: t == "NAAIM")
    monkeypatch.setattr(bars_router, "_is_breadth_symbol", lambda t: t.startswith("UCT"))
    monkeypatch.setattr(bars_router, "_is_pine_seed", lambda t: t == "SEED1")
    yield calls
    monkeypatch.setattr(web_roles, "_role", "solo")


def test_a_plain_stock_is_answered_on_the_follower_identically(proxied, monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    leader = _call()
    monkeypatch.setattr(web_roles, "_role", "follower")
    follower = _call()
    assert not _handed(follower)
    assert follower.body == leader.body and follower.status_code == leader.status_code == 200
    assert follower.headers["content-encoding"] == leader.headers["content-encoding"] == "gzip"
    assert follower.headers["cache-control"] == leader.headers["cache-control"]
    assert proxied == ["MSFT", "MSFT"]


@pytest.mark.parametrize("ticker", ["BTC-USD", "NAAIM", "UCTA50", "SEED1"])
def test_what_the_leader_composes_from_its_own_stores_is_handed_off(proxied, monkeypatch, ticker):
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _handed(_call(ticker))
    assert proxied == []                                       # the worker was never asked by the follower


def test_a_worker_failure_is_the_leaders(proxied, monkeypatch):
    async def failing(*a):
        return None
    monkeypatch.setattr(bars_router, "_history_via_proxy", failing)
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _handed(_call())


def test_with_the_proxy_off_every_read_is_the_leaders(proxied, monkeypatch):
    monkeypatch.setenv("BARS_HISTORY_PROXY_ENABLED", "0")
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _handed(_call())
    assert proxied == []


def test_the_route_is_a_follower_route():
    assert "PROXY-ONLY" in wfp.FOLLOWER_ROUTES["/api/bars-history/{ticker}"]
    assert "/api/bars-history/{ticker}" not in wfp.NOT_ON_FOLLOWER


# ── 2026-12-01: the answer says where its time went ──────────────────────────────────────────────────────────────

def _stages(resp):
    st = resp.headers.get("server-timing", "")
    return {part.strip().split(";")[0]: part.strip() for part in st.split(",") if part.strip()}


@pytest.mark.parametrize("role", ["leader", "follower"])
def test_the_proxied_answer_carries_upstream_wait_gzip_and_caller(proxied, monkeypatch, role):
    import time as _t

    async def slow_worker(ticker, tf, bars, v, d, origin):
        await asyncio.sleep(0.12)
        return Response(WORKER_BODY, status_code=200, media_type="application/json",
                        headers={"cache-control": "public, max-age=31536000, immutable",
                                 "server-timing": 'bars;desc="history-read";dur=11583'})
    monkeypatch.setattr(bars_router, "_history_via_proxy", slow_worker)
    monkeypatch.setattr(web_roles, "_role", role)
    out = _call()
    st = _stages(out)
    assert {"bars", "hist-upstream", "hist-wait", "hist-gzip", "hist-caller"} <= set(st), st
    up = float(st["hist-upstream"].split("dur=")[1])
    assert up >= 110                                          # the worker's 120 ms, measured, not a bar count
    assert 'desc="member"' in st["hist-caller"]


def test_a_service_caller_is_named(proxied, monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    out = asyncio.run(bars_router.get_bars_history("MSFT", _req(), _access={"via": "push_secret"}, tf="D",
                                                   bars=12500, v="", d="2026-11-27"))
    assert 'hist-caller;desc="service"' in out.headers["server-timing"]

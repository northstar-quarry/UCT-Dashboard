"""A web deploy drain answers a retryable 503, never a 500 (2026-11-30: a member's POST /api/auth/login and sign-out
got HTTP 500 in the 07:02Z swap).

uvicorn CANCELS the requests still running when its graceful-shutdown timeout ends and answers a cancelled request
that had not started its response with a 500. Real uvicorn servers on loopback, drained with a short grace.

Mutation proof (run before calling these done; restore from a saved copy, never `git checkout`):
    1. proxy_to_leader re-raises the cancel without the shed  -> test_a_hand_off_cancelled_by_the_drain_is_a_retryable_503 RED
    2. guard_drain re-raises the cancel without the shed      -> test_a_request_cancelled_on_the_leader_is_a_retryable_503 RED
    3. guard_drain sheds even after the answer started        -> test_an_answer_already_started_is_never_started_twice RED
    4. proxy_to_leader sheds even after the answer started    -> test_a_relayed_answer_already_started_is_never_started_twice RED
    5. stop_leader_loopback skips the hold                    -> test_an_in_flight_hand_off_finishes_before_the_port_stops RED
    6. hold_for_followers ignores a busy port (idle at once)  -> test_the_hold_runs_to_the_cap_while_a_hand_off_is_in_flight RED
    7. the signal instant is not noted                         -> test_the_hold_is_measured_from_the_shutdown_signal RED
"""
from __future__ import annotations

import asyncio
import signal
import socket
import time

import httpx
import pytest
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from api.services import web_follower_proxy as wfp
from api.services import web_roles


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


@pytest.fixture(autouse=True)
def _clean_roles(monkeypatch):
    web_roles._signalled.clear()
    wfp._template_cached.cache_clear()
    yield
    web_roles._signalled.clear()
    web_roles._restore_shutdown_signals()
    wfp._template_cached.cache_clear()


ARRIVED: list = []


def _slow_app(with_middleware: bool, sleep_s: float = 30.0) -> FastAPI:
    app = FastAPI()

    @app.post("/api/auth/login")
    async def login(request: Request):
        await request.body()
        ARRIVED.append("login")
        await asyncio.sleep(sleep_s)
        return {"ok": True}

    @app.get("/api/sse")
    async def sse():
        async def gen():
            while True:
                yield b"data: x\n\n"
                await asyncio.sleep(0.05)
        return StreamingResponse(gen(), media_type="text/event-stream")

    if with_middleware:
        app.add_middleware(wfp.WebRoleMiddleware)
    return app


async def _serve(app, port, grace: float = 30):
    cfg = uvicorn.Config(app, host="127.0.0.1", port=port, lifespan="off", log_config=None, access_log=False,
                         timeout_graceful_shutdown=grace)
    server = uvicorn.Server(cfg)
    task = asyncio.ensure_future(server._serve())
    for _ in range(200):
        if server.started:
            break
        await asyncio.sleep(0.02)
    assert server.started
    return server, task


async def _stop(*pairs):
    for s, _ in pairs:
        s.should_exit = True
    try:
        await asyncio.wait_for(asyncio.gather(*(t for _, t in pairs), return_exceptions=True), 10)
    except asyncio.TimeoutError:
        for _, t in pairs:
            t.cancel()


async def _post_then_drain(base: str, server) -> httpx.Response:
    """POST the slow login, and once the handler holds it, tell `server` to shut down (its grace then cancels it)."""
    ARRIVED.clear()
    async with httpx.AsyncClient(timeout=15) as c:
        req = asyncio.ensure_future(c.post(base + "/api/auth/login", content=b"user=a&pw=b"))
        for _ in range(250):
            if ARRIVED:
                break
            await asyncio.sleep(0.02)
        assert ARRIVED, "the request never reached the handler"
        server.should_exit = True
        return await req


# ── 1. the follower: a hand-off cancelled by the drain ───────────────────────────────────────────────────────

async def test_a_hand_off_cancelled_by_the_drain_is_a_retryable_503(monkeypatch):
    lport, fport = _free_port(), _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    monkeypatch.setattr(web_roles, "_role", "follower")
    monkeypatch.setattr(wfp, "FOLLOWER_ROUTES", {})
    leader = await _serve(_slow_app(False), lport)
    follower = await _serve(_slow_app(True), fport, grace=0.5)
    try:
        r = await _post_then_drain(f"http://127.0.0.1:{fport}", follower[0])
    finally:
        await _stop(follower, leader)
        await wfp.aclose()
    assert r.status_code == 503, r.text
    assert r.headers["retry-after"] == "2"
    assert r.headers["cache-control"] == "no-store"
    assert "x-uct-app" not in r.headers
    assert r.json()["reason"] == "draining"


# ── 2. the leader (and the single process): a request cancelled before its answer started ────────────────────

@pytest.mark.parametrize("role", ["leader", "solo"])
async def test_a_request_cancelled_on_the_leader_is_a_retryable_503(monkeypatch, role):
    monkeypatch.setattr(web_roles, "_role", role)
    port = _free_port()
    srv = await _serve(_slow_app(True), port, grace=0.5)
    try:
        r = await _post_then_drain(f"http://127.0.0.1:{port}", srv[0])
    finally:
        await _stop(srv)
    assert r.status_code == 503, r.text
    assert r.headers["retry-after"] == "2" and r.headers["cache-control"] == "no-store"
    assert r.json()["reason"] == "draining"
    if role == "leader":
        assert r.headers["x-web-served-by"].startswith("leader-")


# ── 3. an answer already started is never started twice ─────────────────────────────────────────────────────

async def test_an_answer_already_started_is_never_started_twice():
    sent: list = []
    go = asyncio.Event()

    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        go.set()
        await asyncio.sleep(30)

    async def send(m):
        sent.append(m)

    t = asyncio.ensure_future(wfp.guard_drain(app, {"type": "http", "method": "GET", "path": "/x"}, None, send))
    await go.wait()
    t.cancel()
    with pytest.raises(asyncio.CancelledError):
        await t
    assert [m["type"] for m in sent] == ["http.response.start"]


async def test_a_relayed_answer_already_started_is_never_started_twice(monkeypatch):
    lport = _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    leader = await _serve(_slow_app(False), lport)
    sent: list = []
    started = asyncio.Event()

    async def receive():
        await asyncio.sleep(60)
        return {"type": "http.disconnect"}

    async def send(m):
        sent.append(m)
        if m["type"] == "http.response.start":
            started.set()

    scope = {"type": "http", "method": "GET", "path": "/api/sse", "raw_path": b"/api/sse", "query_string": b"",
             "headers": [(b"host", b"x")]}
    t = asyncio.ensure_future(wfp.proxy_to_leader(scope, receive, send))
    try:
        await asyncio.wait_for(started.wait(), 10)
        await asyncio.sleep(0.1)
        t.cancel()
        with pytest.raises(asyncio.CancelledError):
            await t
    finally:
        await _stop(leader)
        await wfp.aclose()
    starts = [m for m in sent if m["type"] == "http.response.start"]
    assert len(starts) == 1 and starts[0]["status"] == 200


# ── 4. the drain order: the leader's hand-off port outlives the followers' drain ─────────────────────────────

class _FakeServer:
    def __init__(self, busy: bool):
        self.server_state = type("S", (), {"tasks": {object()} if busy else set()})()


async def test_the_hold_runs_to_the_cap_while_a_hand_off_is_in_flight():
    t0 = time.monotonic()
    why = await web_roles.hold_for_followers(_FakeServer(busy=True), hold_s=0.6, settle_s=0.1)
    took = time.monotonic() - t0
    assert why == "cap" and took >= 0.55


async def test_a_quiet_port_is_not_held_to_the_cap():
    t0 = time.monotonic()
    why = await web_roles.hold_for_followers(_FakeServer(busy=False), hold_s=5.0, settle_s=0.1)
    assert why == "idle" and time.monotonic() - t0 < 1.0


async def test_the_default_hold_is_the_followers_grace_plus_the_margin():
    assert web_roles.GRACEFUL_SHUTDOWN_S == 15
    web_roles._signalled.append(time.monotonic() - (web_roles.GRACEFUL_SHUTDOWN_S + web_roles.DRAIN_MARGIN_S) + 0.3)
    t0 = time.monotonic()
    why = await web_roles.hold_for_followers(_FakeServer(busy=True))
    took = time.monotonic() - t0
    assert why == "cap" and 0.2 <= took < 1.0


async def test_the_hold_is_measured_from_the_shutdown_signal(monkeypatch, tmp_path):
    """The SIGTERM uvicorn handles is noted (uvicorn's own handler still runs), so the hold ends GRACE + margin after
    the SIGNAL, not after the lifespan shutdown that follows the leader's own drain."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(web_roles, "_role", "leader")
    calls: list = []
    before = signal.getsignal(signal.SIGTERM)
    signal.signal(signal.SIGTERM, lambda s, f: calls.append(s))
    try:
        assert await web_roles.start_leader_loopback(_slow_app(False), port=_free_port())
        signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)
        assert calls == [signal.SIGTERM]                # uvicorn's handler still ran
        assert len(web_roles._signalled) == 1
        web_roles._signalled[0] -= 100                  # the signal was long ago: the cap is already past
        t0 = time.monotonic()
        await web_roles.stop_leader_loopback()
        assert time.monotonic() - t0 < 4.0
    finally:
        web_roles._loopback.clear()
        web_roles._restore_shutdown_signals()
        signal.signal(signal.SIGTERM, before)


async def test_an_in_flight_hand_off_finishes_before_the_port_stops(monkeypatch, tmp_path):
    """A hand-off already running on the leader's port when the leader's lifespan shutdown starts is answered by
    the app (200), not cut off by the port's own short grace."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(web_roles, "_role", "leader")
    monkeypatch.setattr(web_roles, "GRACEFUL_SHUTDOWN_S", 4)
    monkeypatch.setattr(web_roles, "LOOPBACK_TAIL_S", 0.2)
    web_roles._token_cache.clear()
    port = _free_port()
    assert await web_roles.start_leader_loopback(_slow_app(False, sleep_s=1.5), port=port)
    srv = web_roles._loopback["server"]
    for _ in range(200):
        if srv.started:
            break
        await asyncio.sleep(0.02)
    ARRIVED.clear()
    try:
        async with httpx.AsyncClient(timeout=15) as c:
            req = asyncio.ensure_future(c.post(f"http://127.0.0.1:{port}/api/auth/login", content=b"x",
                                               headers={"x-web-leader-token": web_roles.leader_token()}))
            for _ in range(250):
                if ARRIVED:
                    break
                await asyncio.sleep(0.02)
            assert ARRIVED
            await web_roles.stop_leader_loopback()
            r = await req
    finally:
        web_roles._loopback.clear()
        web_roles._token_cache.clear()
    assert r.status_code == 200 and r.json() == {"ok": True}

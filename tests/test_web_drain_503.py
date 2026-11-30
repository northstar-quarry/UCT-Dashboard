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
    web_roles._shutdown.clear()
    wfp._template_cached.cache_clear()
    yield
    web_roles._signalled.clear()
    web_roles._shutdown.clear()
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
        await asyncio.sleep(0)
        assert web_roles.shutdown_event().is_set()       # and every open SSE stream is told to end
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


# ── 5. the shed says what is true, in the words the SPA shows ───────────────────────────────────────────────────

def test_the_shed_detail_is_the_spas_restarting_message():
    import os
    import re
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(root, "app", "src", "lib", "retryAfter503.js"), encoding="utf-8") as f:
        js = re.search(r"RESTARTING_MESSAGE = '([^']*)'", f.read()).group(1)
    assert wfp.SHED_DETAIL == js == "Server restarting, try again in a moment"


async def test_the_shed_body_carries_the_honest_detail():
    import json
    sent: list = []

    async def send(m):
        sent.append(m)

    await wfp._shed(send, "draining")
    assert json.loads(sent[1]["body"])["detail"] == "Server restarting, try again in a moment"


# ── 6. the whole shutdown fits Railway's drain window, with room to spare ───────────────────────────────────────

def test_the_worst_case_shutdown_fits_web_s_drain_window():
    """SIGTERM -> SIGKILL is drainingSeconds (railway.web.json; Railway's own default is 0). The leader's worst case:
    the graceful drain, the follower hold, the loopback tail (+1 s wait slack), the rest of the lifespan shutdown
    (measured 2.2-4.9 s on 2026-11-30, allowed 5) and serve_dual's thread join, with 3 s left before the SIGKILL."""
    import json
    import os
    from api import serve_dual
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(root, "railway.web.json"), encoding="utf-8") as f:
        draining = json.load(f)["deploy"]["drainingSeconds"]
    lifespan_rest = 5
    worst = (web_roles.GRACEFUL_SHUTDOWN_S + web_roles.DRAIN_MARGIN_S + web_roles.LOOPBACK_TAIL_S + 1
             + lifespan_rest + serve_dual.THREAD_JOIN_SECONDS)
    assert serve_dual.THREAD_JOIN_SECONDS == 3
    assert worst <= draining - 3, (worst, draining)


# ── 7. SSE streams end at the shutdown signal, so the drain is bounded by real request work ─────────────────────

SSE_CLOSED: list = []


def _sse_app(with_middleware: bool) -> FastAPI:
    from starlette.middleware.base import BaseHTTPMiddleware

    app = FastAPI()

    @app.get("/api/stream/prices")
    async def prices():
        async def gen():
            try:
                i = 0
                while True:
                    yield f"data: {i}\n\n".encode()
                    i += 1
                    await asyncio.sleep(0.05)
            finally:
                SSE_CLOSED.append("closed")
        return StreamingResponse(gen(), media_type="text/event-stream")

    @app.post("/api/agent/turn/stream")
    async def agent_turn():                         # a FINITE answer stream: keeps the grace to finish
        async def gen():
            for i in range(4):
                yield f"data: part {i}\n\n".encode()
                await asyncio.sleep(0.25)
            yield b"data: [DONE]\n\n"
        return StreamingResponse(gen(), media_type="text/event-stream")

    @app.get("/api/export")
    async def export():
        async def gen():
            for i in range(4):
                yield f"row {i}\n".encode()
                await asyncio.sleep(0.25)
        return StreamingResponse(gen(), media_type="text/plain")

    class _Passthrough(BaseHTTPMiddleware):           # the real app has two of these (Maintenance, CompassPaywall)
        async def dispatch(self, request, call_next):
            return await call_next(request)

    app.add_middleware(_Passthrough)
    if with_middleware:
        app.add_middleware(wfp.WebRoleMiddleware)
    return app


async def _read_two_then(base: str, path: str, on_open):
    """Open the stream, read two events, call `on_open`, then read to the END (a cut-off chunked body raises)."""
    seen = []
    async with httpx.AsyncClient(timeout=15) as c:
        async with c.stream("GET", base + path) as r:
            assert r.status_code == 200
            async for line in r.aiter_lines():
                if line.startswith("data:"):
                    seen.append(line)
                    if len(seen) == 2:
                        await on_open()
    return seen


@pytest.mark.parametrize("role", ["solo", "leader"])
async def test_an_open_sse_stream_ends_promptly_at_shutdown_and_the_drain_finishes_early(monkeypatch, role):
    monkeypatch.setattr(web_roles, "_role", role)
    SSE_CLOSED.clear()
    web_roles.watch_shutdown_signals()
    port = _free_port()
    srv = await _serve(_sse_app(True), port, grace=10)
    t_signal: list = []

    async def shut():
        t_signal.append(time.monotonic())
        web_roles.begin_shutdown()                  # what the SIGTERM handler does ...
        srv[0].should_exit = True                   # ... and uvicorn's own handler

    try:
        seen = await asyncio.wait_for(_read_two_then(f"http://127.0.0.1:{port}", "/api/stream/prices", shut), 8)
        await asyncio.wait_for(srv[1], 8)
        drained = time.monotonic() - t_signal[0]
    finally:
        await _stop(srv)
    assert seen[:2] == ["data: 0", "data: 1"]
    assert drained < 3.0, drained                   # not the 10 s grace
    assert SSE_CLOSED == ["closed"]                 # the generator's own cleanup ran


async def test_a_relayed_sse_stream_ends_at_the_followers_shutdown(monkeypatch):
    lport, fport = _free_port(), _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    monkeypatch.setattr(web_roles, "_role", "follower")
    monkeypatch.setattr(wfp, "FOLLOWER_ROUTES", {})
    SSE_CLOSED.clear()
    web_roles.watch_shutdown_signals()
    leader = await _serve(_sse_app(False), lport)          # a leader that would stream forever
    follower = await _serve(_sse_app(True), fport, grace=10)
    t_signal: list = []

    async def shut():
        t_signal.append(time.monotonic())
        web_roles.begin_shutdown()
        follower[0].should_exit = True

    try:
        await asyncio.wait_for(_read_two_then(f"http://127.0.0.1:{fport}", "/api/stream/prices", shut), 8)
        await asyncio.wait_for(follower[1], 8)
        drained = time.monotonic() - t_signal[0]
        for _ in range(100):                                 # the leader's stream is closed with it
            if SSE_CLOSED:
                break
            await asyncio.sleep(0.05)
    finally:
        await _stop(follower, leader)
        await wfp.aclose()
    assert drained < 3.0, drained
    assert SSE_CLOSED == ["closed"]


@pytest.mark.parametrize("role", ["solo", "follower"])
async def test_a_streamed_answer_that_is_not_sse_runs_to_its_end(monkeypatch, role):
    """Only event streams end at the signal: an export / a download keeps going to its last byte."""
    monkeypatch.setattr(web_roles, "_role", role)
    lport, port = _free_port(), _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    monkeypatch.setattr(wfp, "FOLLOWER_ROUTES", {})
    web_roles.watch_shutdown_signals()
    leader = await _serve(_sse_app(False), lport)
    srv = await _serve(_sse_app(True), port, grace=10)
    body = b""
    try:
        async with httpx.AsyncClient(timeout=15) as c:
            async with c.stream("GET", f"http://127.0.0.1:{port}/api/export") as r:
                async for chunk in r.aiter_raw():
                    body += chunk
                    if b"row 0" in body and not web_roles._signalled:
                        web_roles.begin_shutdown()
    finally:
        await _stop(srv, leader)
        await wfp.aclose()
    assert web_roles._signalled
    assert body == b"row 0\nrow 1\nrow 2\nrow 3\n"


@pytest.mark.parametrize("role", ["solo", "leader", "follower"])
async def test_a_finite_answer_stream_at_the_signal_is_not_cancelled(monkeypatch, role):
    """An agent turn (event-stream, but an ANSWER that ends) keeps the grace: every part and its [DONE] arrive."""
    monkeypatch.setattr(web_roles, "_role", role)
    lport, port = _free_port(), _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    monkeypatch.setattr(wfp, "FOLLOWER_ROUTES", {})
    web_roles.watch_shutdown_signals()
    leader = await _serve(_sse_app(False), lport)
    srv = await _serve(_sse_app(True), port, grace=10)
    lines = []
    try:
        async with httpx.AsyncClient(timeout=15) as c:
            async with c.stream("POST", f"http://127.0.0.1:{port}/api/agent/turn/stream") as r:
                assert r.headers["content-type"].startswith("text/event-stream")
                async for line in r.aiter_lines():
                    if line.startswith("data:"):
                        lines.append(line)
                        if len(lines) == 1:
                            web_roles.begin_shutdown()
                            srv[0].should_exit = True
        await asyncio.wait_for(srv[1], 8)
    finally:
        await _stop(srv, leader)
        await wfp.aclose()
    assert lines == ["data: part 0", "data: part 1", "data: part 2", "data: part 3", "data: [DONE]"]


def test_every_feed_is_a_get_route_of_the_real_app_with_a_reason():
    """The census: FEED_ROUTES names real GET routes (a typo or a renamed route is refused), and no finite answer
    stream of the real app is on it. The control proves the matcher reads the REAL route table."""
    from api.main import app
    from api import flow_proxy
    from api.live_chain_stream import router as chain_router
    from starlette.routing import Route
    gets = {r.path for r in app.routes if isinstance(r, Route) and "GET" in (r.methods or ())}
    # The flow-worker serves the chain stream; web reaches it through the flow read proxy's prefix.
    proxied = {r.path for r in chain_router.routes if isinstance(r, Route) and "GET" in (r.methods or ())}
    for template, reason in wfp.FEED_ROUTES.items():
        via_proxy = template in proxied and any(template.startswith(p + "/") for p in flow_proxy.PROXY_PREFIXES)
        assert template in gets or via_proxy, f"{template} is not a GET route of api.main:app (or of the flow proxy)"
        assert len(reason.strip()) >= 15, template
    for finite in ("/api/agent/turn/stream", "/api/ai-search/stream", "/api/j2/ask/stream",
                   "/api/j2/notes/{note_id}/writing-help/stream", "/api/j2/accounts/{account_id}/coach/chat/stream"):
        assert finite not in wfp.FEED_ROUTES
    assert wfp.is_feed("GET", "/api/stream/time-and-sales/NVDA")
    assert wfp.is_feed("GET", "/api/stream/prices")
    assert wfp.is_feed("GET", "/api/live/massive/stream")          # also when the proxy's catch-all serves it
    assert not wfp.is_feed("GET", "/api/live/massive/recent")
    assert not wfp.is_feed("POST", "/api/agent/turn/stream")
    assert not wfp.is_feed("POST", "/api/stream/prices")           # a feed's path, but a write is never a feed
    assert not wfp.is_feed("POST", "/api/ai-search/stream")
    assert not wfp.is_feed("GET", "/api/stream/prices/extra")
    assert not wfp.is_feed("GET", "/api/no-such-route-anywhere")

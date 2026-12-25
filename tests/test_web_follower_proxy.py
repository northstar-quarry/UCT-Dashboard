"""`api/services/web_follower_proxy.py`: what a FOLLOWER answers itself, and the verbatim hand-off of everything else.

Two real uvicorn servers on loopback in one event loop: a fake LEADER and a FOLLOWER app behind the real middleware.

Mutation proof (run before calling these done; restore from a saved copy, never `git checkout`):
    1. follower_serves() ignores the method                -> test_a_listed_template_is_still_the_leaders_for_a_write RED
    2. follower_serves() matches a path PREFIX             -> test_an_unlisted_route_under_a_listed_prefix_goes_to_the_leader RED
    3. hop-by-hop headers forwarded                        -> test_the_hand_off_is_verbatim RED
    4. no disconnect watch (relay alone)                   -> test_closing_a_stream_closes_the_leaders_stream RED
    5. the shed carries X-UCT-App / no Retry-After         -> test_an_unreachable_leader_is_a_retryable_503 RED
    6. the middleware not added last in api.main           -> test_the_middleware_is_outermost_on_the_real_app RED
    7. the solo branch tags the answer                     -> test_the_single_process_is_a_pass_through RED
"""
from __future__ import annotations

import asyncio
import json
import os
import socket

import httpx
import pytest
import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

from api.services import web_follower_proxy as wfp
from api.services import web_roles



def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


CLOSED: list = []


def _leader_app() -> FastAPI:
    app = FastAPI()

    @app.api_route("/api/echo/{rest:path}", methods=["GET", "POST", "DELETE"])
    async def echo(rest: str, request: Request):
        return JSONResponse({"who": "leader", "method": request.method, "raw_path": request.scope["raw_path"].decode(),
                             "query": request.scope["query_string"].decode(),
                             "headers": [[k.decode(), v.decode()] for k, v in request.scope["headers"]],
                             "client": request.client.host if request.client else None,
                             "body": (await request.body()).decode()},
                            headers={"set-cookie": "uct_session=leaderset; Path=/"})

    @app.api_route("/api/listed/{sym}", methods=["GET", "POST"])
    async def listed_on_leader(sym: str):
        return {"who": "leader", "sym": sym}

    @app.get("/api/listed/{sym}/deeper")
    async def deeper_on_leader(sym: str):
        return {"who": "leader", "deeper": sym}

    @app.get("/api/sse")
    async def sse():
        async def gen():
            try:
                i = 0
                while True:
                    yield f"data: {i}\n\n".encode()
                    i += 1
                    await asyncio.sleep(0.05)
            finally:
                CLOSED.append("leader-stream-closed")
        return StreamingResponse(gen(), media_type="text/event-stream")

    return app


def _follower_app() -> FastAPI:
    app = FastAPI()

    @app.post("/api/echo/ask")
    async def ask(request: Request):
        said = (await request.body()).decode()
        return wfp.hand_off_response() if said.startswith("not mine") else {"who": "follower", "body": said}

    @app.api_route("/api/listed/{sym}", methods=["GET", "POST"])
    async def listed(sym: str):
        return {"who": "follower", "sym": sym}

    @app.get("/api/listed/{sym}/deeper")
    async def deeper(sym: str):
        return {"who": "follower", "deeper": sym}

    @app.get("/api/unlisted")
    async def unlisted():
        return {"who": "follower"}

    app.add_middleware(wfp.WebRoleMiddleware)
    return app


async def _serve(app, port):
    cfg = uvicorn.Config(app, host="127.0.0.1", port=port, lifespan="off", log_config=None, access_log=False,
                         proxy_headers=True, forwarded_allow_ips="*")
    server = uvicorn.Server(cfg)
    task = asyncio.ensure_future(server._serve())
    for _ in range(200):
        if server.started:
            break
        await asyncio.sleep(0.02)
    return server, task


@pytest.fixture
async def pair(monkeypatch):
    CLOSED.clear()
    lport, fport = _free_port(), _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    monkeypatch.setattr(web_roles, "_role", "follower")
    monkeypatch.setattr(wfp, "FOLLOWER_ROUTES", {"/api/listed/{sym}": "test: a route the follower answers"})
    monkeypatch.setattr(wfp, "READ_POSTS", {"/api/echo/ask": "test: a POST that only reads"})
    wfp._template_cached.cache_clear()
    leader, lt = await _serve(_leader_app(), lport)
    follower, ft = await _serve(_follower_app(), fport)
    yield {"base": f"http://127.0.0.1:{fport}", "lport": lport}
    for s in (follower, leader):
        s.should_exit = True
    try:                                   # bounded: a relay that never ends must fail the test, not hang it
        await asyncio.wait_for(asyncio.gather(lt, ft, return_exceptions=True), 10)
    except asyncio.TimeoutError:
        for t in (lt, ft):
            t.cancel()
    await wfp.aclose()
    wfp._template_cached.cache_clear()


async def test_a_listed_template_is_answered_by_the_follower(pair):
    async with httpx.AsyncClient() as c:
        r = await c.get(pair["base"] + "/api/listed/CENT")
    assert r.json() == {"who": "follower", "sym": "CENT"}
    assert r.headers["x-web-served-by"] == "follower-%d" % os.getpid()


async def test_a_listed_template_is_still_the_leaders_for_a_write(pair):
    async with httpx.AsyncClient() as c:
        r = await c.post(pair["base"] + "/api/listed/CENT")
    assert r.json() == {"who": "leader", "sym": "CENT"}


async def test_an_unlisted_route_under_a_listed_prefix_goes_to_the_leader(pair):
    async with httpx.AsyncClient() as c:
        deeper = await c.get(pair["base"] + "/api/listed/CENT/deeper")
        unlisted = await c.get(pair["base"] + "/api/unlisted")
    assert deeper.json() == {"who": "leader", "deeper": "CENT"}
    assert unlisted.status_code == 404            # the leader has no such route: ITS answer, not the follower's


async def test_the_hand_off_is_verbatim(pair):
    """Method, raw path (percent-encoding kept), query, cookie, forwarded-for and the body reach the leader as sent;
    hop-by-hop headers do not; the leader's Set-Cookie comes back and is not kept by the follower's client."""
    async with httpx.AsyncClient() as c:
        r = await c.post(pair["base"] + "/api/echo/a%2Fb/c?x=1&y=%20z",
                         content=b"hello body",
                         headers={"cookie": "uct_session=abc", "x-forwarded-for": "203.0.113.9",
                                  "x-web-hop": "spoofed", "te": "trailers", "x-custom": "kept",
                                  "x-web-leader-token": "replayed-by-a-client"})
    got = r.json()
    hdrs = {k: v for k, v in got["headers"]}
    assert got["who"] == "leader" and got["method"] == "POST"
    assert got["raw_path"] == "/api/echo/a%2Fb/c" and got["query"] == "x=1&y=%20z"
    assert got["body"] == "hello body"
    assert hdrs["cookie"] == "uct_session=abc" and hdrs["x-custom"] == "kept"
    assert got["client"] == "203.0.113.9"          # the leader sees the member's address, not 127.0.0.1
    assert "te" not in hdrs and hdrs["x-web-hop"] == "follower-%d" % os.getpid()
    # the leader's token travels, never a client's own copy of the header
    assert [v for k, v in got["headers"] if k == "x-web-leader-token"] == [web_roles.leader_token()]
    assert r.headers["set-cookie"].startswith("uct_session=leaderset")
    assert len(wfp._client().cookies) == 0


async def test_closing_a_stream_closes_the_leaders_stream(pair):
    async with httpx.AsyncClient(timeout=10) as c:
        async with c.stream("GET", pair["base"] + "/api/sse") as r:
            assert r.headers["content-type"].startswith("text/event-stream")
            seen = []
            async for line in r.aiter_lines():
                if line.startswith("data:"):
                    seen.append(line)
                if len(seen) >= 3:
                    break
    assert seen[:2] == ["data: 0", "data: 1"]
    for _ in range(100):
        if CLOSED:
            break
        await asyncio.sleep(0.05)
    assert CLOSED == ["leader-stream-closed"]


async def test_a_maintenance_window_sends_every_request_to_the_leader(pair, monkeypatch, tmp_path):
    """The toggle runs on the leader; a follower that sees the published marker answers nothing itself."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(web_roles, "MAINT_CHECK_S", 0.0)
    async with httpx.AsyncClient() as c:
        assert (await c.get(pair["base"] + "/api/listed/CENT")).json()["who"] == "follower"
        monkeypatch.setattr(web_roles, "_role", "leader")
        web_roles.publish_maintenance(True)
        monkeypatch.setattr(web_roles, "_role", "follower")
        assert (await c.get(pair["base"] + "/api/listed/CENT")).json()["who"] == "leader"
        monkeypatch.setattr(web_roles, "_role", "leader")
        web_roles.publish_maintenance(False)
        monkeypatch.setattr(web_roles, "_role", "follower")
        assert (await c.get(pair["base"] + "/api/listed/CENT")).json()["who"] == "follower"


async def test_an_unreachable_leader_is_a_retryable_503(pair, monkeypatch):
    monkeypatch.setattr(web_roles, "LEADER_PORT", _free_port())     # nothing listens there
    async with httpx.AsyncClient() as c:
        r = await c.get(pair["base"] + "/api/unlisted")
    assert r.status_code == 503
    assert r.headers["retry-after"] == "2"
    assert "x-uct-app" not in r.headers
    assert r.json()["reason"] == "leader-unreachable"


async def test_the_single_process_is_a_pass_through(monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "solo")
    sent = []

    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": [(b"a", b"1")]})
        await send({"type": "http.response.body", "body": b"x"})

    async def send(m):
        sent.append(m)

    await wfp.WebRoleMiddleware(app)({"type": "http", "method": "GET", "path": "/x", "headers": []}, None, send)
    assert sent[0]["headers"] == [(b"a", b"1")]


def test_the_middleware_is_outermost_on_the_real_app():
    from api.main import app
    assert app.user_middleware[0].cls is wfp.WebRoleMiddleware


def test_every_allowlisted_entry_is_a_get_route_of_the_real_app_with_a_reason():
    """The census: a template the real app does not route (a typo, a renamed route) or a bare reason is refused.
    The control below proves the matcher reads the REAL route table (so an empty census cannot pass by blindness)."""
    from api.main import app
    from starlette.routing import Route
    gets = {r.path for r in app.routes if isinstance(r, Route) and "GET" in (r.methods or ())}
    for template, reason in wfp.FOLLOWER_ROUTES.items():
        assert template in gets, f"{template} is not a GET route of api.main:app"
        assert len(reason.strip()) >= 40, f"{template}: name what the handler reads and why a follower can answer it"
    assert not set(wfp.FOLLOWER_ROUTES) & set(wfp.NOT_ON_FOLLOWER)
    for template in wfp.NOT_ON_FOLLOWER:
        assert template in gets, f"{template} (stays on the leader) is not a GET route of api.main:app"
    wfp._template_cached.cache_clear()
    assert wfp._template_of(app, "GET", "/api/ticker-tags") == "/api/ticker-tags"
    assert wfp._template_of(app, "GET", "/api/barspack/2026-11-27/hot") == "/api/barspack/{date}/hot"
    assert not wfp.follower_serves(app, "GET", "/api/no-such-route-anywhere")


async def _ask(pair, body, **kw):
    async with httpx.AsyncClient(timeout=10) as c:
        return await c.post(pair["base"] + "/api/echo/ask", content=body, **kw)


async def test_a_post_that_only_reads_is_answered_by_the_follower(pair):
    r = await _ask(pair, "x" * 5000)
    assert r.json() == {"who": "follower", "body": "x" * 5000}
    assert r.headers["x-web-served-by"].startswith("follower-")


async def test_a_read_post_the_follower_cannot_answer_reaches_the_leader_whole(pair):
    said = "not mine " + "y" * 5000
    r = await asyncio.wait_for(_ask(pair, said, headers={"content-type": "application/json"}), 10)
    got = r.json()
    assert (got["who"], got["method"], got["body"]) == ("leader", "POST", said)
    sent = dict(got["headers"])
    assert sent["content-type"] == "application/json" and sent["x-web-handed"] == "1"
    assert wfp.HAND_OFF_HEADER.decode() not in r.headers


async def test_a_body_too_big_to_keep_goes_straight_on_whole(pair, monkeypatch):
    monkeypatch.setattr(wfp, "READ_POST_MAX_BODY", 1000)

    async def parts():
        for _ in range(20):
            yield b"z" * 500
            await asyncio.sleep(0.005)
    r = await asyncio.wait_for(_ask(pair, parts()), 10)
    assert r.json()["who"] == "leader" and r.json()["body"] == "z" * 10000


async def test_a_read_post_waits_for_a_maintenance_window_like_the_rest(pair, monkeypatch):
    monkeypatch.setattr(web_roles, "maintenance_on", lambda *a: True)
    assert (await _ask(pair, "hello")).json()["who"] == "leader"


def test_every_read_post_is_a_post_route_of_the_real_app_with_a_reason():
    from api.main import app
    from starlette.routing import Route
    posts = {r.path for r in app.routes if isinstance(r, Route) and "POST" in (r.methods or ())}
    wfp._template_cached.cache_clear()
    for template, reason in wfp.READ_POSTS.items():
        assert template in posts, f"{template} is not a POST route of api.main:app"
        assert len(reason.strip()) >= 40, f"{template}: name what the handler reads and why a follower can answer it"
        assert wfp.follower_serves(app, "POST", template)
    # a GET entry lets no write through, and a write beside a read stays the leader's
    assert wfp.follower_serves(app, "GET", "/api/screener/saved-screens")
    assert not wfp.follower_serves(app, "POST", "/api/screener/saved-screens")
    assert not wfp.follower_serves(app, "PUT", "/api/screener/scan")

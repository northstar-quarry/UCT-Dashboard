"""The leader's loopback hand-off port (token-gated) and the follower's orphan watch (review of #3344, items 2 and 3).

Mutation proof (run before calling these done; restore from a saved copy, never `git checkout`):
    1. the gate lets a request without the token through   -> test_the_loopback_port_refuses_a_request_without_the_token RED
    2. the gate passes the token header on to the app      -> test_the_app_never_sees_the_token RED
    3. leader_answers sends no token                        -> test_the_followers_health_check_carries_the_token RED
    4. orphan_watch never exits                             -> test_a_follower_with_no_leader_exits_so_it_can_re_elect RED
    5. orphan_watch ignores a healthy answer                -> test_a_follower_with_a_leader_stays RED
"""
from __future__ import annotations

import asyncio
import os
import socket

import httpx
import pytest
from fastapi import FastAPI, Request

from api.services import web_follower, web_roles


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


SEEN: list = []


def _app() -> FastAPI:
    app = FastAPI()

    @app.get("/api/health")
    async def health(request: Request):
        SEEN.append([k for k, _ in request.scope["headers"]])
        return {"status": "ok"}

    return app


@pytest.fixture
async def leader(monkeypatch, tmp_path):
    SEEN.clear()
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(web_roles, "_role", "leader")
    web_roles._token_cache.clear()
    port = _free_port()
    assert await web_roles.start_leader_loopback(_app(), port=port)
    srv = web_roles._loopback["server"]
    for _ in range(200):
        if srv.started:
            break
        await asyncio.sleep(0.02)
    yield port
    await web_roles.stop_leader_loopback()
    web_roles._token_cache.clear()


async def test_the_loopback_port_refuses_a_request_without_the_token(leader):
    async with httpx.AsyncClient() as c:
        none = await c.get(f"http://127.0.0.1:{leader}/api/health")
        wrong = await c.get(f"http://127.0.0.1:{leader}/api/health", headers={"x-web-leader-token": "nope"})
        right = await c.get(f"http://127.0.0.1:{leader}/api/health",
                            headers={"x-web-leader-token": web_roles.leader_token()})
    assert none.status_code == 403 and wrong.status_code == 403
    assert right.status_code == 200


async def test_the_app_never_sees_the_token(leader):
    async with httpx.AsyncClient() as c:
        await c.get(f"http://127.0.0.1:{leader}/api/health", headers={"x-web-leader-token": web_roles.leader_token()})
    assert SEEN and b"x-web-leader-token" not in SEEN[-1]


async def test_the_followers_health_check_carries_the_token(leader, tmp_path):
    assert await web_follower.leader_answers(leader) is True
    if os.name != "nt":
        assert oct(os.stat(os.path.join(str(tmp_path), ".web-leader.token")).st_mode & 0o777) == "0o600"
    # a stale token (another leader's) is refused: the follower reads the file again when it changes
    with open(os.path.join(str(tmp_path), ".web-leader.token"), "w") as f:
        f.write("someone-else")
    web_roles._token_cache.clear()
    assert await web_follower.leader_answers(leader) is False


async def test_a_follower_with_no_leader_exits_so_it_can_re_elect(monkeypatch):
    exits = []
    monkeypatch.setattr(web_follower, "_exit", lambda code: exits.append(code))

    async def down(port, timeout=2.0):
        return False

    monkeypatch.setattr(web_follower, "leader_answers", down)
    await asyncio.wait_for(web_follower.orphan_watch(1, orphan_s=0.2, check_s=0.05), 5)
    assert exits == [web_follower.ORPHAN_EXIT_CODE]


async def test_a_follower_with_a_leader_stays(monkeypatch):
    exits = []
    monkeypatch.setattr(web_follower, "_exit", lambda code: exits.append(code))

    async def up(port, timeout=2.0):
        return True

    monkeypatch.setattr(web_follower, "leader_answers", up)
    t = asyncio.ensure_future(web_follower.orphan_watch(1, orphan_s=0.2, check_s=0.05))
    await asyncio.sleep(0.6)
    t.cancel()
    assert exits == []

"""A follower's hand-off to the leader never turns a closed keep-alive connection into a member's 503 (2026-12-21).

In the 14:45 CT deploy check, /api/breadth-monitor/live (+729 s) and /api/movers (+864 s) answered 503 while the leader
was up: the pod log has `[web-follower] hand-off to 127.0.0.1:18998 failed: ReadError` at both instants. The hand-off
client kept idle connections for httpx's default 5 s, the leader loopback's uvicorn closes them at its own default 5 s,
so a request written in that instant met a connection the leader had just closed.

Two parts, each railed here:
  * the client keeps an idle connection for LESS than the leader's idle limit (the cause);
  * a GET/HEAD that still meets a closed connection is sent once more on a new one (the net under it), behind
    WEB_HANDOFF_STALE_RETRY (default on). Never another method (a bodiless POST such as sign-out included), never a
    refused connect.

The leader here is a raw socket server that answers the FIRST request of each connection with keep-alive and closes
the connection, unanswered, when a second request arrives on it: the race, made deterministic.

Mutation proof (restore from a saved copy, never `git checkout`):
    1. `_client()` drops keepalive_expiry (httpx default 5 s)  -> test_the_hand_off_lets_go_before_the_leader_does RED
    2. the retry branch removed                                 -> test_a_get_on_a_closed_connection_is_sent_again RED
    3. the retry ignores the method                             -> test_a_post_on_a_closed_connection_is_never_sent_again RED
    4. the retry ignores the knob                               -> test_the_knob_off_answers_the_503_as_before RED
"""
from __future__ import annotations

import asyncio
import json
import re
import socket
from pathlib import Path

import pytest
import uvicorn

from api.services import web_follower_proxy as wfp
from api.services import web_roles

ROOT = Path(__file__).resolve().parents[1]


def _leader_idle_limit_s() -> float:
    """The leader loopback's idle limit: what `start_leader_loopback` passes, or uvicorn's own default."""
    src = (ROOT / "api" / "services" / "web_roles.py").read_text(encoding="utf-8")
    m = re.search(r"timeout_keep_alive\s*=\s*([0-9.]+)", src)
    return float(m.group(1)) if m else float(uvicorn.Config(lambda *a: None).timeout_keep_alive)


async def test_the_hand_off_lets_go_before_the_leader_does():
    try:
        pool = wfp._client()._transport._pool
        kept = pool._keepalive_expiry
    finally:
        await wfp.aclose()
    assert kept is not None and kept == wfp.HANDOFF_KEEPALIVE_EXPIRY_S
    # A full second of margin: a busy leader's loop closes an idle socket LATE, never early, so the client must stop
    # reusing well before the leader's limit.
    assert kept <= _leader_idle_limit_s() - 1.0


class _ClosingLeader:
    """Answers request 1 of each connection (keep-alive); closes the connection unanswered on request 2."""

    def __init__(self):
        self.answered = 0
        self.dropped = 0
        self.bodies: list = []
        self.server = None

    async def _conn(self, reader, writer):
        n = 0
        try:
            while True:
                head = await reader.readuntil(b"\r\n\r\n")
                n += 1
                m = re.search(rb"content-length:\s*(\d+)", head, re.I)
                body = await reader.readexactly(int(m.group(1))) if m else b""
                if n >= 2:
                    self.dropped += 1
                    break
                self.bodies.append(body)
                self.answered += 1
                payload = json.dumps({"n": self.answered}).encode()
                writer.write(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: "
                             + str(len(payload)).encode() + b"\r\nconnection: keep-alive\r\n\r\n" + payload)
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()

    async def start(self) -> int:
        self.server = await asyncio.start_server(self._conn, "127.0.0.1", 0)
        return self.server.sockets[0].getsockname()[1]

    async def stop(self):
        self.server.close()
        await self.server.wait_closed()


async def _call(method: str, body: bytes = b"") -> tuple[int, bytes]:
    sent: list = []
    pending = [body] if body else []

    async def receive():
        if pending:                                  # the body once, as a server delivers it; then the client idles
            return {"type": "http.request", "body": pending.pop(), "more_body": False}
        await asyncio.sleep(30)
        return {"type": "http.disconnect"}

    async def send(m):
        sent.append(m)

    headers = [(b"host", b"x")]
    if body:
        headers.append((b"content-length", str(len(body)).encode()))
    scope = {"type": "http", "method": method, "path": "/api/movers", "raw_path": b"/api/movers", "query_string": b"",
             "headers": headers}
    await asyncio.wait_for(wfp.proxy_to_leader(scope, receive, send), 10)
    start = next(m for m in sent if m["type"] == "http.response.start")
    return start["status"], b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")


@pytest.fixture
async def leader(monkeypatch):
    monkeypatch.setattr(web_roles, "leader_token", lambda: "t")
    lead = _ClosingLeader()
    port = await lead.start()
    monkeypatch.setattr(web_roles, "LEADER_PORT", port)
    await wfp.aclose()
    try:
        yield lead
    finally:
        await wfp.aclose()
        await lead.stop()


async def test_a_get_on_a_closed_connection_is_sent_again(leader, monkeypatch):
    monkeypatch.delenv(wfp.STALE_RETRY_ENV, raising=False)
    assert (await _call("GET"))[0] == 200            # connection A, request 1: answered, kept
    status, body = await _call("GET")                # A again (still within the keep-alive): closed unanswered
    assert leader.dropped == 1, "the fixture did not reproduce the race"
    assert status == 200 and json.loads(body) == {"n": 2}
    assert leader.answered == 2


async def test_a_post_on_a_closed_connection_is_never_sent_again(leader, monkeypatch):
    """A bodiless POST (sign-out is one) may have reached the leader before the close: never sent twice."""
    monkeypatch.delenv(wfp.STALE_RETRY_ENV, raising=False)
    assert (await _call("POST"))[0] == 200
    status, _ = await _call("POST")
    assert leader.dropped == 1
    assert status == 503 and leader.answered == 1


@pytest.mark.parametrize("off", ["0", "off", "false"])
async def test_the_knob_off_answers_the_503_as_before(leader, monkeypatch, off):
    monkeypatch.setenv(wfp.STALE_RETRY_ENV, off)
    assert (await _call("GET"))[0] == 200
    status, body = await _call("GET")
    assert leader.dropped == 1
    assert status == 503 and json.loads(body)["reason"] == "leader-unreachable"


async def test_a_refused_connect_is_never_retried(monkeypatch):
    """The leader really gone: one try, the 503 at once (a retry would only delay the honest answer)."""
    monkeypatch.setattr(web_roles, "leader_token", lambda: "t")
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    monkeypatch.setattr(web_roles, "LEADER_PORT", port)
    tries: list = []
    real = wfp._stale_connection_error
    monkeypatch.setattr(wfp, "_stale_connection_error", lambda e: tries.append(type(e).__name__) or real(e))
    await wfp.aclose()
    try:
        status, _ = await _call("GET")
    finally:
        await wfp.aclose()
    assert status == 503
    # Linux refuses (ConnectError); Windows lets a closed loopback port time out (ConnectTimeout). One try either way.
    assert len(tries) == 1 and tries[0] in ("ConnectError", "ConnectTimeout"), tries

"""`/api/health` `build_id` names the bundle the asker was SERVED (Lane V, 2026-12-22).

Measured on production: health said `assets/index-Dnt6v8Hy.js` (`web`'s own build) and that path answered 404,
while the page, its preload header and /build.json (all from web-front) named `assets/index-DajDDEdh.js` (200).
web-front redeploys only when its watch paths change, so the two builds differ whenever `web` alone redeploys, and
`app/src/lib/buildVersion.js` falls back to health's `build_id` whenever /build.json fails: a phantom "new build".
Now web-front stamps its build on each `/api/health` request it passes on (dropping any copy a client sent, on every
path) and `web` answers with the stamp when it is well formed, its own build otherwise.

Mutation proof (each goes RED here):
    1. the front door stops stamping              -> test_the_front_door_stamps_its_own_build_on_health
    2. the front door forwards a client's stamp   -> test_a_clients_stamp_never_reaches_web
    3. health ignores the stamp                   -> test_health_answers_the_stamped_build
    4. health trusts any stamp                    -> test_a_malformed_stamp_is_ignored
"""
from __future__ import annotations

import json
import socket
import threading
import time

import httpx
import pytest
import uvicorn
from httpx import ASGITransport, AsyncClient

from api import front_app
from api.services import build_manifest as bm

WEB_ENTRY = "assets/index-Dnt6v8Hy.js"
FRONT_ENTRY = "assets/index-DajDDEdh.js"
FRONT_AT = "2026-12-22T08:01:02.345Z"


def _write_build(d, entry, at=None):
    (d / ".vite").mkdir(exist_ok=True)
    (d / ".vite" / "manifest.json").write_text(json.dumps({"index.html": {"file": entry, "isEntry": True}}),
                                              encoding="utf-8")
    if at:
        (d / ".vite" / "uct-built-at.json").write_text(json.dumps({"built_at": at}), encoding="utf-8")
    (d / "index.html").write_text("<!doctype html><title>t</title>")


# ── the shared rules ─────────────────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("value,ok", [
    (FRONT_ENTRY, True), ("assets/index-a_b.c-1.js", True),
    ("", False), (None, False), (123, False), ("/assets/index-x.js", False), ("assets/a/b.js", False),
    ("assets/../x.js", False), ("assets/..js", False), ("https://e.example/assets/x.js", False),
    ("assets/x.css", False), ("assets/x.js\r\nSet-Cookie: a=b", False), ("assets/" + "a" * 200 + ".js", False),
])
def test_only_an_entry_path_is_a_build_id(value, ok):
    assert bm.valid_build_id(value) is ok


@pytest.mark.parametrize("value,ok", [
    (FRONT_AT, True), ("2026-12-22T08:01:02Z", True),
    ("", False), (None, False), ("yesterday", False), ("2026-12-22 08:01:02Z", False), ("2026-12-22T08:01:02<b>Z", False),
])
def test_only_a_build_time_is_a_build_time(value, ok):
    assert bm.valid_built_at(value) is ok


def test_served_build_prefers_a_well_formed_stamp():
    stamp = {bm.FRONT_BUILD_HEADER: FRONT_ENTRY, bm.FRONT_BUILT_AT_HEADER: FRONT_AT}
    assert bm.served_build(stamp.get, WEB_ENTRY, "w") == (FRONT_ENTRY, FRONT_AT)
    assert bm.served_build({}.get, WEB_ENTRY, "w") == (WEB_ENTRY, "w")
    # a stamped build with a bad time: "" for the time, never `web`'s own (one answer describes ONE build)
    assert bm.served_build({bm.FRONT_BUILD_HEADER: FRONT_ENTRY, bm.FRONT_BUILT_AT_HEADER: "x"}.get, WEB_ENTRY, "w") \
        == (FRONT_ENTRY, "")
    assert bm.served_build({bm.FRONT_BUILD_HEADER: "../x.js"}.get, WEB_ENTRY, "w") == (WEB_ENTRY, "w")

    def boom(_name):
        raise RuntimeError("no headers")

    assert bm.served_build(boom, WEB_ENTRY, "w") == (WEB_ENTRY, "w")


def test_front_stamp_reads_the_doors_own_build(tmp_path):
    _write_build(tmp_path, FRONT_ENTRY, FRONT_AT)
    assert bm.front_stamp(str(tmp_path)) == [(b"x-uct-front-build", FRONT_ENTRY.encode()),
                                            (b"x-uct-front-built-at", FRONT_AT.encode())]
    assert bm.front_stamp(str(tmp_path / "missing")) == []


# ── web: the health route ───────────────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def web(tmp_path, monkeypatch):
    import api.main as main
    _write_build(tmp_path, WEB_ENTRY)
    monkeypatch.setattr(main, "DIST", str(tmp_path))
    monkeypatch.setattr(main, "_BUILD_ID_CACHE", None, raising=False)
    monkeypatch.setattr(main, "_BUILT_AT_CACHE", None, raising=False)
    yield main
    main._BUILD_ID_CACHE = None
    main._BUILT_AT_CACHE = None


async def _health(main, headers=None):
    async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as ac:
        r = await ac.get("/api/health", headers=headers or {})
    assert r.status_code == 200
    return r.json()


async def test_health_answers_its_own_build_when_asked_directly(web):
    assert (await _health(web))["build_id"] == WEB_ENTRY


async def test_health_answers_the_stamped_build(web):
    body = await _health(web, {"X-UCT-Front-Build": FRONT_ENTRY, "X-UCT-Front-Built-At": FRONT_AT})
    assert (body["build_id"], body["built_at"]) == (FRONT_ENTRY, FRONT_AT)


async def test_a_malformed_stamp_is_ignored(web):
    body = await _health(web, {"X-UCT-Front-Build": "https://e.example/assets/x.js"})
    assert body["build_id"] == WEB_ENTRY


# ── web-front: the stamp ────────────────────────────────────────────────────────────────────────────────────────────

SEEN: list = []


async def _echo(scope, receive, send):
    if scope["type"] == "lifespan":
        while True:
            msg = await receive()
            if msg["type"] == "lifespan.startup":
                await send({"type": "lifespan.startup.complete"})
            elif msg["type"] == "lifespan.shutdown":
                await send({"type": "lifespan.shutdown.complete"})
                return
    SEEN.append((scope["path"], [(k.decode("latin-1"), v.decode("latin-1")) for k, v in scope["headers"]]))
    await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/plain")]})
    await send({"type": "http.response.body", "body": b"ok"})


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class _Serve:
    def __init__(self, app):
        self.port = _free_port()
        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="warning",
                                                    timeout_graceful_shutdown=1))
        self.thread = threading.Thread(target=self.server.run, daemon=True)

    def __enter__(self):
        self.thread.start()
        deadline = time.time() + 15
        while not self.server.started and time.time() < deadline:
            time.sleep(0.02)
        assert self.server.started
        return self.port

    def __exit__(self, *exc):
        self.server.should_exit = True
        self.thread.join(timeout=15)


@pytest.fixture
def through_front(tmp_path):
    _write_build(tmp_path, FRONT_ENTRY, FRONT_AT)
    SEEN.clear()
    with _Serve(_echo) as up, _Serve(front_app.create_app(dist=str(tmp_path), upstream=f"127.0.0.1:{up}")) as fp:
        with httpx.Client(base_url=f"http://127.0.0.1:{fp}", timeout=10, trust_env=False) as c:
            yield c


def _stamps(headers):
    return [(k, v) for k, v in headers if k.lower() in bm.FRONT_STAMP_HEADERS]


def test_the_front_door_stamps_its_own_build_on_health(through_front):
    assert through_front.get("/api/health").status_code == 200
    assert through_front.get("/api/health?leader=1").status_code == 200
    for path, headers in SEEN:
        assert path == "/api/health"
        assert sorted(_stamps(headers)) == [("x-uct-front-build", FRONT_ENTRY), ("x-uct-front-built-at", FRONT_AT)]


def test_a_clients_stamp_never_reaches_web(through_front):
    spoof = {"X-UCT-Front-Build": "assets/index-SPOOF.js", "X-UCT-Front-Built-At": "2030-01-01T00:00:00Z"}
    through_front.get("/api/health", headers=spoof)
    through_front.get("/api/uct20/book", headers=spoof)
    (p1, h1), (p2, h2) = SEEN
    assert p1 == "/api/health" and dict(_stamps(h1)) == {"x-uct-front-build": FRONT_ENTRY,
                                                         "x-uct-front-built-at": FRONT_AT}
    assert p2 == "/api/uct20/book" and _stamps(h2) == [], "only the front door's own stamp, only on health"

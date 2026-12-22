"""The deploy swap, made as close to invisible as it can be without a Railway setting (2026-12-21).

Measured at the 23:18Z swap (old pod 4dc21066): six member reads waited ~18.5 s on the old container and got a 502.
Three causes, one rail each here:
  1. the serve-dual PARENT kept its copy of the listening sockets open until it exited, so the port went on
     LISTENING with no worker accepting: new connections queued in the backlog and were reset at exit
     (`api/serve_dual.release_listeners`, WEB_CLOSE_LISTENER_AT_SIGNAL);
  2. web-front answered those resets (`ReadError`) with a 502 at once: it held only a CONNECT failure
     (`api/front_app.py`, FRONT_HOLD_BROKEN_READS);
  3. the breadth runner's held reads (queue / drill-queue, 25 s each, always open) kept the leader's hand-off port to
     its full cap, so the old pod exited 18.6 s after SIGTERM and the new one started that much later
     (`web_roles.long_poll_should_end`, WEB_LONG_POLL_ENDS_AT_SIGNAL).
Synthetic data only."""
from __future__ import annotations

import socket
import threading
import time

import httpx
import pytest
import uvicorn

from api import front_app
from api import serve_dual
from api.services import web_roles


# ── 1. the parent lets go of the port at the signal ─────────────────────────────────────────────────────────

def _listening() -> socket.socket:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    s.listen(16)
    return s


def _connects(port: int) -> bool:
    c = socket.socket()
    c.settimeout(5)
    try:
        return c.connect_ex(("127.0.0.1", port)) == 0
    finally:
        c.close()


def test_an_open_listener_nobody_accepts_still_takes_connections_and_a_closed_one_refuses():
    """The failure mode itself: the kernel completes a connection into the backlog of a socket nobody accepts on (the
    member's request then waits for an answer that never comes); once every copy is closed it is refused (which is
    what web-front's hold waits out)."""
    s = _listening()
    port = s.getsockname()[1]
    assert _connects(port), "a listening socket with no accept() still completes the connection"
    assert serve_dual.release_listeners([s]) == 1
    assert not _connects(port), "closed: the connection is refused"


def test_release_listeners_closes_each_once_and_never_raises():
    a, b = _listening(), _listening()
    assert serve_dual.release_listeners([a, b]) == 2
    assert a.fileno() == -1 and b.fileno() == -1
    assert serve_dual.release_listeners([a, b]) == 0, "already closed: nothing to do, no error"


@pytest.mark.parametrize("raw,want", [(None, True), ("", True), ("1", True), ("0", False), ("off", False),
                                      ("false", False), ("no", False), ("yes", True)])
def test_the_listener_knob(monkeypatch, raw, want):
    if raw is None:
        monkeypatch.delenv(serve_dual.CLOSE_LISTENER_ENV, raising=False)
    else:
        monkeypatch.setenv(serve_dual.CLOSE_LISTENER_ENV, raw)
    assert serve_dual.close_listener_at_signal() is want


class _FakeSupervisor:
    """Stands in for uvicorn's Multiprocess: `run()` receives one SIGTERM (as its loop would) and records what the
    sockets looked like right after the supervisor's own handler ran."""
    last = None

    def __init__(self, config, target, sockets):
        self.sockets = sockets
        self.should_exit = threading.Event()
        self.open_after_term = None
        _FakeSupervisor.last = self

    def handle_term(self):
        self.should_exit.set()

    def handle_int(self):
        self.should_exit.set()

    def run(self):
        self.handle_term()
        self.open_after_term = [s.fileno() != -1 for s in self.sockets]


class _Srv:
    def __init__(self):
        self.config = uvicorn.Config("x:y")

    def run(self, sockets=None):
        pass


@pytest.mark.parametrize("knob,still_open", [("1", False), ("0", True)])
def test_the_supervisor_closes_the_parents_copy_when_the_signal_arrives(monkeypatch, knob, still_open):
    import uvicorn.supervisors
    monkeypatch.setattr(uvicorn.supervisors, "Multiprocess", _FakeSupervisor)
    monkeypatch.setenv(serve_dual.CLOSE_LISTENER_ENV, knob)
    socks = [_listening(), _listening()]
    signalled: list = []
    try:
        serve_dual.run_supervised(_Srv(), socks, 2, signalled)
        sup = _FakeSupervisor.last
        assert sup.should_exit.is_set() and len(signalled) == 1, "the signal is still the supervisor's to handle"
        assert sup.open_after_term == [still_open, still_open]
    finally:
        serve_dual.release_listeners(socks)


# ── 3. a long-poll ends at the signal ───────────────────────────────────────────────────────────────────────

@pytest.fixture()
def no_signal(monkeypatch):
    monkeypatch.setattr(web_roles, "_signalled", [])
    monkeypatch.delenv(web_roles.LONG_POLL_ENV, raising=False)
    yield web_roles._signalled


def test_long_poll_should_end_from_the_signal_on(no_signal, monkeypatch):
    assert web_roles.long_poll_should_end() is False
    no_signal.append(time.monotonic())
    assert web_roles.long_poll_should_end() is True
    monkeypatch.setenv(web_roles.LONG_POLL_ENV, "0")
    assert web_roles.long_poll_should_end() is False, "the knob lets a long-poll wait out its deadline again"


@pytest.fixture()
def breadth_routes(tmp_path, monkeypatch, no_signal):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import breadth_monitor as bm
    from api.services import breadth_custom as bc
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "c.db"))
    monkeypatch.setenv("SCREENER_DB_PATH", str(tmp_path / "none.db"))
    monkeypatch.setattr(bc, "_start_epoch", lambda d, m=5: 0)
    monkeypatch.setenv("PUSH_SECRET", "s3cret")
    bc.reset()
    app = FastAPI()
    app.include_router(bm.router)
    app.dependency_overrides[bm.require_paid] = lambda: {"id": "m1"}
    try:
        yield TestClient(app), no_signal, bm, bc
    finally:
        bc.reset()


def _signal_after(signalled: list, s: float) -> threading.Timer:
    t = threading.Timer(s, lambda: signalled.append(time.monotonic()))
    t.start()
    return t


@pytest.mark.parametrize("path", ["/api/breadth-monitor/custom/internal/drill-queue?wait=25",
                                  "/api/breadth-monitor/custom/internal/queue?wait=25"])
def test_the_runners_held_read_answers_nothing_yet_at_the_signal(breadth_routes, path):
    c, signalled, _bm, _bc = breadth_routes
    t = _signal_after(signalled, 0.5)
    try:
        started = time.perf_counter()
        r = c.get(path, headers={"Authorization": "Bearer s3cret"})
        elapsed = time.perf_counter() - started
    finally:
        t.join()
    assert r.status_code == 200 and r.json()["ok"] is True
    body = r.json()
    assert body.get("requests", body.get("rules")) == []
    assert 0.4 <= elapsed < 3.0, f"answered after {elapsed:.2f}s (the wait asked for 25 s)"


def test_the_runners_held_read_still_waits_without_a_signal(breadth_routes):
    """The control: with no signal the same read waits its `wait` out (so the rail above can tell the two apart)."""
    c, _signalled, _bm, _bc = breadth_routes
    started = time.perf_counter()
    r = c.get("/api/breadth-monitor/custom/internal/drill-queue?wait=2", headers={"Authorization": "Bearer s3cret"})
    assert r.status_code == 200 and time.perf_counter() - started >= 1.9


def test_a_members_older_day_drill_stops_waiting_at_the_signal(breadth_routes, monkeypatch):
    from tests.test_breadth_custom import AT_HIGH
    c, signalled, bm, bc = breadth_routes
    monkeypatch.setattr(bm, "DRILL_WAIT_S", 20.0)
    m = bc.save_metric("m1", "At high", bc.validate(AT_HIGH))
    t = _signal_after(signalled, 0.5)
    try:
        started = time.perf_counter()
        r = c.get(f"/api/breadth-monitor/custom/{m['id']}/drill/2025-03-03")
        elapsed = time.perf_counter() - started
    finally:
        t.join()
    assert r.status_code == 503, "the honest 'still being worked out' answer"
    assert 0.4 <= elapsed < 3.0, f"answered after {elapsed:.2f}s (DRILL_WAIT_S is 20)"


# ── 2. web-front holds a READ whose connection broke before any answer ──────────────────────────────────────

class _BreaksFirst:
    """A raw upstream: the first `breaks` connections read the request and close without an answer (`reset` = an RST,
    as at a container's exit; else a clean close, as on a kept-alive connection closed by a draining server); every
    later one answers 200."""

    def __init__(self, breaks: int = 1, reset: bool = False):
        self.breaks, self.reset = breaks, reset
        self.seen: list[bytes] = []
        self.srv = _listening()
        self.port = self.srv.getsockname()[1]
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)

    def _loop(self):
        self.srv.settimeout(0.2)
        while not self.stop.is_set():
            try:
                c, _ = self.srv.accept()
            except OSError:
                continue
            try:
                c.settimeout(2)
                data = c.recv(65536)
                if not data:
                    continue
                self.seen.append(data)
                if len(self.seen) <= self.breaks:
                    if self.reset:
                        import struct
                        c.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                    continue
                c.sendall(b"HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: 2\r\n"
                          b"connection: close\r\n\r\nok")
            except OSError:
                pass
            finally:
                c.close()

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *exc):
        self.stop.set()
        self.thread.join(3)
        self.srv.close()


class _Front:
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
        return f"http://127.0.0.1:{self.port}"

    def __exit__(self, *exc):
        self.server.should_exit = True
        self.thread.join(timeout=15)


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


@pytest.fixture(scope="module")
def dist(tmp_path_factory):
    d = tmp_path_factory.mktemp("dist")
    (d / "index.html").write_text("<!doctype html><title>t</title>")
    (d / "assets").mkdir()
    return d


@pytest.fixture()
def http():
    with httpx.Client(timeout=30, trust_env=False, headers={}) as c:
        yield c


def _get_through_front(dist, http, upstream: _BreaksFirst, path: str = "/api/uct20/book"):
    with upstream, _Front(front_app.create_app(dist=str(dist), upstream=f"127.0.0.1:{upstream.port}")) as url:
        started = time.perf_counter()
        r = http.get(url + path)
        return r, time.perf_counter() - started


@pytest.mark.parametrize("reset", [False, True], ids=["closed", "reset"])
def test_a_read_whose_connection_broke_is_held_and_gets_webs_answer(dist, http, monkeypatch, reset):
    monkeypatch.setenv(front_app.HOLD_ENV, "20")
    monkeypatch.delenv(front_app.BROKEN_READS_ENV, raising=False)
    up = _BreaksFirst(breaks=2, reset=reset)
    r, elapsed = _get_through_front(dist, http, up)
    assert r.status_code == 200 and r.text == "ok", (r.status_code, r.headers)
    assert "x-uct-front-held" in r.headers
    assert len(up.seen) == 3, "sent again after each broken connection, and answered once"
    assert elapsed < 10


def test_the_broken_read_knob_off_is_the_old_fast_502(dist, http, monkeypatch):
    monkeypatch.setenv(front_app.HOLD_ENV, "20")
    monkeypatch.setenv(front_app.BROKEN_READS_ENV, "0")
    up = _BreaksFirst(breaks=1)
    r, elapsed = _get_through_front(dist, http, up)
    assert r.status_code == 502 and r.headers.get("x-uct-front") == "upstream-error"
    assert len(up.seen) == 1 and elapsed < 5


def test_no_budget_no_hold_for_a_broken_read_either(dist, http, monkeypatch):
    monkeypatch.delenv(front_app.HOLD_ENV, raising=False)
    monkeypatch.delenv(front_app.BROKEN_READS_ENV, raising=False)
    up = _BreaksFirst(breaks=1)
    r, _ = _get_through_front(dist, http, up)
    assert r.status_code == 502 and len(up.seen) == 1


@pytest.mark.parametrize("path", ["/api/health", "/api/live-prices", "/api/bars/NVDA"])
def test_an_exempt_path_whose_connection_broke_fails_fast(dist, http, monkeypatch, path):
    monkeypatch.setenv(front_app.HOLD_ENV, "20")
    monkeypatch.delenv(front_app.BROKEN_READS_ENV, raising=False)
    up = _BreaksFirst(breaks=1)
    r, elapsed = _get_through_front(dist, http, up, path)
    assert r.status_code == 502 and len(up.seen) == 1 and elapsed < 5


def test_a_broken_read_gives_up_at_the_budget(dist, http, monkeypatch):
    monkeypatch.setenv(front_app.HOLD_ENV, "1.5")
    monkeypatch.delenv(front_app.BROKEN_READS_ENV, raising=False)
    up = _BreaksFirst(breaks=10_000)
    r, elapsed = _get_through_front(dist, http, up)
    assert r.status_code == 502 and r.headers.get("x-uct-front") == "upstream-error"
    assert 1.4 <= elapsed < 5, f"took {elapsed:.1f}s"
    assert len(up.seen) >= 2


def test_a_write_whose_connection_broke_is_still_sent_once(dist, http, monkeypatch):
    monkeypatch.setenv(front_app.HOLD_ENV, "20")
    monkeypatch.delenv(front_app.BROKEN_READS_ENV, raising=False)
    up = _BreaksFirst(breaks=1)
    with up, _Front(front_app.create_app(dist=str(dist), upstream=f"127.0.0.1:{up.port}")) as url:
        r = http.post(url + "/api/j2/notes", content=b'{"n":1}', headers={"Content-Type": "application/json"})
    assert r.status_code == 502 and len(up.seen) == 1

"""A read web-front holds for `web` gives up before a DRAINING front-door replica is cut off (Lane V, 2026-12-22).

uvicorn cancels whatever is still running `--timeout-graceful-shutdown` after the stop signal. A read held for `web`
was cancelled there and answered a bare 500 with no `X-Front-Gap` (09:50:28.7Z SIGTERM -> 09:50:58 "Cancel 3 running
task(s), timeout graceful shutdown exceeded"; a member read got a 500 after 30 s). Now a held read stops holding in
time to answer the ordinary 502 + `X-Front-Gap`, which the page retries against the replica that stays.

Mutation proof (each goes RED here):
    1. `_held_until` returns hold_until unchanged    -> both draining tests (they hold the full 60 s budget)
    2. the lifespan stops calling watch_drain_signals -> test_the_lifespan_watches_the_stop_signal
    3. FRONT_GRACEFUL_SHUTDOWN_S != the start command -> test_the_drain_deadline_is_the_start_commands
"""
from __future__ import annotations

import ast
import inspect
import json
import pathlib
import shlex
import signal
import socket
import threading
import time

import httpx
import pytest
import uvicorn

from api import front_app

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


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


class _AlwaysBreaks:
    """Reads each request and closes without an answer: a read whose connection broke, forever."""

    def __init__(self):
        self.srv = socket.socket()
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen(64)
        self.port = self.srv.getsockname()[1]
        self.seen = 0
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
                if c.recv(65536):
                    self.seen += 1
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


@pytest.fixture()
def dist(tmp_path):
    (tmp_path / "index.html").write_text("<!doctype html><title>t</title>")
    (tmp_path / "assets").mkdir()
    return tmp_path


@pytest.fixture(autouse=True)
def not_draining(monkeypatch):
    monkeypatch.setattr(front_app, "_drain", {})
    monkeypatch.setenv(front_app.HOLD_ENV, "60")
    monkeypatch.delenv(front_app.BROKEN_READS_ENV, raising=False)
    yield


def _drain_limit_in(seconds: float) -> None:
    """As if the stop signal arrived so long ago that holding must end `seconds` from now."""
    front_app.begin_drain(time.perf_counter() + seconds
                          - (front_app.FRONT_GRACEFUL_SHUTDOWN_S - front_app.DRAIN_GIVE_UP_MARGIN_S))


def _get(url: str):
    started = time.perf_counter()
    with httpx.Client(timeout=20, trust_env=False) as c:
        r = c.get(url + "/api/uct20/book")
    return r, time.perf_counter() - started


def test_a_held_read_on_a_draining_replica_answers_the_gap_502_in_time(dist):
    dead = _free_port()                       # nothing listens: every connect is refused, as while web restarts
    with _Front(front_app.create_app(dist=str(dist), upstream=f"127.0.0.1:{dead}")) as url:
        _drain_limit_in(1.0)
        r, elapsed = _get(url)
    assert r.status_code == 502 and r.headers.get("x-front-gap") == "1", (r.status_code, dict(r.headers))
    assert r.headers.get("retry-after") == "2" and "x-uct-front-held" in r.headers
    assert 0.5 <= elapsed < 5, f"answered after {elapsed:.2f}s; the hold budget is 60 s, the drain cut-off 1 s"


def test_a_broken_read_on_a_draining_replica_stops_holding_in_time(dist):
    with _AlwaysBreaks() as up, _Front(front_app.create_app(dist=str(dist), upstream=f"127.0.0.1:{up.port}")) as url:
        _drain_limit_in(1.0)
        r, elapsed = _get(url)
    assert r.status_code == 502, (r.status_code, dict(r.headers))
    assert up.seen >= 2, "it was held (tried again) before the cut-off"
    assert elapsed < 5, f"answered after {elapsed:.2f}s; the hold budget is 60 s, the drain cut-off 1 s"


def test_without_a_stop_signal_the_hold_runs_its_budget(dist, monkeypatch):
    """The control: the drain cap must not shorten an ordinary hold."""
    monkeypatch.setenv(front_app.HOLD_ENV, "2")
    dead = _free_port()
    with _Front(front_app.create_app(dist=str(dist), upstream=f"127.0.0.1:{dead}")) as url:
        r, elapsed = _get(url)
    assert r.status_code == 502 and r.headers.get("x-front-gap") == "1"
    assert elapsed >= 1.8, f"gave up after {elapsed:.2f}s with no stop signal and a 2 s budget"


def test_the_drain_deadline_is_the_start_commands():
    cfg = json.loads((ROOT / "front" / "service.json").read_text(encoding="utf-8"))
    argv = shlex.split(shlex.split(cfg["deploy"]["startCommand"])[2])
    graceful = float(argv[argv.index("--timeout-graceful-shutdown") + 1])
    assert front_app.FRONT_GRACEFUL_SHUTDOWN_S == graceful
    # The last connect attempt (after the longest pause) must end before uvicorn cancels it, and Railway's
    # draining window must outlast uvicorn's grace, or the process is killed before it answers.
    assert front_app.DRAIN_GIVE_UP_MARGIN_S > front_app.CONNECT_TIMEOUT_S + front_app.HOLD_RETRY_S[1]
    assert 0 < graceful - front_app.DRAIN_GIVE_UP_MARGIN_S
    assert cfg["deploy"]["drainingSeconds"] >= graceful


def test_the_lifespan_watches_the_stop_signal():
    src = inspect.getsource(front_app.create_app)
    tree = ast.parse(src.replace("\r\n", "\n").lstrip())
    life = next(n for n in ast.walk(tree) if isinstance(n, ast.AsyncFunctionDef) and n.name == "lifespan")
    called = {getattr(c.func, "id", None) for c in ast.walk(life) if isinstance(c, ast.Call)}
    assert "watch_drain_signals" in called


def test_the_stop_signal_is_noted_and_the_servers_handler_still_runs(monkeypatch):
    if threading.current_thread() is not threading.main_thread():
        pytest.skip("signal handlers are set on the main thread only")
    seen = []
    prev = signal.getsignal(signal.SIGINT)
    monkeypatch.setattr(front_app, "_wrapped_drain_signals", {})
    signal.signal(signal.SIGINT, lambda s, f: seen.append(s))
    try:
        front_app.watch_drain_signals()
        assert front_app.drain_hold_limit() is None
        signal.getsignal(signal.SIGINT)(signal.SIGINT, None)
        assert seen == [signal.SIGINT], "uvicorn's own handler must still run"
        assert front_app.drain_hold_limit() is not None
    finally:
        signal.signal(signal.SIGINT, prev)

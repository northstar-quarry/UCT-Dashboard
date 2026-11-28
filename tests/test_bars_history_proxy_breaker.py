"""The deep-history proxy's circuit breaker (/api/bars-history -> the worker origin), 2026-11-28.

With a hung worker every request held a web connection for up to httpx's 15 s read on the one shared AsyncClient
(100-connection pool) before falling back to the shallow store; at 500 members' retries (~17 req/s) the pool saturates.
After `HISTORY_PROXY_BREAKER_FAILS` consecutive proxy failures (a raise, a timeout, a worker 5xx) the proxy is SKIPPED
for `HISTORY_PROXY_BREAKER_SECONDS`: requests answer the shallow store at once, still `partial` (no-store, marked).
Then ONE request probes (half-open): success closes the breaker, failure re-opens it at once. A probe ended by a
BaseException (a client disconnect cancels it) still releases the probe. Synthetic store and a fake worker.
"""
from __future__ import annotations

import asyncio
import time
from contextlib import contextmanager
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient

from api.routers import bars as bars_mod
from api.routers.bars import router
from api.services import bars_fetch
from tests.authclients import sign_in_bars_caller

BARS = [{"t": "2020-01-02", "o": 1, "h": 2, "l": 0.5, "c": 1.5, "v": 10},
        {"t": "2020-01-03", "o": 1, "h": 2, "l": 0.5, "c": 1.6, "v": 10}]


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    sign_in_bars_caller(monkeypatch)
    monkeypatch.setenv("BARS_HISTORY_PROXY_ENABLED", "1")
    monkeypatch.setenv("BARS_HISTORY_ORIGIN_URL", "http://worker.internal:8080")
    _reset = getattr(bars_mod, "_history_breaker_reset_for_tests", lambda: None)   # absent before the breaker landed
    _reset()
    yield
    _reset()


@contextmanager
def _web_store():
    with patch.object(bars_fetch._sqlite, "get_bars", return_value=[("row",)]), \
         patch("api.routers.bars._fmt_sqlite_bars", return_value=list(BARS)):
        yield


class _Worker:
    """A fake worker origin: `fail` raises (a timeout), `status` answers that status, else a deep answer; `hang` s first."""

    def __init__(self, fail=True, hang=0.0, status=200):
        self.fail, self.hang, self.status, self.calls = fail, hang, status, 0

    async def __call__(self, ticker, tf, bars, v, d, origin):
        self.calls += 1
        if self.hang:
            await asyncio.sleep(self.hang)
        if self.fail:
            raise TimeoutError("worker read timed out")
        return JSONResponse(status_code=self.status,
                            content={"ticker": ticker, "tf": tf, "bars": BARS, "sealed": True, "deep": True},
                            headers={"Cache-Control": "public, max-age=31536000, immutable"})


def _ask(client):
    return client.get("/api/bars-history/AAPL?tf=D&d=2020-01-03")


def _client():
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


def _assert_partial(r):
    assert r.status_code == 200
    assert r.headers.get("x-bars-history") == "partial" and r.headers.get("cache-control") == "no-store"
    assert r.json().get("partial") is True


def _open(client, worker):
    """Two consecutive failures: the breaker opens."""
    for _ in range(2):
        _assert_partial(_ask(client))
    assert worker.calls == 2


def test_after_consecutive_failures_the_proxy_is_skipped_and_the_shallow_store_answers_at_once(monkeypatch):
    worker = _Worker(fail=True)
    monkeypatch.setattr(bars_mod, "_proxy_bars_history_to_worker", worker)
    c = _client()
    with _web_store():
        _open(c, worker)
        worker.hang = 5.0                                       # were it asked again, it would hold the request
        t0 = time.monotonic()
        for _ in range(3):
            _assert_partial(_ask(c))
        took = time.monotonic() - t0
    assert worker.calls == 2, f"the worker was asked {worker.calls} times while the breaker was open"
    assert took < 3.0, f"3 requests took {took:.2f} s with the breaker open"


def test_one_failure_alone_does_not_open_the_breaker(monkeypatch):
    # (review of #3067) one 15 s outlier must not shallow every member for the whole window
    worker = _Worker(fail=True)
    monkeypatch.setattr(bars_mod, "_proxy_bars_history_to_worker", worker)
    c = _client()
    with _web_store():
        _assert_partial(_ask(c))
        worker.fail = False
        assert _ask(c).json().get("deep") is True
        worker.fail = True
        _assert_partial(_ask(c))                                # the success reset the count: one failure again
        worker.fail = False
        assert _ask(c).json().get("deep") is True
    assert worker.calls == 4


def test_a_worker_5xx_counts_as_a_failure_and_answers_the_shallow_store(monkeypatch):
    worker = _Worker(fail=False, status=503)
    monkeypatch.setattr(bars_mod, "_proxy_bars_history_to_worker", worker)
    c = _client()
    with _web_store():
        _open(c, worker)                                        # two 503s: partial answers, and the breaker opens
        _assert_partial(_ask(c))
    assert worker.calls == 2


def test_after_the_window_one_probe_that_succeeds_closes_the_breaker(monkeypatch):
    monkeypatch.setattr(bars_mod, "HISTORY_PROXY_BREAKER_SECONDS", 0.2)
    worker = _Worker(fail=True)
    monkeypatch.setattr(bars_mod, "_proxy_bars_history_to_worker", worker)
    c = _client()
    with _web_store():
        _open(c, worker)
        time.sleep(0.3)
        worker.fail = False
        r = _ask(c)                                             # the probe
        assert r.json().get("deep") is True and "immutable" in r.headers.get("cache-control", "")
        assert _ask(c).json().get("deep") is True              # closed: proxied again
    assert worker.calls == 4


def test_a_failed_probe_re_opens_the_breaker_at_once(monkeypatch):
    monkeypatch.setattr(bars_mod, "HISTORY_PROXY_BREAKER_SECONDS", 0.2)
    worker = _Worker(fail=True)
    monkeypatch.setattr(bars_mod, "_proxy_bars_history_to_worker", worker)
    c = _client()
    with _web_store():
        _open(c, worker)
        time.sleep(0.3)
        _assert_partial(_ask(c))                                # the probe fails: ONE failure re-opens it
        _assert_partial(_ask(c))                                # open again: not asked
    assert worker.calls == 3


def test_half_open_lets_exactly_one_probe_through(monkeypatch):
    monkeypatch.setattr(bars_mod, "HISTORY_PROXY_BREAKER_SECONDS", 0.1)
    for _ in range(bars_mod.HISTORY_PROXY_BREAKER_FAILS):
        bars_mod._history_proxy_failed()
    assert bars_mod._history_proxy_allowed() is False          # inside the window
    time.sleep(0.15)
    assert bars_mod._history_proxy_allowed() is True           # the one probe
    assert bars_mod._history_proxy_allowed() is False          # every other request while it is out
    bars_mod._history_proxy_succeeded()
    assert bars_mod._history_proxy_allowed() is True and bars_mod._history_proxy_allowed() is True


def test_a_cancelled_probe_never_wedges_the_breaker(monkeypatch):
    # (review of #3067, H1) a client disconnect cancels the probe mid-await (a BaseException): the probe is released and
    # counted as a failure, so after the next window a new probe is allowed (it was refused forever)
    monkeypatch.setattr(bars_mod, "HISTORY_PROXY_BREAKER_SECONDS", 0.1)
    for _ in range(bars_mod.HISTORY_PROXY_BREAKER_FAILS):
        bars_mod._history_proxy_failed()
    time.sleep(0.15)
    hung = asyncio.Event()

    async def worker(*a, **k):
        await hung.wait()                                       # a hung worker: never answers

    monkeypatch.setattr(bars_mod, "_proxy_bars_history_to_worker", worker)

    async def run():
        task = asyncio.ensure_future(bars_mod._history_via_proxy("AAPL", "D", 100, "", "", "http://w"))
        await asyncio.sleep(0.05)                               # the probe is claimed and waiting
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    asyncio.run(run())
    assert bars_mod._history_breaker["probing"] is False, "a cancelled probe left the breaker wedged"
    time.sleep(0.15)
    assert bars_mod._history_proxy_allowed() is True, "no probe allowed after a cancelled one"


def test_control_a_healthy_worker_is_always_proxied(monkeypatch):
    worker = _Worker(fail=False)
    monkeypatch.setattr(bars_mod, "_proxy_bars_history_to_worker", worker)
    c = _client()
    with _web_store():
        for _ in range(3):
            assert _ask(c).json().get("deep") is True
    assert worker.calls == 3

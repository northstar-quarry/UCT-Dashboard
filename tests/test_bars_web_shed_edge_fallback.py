"""Web sheds an edge-fallback /api/bars read it cannot start at once (2026-12-22 production incident).

16:45-16:54Z: a bars-api restart sent the edge's fallback / hedge / breaker reads (`x-bars-edge-fallback: 1`) to web,
which queued each one for an interactive-lane token without bound (answers at 11-48 s), loop lag reached 6-8 s and
uvicorn killed 3 of 4 workers. Now a marked read whose lane has no free thread is answered at once: 503,
Retry-After 2, `X-Bars-Shed: web-busy`, no-store, and no serve is started. Every other read is unchanged.
All data synthetic.
"""
import asyncio
import json
import logging
import threading
import time

import pytest
from starlette.responses import JSONResponse

from api.routers import bars


class _Req:
    def __init__(self, headers, gone=False):
        self.headers = headers
        self._gone = gone

    async def is_disconnected(self):
        return self._gone


FALLBACK = {"x-bars-edge-fallback": "1"}


@pytest.fixture(autouse=True)
def _local_only(monkeypatch):
    monkeypatch.delenv("BARS_ORIGIN_URL", raising=False)
    monkeypatch.delenv("BARS_WEB_SHED_EDGE_FALLBACK", raising=False)
    monkeypatch.setattr(bars, "_shed_tally", {"busy": 0, "gone": 0, "since": 0.0})


@pytest.fixture
def served(monkeypatch):
    seen = []

    def _serve(ticker, tf, n=200, since="", to="", warm=0, *a, **k):
        seen.append((ticker, warm, k.get("edge_fallback", False)))
        return JSONResponse({"src": "local", "ticker": ticker})
    monkeypatch.setattr(bars, "serve_bars_http", _serve)
    return seen


def _hold_lane(lane):
    """Take every token of `lane`'s limiter (this event loop's), as N in-flight serves would. Returns a release."""
    lim = bars._bars_limiter(lane)
    owners = [object() for _ in range(int(lim.total_tokens))]
    for o in owners:
        lim.acquire_on_behalf_of_nowait(o)

    def release():
        for o in owners:
            lim.release_on_behalf_of(o)
    return release


async def _get(ticker="NVDA", headers=FALLBACK, warm=0, gone=False):
    return await bars.get_bars(ticker, tf="5", bars=200, since="", to="", warm=warm, session="", pit=0, rth_rows=0,
                               request=_Req(dict(headers), gone=gone))


async def test_a_saturated_lane_sheds_an_edge_fallback_at_once_and_starts_no_work(served):
    release = _hold_lane(False)
    try:
        t0 = time.perf_counter()
        r = await asyncio.wait_for(_get(), timeout=2.0)
        took = time.perf_counter() - t0
    finally:
        release()
    assert r.status_code == 503
    assert r.headers["retry-after"] == "2"
    assert r.headers["x-bars-shed"] == "web-busy"
    assert "no-store" in r.headers["cache-control"]
    body = json.loads(r.body)
    assert body["error"] == "web_busy" and body["bars"] == []
    assert "warming" not in body, "a warming 503 is an answer the chart gives up on; a shed must be retried"
    assert served == [], "a shed read started a serve"
    assert took < 0.25, f"the shed took {took:.3f}s"


async def test_a_free_lane_serves_the_edge_fallback_as_before(served):
    r = await _get()
    assert r.status_code == 200 and json.loads(r.body)["src"] == "local"
    assert served == [("NVDA", 0, True)]


async def test_an_unmarked_read_on_a_saturated_lane_is_never_shed(served):
    """A direct web read (desktop, same-origin dev, an unmarked client) waits for its thread exactly as before."""
    release = _hold_lane(False)
    task = asyncio.ensure_future(_get(headers={}))
    await asyncio.sleep(0.15)
    assert not task.done(), "an unmarked read was answered while the lane was full (shed?)"
    release()
    r = await asyncio.wait_for(task, timeout=5.0)
    assert r.status_code == 200 and json.loads(r.body)["src"] == "local"
    assert served == [("NVDA", 0, False)]


async def test_the_check_is_the_lane_the_read_serves_on(served):
    """A warm fallback reads the warm lane; an interactive fallback is not shed because the WARM lane is full."""
    release = _hold_lane(True)
    try:
        warm = await asyncio.wait_for(_get(warm=1), timeout=2.0)
        live = await asyncio.wait_for(_get(), timeout=2.0)
    finally:
        release()
    assert warm.status_code == 503 and warm.headers["x-bars-shed"] == "web-busy"
    assert live.status_code == 200
    assert served == [("NVDA", 0, True)]


@pytest.mark.parametrize("off", ["0", "false", "FALSE", "off", "Off", " no "])
async def test_the_kill_switch_restores_the_queue(served, monkeypatch, off):
    """Every spelling of "off" the neighbouring switches accept (review of #5988 LOW-4: only "0" worked)."""
    monkeypatch.setenv("BARS_WEB_SHED_EDGE_FALLBACK", off)
    release = _hold_lane(False)
    task = asyncio.ensure_future(_get())
    await asyncio.sleep(0.1)
    assert not task.done()
    release()
    r = await asyncio.wait_for(task, timeout=5.0)
    assert r.status_code == 200 and served == [("NVDA", 0, True)]


async def test_a_fallback_the_edge_already_dropped_is_not_served(served):
    r = await _get(gone=True)
    assert r.status_code == 499 and "no-store" in r.headers["cache-control"]
    assert served == []


async def test_sheds_are_logged_at_most_once_a_minute_with_a_count(served, caplog):
    release = _hold_lane(False)
    try:
        with caplog.at_level(logging.WARNING, logger=bars._bars_log.name):
            for _ in range(5):
                assert (await _get()).status_code == 503
    finally:
        release()
    lines = [r.getMessage() for r in caplog.records if "[bars-shed]" in r.getMessage()]
    assert len(lines) == 1, lines
    assert "web-busy=1" in lines[0] and "interactive lane" in lines[0]
    assert bars._shed_tally["busy"] == 4, "the sheds after the line were not counted for the next one"


async def test_the_shed_happens_before_the_lane_is_queued(served, monkeypatch):
    """No thread hop is even requested for a shed read (the queue is what took 20-48 s on 12-22)."""
    called = []
    real = bars._bars_thread

    async def _spy(lane, fn, *a, **k):
        called.append(getattr(fn, "__name__", fn))
        return await real(lane, fn, *a, **k)
    monkeypatch.setattr(bars, "_bars_thread", _spy)
    release = _hold_lane(False)
    try:
        r = await _get()
    finally:
        release()
    assert r.status_code == 503 and called == []


async def test_through_the_real_route_a_live_fallback_is_served_and_a_saturated_one_shed(served, monkeypatch):
    """The ASGI path: the auth gate runs, the disconnect peek on a LIVE request does not misread it as gone."""
    import httpx
    from fastapi import FastAPI
    from tests.authclients import sign_in_bars_caller
    sign_in_bars_caller(monkeypatch)
    app = FastAPI()
    app.include_router(bars.router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t", timeout=10) as c:
        ok = await c.get("/api/bars/NVDA?tf=5&bars=200", headers=FALLBACK)
        release = _hold_lane(False)
        try:
            shed = await c.get("/api/bars/AMD?tf=5&bars=200", headers=FALLBACK)
        finally:
            release()
    assert ok.status_code == 200 and ok.json()["src"] == "local"
    assert shed.status_code == 503 and shed.headers["x-bars-shed"] == "web-busy"
    assert "no-store" in shed.headers["cache-control"] and shed.headers["retry-after"] == "2"
    assert [s[0] for s in served] == ["NVDA"]


@pytest.mark.parametrize("on", ["", "1", "true", "on", "yes"])
def test_the_shed_is_on_unless_switched_off(monkeypatch, on):
    monkeypatch.setenv("BARS_WEB_SHED_EDGE_FALLBACK", on)
    assert bars._web_shed_enabled() is True


async def test_a_burst_of_fallbacks_gets_exactly_the_free_tokens_and_the_rest_is_shed_at_once(monkeypatch):
    """Review of #5988 MED-2: a check followed by `to_thread.run_sync`'s own acquire is not atomic (anyio checkpoints
    before it acquires), so a burst that reached the check in one loop iteration all passed and the surplus QUEUED.
    Now each read takes its token in the same tick: with k free tokens, exactly k are served, the rest are shed at
    once, nothing ever waits for a token, and every token taken is given back."""
    gate = threading.Event()
    started = []

    def _serve(ticker, *a, **k):
        started.append(ticker)
        gate.wait(5)
        return JSONResponse({"src": "local", "ticker": ticker})
    monkeypatch.setattr(bars, "serve_bars_http", _serve)
    lim = bars._bars_limiter(False)
    free, burst = 3, 12
    owners = [object() for _ in range(int(lim.total_tokens) - free)]
    for o in owners:
        lim.acquire_on_behalf_of_nowait(o)
    try:
        tasks = [asyncio.ensure_future(_get(f"T{i}")) for i in range(burst)]
        await asyncio.sleep(0.3)
        done = [t for t in tasks if t.done()]
        assert len(done) == burst - free, f"{len(done)} answered while {free} serves run (the rest queued?)"
        assert all(t.result().status_code == 503 and t.result().headers["x-bars-shed"] == "web-busy" for t in done)
        assert lim.statistics().tasks_waiting == 0, "a fallback read is waiting for a lane token"
        assert lim.borrowed_tokens == lim.total_tokens
        gate.set()
        results = await asyncio.wait_for(asyncio.gather(*tasks), timeout=5.0)
    finally:
        gate.set()
        for o in owners:
            lim.release_on_behalf_of(o)
        # never leave a read behind on a failure (a queued read would outlive the test and its loop)
        await asyncio.wait(tasks, timeout=10.0)
    codes = sorted(r.status_code for r in results)
    assert codes == [200] * free + [503] * (burst - free)
    assert len(started) == free
    assert lim.borrowed_tokens == 0, "a served fallback read kept its lane token"


async def test_a_served_fallback_gives_its_token_back_even_when_the_serve_raises(monkeypatch):
    def _boom(*a, **k):
        raise RuntimeError("serve failed")
    monkeypatch.setattr(bars, "serve_bars_http", _boom)
    lim = bars._bars_limiter(False)
    with pytest.raises(RuntimeError):
        await _get()
    assert lim.borrowed_tokens == 0

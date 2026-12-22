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


async def test_the_kill_switch_restores_the_queue(served, monkeypatch):
    monkeypatch.setenv("BARS_WEB_SHED_EDGE_FALLBACK", "0")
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

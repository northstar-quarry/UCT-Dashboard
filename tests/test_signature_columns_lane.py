"""The chart's server-column routes run on their own thread lane (2026-12-01): a burst of warm-ahead batches (about
100 a minute for one member with a few lists open) never holds the shared default pool every other sync route and
dependency needs."""
import asyncio
import threading

import anyio
import anyio.to_thread
from starlette.responses import Response

from api.routers import signature as sig
from api.services import route_lanes


def test_a_columns_batch_runs_while_the_default_pool_is_exhausted(monkeypatch):
    monkeypatch.setattr(sig, "server_columns_batch",
                        lambda response, **kw: {"sym": kw["sym"], "ran_on": threading.current_thread().name})
    release = threading.Event()

    async def main():
        lim = anyio.to_thread.current_default_thread_limiter()
        lim.total_tokens = 1
        hog = asyncio.ensure_future(anyio.to_thread.run_sync(release.wait))
        await asyncio.sleep(0.05)
        try:
            with anyio.fail_after(2):
                return await sig.server_columns_batch_route(Response(), sym="NVDA", tf="D", asks="[]", _user={})
        finally:
            release.set()
            await hog
    out = asyncio.run(main())
    assert out["sym"] == "NVDA" and out["ran_on"] != threading.main_thread().name


def test_the_single_column_route_rides_the_same_lane(monkeypatch):
    seen = []
    real = route_lanes.run

    async def spy(lane, fn, *a, **k):
        seen.append(lane)
        return await real(lane, fn, *a, **k)
    monkeypatch.setattr(route_lanes, "run", spy)
    monkeypatch.setattr(sig, "server_columns", lambda response, **kw: {"defId": kw["defId"]})
    out = asyncio.run(sig.server_columns_route(Response(), defId="rs", sym="NVDA", tf="D", inputs="", _user={}))
    assert out == {"defId": "rs"} and seen == ["signature"]
    assert route_lanes.LANES["signature"] <= 16


def test_the_lane_passes_the_response_through(monkeypatch):
    def body(response, **kw):
        response.headers["Server-Timing"] = "rs;desc=cache;dur=1.0"
        return {"ok": True}
    monkeypatch.setattr(sig, "server_columns_batch", body)
    r = Response()
    asyncio.run(sig.server_columns_batch_route(r, sym="NVDA", tf="D", asks="[]", _user={}))
    assert r.headers["Server-Timing"].startswith("rs;")

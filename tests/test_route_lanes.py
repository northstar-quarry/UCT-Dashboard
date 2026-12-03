"""Rails for api/services/route_lanes.py and the per-symbol page reads wired onto it (2026-12-01 load test)."""
import asyncio
import inspect
import threading
import time

import anyio
import anyio.to_thread
import pytest
from starlette.responses import Response

from api.services import route_lanes


def _run(coro):
    return asyncio.run(coro)


def test_concurrent_requests_for_one_key_share_one_run():
    calls = []

    def body(response=None, sym=None):
        calls.append(sym)
        time.sleep(0.2)
        response.headers["Cache-Control"] = "private, max-age=60"
        return {"sym": sym, "rows": [1, 2]}

    async def main():
        resps = [Response() for _ in range(10)]
        outs = await asyncio.gather(*(route_lanes.serve("reference", ("t", "NVDA"), body, response=r, sym="NVDA")
                                      for r in resps))
        return resps, outs

    resps, outs = _run(main())
    assert calls == ["NVDA"]                                       # one run for ten requests
    assert all(o == {"sym": "NVDA", "rows": [1, 2]} for o in outs)
    assert len({id(o) for o in outs}) == 10                        # every request owns its answer
    assert all(r.headers.get("cache-control") == "private, max-age=60" for r in resps)


def test_different_keys_do_not_share():
    calls = []

    def body(response=None, sym=None):
        calls.append(sym)
        return sym

    async def main():
        return await asyncio.gather(*(route_lanes.serve("reference", ("t", s), body, sym=s) for s in "ABC"))

    assert _run(main()) == ["A", "B", "C"] and sorted(calls) == ["A", "B", "C"]


def test_a_disconnecting_first_requester_does_not_cancel_the_shared_run():
    done = threading.Event()

    def body(response=None):
        time.sleep(0.2)
        done.set()
        return "ok"

    async def main():
        first = asyncio.ensure_future(route_lanes.serve("reference", ("cancel",), body))
        await asyncio.sleep(0.05)
        second = asyncio.ensure_future(route_lanes.serve("reference", ("cancel",), body))
        await asyncio.sleep(0.01)
        first.cancel()                                             # the first member closed the tab
        return await second

    assert _run(main()) == "ok" and done.is_set()


def test_a_failure_reaches_every_waiter_and_the_key_is_freed():
    n = []

    def body(response=None):
        n.append(1)
        time.sleep(0.05)
        raise ValueError("vendor down")

    async def main():
        res = await asyncio.gather(*(route_lanes.serve("reference", ("boom",), body) for _ in range(3)),
                                   return_exceptions=True)
        again = await asyncio.gather(route_lanes.serve("reference", ("boom",), body), return_exceptions=True)
        return res, again, route_lanes.inflight()

    res, again, left = _run(main())
    assert all(isinstance(r, ValueError) for r in res) and isinstance(again[0], ValueError)
    assert len(n) == 2 and left == 0                               # one run per burst, then the key is free


def test_a_lane_runs_while_the_shared_default_pool_is_exhausted():
    """THE point of the lanes: the 50-member test had the default pool at 64/64 with 327 waiting."""
    release = threading.Event()

    async def main():
        lim = anyio.to_thread.current_default_thread_limiter()
        lim.total_tokens = 1
        hog = asyncio.ensure_future(anyio.to_thread.run_sync(release.wait))
        await asyncio.sleep(0.05)
        assert lim.borrowed_tokens == 1
        try:
            with anyio.fail_after(2):
                return await route_lanes.run("reference", lambda: "served")
        finally:
            release.set()
            await hog

    assert _run(main()) == "served"


def test_a_lane_bounds_its_own_concurrency(monkeypatch):
    monkeypatch.setitem(route_lanes.LANES, "probe", 2)
    live, peak = [0], [0]
    lock = threading.Lock()

    def body():
        with lock:
            live[0] += 1
            peak[0] = max(peak[0], live[0])
        time.sleep(0.05)
        with lock:
            live[0] -= 1

    async def main():
        await asyncio.gather(*(route_lanes.run("probe", body) for _ in range(8)))

    _run(main())
    assert peak[0] == 2


# ── the wiring: the routes the load test named are served through the lanes ───────────────────────────────────

LANED = {
    "/api/ticker-meta/{ticker}": "reference",
    "/api/ticker-ipo/{ticker}": "reference",
    "/api/chart/markers/{ticker}": "reference",
    "/api/chart-markers/{ticker}": "reference",
    "/api/single-stock-etfs/{symbol}": "reference",
    "/api/research/snapshot/{sym}": "reference",
    "/api/live-prices": "live_prices",
}


@pytest.fixture(scope="module")
def routes():
    from api.routers import earnings, live_prices, research, single_stock_etfs, ticker_meta
    out = {}
    for mod in (earnings, live_prices, research, single_stock_etfs, ticker_meta):
        for r in mod.router.routes:
            if getattr(r, "path", None) in LANED and "GET" in getattr(r, "methods", ()):
                out[r.path] = r.endpoint
    return out


def test_every_laned_route_is_an_async_wrapper_naming_its_lane(routes):
    assert set(routes) == set(LANED)
    for path, ep in routes.items():
        assert inspect.iscoroutinefunction(ep), path
        assert f'"{LANED[path]}"' in inspect.getsource(ep), path


def test_the_sync_bodies_stay_callable_for_server_code():
    from api.routers import earnings, live_prices, research, single_stock_etfs, ticker_meta
    for fn in (ticker_meta.ticker_meta, ticker_meta.ticker_ipo, earnings.chart_markers_endpoint,
               single_stock_etfs.ssetf_lookup, research.research_snapshot, live_prices.get_live_prices):
        assert not inspect.iscoroutinefunction(fn), fn.__name__

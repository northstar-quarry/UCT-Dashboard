"""Per-route thread lanes and per-key single-flight for web's per-symbol page reads.

⭐ WHY (the 500-member load test, 2026-12-01 02:55Z, web leader): at 30-50 members the per-symbol page reads
collapsed (p95 19-27 s) while the caches they read were WARM (ticker_meta 3,638/3,639 rows, chart markers 3,485,
IPO 3,398, research snapshot 3,042 of the 3,639-name universe). The leader's anyio pool sat at 64/64 tokens with 327
tasks waiting, and each route's latency scaled with the number of times it queued in that one pool: ticker-meta /
ticker-ipo / markers (1 hop) 10.8 s, identical to the millisecond, research snapshot (sync `sym_path` + handler)
16.3 s, single-stock-etfs (4 sync hops, a ~1 ms SQLite read) 23.7 s. A cheap read waited behind every slow one.

What this gives a route:
  * `run(lane, fn, ...)`: the sync body runs on the route's OWN CapacityLimiter (one per event loop, like
    api/routers/bars.py's lanes), never the shared default pool, so a burst of these reads cannot hold the tokens
    every other sync route and dependency needs, and they cannot be starved by others.
  * `single_flight(key, factory)`: concurrent requests for the SAME key share one run (a join burst, or members
    on one name, cost one thread and one vendor chain). The run is its own task: a requester that disconnects
    never cancels it for the others. Waiters get a deep copy, never the leader's object.
  * `serve(...)`: both, for a handler written as `fn(..., response=...)` that sets Cache-Control on its response.
    The first request's header is copied to every request that shared the run.

⛔ Per PROCESS, like every in-process guard in web. Nothing here is a correctness guard: a second process only
runs its own copy of a read.
"""
from __future__ import annotations

import asyncio
import copy
import functools
from typing import Any, Awaitable, Callable

#: Lane name -> how many of its bodies run at once in one process. The reference lane holds the per-symbol
#: page reads (most are cache hits: milliseconds); live-prices waits up to 8 s on its own vendor valve, so it
#: gets a lane of its own and never holds a reference read's slot.
LANES: dict[str, int] = {
    "reference": 16,
    "live_prices": 12,
    # The chart's server columns (/api/signature/columns, /columns-batch): warm-ahead batches, some cold computes.
    "signature": 8,
    # /api/ticker-logo's one disk read (api/services/ticker_logos.lookup): a stat and a ~20 KB file. It took the shared
    # pool's tokens 64 at a time on 2026-12-25 16:48Z, so it has a lane of its own; a held hit needs no thread at all.
    "logo": 8,
}

_limiters: dict = {}
_flights: dict = {}


def limiter(lane: str):
    """The lane's CapacityLimiter on the running loop (a limiter belongs to the loop that made it)."""
    import anyio
    loop = asyncio.get_running_loop()
    key = (id(loop), lane)
    lim = _limiters.get(key)
    if lim is None:
        lim = _limiters[key] = anyio.CapacityLimiter(LANES[lane])
    return lim


async def run(lane: str, fn: Callable, *args, **kwargs):
    """`fn(*args, **kwargs)` on a worker thread, holding one of the lane's tokens."""
    import anyio.to_thread
    return await anyio.to_thread.run_sync(functools.partial(fn, *args, **kwargs), limiter=limiter(lane))


async def single_flight(key, factory: Callable[[], Awaitable[Any]]):
    """`await factory()`, shared by every concurrent caller with the same `key` on this loop."""
    loop = asyncio.get_running_loop()
    k = (id(loop), key)
    task = _flights.get(k)
    leader = task is None
    if leader:
        task = asyncio.ensure_future(factory())
        _flights[k] = task

        def _done(t, k=k):
            if _flights.get(k) is t:
                del _flights[k]
        task.add_done_callback(_done)
    result = await asyncio.shield(task)
    return result if leader else copy.deepcopy(result)


async def serve(lane: str, key, fn: Callable, response=None, **kwargs):
    """A sync handler body `fn(response=..., **kwargs)` on `lane`, single-flighted on `key`."""
    from starlette.responses import Response

    async def work():
        own = Response()
        body = await run(lane, fn, response=own, **kwargs)
        return body, own.headers.get("cache-control")

    body, cache_control = await single_flight(key, work)
    if cache_control and response is not None:
        response.headers["Cache-Control"] = cache_control
    return body


class _HandOff:
    """The follower body's answer for "not mine: let the leader answer this one" (a miss, a stale entry, anything
    that would call a vendor or kick a refresh). A singleton that survives the waiters' deep copy."""
    _it = None

    def __new__(cls):
        if cls._it is None:
            cls._it = super().__new__(cls)
        return cls._it

    def __copy__(self):
        return self

    def __deepcopy__(self, memo):
        return self

    def __repr__(self):
        return "HAND_OFF"


HAND_OFF = _HandOff()


async def serve_split(lane: str, key, leader_fn: Callable, follower_fn: Callable, response=None, **kwargs):
    """`serve` with a FOLLOWER body: on a follower process `follower_fn` (a cache-only read: memory, then the shared
    disk / SQLite store, never a vendor, never a refresh kick) answers a hit; it returns `HAND_OFF` for anything
    else, and the answer becomes the hand-off marker `web_follower_proxy.WebRoleMiddleware` replaces with the
    LEADER's answer to the same request. On the leader (and in the single process) `leader_fn` runs, unchanged."""
    from api.services import web_roles
    if not web_roles.is_follower():
        return await serve(lane, key, leader_fn, response=response, **kwargs)
    body = await serve(lane, ("follower",) + tuple(key), follower_fn, response=response, **kwargs)
    if body is HAND_OFF:
        from api.services import web_follower_proxy
        return web_follower_proxy.hand_off_response()
    return body


def inflight() -> int:
    """How many single-flight runs are open in this process (a diagnostic)."""
    return len(_flights)

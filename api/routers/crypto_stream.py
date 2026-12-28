"""`/api/stream/coins`: "this coin's price just changed", pushed (SSE). The why and the how: api/services/crypto_push.py.

    event: hello      data: {"pairs": [...], "live": true}     first frame: the coins this stream watches
    event: status     data: {"live": false}                    the feed fell behind (or is back): use your own clock
    data: ["BTCUSD"]                                           these changed: read them now
    event: heartbeat  data: {}                                 every 15 s of silence

404 while `CRYPTO_BARS_ENABLED` is off or not on for this caller, 400 with no coin named, 503 when this process has
`crypto_push.MAX_LISTENERS` pages: the page keeps its own clock on any of them.
"""
from __future__ import annotations

import asyncio
import json
import time

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse

from api import crypto_bars
from api.bars_auth import require_bars_access
from api.routers.crypto import _armed
from api.services import crypto_push
from api.sse_response import ReleasingStreamingResponse, release_once

router = APIRouter(tags=["crypto"], dependencies=[Depends(_armed)])

HEARTBEAT_S = 15.0
#: The longest one wait: a page that is gone is noticed this soon.
WAIT_S = 5.0


def _event(name: str, obj) -> bytes:
    return f"event: {name}\ndata: {json.dumps(obj, separators=(',', ':'))}\n\n".encode()


@router.get("/api/stream/coins")
async def stream_coins(request: Request, access: dict = Depends(require_bars_access),
                       pairs: str = Query(..., max_length=1000, description="Comma-separated coins (at most 40)")):
    if not crypto_bars.allowed(access):
        raise HTTPException(status_code=404, detail="Not found")
    names = crypto_push.named(pairs)
    if not names:
        return JSONResponse({"error": "No coin named"}, status_code=400)
    page = crypto_push.listen(names)
    if page is None:
        return JSONResponse({"error": "busy"}, status_code=503, headers={"Retry-After": "30"})
    release = release_once(lambda: crypto_push.leave(page))

    async def events():
        try:
            said, last = crypto_push.live(), time.monotonic()
            yield _event("hello", {"pairs": names, "live": said})
            while not await request.is_disconnected():
                try:
                    await asyncio.wait_for(page.event.wait(), WAIT_S)
                except asyncio.TimeoutError:
                    pass
                page.event.clear()
                out = []
                if crypto_push.live() != said:
                    said = not said
                    out.append(_event("status", {"live": said}))
                changed = page.take()
                if changed:
                    out.append(f"data: {json.dumps(changed, separators=(',', ':'))}\n\n".encode())
                now = time.monotonic()
                if not out and now - last >= HEARTBEAT_S:
                    out.append(_event("heartbeat", {}))
                if out:
                    last = now
                    yield b"".join(out)
        finally:
            release()

    return ReleasingStreamingResponse(events(), on_close=release, media_type="text/event-stream", headers={
        "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no"})

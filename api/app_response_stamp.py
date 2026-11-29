"""Stamp every response this app sends: `X-UCT-App: 1` (2026-11-29).

A 502 / 503 that carries the stamp came from the APP (an upstream failure it chose to report: broker_sync, note_sync,
the notebook AI, voice, OI fetches, a "not ready yet" read). An unstamped one came from something in FRONT of the app:
Railway's proxy while the container restarts, the front door when `web` is unreachable, Cloudflare. The deploy
ride-throughs (the SPA's `app/src/lib/deployRetryFetch.js`, the site Worker `edge/site-edge-router`) retry ONLY the
unstamped ones: an app's own 502 is its answer, and replaying it would re-run vendor / AI work and hold every other
read of the page behind it.

Pure ASGI: it adds one header to `http.response.start` and passes every message through untouched, so streams stay
streams. Rail: `tests/test_app_response_stamp.py`.
"""
from __future__ import annotations

STAMP_HEADER = b"x-uct-app"


class AppResponseStamp:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            return await self.app(scope, receive, send)

        async def stamped(message):
            if message.get("type") == "http.response.start":
                headers = [(k, v) for k, v in (message.get("headers") or []) if k.lower() != STAMP_HEADER]
                headers.append((STAMP_HEADER, b"1"))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, stamped)

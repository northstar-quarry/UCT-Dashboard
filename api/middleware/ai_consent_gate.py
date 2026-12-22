"""The AI-consent gate (App Store 5.1.2(i); the rule and the census: api/services/ai_consent.py).

A request whose method + path is in `ai_consent.GUARDED`, from a signed-in member with no yes on file,
is answered 428 `{"detail": {"code": "ai_consent_required", ...}}` here, BEFORE the route runs, so no
member content reaches Anthropic, OpenAI or Perplexity. Everything else passes through untouched.

⛔ Fails CLOSED: a consent-store error is a "no" (ai_consent.has_consent). A request with no valid session
passes through, so the route answers its own 401/402 exactly as before.
Pure ASGI (not BaseHTTPMiddleware): it never wraps a body, so streaming routes behind it are unaffected.
"""
from __future__ import annotations

import json
from http.cookies import SimpleCookie

from anyio import to_thread

from api.services import ai_consent


def _session_cookie(scope) -> str | None:
    for name, value in scope.get("headers") or ():
        if name == b"cookie":
            try:
                c = SimpleCookie()
                c.load(value.decode("latin-1"))
                m = c.get("uct_session")
                return m.value if m else None
            except Exception:
                return None
    return None


def _member_needs_consent(token: str | None) -> bool:
    if not token:
        return False
    from api.services.auth_service import validate_session
    try:
        user = validate_session(token)
    except Exception:
        user = None
    if not user:
        return False  # not signed in: the route's own auth answers
    return not ai_consent.has_consent(user.get("id"))


class AIConsentGate:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http" and ai_consent.is_guarded(scope.get("method", ""), scope.get("path", "")):
            if await to_thread.run_sync(_member_needs_consent, _session_cookie(scope)):
                body = json.dumps({"detail": ai_consent.required_payload()}).encode("utf-8")
                await send({"type": "http.response.start", "status": 428,
                            "headers": [(b"content-type", b"application/json"),
                                        (b"cache-control", b"no-store"),
                                        (b"content-length", str(len(body)).encode())]})
                await send({"type": "http.response.body", "body": body})
                return
        await self.app(scope, receive, send)

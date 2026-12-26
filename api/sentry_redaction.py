"""Keep credentials that ride in a URL out of Sentry (web's ``before_send``).

⛔ THE GAP THIS CLOSES (found in the Trade Exchange News Checkpoint B review).
``sentry_sdk.init`` in ``api/main.py`` had no ``before_send``. The SDK already
drops sensitive HEADERS (Authorization, Cookie, ...) when ``send_default_pii``
is off, but it copies the full request URL into every event -- so an error
raised while serving ``/api/inbound-alerts/hook/<token>`` (TERM-086, the
TradingView receiver, whose per-member secret IS the path) would have put a
live credential into Sentry, and a transaction sample would carry it in its
spans too.

⭐ NARROW, AND ONE AUTHORITY. The paths are ``logging_redaction.
REDACTED_PATH_PREFIXES`` -- the list the access-log backstop already uses -- so
a new credential-in-path route is redacted in both places by one edit. The
only other thing rewritten is the VALUE of a query parameter whose NAME is
credential-shaped (``token``, ``secret``, ``signature``, ``api_key`` ...).
Nothing else in an event is touched: stack traces, tags, breadcrumb messages
and request metadata all keep reaching Sentry exactly as before.

⛔ WHAT PEOPLE TYPE NEVER RIDES ALONG (Release 6 review, finding 3). The SDK
attaches the request BODY to an error event and to a transaction sample. On
the doors in ``TYPED_BODY_PATHS`` that body is a person's own words (a
Discord /report with their nickname and Discord id, a support report, a
conversation), so there the body is dropped, and the cookies with it, from
both kinds of event. Every other path keeps its body. One constant, kept short.

⛔ NEVER RAISES. If redaction itself fails, the URL-bearing fields are dropped
rather than sent unredacted, and the rest of the event is kept.
"""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit

from api.logging_redaction import PATH_REDACTION, REDACTED_PATH_PREFIXES

SENSITIVE_QUERY_KEYS = frozenset({
    "token", "access_token", "auth", "secret", "signature", "sig", "api_key", "apikey", "key",
})

#: The doors where the request body is what a person typed. A request is on one when its path IS one of
#: these or sits under one ("/api/auth/tickets/<id>/messages"). The paths are the routers' own:
#: api/routers/discord_interactions.py (the Discord /report form) and api/routers/auth.py (reports, support
#: conversations and feedback, and the owner's replies to them).
TYPED_BODY_PATHS = (
    "/api/discord/interactions",
    "/api/auth/reports",
    "/api/auth/tickets",
    "/api/auth/feedback",
    "/api/auth/admin/tickets",
    "/api/auth/admin/feedback",
)

_PATH_RES = tuple(re.compile(re.escape(p) + r"[^\s\"'?#]*") for p in REDACTED_PATH_PREFIXES)
_QUERY_RE = re.compile(r"(?i)([?&](?:%s)=)[^&#\s\"']*" % "|".join(
    sorted((re.escape(k) for k in SENSITIVE_QUERY_KEYS), key=len, reverse=True)))


def redact_text(text: str) -> str:
    for prefix, rx in zip(REDACTED_PATH_PREFIXES, _PATH_RES):
        if prefix in text:
            text = rx.sub(prefix + PATH_REDACTION, text)
    if "=" in text:
        text = _QUERY_RE.sub(r"\1" + PATH_REDACTION, text)
    return text


def _redact_query_string(qs: Any) -> Any:
    if isinstance(qs, str) and qs:
        pairs = parse_qsl(qs, keep_blank_values=True)
        return urlencode([(k, PATH_REDACTION if k.lower() in SENSITIVE_QUERY_KEYS else v)
                          for k, v in pairs])
    return qs


def _walk(obj: Any) -> Any:
    if isinstance(obj, str):
        return redact_text(obj)
    if isinstance(obj, list):
        return [_walk(v) for v in obj]
    if isinstance(obj, dict):
        return {k: _walk(v) for k, v in obj.items()}
    return obj


def _scrub(event: dict[str, Any]) -> dict[str, Any]:
    try:
        req = event.get("request")
        if isinstance(req, dict):
            if "url" in req:
                req["url"] = _walk(req["url"])
            if "query_string" in req:
                req["query_string"] = _redact_query_string(req["query_string"])
            headers = req.get("headers")
            if isinstance(headers, dict):
                for h in list(headers):
                    if h.lower() == "referer":
                        headers[h] = _walk(headers[h])
        for k in ("transaction", "spans", "breadcrumbs", "exception", "message", "logentry"):
            if k in event:
                event[k] = _walk(event[k])
        return event
    except Exception:  # noqa: BLE001 -- fail closed on the URL fields only
        req = event.get("request")
        if isinstance(req, dict):
            req.pop("url", None)
            req.pop("query_string", None)
        event.pop("spans", None)
        event.pop("breadcrumbs", None)
        return event


def _typed_door(event: dict[str, Any]) -> bool:
    """Whether the event belongs to a request on one of TYPED_BODY_PATHS: by the request's address, and when
    the event carries none, by the route's name (the SDK names a transaction by its route)."""
    req = event.get("request")
    url = req.get("url") if isinstance(req, dict) else None
    if isinstance(url, str) and url:
        path = urlsplit(url).path
    else:
        name = event.get("transaction")
        path = name.split("?", 1)[0] if isinstance(name, str) else ""
    return any(path == door or path.startswith(door + "/") for door in TYPED_BODY_PATHS)


def _drop_typed_body(event: dict[str, Any]) -> None:
    """On a typed door the request body and the cookies leave the event. A path that cannot be read counts as
    one: a body we cannot place is dropped rather than sent."""
    req = event.get("request")
    if not isinstance(req, dict):
        return
    try:
        typed = _typed_door(event)
    except Exception:  # noqa: BLE001 -- fail closed on the body
        typed = True
    if typed:
        req.pop("data", None)
        req.pop("cookies", None)


def before_send(event: dict[str, Any], _hint: Any = None) -> dict[str, Any]:
    _drop_typed_body(event)
    return _scrub(event)


def before_send_transaction(event: dict[str, Any], _hint: Any = None) -> dict[str, Any]:
    _drop_typed_body(event)
    return _scrub(event)

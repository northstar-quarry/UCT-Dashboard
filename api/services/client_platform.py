"""Which client a request came from: a browser, or one of the UCT app shells.

The phone shells append ` UCTApp/<platform>/<semver>` to their WKWebView / Android WebView user agent
(Capacitor `appendUserAgent`); the desktop shell may do the same. Everything else is `browser`.

⛔ THE USER AGENT IS SPOOFABLE. Use this for UX choices, telemetry and defence in depth (e.g. refusing a
checkout the app must never show), NEVER for authorization or to grant anything. Never raises.
"""
from __future__ import annotations

import re
from typing import Any

PLATFORMS = ("ios", "android", "desktop")
_UA_RE = re.compile(r"\bUCTApp/(ios|android|desktop)/(\d{1,4}\.\d{1,4}\.\d{1,4})\b")
_LABELS = {"ios": "UCT iPhone/iPad app", "android": "UCT Android app", "desktop": "UCT desktop app"}


def _parse(user_agent: Any) -> tuple[str, str] | None:
    if not isinstance(user_agent, str) or len(user_agent) > 2048:
        return None
    m = _UA_RE.search(user_agent)
    return (m.group(1), m.group(2)) if m else None


def _ua_of(request: Any) -> str:
    try:
        return request.headers.get("user-agent") or ""
    except Exception:
        return ""


def platform_of_user_agent(user_agent: Any) -> str:
    """'ios' | 'android' | 'desktop' | 'browser'."""
    hit = _parse(user_agent)
    return hit[0] if hit else "browser"


def platform_of(request: Any) -> str:
    """'ios' | 'android' | 'desktop' | 'browser' for a Starlette/FastAPI request (anything with .headers)."""
    return platform_of_user_agent(_ua_of(request))


def is_mobile_app(request: Any) -> bool:
    return platform_of(request) in ("ios", "android")


def app_version_of(request: Any) -> str | None:
    """The shell's semver ('1.0.0'), or None for a browser."""
    hit = _parse(_ua_of(request))
    return hit[1] if hit else None


def label_for_session(user_agent: Any) -> str | None:
    """A human label for Settings -> Active sessions ('UCT iPhone/iPad app 1.0.0'), or None for a browser."""
    hit = _parse(user_agent)
    return f"{_LABELS[hit[0]]} {hit[1]}" if hit else None

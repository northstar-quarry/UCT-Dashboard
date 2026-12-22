"""Forward the web app's client errors to Sentry, from the SERVER, after our own scrub (lane E, 2026-12).

Why server-side and not the Sentry browser SDK:
  * no new third-party script in the page (no CSP change, no new npm dependency, nothing new for the iOS
    privacy manifest / App Store privacy labels to declare as an SDK running in the app);
  * Sentry only ever receives what `api/services/client_errors.py` already stores: the engine's message
    TEMPLATE (never a member's words), frames with digits masked, the route reduced to `/word/:id`, the
    error kind, and the client (browser | desktop | ios | android, from the user agent). Never a member id,
    an email, an IP, a query string or a token: the event is built from the scrubbed row, not the request.
Native crashes of the iOS app are a different source (the Sentry Capacitor SDK in uct-ios, plus Apple's
own crash reports); this module covers the website running inside every client.

DARK. Both must hold for anything to leave the server:
  SENTRY_FORWARD_ENABLED=1     the switch (docs/feature_flags.json)
  SENTRY_DSN_WEB=<dsn>         the Sentry project's DSN (a knob; owner creates the project). Malformed = off.
Optional SENTRY_ENVIRONMENT (default "production").

Bounded and best-effort: one daemon thread, a queue of QUEUE_MAX events (extra dropped), at most
HOURLY_CAP events an hour per process, a 5 s timeout. A Sentry outage costs nothing but the events.
"""
from __future__ import annotations

import json
import logging
import os
import queue
import re
import threading
import time
import urllib.request
import uuid
from typing import Any

logger = logging.getLogger(__name__)

FLAG = "SENTRY_FORWARD_ENABLED"
DSN_KNOB = "SENTRY_DSN_WEB"
QUEUE_MAX = 200
HOURLY_CAP = 600
_DSN = re.compile(r"https://([0-9a-f]{16,64})@([A-Za-z0-9.-]{3,120})/([0-9]{1,20})")

_q: "queue.Queue[dict]" = queue.Queue(maxsize=QUEUE_MAX)
_lock = threading.Lock()
_thread: threading.Thread | None = None
_window = {"start": 0.0, "sent": 0}


def parse_dsn(dsn: str | None) -> tuple[str, str] | None:
    """(envelope URL, public key) for a DSN `https://<key>@<host>/<project>`; None when malformed."""
    m = _DSN.fullmatch((dsn or "").strip())
    if not m:
        return None
    key, host, project = m.groups()
    return f"https://{host}/api/{project}/envelope/", key


def enabled() -> bool:
    on = (os.environ.get(FLAG) or "").strip().lower() in {"1", "true", "yes", "on"}
    return on and parse_dsn(os.environ.get(DSN_KNOB)) is not None


def build_event(row: dict[str, Any], client: str, now: float) -> dict[str, Any]:
    """A Sentry event from ONE scrubbed client_errors row. Only the named fields go out."""
    frames = []
    for line in (row.get("stack") or "").splitlines()[:40]:
        line = line.strip()
        if line:
            frames.append({"function": line[:200]})
    return {
        "event_id": uuid.uuid4().hex,
        "timestamp": now,
        "platform": "javascript",
        "level": "error",
        "environment": (os.environ.get("SENTRY_ENVIRONMENT") or "production")[:40],
        "release": (os.environ.get("RAILWAY_GIT_COMMIT_SHA") or "")[:12] or None,
        "tags": {"client": client, "kind": row.get("kind", ""), "route": row.get("page", "")[:120],
                 "template": row.get("template", "")[:64]},
        "fingerprint": [row.get("kind", ""), row.get("name", ""), row.get("template", "")],
        "exception": {"values": [{
            "type": (row.get("name") or "Error")[:80],
            "value": (row.get("message") or "")[:500],
            "stacktrace": {"frames": list(reversed(frames))} if frames else None,
        }]},
        "request": None,
        "user": None,
    }


def _send(event: dict[str, Any]) -> None:
    parsed = parse_dsn(os.environ.get(DSN_KNOB))
    if not parsed:
        return
    url, key = parsed
    header = json.dumps({"event_id": event["event_id"], "sent_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    payload = json.dumps(event, separators=(",", ":"))
    body = f"{header}\n{json.dumps({'type': 'event', 'length': len(payload.encode())})}\n{payload}\n".encode()
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": f"Sentry sentry_version=7, sentry_key={key}, sentry_client=uct-forward/1",
        "User-Agent": "uct-sentry-forward/1",
    })
    with urllib.request.urlopen(req, timeout=5) as r:
        r.read(64)


def _worker() -> None:
    while True:
        event = _q.get()
        try:
            _send(event)
        except Exception as e:  # noqa: BLE001 -- best effort
            logger.warning("[sentry-forward] send failed: %s", type(e).__name__)


def _room(now: float) -> bool:
    with _lock:
        if now - _window["start"] >= 3600:
            _window["start"], _window["sent"] = now, 0
        if _window["sent"] >= HOURLY_CAP:
            return False
        _window["sent"] += 1
        return True


def forward(rows: list[dict[str, Any]], *, client: str, now: float | None = None) -> int:
    """Queue the scrubbed rows for Sentry. Returns how many were queued. Never raises, never blocks."""
    global _thread
    if not rows or not enabled():
        return 0
    now = time.time() if now is None else now
    n = 0
    try:
        with _lock:
            if _thread is None or not _thread.is_alive():
                _thread = threading.Thread(target=_worker, daemon=True, name="sentry-forward")
                _thread.start()
        for row in rows:
            if not _room(now):
                break
            try:
                _q.put_nowait(build_event(row, client, now))
                n += 1
            except queue.Full:
                break
    except Exception as e:  # noqa: BLE001
        logger.warning("[sentry-forward] queue failed: %s", type(e).__name__)
    return n

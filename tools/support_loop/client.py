# -*- coding: utf-8 -*-
"""The support loop's HTTP client: the ``PUSH_SECRET`` bearer, never a sign-in.

Calls ONLY ``/api/internal/indicator-support/*`` (``api/routers/indicator_support.py``,
``internal_router``): the digest, the open-report list, one report, and a status
PATCH. That door is gated by ``require_push_secret`` the same way every other
``/api/internal/*`` router is, and the local tools of this repo already reach those
routers the same way (``tools/wisdom/archive_import.py``): the secret comes from the
``PUSH_SECRET`` environment variable of the operator's shell.

⛔ The secret is read once, put in one header, and never printed, logged or put in
an exception. Every error message passes through ``redact`` first, which also
strips any echoed Authorization header.

⛔ The bearer goes to ONE host on the internet, ``uctintelligence.com`` over https,
or to this machine (``check_url``). Any other address is refused before a request
is made. A redirect is never followed: urllib would carry the Authorization header
on to wherever the redirect points, which is a second way to the wrong host.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Any, Callable, Optional

DEFAULT_URL = "http://127.0.0.1:8000"
URL_ENV = "UCT_SUPPORT_LOOP_URL"
PREFIX = "/api/internal/indicator-support"
_ID_RE = re.compile(r"[0-9a-f]{32}")
STATUSES = ("new", "triaged", "fixed", "wontfix")


class ClientError(RuntimeError):
    pass


def redact(text: Any, secret: str = "") -> str:
    s = str(text)
    if secret:
        s = s.replace(secret, "[redacted]")
    return re.sub(r"(?i)(authorization:?\s*bearer\s+)\S+", r"\1[redacted]", s)


#: The one host on the internet the bearer may be sent to, and the three names of this machine.
LIVE_HOST = "uctintelligence.com"
LOOPBACK = ("127.0.0.1", "localhost", "[::1]")
NOT_OUR_HOST = ("The credential goes only to https://uctintelligence.com or to this PC "
                "(127.0.0.1, localhost, [::1]). Check the address.")
# scheme, host, port, path: letters, digits, dots and dashes only. No user@, no query, no fragment, no space,
# no backslash, nothing outside ASCII: an address that needs any of those is not one of ours.
_URL_RE = re.compile(r"(https?)://(\[::1\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?((?:/[A-Za-z0-9._~-]+)*)/?")


def check_url(url: str) -> str:
    """⛔ The bearer goes only to ``https://uctintelligence.com`` (that host exactly, on the
    https port) or to this machine (``127.0.0.1``, ``localhost``, ``[::1]``; any port).
    Every other address raises ``ClientError`` before a request is made: another host, a
    look-alike (``uctintelligence.com.attacker.example``), a ``user@host`` form, a host
    spelled with letters from another alphabet, another port, plain ``http`` to the live host.

    The address is read with ONE strict pattern and the answer is REBUILT from what was read, so
    the request can only go where this check looked (two URL parsers that disagree about one
    string are how a credential reaches the wrong host)."""
    m = _URL_RE.fullmatch(url) if isinstance(url, str) else None
    if m:
        scheme, host, port, path = m.group(1), m.group(2).lower(), m.group(3), m.group(4) or ""
        if host == LIVE_HOST and scheme == "https" and port in (None, "443"):
            return f"https://{LIVE_HOST}{path}"
        if host in LOOPBACK and (port is None or 0 < int(port) < 65536):
            return f"{scheme}://{host}{':' + port if port else ''}{path}"
    raise ClientError(NOT_OUR_HOST)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ARG002
        return None  # the 3xx then surfaces as an HTTPError, and the bearer stays where it was sent


def _open_no_redirect(req, timeout=60):
    return urllib.request.build_opener(_NoRedirect).open(req, timeout=timeout)


class SupportLoopClient:
    def __init__(self, base_url: Optional[str] = None, secret: Optional[str] = None,
                 opener: Optional[Callable[..., Any]] = None):
        self.base = check_url((base_url or os.environ.get(URL_ENV) or DEFAULT_URL).rstrip("/"))
        self._secret = (secret if secret is not None else os.environ.get("PUSH_SECRET", "")).strip()
        if not self._secret:
            raise ClientError("PUSH_SECRET is not set in this shell (it is never read from a file "
                              "or a prompt; see docs/pine/support-loop/PHASE-B.md)")
        self._open = opener or _open_no_redirect

    def __repr__(self) -> str:  # never shows the secret
        return f"SupportLoopClient(base={self.base!r})"

    def _call(self, method: str, path: str, body: Optional[dict] = None) -> Any:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(self.base + PREFIX + path, data=data, method=method,
                                     headers={"Authorization": f"Bearer {self._secret}",
                                              "Content-Type": "application/json",
                                              "User-Agent": "uct-support-loop/1"})
        try:
            with self._open(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise ClientError(redact(f"{method} {path}: HTTP {e.code}", self._secret)) from None
        except Exception as e:  # noqa: BLE001
            raise ClientError(redact(f"{method} {path}: {type(e).__name__}: {e}", self._secret)) from None

    def digest(self, refresh: bool = False) -> dict:
        return self._call("GET", "/digest" + ("?refresh=true" if refresh else ""))

    def reports(self) -> list[dict]:
        return self._call("GET", "/reports")["reports"]

    def report(self, report_id: str) -> dict:
        if not _ID_RE.fullmatch(report_id or ""):
            raise ClientError("not a report id")
        return self._call("GET", f"/reports/{report_id}")

    def set_status(self, report_id: str, status: str) -> dict:
        if not _ID_RE.fullmatch(report_id or "") or status not in STATUSES:
            raise ClientError("bad report id or status")
        return self._call("PATCH", f"/reports/{report_id}", {"status": status})

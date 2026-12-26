# -*- coding: utf-8 -*-
"""The fix desk's HTTP client: the PUSH_SECRET bearer to the hand-off door, and nothing else.

Calls ONLY /api/internal/support-handoff/* (api/routers/support_handoff.py, internal_router): the list, one
brief, and the three moves (picked, fixed, live); and /api/internal/whats-new/drafts (api/routers/whats_new.py,
internal_router): a session's draft lines for the weekly What's new. Nothing behind that door publishes, and
_call refuses every other path of the site. check_url and redact are the support loop's own
(tools/support_loop/client.py), imported and never copied: the bearer goes only to https://uctintelligence.com
or to this machine, and any other --url is refused before a request is made.

The secret is read once, put in one header, and never printed, logged or put in an exception. Every sentence a
DeskError carries has passed through redact, and redact runs BEFORE a long text is cut (a cut through the middle
of the credential would leave a piece of it that redact no longer recognises). A redirect is never followed:
urllib would carry the Authorization header on to wherever the redirect points.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Any, Callable, Optional

from tools.support_loop.client import ClientError, check_url, redact

PREFIX = "/api/internal/support-handoff"
NEWS_PREFIX = "/api/internal/whats-new"         # the drafts door of the weekly What's new (news.py)
#: The two doors this credential is used at. _call builds no address outside them.
_DOORS = (PREFIX, NEWS_PREFIX)
NOT_A_DOOR = "That is not one of the fix desk's doors."
NO_CREDENTIAL = "PUSH_SECRET is not set in this shell. Ask the owner."
NOT_A_NUMBER = "That is not a report number. Write it like R-1042."
NOT_A_LINE = 'That is not a line\'s id. Copy it from "news list".'
REFUSED_CREDENTIAL = "The server refused the credential. Ask the owner to check PUSH_SECRET."
UNREADABLE = "The server's answer could not be read."
LIST_STATES = ("queued", "picked", "merged", "live", "open")
HOW = ("served", "by_hand")
#: The door's own short sentences ("No such brief", "Not open for a fix") are passed on for these statuses.
_SAYS_WHY = (400, 404, 409, 503)
_SENTENCE_MAX = 160
_REF_RE = re.compile(r"(?:[Rr]-?)?([1-9][0-9]{0,14})")
_LINE_RE = re.compile(r"[0-9A-Za-z][0-9A-Za-z-]{0,63}")


class DeskError(ClientError):
    """A call that did not work. status is the HTTP status, or None when no answer came. str() is one plain
    sentence, with the credential already taken out."""

    def __init__(self, sentence: str, status: Optional[int] = None):
        super().__init__(sentence)
        self.status = status


def number_of(ref: Any) -> int:
    """1042 from "R-1042", "r1042" or "1042". Anything else is refused: the number goes into a URL and a path."""
    m = _REF_RE.fullmatch(str(ref).strip())
    if not m:
        raise DeskError(NOT_A_NUMBER)
    return int(m.group(1))


def ref_of(no: int) -> str:
    return f"R-{int(no)}"


def line_id(value: Any, sentence: str = NOT_A_LINE) -> str:
    """The id of a What's new line, as "news list" prints it: letters, digits and dashes, at most 64. Anything
    else is refused with sentence: the id goes into a path."""
    if not isinstance(value, str) or not _LINE_RE.fullmatch(value):
        raise DeskError(sentence)
    return value


def host_of(base: str) -> str:
    """The door a checked address names: "uctintelligence.com", "127.0.0.1:8000". It is what a brief folder's
    marker carries, and what the private folder is split by."""
    m = re.fullmatch(r"https?://([^/]+)(?:/.*)?", check_url(str(base).rstrip("/")))
    return m.group(1) if m else ""


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401, ARG002
        return None  # the 3xx then surfaces as an HTTPError, and the bearer stays where it was sent


def _detail(error: urllib.error.HTTPError) -> str:
    """The door's own sentence from a refusal's JSON, or ''. Never the raw body."""
    try:
        body = json.loads(error.read().decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001
        return ""
    detail = body.get("detail") if isinstance(body, dict) else None
    if not isinstance(detail, str):
        return ""
    detail = detail.strip()
    return detail if 0 < len(detail) <= _SENTENCE_MAX and "\n" not in detail else ""


def _why(error: urllib.error.HTTPError) -> str:
    code = error.code
    if code in (401, 403):
        return REFUSED_CREDENTIAL
    if 300 <= code < 400:
        return f"The server answered with a redirect (HTTP {code}). The credential is never sent on. Check --url."
    said = _detail(error) if code in _SAYS_WHY else ""
    if said:
        return said if said.endswith((".", "!", "?")) else said + "."
    if code >= 500:
        return f"The server failed (HTTP {code}). Try again."
    return f"The server did not accept that (HTTP {code})."


class FixDeskClient:
    def __init__(self, base_url: str, secret: Optional[str] = None, opener: Optional[Callable[..., Any]] = None):
        self.base = check_url(str(base_url).rstrip("/"))
        self._secret = (secret if secret is not None else os.environ.get("PUSH_SECRET", "")).strip()
        if not self._secret:
            raise DeskError(NO_CREDENTIAL)
        self._open = opener or urllib.request.build_opener(_NoRedirect).open

    def __repr__(self) -> str:  # never shows the secret
        return f"FixDeskClient(base={self.base!r})"

    def _call(self, method: str, path: str, body: Optional[dict] = None, prefix: str = PREFIX) -> Any:
        if prefix not in _DOORS:
            raise DeskError(NOT_A_DOOR)
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(self.base + prefix + path, data=data, method=method,
                                     headers={"Authorization": f"Bearer {self._secret}",
                                              "Content-Type": "application/json",
                                              "User-Agent": "uct-fix-desk/1"})
        failure = None
        try:
            with self._open(req, timeout=60) as resp:
                raw = resp.read()
        except urllib.error.HTTPError as e:
            failure = DeskError(redact(_why(e), self._secret), e.code)
        except Exception as e:  # noqa: BLE001
            # redact first, cut second: a cut that lands inside the credential would leave a piece of it
            why = redact(str(e), self._secret)[:120]
            failure = DeskError(redact(f"Couldn't reach the server ({type(e).__name__}: {why}).", self._secret))
        if failure is not None:
            # Raised out here, not inside the handler: the original (which may name the header) is not kept on it.
            raise failure
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError:
            raise DeskError(UNREADABLE) from None

    def _object(self, method: str, path: str, body: Optional[dict] = None, prefix: str = PREFIX) -> dict:
        answer = self._call(method, path, body, prefix)
        if not isinstance(answer, dict):
            raise DeskError(UNREADABLE)
        return answer

    def briefs(self, state: str = "open") -> list[dict]:
        """Where each hand-off stands: no words. state is one of LIST_STATES."""
        if state not in LIST_STATES:
            raise DeskError("Unknown state.")
        rows = self._object("GET", f"/briefs?state={state}").get("briefs")
        if not isinstance(rows, list):
            raise DeskError(UNREADABLE)
        return [row for row in rows if isinstance(row, dict)]

    def brief(self, no: int) -> dict:
        return self._object("GET", f"/briefs/{int(no)}")

    def picked(self, no: int) -> dict:
        return self._object("POST", f"/briefs/{int(no)}/picked", {})

    def fixed(self, no: int, pr: int, commit: str) -> dict:
        return self._object("POST", f"/briefs/{int(no)}/fixed", {"pr": int(pr), "commit": commit})

    def live(self, no: int, front_commit: str, server_commit: str, how: str, why: str = "") -> dict:
        if how not in HOW:
            raise DeskError("Unknown way of being live.")
        return self._object("POST", f"/briefs/{int(no)}/live",
                            {"front_commit": front_commit, "server_commit": server_commit, "how": how, "why": why})

    # The weekly What's new: a session's draft lines (news.py). The owner publishes; no call here does.

    def drafts(self) -> dict:
        """The draft weeks and their lines."""
        return self._object("GET", "/drafts", prefix=NEWS_PREFIX)

    def draft(self, body: dict) -> dict:
        """Draft one line: {"grp", "line", "credit", "ref"} and "week" when one is named."""
        return self._object("POST", "/drafts", body, prefix=NEWS_PREFIX)

    def undraft(self, entry_id: str) -> dict:
        """Take back a line a session drafted, while its week is not published."""
        return self._object("DELETE", f"/drafts/{line_id(entry_id)}", prefix=NEWS_PREFIX)

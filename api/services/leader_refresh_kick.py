"""A web FOLLOWER asks the LEADER to refresh something in the background, once per key per window.

⭐ WHY (2026-12-25 16:51Z, the web leader). Sixteen browsers opening /charts asked for research snapshots of dozens of
symbols each: the chart warms the watchlist rows ahead (`app/src/lib/symbolResourceWarm.js`). A follower answered
only a FRESH snapshot (30 min) and handed every other request to the leader, so with most of the 3,639-name universe
past 30 minutes old nearly every one of them landed on the leader. The leader served them stale and queued the
rebuilds itself, but every member request still waited in the leader's queues: 95 a minute, 112 s of it in total,
19 s at worst, with the event loop starved of the interpreter lock for 1.6 s.

So a follower now answers a STALE row itself, at once (stale-while-revalidate, exactly what the leader would answer),
and calls `kick(key, path)`. That sends one background GET of `path` to the leader's loopback port. The leader's own
handler then serves stale and schedules its rebuild, through its own per-key dedup (`bounded_refresh`). Nobody waits
for it: the leader's answer is read and dropped.

Coalescing, so N members and N requests on one symbol cost ONE kick:
  * per process, a key kicked in the last KICK_EVERY_S is not kicked again;
  * one sender thread per process, with a bounded queue (QUEUE_MAX). A full queue drops the kick, because the next
    stale read after the window asks again;
  * on the leader the refresh is deduped per key again (one pending rebuild per symbol).

Only a follower kicks (`web_roles.is_follower()`). On the leader and in the single process the handler schedules its
own refresh, so `kick` is a no-op that returns False there.

⭐ (review of #6486) The kick carries `x-web-handed: 1`. The member's request already spent its route-policy budget
on this follower, and the leader honours the header only on the token-gated loopback port
(`rate_limit_policy._already_charged`), so a kick never takes a second share of the budget and is never refused
with 429 for it. A failed kick is counted by kind (`http_403`, `http_429`, `timeout`, `refused`, `other`) and logged
at most once per LOG_EVERY_S, so a leader that refuses kicks shows up in the logs and in `stats()`, which
`/internal/leader-latency` returns on a follower. Redirects are never followed: urllib would copy the leader token
to wherever a redirect pointed.
"""
from __future__ import annotations

import logging
import os
import queue
import socket
import threading
import time
import urllib.error
import urllib.request

_log = logging.getLogger(__name__)

#: A key kicked within this many seconds is not kicked again by this process. The leader rebuilds well inside it.
KICK_EVERY_S = 120.0
#: Kicks waiting to be sent. Past it a kick is dropped (the next stale read after the window asks again).
QUEUE_MAX = 64
#: Keys remembered; past it the oldest are let go (a forgotten key can only be kicked once more, early).
REMEMBER_MAX = 4096
#: The leader's answer is not waited on by any member, only by this sender thread.
TIMEOUT_S = 15.0

_lock = threading.Lock()
_last: dict = {}
_q: "queue.Queue[str]" = queue.Queue(maxsize=QUEUE_MAX)
_started = [False]
_sent = [0]
_dropped = [0]
#: Failed kicks by kind, and when one was last logged.
_failed: dict = {}
_last_log = [0.0]
#: A failed kick is logged at most once per this many seconds (with the counts so far).
LOG_EVERY_S = 60.0


def kick(key, path: str, *, now: float | None = None) -> bool:
    """Queue one background GET of `path` (a path on this app, e.g. "/api/research/snapshot/NVDA") to the leader,
    unless `key` was kicked within KICK_EVERY_S. True if queued. Never raises, never blocks."""
    try:
        from api.services import web_roles
        if not web_roles.is_follower():
            return False
        t = time.monotonic() if now is None else now
        with _lock:
            last = _last.get(key)
            if last is not None and t - last < KICK_EVERY_S:
                return False
            _last[key] = t
            if len(_last) > REMEMBER_MAX:
                for k in sorted(_last, key=_last.get)[: len(_last) - REMEMBER_MAX]:
                    del _last[k]
            if not _started[0]:
                _started[0] = True
                threading.Thread(target=_sender, name="leader-refresh-kick", daemon=True).start()
        try:
            _q.put_nowait(path)
        except queue.Full:
            with _lock:
                _dropped[0] += 1
                _last.pop(key, None)       # not sent: the next stale read may ask again
            return False
        return True
    except Exception:  # noqa: BLE001 - a kick must never break the read that asked for it
        return False


def _sender() -> None:
    while True:
        path = _q.get()
        try:
            send(path)
        except Exception as e:  # noqa: BLE001
            note_failure(e)


def failure_kind(e: BaseException) -> str:
    """`http_<status>`, `timeout`, `refused` or `other`: what a failed kick is counted as."""
    if isinstance(e, urllib.error.HTTPError):
        return "http_%d" % e.code
    reason = getattr(e, "reason", e)
    if isinstance(e, (socket.timeout, TimeoutError)) or isinstance(reason, (socket.timeout, TimeoutError)):
        return "timeout"
    if isinstance(reason, ConnectionRefusedError) or isinstance(e, ConnectionRefusedError):
        return "refused"
    return "other"


def note_failure(e: BaseException, *, now: float | None = None) -> str:
    """Count a failed kick by kind; log the counts at most once per LOG_EVERY_S. Returns the kind."""
    kind = failure_kind(e)
    t = time.monotonic() if now is None else now
    with _lock:
        _failed[kind] = _failed.get(kind, 0) + 1
        due = t - _last_log[0] >= LOG_EVERY_S or _last_log[0] == 0.0
        if due:
            _last_log[0] = t
        counts = dict(_failed)
    if due:
        _log.warning("[leader-refresh-kick] a kick to the leader failed (%s: %s); failures so far %s",
                     kind, str(e)[:120], counts)
    return kind


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect answer is an error, never followed: urllib copies request headers (the leader token) to the target."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


#: No proxy: the leader is on this container's loopback, and an HTTP(S)_PROXY in the environment must not see it.
#: No redirects (`_NoRedirect`): the token goes to the leader's loopback port and nowhere else.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def send(path: str) -> None:
    """One GET of `path` on the leader's loopback port, with the leader token. The answer is drained and dropped."""
    from api.services import web_follower_proxy, web_roles
    req = urllib.request.Request(
        f"http://127.0.0.1:{web_roles.LEADER_PORT}{path}",
        headers={web_roles.TOKEN_HEADER.decode(): web_roles.leader_token(),
                 # the member's request was already charged on this follower (rate_limit_policy._already_charged)
                 web_follower_proxy.HANDED_HEADER.decode(): "1",
                 "x-web-hop": "follower-refresh-kick-%d" % os.getpid()})
    with _opener.open(req, timeout=TIMEOUT_S) as r:
        r.read()
    with _lock:
        _sent[0] += 1


def stats() -> dict:
    with _lock:
        return {"remembered": len(_last), "queued": _q.qsize(), "sent": _sent[0], "dropped": _dropped[0],
                "failed": dict(_failed)}


def _reset_for_tests() -> None:
    with _lock:
        _last.clear()
        _sent[0] = 0
        _dropped[0] = 0
        _failed.clear()
        _last_log[0] = 0.0
        while True:
            try:
                _q.get_nowait()
            except queue.Empty:
                break

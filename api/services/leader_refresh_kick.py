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
"""
from __future__ import annotations

import logging
import os
import queue
import threading
import time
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
        except Exception:  # noqa: BLE001
            pass


#: No proxy: the leader is on this container's loopback, and an HTTP(S)_PROXY in the environment must not see it.
_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def send(path: str) -> None:
    """One GET of `path` on the leader's loopback port, with the leader token. The answer is drained and dropped."""
    from api.services import web_roles
    req = urllib.request.Request(
        f"http://127.0.0.1:{web_roles.LEADER_PORT}{path}",
        headers={web_roles.TOKEN_HEADER.decode(): web_roles.leader_token(),
                 "x-web-hop": "follower-refresh-kick-%d" % os.getpid()})
    with _opener.open(req, timeout=TIMEOUT_S) as r:
        r.read()
    with _lock:
        _sent[0] += 1


def stats() -> dict:
    with _lock:
        return {"remembered": len(_last), "queued": _q.qsize(), "sent": _sent[0], "dropped": _dropped[0]}


def _reset_for_tests() -> None:
    with _lock:
        _last.clear()
        _sent[0] = 0
        _dropped[0] = 0
        while True:
            try:
                _q.get_nowait()
            except queue.Empty:
                break

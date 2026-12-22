"""web in SEVERAL PROCESSES in one container: one LEADER, the rest FOLLOWERS (web capacity, 2026-11-29).

⭐ WHY. A cold /charts open fires ~40 authed requests inside 200 ms. web ran ONE uvicorn process, so every one of
them queued behind the same GIL as the two big JSON builders and ~110 background loops: tiny answers (5-30 ms of
server time) waited 1-2 s. `WEB_WORKERS=N` runs N processes on the one listening socket (the kernel spreads the
connections), so a burst is answered by several interpreters at once.

⛔ WHAT MUST STAY SINGLE: ALMOST EVERYTHING. The web lifespan (`api/main.py` `lifespan`) starts APScheduler (~270
jobs), the vendor sockets (Massive allows ONE options connection per account), the R2 pull / hot-set push / WAL
checkpoint loops that REPLACE files on the volume, ~30 warmers, the seeds and catch-ups, and the cache snapshot
save at shutdown. Run N times, each would double vendor calls, race file replaces, or overwrite the snapshot with a
cold copy. The request side holds per-process correctness state too (CLAUDE.md "SINGLE-PROCESS assumptions": the
Limiter, the Notebook gates and slot pools, the broker sync locks, ...). So:

  * ELECTION: the first process to take an exclusive lock on `<DATA_DIR>/.web-leader.lock` is the LEADER. It runs
    today's whole lifespan, unchanged, and also serves the same app on a loopback-only port (`LEADER_PORT`).
  * FOLLOWERS run a MINIMAL lifespan (`api/services/web_follower.py`): no scheduler, no loop, no warmer, no vendor
    socket, no shutdown write. They answer ONLY the explicit GET allowlist in `api/services/web_follower_proxy.py`
    (each entry with its reason); every other request is streamed verbatim to the leader's loopback port. FAIL
    CLOSED: a route nobody proved safe is answered by the leader, exactly as the single process answers it.
  * NO PROMOTION. If the leader dies, its lock is released by the kernel and uvicorn's supervisor starts a
    replacement process, which takes the free lock and runs the leader's lifespan (a restart of the background
    work, as a deploy is). Followers never retry the lock, so there is never a second leader.

`WEB_WORKERS` unset, blank, junk or 1 = role "solo": exactly the single process of before. Nothing here runs, no lock
is taken, no header is added. The ONE authority on "several processes" is `multiprocess()` (from `workers()`,
memory-clamped).
"""
from __future__ import annotations

import logging
import os
import socket
import threading
import time
from typing import Optional

_log = logging.getLogger("uvicorn.error")

#: A hard ceiling whatever the env says.
MAX_WORKERS = 8
#: ⛔ MEMORY, NOT vCPU, BOUNDS THE PROCESS COUNT. The leader is the whole of today's web process: ~2.5 GB on
#: 2026-11-29, but web's hourly peaks reached 26-44 GB against the 32 GB limit as late as 2026-11-25
#: (docs/runbooks/capacity-500.md 3.3). So the leader is RESERVED that much, and only what is left is spent on
#: followers, each charged `FOLLOWER_BUDGET_MB` (a follower's own RSS, measured, plus margin). 26 GB covers the 26.4 GB
#: p95; a follower measured 340 MB working set / 1.08 GB committed after import + its lifespan (Windows, 2026-11-29),
#: so 2 GB is ~2-6x margin. In a 32 GB container: 1 + (32768 - 26624) // 2048 = 4 processes at most.
LEADER_RESERVE_MB = int(os.environ.get("WEB_LEADER_RESERVE_MB", "26624") or 26624)
FOLLOWER_BUDGET_MB = int(os.environ.get("WEB_FOLLOWER_BUDGET_MB", "2048") or 2048)
#: The jobs process (api/jobs_main.py), charged only while WEB_JOBS_MOVED moves a task (jobs_split.moved()). Measured
#: 2026-11-30 (Windows, the stage 2 modules): 48 MB working set after its imports, 86 MB peak through one conviction
#: board over a 15,376-row day (the board's rows are the only part that scales: ~1.3 KB a row, so a 200,000-row day
#: is ~270 MB) plus the OIC market scan (streams rows; holds per-underlying sums, a few MB). 1 GB is ~3x the largest
#: day estimated. Its own `[mem] ... role=jobs` line (every 60 s) is the measurement to read once it is on.
JOBS_BUDGET_MB = int(os.environ.get("WEB_JOBS_BUDGET_MB", "1024") or 1024)
#: The leader's loopback-only port: the follower hand-off (the same app, lifespan off).
LEADER_PORT = int(os.environ.get("WEB_LEADER_PORT", "18998") or 18998)

#: ⭐ THE DEPLOY DRAIN (2026-11-30: a member got HTTP 500 on POST /api/auth/login and on sign-out during the 07:02Z
#: swap). Seconds uvicorn lets in-flight requests finish after SIGTERM before it CANCELS them, on every web process
#: (`api/serve_dual.build_config`, the image's plain command line). Was 5: a slow POST (a login's password hash, a
#: sign-out) still running at 5 s was cancelled, and uvicorn answers a cancelled request that had not started its
#: response with a 500. A request cancelled anyway now answers a retryable 503 (`web_follower_proxy.guard_drain`).
#: ⛔ THE BUDGET: Railway SIGKILLs `web` `drainingSeconds` (30, railway.web.json and the stored setting; Railway's own
#: default RAILWAY_DEPLOYMENT_DRAINING_SECONDS is 0) after SIGTERM. The leader's worst case is this grace, the
#: follower hold below (to GRACEFUL_SHUTDOWN_S + DRAIN_MARGIN_S from the signal), LOOPBACK_TAIL_S, the rest of the
#: lifespan shutdown (measured 2.2-4.9 s on 2026-11-30 INCLUDING the old 5 s loopback wait) and serve_dual's thread
#: join (THREAD_JOIN_SECONDS, 3): about 16 + 2 + 3 + 3 = 24 s. Raise this only with drainingSeconds. The long-lived
#: feeds end at the signal (`watch_shutdown_signals`), so a deploy with no slow request finishes its drain well under this.
GRACEFUL_SHUTDOWN_S = 15
#: The leader keeps its hand-off port serving until the followers' own drain is over (they cancel at
#: GRACEFUL_SHUTDOWN_S), plus this margin, so an in-flight hand-off never meets a closed leader.
DRAIN_MARGIN_S = 1.0
#: The loopback server's own grace, once the hold is over: by then every follower has finished or cancelled its
#: requests, so anything still running there has nobody left to answer.
LOOPBACK_TAIL_S = 2
#: The hold ends early once the loopback has had no request in flight for this long (every follower hand-off was
#: already in flight at SIGTERM: a follower's public listener closes then), so a quiet deploy does not wait 16 s.
LOOPBACK_IDLE_SETTLE_S = 0.5

_role = "solo"
_lock_fh = None
_lock_guard = threading.Lock()
_mem_limit_cache: list = []


def _container_memory_bytes() -> Optional[int]:
    if _mem_limit_cache:
        return _mem_limit_cache[0]
    _mem_limit_cache.append(_read_container_memory_bytes())
    return _mem_limit_cache[0]


def _read_container_memory_bytes() -> Optional[int]:
    for p in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        try:
            with open(p) as f:
                raw = f.read().strip()
        except OSError:
            continue
        if raw.isdigit() and int(raw) < (1 << 50):          # "max" / a huge v1 number = no limit
            return int(raw)
    return None


def memory_ceiling() -> int:
    """How many processes the container's memory carries: 1 leader + what is left after its reserve, per follower.
    MAX_WORKERS when no limit is visible (a dev box)."""
    lim = _container_memory_bytes()
    if lim is None:
        return MAX_WORKERS
    if FOLLOWER_BUDGET_MB <= 0:
        return 1
    spare_mb = (lim >> 20) - LEADER_RESERVE_MB - jobs_budget_mb()
    return max(1, min(MAX_WORKERS, 1 + spare_mb // FOLLOWER_BUDGET_MB))


def jobs_budget_mb() -> int:
    """What the jobs process is charged against the container: JOBS_BUDGET_MB while it runs, else 0."""
    from api.services import jobs_split
    return JOBS_BUDGET_MB if jobs_split.moved() else 0


#: ⛔⛔ THE HARD GATE (review of #3344, blocker). Several processes are safe only when ALL of it is in the tree: the
#: follower's minimal lifespan (else N full lifespans: N schedulers, N Massive sockets, N snapshot writers, an
#: outage), the follower allowlist + hand-off, and the shared route-policy limiter (else N times every member's
#: budget). Until the change that lands the last of them sets this True, `WEB_WORKERS` is IGNORED, loudly.
#: True since web capacity 4/4 (the shared route-policy store), the last of the three parts.
MULTIPROCESS_READY = True
MULTIPROCESS_NOT_READY_REASON = ("the follower lifespan, the follower allowlist/hand-off and the shared "
                                 "rate-limit storage are not all in this build")
_warned: list = []


def requested_workers() -> int:
    """`WEB_WORKERS` as set (unset, blank or junk = 1), before the gate and the memory clamp."""
    try:
        return int(str(os.environ.get("WEB_WORKERS", "1")).strip() or 1)
    except ValueError:
        return 1


def workers() -> int:
    """THE authority: `WEB_WORKERS`, 1 unless `MULTIPROCESS_READY`, then clamped to 1..memory_ceiling()."""
    n = requested_workers()
    if n > 1 and not MULTIPROCESS_READY:
        if not _warned:
            _warned.append(n)
            _log.warning("[web-roles] WEB_WORKERS=%d ignored: %s; running the single process", n,
                         MULTIPROCESS_NOT_READY_REASON)
        return 1
    if n > 1:
        # ⛔ Fail CLOSED to one process when the shared route-policy table has no RAM-backed home (review of #3353):
        # several processes without it would give every member N budgets.
        from api.services import shared_rate_store
        if not shared_rate_store.available():
            if not _warned:
                _warned.append(n)
                _log.warning("[web-roles] WEB_WORKERS=%d ignored: %s; running the single process", n,
                             shared_rate_store.NO_SHM_REASON)
            return 1
    return max(1, min(memory_ceiling(), n))


def multiprocess() -> bool:
    return workers() > 1


def role() -> str:
    return _role


def is_follower() -> bool:
    return _role == "follower"


def served_by() -> str:
    """The `X-Web-Served-By` value: which process answered (the rig reads the spread from it)."""
    return "%s-%d" % (_role, os.getpid())


def data_dir() -> str:
    return os.environ.get("DATA_DIR", "/data")


def _lock_path() -> str:
    return os.path.join(data_dir(), ".web-leader.lock")


def _try_lock() -> bool:
    """Take the leader lock without waiting; keep its handle open for the life of the process."""
    global _lock_fh
    with _lock_guard:
        if _lock_fh is not None:
            return True
        os.makedirs(data_dir(), exist_ok=True)
        fh = open(_lock_path(), "a+b")
        try:
            if os.name == "nt":                      # dev boxes / CI on Windows
                import msvcrt
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            fh.close()
            return False
        try:
            fh.seek(0)
            fh.truncate()
            fh.write(str(os.getpid()).encode())
            fh.flush()
        except OSError:
            pass
        _lock_fh = fh
        return True


def elect() -> str:
    """This process's role: "solo" (one process, as before), "leader" or "follower". Called once, first thing in
    the lifespan."""
    global _role
    if not multiprocess():
        _role = "solo"
    else:
        _role = "leader" if _try_lock() else "follower"
        if _role == "leader":
            _clear_maintenance_marker()
    return _role


def _release_for_tests() -> None:
    global _lock_fh, _role
    with _lock_guard:
        if _lock_fh is not None:
            try:
                _lock_fh.close()
            except OSError:
                pass
        _lock_fh = None
    _role = "solo"
    _maint_cache.update(at=-1e9, on=False)


# ── maintenance mode across processes ───────────────────────────────────────────────────────────────────────
#
# ⛔ `api.main._MAINTENANCE_MODE` is a module global set by the admin toggle (a POST, so always on the leader), and
# `MaintenanceMiddleware` reads it per process. A follower answering its allowlisted GET routes itself would serve them
# straight through a maintenance window. So the toggle PUBLISHES the state to a marker file first
# (`publish_maintenance`, refusing the toggle if it cannot), and a follower that sees the marker hands EVERY request to
# the leader, whose own middleware answers the 503 (`web_follower_proxy`). A new leader clears a marker left by the
# one before it: the single process's flag resets to off on a restart, and so does this.

MAINT_CHECK_S = 1.0
_maint_cache: dict = {"at": -1e9, "on": False}


def _maintenance_path() -> str:
    return os.path.join(data_dir(), ".web-maintenance")


def publish_maintenance(enabled: bool) -> None:
    """Tell the other processes (raises OSError if it cannot). A no-op in the single process."""
    if _role == "solo":
        return
    p = _maintenance_path()
    if enabled:
        tmp = "%s.%d.tmp" % (p, os.getpid())
        with open(tmp, "w") as f:
            f.write("1")
        os.replace(tmp, p)
    elif os.path.exists(p):
        os.remove(p)


def _clear_maintenance_marker() -> None:
    try:
        if os.path.exists(_maintenance_path()):
            os.remove(_maintenance_path())
            _log.warning("[web-roles] cleared a maintenance marker left by the previous leader")
    except OSError as e:
        _log.warning("[web-roles] stale maintenance marker NOT cleared (followers hand everything off): %s", e)


def maintenance_on(now: Optional[float] = None) -> bool:
    """The published maintenance state, re-read at most every MAINT_CHECK_S (one stat)."""
    now = time.monotonic() if now is None else now
    if now - _maint_cache["at"] >= MAINT_CHECK_S:
        _maint_cache["on"] = os.path.exists(_maintenance_path())
        _maint_cache["at"] = now
    return _maint_cache["on"]


# ── the hand-off token ──────────────────────────────────────────────────────────────────────────────────────
#
# ⛔ The loopback port is bound to 127.0.0.1 only, and that alone keeps it off the network. The TOKEN is the second
# lock: anything else inside the container that can open 127.0.0.1 (a debugging shell, another service's process)
# cannot speak to the leader's hand-off port without it. The leader writes a fresh random token (0600, atomic
# replace, beside the leader lock) every time it starts the port; followers read it (re-read when the file changes)
# and send it on every hand-off; the leader's gate refuses a request without it (403) and strips the header before
# the app sees it.

TOKEN_HEADER = b"x-web-leader-token"
#: The scope key `LoopbackTokenGate` sets on a request that arrived on the leader's loopback port WITH the current
#: token, i.e. a follower's hand-off and never a member's own connection (members reach only the public socket).
LOOPBACK_SCOPE_KEY = "uct.web_loopback"
_token_cache: dict = {}


def _token_path() -> str:
    return os.path.join(data_dir(), ".web-leader.token")


def write_leader_token() -> str:
    import secrets
    tok = secrets.token_hex(24)
    tmp = "%s.%d.tmp" % (_token_path(), os.getpid())
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(tok)
    os.replace(tmp, _token_path())
    return tok


def leader_token() -> str:
    """The current leader's token ("" when there is none yet). Re-read only when the file changes."""
    p = _token_path()
    try:
        m = os.stat(p).st_mtime_ns
    except OSError:
        return ""
    hit = _token_cache.get(p)
    if hit and hit[0] == m:
        return hit[1]
    try:
        with open(p) as f:
            tok = f.read().strip()
    except OSError:
        return ""
    _token_cache[p] = (m, tok)
    return tok


class LoopbackTokenGate:
    """Pure ASGI, in front of the app on the leader's loopback port only."""

    def __init__(self, app, token: str):
        self.app = app
        self.token = token.encode()

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        import hmac
        got = b""
        rest = []
        for k, v in scope.get("headers", ()):
            if k.lower() == TOKEN_HEADER:
                got = v
            else:
                rest.append((k, v))
        if not self.token or not hmac.compare_digest(got, self.token):
            body = b'{"detail":"not a web hand-off"}'
            await send({"type": "http.response.start", "status": 403,
                        "headers": [(b"content-type", b"application/json"),
                                    (b"content-length", str(len(body)).encode())]})
            await send({"type": "http.response.body", "body": body, "more_body": False})
            return
        await self.app(dict(scope, headers=rest, **{LOOPBACK_SCOPE_KEY: True}), receive, send)


# ── the leader's loopback port ──────────────────────────────────────────────────────────────────────────────

_loopback: dict = {}


def bind_loopback_socket(port: Optional[int] = None) -> Optional[socket.socket]:
    """The leader's hand-off socket, bound to 127.0.0.1 only; None (logged) when it cannot be had. Bound HERE, not
    by uvicorn: uvicorn's own bind failure is `sys.exit(1)`, which inside a task would end the leader."""
    port = LEADER_PORT if port is None else port
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("127.0.0.1", port))
    except OSError as e:
        sock.close()
        _log.warning("[web-roles] leader port 127.0.0.1:%d not bound (followers answer 503 for hand-offs): %s",
                     port, e)
        return None
    return sock


async def start_leader_loopback(app, port: Optional[int] = None) -> bool:
    """Serve `app` on the loopback port too (leader only), as a task on THIS event loop.

    ⛔ lifespan="off": the app's lifespan already ran (it is what called this). ⛔ log_config=None: a uvicorn
    Config with its default logging config re-configures the loggers and would drop the access-log redaction
    filter the lifespan installed. ⛔ `_serve`, not `serve`: `serve` captures SIGINT/SIGTERM, which belong to the
    public server. Proxy headers as on the public socket, so the leader sees the follower's forwarded request
    exactly as the follower did (the follower forwards the raw headers)."""
    if _role != "leader" or _loopback:
        return False
    import asyncio
    import uvicorn
    try:
        token = write_leader_token()
    except OSError as e:
        _log.warning("[web-roles] hand-off token not written (no hand-off port; followers answer 503): %s", e)
        return False
    sock = bind_loopback_socket(port)
    if sock is None:
        return False
    config = uvicorn.Config(LoopbackTokenGate(app, token), lifespan="off", log_config=None, proxy_headers=True, forwarded_allow_ips="*",
                            timeout_graceful_shutdown=LOOPBACK_TAIL_S, access_log=False)
    server = uvicorn.Server(config)
    task = asyncio.get_running_loop().create_task(server._serve(sockets=[sock]), name="web-leader-loopback")
    _loopback.update(server=server, task=task, sock=sock)
    watch_shutdown_signals()
    _log.info("[web-roles] LEADER pid=%d (of %d processes): lifespan + hand-off port 127.0.0.1:%d",
              os.getpid(), workers(), sock.getsockname()[1])
    return True


_signalled: list = []
_wrapped_signals: dict = {}
_shutdown: dict = {}


def watch_shutdown_signals() -> None:
    """Called first thing in the lifespan, EVERY role (uvicorn has installed its signal handlers by then). From the
    first SIGTERM/SIGINT on, `shutdown_event()` is set: `web_follower_proxy.guard_drain` ends every open long-lived
    FEED (`FEED_ROUTES`: prices, bars, quotes, the tapes, news, Floor chat) at that moment, so the graceful drain waits
    only for real request work (before 2026-11-30 the never-ending feeds held every drain to its full grace, then were
    cancelled). A finite answer stream keeps the grace. Idempotent."""
    import asyncio
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    if loop is not None and _shutdown.get("loop") is not loop:
        ev = asyncio.Event()
        if _signalled:
            ev.set()
        _shutdown.update(loop=loop, event=ev)
    _note_shutdown_signals()


def begin_shutdown() -> None:
    """The shutdown signal arrived: note its instant (the first one) and set `shutdown_event()`. Safe from a signal
    handler (the set is handed to the loop)."""
    if not _signalled:
        _signalled.append(time.monotonic())
    loop, ev = _shutdown.get("loop"), _shutdown.get("event")
    if loop is not None and ev is not None:
        try:
            loop.call_soon_threadsafe(ev.set)
        except RuntimeError:                               # the loop is closed: nothing left to end
            pass


def shutdown_event():
    """The asyncio.Event set at the shutdown signal, for the running loop; None when nothing watches the signal."""
    import asyncio
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return None
    return _shutdown.get("event") if _shutdown.get("loop") is loop else None


#: ⭐ A LONG-POLL ENDS AT THE SIGNAL (2026-12-21). A request that WAITS for work to appear (the breadth runner's held
#: queue / drill-queue reads, up to 25 s each, one of each always open; a member's older-day drill, up to 20 s) asks
#: `long_poll_should_end()` on every look and answers its "nothing yet" at once from the shutdown signal on. Before
#: this, the runner's held read kept the leader's hand-off port to its full cap at nearly every deploy (23:18Z:
#: "held 15.8s (cap)", drill-queue cancelled at 15 s, the pod exited 18.6 s after SIGTERM; 10-13 s on other days), and
#: `web` has a volume, so the new container starts only after the old one exits: every second here is a second of the
#: member-facing gap. "0" lets a long-poll wait out its own deadline again.
LONG_POLL_ENV = "WEB_LONG_POLL_ENDS_AT_SIGNAL"


def long_poll_should_end() -> bool:
    """True from this process's first SIGTERM/SIGINT on (unless LONG_POLL_ENV is "0"). Cheap: a list check."""
    if not _signalled:
        return False
    return (os.environ.get(LONG_POLL_ENV) or "1").strip().lower() not in ("0", "false", "no", "off")


def _note_shutdown_signals() -> None:
    """Note the instant of the first SIGTERM/SIGINT this process gets, so the hand-off hold is measured from the
    signal, not from the (later) lifespan shutdown. Wraps the handler uvicorn installed (`Server.capture_signals`,
    `signal.signal`, main thread only); uvicorn's own handler still runs. A no-op off the main thread."""
    import signal
    for name in ("SIGTERM", "SIGINT", "SIGBREAK"):
        sig = getattr(signal, name, None)
        if sig is None or sig in _wrapped_signals:
            continue
        try:
            prev = signal.getsignal(sig)
            if not callable(prev):
                continue

            def _noted(signum, frame, _prev=prev):
                begin_shutdown()
                _prev(signum, frame)

            signal.signal(sig, _noted)
            _wrapped_signals[sig] = (prev, _noted)
        except (ValueError, OSError, TypeError):          # not the main thread / not settable here
            continue


def _restore_shutdown_signals() -> None:
    import signal
    for sig, (prev, ours) in list(_wrapped_signals.items()):
        try:
            if signal.getsignal(sig) is ours:
                signal.signal(sig, prev)
        except (ValueError, OSError, TypeError):
            pass
        _wrapped_signals.pop(sig, None)


async def hold_for_followers(server, *, hold_s: Optional[float] = None, settle_s: Optional[float] = None,
                             poll_s: float = 0.05) -> str:
    """⛔ DRAIN ORDER. Wait before the hand-off port stops: until GRACEFUL_SHUTDOWN_S + DRAIN_MARGIN_S after the
    shutdown signal (the followers have finished or cancelled every request by then), or sooner once the port has
    had no request in flight for LOOPBACK_IDLE_SETTLE_S. "cap" or "idle". Without a noted signal (a server stopped
    in-process) the hold is measured from now."""
    import asyncio
    hold_s = GRACEFUL_SHUTDOWN_S + DRAIN_MARGIN_S if hold_s is None else hold_s
    settle_s = LOOPBACK_IDLE_SETTLE_S if settle_s is None else settle_s
    deadline = (_signalled[0] if _signalled else time.monotonic()) + hold_s
    idle_since = None
    while True:
        now = time.monotonic()
        if now >= deadline:
            return "cap"
        if server.server_state.tasks:
            idle_since = None
        elif idle_since is None:
            idle_since = now
        elif now - idle_since >= settle_s:
            return "idle"
        await asyncio.sleep(poll_s)


async def stop_leader_loopback(timeout: Optional[float] = None) -> None:
    """Stop the hand-off port AFTER the followers' drain (`hold_for_followers`), then give what is left on it
    LOOPBACK_TAIL_S (uvicorn cancels past that; `web_follower_proxy.guard_drain` makes a cancel before the answer
    started a retryable 503)."""
    if not _loopback:
        return
    import asyncio
    server, task, sock = _loopback["server"], _loopback["task"], _loopback["sock"]
    t0 = time.monotonic()
    try:
        why = await hold_for_followers(server)
        _log.info("[web-roles] hand-off port held %.1fs for the followers' drain (%s)", time.monotonic() - t0, why)
    except BaseException:                                  # noqa: BLE001 - shutdown must go on
        pass
    server.should_exit = True
    try:
        await asyncio.wait_for(task, LOOPBACK_TAIL_S + 1.0 if timeout is None else timeout)
    except BaseException:                                  # noqa: BLE001 - shutdown must go on
        task.cancel()
    try:
        sock.close()
    except OSError:
        pass
    _loopback.clear()
    _restore_shutdown_signals()


# ── the [mem] line, role-aware ──────────────────────────────────────────────────────────────────────────────

def mem_line(rss_mb, threads: int) -> str:
    """The web `[mem]` line. ⛔ BYTE-IDENTICAL in the single process (memobs parses it); with several processes it
    names the role and pid, so a follower's RSS is never read as the pod's and the per-process sum can be made."""
    base = "[mem] rss_mb=%s threads=%d" % (rss_mb, threads)
    if _role == "solo":
        return base
    return "%s role=%s pid=%d" % (base, _role, os.getpid())


#: The cgroup v2 `memory.stat` fields the `[mem-cg]` line carries: process memory (anon), page cache (file, and the
#: part of it not yet written back), tmpfs (shmem), socket buffers (sock) and kernel objects (slab).
CGROUP_FIELDS = ("anon", "file", "file_dirty", "shmem", "sock", "slab")


def cgroup_mem_line(root: str = "/sys/fs/cgroup") -> Optional[str]:
    """The POD's memory as Railway's graph counts it, split by kind; one line, or None where there is no cgroup v2.

    WHY (web-memory, 2026-12-08): the graph read 31.6 GB of 32 GB in the 12-08 session while the five `[mem]` lines
    (leader, 3 followers, jobs) summed to a flat ~5.1 GB through the same hour. The graph is the cgroup's
    `memory.current`, which counts the kernel's page cache of the volume's files as well as process memory, and the
    `[mem]` lines (VmRSS per process) cannot say how much of the other ~26 GB is reclaimable cache (`file`: evicted
    under pressure, never an OOM) and how much is not (`anon`, `shmem`, `sock`). This line says it, once a minute,
    from the leader only (every process shares the one cgroup). Reads two small kernel files; opens no data file."""
    try:
        with open(os.path.join(root, "memory.current")) as f:
            current = int(f.read().strip())
        stat = {}
        with open(os.path.join(root, "memory.stat")) as f:
            for line in f:
                key, _, value = line.partition(" ")
                if key in CGROUP_FIELDS:
                    stat[key] = int(value)
    except (OSError, ValueError):
        return None
    parts = ["[mem-cg] current_mb=%d" % (current >> 20)]
    parts += ["%s_mb=%d" % (k, stat[k] >> 20) for k in CGROUP_FIELDS if k in stat]
    return " ".join(parts)


def process_rss_mb():
    """VmRSS of this process in MB, or None (non-Linux)."""
    try:
        with open("/proc/self/status") as f:
            for line in f:
                if line.startswith("VmRSS:"):
                    return round(int(line.split()[1]) / 1024, 1)
    except Exception:                                      # noqa: BLE001
        pass
    return None


def start_follower_memwatch(every_s: float = 60.0) -> None:
    def _loop():
        while True:
            try:
                rss = process_rss_mb()
                if rss is not None:
                    print(mem_line(rss, threading.active_count()), flush=True)
            except Exception:                              # noqa: BLE001
                pass
            time.sleep(every_s)
    # bars-api's import graph reaches this module (the spawn census, tests/test_bars_spawns_leave_serving_cpu.py):
    # the callable leaves the serving CPU first, a no-op wherever the pin is off (every web process).
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_loop), daemon=True, name="web-follower-memwatch").start()

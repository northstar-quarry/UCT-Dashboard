"""Start the web server on TWO listening sockets: the public one, plus the private network.

Why this exists. `web` has always started as

    uvicorn api.main:app --host 0.0.0.0 --port $PORT --proxy-headers \
        --forwarded-allow-ips='*' --timeout-graceful-shutdown 15

`0.0.0.0` is IPv4. Railway's private network in this project is IPv6, so no other service
can open a connection to `web` (`api/flow_worker_main.py` and the retired `api/schwab_token_replica.py`
both record a private pull from `web` that was deployed and disproved).

Changing `--host` to `::` is not the fix. On this platform that produced an IPv6-ONLY
listener (the chart renderer), and `web`'s public traffic arrives over IPv4: the change
that makes `web` reachable privately could make it unreachable publicly. So nothing about
the public socket changes here. It is created first, exactly as uvicorn creates it, and a
second, IPv6-only socket is added beside it. Both are handed to one uvicorn server, one
application, one event loop.

Off by default. The image's CMD runs this module only when `WEB_PRIVATE_LISTEN_ENABLED=1`;
otherwise it runs the command line above, byte for byte. To turn it back off: unset the
variable and redeploy.

If the IPv6 socket cannot be created or bound, that is logged in one line and the server
starts on the public socket alone. If the PUBLIC socket cannot be bound, the error is
raised: a process with no public listener must fail its start, not serve nobody.

The process ENDS when the server has shut down (`exit_after_shutdown`). Measured
2026-11-22: after Railway's SIGTERM, uvicorn finished its shutdown (the lifespan saved
the cache snapshot and stopped the scheduler) and `main()` returned, but the interpreter
then waited on a non-daemon thread (a scheduler job still running) until Railway killed
it at drainingSeconds=30. `web` has a volume, so the next pod cannot start until this
one is gone: about 24 s of every deploy's member hold was a process with nothing left to
do. uvicorn's own way out (re-raising the SIGTERM it caught) does nothing here, because
this process is PID 1 and the kernel ignores a default-action signal sent to PID 1.
"""
from __future__ import annotations

import os
import socket
import sys
import threading
import time

APP = "api.main:app"
DEFAULT_PORT = 8080

#: The total time, across all leftover non-daemon threads, that the process waits for
#: them after the server's shutdown, before it exits anyway. 3 (was 5, 2026-11-30): the graceful drain is now 15 s
#: (`web_roles.GRACEFUL_SHUTDOWN_S`), and the whole shutdown must stay inside web's drainingSeconds=30 with room to
#: spare (`tests/test_web_drain_503.py` sums the budget against railway.web.json).
THREAD_JOIN_SECONDS = 3.0

#: The exit code when the server never started: uvicorn's own (`uvicorn.main.STARTUP_FAILURE`),
#: what the plain command line exits with.
STARTUP_FAILURE = 3


def enabled() -> bool:
    """Whether the second listener is switched on: true for exactly "1" and nothing else.

    The image's CMD applies the same test in shell before it ever starts this module, so
    this is the one place Python states the rule. `tests/test_serve_dual.py` reads both
    and fails if they stop agreeing.
    """
    return os.environ.get("WEB_PRIVATE_LISTEN_ENABLED", "0") == "1"


def listen_port() -> int:
    """`$PORT`, else 8080: the same default as the uvicorn command line."""
    return int(os.environ.get("PORT") or DEFAULT_PORT)


def _bound(family: int, host: str, port: int, *, v6only: bool = False) -> socket.socket:
    """A bound, not yet listening, stream socket (uvicorn listens when it starts serving)."""
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if v6only:
            # Without this an IPv6 wildcard socket may also claim the IPv4 port (dual stack),
            # and the two sockets would then fight over it.
            sock.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
        sock.bind((host, port))
        sock.set_inheritable(True)
    except BaseException:
        sock.close()
        raise
    return sock


def build_sockets(port: int) -> list[socket.socket]:
    """The public IPv4 socket first, then the private IPv6 one when it can be had."""
    socks = [_bound(socket.AF_INET, "0.0.0.0", port)]
    try:
        socks.append(_bound(socket.AF_INET6, "::", port, v6only=True))
    except OSError as exc:
        print(f"[serve-dual] no IPv6 listener ({exc!r}); serving on IPv4 only", file=sys.stderr, flush=True)
    return socks


def build_config():
    """The same settings the uvicorn command line passes. `tests/test_serve_dual.py`
    parses the image's CMD and compares, so the two cannot drift apart. The graceful-shutdown seconds are
    `web_roles.GRACEFUL_SHUTDOWN_S` (the one authority; it says why 15 and how it fits Railway's drain)."""
    import uvicorn

    from api.services.web_roles import GRACEFUL_SHUTDOWN_S

    return uvicorn.Config(
        APP,
        proxy_headers=True,
        forwarded_allow_ips="*",
        timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_S,
    )


def exit_after_shutdown(code: int, *, budget: float | None = None,
                        signalled_at: float | None = None) -> None:
    """End the process after the server's shutdown, without waiting on stragglers forever.

    Called only once `uvicorn.Server.run()` has RETURNED, which is after the lifespan
    shutdown has run to its end. Each leftover non-daemon thread is joined against ONE
    shared deadline (`THREAD_JOIN_SECONDS` in total, never per thread); any still alive
    after it is named in one log line. stdio is flushed, then `os._exit`: no further
    interpreter shutdown, so nothing can hold the pod past this point.

    ⭐ ALWAYS ONE `[serve-dual] exit after` LINE (track 6, 2026-11-22), so a swap's hold can be
    split from the pod's own log: the seconds from the shutdown signal (``signalled_at``, the
    monotonic instant `main` saw SIGTERM/SIGINT) to this exit, the server's own shutdown
    (the graceful drain and the lifespan) and the thread join. Without a signal (run by hand,
    or a server told to stop in-process) the line says so and still names the join.
    """
    budget = THREAD_JOIN_SECONDS if budget is None else budget
    joined_from = time.monotonic()
    deadline = joined_from + budget
    skip = {threading.current_thread(), threading.main_thread()}
    for t in threading.enumerate():
        if t in skip or t.daemon:
            continue
        t.join(max(0.0, deadline - time.monotonic()))
    alive = [t.name for t in threading.enumerate() if t not in skip and not t.daemon and t.is_alive()]
    if alive:
        print(f"[serve-dual] exiting with {len(alive)} non-daemon thread(s) still running after "
              f"{budget:g}s: {', '.join(alive)}", file=sys.stderr, flush=True)
    now = time.monotonic()
    join = now - joined_from
    if signalled_at is not None:
        print(f"[serve-dual] exit after {now - signalled_at:.1f}s from the shutdown signal "
              f"(the server's shutdown {joined_from - signalled_at:.1f}s, the thread join {join:.2f}s, "
              f"{len(alive)} thread(s) left)", file=sys.stderr, flush=True)
    else:
        print(f"[serve-dual] exit after the thread join {join:.2f}s ({len(alive)} thread(s) left; "
              f"no shutdown signal was seen)", file=sys.stderr, flush=True)
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except Exception:  # noqa: BLE001 - a closed stream never blocks the exit
            pass
    os._exit(code)


#: ⭐ SEVERAL PROCESSES (WEB_WORKERS > 1, `api/services/web_roles.py`): seconds uvicorn's supervisor waits for a
#: worker's ping before it KILLS it as hung. uvicorn's default is 5. The pong is a Python thread, so a leader holding
#: the GIL in one long C call (a big JSON encode, a pandas step) past 5 s would be killed, restarting every background
#: loop: a self-inflicted outage. 30 s is far past any measured hold and still catches a real wedge.
WORKER_HEALTHCHECK_S = 30

#: ⭐ THE PARENT LETS GO OF THE PORT AT THE SIGNAL (2026-12-21). This supervisor binds the sockets and hands each worker
#: a copy; at the shutdown signal every worker closes ITS copy at once (uvicorn's `Server.shutdown`), but the parent's
#: copy stayed open until the parent exited. The port therefore kept LISTENING with nobody accepting: the kernel
#: completed every new connection into the backlog, the requests sat there unanswered, and were reset when the parent
#: exited. Measured at the 23:18Z swap (read on the pod: PID 1 and the 4 workers hold 8080, nothing else): 6 member
#: reads waited ~18.5 s each and got a 502 from web-front ("upstream error (ReadError)"), which does not hold a broken
#: connection. With the parent's copy closed too, a connection made during the drain is REFUSED at once, which is the
#: failure web-front's hold (FRONT_HOLD_SECONDS) waits out for the new container. In-flight requests are untouched
#: (they are on accepted connections, owned by the workers). "0" keeps the parent's copy open until it exits.
CLOSE_LISTENER_ENV = "WEB_CLOSE_LISTENER_AT_SIGNAL"


def close_listener_at_signal() -> bool:
    return (os.environ.get(CLOSE_LISTENER_ENV) or "1").strip().lower() not in ("0", "false", "no", "off")


def release_listeners(socks) -> int:
    """Close this process's copy of each listening socket (the workers keep theirs until their own shutdown, which
    starts as this one's signal reaches them). Returns how many were closed; never raises."""
    closed = 0
    for s in socks:
        try:
            if s.fileno() != -1:
                s.close()
                closed += 1
        except OSError:
            pass
    return closed


def workers() -> int:
    """`WEB_WORKERS`, memory-clamped (`web_roles.workers`, the one authority): 1 = the single process, as before."""
    from api.services import web_roles
    return web_roles.workers()


def run_supervised(server, socks, n: int, signalled: list) -> None:
    """N processes on the SAME sockets under uvicorn's own supervisor (which replaces a process that dies). Each child
    imports the app, runs the lifespan and elects its role there (`web_roles.elect`). This parent never imports the
    app. ⛔ `workers` is set HERE from WEB_WORKERS, never left to uvicorn's own `WEB_CONCURRENCY` reading."""
    from uvicorn.supervisors import Multiprocess

    server.config.workers = n
    server.config.timeout_worker_healthcheck = WORKER_HEALTHCHECK_S
    print(f"[serve-dual] starting {n} worker processes on the same sockets (WEB_WORKERS)", file=sys.stderr, flush=True)
    sup = Multiprocess(server.config, target=server.run, sockets=socks)
    # The supervisor queues SIGTERM/SIGINT itself; note the first one's instant for the exit line.
    term = sup.handle_term
    intr = sup.handle_int

    def _timed(fn):
        def inner():
            if not signalled:
                signalled.append(time.monotonic())
            fn()
            # after `fn` set should_exit: from here the supervisor starts no worker on these sockets again
            if close_listener_at_signal() and release_listeners(socks):
                print("[serve-dual] shutdown signal: the parent closed its copy of the listening sockets "
                      "(new connections are refused while the workers drain)", file=sys.stderr, flush=True)
        return inner

    sup.handle_term = _timed(term)
    sup.handle_int = _timed(intr)
    sup.run()


# ── the jobs process (the jobs move-out, api/services/jobs_split.py): dark unless WEB_JOBS_PROCESS=1 ────────────────
#: Seconds the jobs child gets between its SIGTERM and a kill. It is sent at the FIRST shutdown signal, so this runs
#: INSIDE the workers' graceful drain (web_roles.GRACEFUL_SHUTDOWN_S) and adds nothing to the serial shutdown budget
#: tests/test_web_drain_503.py sums against drainingSeconds.
JOBS_STOP_S = 10.0
#: The wait for a killed child (after JOBS_STOP_S). JOBS_STOP_S + this fits inside the graceful drain (a rail).
JOBS_KILL_JOIN_S = 1.0
#: Restart backoff after a jobs child exits on its own, and how many quick exits in a row before it stops trying.
#: Giving up writes `.web-jobs.gaveup`, and the leader takes the tasks back (jobs_split.watch_once): never OFF.
JOBS_BACKOFF_S = (5.0, 15.0, 60.0)
JOBS_MAX_QUICK_EXITS = 5
JOBS_QUICK_S = 60.0


def _jobs_entry() -> None:
    from api import jobs_main
    sys.exit(jobs_main.run())


class JobsSupervisor:
    """One jobs child: started, restarted with backoff, and stopped at the first shutdown signal (never after)."""

    def __init__(self, signalled: list, ctx=None):
        import multiprocessing
        self.signalled = signalled
        self.ctx = ctx or multiprocessing.get_context("spawn")
        self.proc = None
        self.starts = 0
        self.gave_up = False
        self._done = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="web-jobs-supervisor", daemon=True)

    def start(self) -> "JobsSupervisor":
        self._thread.start()
        return self

    def _give_up(self, why: str) -> None:
        from api.services import jobs_split
        self.gave_up = True
        jobs_split.mark_gave_up(why)
        print(f"[serve-dual] the jobs process is not restarted ({why}): the leader takes its tasks back",
              file=sys.stderr, flush=True)

    def _loop(self) -> None:
        from api import jobs_main
        from api.services import jobs_split
        quick = 0
        while not self.signalled and not self._done.is_set():
            if jobs_split.handed_back():
                print("[serve-dual] the tasks were handed back to the leader: no jobs process",
                      file=sys.stderr, flush=True)
                return
            self.proc = self.ctx.Process(target=_jobs_entry, name="web-jobs")
            t0 = time.monotonic()
            self.proc.start()
            self.starts += 1
            while self.proc.is_alive() and not self.signalled and not self._done.is_set():
                self.proc.join(0.5)
            if self.signalled or self._done.is_set():
                break
            if getattr(self.proc, "exitcode", None) == jobs_main.EXIT_LOCK_HELD:
                self._give_up("another process holds the jobs lock")
                return
            quick = quick + 1 if time.monotonic() - t0 < JOBS_QUICK_S else 0
            if quick >= JOBS_MAX_QUICK_EXITS:
                self._give_up(f"it exited {quick} times in a row")
                return
            wait = JOBS_BACKOFF_S[min(quick, len(JOBS_BACKOFF_S)) - 1] if quick else JOBS_BACKOFF_S[0]
            self._done.wait(wait)
        self.stop(JOBS_STOP_S)

    def stop(self, timeout: float) -> None:
        self._done.set()
        p = self.proc
        if p is None or not p.is_alive():
            return
        p.terminate()
        p.join(timeout)
        if p.is_alive():
            p.kill()
            p.join(JOBS_KILL_JOIN_S)

    def finish(self, signalled_at) -> None:
        """serve_dual's main, once the server has returned (review of #3480, S3): wait for the child's stop, which
        began at the first signal, for what is LEFT of JOBS_STOP_S (+ the kill's join); then kill whatever remains.
        Measured from the signal, so it ends inside the graceful drain and adds nothing to the serial budget."""
        self._done.set()
        elapsed = time.monotonic() - signalled_at if signalled_at is not None else 0.0
        if self._thread.ident is not None:
            self._thread.join(max(0.0, JOBS_STOP_S + JOBS_KILL_JOIN_S - elapsed))
        p = self.proc
        if p is not None and p.is_alive():
            p.kill()
            p.join(JOBS_KILL_JOIN_S)


def start_jobs_supervisor(signalled: list):
    """The jobs process's supervisor, or None (and nothing started) unless WEB_JOBS_PROCESS=1 names movable tasks.
    Clears the hand-back markers first: a new deploy starts with the tasks where WEB_JOBS_MOVED puts them."""
    from api.services import jobs_split
    if not jobs_split.moved():
        return None
    jobs_split.clear_markers()
    print(f"[serve-dual] jobs process ON for {jobs_split.moved()}", file=sys.stderr, flush=True)
    return JobsSupervisor(signalled).start()


def main() -> None:
    import uvicorn

    if not enabled():
        # Reached only by running the module by hand; the image's CMD checks first.
        print("[serve-dual] started without WEB_PRIVATE_LISTEN_ENABLED=1", file=sys.stderr, flush=True)
    port = listen_port()
    socks = build_sockets(port)
    families = "+".join("ipv6" if s.family == socket.AF_INET6 else "ipv4" for s in socks)
    print(f"[serve-dual] listening on port {port} ({families})", file=sys.stderr, flush=True)
    signalled: list = []
    jobs = start_jobs_supervisor(signalled)     # None unless WEB_JOBS_PROCESS=1 names a movable task
    n = workers()
    if n > 1:
        # ⛔ A FRESH Server, never the instance wrapped below: the supervisor pickles its target into each spawned
        # child, and a nested function on the instance cannot be pickled.
        run_supervised(uvicorn.Server(build_config()), socks, n, signalled)
        if jobs is not None:
            jobs.finish(signalled[0] if signalled else None)   # what is left of JOBS_STOP_S, measured from the signal
        exit_after_shutdown(0, signalled_at=signalled[0] if signalled else None)
        return
    server = uvicorn.Server(build_config())
    # The first shutdown signal's instant, for the always-on exit line. uvicorn installs
    # `self.handle_exit` as the signal handler when `run()` starts, so wrapping the bound
    # method on the instance (before `run()`) sees every signal it handles.
    handle_exit = server.handle_exit

    def _timed_handle_exit(sig, frame):
        if not signalled:
            signalled.append(time.monotonic())
        handle_exit(sig, frame)

    server.handle_exit = _timed_handle_exit
    server.run(sockets=socks)
    if jobs is not None:
        jobs.finish(signalled[0] if signalled else None)
    # run() has returned, so the lifespan shutdown is over (snapshot saved, scheduler
    # stopped). If run() raised instead, the exception propagates as before: no hard exit
    # from a shutdown that may not have finished.
    exit_after_shutdown(0 if server.started else STARTUP_FAILURE,
                        signalled_at=signalled[0] if signalled else None)


if __name__ == "__main__":
    main()

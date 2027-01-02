"""web's NON-SERVING jobs process (the jobs move-out, `api/services/jobs_split.py`).

Started by serve_dual's parent beside the uvicorn workers when `WEB_JOBS_PROCESS=1` and `WEB_JOBS_MOVED` names at
least one movable task. It never accepts a connection and never imports `api.main`: no lifespan, no scheduler of the
leader's, no vendor socket (tests/test_web_jobs_process.py walks its import closure). It takes `.web-jobs.lock`
(exactly one holder: this process, or the leader after a hand-back, never both), starts each moved task's starter, and
then waits for SIGTERM, which serve_dual sends at the first shutdown signal so its stop runs INSIDE the graceful drain.

It dies with its parent (review of #3480, S2): PR_SET_PDEATHSIG on Linux, and a watch on the parent's sentinel on
every platform, so a parent that is SIGKILLed never leaves an orphan holding the lock and running the tasks.

Its temporary files are its own (`_private_tmp`): the moved tasks mirror R2 files into tempfile-based caches that
the leader's request path also fills, and two processes downloading into, or pruning, one directory would race.
"""
from __future__ import annotations

import os
import signal
import sys
import tempfile
import threading

EXIT_NOT_NEEDED = 0
#: Another holder has the lock: the leader took the tasks back, or a second jobs process. The supervisor does not
#: restart a child that exits with this.
EXIT_LOCK_HELD = 75
#: How long the jobs process retries the lock (the leader's watch probes it, briefly, every few seconds).
LOCK_WAIT_S = 5.0


def _pdeathsig() -> bool:
    """Linux: the kernel sends this process SIGTERM when its parent dies. False elsewhere, or when it cannot."""
    if not sys.platform.startswith("linux"):
        return False
    try:
        import ctypes
        libc = ctypes.CDLL(None, use_errno=True)
        PR_SET_PDEATHSIG = 1
        return libc.prctl(PR_SET_PDEATHSIG, int(signal.SIGTERM), 0, 0, 0) == 0
    except Exception:  # noqa: BLE001 - the sentinel watch below still covers it
        return False


def _watch_parent(stop: threading.Event, sentinel) -> threading.Thread:
    """Set `stop` when the parent process is gone (its sentinel becomes ready)."""
    def _loop():
        from multiprocessing.connection import wait
        while not stop.is_set():
            if wait([sentinel], timeout=1.0):
                print("[web-jobs] the parent process is gone: stopping", file=sys.stderr, flush=True)
                stop.set()
                return

    t = threading.Thread(target=_loop, name="web-jobs-parent-watch", daemon=True)
    t.start()
    return t


def _die_with_parent(stop: threading.Event) -> None:
    import multiprocessing
    _pdeathsig()
    parent = multiprocessing.parent_process()
    if parent is not None:
        _watch_parent(stop, parent.sentinel)


def _private_tmp() -> str:
    """This process's own temporary directory (and the option screener's cache under it)."""
    base = os.path.join(tempfile.gettempdir(), "uct-web-jobs")
    os.makedirs(base, exist_ok=True)
    tempfile.tempdir = base
    for var in ("OPTIONS_SCREENER_CACHE_DIR",):
        if os.environ.get(var):
            os.environ[var] = os.path.join(os.environ[var], "web-jobs")
    return base


#: What only ever runs here: it does nothing a request path waits for and has no copy on the leader, so there is nothing to hand
#: over and no line in `jobs_split.MOVABLE`. WEB_JOBS_KEEP=<name> switches one off.
KEEPERS = {"screener_in_memory": "api.services.screener.kept_in_memory"}


def _keepers(kept) -> list[str]:
    """Start each (its module's `start()`); the names of those that started."""
    import importlib
    started = []
    for name, module in KEEPERS.items():
        if name in kept:
            continue
        try:
            importlib.import_module(module).start()
            started.append(name)
        except Exception as e:  # noqa: BLE001 - one failure never stops the others
            print(f"[web-jobs] {name} failed to start: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
    return started


def run(stop: threading.Event | None = None) -> int:
    from api.services import jobs_split
    stop = stop or threading.Event()
    names = [n for n in jobs_split.moved() if jobs_split.jobs_runs(n)]
    if not names:
        print("[web-jobs] nothing moved (or the tasks were handed back to the leader): exiting",
              file=sys.stderr, flush=True)
        return EXIT_NOT_NEEDED
    _die_with_parent(stop)
    if not jobs_split.take_lock(wait_s=LOCK_WAIT_S):
        print("[web-jobs] another process holds the jobs lock: exiting", file=sys.stderr, flush=True)
        return EXIT_LOCK_HELD
    try:
        signal.signal(signal.SIGTERM, lambda *_: stop.set())
    except (ValueError, OSError):            # not the main thread (tests)
        pass
    _private_tmp()
    jobs_split.in_jobs_process = True
    try:                                     # its own [mem] line (role=jobs), the measurement of its budget
        from api.services import web_roles
        web_roles._role = "jobs"
        web_roles.start_follower_memwatch()
    except Exception:  # noqa: BLE001
        pass
    started = []
    for name in names:
        try:
            jobs_split.starter(name)()
            started.append(name)
        except Exception as e:  # noqa: BLE001 - one task's failure never stops the others
            print(f"[web-jobs] {name} failed to start: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
    started += _keepers(jobs_split.kept())
    print(f"[web-jobs] pid={os.getpid()} running {started}", file=sys.stderr, flush=True)
    stop.wait()
    print("[web-jobs] stopping", file=sys.stderr, flush=True)
    return 0


def main() -> None:
    sys.exit(run())


if __name__ == "__main__":
    main()

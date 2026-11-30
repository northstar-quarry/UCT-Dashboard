"""web's NON-SERVING jobs process (stage 1 of the jobs move-out, `api/services/jobs_split.py`).

Started by serve_dual's parent beside the uvicorn workers when `WEB_JOBS_PROCESS=1` and `WEB_JOBS_MOVED` names at
least one movable task. It never accepts a connection and never imports `api.main`: no lifespan, no scheduler of the
leader's, no vendor socket (tests/test_web_jobs_process.py walks its import closure). It takes `.web-jobs.lock`
(exactly one), starts each moved task's starter, and then waits for SIGTERM, which serve_dual sends at the first
shutdown signal so its stop runs INSIDE the graceful drain, never after it.
"""
from __future__ import annotations

import os
import signal
import sys
import threading

EXIT_NOT_NEEDED = 0
EXIT_LOCK_HELD = 0


def run(stop: threading.Event | None = None) -> int:
    from api.services import jobs_split
    stop = stop or threading.Event()
    names = jobs_split.moved()
    if not names:
        print("[web-jobs] nothing moved: exiting", file=sys.stderr, flush=True)
        return EXIT_NOT_NEEDED
    if not jobs_split.take_lock():
        print("[web-jobs] another jobs process holds the lock: exiting", file=sys.stderr, flush=True)
        return EXIT_LOCK_HELD
    try:
        signal.signal(signal.SIGTERM, lambda *_: stop.set())
    except (ValueError, OSError):            # not the main thread (tests)
        pass
    started = []
    for name in names:
        try:
            jobs_split.starter(name)()
            started.append(name)
        except Exception as e:  # noqa: BLE001 - one task's failure never stops the others
            print(f"[web-jobs] {name} failed to start: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
    print(f"[web-jobs] pid={os.getpid()} running {started}", file=sys.stderr, flush=True)
    stop.wait()
    print("[web-jobs] stopping", file=sys.stderr, flush=True)
    return 0


def main() -> None:
    sys.exit(run())


if __name__ == "__main__":
    main()

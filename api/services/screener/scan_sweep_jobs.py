"""Where the nightly scan sweep runs: its OWN process, started by web's jobs process (jobs_split "scan_sweep").

WHY (measured on production 2026-12-23). The 05:00 ET sweep and its boot catch-up ran as a thread of web's LEADER,
which shares one interpreter lock with every member request and live stream it holds. From 05:00 ET the event loop
froze for 1.0-2.5 s every 6-10 s (463 recorded freezes past boot between 01:00Z and 12:22Z); a per-thread CPU sample
showed one thread, started in the same second as the catch-up job, using about half of the process's only core. It is
pure-Python work over the whole universe, so no pacing gives the loop its lock back: it needs another interpreter.

⭐ A CHILD PROCESS, NOT A THREAD OF THE JOBS PROCESS. The jobs process also holds the 2-second breadth tip and the
/chart warm; hours of pure Python there would starve those the way it starved the members. The child gives its memory
back when it ends and runs at a lower CPU priority.

NOTHING A READER NEEDS IS IN MEMORY. The sweep reads the member definitions, the bars store and the screener snapshot,
and writes `scan_hits` / `scan_coverage` / `scan_refused`; every reader reads those tables. The work, the deadline, the
order and the receipts are `scan_evaluator`'s, unchanged: this file only decides WHERE and WHEN.

WEB_JOBS_KEEP=scan_sweep puts it back on the leader. After a hand-back the leader's own jobs run it again
(api/main.py `register_screener_jobs` asks `jobs_split.leader_runs` at run time).
"""
from __future__ import annotations

import datetime
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import time

JOB_NAME = "scan_sweep"
SWEEP = "sweep"
CATCH_UP = "catch-up"
KINDS = (SWEEP, CATCH_UP)

#: Run a few seconds past the slot: the catch-up treats a moment before it as "not due yet".
SLOT_MARGIN_S = 5
#: The longest single sleep, so a clock step or a DST change is seen within this long.
POLL_S = 300.0
#: The sweep stops STARTING definitions at its own deadline (four hours after the slot). A child still alive after this
#: is stuck, and would otherwise hold back every later night.
MAX_RUN_S = 5 * 3600
#: Added to the child's CPU niceness: member requests and the live producers come first.
NICE = 10

_ROOT = pathlib.Path(__file__).resolve().parents[3]


def next_slot(now: datetime.datetime) -> datetime.datetime:
    """The next nightly slot strictly after `now` (ET wall clock), plus the margin."""
    from api.services.screener import scan_evaluator as ev
    slot = now.replace(hour=ev.SWEEP_HOUR_ET, minute=ev.SWEEP_MINUTE_ET, second=0, microsecond=0) \
        + datetime.timedelta(seconds=SLOT_MARGIN_S)
    return slot if slot > now else slot + datetime.timedelta(days=1)


def command(kind: str) -> list:
    return [sys.executable, "-m", "api.services.screener.scan_sweep_jobs", kind, str(os.getpid())]


def run_in_child(kind: str, *, timeout: float = MAX_RUN_S) -> int:
    """Run one sweep in its own process and wait for it. Returns its exit code (-1 when it had to be killed)."""
    # the jobs process keeps its temporary files apart from the leader's (jobs_main._private_tmp); so does its child
    env = dict(os.environ, TMPDIR=tempfile.gettempdir())
    t0 = time.monotonic()
    proc = subprocess.Popen(command(kind), cwd=str(_ROOT), env=env, stdin=subprocess.DEVNULL)
    print(f"[web-jobs] scan sweep ({kind}): started in process {proc.pid}", flush=True)
    try:
        code = proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        code = -1
    print(f"[web-jobs] scan sweep ({kind}): exit {code} after {time.monotonic() - t0:.0f} s", flush=True)
    return code


def _attempt(kind: str) -> None:
    try:
        run_in_child(kind)
    except Exception as e:  # noqa: BLE001 - one night's failure never ends the loop
        print(f"[web-jobs] scan sweep ({kind}) failed to run: {type(e).__name__}: {e}", flush=True)


def loop(*, now=None, sleep=time.sleep, attempt=_attempt, nights: int | None = None) -> None:
    """The boot catch-up once, then the sweep at every slot. One at a time by construction: one thread, and it waits."""
    from api.services.screener import scan_evaluator as ev
    now = now or (lambda: datetime.datetime.now(ev._ET))
    sleep(ev.SWEEP_CATCHUP_BOOT_DELAY_S)
    attempt(CATCH_UP)
    while nights is None or nights > 0:
        due = next_slot(now())
        while (left := (due - now()).total_seconds()) > 0:
            sleep(min(left, POLL_S))
        attempt(SWEEP)
        if nights is not None:
            nights -= 1


def start_in_jobs() -> bool:
    """The jobs process's starter (jobs_split.MOVABLE). Nothing while SCAN_SWEEP_ENABLED is off, as on the leader."""
    from api.services.screener import scan_evaluator as ev
    if not ev.enabled():
        print("[web-jobs] scan sweep: SCAN_SWEEP_ENABLED is off, not started", flush=True)
        return False
    threading.Thread(target=loop, name="web-jobs-scan-sweep", daemon=True).start()
    return True


def run_child(kind: str, parent_pid: int) -> int:
    """The child's program: one sweep, then exit. It dies with the process that started it (a deploy stops both)."""
    if kind not in KINDS:
        print(f"[scan-sweep] unknown kind {kind!r}", file=sys.stderr, flush=True)
        return 2
    from api.jobs_main import _pdeathsig
    if _pdeathsig() and os.getppid() != parent_pid:      # the parent died before the signal was armed
        return 3
    if hasattr(os, "nice"):
        try:
            os.nice(NICE)
        except OSError:
            pass
    import logging
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # credentials never reach a log line: the filter goes on the handler basicConfig just made
    from api.services.log_redaction import install as _install_log_redaction
    _install_log_redaction()
    from api.services.screener import scan_evaluator
    if kind == SWEEP:
        scan_evaluator.sweep_job()
    else:
        scan_evaluator.sweep_catch_up()
    return 0


if __name__ == "__main__":
    sys.exit(run_child(sys.argv[1], int(sys.argv[2])))

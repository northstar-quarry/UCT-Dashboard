"""The background worker's half of SETH ("how setups acted"): build the week's study in a child process and publish it.

The website only fetches the result (`setup_history.fetch_study`). The build is about two hours of one core and holds a few
million small records, so it runs in a process of its own at the lowest priority; its memory goes back when it ends. It is
started only inside the quiet span (weekends, and weekdays from 20:15 to 07:00 New York time), once a week from Saturday, or
sooner when the library or the window changed. A restart part-way goes on from the checkpoint
(`setup_history._save_partial`), so a worker deploy costs minutes, not the build.
"""
from __future__ import annotations

import logging
import os
import subprocess
import sys
import threading
import time
from datetime import date

_log = logging.getLogger("setup_history_worker")

CHECK_S = 1800.0
CHILD_MAX_S = 10 * 3600
AFTER_FAILURE_S = 2 * 3600
#: The S&P 500 declines the study's phases rest on may be this many days behind the session; the child waits for newer.
INDEX_LAG_DAYS = 7
INDEX_WAIT_S = 900.0


def _index_ready(wait_s: float = INDEX_WAIT_S, sleep=time.sleep) -> bool:
    """True once MKTH's held declines reach the session. Asking starts MKTH's own build, in this process, when that is due."""
    from api.services import setup_history as S
    want, end = date.fromisoformat(S.evening_key(S.now_et())), time.monotonic() + wait_s
    while True:
        src = S.phase_source(S._market(5.0))
        last = src and src["info"].get("last")
        if last and (want - date.fromisoformat(str(last)[:10])).days <= INDEX_LAG_DAYS:
            return True
        if time.monotonic() >= end:
            return False
        sleep(15)


def child() -> int:
    logging.basicConfig(level=logging.INFO, format="%(name)s %(message)s", stream=sys.stdout)
    from api.services import held_build
    from api.services import setup_history as S
    if S.published_is_current():
        return 0
    if S.unfinished() is None and not _index_ready():
        print("the S&P 500 declines held are behind the session; the days after them carry no market phase", flush=True)
    try:
        answer, note = S.build_study(keep_partial=True)
    except held_build.Stop as stop:
        print(f"stopped: {stop.note or stop.reason}", flush=True)
        return 3
    if not S.publish(answer):
        print("built, but not published; the checkpoint is kept", flush=True)
        return 4
    S.forget_partial()
    print(f"published {answer['built_for']}: {note} seconds={answer['build']['seconds']}", flush=True)
    return 0


def run_once(now=None) -> str:
    """'current' | 'busy hours' | 'built' | 'failed (n)'. Raises nothing the loop must know about."""
    from api.services import setup_history as S
    now = now or S.now_et()
    if not S.quiet(now):
        return "busy hours"
    if S.published_is_current(now):
        return "current"
    cmd = [sys.executable, "-m", "api.services.setup_history_worker"]
    if os.name == "posix":
        cmd = ["nice", "-n", "15", *cmd]
    r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=CHILD_MAX_S)
    said = (r.stdout or "").strip()[-500:]
    if r.returncode:
        _log.warning("[setup-history] the weekly study did not finish (%s): %s", r.returncode, said)
        return f"failed ({r.returncode})"
    _log.info("[setup-history] %s", said)
    return "built"


def start(boot_delay: float = 1200.0) -> bool:
    def loop() -> None:
        time.sleep(boot_delay)
        while True:
            try:
                said = run_once()
            except Exception as e:  # noqa: BLE001 -- R2 or the child; the next look tries again
                _log.warning("[setup-history] weekly study: %s", type(e).__name__)
                said = "failed"
            time.sleep(AFTER_FAILURE_S if said.startswith("failed") else CHECK_S)
    from api.services import bars_cpu_pin
    threading.Thread(target=bars_cpu_pin.bg(loop), daemon=True, name="setup-history").start()
    return True


if __name__ == "__main__":
    sys.exit(child())

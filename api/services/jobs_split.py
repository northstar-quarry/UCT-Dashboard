"""THE ONE AUTHORITY on which background task runs where, once web has a third, NON-SERVING "jobs" process (stage 1 of
C:/uct-runs/zero-network-20261128/web_jobs_moveout_design.md, 2026-11-30).

⭐ WHY. web's LEADER runs every background producer beside the request path it shares a GIL with. Measured 2026-11-30:
~200 threads, ~1.5 cores, its event-loop thread mostly waiting for the GIL; /api/live-prices p95 2.6 s. A producer that
only writes a file or SQLite which the request path READS can run in its own interpreter, on the same volume.

HOW (dark until both switches are set):
  * `WEB_JOBS_PROCESS=1` turns the jobs process on (serve_dual's parent starts it beside the uvicorn workers);
  * `WEB_JOBS_MOVED=name,name` names the tasks it takes, each of which must be in `MOVABLE` (its starter + why it may
    move). A name not in `MOVABLE` is IGNORED, loudly, and stays on the leader: a task never silently stops.
  * The leader asks `leader_runs(name)` before starting a movable task; the jobs process starts exactly the tasks
    `jobs_runs(name)` names. Both read the same two variables, so a task runs in exactly one process.
  * Either switch unset: the leader runs everything, the jobs process is never started (byte-identical to before).
Stage 1 lists NOTHING in `MOVABLE`: the plumbing ships dark; each task joins in its own PR once its readers are proven.
"""
from __future__ import annotations

import logging
import os
import threading
from typing import Optional

_log = logging.getLogger("uvicorn.error")

ENV_ON = "WEB_JOBS_PROCESS"
ENV_MOVED = "WEB_JOBS_MOVED"

#: name -> (starter as "module:function", why it may run outside the leader). A starter takes no arguments, returns at
#: once (it starts its own thread or loop) and never imports api.main.
MOVABLE: dict[str, tuple[str, str]] = {}

_warned: set = set()
_warn_lock = threading.Lock()


def enabled() -> bool:
    return os.environ.get(ENV_ON, "") == "1"


def moved() -> list[str]:
    """The listed task names that are movable, in listed order (none when the process switch is off)."""
    if not enabled():
        return []
    out = []
    for raw in (os.environ.get(ENV_MOVED) or "").split(","):
        name = raw.strip()
        if not name:
            continue
        if name not in MOVABLE:
            with _warn_lock:
                if name not in _warned:
                    _warned.add(name)
                    _log.warning("[jobs-split] %s=%s names %r, which is not movable: it stays on the leader",
                                 ENV_MOVED, os.environ.get(ENV_MOVED), name)
            continue
        if name not in out:
            out.append(name)
    return out


def leader_runs(name: str) -> bool:
    """The leader (or the single process) starts `name` unless the jobs process has it."""
    return name not in moved()


def jobs_runs(name: str) -> bool:
    return name in moved()


def starter(name: str):
    """The callable that starts task `name` (imported from its own module, never api.main)."""
    import importlib
    mod, fn = MOVABLE[name][0].split(":", 1)
    return getattr(importlib.import_module(mod), fn)


# ── the jobs process's own lock: exactly one, even if a parent ever started two ───────────────────────────────────
_lock_fh = None


def lock_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), ".web-jobs.lock")


def take_lock(path: Optional[str] = None) -> bool:
    """Take the jobs lock without waiting; the handle stays open for the life of the process."""
    global _lock_fh
    if _lock_fh is not None:
        return True
    p = path or lock_path()
    os.makedirs(os.path.dirname(p) or ".", exist_ok=True)
    fh = open(p, "a+b")
    try:
        if os.name == "nt":
            import msvcrt
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        fh.close()
        return False
    _lock_fh = fh
    return True


def _release_for_tests() -> None:
    global _lock_fh
    if _lock_fh is not None:
        try:
            _lock_fh.close()
        except OSError:
            pass
    _lock_fh = None
    _warned.clear()

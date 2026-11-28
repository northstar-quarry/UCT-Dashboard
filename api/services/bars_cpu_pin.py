"""Pin each bars-api process to ONE CPU of its own (Linux), so its threads stop fighting over the GIL across cores.

⭐ WHY (measured 2026-11-28, the Railway capacity bench, 32 vCPU, store fully in the page cache, ext4: not IO).
One bars-api process, closed-loop concurrency 1/4/16/32, ok req/s:
    all 32 cores (as production runs today) ........ 66 / 58 / 27 / 30     (the sqlite read itself 5 -> 297 ms)
    switch interval 5 ms, all cores ................ 44 / 50 / 22 / 22
    pinned to cpus 0-1 ............................. 44 / 76 / 57 / 52
    pinned to ONE cpu .............................. 59 / 98 / 107 / 96    (p50 14 / 32 / 132 / 315 ms)
Throughput FELL as concurrency rose: a multi-core GIL convoy. Every request thread that drops the GIL around a sqlite
step or a socket call and wants it back is woken on another core, loses the race and sleeps again. With all of a
process's threads on one core the hand-off is a plain context switch, and throughput holds at the process's ceiling.
Production shows the serial shape at today's traffic (p50 12 / 26 / 39 / 48 / 62 ms at 1..5 requests in flight).

HOW: at the start of the serving process (the lifespan: the solo process, and every worker of the multi-process tier,
leader included; never uvicorn's supervisor) this claims a CPU from the process's allowed set by locking
`<DATA_DIR>/.bars-cpu-<n>.lock` (flock, held for the process's life, released by the kernel when it dies, so a
replaced worker claims the CPU its predecessor held). CPUs are tried first-hardware-thread-of-each-core first, so
workers land on distinct physical cores before any shares a core's sibling. Every thread already running is moved
too; threads started later inherit it (and so do child processes). More processes than CPUs: the rest share one, by
pid (logged). Off with BARS_API_PIN_CPUS=0; only ever in the bars-api service (BARS_API_ENABLED=1). Never raises.
"""
from __future__ import annotations

import logging
import os

_log = logging.getLogger("uvicorn.error")

STATE: dict = {"cpu": None, "shared": False, "reason": None, "allowed": None}
_held = []          # the open lock file of the claimed CPU: kept for the process's life


def _try_lock(path: str):
    """An open file holding an exclusive flock on `path`, or None if another process holds it."""
    import fcntl
    fh = open(path, "a+")
    try:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fh
    except OSError:
        fh.close()
        return None


def _siblings(cpu: int) -> list:
    """The hardware threads sharing `cpu`'s core (sysfs), or [cpu] when it cannot be read."""
    try:
        with open("/sys/devices/system/cpu/cpu%d/topology/thread_siblings_list" % cpu) as f:
            spec = f.read().strip()
        out = []
        for part in spec.split(","):
            if "-" in part:
                a, b = part.split("-", 1)
                out += list(range(int(a), int(b) + 1))
            elif part:
                out.append(int(part))
        return sorted(out) or [cpu]
    except (OSError, ValueError):
        return [cpu]


def claim_order(allowed) -> list:
    """The allowed CPUs, the first hardware thread of every core first, then each core's second thread, ..."""
    return sorted(allowed, key=lambda c: (_siblings(c).index(c) if c in _siblings(c) else 0, c))


def _pin_all_threads(cpu: int) -> int:
    """Move every thread of this process to `cpu` (sched_setaffinity on a tid moves that thread only). Returns how
    many threads were moved."""
    n = 0
    try:
        tids = [int(t) for t in os.listdir("/proc/self/task")]
    except OSError:
        tids = [0]
    for tid in tids:
        try:
            os.sched_setaffinity(tid, {cpu})
            n += 1
        except OSError:
            pass
    return n


def pin_this_process(data_dir: str | None = None) -> dict:
    """Claim and pin one CPU for this serving process (see the module docstring). Idempotent; never raises."""
    if STATE["cpu"] is not None:
        return STATE
    if os.environ.get("BARS_API_PIN_CPUS", "1").strip() == "0":
        STATE["reason"] = "disabled (BARS_API_PIN_CPUS=0)"
        _log.info("[bars-api] cpu pin: %s", STATE["reason"])
        return STATE
    if os.environ.get("BARS_API_ENABLED") != "1":
        STATE["reason"] = "not the bars-api service"      # a test or a tool entering the lifespan is never pinned
        return STATE
    if not hasattr(os, "sched_setaffinity"):
        STATE["reason"] = "no sched_setaffinity on this platform"
        return STATE
    try:
        allowed = sorted(os.sched_getaffinity(0))
        STATE["allowed"] = len(allowed)
        d = data_dir or os.environ.get("DATA_DIR", "/data")
        chosen = None
        for cpu in claim_order(allowed):
            fh = _try_lock(os.path.join(d, ".bars-cpu-%d.lock" % cpu))
            if fh is not None:
                _held.append(fh)
                chosen = cpu
                break
        if chosen is None:                      # more processes than CPUs: share, spread by pid
            chosen = allowed[os.getpid() % len(allowed)]
            STATE["shared"] = True
        moved = _pin_all_threads(chosen)
        STATE["cpu"] = chosen
        _log.info("[bars-api] cpu pin: pid %d -> cpu %d of %d allowed (%s; %d threads moved)", os.getpid(), chosen,
                  len(allowed), "SHARED: more processes than CPUs" if STATE["shared"] else "exclusive", moved)
    except Exception as e:  # noqa: BLE001 - serving unpinned beats not serving
        STATE["reason"] = "pin failed: %s: %s" % (type(e).__name__, e)
        _log.warning("[bars-api] cpu pin %s", STATE["reason"])
    return STATE


def _reset_for_tests() -> None:
    for fh in _held:
        try:
            fh.close()
        except OSError:
            pass
    _held.clear()
    STATE.update({"cpu": None, "shared": False, "reason": None, "allowed": None})

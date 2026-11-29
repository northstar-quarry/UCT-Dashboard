"""Pin bars-api's SERVING threads to one CPU of their own (Linux); background work keeps the other CPUs.

⭐ WHY (measured 2026-11-28, the Railway capacity bench, 32 vCPU, store fully in the page cache, ext4: not IO).
One bars-api process, closed-loop concurrency 1/4/16/32, ok req/s:
    all 32 cores (as production runs today) ........ 66 / 58 / 27 / 30     (the sqlite read itself 5 -> 297 ms)
    switch interval 5 ms, all cores ................ 44 / 50 / 22 / 22
    pinned to cpus 0-1 ............................. 44 / 76 / 57 / 52
    pinned to ONE cpu .............................. 59 / 98 / 107 / 96    (p50 14 / 32 / 132 / 315 ms)
Throughput FELL as concurrency rose: a multi-core GIL convoy among the request threads. With them on one CPU the GIL
hand-off is a plain context switch and throughput holds at the process's ceiling.

⛔ THREAD-LEVEL, NOT PROCESS-LEVEL (review of #3120, H1). The background jobs (boot install, R2 pull + zlib/tar,
adoption, the WAL checkpointer, sweeps, night jobs) are C work that releases the GIL and runs in PARALLEL with serving
today. Pinning the whole process would put all of it on the one serving CPU: serving ~2x slower for the whole job, the
jobs ~2x slower, more budget refusals. So:
  * `claim_serving()` at the start of the lifespan: claims a CPU (an flock on `<DATA_DIR>/.bars-cpu-<n>.lock`, held for
    the process's life, freed by the kernel when it dies) and pins THE CALLING THREAD ONLY (the event-loop thread);
    the anyio worker threads it creates later inherit it. CPU 0 is skipped (the kernel's and the supervisor's), then
    the first hardware thread of every core is tried before any sibling. No other thread is ever moved.
  * every background thread runs on the BACKGROUND SET (allowed CPUs minus the ones the serving threads claim; the
    full set in the single process): `background_thread()` makes its first line `sched_setaffinity(0, set)`, and
    `background_spawning()` puts the starting thread on the set while it starts threads in other modules (they
    inherit it), then puts it back.
DEFAULT OFF: armed by BARS_API_PIN_CPUS_ENABLED=1, only in the bars-api service (BARS_API_ENABLED=1). Logs and reports (on
/api/health) the allowed set vs the cgroup's cpuset.cpus.effective and cpu.max. Never raises.
"""
from __future__ import annotations

import concurrent.futures as _futures
import contextlib
import logging
import os
import threading

_log = logging.getLogger("uvicorn.error")

STATE: dict = {"cpu": None, "shared": False, "reason": None, "allowed": None, "background": None,
               "cgroup_cpuset": None, "cgroup_cpu_max": None}
_held = []          # the open lock file of the claimed CPU: kept for the process's life


def enabled() -> bool:
    return os.environ.get("BARS_API_PIN_CPUS_ENABLED") == "1" and os.environ.get("BARS_API_ENABLED") == "1"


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


def _read(path: str):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return None


def _siblings(cpu: int) -> list:
    """The hardware threads sharing `cpu`'s core (sysfs), or [cpu] when it cannot be read."""
    spec = _read("/sys/devices/system/cpu/cpu%d/topology/thread_siblings_list" % cpu)
    try:
        out = []
        for part in (spec or "").split(","):
            if "-" in part:
                a, b = part.split("-", 1)
                out += list(range(int(a), int(b) + 1))
            elif part:
                out.append(int(part))
        return sorted(out) or [cpu]
    except ValueError:
        return [cpu]


def claim_order(allowed) -> list:
    """The CPUs the serving threads claim, in order: CPU 0 skipped (unless it is all there is), then the first hardware
    thread of every core, then each core's second thread, ..."""
    cpus = [c for c in allowed if c != 0] or list(allowed)
    return sorted(cpus, key=lambda c: (_siblings(c).index(c) if c in _siblings(c) else 0, c))


def _serving_workers() -> int:
    try:
        from api.services import bars_api_roles
        return max(1, int(bars_api_roles.workers()))
    except Exception:  # noqa: BLE001
        return 1


def background_set(allowed=None) -> set:
    """Where background threads run: the allowed CPUs minus the ones the serving threads of this container claim
    (every process claims from the same order, so they are the first N of it); the full set in the single process."""
    if allowed is None:
        allowed = STATE["allowed"] if STATE["allowed"] is not None else os.sched_getaffinity(0)
    allowed = sorted(allowed)
    n = _serving_workers()
    if n <= 1:
        return set(allowed)
    rest = set(allowed) - set(claim_order(allowed)[:n])
    return rest or set(allowed)


def claim_serving(data_dir: str | None = None) -> dict:
    """Claim a CPU and pin THE CALLING THREAD (the event-loop thread) to it. Idempotent; never raises."""
    if STATE["cpu"] is not None:
        return STATE
    if not enabled():
        STATE["reason"] = "off (arm with BARS_API_PIN_CPUS_ENABLED=1 in the bars-api service)"
        return STATE
    if not hasattr(os, "sched_setaffinity"):
        STATE["reason"] = "no sched_setaffinity on this platform"
        return STATE
    try:
        allowed = sorted(os.sched_getaffinity(0))
        STATE["allowed"] = allowed
        STATE["cgroup_cpuset"] = _read("/sys/fs/cgroup/cpuset.cpus.effective")
        STATE["cgroup_cpu_max"] = _read("/sys/fs/cgroup/cpu.max")
        d = data_dir or os.environ.get("DATA_DIR", "/data")
        order = claim_order(allowed)
        chosen = None
        for cpu in order:
            fh = _try_lock(os.path.join(d, ".bars-cpu-%d.lock" % cpu))
            if fh is not None:
                _held.append(fh)
                chosen = cpu
                break
        if chosen is None:                      # more processes than CPUs: share, spread by pid
            chosen = order[os.getpid() % len(order)]
            STATE["shared"] = True
        os.sched_setaffinity(0, {chosen})       # THIS thread only (Linux: 0 = the calling thread)
        STATE["cpu"] = chosen
        STATE["background"] = sorted(background_set(allowed))
        _log.info("[bars-api] cpu pin: pid %d serving thread -> cpu %d (%s); background threads on %d cpus; "
                  "allowed %d %s; cgroup cpuset.cpus.effective=%s cpu.max=%s", os.getpid(), chosen,
                  "SHARED: more processes than CPUs" if STATE["shared"] else "exclusive", len(STATE["background"]),
                  len(allowed), _spec(allowed), STATE["cgroup_cpuset"], STATE["cgroup_cpu_max"])
    except Exception as e:  # noqa: BLE001 - serving unpinned beats not serving
        STATE["reason"] = "pin failed: %s: %s" % (type(e).__name__, e)
        _log.warning("[bars-api] cpu pin %s", STATE["reason"])
    return STATE


def _spec(cpus) -> str:
    cpus = sorted(cpus)
    if not cpus:
        return "[]"
    return "%d-%d" % (cpus[0], cpus[-1]) if cpus == list(range(cpus[0], cpus[-1] + 1)) else ",".join(map(str, cpus))


def to_background() -> None:
    """Put THE CALLING THREAD on the background set (a background thread's first line). No-op when not armed."""
    if STATE["cpu"] is None or not STATE["background"]:
        return
    try:
        os.sched_setaffinity(0, set(STATE["background"]))
    except OSError:
        pass


@contextlib.contextmanager
def background_spawning():
    """While inside: the calling (serving) thread sits on the background set, so every thread it starts (here or in
    another module) inherits that set; on exit it is back on its serving CPU."""
    if STATE["cpu"] is None or not STATE["background"]:
        yield
        return
    to_background()
    try:
        yield
    finally:
        try:
            os.sched_setaffinity(0, {STATE["cpu"]})
        except OSError:
            pass


def background_thread(target, name: str, args=(), daemon: bool = True) -> threading.Thread:
    """THE spawn helper for bars-api's background threads: the thread's first act is to leave the serving CPU."""
    def _run():
        to_background()
        target(*args)
    return threading.Thread(target=_run, daemon=daemon, name=name)   # census: the helper itself


def BackgroundThread(*args, **kwargs):  # noqa: N802 - a drop-in for the `threading.Thread(...)` it replaces
    """`threading.Thread(...)`, same arguments, whose target first leaves the serving CPU (review of #3120, M1: work
    spawned LAZILY from a request thread would otherwise inherit the serving CPU). Every thread a bars-api module starts
    goes through this or `background_thread()`; `tools/bars_spawn_census.py` is the census.

    `threading.Thread` is looked up AT CALL TIME (a test that swaps it keeps working), and while the pin is not armed
    the target is passed through untouched (the same object), so an unarmed process behaves exactly as before."""
    target = kwargs.get("target")
    if target is not None and STATE["cpu"] is not None:
        def _run(*a, **k):
            to_background()
            return target(*a, **k)
        kwargs["target"] = _run
    return threading.Thread(*args, **kwargs)


def BackgroundTimer(interval, function, args=None, kwargs=None):  # noqa: N802 - drop-in for threading.Timer
    """`threading.Timer(...)`, same arguments, whose function first leaves the serving CPU (armed only)."""
    if STATE["cpu"] is not None:
        inner = function

        def function(*a, **k):  # noqa: F811 - the wrapped callable
            to_background()
            return inner(*a, **k)
    return threading.Timer(interval, function, args=args, kwargs=kwargs)


def _initializer(chain=None):
    def _init(*args):
        to_background()
        if chain is not None:
            chain(*args)
    return _init


def BackgroundExecutor(*args, initializer=None, initargs=(), **kwargs):  # noqa: N802 - drop-in for ThreadPoolExecutor
    """`ThreadPoolExecutor(...)`, same arguments, whose worker threads leave the serving CPU as they start: the
    initializer runs `to_background()` (a no-op until the pin is armed; checked when each worker STARTS, so a pool
    built at import time, before the claim, still moves its lazily-started workers), then the caller's initializer."""
    return _futures.ThreadPoolExecutor(*args, initializer=_initializer(initializer), initargs=initargs, **kwargs)


def report() -> dict:
    return {k: STATE.get(k) for k in ("cpu", "shared", "allowed", "background", "reason", "cgroup_cpuset",
                                      "cgroup_cpu_max")}


def _reset_for_tests() -> None:
    for fh in _held:
        try:
            fh.close()
        except OSError:
            pass
    _held.clear()
    STATE.update({"cpu": None, "shared": False, "reason": None, "allowed": None, "background": None,
                  "cgroup_cpuset": None, "cgroup_cpu_max": None})

"""The nightly seed build's packs, built in parallel by forked children (2026-12-09).

WHY. The build (`ffseed.build`) packed its timeframes one after another on ONE Python thread: 1m, its ext pack, 5m,
its ext, 15m, 30m, 60m, D (each with an ext pack), W, M. Fourteen packs took 1h45m to 3h42m a night (12-06..12-09), so
the build published between 23:59 and 00:53 ET while the intraday pass ends ~21:11 ET. The `worker` service has 32 vCPU
and 32 GB (Railway's plan limit, no override; `railway metrics`: CPU limit 32.0, memory limit 32.0 GB) and used 1.5
vCPU on average during the 12-09 build. The packs are independent of each other: each is one `build_tf` call over the
store, read-only.

HOW. One task per pack (main and ext, per timeframe), run in a pool of FORKED children:

  * FORK, so a child is the parent's exact state at the fork: the corporate-action metadata cache
    (`bars_sanitize._META_CACHE`), every other in-process cache the serve formatter reads (`bars_fetch`,
    `date_bar_keys`, `intraday_grid`...), and the build's own closures (`read`, the completeness proofs, the W / M
    split list). Nothing is restated or re-read in a child, so a child's pack is the bytes the parent would have
    built (tests/test_ffseed_parallel.py builds both from one store and compares every byte).
  * The children are forked from a FRESH thread that never opened the store, so no child inherits a SQLite
    connection (`bars_sqlite` keeps one per thread): each child opens its own, and only reads.
  * `gc.freeze()` around the fork keeps the parent's objects out of a child's collections, so the children share
    the parent's pages instead of copying them.
  * A child runs at a lower priority (`nice`) and is the kernel's first choice under memory pressure
    (`oom_score_adj`), so the worker's own jobs keep their headroom and an out-of-memory kill takes a child, not
    the worker.

THE PARENT stays the only writer: it consumes the results in the build's own order (main pack, its hand-over, its
ext pack, then the next timeframe), so the manifest, the refusals, the uploads and the deltas are what the serial
build produced, and the manifest still goes up only after every pack (`ffseed.build_and_publish`). No partial build is
ever published.

FAILING SAFE. When the pool cannot start, a child dies (BrokenProcessPool: an OOM kill), or a pack does not come back
within `FFSEED_PARALLEL_PACK_TIMEOUT` seconds of being waited for, the pool is shut down and that pack and every one
after it are built in the parent, serially, as before. An exception raised BY `build_tf` in a child is re-raised in
the parent exactly where the serial build would have raised it.

SIZE. `pool_size` = min(`FFSEED_PARALLEL_MAX` (default 6), the CPU quota (cgroup `cpu.max`) minus
`FFSEED_PARALLEL_CPU_RESERVE` (default 8), the memory the cgroup has left (`memory.max` - `anon` -
`FFSEED_PARALLEL_MEM_RESERVE_MB`) over a child's estimate (its share of the parent's RSS + its working set), the
number of packs). 1 = serial (also wherever `fork` is unavailable). `FFSEED_PARALLEL_MAX=1` turns it off.
"""
from __future__ import annotations

import contextlib
import contextvars
import gc
import logging
import multiprocessing
import os
import threading
import time
import warnings
from concurrent.futures import BrokenExecutor, CancelledError, ProcessPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from typing import Any, Callable, Dict, List, Optional, Tuple

log = logging.getLogger("api.services.ffseed")

_CGROUP = "/sys/fs/cgroup"


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default


# --------------------------------------------------------------------------------------------
# what the container allows (live cgroup v2 numbers)
# --------------------------------------------------------------------------------------------

def _read(path: str) -> Optional[str]:
    try:
        with open(path, encoding="ascii") as fh:
            return fh.read().strip()
    except Exception:  # noqa: BLE001
        return None


def cpu_quota(root: str = _CGROUP) -> Optional[float]:
    """vCPUs the cgroup's `cpu.max` allows ("3200000 100000" = 32.0), None when unlimited or unreadable."""
    raw = _read(os.path.join(root, "cpu.max"))
    try:
        quota, period = raw.split()[:2]
        if quota == "max":
            return None
        return float(quota) / float(period)
    except Exception:  # noqa: BLE001
        return None


def mem_limit_mb(root: str = _CGROUP) -> Optional[float]:
    """The cgroup's `memory.max` in MB, else the machine's MemTotal, else None."""
    raw = _read(os.path.join(root, "memory.max"))
    if raw and raw != "max":
        try:
            return int(raw) / 1048576
        except ValueError:
            pass
    for line in (_read("/proc/meminfo") or "").splitlines():
        if line.startswith("MemTotal:"):
            try:
                return int(line.split()[1]) / 1024
            except (IndexError, ValueError):
                return None
    return None


def mem_anon_mb(root: str = _CGROUP) -> Optional[float]:
    """The cgroup's anonymous memory (`memory.stat` anon) in MB: what is in use and not page cache."""
    for line in (_read(os.path.join(root, "memory.stat")) or "").splitlines():
        if line.startswith("anon "):
            try:
                return int(line.split()[1]) / 1048576
            except (IndexError, ValueError):
                return None
    return None


def self_rss_mb() -> Optional[float]:
    for line in (_read("/proc/self/status") or "").splitlines():
        if line.startswith("VmRSS:"):
            try:
                return int(line.split()[1]) / 1024
            except (IndexError, ValueError):
                return None
    return None


def fork_available() -> bool:
    try:
        return "fork" in multiprocessing.get_all_start_methods()
    except Exception:  # noqa: BLE001
        return False


def pool_size(n_tasks: int, *, cpus: Optional[float] = None, limit_mb: Optional[float] = None,
              anon_mb: Optional[float] = None, rss_mb: Optional[float] = None,
              forkable: Optional[bool] = None) -> Tuple[int, dict]:
    """(children, why). The numbers default to the live cgroup's; tests pass their own. 1 = build serially."""
    cap = _env_int("FFSEED_PARALLEL_MAX", 6)
    cpu_reserve = _env_int("FFSEED_PARALLEL_CPU_RESERVE", 8)
    mem_reserve = _env_int("FFSEED_PARALLEL_MEM_RESERVE_MB", 6144)
    work_mb = _env_int("FFSEED_PARALLEL_CHILD_WORK_MB", 1536)       # one pack's working set (D: ~18.5M bars)
    cow = _env_float("FFSEED_PARALLEL_CHILD_COW", 0.5)              # the share of the parent's RSS a child copies
    forkable = fork_available() if forkable is None else forkable
    cpus = cpus if cpus is not None else (cpu_quota() or float(os.cpu_count() or 1))
    limit_mb = limit_mb if limit_mb is not None else mem_limit_mb()
    anon_mb = anon_mb if anon_mb is not None else (mem_anon_mb() or self_rss_mb() or 0.0)
    rss_mb = rss_mb if rss_mb is not None else (self_rss_mb() or 0.0)
    by_cpu = int(cpus) - cpu_reserve
    child_mb = rss_mb * cow + work_mb
    by_mem = int((limit_mb - anon_mb - mem_reserve) // child_mb) if limit_mb else 1   # unknown memory: serial
    n = max(1, min(cap, by_cpu, by_mem, n_tasks))
    if not forkable:
        n = 1
    why = {"cap": cap, "by_cpu": by_cpu, "by_mem": by_mem, "tasks": n_tasks, "fork": forkable,
           "cpus": round(cpus, 1), "limit_mb": round(limit_mb or 0), "anon_mb": round(anon_mb),
           "rss_mb": round(rss_mb), "child_mb": round(child_mb)}
    return n, why


# --------------------------------------------------------------------------------------------
# who may build in parallel: the nightly path only
# --------------------------------------------------------------------------------------------

_NIGHTLY: contextvars.ContextVar = contextvars.ContextVar("ffseed_parallel_nightly", default=False)


@contextlib.contextmanager
def nightly_packs():
    """Within this context `ffseed.build` sizes a pool (`pool_size`); outside it (every other caller, every test that
    does not ask) it builds serially, exactly as before."""
    token = _NIGHTLY.set(True)
    try:
        yield
    finally:
        _NIGHTLY.reset(token)


def workers_for(n_tasks: int) -> int:
    if not _NIGHTLY.get():
        return 1
    try:
        n, why = pool_size(n_tasks)
    except Exception:  # noqa: BLE001 - a sizing that cannot be read: serial
        log.exception("[ffseed] parallel packs: the pool could not be sized (building serially)")
        return 1
    log.info("[ffseed] parallel packs: %d children for %d packs %s", n, n_tasks, why)
    return n


# --------------------------------------------------------------------------------------------
# the pool
# --------------------------------------------------------------------------------------------

#: The packs of the pool being forked: key -> (build_tf args, kwargs, does it feed the `absent` claim?). Set only for
#: the fork (under `_FORK_LOCK`); a child reads its task from its copy, so only the key crosses the pipe and closures
#: never need pickling.
_SPECS: Dict[str, Tuple[tuple, dict, bool]] = {}
_FORK_LOCK = threading.Lock()

#: The longest pack first (the 12-09 seconds: an ext pack holds ~2.4x the main pack's symbols), so the pool's last
#: pack to finish is a short one. Unknown keys go last.
PACK_WEIGHT = {"ext/15": 1780, "ext/5": 1733, "D": 1325, "ext/1": 1278, "5": 1251, "15": 1110, "1": 1086,
               "ext/D": 650, "30": 616, "ext/60": 592, "ext/30": 581, "W": 500, "60": 463, "M": 340}

#: What the last pool did (tests and logs): children's pids, packs built in children / in the parent, why it stopped.
LAST: Dict[str, Any] = {}


def _child_init() -> None:
    try:
        os.nice(_env_int("FFSEED_PARALLEL_NICE", 5))
    except Exception:  # noqa: BLE001
        pass
    try:
        with open("/proc/self/oom_score_adj", "w", encoding="ascii") as fh:
            fh.write(str(_env_int("FFSEED_PARALLEL_OOM_SCORE_ADJ", 500)))
    except Exception:  # noqa: BLE001
        pass


def _run_spec(spec: Tuple[tuple, dict, bool]) -> Tuple[bytes, dict, Optional[set]]:
    from api.services import ffseed
    args, kw, claim = spec
    packed = set() if claim else None
    data, stats = ffseed.build_tf(*args, packed=packed, **kw)
    return data, stats, packed


def _child_task(key: str):
    data, stats, packed = _run_spec(_SPECS[key])
    return data, stats, packed, os.getpid()


class PackPool:
    """`get(key)` -> (pack bytes, stats, the symbols it adds to the `absent` claim or None). Built by forked children
    when `workers` > 1, else (and after any failure of the pool) in the parent at the moment it is asked for: the
    serial build, unchanged."""

    def __init__(self, specs: Dict[str, Tuple[tuple, dict, bool]], workers: int):
        self._specs = dict(specs)
        self._ex: Optional[ProcessPoolExecutor] = None
        self._futs: Dict[str, Any] = {}
        self.workers = workers
        LAST.clear()
        LAST.update({"workers": workers, "pids": set(), "in_child": [], "in_parent": [], "stopped": None})
        if workers > 1 and len(specs) > 1:
            self._start(sorted(specs, key=lambda k: -PACK_WEIGHT.get(k, 0)))

    def _start(self, order: List[str]) -> None:
        box: Dict[str, Any] = {}

        def fork_here():
            # A FRESH THREAD: it never opened the store, so the children inherit no SQLite connection (thread-local).
            gc.freeze()
            try:
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", DeprecationWarning)      # "multi-threaded, use of fork()"
                    ex = ProcessPoolExecutor(max_workers=self.workers, mp_context=multiprocessing.get_context("fork"),
                                             initializer=_child_init)
                    # with `fork` every child is started on the first submit, from this thread
                    box["futs"] = {k: ex.submit(_child_task, k) for k in order}
                    box["ex"] = ex
            except BaseException as e:  # noqa: BLE001
                box["err"] = e
            finally:
                gc.unfreeze()

        with _FORK_LOCK:
            _SPECS.clear()
            _SPECS.update(self._specs)
            try:
                t = threading.Thread(target=fork_here, name="ffseed-fork", daemon=True)
                t.start()
                t.join()
            finally:
                _SPECS.clear()                  # the children hold their copy
        if "err" in box:
            log.error("[ffseed] parallel packs: the pool did not start (%s): building serially", box["err"])
            LAST["stopped"] = f"start: {type(box['err']).__name__}"
            return
        self._ex, self._futs = box["ex"], box["futs"]

    def get(self, key: str) -> Tuple[bytes, dict, Optional[set]]:
        fut = self._futs.pop(key, None)
        if fut is not None and self._ex is not None:
            timeout = _env_float("FFSEED_PARALLEL_PACK_TIMEOUT", 3600.0)
            try:
                data, stats, packed, pid = fut.result(timeout=timeout)
                LAST["pids"].add(pid)
                LAST["in_child"].append(key)
                return data, stats, packed
            except (BrokenExecutor, FutureTimeout, CancelledError) as e:
                log.error("[ffseed] parallel packs: %s did not come back (%s: %s): the pool is stopped and this pack "
                          "and every later one are built here, serially", key, type(e).__name__, e)
                LAST["stopped"] = f"{key}: {type(e).__name__}"
                self.close()
        LAST["in_parent"].append(key)
        return _run_spec(self._specs[key])

    def finish(self) -> None:
        """The build is over (published, refused or raised): stop any child still running, drop the specs."""
        self.close()
        self._specs.clear()

    def close(self) -> None:
        ex, self._ex = self._ex, None
        self._futs.clear()
        if ex is None:
            return
        procs = list((getattr(ex, "_processes", None) or {}).values())
        try:
            ex.shutdown(wait=False, cancel_futures=True)
        except Exception:  # noqa: BLE001
            pass
        for p in procs:
            try:
                if p.is_alive():
                    p.terminate()
            except Exception:  # noqa: BLE001
                pass
        deadline = time.monotonic() + 10
        for p in procs:
            try:
                p.join(max(0.0, deadline - time.monotonic()))
            except Exception:  # noqa: BLE001
                pass

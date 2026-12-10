"""The nightly seed build's packs, built in parallel by clean child processes (2026-12-09).

WHY. The build (`ffseed.build`) packed its timeframes one after another on ONE Python thread: 1m, its ext pack, 5m,
its ext, 15m, 30m, 60m, D (each with an ext pack), W, M. Fourteen packs took 1h45m to 3h42m a night (12-06..12-09), so
the build published between 23:59 and 00:53 ET while the intraday pass ends ~21:11 ET. The `worker` service has 32 vCPU
and 32 GB (Railway's plan limit, no override; `railway metrics`: CPU limit 32.0, memory limit 32.0 GB) and used 1.5
vCPU on average during the 12-09 build. The packs are independent: each is one `build_tf` call over the store,
read-only.

HOW: SAFE BY CONSTRUCTION. One task per pack (main and ext, per timeframe), each in a CLEAN child process:
`python -m api.services.ffseed_pack_child` (api/services/ffseed_pack_child.py), started fresh, never forked.

  * Nothing is inherited but the environment: no thread, no lock held by another thread (the metadata cache's lock
    that /api/bars takes, the store's and the live store's locks, SQLite's own mutexes), no open SQLite connection, no
    signal handler (the child also resets SIGTERM / SIGINT to the default, so a stop always stops it). Not even the
    worker's `__main__`: a `multiprocessing` 'spawn' child re-imports `api.worker_main` (its logging setup, every
    module it imports) in every child; a `-m` child imports only what the pack needs.
  * What the serve formatter reads from memory is HANDED OVER, not inherited: the corporate-action metadata cache
    (`bars_sanitize._META_CACHE`, without which a daily is sanitized on the metadata-free path) is written ONCE per
    build to a read-only snapshot file, and each child loads it before its first read. The store path goes with it.
  * The parent AUDITS every child's pack before using it: it builds a sample of the pack's symbols itself (every
    symbol the build's split lists name, and `FFSEED_PARALLEL_AUDIT` (12) more drawn with a per-build seed) and compares each one's trailer entry and served bars with the child's. One
    difference and the child's pack is discarded and the pack is built in the parent. So in-process state the
    snapshot does not carry can cost time, never bytes.
  * A child runs at a lower priority (`nice`) and is the kernel's first choice under memory pressure
    (`oom_score_adj`), so the worker's own jobs keep their headroom and an out-of-memory kill takes a child.

THE PARENT stays the only writer: it consumes the packs in the build's own order (main pack, its hand-over, its ext
pack, then the next timeframe), so the manifest, the refusals, the uploads and the deltas are the serial build's, and
the manifest still goes up only after every pack (`ffseed.build_and_publish`). No partial build is ever published.

FAILING SAFE. A child that exits without its pack (an exception, an OOM kill), or overruns its pack's time
(`timeout_for`: `FFSEED_PARALLEL_TIMEOUT_FACTOR` x the pack's logged seconds, at least
`FFSEED_PARALLEL_TIMEOUT_FLOOR`), is stopped (SIGTERM, then SIGKILL after `FFSEED_PARALLEL_KILL_AFTER` s), no new
child is started, and every pack no child finished is built in the parent, serially, as before. Packs children
finished are kept. A real error in a pack's build is then raised by the parent, where the serial build raised it.

SIZE. `pool_size` = min(`FFSEED_PARALLEL_MAX` (default 6), the CPU quota (cgroup `cpu.max`) minus
`FFSEED_PARALLEL_CPU_RESERVE` (default 8), the memory the cgroup has left (`memory.max` - `anon` -
`FFSEED_PARALLEL_MEM_RESERVE_MB`) over one child's (its own interpreter and modules, `CHILD_BASE_MB`, measured on the
test store, + one pack's working set), the number of packs). The cgroup files unreadable or unlimited (cpu.max or
memory.max "max"): 1 (serial), never the host's totals. `FFSEED_PARALLEL_MAX=1` turns it off. Each child's peak RSS is logged with its pack.
"""
from __future__ import annotations

import contextlib
import contextvars
import hashlib
import logging
import os
import pickle
import random
import shutil
import subprocess
import sys
import tempfile
import threading
import time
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
# what the container allows (live cgroup v2 numbers; unreadable = serial)
# --------------------------------------------------------------------------------------------

def _read(path: str) -> Optional[str]:
    try:
        with open(path, encoding="ascii") as fh:
            return fh.read().strip()
    except Exception:  # noqa: BLE001
        return None


def cpu_quota(root: str = _CGROUP) -> Tuple[bool, Optional[float]]:
    """(readable?, vCPUs `cpu.max` allows: "3200000 100000" = 32.0, None when "max": no quota, so serial)."""
    raw = _read(os.path.join(root, "cpu.max"))
    if not raw:
        return False, None
    try:
        quota, period = raw.split()[:2]
        return True, (None if quota == "max" else float(quota) / float(period))
    except Exception:  # noqa: BLE001
        return False, None


def mem_limit_mb(root: str = _CGROUP) -> Optional[float]:
    """The cgroup's `memory.max` in MB; None when unreadable OR unlimited ("max"): never the host's total."""
    raw = _read(os.path.join(root, "memory.max"))
    try:
        return int(raw) / 1048576 if raw and raw != "max" else None
    except ValueError:
        return None


def mem_anon_mb(root: str = _CGROUP) -> Optional[float]:
    """The cgroup's anonymous memory (`memory.stat` anon) in MB: in use and not page cache."""
    for line in (_read(os.path.join(root, "memory.stat")) or "").splitlines():
        if line.startswith("anon "):
            try:
                return int(line.split()[1]) / 1048576
            except (IndexError, ValueError):
                return None
    return None


#: A child's own footprint before its pack: a fresh interpreter with the bars modules imported and the metadata
#: snapshot loaded. MEASURED: the largest peak RSS of a child on the test store (tests/test_ffseed_parallel.py
#: `test_parallel_packs_are_byte_identical_to_the_serial_build` reports it): 253 MB (CI, 2026-12-09), with 2x headroom.
#: A production pack's own working set is `FFSEED_PARALLEL_CHILD_WORK_MB` on top; each child logs its real peak.
CHILD_BASE_MB = 512


def pool_size(n_tasks: int, *, root: str = _CGROUP, cpus: Optional[float] = None, limit_mb: Optional[float] = None,
              anon_mb: Optional[float] = None) -> Tuple[int, dict]:
    """(children, why). The numbers default to the live cgroup's; tests pass their own. 1 = build serially."""
    cap = _env_int("FFSEED_PARALLEL_MAX", 6)
    cpu_reserve = _env_int("FFSEED_PARALLEL_CPU_RESERVE", 8)
    mem_reserve = _env_int("FFSEED_PARALLEL_MEM_RESERVE_MB", 6144)
    child_mb = (_env_int("FFSEED_PARALLEL_CHILD_BASE_MB", CHILD_BASE_MB)
                + _env_int("FFSEED_PARALLEL_CHILD_WORK_MB", 1536))      # one pack's working set (D: ~18.5M bars)
    if cpus is None:
        # (review of #4379) "max" is serial like an unreadable file, never the host's core count (48 on the worker)
        cpus = cpu_quota(root)[1]
    limit_mb = limit_mb if limit_mb is not None else mem_limit_mb(root)
    anon_mb = anon_mb if anon_mb is not None else mem_anon_mb(root)
    why: Dict[str, Any] = {"cap": cap, "tasks": n_tasks, "cpus": cpus, "limit_mb": round(limit_mb) if limit_mb else None,
                           "anon_mb": round(anon_mb) if anon_mb is not None else None, "child_mb": child_mb}
    if cpus is None or limit_mb is None or anon_mb is None:
        why["serial"] = "the cgroup's cpu.max / memory.max / memory.stat cannot be read, or is unlimited"
        return 1, why
    why["by_cpu"] = by_cpu = int(cpus) - cpu_reserve
    why["by_mem"] = by_mem = int((limit_mb - anon_mb - mem_reserve) // child_mb)
    return max(1, min(cap, by_cpu, by_mem, n_tasks)), why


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
# the arguments a child receives (picklable stand-ins for the build's closures)
# --------------------------------------------------------------------------------------------

class Const:
    """`lambda *_: value`, picklable (the W / M split list the build read once)."""

    def __init__(self, value):
        self.value = value

    def __call__(self, *_a, **_k):
        return self.value


class OneMin:
    """The 1m proof (`ffseed_onemin.known_complete(asof)`). The parent calls the one it loaded; a child loads its own
    from the same ledger (the closure itself is never sent)."""

    def __init__(self, asof, loaded: Optional[Callable[[str], bool]] = None):
        self.asof = asof
        self._fn = loaded

    def __getstate__(self):
        return {"asof": self.asof, "_fn": None}

    def __call__(self, sym: str) -> bool:
        if self._fn is None:
            from api.services import ffseed_onemin
            self._fn = ffseed_onemin.known_complete(self.asof)
        return self._fn(sym)


# --------------------------------------------------------------------------------------------
# the pool
# --------------------------------------------------------------------------------------------

#: The 12-09 seconds of each pack (the slowest night; an ext pack holds ~2.4x the main pack's symbols, and its time
#: includes the main pack's upload). The longest is started first, and each pack's time limit is derived from it.
PACK_WEIGHT = {"ext/15": 1780, "ext/5": 1733, "D": 1325, "ext/1": 1278, "5": 1251, "15": 1110, "1": 1086,
               "ext/D": 650, "30": 616, "ext/W": 600, "ext/60": 592, "ext/30": 581, "W": 500, "ext/M": 500, "60": 463,
               "M": 340}     # (ext/W, ext/M: estimates until a build logs them, FFSEED_WM_EXT)


def timeout_for(key: str) -> float:
    """A pack's time limit: `FFSEED_PARALLEL_TIMEOUT_FACTOR` (3) x its logged seconds, at least the floor (900 s)."""
    return max(_env_float("FFSEED_PARALLEL_TIMEOUT_FLOOR", 900.0),
               _env_float("FFSEED_PARALLEL_TIMEOUT_FACTOR", 3.0) * PACK_WEIGHT.get(key, 1780))


#: What the last pool did (tests and logs).
LAST: Dict[str, Any] = {}


def _write_meta_snapshot(path: str) -> int:
    """The metadata cache, ONCE, to a read-only file: [(key, value, expires_at)]. Returns the entries written."""
    from api.services import bars_sanitize
    items = list(bars_sanitize._META_CACHE.items_with_expiry())
    with open(path, "wb") as fh:
        pickle.dump(items, fh, protocol=pickle.HIGHEST_PROTOCOL)
    os.chmod(path, 0o444)
    return len(items)


def _repo_root() -> str:
    import api
    return os.path.dirname(os.path.dirname(os.path.abspath(api.__file__)))


def _run_spec(spec: Tuple[tuple, dict, bool]) -> Tuple[bytes, dict, Optional[set]]:
    from api.services import ffseed
    args, kw, claim = spec
    packed = set() if claim else None
    data, stats = ffseed.build_tf(*args, packed=packed, **kw)
    return data, stats, packed


def audit_sample(syms: List[str], n: int, seed: str, must: frozenset = frozenset()) -> List[str]:
    """The symbols an audit rebuilds: EVERY one of `syms` the build's split lists name (`must`: where a basis step makes
    a child's missing state show), and `n` more drawn with a seed that changes with every build and pack (`seed`), so
    no symbol is never looked at."""
    named = [s for s in syms if str(s).upper() in must]
    rest = [s for s in syms if str(s).upper() not in must]
    rng = random.Random(int.from_bytes(hashlib.sha256(seed.encode()).digest()[:8], "big"))
    return named + (rng.sample(rest, min(max(0, n), len(rest))) if rest else [])


def _audit(spec: Tuple[tuple, dict, bool], data: bytes, n: int, key: str = "",
           must: frozenset = frozenset()) -> Optional[str]:
    """Rebuild the pack's `audit_sample` here and compare each symbol with the child's pack: None when every one is
    the same (in the pack or not, its trailer entry but the offset, its partial / rth_whole mark, its served bars)."""
    from api.services import ffseed
    from api.services import ffseed_format as fmt
    args, kw, _claim = spec
    sample = audit_sample(list(args[1]), n, f"{args[3]}/{key}", must)     # args[3]: the build id
    if not sample:
        return None
    mine, _st = ffseed.build_tf(args[0], sample, *args[2:], packed=None, **kw)
    a, b = fmt.read_trailer(data), fmt.read_trailer(mine)
    for sym in sample:
        s = str(sym)
        ea, eb = a["symbols"].get(s), b["symbols"].get(s)
        if (ea is None) != (eb is None):
            return f"{s}: in the child's pack {ea is not None}, in the parent's {eb is not None}"
        if ea is None:
            continue
        da = {k: v for k, v in zip(fmt.ENTRY_FIELDS, ea) if k != "off"}
        db = {k: v for k, v in zip(fmt.ENTRY_FIELDS, eb) if k != "off"}
        if da != db:
            return f"{s}: trailer entry {da} != {db}"
        for mark in ("partial", "rth_whole"):
            if (s in (a.get(mark) or [])) != (s in (b.get(mark) or [])):
                return f"{s}: {mark} differs"
        if (a.get("series_from") or {}).get(s) != (b.get("series_from") or {}).get(s):
            return f"{s}: series_from differs"
        if fmt.read_served(data, s, a) != fmt.read_served(mine, s, b):
            return f"{s}: served bars differ"
    return None


class _ProcView:
    """The scheduler's running children, readable from its exception handler."""

    def __init__(self, running: Dict[str, Tuple[subprocess.Popen, float]]):
        self._r = running

    def values(self):
        return [p for p, _t in self._r.values()]


class PackPool:
    """`get(key)` -> (pack bytes, stats, the symbols it adds to the `absent` claim or None). Built by clean child
    processes when `workers` > 1 (audited), else (and for every pack no child finished) in the parent at the moment
    it is asked for: the serial build, unchanged."""

    def __init__(self, specs: Dict[str, Tuple[tuple, dict, bool]], workers: int, audit_must: frozenset = frozenset()):
        self._specs = dict(specs)
        self.workers = workers
        self._must = frozenset(str(s).upper() for s in audit_must)
        self._cv = threading.Condition()
        self._done: Dict[str, str] = {}               # key -> "ok" | why no child built it
        self._file: Dict[str, int] = {}               # key -> its task / out file number
        self._halt = False
        self._closed = False
        self._dir: Optional[str] = None
        self._thread: Optional[threading.Thread] = None
        self._running = _ProcView({})
        LAST.clear()
        LAST.update({"workers": workers, "pids": set(), "in_child": [], "in_parent": [], "failed": {},
                     "rss_mb": {}, "audit": {}, "stopped": None})
        if workers > 1 and len(specs) > 1:
            try:
                self._start()
            except Exception as e:  # noqa: BLE001
                log.exception("[ffseed] parallel packs: the pool did not start (building serially)")
                LAST["stopped"] = f"start: {type(e).__name__}: {e}"
                self._thread = None
                self._cleanup()

    # ---- the children
    def _start(self) -> None:
        blobs = {}
        for k, spec in self._specs.items():
            try:
                blobs[k] = pickle.dumps((k, spec), protocol=pickle.HIGHEST_PROTOCOL)
            except Exception as e:  # noqa: BLE001 - a caller's own closure: this build is serial
                log.info("[ffseed] parallel packs: %s cannot be sent to a child (%s): building serially", k, e)
                LAST["stopped"] = f"unpicklable: {k}"
                return
        from api.services import bars_sqlite
        self._dir = tempfile.mkdtemp(prefix="ffseed-packs-")
        meta = os.path.join(self._dir, "meta.pkl")
        n_meta = _write_meta_snapshot(meta)
        with open(os.path.join(self._dir, "state.pkl"), "wb") as fh:
            pickle.dump({"db_path": bars_sqlite._DB_PATH, "meta": meta, "sys_path": list(sys.path)}, fh)
        for i, (k, blob) in enumerate(blobs.items()):
            with open(os.path.join(self._dir, f"task-{i}.pkl"), "wb") as fh:
                fh.write(blob)
            self._file[k] = i
        log.info("[ffseed] parallel packs: %d children, %d packs, metadata snapshot of %d entries", self.workers,
                 len(blobs), n_meta)
        self._thread = threading.Thread(target=self._schedule, name="ffseed-packs", daemon=True)
        self._thread.start()

    def _launch(self, key: str) -> subprocess.Popen:
        i = self._file[key]
        root = _repo_root()
        env = dict(os.environ)
        env["PYTHONPATH"] = root + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        return subprocess.Popen(
            [sys.executable, "-m", "api.services.ffseed_pack_child", self._dir, f"task-{i}.pkl", f"out-{i}.pkl"],
            cwd=root, env=env, stdin=subprocess.DEVNULL, close_fds=True)

    @staticmethod
    def _stop(p: subprocess.Popen) -> None:
        """SIGTERM, then SIGKILL when it is still there after `FFSEED_PARALLEL_KILL_AFTER` seconds."""
        grace = _env_float("FFSEED_PARALLEL_KILL_AFTER", 10.0)
        try:
            p.terminate()
            p.wait(grace)
        except subprocess.TimeoutExpired:
            p.kill()
            try:
                p.wait(grace)
            except subprocess.TimeoutExpired:
                log.error("[ffseed] parallel packs: child %s survived SIGKILL", p.pid)
        except Exception:  # noqa: BLE001
            pass

    def _schedule(self) -> None:
        """(review of #4379) Never leaves a pack unanswered: an exception here stops every child and hands every pack
        no child finished to the parent."""
        try:
            self._schedule_loop()
        except BaseException as e:  # noqa: BLE001
            log.exception("[ffseed] parallel packs: the scheduler failed")
            self._halt = True
            for p in list(self._running.values()):
                self._stop(p)
            for k in self._file:
                if k not in self._done:
                    self._finish(k, f"the scheduler failed: {type(e).__name__}: {e}")

    def _schedule_loop(self) -> None:
        queue = sorted(self._file, key=lambda k: -PACK_WEIGHT.get(k, 0))
        running: Dict[str, Tuple[subprocess.Popen, float]] = {}
        self._running = _ProcView(running)
        while queue or running:
            if self._closed:
                for k, (p, _t) in list(running.items()):
                    self._stop(p)
                    self._finish(k, "stopped: the build ended")
                for k in queue:
                    self._finish(k, "not started: the build ended")
                return
            while queue and not self._halt and len(running) < self.workers:
                k = queue.pop(0)
                try:
                    running[k] = (self._launch(k), time.monotonic())
                except Exception as e:  # noqa: BLE001
                    self._halt = True
                    self._finish(k, f"not started: {type(e).__name__}: {e}")
            if self._halt and queue:
                for k in queue:
                    self._finish(k, "not started: the pool was halted")
                queue = []
            for k, (p, t0) in list(running.items()):
                rc = p.poll()
                if rc is None and time.monotonic() - t0 > timeout_for(k):
                    self._stop(p)
                    del running[k]
                    self._halt = True
                    self._finish(k, f"timeout after {timeout_for(k):.0f}s")
                elif rc is not None:
                    del running[k]
                    if rc == 0 and os.path.exists(os.path.join(self._dir, f"out-{self._file[k]}.pkl")):
                        self._finish(k, "ok")
                    else:
                        self._halt = True
                        self._finish(k, f"exit {rc}")
            time.sleep(0.2)

    def _finish(self, key: str, how: str) -> None:
        if how != "ok":
            log.error("[ffseed] parallel packs: %s was not built by a child (%s): it is built here, serially; no new "
                      "child is started", key, how)
            LAST["failed"][key] = how
            LAST["stopped"] = LAST["stopped"] or f"{key}: {how}"
        with self._cv:
            self._done[key] = how
            self._cv.notify_all()

    # ---- the parent
    def get(self, key: str) -> Tuple[bytes, dict, Optional[set]]:
        if self._thread is not None and key in self._file:
            with self._cv:
                while key not in self._done:
                    if not self._thread.is_alive():         # a scheduler that is gone answers nothing more
                        self._done[key] = "the scheduler is gone"
                        LAST["failed"][key] = self._done[key]
                        break
                    self._cv.wait(1.0)
                how = self._done[key]
            if how == "ok":
                got = self._take(key)
                if got is not None:
                    return got
        LAST["in_parent"].append(key)
        return _run_spec(self._specs[key])

    def _take(self, key: str) -> Optional[Tuple[bytes, dict, Optional[set]]]:
        out = os.path.join(self._dir, f"out-{self._file[key]}.pkl")
        try:
            with open(out, "rb") as fh:
                res = pickle.load(fh)
            os.remove(out)
        except Exception as e:  # noqa: BLE001
            LAST["failed"][key] = f"unreadable result: {e}"
            return None
        LAST["pids"].add(res["pid"])
        LAST["rss_mb"][key] = res["rss_mb"]
        # the child's own steps (build_tf `stats["secs"]`: read / encode / finish) come back in its stats, so the
        # pack's log line below and this one say where a child's time went, as the serial build's do
        log.info("[ffseed] pack %s built by child %s in %.1fs %s, peak RSS %.0f MB", key, res["pid"], res["secs"],
                 (res.get("stats") or {}).get("secs"), res["rss_mb"])
        try:
            why = _audit(self._specs[key], res["data"], _env_int("FFSEED_PARALLEL_AUDIT", 12), key, self._must)
        except Exception as e:  # noqa: BLE001 - an audit that cannot run is a failed audit
            why = f"the audit failed: {type(e).__name__}: {e}"
        if why is not None:
            log.error("[ffseed] parallel packs: %s from the child is NOT the parent's (%s): discarded, built here",
                      key, why)
            LAST["audit"][key] = why
            return None
        LAST["in_child"].append(key)
        return res["data"], res["stats"], res["packed"]

    def finish(self) -> None:
        """The build is over (published, refused or raised): stop every child still running, remove the files."""
        self._closed = True
        if self._thread is not None:
            self._thread.join(2 * _env_float("FFSEED_PARALLEL_KILL_AFTER", 10.0) * max(1, self.workers) + 30)
        self._cleanup()
        self._specs.clear()

    def _cleanup(self) -> None:
        if self._dir:
            shutil.rmtree(self._dir, ignore_errors=True)
            self._dir = None

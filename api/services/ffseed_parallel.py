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
    build to a read-only snapshot file, and each child loads it before its first read. The store path goes with it, and
    (2026-12-10) the published ledgers this process holds (`ledgers`: bars_corrections, bars_rebuild) and its cached
    provider proofs. ⚰️ The first parallel build (as-of 2026-12-09) lost D, ext/D and W to this: the worker
    loads the corrections ledger in a thread started by `worker_main`, a child never did, so it read every corrected
    daily row (AXG, SKYE, AAPL ...) uncorrected.
  * ONE STATE PER BUILD (2026-12-10). The metadata and the proofs are taken once, when the pool starts, and every child
    AND every pack or symbol this process builds for the pool reads with them (`bars_sanitize.frozen`): a metadata
    entry that arrives or expires during the two-hour build changes no pack, rather than the ones read after it.
  * The parent AUDITS every child's pack before using it, in two ways.
    EVERY SYMBOL: the child says what it read each symbol with (`inputs_of`: its metadata, its corrections and rebuilt
    history versions, the proofs) and the parent compares all of them with its own.
    A SAMPLE: it builds some of the symbols itself (every symbol the build's split lists name, and
    `FFSEED_PARALLEL_AUDIT` (12) more drawn with a per-build seed) and compares each one's blob, trailer entry and
    marks with the child's.
    A difference is then settled (`PackPool._settle`). INPUTS differ (a ledger was published during the build, the
    handover missed something): which symbols is known exactly. ROWS differ: a fresh child, from the same state, builds
    those symbols again and so does the parent; the same this time means the stored rows changed between the two
    first reads (a backfill, a late correction). Either way the parent's own series of those symbols is spliced into
    the pack (`ffseed_format.splice`), which costs seconds. STILL DIFFERENT, or more symbols than `too_many` allows:
    the child's pack is discarded and the pack is built in the parent. So in-process state the handover does not carry
    can cost time, never bytes.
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
import copy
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


class OneMinQuiet:
    """(2026-12-20) A QUIET SESSION'S 1m (`ffseed_onemin.known_quiet(asof)`), as `OneMin`: a child loads its own."""

    def __init__(self, asof, loaded: Optional[Callable[[str, int], bool]] = None):
        self.asof = asof
        self._fn = loaded

    def __getstate__(self):
        return {"asof": self.asof, "_fn": None}

    def __call__(self, sym: str, t1: int) -> bool:
        if self._fn is None:
            from api.services import ffseed_onemin
            self._fn = ffseed_onemin.known_quiet(self.asof)
        return self._fn(sym, t1)


# --------------------------------------------------------------------------------------------
# the pool
# --------------------------------------------------------------------------------------------

#: The 12-09 seconds of each pack (the slowest night; an ext pack holds ~2.4x the main pack's symbols, and its time
#: includes the main pack's upload). The longest is started first, and each pack's time limit is derived from it.
PACK_WEIGHT = {"ext/15": 1780, "ext/5": 1733, "D": 1325, "ext/1": 1278, "5": 1251, "15": 1110, "1": 1086,
               "ext/D": 650, "30": 616, "ext/60": 592, "ext/30": 581, "W": 500, "60": 463, "M": 340}
#: ext/1's seconds while the 1m depth top-up is armed (`ffseed_onemin_depth`, PR #5984): a topped thin symbol costs the
#: build's 1m read about what a liquid one does (measured locally 2026-12-22: 2.3 ms short, 16 ms topped, 20 ms liquid),
#: ~1.9x the ext 1m read once every short name is topped (500 s -> ~950-1,200 s of the 1,278): ~1,278 + 700. It is then
#: the longest pack, started first, and its time limit (3x) follows. Replace with the first armed weeks' logged seconds.
EXT1_DEPTH_WEIGHT = 2000


def pack_weight(key: str, default: float = 0) -> float:
    """A pack's expected seconds (`PACK_WEIGHT`), ext/1 raised while the 1m depth top-up is armed."""
    if key == "ext/1":
        from api.services import ffseed_onemin_depth
        if ffseed_onemin_depth.enabled():
            return max(PACK_WEIGHT[key], EXT1_DEPTH_WEIGHT)
    return PACK_WEIGHT.get(key, default)


def timeout_for(key: str) -> float:
    """A pack's time limit: `FFSEED_PARALLEL_TIMEOUT_FACTOR` (3) x its logged seconds, at least the floor (900 s)."""
    return max(_env_float("FFSEED_PARALLEL_TIMEOUT_FLOOR", 900.0),
               _env_float("FFSEED_PARALLEL_TIMEOUT_FACTOR", 3.0) * pack_weight(key, 1780))


#: What the last pool did (tests and logs).
LAST: Dict[str, Any] = {}


def _write_meta_snapshot(path: str, items: list) -> int:
    """The metadata cache, ONCE, to a read-only file: [(key, value, expires_at)]. Returns the entries written."""
    with open(path, "wb") as fh:
        pickle.dump(items, fh, protocol=pickle.HIGHEST_PROTOCOL)
    os.chmod(path, 0o444)
    return len(items)


def ledgers() -> Dict[str, dict]:
    """The published ledgers the serve formatter applies to D / W / M bars, as THIS process holds them."""
    from api.services import bars_corrections, bars_rebuild
    return {"bars_corrections": dict(bars_corrections._state), "bars_rebuild": dict(bars_rebuild._state)}


def _merge_spans(spans: list) -> list:
    """[(lo, hi), ...] sorted and joined where they overlap or touch (`bars_fetch.note_provider_span`'s own rule)."""
    out: list = []
    for a, b in sorted((int(a), int(b)) for a, b in spans):
        if out and a <= out[-1][1] + 1:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def take_state(meta_items: list) -> dict:
    """The state a build reads with (`bars_sanitize.frozen`), as it is now: the metadata (`meta_items`, the cache's
    items_with_expiry), and what the provider has proved to this process: the spans with nothing missing, without which
    an intraday series is cut at a long gap (bars_fetch `_contiguous_tail`), and the listing proofs, without which a
    young symbol's W / M is left out (`_wm_listing_start`)."""
    from api.services import bars_fetch, ffseed_intraday, ffseed_onemin_depth, proven_span_store
    got = {k: v for k, v, _e in bars_fetch._proven_cache.items_with_expiry()}
    # ⛔ (2026-12-22, review of #5984 M2) AND THE STORE'S SPANS (`proven_span_store.snapshot`: every span that still stands,
    # checked once here) WHILE THE 1m DEPTH TOP-UP IS ARMED. The memory cache keeps a proof 24 h and loses it on a
    # restart, so a build after a weekend or a worker deploy cut every topped thin series at its long quiet gaps though
    # the store held the provider's proof of them. ⛔ Gated on FFSEED_1M_DEPTH (re-review N1): unarmed, a seed build
    # still reads only its frozen state (9e3b705dce), and unsetting the flag is the rollback of this read too.
    # (2026-12-23) ...OR WHILE THE INTRADAY PASS NOTES SPANS (ffseed_intraday SPANS, FFSEED_INTRADAY_SPANS): its 5m / 15m /
    # 30m / 60m spans, made before the build, survive a restart between the pass and the build only in the store.
    if ffseed_onemin_depth.enabled() or ffseed_intraday.spans_enabled():
        snap = proven_span_store.snapshot()
        if ffseed_intraday.spans_enabled() and proven_span_store.enabled():
            # (2026-12-23, review of #6116 R2) THE STORE IS THE AUTHORITY while SPANS is armed: every span this process
            # noted is in the store too (`note_provider_span` writes both), and only the store's copy is voided when rows
            # inside it are lost (its `n`). The memory copy (24 h, never voided) would let a build splice across rows
            # deleted between the pass and the build (a junk clean, a split heal, a wipe). A span the store does not
            # hold, or holds voided, is no proof here: the copy is cut, as without one.
            got = {k: v for k, v in got.items() if not k.startswith("vspan_")}
            got.update({k: _merge_spans(list(v)) for k, v in snap.items()})
        else:
            for k, spans in snap.items():
                got[k] = _merge_spans(list(got.get(k) or ()) + list(spans))
    got.update({k: v for k, v, _e in bars_fetch.cache.items_with_expiry() if k.startswith("wmlisting_")})
    return {"meta": {k: v for k, v, _e in meta_items}, "proofs": got, "at": time.time()}


def _hand_over(workdir: str) -> dict:
    """Write this process's state, for every child's `load_state`, into `workdir`. Returns the state
    (`bars_sanitize.frozen`) this process must read the pool's packs with too."""
    from api.services import bars_sanitize, bars_sqlite
    items = list(bars_sanitize._META_CACHE.items_with_expiry())
    state = take_state(items)
    meta = os.path.join(workdir, "meta.pkl")
    _write_meta_snapshot(meta, items)
    with open(os.path.join(workdir, "state.pkl"), "wb") as fh:
        pickle.dump({"db_path": bars_sqlite._DB_PATH, "meta": meta, "sys_path": list(sys.path), "ledgers": ledgers(),
                     "proofs": state["proofs"], "at": state["at"]}, fh, protocol=pickle.HIGHEST_PROTOCOL)
    return state


def inputs_of(tf: str, syms: List[str]) -> Dict[str, str]:
    """{symbol: a digest of what THIS process's memory adds to its stored rows}: for D / W / M its metadata and its
    version in each published ledger; for every timeframe the provider proofs. {"": ...} is what every symbol shares."""
    from api.services import bars_corrections, bars_rebuild, bars_sanitize
    from api.services import ffseed_format as fmt
    held = bars_sanitize.frozen.get()

    def digest(x) -> str:
        return hashlib.sha256(repr(x).encode()).hexdigest()[:16]
    out = {"": digest(sorted(held["proofs"].items()) if held else None)}
    if tf not in fmt.DATE_TFS:
        return out
    with bars_sanitize.suppress_meta_warm():
        for sym in syms:
            S = str(sym).upper()
            out[str(sym)] = digest([bars_sanitize._meta_cached(S)]
                                   + [m._rev(S) if m.active(S) else None for m in (bars_corrections, bars_rebuild)])
    return out


def _repo_root() -> str:
    import api
    return os.path.dirname(os.path.dirname(os.path.abspath(api.__file__)))


def _run_spec(spec: Tuple[tuple, dict, bool], counts: Optional[dict] = None) -> Tuple[bytes, dict, Optional[set]]:
    from api.services import ffseed
    args, kw, claim = spec
    packed = set() if claim else None
    data, stats = ffseed.build_tf(*args, packed=packed, per_symbol=counts, **kw)
    return data, stats, packed


def _only(spec: Tuple[tuple, dict, bool], syms: List[str]) -> Tuple[tuple, dict, bool]:
    """`spec` for `syms` alone."""
    args, kw, _claim = spec
    return (args[0], list(syms)) + tuple(args[2:]), kw, False


def audit_sample(syms: List[str], n: int, seed: str, must: frozenset = frozenset()) -> List[str]:
    """The symbols an audit rebuilds: EVERY one of `syms` the build's split lists name (`must`: where a basis step makes
    a child's missing state show), and `n` more drawn with a seed that changes with every build and pack (`seed`), so
    no symbol is never looked at."""
    named = [s for s in syms if str(s).upper() in must]
    rest = [s for s in syms if str(s).upper() not in must]
    rng = random.Random(int.from_bytes(hashlib.sha256(seed.encode()).digest()[:8], "big"))
    return named + (rng.sample(rest, min(max(0, n), len(rest))) if rest else [])


def differing(theirs: bytes, mine: bytes, syms: List[str]) -> Dict[str, str]:
    """{symbol: how} of `syms` whose series are not the same in two packs: in the pack or not, the trailer entry but
    the offset, the blob, the `partial` / `rth_whole` / `series_from` marks."""
    from api.services import ffseed_format as fmt
    a, b = fmt.read_trailer(theirs), fmt.read_trailer(mine)
    marks = {m: (dict.fromkeys(a.get(m) or (), True), dict.fromkeys(b.get(m) or (), True))
             for m in ("partial", "rth_whole")}
    marks["series_from"] = (a.get("series_from") or {}, b.get("series_from") or {})
    out: Dict[str, str] = {}
    for sym in syms:
        s = str(sym)
        ea, eb = a["symbols"].get(s), b["symbols"].get(s)
        if (ea is None) != (eb is None):
            out[s] = f"in the child's pack {ea is not None}, in the parent's {eb is not None}"
        elif ea is None:
            continue
        elif ea[1:] != eb[1:]:
            da, db = dict(zip(fmt.ENTRY_FIELDS[1:], ea[1:])), dict(zip(fmt.ENTRY_FIELDS[1:], eb[1:]))
            out[s] = f"trailer entry {da} != {db}"
        elif theirs[ea[0]:ea[0] + ea[1]] != mine[eb[0]:eb[0] + eb[1]]:
            out[s] = "served bars differ"
        else:
            for m, (x, y) in marks.items():
                if x.get(s) != y.get(s):
                    out[s] = f"{m} differs"
    return out


def too_many(bad, sample: List[str], must: frozenset = frozenset()) -> bool:
    """Do too many of `sample` differ (`bad`) to splice? More than `FFSEED_PARALLEL_SPLICE_MAX` (8; 0 = any difference)
    in all, or more than a sixth (at least one is allowed) of the split-named symbols or of the others, which in an
    audit's sample stand for the whole pack."""
    if len(bad) > _env_int("FFSEED_PARALLEL_SPLICE_MAX", 8):
        return True
    for named in (True, False):
        group = [s for s in sample if (str(s).upper() in must) is named]
        if sum(1 for s in group if str(s) in bad) > max(1, len(group) // 6):
            return True
    return False


#: How often a symbol that differs is asked again (its rows can move between those two reads too).
_SETTLE_ROUNDS = 2


def _take_symbols(res: dict, mine: bytes, counts: dict, syms: List[str]) -> None:
    """Put `syms` as this process built them (`mine`, `counts`) into the child's result: pack, stats, claim."""
    from api.services import ffseed
    from api.services import ffseed_format as fmt
    res["data"] = fmt.splice(res["data"], mine, syms)
    held = fmt.read_trailer(res["data"])["symbols"]
    for s in syms:
        ffseed.move_counts(res["stats"], res["counts"].get(s), -1)
        ffseed.move_counts(res["stats"], counts.get(s), 1)
        if res["packed"] is not None:
            (res["packed"].add if s in held else res["packed"].discard)(s.upper())
    ffseed.set_totals(res["stats"], len(held))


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
        self._state: Optional[dict] = None            # what every pack of this build is read with
        LAST.clear()
        LAST.update({"workers": workers, "pids": set(), "in_child": [], "in_parent": [], "failed": {},
                     "rss_mb": {}, "audit": {}, "spliced": {}, "stopped": None})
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
        self._dir = tempfile.mkdtemp(prefix="ffseed-packs-")
        self._state = _hand_over(self._dir)
        for i, (k, blob) in enumerate(blobs.items()):
            with open(os.path.join(self._dir, f"task-{i}.pkl"), "wb") as fh:
                fh.write(blob)
            self._file[k] = i
        log.info("[ffseed] parallel packs: %d children, %d packs, metadata snapshot of %d entries", self.workers,
                 len(blobs), len(self._state["meta"]))
        self._thread = threading.Thread(target=self._schedule, name="ffseed-packs", daemon=True)
        self._thread.start()

    def _launch(self, key: str) -> subprocess.Popen:
        i = self._file[key]
        return self._spawn(self._dir, f"task-{i}.pkl", f"out-{i}.pkl")

    @staticmethod
    def _spawn(workdir: str, task: str, out: str) -> subprocess.Popen:
        root = _repo_root()
        env = dict(os.environ)
        env["PYTHONPATH"] = root + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        return subprocess.Popen(
            [sys.executable, "-m", "api.services.ffseed_pack_child", workdir, task, out],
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
        queue = sorted(self._file, key=lambda k: -pack_weight(k, 0))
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
        with self._read_with():
            return _run_spec(self._specs[key])

    @contextlib.contextmanager
    def _read_with(self):
        """This process reads with the state its children were handed (none were: with its own, as ever)."""
        from api.services import bars_sanitize
        token = bars_sanitize.frozen.set(self._state)
        try:
            yield
        finally:
            bars_sanitize.frozen.reset(token)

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
            with self._read_with():
                why = self._settle(key, res)
        except Exception as e:  # noqa: BLE001 - an audit that cannot run is a failed audit
            log.exception("[ffseed] parallel packs: the audit of %s failed", key)
            why = f"the audit failed: {type(e).__name__}: {e}"
        if why is not None:
            log.error("[ffseed] parallel packs: %s from the child is NOT the parent's (%s): discarded, built here",
                      key, why)
            LAST["audit"][key] = why
            return None
        LAST["in_child"].append(key)
        return res["data"], res["stats"], res["packed"]

    def _settle(self, key: str, res: dict) -> Optional[str]:
        """Audit the child's pack against this process (see the module's AUDITS). None: `res` holds a pack this process
        stands behind, its changed symbols spliced in. Else why it does not."""
        spec = self._specs[key]
        args = spec[0]
        syms = list(args[1])
        mine = inputs_of(args[0], syms)
        if res["inputs"].get("") != mine[""]:
            return "it was not read with the parent's provider proofs"
        moved = [str(s) for s in syms if res["inputs"].get(str(s)) != mine.get(str(s))]
        if moved and too_many(moved, syms):
            return f"{len(moved)} of {len(syms)} symbols were read with other metadata or ledgers: {', '.join(moved[:5])}"
        sample = audit_sample(syms, _env_int("FFSEED_PARALLEL_AUDIT", 12), f"{args[3]}/{key}", self._must)
        todo = differing(res["data"], _run_spec(_only(spec, sample))[0], sample) if sample else {}
        todo = {s: how for s, how in todo.items() if s not in moved}
        said = "; ".join(f"{s}: {how}" for s, how in list(todo.items())[:3])
        if too_many(todo, sample, self._must):
            return f"{said} ({len(todo)} of the {len(sample)} audited symbols differ)"
        spliced: List[str] = []
        if moved:
            counts: dict = {}
            _take_symbols(res, _run_spec(_only(spec, moved), counts)[0], counts, moved)
            spliced += moved
        for n in range(_SETTLE_ROUNDS):
            if not todo:
                break
            again = self._again(key, list(todo), n)
            counts = {}
            built = _run_spec(_only(spec, list(todo)), counts)[0]
            still = differing(again, built, list(todo))
            same = [s for s in todo if s not in still]
            if same:
                _take_symbols(res, built, counts, same)
                spliced += same
            todo = still
        if todo:
            return "; ".join(f"{s}: {how}" for s, how in todo.items()) + " (a child asked again still differs)"
        if spliced:
            log.warning("[ffseed] parallel packs: %s: %s changed while it was built: rebuilt here and spliced in (%s)",
                        key, ", ".join(spliced), said or "metadata or ledgers")
            LAST["spliced"][key] = spliced
        return None

    def v1_of(self, key: str, data: bytes, stats: dict) -> Optional[Tuple[bytes, dict]]:
        """(2026-12-19, DUAL-PUBLISH: ffseed.V2_DIR) The format version 1 copy of `key`'s pack `data` (version 2) and its
        stats: each symbol its `t_base` names built again here as version 1 builds it (build_tf `v1=True`: clipped at 1970,
        partial) and spliced in (ffseed_format.splice: byte for byte what one PackBuilder given those series writes), its
        counts moved as an audit's are. None when `data` names no `t_base` (version 1 IS version 2 then)."""
        from api.services import ffseed
        from api.services import ffseed_format as fmt
        syms = sorted(fmt.read_trailer(data).get("t_base") or ())
        if not syms:
            return None
        spec = _only(self._specs[key], syms)
        c2: dict = {}
        c1: dict = {}
        with self._read_with():
            _run_spec(spec, c2)                                    # what those symbols added to `stats` (version 2)
            args, kw, _claim = spec
            d1, _s1 = ffseed.build_tf(*args, per_symbol=c1, v1=True, **kw)
        res = {"data": data, "stats": copy.deepcopy(stats), "counts": c2, "packed": None}
        _take_symbols(res, d1, c1, syms)
        return res["data"], res["stats"]

    def _again(self, key: str, syms: List[str], n: int) -> bytes:
        """`syms` of `key`'s pack from a FRESH child, handed the state this build's children were handed."""
        task, out = (f"again-{self._file[key]}-{n}{x}.pkl" for x in ("", "-out"))
        with open(os.path.join(self._dir, task), "wb") as fh:
            pickle.dump((key, _only(self._specs[key], syms)), fh, protocol=pickle.HIGHEST_PROTOCOL)
        p = self._spawn(self._dir, task, out)
        try:
            rc = p.wait(_env_float("FFSEED_PARALLEL_AGAIN_TIMEOUT", 300.0))
        finally:
            if p.poll() is None:
                self._stop(p)
        if rc != 0:
            raise RuntimeError(f"the second child exited {rc}")
        with open(os.path.join(self._dir, out), "rb") as fh:
            return pickle.load(fh)["data"]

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

"""One seed pack, built in a clean child process (api/services/ffseed_parallel.py).

    python -m api.services.ffseed_pack_child <workdir> <task file> <out file>

Started fresh by the nightly build's pool, never forked: it inherits no thread, lock, connection or signal handler.
Before its first read it takes the parent's read-only state (`state.pkl`: the store path, the metadata snapshot, the
import path), then builds its one pack with `ffseed.build_tf` and writes (pack, stats, what each symbol added to them and was read with,
the `absent` claim's symbols, its pid, its seconds, its peak RSS) to the out file, atomically. Any failure: no out file, exit 1 (the parent builds the
pack itself). It never writes the store.
"""
from __future__ import annotations

import logging
import os
import pickle
import signal
import sys
import time


def _calm() -> None:
    """Default signals (a stop always stops it), a lower priority, and first to go under memory pressure."""
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            signal.signal(sig, signal.SIG_DFL)
        except Exception:  # noqa: BLE001
            pass
    try:
        os.nice(int(os.environ.get("FFSEED_PARALLEL_NICE", "5") or 5))
    except Exception:  # noqa: BLE001
        pass
    try:
        with open("/proc/self/oom_score_adj", "w", encoding="ascii") as fh:
            fh.write(os.environ.get("FFSEED_PARALLEL_OOM_SCORE_ADJ", "500") or "500")
    except Exception:  # noqa: BLE001
        pass


def _peak_rss_mb() -> float:
    try:
        import resource
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0     # KB on Linux
    except Exception:  # noqa: BLE001
        return 0.0


def load_state(workdir: str) -> None:
    """The parent's state, before any read: the import path, the store path, the published ledgers it holds
    (bars_corrections, bars_rebuild), and the metadata and provider proofs this process reads with from here on
    (`bars_sanitize.frozen`)."""
    with open(os.path.join(workdir, "state.pkl"), "rb") as fh:
        state = pickle.load(fh)
    for p in reversed(state.get("sys_path") or []):
        if p not in sys.path:
            sys.path.insert(0, p)
    from api.services import bars_sanitize, bars_sqlite
    bars_sqlite._DB_PATH = state["db_path"]
    with open(state["meta"], "rb") as fh:
        items = pickle.load(fh)
    now = time.time()
    for key, value, expires_at in items:
        if expires_at > now:
            bars_sanitize._META_CACHE.set(key, value, ttl=expires_at - now)
    import importlib
    for name, ledger in state["ledgers"].items():
        mod = importlib.import_module(f"api.services.{name}")
        with mod._lock:
            mod._state.update(ledger)
    from api.services import bars_rebuild
    bars_rebuild._MTIME_CHECK_S = float("inf")        # this build's version, whatever lands on the volume meanwhile
    bars_sanitize.frozen.set({"meta": {k: v for k, v, _e in items}, "proofs": state["proofs"], "at": state["at"]})


def main(argv) -> int:
    _calm()
    # ⛔ SECURITY (review of #4379): this process inherits the worker's environment, the vendor keys with it. Its logs
    # are the worker's (public repo, kept logs): the same redaction of `apiKey=` & co. and the same quiet httpx.
    from api.services.log_redaction import configure_process_logging
    configure_process_logging()
    workdir, task_name, out_name = argv[1], argv[2], argv[3]
    t0 = time.time()
    load_state(workdir)
    with open(os.path.join(workdir, task_name), "rb") as fh:
        _key, spec = pickle.load(fh)
    from api.services import ffseed_parallel
    counts: dict = {}
    data, stats, packed = ffseed_parallel._run_spec(spec, counts)
    inputs = ffseed_parallel.inputs_of(spec[0][0], spec[0][1])
    out = os.path.join(workdir, out_name)
    tmp = out + ".part"
    with open(tmp, "wb") as fh:
        pickle.dump({"data": data, "stats": stats, "packed": packed, "counts": counts, "inputs": inputs, "pid": os.getpid(),
                     "secs": round(time.time() - t0, 1), "rss_mb": round(_peak_rss_mb(), 1)}, fh,
                    protocol=pickle.HIGHEST_PROTOCOL)
    os.replace(tmp, out)
    return 0


if __name__ == "__main__":
    try:
        rc = main(sys.argv)
    except BaseException:  # noqa: BLE001 - any failure: no out file, the parent builds the pack
        logging.getLogger("api.services.ffseed").exception("[ffseed] pack child failed")
        rc = 1
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(rc)        # never wait on a background thread a module started

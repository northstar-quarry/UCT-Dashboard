"""Background WAL checkpointer for bars.db on the WEB pod.

⭐ WHY THIS EXISTS (2026-09-02, root-caused with Server-Timing sub-metrics).
First-view of an obscure long-tail chart was measured at 0.3–6.8 s and HIGHLY
variable, while `last_ts` on the same table/connection stayed <50 ms. Phase
timing localised the entire cost to `bars_sqlite.get_bars` — the read of the
OHLCV rows — not the provider fetch and not the query (it is indexed by
`idx_ohlcv_lookup(ticker,tf,ts DESC)` and the connection is thread-cached).

That signature — a fast keyed lookup but a slow, wildly-variable row read on the
SAME db — is WAL bloat. The web pod does CONTINUOUS background WRITES into bars.db
(the R2 newer-wins merge, the barspack web-ingest, the stale-swr bg-delta heals,
the reconciliation deletes). With no dedicated checkpointer, SQLite's default
autocheckpoint (1000 pages, run on whichever connection happens to commit past the
threshold) cannot keep up, so the -wal file grows without bound and every reader
must walk an ever-larger WAL index to find the newest version of each page. A big
WAL turns a 5 ms read into a multi-second one, and the size of the WAL at the
instant of the read is why it is so variable.

THE FIX: a dedicated thread that runs `PRAGMA wal_checkpoint(PASSIVE)` on a tight
cadence, keeping the WAL small so reads stay fast.

⛔ PASSIVE, NOT TRUNCATE/FULL, BY DEFAULT. A PASSIVE checkpoint transfers only the
frames it can without EVER waiting on a reader or writer — it cannot block a
request or the background writers, so it carries no stall/regression risk. (An
occasional TRUNCATE is attempted only when the WAL has grown past a high-water
mark AND the pod is quiet enough for it to succeed immediately; if it would block
it simply no-ops that cycle.) This runs on the WEB pod only — the worker has its
own write cadence + the uploader's `.backup()` and a 30 s busy_timeout, and its
reads are not on the user request path.

Self-verifying: every cycle logs the checkpoint result `(busy, wal_frames,
checkpointed_frames)`, so the WAL size is observable in prod logs and the fix can
be confirmed (or falsified) directly. Gated + reversible via
`BARS_WAL_CHECKPOINT_ENABLED` (kill = set to 0).
"""
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)
import os
import sqlite3
import threading
import time
import logging
from typing import Optional

_log = logging.getLogger(__name__)

# High-water mark (in WAL frames) above which we attempt a TRUNCATE to hard-reset
# the WAL. Default ~2000 frames (~8 MB at 4 KB pages). Tunable.
_TRUNCATE_HWM = int(os.environ.get("BARS_WAL_CHECKPOINT_TRUNCATE_FRAMES", "2000"))
_INTERVAL_S = int(os.environ.get("BARS_WAL_CHECKPOINT_SECONDS", "20"))
_STARTUP_DELAY_S = int(os.environ.get("BARS_WAL_CHECKPOINT_STARTUP_DELAY", "30"))

_started = False
_started_lock = threading.Lock()
# Last observed checkpoint stats, for a health/status read.
_last = {"ts": 0.0, "busy": None, "wal_frames": None, "ckpt_frames": None,
         "mode": None, "err": None, "cycles": 0,
         "passive_ms": None, "truncate_ms": None, "truncate_ms_max": 0.0, "truncates": 0,
         "truncates_deferred": 0}
_last_lock = threading.Lock()

# ⭐ (2026-12-18) A TRUNCATE TAKES SQLITE'S WRITE LOCK, AND IT NOW SAYS FOR HOW LONG AND GIVES WAY TO A LIVE PUSH.
# Unlike PASSIVE, `wal_checkpoint(TRUNCATE)` holds the WAL write lock while it backfills, waits for readers (this
# connection's busy handler, 1 s each) and resets the log: every store writer, the live push included, waits behind it.
# bars-api 2026-12-18 14:34Z (the open, after a deploy): the leader's write-lock holder and the daily child BOTH waited
# in BEGIN IMMEDIATE for ~7 s at once (`_flush_meta_slice` held 16,451 ms with 4 ms of CPU and 0 KB read; the child's
# `begin=7537ms`), so a third connection held SQLite's write lock, and this is the only bars.db writer outside both
# processes' write locks. It logged nothing per cycle, so that could not be named. Now:
#   * a cycle whose checkpoint took CHECKPOINT_SLOW_LOG_MS or more logs
#     `[bars-wal] slow checkpoint: passive=Nms truncate=Nms|deferred busy=.. wal_frames=.. ckpt_frames=..`
#     (after DB_SWAP_LOCK is released), and `last_status()` keeps the times;
#   * a TRUNCATE is not started while a live push is being applied (`rth_write_budget`'s push-first signal,
#     `bars_live_store.push_in_flight`; where the live store is not loaded, the web pod, nothing changes). It is
#     deferred to the next cycle, counted in `truncates_deferred`; PASSIVE, which never takes the write lock, still runs.
CHECKPOINT_SLOW_LOG_MS = float(os.environ.get("BARS_WAL_CHECKPOINT_SLOW_LOG_MS", "500"))
_clock = time.perf_counter

# ⛔⛔ (2026-12-18, later) GIVING WAY TO A PUSH IN FLIGHT WAS NOT ENOUGH: NO TRUNCATE WHILE PUSHES ARE ARRIVING AT ALL.
# bars-api 17:42Z: `slow checkpoint: passive=451ms truncate=15922ms wal_frames=53291`, then the next push
# `slow push: 17958ms (write-lock wait 10748ms)`. In the session pushes arrive every few seconds, so a TRUNCATE started
# in the gap between two of them still holds SQLite's write lock (backfill + reader waits + reset) across the next one.
# So a TRUNCATE now also needs the store to have been PUSH-IDLE for TRUNCATE_IDLE_S (`bars_live_store.push_idle_s`:
# no push applied, 5m or 1m, for that long; 0 while one is). In the session that never holds, so only PASSIVE runs
# (it never takes the write lock); after the close, overnight and on a pod without the live store (the web pod: no
# pushes, nothing changes) the WAL is still truncated past _TRUNCATE_HWM.
# WHY THE WAL STAYS BOUNDED WITHOUT IT: PASSIVE backfills every frame no open reader still needs. Once a cycle has
# backfilled the whole log (ckpt_frames == wal_frames), the next writer that finds no reader on a WAL read-mark
# RESTARTS the log at frame 0 (SQLite reuses the file from the start rather than appending), and `journal_size_limit`
# (bars_sqlite, 64 MB) truncates the file back after that reset. So the WAL's length is bounded by what is written
# between two complete PASSIVE backfills, not by the session; TRUNCATE only shortens it sooner, and it could not help
# against a reader that pins frames either (it would wait on that same reader, holding the write lock).
TRUNCATE_IDLE_S = float(os.environ.get("BARS_WAL_TRUNCATE_IDLE_S", "60"))


def _push_idle_s() -> Optional[float]:
    """Seconds since the live store last applied a push (0 while one is), or None where the live store is not loaded
    (the web pod: no pushes to give way to). Never imports it, never raises."""
    import sys
    m = sys.modules.get("api.services.bars_live_store")
    if m is None:
        return None
    try:
        return float(m.push_idle_s())
    except Exception:  # noqa: BLE001 - an unreadable signal: treat as busy, PASSIVE still runs
        return 0.0


def _push_in_flight() -> bool:
    """A live push is being applied right now: the push-first gate's own signal (one authority). Never raises."""
    try:
        from api.services import rth_write_budget
        return bool(rth_write_budget._push_in_flight())
    except Exception:  # noqa: BLE001 - an unreadable signal never stops the checkpoint
        return False


def enabled() -> bool:
    return os.environ.get("BARS_WAL_CHECKPOINT_ENABLED", "1") == "1"


def last_status() -> dict:
    with _last_lock:
        return dict(_last)


def _db_path() -> str:
    # Single source of truth for the bars.db path — never a second literal.
    from api.services.bars_sqlite import _DB_PATH
    return _DB_PATH


def _run_once(conn: sqlite3.Connection) -> Optional[str]:
    """One checkpoint cycle. PASSIVE always; TRUNCATE only when the WAL is large
    (and only if it doesn't have to wait — TRUNCATE returns busy=1 and no-ops
    rather than blocking under load), never while a live push is being applied, and only once the store has been
    push-idle for TRUNCATE_IDLE_S (blocks above).
    Returns the slow-checkpoint line to log (the caller logs it outside DB_SWAP_LOCK), or None."""
    t0 = _clock()
    row = conn.execute("PRAGMA wal_checkpoint(PASSIVE)").fetchone() or (None, None, None)
    passive_ms = (_clock() - t0) * 1000.0
    busy, wal_frames, ckpt_frames = (row + (None, None, None))[:3]
    mode = "PASSIVE"
    truncate_ms = None
    deferred = False
    # If the WAL is large, try to hard-reset it. TRUNCATE will not block: if any
    # reader/writer holds it, SQLite returns busy=1 and leaves the WAL as-is, and
    # the next PASSIVE cycle keeps draining it. So this is still stall-free.
    try:
        if isinstance(wal_frames, int) and wal_frames >= _TRUNCATE_HWM:
            idle = _push_idle_s()
            if _push_in_flight() or (idle is not None and idle < TRUNCATE_IDLE_S):
                deferred = True                  # pushes first: PASSIVE only until the store has been push-idle
            else:
                t1 = _clock()
                try:
                    trow = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone() or (None, None, None)
                finally:
                    truncate_ms = (_clock() - t1) * 1000.0
                tbusy, twal, tckpt = (trow + (None, None, None))[:3]
                if tbusy == 0:
                    busy, wal_frames, ckpt_frames, mode = tbusy, twal, tckpt, "TRUNCATE"
    except Exception:
        pass  # TRUNCATE is best-effort; PASSIVE already made progress
    with _last_lock:
        _last.update(ts=time.time(), busy=busy, wal_frames=wal_frames,
                     ckpt_frames=ckpt_frames, mode=mode, err=None,
                     cycles=_last["cycles"] + 1, passive_ms=round(passive_ms, 1),
                     truncate_ms=None if truncate_ms is None else round(truncate_ms, 1),
                     truncate_ms_max=max(_last.get("truncate_ms_max") or 0.0, truncate_ms or 0.0),
                     truncates=_last.get("truncates", 0) + int(truncate_ms is not None),
                     truncates_deferred=_last.get("truncates_deferred", 0) + int(deferred))
    if max(passive_ms, truncate_ms or 0.0) < CHECKPOINT_SLOW_LOG_MS:
        return None
    t = "deferred" if deferred else ("-" if truncate_ms is None else f"{truncate_ms:.0f}ms")
    return (f"[bars-wal] slow checkpoint: passive={passive_ms:.0f}ms truncate={t} busy={busy} "
            f"wal_frames={wal_frames} ckpt_frames={ckpt_frames}")


def _cycle(state: dict) -> None:
    """One checkpoint cycle, under `bars_sqlite.DB_SWAP_LOCK`: a bars.db replaced
    wholesale (snapshot install / clustered adoption) is noticed by its epoch BEFORE
    this connection touches the -wal again, and never mid-swap."""
    from api.services import bars_sqlite as _bs
    with _bs.DB_SWAP_LOCK:
        if state.get("conn") is not None and state.get("epoch") != _bs._db_epoch:
            try:
                state["conn"].close()
            except Exception:
                pass
            state["conn"] = None
        state["epoch"] = _bs._db_epoch
        if state.get("conn") is None:
            conn = sqlite3.connect(_db_path(), check_same_thread=False, timeout=5)
            # A checkpointer must NOT itself hold a long busy wait -- if it can't
            # act now it should return quickly and retry next cycle.
            conn.execute("PRAGMA busy_timeout=1000")
            state["conn"] = conn
        line = _run_once(state["conn"])
    if line:
        _log.warning(line)                       # outside DB_SWAP_LOCK: a log write never holds up a store swap


def _loop() -> None:
    time.sleep(_STARTUP_DELAY_S)  # let boot settle before touching the store
    state: dict = {"conn": None, "epoch": None}
    while True:
        try:
            _cycle(state)
        except Exception as e:  # noqa: BLE001
            # Never die: a locked/replaced db is a runtime condition, not a bug.
            with _last_lock:
                _last.update(ts=time.time(), err=str(e)[:200])
            try:
                if state.get("conn") is not None:
                    state["conn"].close()
            except Exception:
                pass
            state["conn"] = None  # reopen next cycle (handles a force_resync inode swap)
        time.sleep(_INTERVAL_S)


def start_bars_wal_checkpointer() -> None:
    """Idempotent. Starts the daemon on the WEB pod when enabled."""
    global _started
    if not enabled():
        _log.info("[bars-wal] checkpointer disabled (BARS_WAL_CHECKPOINT_ENABLED=0)")
        return
    with _started_lock:
        if _started:
            return
        _started = True
    t = threading.Thread(target=_cpu_pin.bg(_loop), name="bars-wal-checkpointer", daemon=True)
    t.start()
    _log.info("[bars-wal] checkpointer started (interval=%ss, truncate_hwm=%s frames, truncate after %ss push-idle)",
              _INTERVAL_S, _TRUNCATE_HWM, TRUNCATE_IDLE_S)

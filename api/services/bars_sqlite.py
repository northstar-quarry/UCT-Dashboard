"""Persistent SQLite OHLCV bar store — WAL mode, thread-local connections.

ts encoding:
  Intraday (1/5/15/30/60): unix seconds (integer)
  Daily / Weekly / Monthly: YYYYMMDD integer (e.g. 20240115)

First request for a ticker: full API fetch (~4-8 s), stored forever.
Every subsequent request: delta fetch of only new bars (<200 ms).
"""
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)
from contextlib import contextmanager
import json
import logging
from datetime import datetime
import os
import sqlite3
import struct
import threading
import time

from api.services import bg_lane as _bg_lane

_logger = logging.getLogger(__name__)


#: A store write longer than this logs its phases (`[bars-write-phases]`).
WRITE_PHASES_LOG_MS = float(os.environ.get("BARS_WRITE_PHASES_LOG_MS", "1000") or 1000)


class WritePhases:
    """Times the phases of one store write and logs them when the whole took longer than WRITE_PHASES_LOG_MS.

    ⭐ WHY (2026-12-01, fresh bars-api pod 17:41:45-17:42:09Z): `bars_live_store.save_checkpoint` held the write lock
    24,086 ms for ONE row and a live push 25,695 ms, while the boot pre-read had already paused 39 s for the writer.
    `begin`/`insert` long = SQLite waiting on its own lock or reading cold pages; `commit` long = the volume's fsync.
    Observation only: nothing here changes what is written or when. Logged after the lock is released by the caller
    when possible; a log line never blocks a writer for long (stdout).

    ⭐ WHERE THE TIME WENT (2026-12-17): a phase's wall time alone cannot tell SQL work from a thread that was not
    running. bars-api's first push after a restart: `hist=2910ms bump=2513ms commit=2ms` for 297 rows. So the line also
    carries each phase's own CPU (`time.thread_time`) and, for the span after the `lock` phase (the wait for the write
    lock is its own phase), what the thread did with it (`bars_api_roles.usage_split`: `runq` = waiting for a CPU,
    `off` = blocked off the CPU, storage I/O or the GIL, `read` = bytes pulled from storage):
        `[bars-write-phases] W total=Nms lock=.. begin=.. hist=.. | cpu: begin=.. hist=.. | cpu=.. runq=.. off=.. read=..`
    """

    def __init__(self, what: str, clock=time.perf_counter, cpu_clock=time.thread_time, usage=None):
        self._what, self._clock, self._cpu_clock = what, clock, cpu_clock
        self._usage = usage if usage is not None else _roles.thread_usage
        self._t0 = self._last = clock()
        self._c0 = self._clast = self._safe_cpu()
        self._parts: list = []
        self._u0, self._ut0 = self._safe_usage(), self._t0

    def _safe_cpu(self) -> float:
        try:
            return float(self._cpu_clock())
        except Exception:  # noqa: BLE001 - observation only
            return 0.0

    def _safe_usage(self):
        try:
            return self._usage()
        except Exception:  # noqa: BLE001 - observation only
            return None

    def mark(self, name: str) -> None:
        """The phase `name` ended now. A name marked again (a batch's next group, `put_bars_many`) adds to its phase."""
        now, cpu = self._clock(), self._safe_cpu()
        for i, (n, d, c) in enumerate(self._parts):
            if n == name:
                self._parts[i] = (n, d + now - self._last, c + cpu - self._clast)
                break
        else:
            self._parts.append((name, now - self._last, cpu - self._clast))
        self._last, self._clast = now, cpu
        if name == "lock":                               # the split covers the hold, not the wait for it
            self._u0, self._ut0 = self._safe_usage(), now

    def done(self) -> None:
        try:
            total = (self._last - self._t0) * 1000.0
            if total < WRITE_PHASES_LOG_MS:
                return
            split = ""
            if self._u0 is not None:
                end = self._safe_usage()
                split = _roles.usage_split(self._u0, self._last - self._ut0, end) if end is not None else ""
            _logger.warning("[bars-write-phases] %s total=%dms %s | cpu: %s%s", self._what, total,
                            " ".join(f"{n}={d * 1000.0:.0f}ms" for n, d, _c in self._parts),
                            " ".join(f"{n}={c * 1000.0:.0f}" for n, _d, c in self._parts if n != "lock"),
                            f" | {split}" if split else "")
        except Exception:  # noqa: BLE001 - observation only
            pass

_DB_PATH = os.path.join(os.environ.get("DATA_DIR", "/data"), "bars.db")
_local = threading.local()

# Corruption-recovery state. When put_bars hits "disk image is malformed"
# we kick off a one-shot background snapshot pull from R2. The lock + flag
# guard against concurrent triggers, and the cooldown prevents tight loops
# if the remote snapshot is also corrupt (we'd otherwise trigger recovery,
# pull a bad snapshot, fail again, trigger recovery, ...).
_recovery_lock = threading.Lock()
_recovery_active = False
_recovery_last_attempt = 0.0
_RECOVERY_COOLDOWN_SECONDS = 60.0

# In-process write serializer. SQLite allows exactly ONE writer; the
# worker prewarmer runs many fetch threads (P-1 raised the pool) plus
# detached bg_delta threads, and without this they all hit the DB at
# once → "database is locked", the retry/backoff burns time, and some
# writes get skipped (slowing the warm + log spam). Reads (get_bars /
# get_last_ts) stay LOCK-FREE — WAL allows concurrent readers — so this
# only orders writers, which SQLite was going to serialize anyway. Net:
# orderly in-process queueing instead of wasteful lock-collision churn.
# Per-process (web and worker are separate processes / separate DBs).
# ⛔⛔ bars-api in SEVERAL processes on one volume (BARS_API_WORKERS > 1, review of #2962 H1): this lock orders the
# writers of ONE process only, and the leader's store swaps hold it to keep writers out of the checkpoint-to-replace
# window. A FOLLOWER writing across that window would leave its WAL frames beside the new file (the 2026-11-13
# "malformed" class), so in a follower acquiring it raises `bars_api_roles.LeaderOnly` and the request is answered
# by the leader. One process: a plain lock, exactly as before.
from api.services import bars_api_roles as _roles  # noqa: E402 - stdlib-only module, no import cycle
from api.services import rth_write_budget as _rth  # noqa: E402 - imports only bars_cpu_pin, no import cycle
#: A bulk writer (`rth_write_budget.bulk_writes`) gives way to a live push at every acquisition (A LIVE PUSH FIRST,
#: 2026-12-17, `rth_write_budget.PUSH_FIRST`); any other thread, a member's request included, acquires as before.
_WRITE_LOCK = _roles.LeaderOnlyLock("store write", watch_ms=float(os.environ.get("BARS_WRITE_LOCK_WATCH_MS", "500")),
                                    gate=_rth.PUSH_FIRST)
#: Bytes a WAL file is truncated back to after a checkpoint resets it (PRAGMA journal_size_limit).
_JOURNAL_SIZE_LIMIT = int(os.environ.get("BARS_JOURNAL_SIZE_LIMIT", str(64 << 20)))

#: Held by whoever REPLACES bars.db wholesale (snapshot install, clustered adoption)
#: across the rename + `bump_db_epoch`, and by any long-lived connection that is not
#: `_conn()` (the WAL checkpointer) around its epoch check + use. A connection still on
#: the OLD inode can then never checkpoint/truncate the -wal/-shm the new file now shares.
DB_SWAP_LOCK = threading.Lock()

#: (ticker, tf) pairs written through put_bars/put_bars_many while tracking is on -- lets
#: a store adoption re-carry ONLY what changed during its long unlocked pass.
_tracked_writes: set | None = None
_tracked_lock = threading.Lock()


def start_write_tracking() -> None:
    global _tracked_writes
    with _tracked_lock:
        _tracked_writes = set()


def stop_write_tracking() -> set:
    """Stop tracking; return the pairs written since `start_write_tracking`."""
    global _tracked_writes
    with _tracked_lock:
        out, _tracked_writes = (_tracked_writes or set()), None
    return out


def swap_write_tracking() -> set:
    """Return the pairs written since the last start/swap and keep tracking from now, with
    no gap between the two (one lock): the adoption's catch-up rounds re-carry each batch."""
    global _tracked_writes
    with _tracked_lock:
        out = _tracked_writes or set()
        _tracked_writes = set() if _tracked_writes is not None else None
    return out


def _track(pairs) -> None:
    if _tracked_writes is None:
        return
    with _tracked_lock:
        if _tracked_writes is not None:
            _tracked_writes.update(pairs)

# Connection epoch — bumped whenever /data/bars.db is replaced wholesale
# (currently: data_sync.download_snapshot when the web pulls a fresh
# snapshot from R2). Each thread caches its own (conn, epoch) pair in
# _local; on the first _conn() call after a bump, the cached connection
# is closed and a fresh one opens against the new inode.
#
# Why this exists: shutil.move atomically replaces the bars.db inode but
# does NOT close existing FDs. On Linux the old inode lingers as an
# unlinked-but-open file, and any thread holding a connection keeps
# reading it forever. Without this epoch check, snapshot pulls would
# silently have ZERO effect on the data the web actually serves.
_db_epoch = 0
_db_epoch_lock = threading.Lock()


def bump_db_epoch() -> None:
    """Mark every thread-local SQLite connection as stale.

    Call this immediately after replacing /data/bars.db. Every subsequent
    _conn() in any thread will close its cached connection and open a
    fresh one against the current inode."""
    global _db_epoch
    with _db_epoch_lock:
        _db_epoch += 1


#: ⭐ SEVERAL bars-api PROCESSES on one volume (`bars_api_roles`, BARS_API_WORKERS > 1): only the LEADER replaces
#: the store file (install, clustered adoption, legacy replace-pull) and bumps `_db_epoch`, which is per process.
#: A follower's connections would keep reading the replaced (unlinked) inode forever, so in that mode every
#: thread also re-checks the file's identity (device, inode) at most every FILE_IDENTITY_CHECK_S and re-opens
#: when it changed. One `os.stat` a second per thread; off (no stat at all) in the single process.
FILE_IDENTITY_CHECK_S = 1.0


def _multiprocess_tier() -> bool:
    """ONE authority (review of #2962, L3): `bars_api_roles.multiprocess()`, i.e. `workers()` after its memory clamp,
    so a container clamped to one process runs the single-process settings."""
    return _roles.multiprocess()


def _file_identity():
    try:
        st = os.stat(_DB_PATH)
        return (st.st_dev, st.st_ino)
    except OSError:
        return None


def _identity_moved() -> bool:
    """True when this thread's open connection is to a store file that is no longer at `_DB_PATH`."""
    if getattr(_local, "conn", None) is None or not _multiprocess_tier():
        return False
    now = time.monotonic()
    if now - getattr(_local, "ident_checked", 0.0) < FILE_IDENTITY_CHECK_S:
        return False
    _local.ident_checked = now
    cur = _file_identity()
    return cur is not None and getattr(_local, "ident", None) is not None and cur != _local.ident


def follow_store_identity() -> bool:
    """A follower request's entry (under `bars_api_roles.follower_read_scope`, so no swap is in flight): if the
    store file at `_DB_PATH` is no longer the one this process's connections hold, every connection of this
    process re-opens before the request reads (an epoch bump also voids the per-process floors cache). True when
    it moved."""
    global _proc_store_ident
    cur = _file_identity()
    if cur is None:
        return False
    if _proc_store_ident is None:
        _proc_store_ident = cur
        return False
    if cur == _proc_store_ident and getattr(_local, "ident", None) in (None, cur):
        return False
    _proc_store_ident = cur
    bump_db_epoch()
    return True


#: The store file's identity this process last followed (`follow_store_identity`).
_proc_store_ident = None


class _ClosesWithThread:
    """Beside a thread's connection in the thread's own storage: closes it when the thread ends (the request pool drops a
    thread that idled for 10 s). A connection and its statement cache hold each other, so without this only the collector
    closes it, and it does not find what `gc_watch` set aside. Never in a forked child: SQLite forbids it there."""
    __slots__ = ("c", "pid")

    def __init__(self, c: sqlite3.Connection):
        self.c, self.pid = c, os.getpid()

    def __del__(self):
        try:
            if self.pid == os.getpid():
                self.c.close()
        except Exception:                          # noqa: BLE001 - nothing may fail at a thread's end
            pass


def _conn() -> sqlite3.Connection:
    # Snapshot the global ONCE per call so a concurrent bump (single-writer:
    # only the puller calls bump_db_epoch) can't make us stamp an already-
    # stale epoch on the new connection. Worst-case: we miss a bump and the
    # NEXT call sees the gap and reconnects. Better than holding a connection
    # we believe is current when it's not.
    cur_epoch = _db_epoch
    if getattr(_local, "epoch", -1) != cur_epoch or _identity_moved():
        # bars.db has been replaced since this thread last touched it.
        # Close the stale connection so a fresh one opens below.
        old = getattr(_local, "conn", None)
        if old is not None:
            try:
                old.close()
            except Exception:
                pass
        _local.conn = None
        _local.epoch = cur_epoch
    if getattr(_local, "conn", None) is None:
        c = sqlite3.connect(_DB_PATH, check_same_thread=False)
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA synchronous=NORMAL")
        # busy_timeout = how long a contended writer WAITS before raising
        # OperationalError("database is locked"). This is context-aware:
        #
        #  • WEB (serves requests): keep 2s. A long wait here compounds
        #    with the put_bars retry loop and saturates the anyio thread
        #    pool — the documented reason 2s was chosen (a prior 10s
        #    setting → ~30s/request and a stalled site).
        #  • WORKER (background prewarmer, no latency SLA): 30s. It
        #    contends with its OWN 5-min full-DB backup (the uploader's
        #    sqlite .backup(), a separate connection outside _WRITE_LOCK)
        #    and rolling-deploy overlap. At 2s those contend-windows
        #    blew straight past the timeout → ~155 "database is locked"
        #    per 45s, each a wasted Massive fetch + a slower warm. The
        #    worker should simply WAIT it out and succeed.
        #  • BARS-API (dedicated serving tier, BARS_API_ENABLED): worker-LIKE.
        #    Its cold-fetch CACHE write runs on a BACKGROUND pool (off the anyio
        #    request thread), it does NOT run the web pod's reconciliation/audit
        #    writers, and it has 32GB headroom. At the web 2s timeout every
        #    cold-fetch write LOST its collision with the 30s R2-merge and failed
        #    "database is locked" → obscure long-tail tickers never cached (17-20s
        #    on every view, forever). It must WAIT the merge out and succeed.
        _is_worker = os.environ.get("WORKER_ENABLED") == "1"
        _bg_tier = _is_worker or os.environ.get("BARS_API_ENABLED") == "1"
        _busy_ms = 30000 if _bg_tier else 2000
        c.execute(f"PRAGMA busy_timeout={_busy_ms}")
        # Per-connection page cache is CONTEXT-AWARE (2026-07-03):
        #  • WEB serves requests on up to 64 anyio threads, each with its own
        #    connection. At the old -8192 (8 MB) that is up to 64 × 8 = 512 MB of
        #    page cache alone on a 512 MB pod — which surfaces as latency spikes /
        #    OOM (not clean errors) under a chart-load soak. Drop web to -2048
        #    (2 MB); the mmap below + the OS page cache cover the working set, so
        #    warm read latency is unchanged while RSS pressure drops ~4×.
        #  • WORKER (few long-lived prewarm threads, more headroom, heavy writes)
        #    keeps the larger 8 MB cache.
        c.execute(f"PRAGMA cache_size={-8192 if _bg_tier else -2048}")
        # Memory-map the DB so reads fault pages straight from the OS page cache
        # instead of per-read read() syscalls into the per-connection cache. On a
        # multi-GB bars.db this materially cuts read latency and lets the smaller
        # web cache_size above lean on shared, evictable, file-backed pages rather
        # than private RSS. 256 MB cap keeps the mapped window bounded on the pod.
        c.execute("PRAGMA mmap_size=268435456")
        c.execute("PRAGMA temp_store=MEMORY")
        # The WAL FILE shrinks back to 64 MB after a burst (2026-11-30: 118-157 MB high-water files on bars-api, every
        # frame long since checkpointed). Size only: when and how often SQLite checkpoints is unchanged.
        c.execute(f"PRAGMA journal_size_limit={_JOURNAL_SIZE_LIMIT}")
        # (2026-12-01, flag, default OFF) a writer's COMMIT stops running SQLite's automatic WAL checkpoint.
        # #3610 measured commit=1,360-2,222 ms on every put_bars_many inside the store write lock (bars-api 19:09-19:11Z);
        # in WAL + synchronous=NORMAL a commit does not fsync, but the commit that grows the WAL past
        # wal_autocheckpoint (1000 pages) checkpoints it in place. bars_wal_checkpointer already does that work off the
        # write path (PASSIVE / 20 s, TRUNCATE past its high-water mark), so with BARS_SQLITE_AUTOCHECKPOINT_OFF=1 the
        # writers leave it there. Never while that checkpointer is disabled: the WAL must always have one.
        if (os.environ.get("BARS_SQLITE_AUTOCHECKPOINT_OFF", "0") == "1"
                and os.environ.get("BARS_WAL_CHECKPOINT_ENABLED", "1") == "1"):
            c.execute("PRAGMA wal_autocheckpoint=0")
        if _multiprocess_tier():
            # ⛔ Several processes on one file (review of #2962, H1). A connection still on a REPLACED file shares
            # the -wal/-shm NAMES with the new one; closing it as "the last connection" of its (old) inode would
            # checkpoint the new file's frames into the old inode and DELETE the WAL. Never checkpoint on close:
            # the leader's WAL checkpointer owns checkpoints.
            try:
                c.setconfig(sqlite3.SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, True)
            except (AttributeError, sqlite3.Error):
                pass
            if _roles.is_follower():
                # A follower never writes the store (bars_api_roles: leader-only work); the engine refuses any
                # write no guard named, so none can reach the file.
                c.execute("PRAGMA query_only=1")
        _local.conn = c
        _local.closer = _ClosesWithThread(c)
        _local.ident = _file_identity() if _multiprocess_tier() else None
        _local.ident_checked = time.monotonic()
    return _local.conn


LOOKUP_INDEX = "idx_ohlcv_lookup"
DAILY_BYDATE_INDEX = "idx_ohlcv_daily_bydate"

#: ⭐ THE ONE AUTHORITY over which indexes a bars.db is expected to carry, name -> DDL.
#:
#: ⛔⛔ INCIDENT 2026-10-02: the worker's R2 snapshot is a backup-API copy of the
#: WORKER's bars.db, and the worker never ran the web-only by-date build -- so the
#: snapshot arrived WITHOUT `idx_ohlcv_daily_bydate`, and every web boot after the
#: install started a 31 GB `CREATE INDEX` that held the write lock for ~13 min.
#: `data_sync._make_tarball` now creates every index named HERE on the snapshot
#: copy before it ships, so an install can never arrive short of one, and
#: `init_db` / `ensure_daily_bydate_index` read their DDL from HERE rather than
#: restating it. A new index added anywhere in this module without an entry here
#: fails `tests/test_bars_snapshot_carries_indexes.py` by name.
BARS_INDEX_DDL = {
    LOOKUP_INDEX: (
        f"CREATE INDEX IF NOT EXISTS {LOOKUP_INDEX} ON ohlcv(ticker, tf, ts DESC)"
    ),
    DAILY_BYDATE_INDEX: (
        f"CREATE INDEX IF NOT EXISTS {DAILY_BYDATE_INDEX} "
        "ON ohlcv(ts, ticker, c) WHERE tf='D'"
    ),
}

def ohlcv_ddl(name: str = "ohlcv") -> str:
    """⭐ THE ONE DDL for the bar table: CLUSTERED (WITHOUT ROWID) on its primary key.

    Rows are stored in (ticker, tf, ts) order, so a series' newest N bars are a handful of
    ADJACENT pages however their writes were interleaved -- the universe live store writes
    every ticker's bucket every few seconds, which in a rowid table put each of a ticker's
    600 newest 5m bars on a different page (0.05-1.4 s cold reads at the open, measured
    2026-11-11). The PK b-tree IS the table: no `idx_ohlcv_lookup` is needed on it.

    An EXISTING rowid store is never altered in place: the worker's snapshot pipeline
    builds a clustered copy offline (`bars_cluster.cluster_copy`, called by
    `data_sync._make_tarball`) and serving pods adopt it through the ordinary
    wholesale snapshot install."""
    return (f"CREATE TABLE IF NOT EXISTS {name} ("
            "ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, "
            "o REAL, h REAL, l REAL, c REAL, v INTEGER, "
            "PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")


def expected_index_ddl(conn: sqlite3.Connection) -> dict:
    """`BARS_INDEX_DDL` as it applies to THIS store's `ohlcv` layout: a clustered table's
    primary key already is the (ticker, tf, ts) b-tree, so `LOOKUP_INDEX` would only be
    a redundant second copy of every key (and a third b-tree on every write)."""
    if ohlcv_layout(conn) == "clustered":
        return {k: v for k, v in BARS_INDEX_DDL.items() if k != LOOKUP_INDEX}
    return dict(BARS_INDEX_DDL)


def ohlcv_layout(conn: sqlite3.Connection, schema: str = "main") -> str:
    """'clustered' | 'rowid' | 'absent' for `ohlcv` in `schema` of `conn`."""
    row = conn.execute(f"SELECT sql FROM {schema}.sqlite_master WHERE type='table' AND name='ohlcv'"
                       ).fetchone()
    if not row:
        return "absent"
    return "clustered" if "WITHOUT ROWID" in " ".join(str(row[0]).upper().split()) else "rowid"


# One-time migrations: (name, sql_to_run). Runs once per name. Add a new entry
# whenever the upstream intraday fetch path changes so existing cached rows get
# re-fetched through the corrected code path.
_MIGRATIONS = (
    ("purge_tf60_2f42e55",            "DELETE FROM ohlcv WHERE tf='60'"),
    ("purge_tf60_3cbe1cf_src_cap",    "DELETE FROM ohlcv WHERE tf='60'"),
    # Pagination support gives every intraday TF full history instead of the
    # truncated/stale 30-day window. Repurge ALL intraday rows so they re-fetch
    # through the paginated path.
    ("purge_intraday_pagination_v1",  "DELETE FROM ohlcv WHERE tf IN ('1','5','15','30','60')"),
)
MIGRATION_NAMES = tuple(name for name, _sql in _MIGRATIONS)


def init_db() -> None:
    c = _conn()
    c.execute(ohlcv_ddl())   # a no-op on an existing store (see ohlcv_ddl for how rowid stores convert)
    if LOOKUP_INDEX in expected_index_ddl(c):
        c.execute(BARS_INDEX_DDL[LOOKUP_INDEX])
    # ⚰️ `bars_provenance` LIVED HERE UNTIL 2026-08-09 AND ITS COMMENT PROMISED
    # A DEBUGGING AFFORDANCE THAT NEVER EXISTED. It said future audit logic
    # "joins ohlcv ⨝ bars_provenance to report 'this bad bar came from yfinance
    # fallback at fetched_at=…', which collapses debugging from 'guess which
    # source' to a one-query answer." Measured: the table held 0 rows,
    # `put_provenance` had 8 call sites and all 8 were in `bars_sqlite_test.py`,
    # and `get_provenance_summary` had none anywhere (AST over 1,798 files, not
    # a grep). Nothing in the product ever wrote a row, so the join it described
    # would have returned nothing on every bar it was ever asked about.
    #
    # ⛔ AND IT WAS ONE CHARACTER FROM THE REAL THING. `api/services/
    # bar_provenance.py` — SINGULAR — is the live system: `bars_disk_cache.put`
    # records every clean bar through it and `/api/admin/bars/provenance` and
    # `/api/admin/bars/source-health` read it. That is the affordance this
    # comment described, already built, next door.
    #
    # ⛔ SO IT WAS DELETED, NOT WIRED. Wiring it would have put a second
    # authority over "where did this bar come from" — two tables, one fact, and
    # a reader with no way to know which one lied. This repo's most repeated
    # defect, and a plausible-looking comment is exactly how it gets built.
    #
    # ⚠️ EXISTING `bars.db` FILES STILL CARRY THE EMPTY TABLE. No DROP is issued
    # here: it is 0 rows and inert, and a destructive migration to reclaim
    # nothing is a worse trade than a vestigial table.
    # ── One-time migration: purge tf='60' rows seeded before the
    # session-aligned hourly resample feature shipped (commit 2f42e55,
    # 2026-05-01). Pre-feature rows merged the 9:00 pre-market bar with
    # the 9:30 RTH-open bar into one 9:00 bucket, persisting incorrect
    # bars after the fix. Marker row records that the migration ran.
    _create_meta_tables(c)
    c.execute("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER)")
    _wholesale = False
    for migration_name, sql in _MIGRATIONS:
        already = c.execute("SELECT 1 FROM _migrations WHERE name=?", (migration_name,)).fetchone()
        if not already:
            try:
                cur = c.execute(sql)
                c.execute("INSERT INTO _migrations(name, applied_at) VALUES (?, ?)",
                          (migration_name, int(__import__('time').time())))
                print(f"[sqlite-migration] Applied {migration_name}: deleted {cur.rowcount} rows")
                _wholesale = _wholesale or bool(cur.rowcount)
            except Exception:
                pass
    c.commit()
    _committed(c)
    if _wholesale:
        bump_store_floor("init_db migration")


# ── SERIES META: series_rev + verified_through, IN THE STORE (P1 bar contract) ──
# ⭐ Contract: docs/architecture/bar-contract.md. One row per STORED series
# (ticker, tf). A chart session never selects different stored rows (rth/eth read the
# same 1-30m rows; the ETH 60m grid is derived from 15m), so (ticker, tf, session) maps
# onto exactly one stored series — `bar_contract.source_series`.
#
#   rev               hybrid-logical-clock MILLISECONDS: every committed write that
#                     touches the series' rows sets rev = max(rev + 1, now_ms) IN THE
#                     SAME TRANSACTION as the rows. Monotonic; ms-valued so a rev also
#                     says "as of when".
#   verified_through  unix seconds: the provider (or the live stream) was asked at this
#                     instant and every row it returned had already reached this store.
#                     Written write-behind (batched, `flush_meta`), max()-merged.
#   proof_floor       unix seconds: a DELETE of the series' rows invalidates every proof
#                     taken before it (verified_through is cleared and a late flush of an
#                     older proof is refused).
#   verified_checked_at  unix seconds: WHEN the proof in verified_through was asked. ⛔ A proof
#                     is void when its ASK predates the floor, never because of the instant it
#                     proves through (the seal's rule, `_seal_state`). Since review #2732
#                     (2026-11-25) a proof reaches only as far as the provider had PUBLISHED
#                     (`bars_fetch._heal_intraday_tail`), so after a session closes every proof
#                     of it is the session's end however late it was asked: judged by that value,
#                     a delete made after the close voided every later re-ask too, and a quiet
#                     name read `unverified` (and was re-asked every cooldown) until the next
#                     session (AEHR 5m, Saturday 2026-12-12). NULL = a proof stored before this
#                     column: judged by its value, as it always was.
#
# ⛔ ONE WRITER RULE. Row writers go through `bump_series_revs` inside their own
# transaction; wholesale writers (snapshot install, bulk heals that delete across
# series) call `bump_store_floor`. `tests/test_bar_contract.py` holds a census rail:
# a new `INTO ohlcv` / `DELETE FROM ohlcv` site that calls neither fails by name.
# ⚖️ Why not an SQLite trigger: measured 2026-11-11, a per-row AFTER INSERT trigger
# made a 4M-row bulk load ~6x slower (25 s -> 156 s), and the R2 merge is exactly that
# shape. One upsert per (series, transaction) costs one extra row per write.
_META_DDL = (
    "CREATE TABLE IF NOT EXISTS series_meta ("
    " ticker TEXT NOT NULL, tf TEXT NOT NULL,"
    " rev INTEGER NOT NULL DEFAULT 0,"
    " history_rev INTEGER NOT NULL DEFAULT 0,"
    " verified_through REAL,"
    " sealed_through REAL,"
    " sealed_checked_at REAL,"
    " unsealed_from INTEGER,"
    " covered_at REAL,"
    " proof_floor REAL,"
    " adj_basis TEXT,"
    " history_changed_from INTEGER,"
    " history_changed_since INTEGER,"
    " verified_checked_at REAL,"
    " PRIMARY KEY (ticker, tf)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS store_meta (k TEXT PRIMARY KEY, v REAL)",
)
# `history_rev`: the rev of the newest write that changed HELD history — a row at or
# below the series' history floor (stored tail - MUTABLE_WINDOW_S; D/W/M: before the tail
# period) or inside its seal, whose values changed or whose empty in-span bucket got a
# row (`_history_keys`), or any delete. A client holding history_rev H only needs
# `since = tail - window` deltas while H is current; a newer history_rev means re-read the
# window (a correction: split re-adjust, heal, merge correction, reconciliation).
_REV_SET = "rev = max(series_meta.rev + 1, excluded.rev)"
_HIST_SET = "history_rev = max(series_meta.rev + 1, excluded.rev)"
# ⭐ HISTORY_CHANGED_FROM (2026-11-29). Every write that moves history_rev also records WHICH history moved:
# `history_changed_from` = the oldest bucket key that write changed (NULL = unknown: everything may have changed), and
# `history_changed_since` = the history_rev this store SERVED just before it (the old row's value, raised to the floors
# `series_meta` serves it at; the caller passes the floors in `excluded.history_changed_since`). The claim: every row
# keyed strictly before `history_changed_from` is byte-identical to what this store served at any history_rev in
# [history_changed_since, history_rev). A client holding a copy at such a rev keeps those rows instead of dropping
# them. A rev-only raise (a worker number adopted for rows already merged) keeps the pair: nothing more changed.
# SET expressions read the OLD row (SQLite), so `since` is the value before this write.
_HCF_SET = ("history_changed_from = excluded.history_changed_from, "
            "history_changed_since = max(series_meta.history_rev, excluded.history_changed_since)")
_REV_UPSERT_SQL = (
    "INSERT INTO series_meta(ticker, tf, rev) VALUES (?, ?, ?) "
    f"ON CONFLICT(ticker, tf) DO UPDATE SET {_REV_SET}")
_REV_HISTORY_UPSERT_SQL = (
    "INSERT INTO series_meta(ticker, tf, rev, history_rev, history_changed_from, history_changed_since) "
    "VALUES (?, ?, ?, ?, ?, ?) "
    f"ON CONFLICT(ticker, tf) DO UPDATE SET {_REV_SET}, {_HIST_SET}, {_HCF_SET}")
_REV_DELETE_UPSERT_SQL = (
    "INSERT INTO series_meta(ticker, tf, rev, history_rev, proof_floor, unsealed_from, history_changed_from, "
    "history_changed_since) VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
    f"ON CONFLICT(ticker, tf) DO UPDATE SET {_REV_SET}, {_HIST_SET}, {_HCF_SET}, "
    "verified_through = NULL, sealed_through = NULL, sealed_checked_at = NULL, "
    "proof_floor = excluded.proof_floor, unsealed_from = CASE "
    " WHEN excluded.unsealed_from IS NULL THEN series_meta.unsealed_from "
    " WHEN series_meta.unsealed_from IS NULL THEN excluded.unsealed_from "
    " ELSE min(series_meta.unsealed_from, excluded.unsealed_from) END")
#: A proof (through, checked_at) against the floor it must postdate: the series' own and the store's (`:sf`).
#: Refused when its ASK predates the floor; it REPLACES a stored proof the floor has voided (a lower value
#: included: what was proven before a delete is not proven now); otherwise both are max()-merged.
_VERIFIED_FLOOR = "max(COALESCE(series_meta.proof_floor, 0), :sf)"
_VERIFIED_NEW_VOID = f"excluded.verified_checked_at <= {_VERIFIED_FLOOR}"
_VERIFIED_OLD_VOID = ("series_meta.verified_through IS NULL OR COALESCE(series_meta.verified_checked_at, "
                      f"series_meta.verified_through) <= {_VERIFIED_FLOOR}")
_VERIFIED_UPSERT_SQL = (
    "INSERT INTO series_meta(ticker, tf, rev, verified_through, verified_checked_at) VALUES (:t, :tf, 0, :vt, :ck) "
    "ON CONFLICT(ticker, tf) DO UPDATE SET verified_through = CASE "
    f" WHEN {_VERIFIED_NEW_VOID} THEN series_meta.verified_through "
    f" WHEN {_VERIFIED_OLD_VOID} THEN excluded.verified_through "
    " ELSE max(series_meta.verified_through, excluded.verified_through) END, "
    "verified_checked_at = CASE "
    f" WHEN {_VERIFIED_NEW_VOID} THEN series_meta.verified_checked_at "
    f" WHEN {_VERIFIED_OLD_VOID} THEN excluded.verified_checked_at "
    " ELSE max(COALESCE(series_meta.verified_checked_at, series_meta.verified_through), "
    "excluded.verified_checked_at) END")
#: `sealed_through` (unix s): every bucket of the series that ENDED at or before it is
#: final in this store. Advanced only by a provider answer whose rewritten window
#: STARTS at or before the current value (a contiguous proof), to its instant minus the
#: seal lag (`record_sealed`). A series with no value yet trusts the rows below the
#: window: they are the repair's own "already-final history" (`_DELTA_HEAL_WINDOW_SECONDS`).
# ⭐ THE CONTRACT STAMP (api/services/contract_stamp.py, 2026-11-29) and its COMMIT GENERATION (review 2 of #3202).
# The stamp must be read AFTER the change it describes is visible to another connection, or it publishes the old value.
# So every change is tagged with the generation at which it was noted, and the publisher keeps it pending until it has
# read it at a STRICTLY GREATER generation (contract_stamp.Publisher). The generation moves only AFTER a change is
# visible:
#   * a write inside a transaction stamps with `_stamp_txn(c, keys)` (held for its CONNECTION), and its commit calls
#     `_committed(c)`, which releases that connection's stamps at the current generation, THEN bumps it; a rollback
#     calls `_rolled_back(c)`, which drops them;
#   * an in-memory change (a queued proof or seal, a floor) is visible at once: `_stamp` / `_stamp_all` AFTER it, then
#     `_bump_gen()`.
# All of it is a counter and a set insert: never raises, never I/O, off (a flag check) unless CONTRACT_STAMP_ENABLED=1.
# tests/test_contract_stamp.py reads this module (and the other writers of bars.db): a writer that changes what
# `series_meta` serves without stamping, or commits / rolls back without `_committed(c)` / `_rolled_back(c)`,
# fails there.
_commit_gen = [0]
_gen_lock = threading.Lock()
#: id(connection) -> the (TICKER, tf) keys its OPEN transaction wrote, or _HELD_ALL. Keyed by CONNECTION, not thread:
#: a commit on one connection can never release (or swallow) what another connection's transaction still holds.
_held: dict = {}
_HELD_ALL = "*"
_cs_mod = [None]


def commit_generation() -> int:
    """The generation every change noted below it is already visible at (contract_stamp reads it BEFORE its read)."""
    return _commit_gen[0]


def _cs():
    """contract_stamp when CONTRACT_STAMP_ENABLED=1, else None. OFF costs one env lookup: no lock, no state."""
    if os.environ.get("CONTRACT_STAMP_ENABLED", "0") != "1":
        return None
    m = _cs_mod[0]
    if m is None:
        try:
            from api.services import contract_stamp as m
        except Exception:                                # noqa: BLE001
            return None
        _cs_mod[0] = m
    return m


def _bump_gen() -> None:
    if _cs() is None:
        return
    with _gen_lock:
        _commit_gen[0] += 1


def _stamp(keys) -> None:
    """An IN-MEMORY change to `keys`, already visible: noted at the current generation (the caller bumps it after)."""
    cs = _cs()
    if cs is not None:
        cs.note(keys, _commit_gen[0])


def _stamp_all() -> None:
    cs = _cs()
    if cs is not None:
        cs.note_all(_commit_gen[0])


def _stamp_txn(c, keys) -> None:
    """A write INSIDE connection `c`'s open transaction: held for `c` until its commit (`_committed(c)`)."""
    if _cs() is None:
        return
    try:
        ks = [(str(t).upper(), str(tf)) for t, tf in keys]
        with _gen_lock:
            buf = _held.get(id(c))
            if buf == _HELD_ALL:
                return
            if buf is None:
                buf = _held[id(c)] = set()
            buf.update(ks)
    except Exception:                                    # noqa: BLE001
        pass


def _stamp_txn_all(c) -> None:
    if _cs() is None:
        return
    with _gen_lock:
        _held[id(c)] = _HELD_ALL


def _committed(c) -> None:
    """After `c` COMMITs the store: release what `c`'s transaction held at the current generation, then bump it.
    Called after every commit; OFF returns at once."""
    cs = _cs()
    if cs is None:
        return
    try:
        with _gen_lock:
            held = _held.pop(id(c), None)
            g = _commit_gen[0]
            if held == _HELD_ALL:
                cs.note_all(g)
            elif held:
                cs.note(held, g)
            _commit_gen[0] = g + 1
    except Exception:                                    # noqa: BLE001
        pass


def _rolled_back(c) -> None:
    """After `c` ROLLs BACK: what its transaction held never happened."""
    if _cs() is None:
        return
    with _gen_lock:
        _held.pop(id(c), None)


#: store_meta keys: wholesale-change floors (see `bump_store_floor`).
REV_FLOOR_KEY = "rev_floor_ms"
PROOF_FLOOR_KEY = "proof_floor_s"
#: ⭐ THE SHARED HISTORY FLOOR (2026-11-21, the content-derived base). The served history_rev (and rev) of
#: every series is at least this, on EVERY store, because it is a committed constant rather than a store's own
#: clock or floor. Why: a browser compares history_rev across whichever store answered (it refuses a LOWER
#: one and re-reads on a HIGHER one), and on 2026-11-21 web and bars-api served different bases for 70 of 70
#: series measured (their floors 7.7 h apart). Set ABOVE every floor and series measured that day
#: (web 1794637146710, bars-api 1794609510375, snapshot 1794665511070, highest series 1795159493420) and
#: BELOW the deploy, so a write after it still rises: every untouched series is then the same number on
#: every pod. The deploy costs ONE full re-read of every cached series for every browser.
#: ⛔ ONLY EVER RAISED, by a deliberate PR that appends to `T_LEDGER` (tests/test_history_rev_content_base.py).
HISTORY_REV_SHARED_FLOOR_MS = 1795231800000          # 2026-11-21T03:30:00Z
#: A wholesale DELETE (the boot heals) leaves holes in every series: the oldest deleted
#: key and when — a series that has not been covered since must reach back to it.
GLOBAL_UNSEALED_FROM_KEY = "unsealed_from_ts"
GLOBAL_UNSEALED_AT_KEY = "unsealed_at_s"


def _create_meta_tables(c: sqlite3.Connection) -> None:
    for ddl in _META_DDL:
        c.execute(ddl)
    cols = {row[1] for row in c.execute("PRAGMA table_info(series_meta)").fetchall()}
    if "history_rev" not in cols:      # a pre-release dev store
        c.execute("ALTER TABLE series_meta ADD COLUMN history_rev INTEGER NOT NULL DEFAULT 0")
    for col, typ in (("sealed_through", "REAL"), ("sealed_checked_at", "REAL"),
                     ("unsealed_from", "INTEGER"), ("covered_at", "REAL"),
                     ("adj_basis", "TEXT"), ("history_changed_from", "INTEGER"),
                     ("history_changed_since", "INTEGER"), ("history_change_kind", "TEXT"),
                     ("verified_checked_at", "REAL")):
        if col not in cols:
            c.execute(f"ALTER TABLE series_meta ADD COLUMN {col} {typ}")


_hlc_lock = threading.Lock()
_hlc_last_ms = 0
_hlc_seeded = False


def _hlc_seed() -> int:
    """The highest stamp the store already holds (its floor and every series' revs), read once per process
    (D4): a new process whose wall clock stepped back never stamps below what it served before. Read-only,
    a separate connection, never raises (0 when the store cannot be read)."""
    try:
        c = sqlite3.connect(f"file:{_DB_PATH}?mode=ro", uri=True, timeout=1)
        try:
            vals = [HISTORY_REV_SHARED_FLOOR_MS]
            # ONE pass over series_meta for both maxima (no index on either: each MAX is a full scan); an older store
            # without one of the columns falls back to one statement per column, as before
            def _read(sql) -> bool:
                try:
                    row = c.execute(sql).fetchone() or ()
                except sqlite3.OperationalError:
                    return False
                vals.extend(int(float(v)) for v in row if v is not None)
                return True
            _read("SELECT MAX(v) FROM store_meta WHERE k='rev_floor_ms'")
            if not _read("SELECT MAX(rev), MAX(history_rev) FROM series_meta"):
                _read("SELECT MAX(rev) FROM series_meta")
                _read("SELECT MAX(history_rev) FROM series_meta")
            return max(vals)
        finally:
            c.close()
    except Exception:                                    # noqa: BLE001 - a clock must never fail
        return 0


def prime_clock() -> None:
    """Seed this process's clock (`_now_ms`) NOW, if it is not yet: a no-op after the first call (a flag read).

    ⭐ OUTSIDE THE WRITE LOCK (2026-12-17). The seed scans series_meta twice over (no index on rev / history_rev) on a
    connection of its own, and the first `_now_ms()` of a process ran it INSIDE the first writer's transaction under the
    store write lock: bars-api's first live push after a restart logged `bump=2513ms` (the next push: `bump=3ms`), its
    whole hold 5,451 ms. Every hot writer calls this BEFORE it takes the lock (put_bars, put_bars_many,
    bump_history_once), and the leader primes it once its boot install is done. The seed and the clock are exactly as
    before; only where the read happens moved. Never raises."""
    global _hlc_last_ms, _hlc_seeded
    if _hlc_seeded:
        return
    seed = _hlc_seed()
    with _hlc_lock:
        _hlc_last_ms = max(_hlc_last_ms, seed)
        _hlc_seeded = True


def _now_ms() -> int:
    """This process's hybrid-logical clock in ms: wall time, but strictly increasing
    across calls (two writes in one millisecond still get distinct, ordered revs), and
    never below what the store already holds (`_hlc_seed`, once per process: `prime_clock`)."""
    global _hlc_last_ms
    prime_clock()
    with _hlc_lock:
        _hlc_last_ms = max(_hlc_last_ms + 1, int(time.time() * 1000))
        return _hlc_last_ms


_UNSET = object()


def _served_floor(c: sqlite3.Connection) -> int:
    """The least history_rev `series_meta` serves a held series at (the store floor, the shared floor): a write's
    `history_changed_since` is max(the row's old history_rev, this)."""
    return max(int(_store_floors(c)[0]), HISTORY_REV_SHARED_FLOOR_MS)


def _keyed(v, t: str, tf: str):
    """`v` (an int, {(ticker, tf): int} or None) for one series, as an int or None."""
    if isinstance(v, dict):
        x = v.get((t, tf), v.get((t.lower(), tf)))
        if x is None:
            x = next((y for (a, b), y in v.items() if str(a).upper() == t and str(b) == tf), None)
        return None if x is None else int(x)
    return None if v is None or v is _UNSET else int(v)


def bump_series_revs(c: sqlite3.Connection, keys, *, deleted: bool = False,
                     history=(), deleted_from=None, changed_from=_UNSET, change_kind=None) -> None:
    """Advance `rev` of every (ticker, tf) in `keys` INSIDE the caller's open write
    transaction (same commit as the rows). `history` = the keys whose write changed
    sealed history (`True` = all of them); `deleted=True` implies history for every key
    and invalidates the series' proofs; `deleted_from` = the OLDEST deleted key (int, or
    {(ticker, tf): int}) — a later seal must reach back to it (`unsealed_from`). None =
    every row of the series went (or a full rebuild), nothing below to distrust.
    `changed_from` = the OLDEST bucket key a `history` write changed (int, or {(ticker, tf): int}; None = unknown):
    with `deleted_from` it becomes `history_changed_from` (see _HCF_SET); unknown in either => NULL (everything).
    Every caller that passes `history` names `changed_from` and every one that passes `deleted` names `deleted_from`
    (tests/test_history_changed_from.py reads the call sites).
    Self-heals a store that predates the meta table."""
    keys = sorted({(str(t).upper(), str(tf)) for t, tf in keys})
    if not keys:
        return
    explicit = (set(keys) if history is True
                else {(str(t).upper(), str(tf)) for t, tf in (history or ())})
    hist = set(keys) if deleted else explicit
    now_ms = _now_ms()
    since = _served_floor(c)                             # what series_meta served below the row

    def _from(t, tf):
        return _keyed(deleted_from, t, tf)

    def _hcf(t, tf):
        parts = []
        if deleted:
            parts.append(_from(t, tf))
        if (t, tf) in explicit:
            parts.append(_keyed(changed_from, t, tf))
        return None if not parts or any(p is None for p in parts) else min(parts)
    batches = []
    if deleted:
        now_s = time.time()
        batches.append((_REV_DELETE_UPSERT_SQL,
                        [(t, tf, now_ms, now_ms, now_s, _from(t, tf), _hcf(t, tf), since) for t, tf in keys]))
    else:
        h = [(t, tf, now_ms, now_ms, _hcf(t, tf), since) for t, tf in keys if (t, tf) in hist]
        p = [(t, tf, now_ms) for t, tf in keys if (t, tf) not in hist]
        if h:
            batches.append((_REV_HISTORY_UPSERT_SQL, h))
        if p:
            batches.append((_REV_UPSERT_SQL, p))
    for sql, params in batches:
        try:
            c.executemany(sql, params)
        except sqlite3.OperationalError as e:
            msg = str(e).lower()
            if "no such table" not in msg and "no column" not in msg and "has no column" not in msg:
                raise
            _create_meta_tables(c)
            c.executemany(sql, params)
    if hist:
        # (2026-11-30) the KIND of this history change: "additive" (new keys in holes only, nothing held rewritten) lets a
        # holder merge; anything else (a rewrite, a delete, a caller that does not say) is NULL = reset as before.
        kp = [((None if deleted else (change_kind or {}).get((t, tf))), t, tf) for t, tf in keys if (t, tf) in hist]
        try:
            c.executemany("UPDATE series_meta SET history_change_kind=? WHERE ticker=? AND tf=?", kp)
        except sqlite3.OperationalError as e:
            if "no such column" not in str(e).lower() and "no column" not in str(e).lower():
                raise
            _create_meta_tables(c)
            c.executemany("UPDATE series_meta SET history_change_kind=? WHERE ticker=? AND tf=?", kp)
    if deleted:
        _drop_pending_verified(keys)
    _stamp_txn(c, keys)
    if hist:
        _log_deep_history_bumps(c, [k for k in keys if k in hist], _hcf)


#: (2026-11-30, member history loss on XPO:60 / ALX:1 / STLD:15) a history bump whose changed_from lies more than this far
#: behind the series' tail tells every holder to re-read years of history: one log line each, naming the caller
DEEP_HISTORY_LOG_S = 30 * 86400


def _caller_tag() -> str:
    """module.func:line of the nearest frame outside this module (sys._getframe; no stack extraction, no linecache)."""
    import sys
    f = sys._getframe(2)
    while f is not None and f.f_code.co_filename.replace("\\", "/").endswith("/bars_sqlite.py"):
        f = f.f_back
    if f is None:
        return "?"
    mod = f.f_code.co_filename.replace("\\", "/").rsplit("/", 1)[-1]
    return f"{mod[:-3] if mod.endswith('.py') else mod}.{f.f_code.co_name}:{f.f_lineno}"


def _key_seconds(tf: str, k) -> float:
    """A stored key as epoch seconds: D/W/M keys are YYYYMMDD."""
    if str(tf) in ("D", "W", "M"):
        s = str(int(k))
        return datetime(int(s[:4]), int(s[4:6]), int(s[6:8])).timestamp()
    return float(k)


def _log_deep_history_bumps(c, keys, hcf) -> None:
    """ONE aggregated WARNING per call for the keys whose history_changed_from is > DEEP_HISTORY_LOG_S behind the
    series' newest row (or unknown): "N deep bumps caller=X first 10: SYM/tf(Nd) ...". At most 50 tail seeks per call;
    the caller is resolved only when something will log. Never raises (a failure logs once at debug)."""
    try:
        deep = []
        for t, tf in list(keys)[:50]:
            frm = hcf(t, tf)
            row = c.execute("SELECT MAX(ts) FROM ohlcv WHERE ticker=? AND tf=?", (t, tf)).fetchone()
            tail = row[0] if row else None
            if tail is None:
                continue
            tail_s = _key_seconds(tf, tail)
            if frm is None:
                deep.append(f"{t}/{tf}(all)")
                continue
            behind = tail_s - _key_seconds(tf, frm)
            if behind > DEEP_HISTORY_LOG_S:
                deep.append(f"{t}/{tf}({int(behind // 86400)}d)")
        if deep:
            _logger.warning("[bars-history-bump] %d deep bumps caller=%s first 10: %s",
                            len(deep), _caller_tag(), " ".join(deep[:10]))
    except Exception as e:  # noqa: BLE001 - a diagnostic never breaks a write
        _logger.debug("[bars-history-bump] diagnostic failed: %s", type(e).__name__)


def _differs(old: tuple, new: tuple) -> bool:
    for a, b in zip(old, new):
        if a is None or b is None:
            if a is not b:
                return True
        elif abs(float(a) - float(b)) > 1e-9 * max(1.0, abs(float(b))):
            return True
    return False


def _sealed_through_many(c: sqlite3.Connection, tf: str, tickers: list) -> dict:
    """{TICKER: sealed_through} (as `series_meta` states it) for many series at once."""
    rows = {}
    _rev_floor, store_pfloor = _store_floors(c)
    for i in range(0, len(tickers), 400):
        chunk = tickers[i:i + 400]
        qs = ",".join("?" for _ in chunk)
        try:
            for t, sealed, ck, uns, cov, pf in c.execute(
                    f"SELECT ticker, sealed_through, sealed_checked_at, unsealed_from, covered_at, "
                    f"proof_floor FROM series_meta WHERE tf=? AND ticker IN ({qs})",
                    [tf, *chunk]).fetchall():
                rows[t] = ((sealed, ck, uns, cov), max(store_pfloor, float(pf or 0)))
        except sqlite3.OperationalError:
            break
    with _pending_lock:
        pend = {t: list(_pending_seals.get((t, tf), ())) for t in tickers
                if (t, tf) in _pending_seals}
    glob = _store_unsealed(c)
    out = {}
    for t in set(rows) | set(pend):
        base, pf = rows.get(t, ((None, None, None, None), store_pfloor))
        st = _seal_state(base, pend.get(t, ()), pf, glob)
        if st[0] is not None:
            out[t] = st[0]
    return out


#: ⭐ THE MUTABLE WINDOW (one owner; `bars_fetch._DELTA_HEAL_WINDOW_SECONDS` is this
#: value). The stretch behind a series' stored tail that a tail repair may still rewrite
#: and that a client re-reads on every poll (`since = held tail - window`). Rows at or
#: below its floor change only with `history_rev`.
#: CLIENT_MUTABLE_WINDOW_S is the CLIENT's contract value (app/src/data/barStore/
#: network.js `MUTABLE_WINDOW_S`): a server window WIDER than it would leave rows the
#: repair rewrites without a history bump but outside the client's delta, so the env
#: value is clamped to it (narrower is safe: more rows count as history).
CLIENT_MUTABLE_WINDOW_S = 8 * 3600


def _mutable_window_from_env(raw) -> int:
    try:
        w = int(raw) if raw not in (None, "") else CLIENT_MUTABLE_WINDOW_S
    except (TypeError, ValueError):
        _logger.warning("[sqlite] BARS_DELTA_HEAL_WINDOW_SECONDS=%r is not an int; using %d",
                        raw, CLIENT_MUTABLE_WINDOW_S)
        return CLIENT_MUTABLE_WINDOW_S
    if w > CLIENT_MUTABLE_WINDOW_S:
        _logger.warning("[sqlite] BARS_DELTA_HEAL_WINDOW_SECONDS=%d exceeds the client "
                        "contract window %d; clamped (a wider server window under-bumps "
                        "history_rev)", w, CLIENT_MUTABLE_WINDOW_S)
        return CLIENT_MUTABLE_WINDOW_S
    return max(0, w)


MUTABLE_WINDOW_S = _mutable_window_from_env(os.environ.get("BARS_DELTA_HEAL_WINDOW_SECONDS"))
_DATE_TFS = ("D", "W", "M")


def history_floor(tf: str, tail) -> int | None:
    """The newest stored key that is HELD HISTORY for a series whose stored tail is
    `tail`: a client polling `since = tail - window` (server answers `ts > since`) never
    re-reads a row keyed at or below it, so a write that changes such a row must move
    `history_rev`. Intraday: `tail - MUTABLE_WINDOW_S`. D/W/M (YYYYMMDD keys; the daily
    delta rewrites only the tail period, `_delta_daily` & co.): every row before the
    tail. None = empty series (nothing is held)."""
    if tail is None:
        return None
    if tf in _DATE_TFS:
        return int(tail) - 1
    return int(tail) - int(MUTABLE_WINDOW_S)


def is_held_history(key, floor) -> bool:
    """⭐ THE window boundary, used by both sides: `_history_keys` (a change here moves
    history_rev) and the tail repair (`bars_fetch._delta_keep_bar` rewrites only rows that
    are NOT held history). The row AT the floor is history: the client asks
    `since = tail - window` and the server answers `ts > since`."""
    return floor is not None and int(key) <= int(floor)


def _series_ends(c: sqlite3.Connection, tf: str, tickers: list, *, newest: bool) -> dict:
    """{TICKER: newest (or oldest) stored key} for many series — one PK seek each, one
    statement per 400 series."""
    out: dict = {}
    order = "DESC" if newest else "ASC"
    for i in range(0, len(tickers), 400):
        chunk = tickers[i:i + 400]
        vals = ",".join("(?)" for _ in chunk)
        for t, k in c.execute(
                f"WITH w(t) AS (VALUES {vals}) SELECT w.t, (SELECT ts FROM ohlcv "
                f"WHERE ticker=w.t AND tf=? ORDER BY ts {order} LIMIT 1) FROM w",
                [*chunk, tf]).fetchall():
            if k is not None:
                out[t] = int(k)
    return out


def _begin_immediate(c: sqlite3.Connection) -> bool:
    """Open the write transaction BEFORE a writer reads what it judges its write by (`_history_keys`, the sealed
    span): another connection (a data_sync merge chunk) cannot commit between the judgement and the write, so the
    `history_changed_from` it records is the one the write makes (review of #3232, 4)."""
    if c.in_transaction:
        return False                                     # a caller's transaction: it already holds the lock
    c.execute("BEGIN IMMEDIATE")
    return True


def _rollback_quietly(c) -> None:
    try:
        if c is not None and c.in_transaction:
            c.rollback()
            _rolled_back(c)
    except Exception:                                    # noqa: BLE001
        pass


def _fold_history(acc: dict, hist: dict, kinds: dict) -> None:
    """Fold one slice's history change into `acc` (put_bars' `history_acc`): the oldest changed key per series, and
    the kind "rewrite" if any slice rewrote held history, else "additive"."""
    acc["hist"] = _min_merge(acc.get("hist") or {}, hist or {})
    k = acc.setdefault("kinds", {})
    for key, kind in (kinds or {}).items():
        k[key] = "rewrite" if "rewrite" in (k.get(key), kind) else kind


def bump_history_once(acc: dict, revs_out: dict | None = None) -> int:
    """The ONE history bump for a write that went in slices (put_bars' `history_acc`): every series whose slices
    changed held history gets `history_rev` moved once, `history_changed_from` = the oldest key over all slices,
    `history_changed_since` = what this store served before the FIRST slice's bump (none of the slices moved it),
    and the slices' combined kind. Its own write transaction. Returns how many series it bumped.
    `revs_out` (2026-12-17, the derived-bar rule's compare-and-set across slices, `bars_fetch._apply_rederive`):
    {(TICKER, tf): (rev before the bump, rev after it)} for every series bumped, read inside the bump's transaction."""
    hist = acc.get("hist") or {}
    if not hist:
        _clear_bump_marker(acc)
        return 0
    keys = sorted(hist)
    prime_clock()                                        # the clock's one-time seed read, never under the lock
    with _WRITE_LOCK:
        c = _conn()
        if c.in_transaction:
            c.commit()
            _committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            before = {k: _series_revs(c, k[0], (k[1],))[str(k[1])] for k in keys} if revs_out is not None else None
            bump_series_revs(c, keys, history=True, changed_from=hist, change_kind=acc.get("kinds") or {})
            if revs_out is not None:
                for k in keys:
                    revs_out[(str(k[0]).upper(), str(k[1]))] = (before[k], _series_revs(c, k[0], (k[1],))[str(k[1])])
            _stamp_txn(c, keys)
            c.commit()
            _committed(c)
        except BaseException:
            c.rollback()
            _rolled_back(c)
            raise
    acc["hist"], acc["kinds"] = {}, {}
    _clear_bump_marker(acc)
    return len(keys)


def _clear_bump_marker(acc: dict) -> None:
    """The write's pending-bump marker (rth_write_budget, review of #3461 N1) goes only once its bump is committed."""
    marker = acc.pop("marker", None)
    if marker is not None:
        from api.services import rth_write_budget
        rth_write_budget.clear_pending_bump(*marker)


def _min_merge(*ds) -> dict:
    """{key: min value} over several `_history_keys` answers."""
    out: dict = {}
    for d in ds:
        for k, v in d.items():
            out[k] = v if k not in out else min(out[k], v)
    return out


def _history_keys(c: sqlite3.Connection, tf: str, written, *, replace: bool = True, kinds: dict | None = None) -> dict:
    """{(TICKER, tf): the OLDEST changed key} for the series among `written` row tuples (ticker, tf, ts, o, h, l, c, v)
    whose write changes HELD HISTORY — a row a client may hold and will not re-read
    through `since=` deltas:
      * a row keyed at or below `history_floor(tf, stored tail)` (older than the mutable
        window, sealed or not — split re-adjust, merge, gap-fill, rebuild, deep write), or
      * a row whose bucket ENDED at or before the series' `sealed_through` (the region
        `complete_through` calls final),
    whose stored values differ (`replace`) or whose bucket was EMPTY inside the stored
    span (a hole: a client may hold the absence). A row older than the series' oldest
    stored row (prepending history) is not a change to anything held. Rows inside the
    mutable window and past the seal never count: deltas carry them (tail repairs, live
    updates, completing provisional rows). The stored tail is read BEFORE the write.
    Read under the caller's write lock; bounded by the rows being written (one PK seek
    per series + the written keys)."""
    by_t: dict = {}
    for r in written:
        by_t.setdefault(r[0], []).append(r)
    out: dict = {}
    if not by_t:
        return out
    tickers = list(by_t)
    tails = _series_ends(c, tf, tickers, newest=True)
    if not tails:
        return out                        # every series empty: nothing is held
    sealed = _sealed_through_many(c, tf, [t for t in tickers if t in tails])
    grid = None
    if sealed:
        from api.services import bar_contract
        grid = bar_contract.grid_for(tf)
    heads: dict | None = None
    for tkr, rs in by_t.items():
        tail = tails.get(tkr)
        if tail is None:
            continue
        floor = history_floor(tf, tail)
        st = sealed.get(tkr)
        hits = []
        for r in rs:
            k = int(r[2])
            if is_held_history(k, floor):
                hits.append(r)
            elif st is not None:
                b = bar_contract.bucket_bounds(tf, k, grid)
                if b is not None and b[1] <= st:
                    hits.append(r)
        if not hits:
            continue
        hits.sort(key=lambda r: int(r[2]))                # oldest first: the first change found is the oldest
        stored = {}
        for i in range(0, len(hits), 400):
            part = hits[i:i + 400]
            qs = ",".join("?" for _ in part)
            stored.update({int(t): v for t, *v in c.execute(
                f"SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker=? AND tf=? AND ts IN ({qs})",
                [tkr, tf, *[int(r[2]) for r in part]]).fetchall()})
        rewrite = False
        for r in hits:
            old = stored.get(int(r[2]))
            if old is None:
                if heads is None:
                    heads = _series_ends(c, tf, [t for t in tickers if t in tails], newest=False)
                if int(r[2]) > heads.get(tkr, tail):   # a hole inside the stored span
                    out.setdefault((tkr, tf), int(r[2]))
                    if kinds is None:
                        break
            elif replace and _differs(tuple(old), tuple(r[3:8])):
                out.setdefault((tkr, tf), int(r[2]))
                rewrite = True
                break
        if kinds is not None and (tkr, tf) in out:
            # ⭐ (2026-11-30) "additive": every held-history change is a NEW key in a hole (no held row rewritten), so a
            # holder may merge the new rows instead of resetting; "rewrite": a held row changed.
            kinds[(tkr, tf)] = "rewrite" if (rewrite or kinds.get((tkr, tf)) == "rewrite") else "additive"
    return out


# Process-local view of the store floors (also persisted to store_meta by the flusher,
# so a restart or another process reading this store sees them).
_floor_lock = threading.Lock()
_mem_floors = {"rev_floor_ms": 0.0, "proof_floor_s": 0.0}   # + global unsealed keys
_pending_floors: dict = {}


def _persist_floors_now(vals: dict) -> None:
    """Write the floors to store_meta at once (max-merge), on a short-lived connection of its own."""
    _roles.leader_only("store floor write")
    c = sqlite3.connect(_DB_PATH, timeout=5)
    _stamp_txn_all(c)
    try:
        c.executemany("INSERT INTO store_meta(k, v) VALUES (?, ?) "
                      "ON CONFLICT(k) DO UPDATE SET v = max(store_meta.v, excluded.v)", list(vals.items()))
        c.commit()
        _committed(c)
    finally:
        c.close()


def bump_store_floor(reason: str = "", deleted_from: int | None = None, persist: bool = False) -> None:
    """A WHOLESALE change (bars.db replaced by a snapshot, a bulk delete across many
    series): every series' served rev becomes >= now_ms and every proof taken before
    now is void. Lock-free for the caller (persisted by the meta flusher) so it is safe
    to call from any writer, including one holding its own connection or the lock.
    `deleted_from` = the oldest key a bulk DELETE removed (every series may now have a
    hole from there): no series is sealed again until a repair / fill reaches back to it."""
    _roles.leader_only("store floor bump")
    now_ms, now_s = float(_now_ms()), time.time()
    with _floor_lock:
        _mem_floors[REV_FLOOR_KEY] = max(_mem_floors[REV_FLOOR_KEY], now_ms)
        _mem_floors[PROOF_FLOOR_KEY] = max(_mem_floors[PROOF_FLOOR_KEY], now_s)
        _pending_floors[REV_FLOOR_KEY] = _mem_floors[REV_FLOOR_KEY]
        _pending_floors[PROOF_FLOOR_KEY] = _mem_floors[PROOF_FLOOR_KEY]
        if deleted_from is not None:
            prev = _mem_floors.get(GLOBAL_UNSEALED_FROM_KEY)
            _mem_floors[GLOBAL_UNSEALED_FROM_KEY] = (float(deleted_from) if not prev
                                                     else min(prev, float(deleted_from)))
            _mem_floors[GLOBAL_UNSEALED_AT_KEY] = now_s
            _pending_floors[GLOBAL_UNSEALED_FROM_KEY] = _mem_floors[GLOBAL_UNSEALED_FROM_KEY]
            _pending_floors[GLOBAL_UNSEALED_AT_KEY] = now_s
    with _pending_lock:
        _pending_verified.clear()       # every queued proof predates the floor
        _pending_seals.clear()
    # AFTER the floors and the dropped proofs are visible: every series' served value moved (the next stamp is a full)
    _stamp_all()
    _bump_gen()
    _logger.info("[sqlite] store floor bumped (%s)", reason or "wholesale change")
    if persist:
        # ⭐ D4 (2026-11-21): an INSTALL's floor reaches disk before the call returns. Left to the 1 s flusher,
        # a restart in that second served the new file at the worker's lower floor: every series this pod had
        # just served at the install instant FELL, and browsers refuse a lower history_rev. Only callers that
        # hold no write transaction pass persist=True; a failure falls back to the flusher, never raises.
        try:
            with _floor_lock:
                vals = {REV_FLOOR_KEY: _mem_floors[REV_FLOOR_KEY], PROOF_FLOOR_KEY: _mem_floors[PROOF_FLOOR_KEY]}
            _persist_floors_now(vals)
        except Exception as e:                           # noqa: BLE001
            _logger.warning("[sqlite] store floor persist deferred to the flusher: %s", e)
    _ensure_meta_flusher()


# Write-behind buffers: verified_through (TICKER, tf) -> (through, checked_at) of the newest proof, and seals
# (TICKER, tf) -> [(sealed, window_start, checked_at), ...] in the order they happened.
_pending_lock = threading.Lock()
_pending_verified: dict = {}
_pending_seals: dict = {}
_META_FLUSH_S = float(os.environ.get("BARS_META_FLUSH_SECONDS", "1.0"))
_flusher_started = False
_flusher_lock = threading.Lock()
_meta_flush_stats = {"flushes": 0, "chunks": 0, "rows": 0, "lock_ms_max": 0.0, "lock_ms_total": 0.0,
                     "errors": 0}


def _drop_pending_verified(keys) -> None:
    with _pending_lock:
        for k in keys:
            _pending_verified.pop(k, None)
            _pending_seals.pop(k, None)
    _stamp(keys)
    _bump_gen()


def _queue_seal_op(key, op: tuple) -> None:
    _roles.leader_only("seal proof")              # a follower's proofs would never be flushed (no flusher there)
    with _pending_lock:
        lst = _pending_seals.setdefault(key, [])
        if len(lst) >= 256:
            # ⛔ Never trim the OLDEST entries: a later seal is only valid on top of the
            # earlier ones (contiguity), so a trimmed head would let the rest be applied
            # to "no seal" and trusted. A runaway buffer (flusher dead) drops them ALL —
            # losing proofs only weakens what is claimed.
            lst.clear()
            return
        lst.append(op)
    _stamp([key])
    _bump_gen()
    _ensure_meta_flusher()


def record_sealed(ticker: str, tf: str, sealed: float, window_start: float,
                  checked_at: float, covers_from: float | None = None) -> None:
    """Queue a seal: a provider answer at `checked_at` rewrote the series from
    `window_start` (and, a gap-fill, restored missing rows from `covers_from`), so every
    bucket that ended by `sealed` is final — under `_apply_seal`'s rule. Visible
    in-process at once, other processes after a flush."""
    cov = float(window_start) if covers_from is None else min(float(window_start), float(covers_from))
    _queue_seal_op((ticker.upper(), str(tf)),
                   ("seal", float(sealed), float(window_start), float(checked_at), cov))


def record_cover(ticker: str, tf: str, covers_from: float, checked_at: float) -> None:
    """A provider answer at `checked_at` re-supplied the series from `covers_from` (a full
    / deep fetch): rows deleted at or after it are restored, so the series no longer has
    to reach back to its delete point to be sealed again (review #1098 F4 follow-up)."""
    _queue_seal_op((ticker.upper(), str(tf)),
                   ("cover", None, None, float(checked_at), float(covers_from)))


def _apply_seal(state: tuple, op: tuple, pfloor: float, glob: tuple) -> tuple:
    """THE seal rule (the only implementation — the flush persists what this returns).

    state = (sealed_through, sealed_checked_at, unsealed_from, covered_at)
    op    = ("seal", sealed, window_start, checked, covers_from)
          | ("cover", None, None, checked, covers_from)
    glob  = (global unsealed_from, its instant) from a bulk delete, or (None, None).

    A seal applies when its check is newer than the last delete / wholesale change and
    not older than the current seal's check, and EITHER its rewritten window starts at or
    before the current seal (contiguous proof) OR, with no seal, the answer reaches back
    to the oldest row deleted since (`unsealed_from`, and the bulk-delete point while
    this series has not been covered since it). With nothing deleted, the rows below the
    window are the repair's own already-final history."""
    cur, cur_ck, uns, cov = state
    kind, sealed, wstart, checked, covers = op
    if checked <= pfloor:
        return state
    eff = uns
    g_from, g_at = glob
    if g_from is not None and (cov is None or cov < g_at):
        eff = g_from if eff is None else min(eff, g_from)
    reaches = eff is None or covers <= eff
    if kind == "cover":
        if cur is None and reaches:
            return cur, cur_ck, None, checked
        return state
    if checked < (cur_ck or 0.0):
        return state
    if cur is not None:
        return (max(cur, sealed), checked, uns, cov) if wstart <= cur else state
    if reaches:
        return sealed, checked, None, checked
    return state


def _seal_state(row: tuple, pending, pfloor: float, glob: tuple) -> tuple:
    """(sealed_through, sealed_checked_at, unsealed_from, covered_at) as this store states
    it: the persisted state (a seal is void when its CHECK predates the floor — a delete
    or a wholesale change) with this process's unflushed ops applied in order."""
    sealed, ck, uns, cov = (None if x is None else float(x) for x in row)
    if sealed is not None and (ck is None or ck <= pfloor):
        sealed, ck = None, None
    state = (sealed, ck, uns, cov)
    for op in pending:
        state = _apply_seal(state, op, pfloor, glob)
    return state


def _merge_proof(prev, new) -> tuple:
    """Two queued proofs of one series, (through, checked_at) each: both max()-merged (a later ask never proves less:
    its reach is the market's publication watermark, which only grows). A delete drops the queued ones
    (`_drop_pending_verified`), a wholesale change all of them, so the floor is judged at the flush and the read."""
    if prev is None:
        return new
    return (max(prev[0], new[0]), max(prev[1], new[1]))


def record_verified(ticker: str, tf: str, through: float, checked_at: float | None = None) -> None:
    """Queue a proof (see `_VERIFIED_UPSERT_SQL`): the provider, asked at `checked_at`, had
    nothing newer through `through` (None = asked at `through` itself, the old reading).
    Readers see it at once in this process (`series_meta` merges the buffer); other
    processes after the next flush."""
    _roles.leader_only("verified proof")
    key = (ticker.upper(), str(tf))
    proof = (float(through), float(through if checked_at is None else max(float(checked_at), float(through))))
    with _pending_lock:
        _pending_verified[key] = _merge_proof(_pending_verified.get(key), proof)
    _stamp([key])
    _bump_gen()
    _ensure_meta_flusher()


#: ⭐ A FLUSH IS SLICED: at most this many series per transaction (2026-12-17). bars-api logged a 14.2 s hold of the
#: store write lock `by bars_cpu_pin._run`: a thread whose job is plumbing all the way down, on bars-api in steady state
#: only this module's meta flusher (`_ensure_meta_flusher` -> `flush_meta`; the weekly / off-session purges run there
#: only after a snapshot install). One flush wrote EVERY queued proof and seal in one transaction, and `_persist_seals`
#: reads and upserts one series_meta row per series (a settle pass, a coverage restore or a backed-up flusher queues
#: thousands), so the hold grew with the queue. Now each slice is its own transaction over whole series (a series'
#: proof and ALL its queued seal ops go together, in order: a seal is only valid on top of the earlier ones), the floors
#: ride the first slice, and the flusher thread is a bulk writer (`rth_write_budget.bulk_writes`): between slices a live
#: push takes the lock first. Each slice is popped from the queue only as it is written, so no series is out of both
#: the queue and the store for longer than one slice's transaction (as before, for the whole batch). A slice that fails
#: re-queues itself (max-merged, ahead of newer seal ops) and the flush stops; the next tick retries.
META_FLUSH_CHUNK = max(1, int(os.environ.get("BARS_META_FLUSH_CHUNK", "500") or 500))


def _take_meta_slice(limit: int) -> tuple:
    """Pop up to `limit` whole series from the queues: ({key: proof}, {key: [seal ops]})."""
    with _pending_lock:
        keys: dict = {}
        for k in _pending_verified:
            if len(keys) >= limit:
                break
            keys[k] = None
        if len(keys) < limit:
            for k in _pending_seals:
                if len(keys) >= limit:
                    break
                keys.setdefault(k, None)
        batch = {k: _pending_verified.pop(k) for k in keys if k in _pending_verified}
        seals = {k: list(_pending_seals.pop(k)) for k in keys if k in _pending_seals}
    return batch, seals


def flush_meta() -> int:
    """Write every queued proof + floor, META_FLUSH_CHUNK series per short transaction (block above). Returns rows
    written. A failure re-queues (max-merged) and is retried on the next tick."""
    with _pending_lock:
        queued = len(_pending_verified.keys() | _pending_seals.keys())
    with _floor_lock:
        floors = dict(_pending_floors)
        _pending_floors.clear()
    total, wrote = 0, False
    # the series queued NOW, in slices (what arrives meanwhile waits for the next tick: a flush always ends)
    for _ in range(max(1, -(-queued // META_FLUSH_CHUNK))):
        batch, seals = _take_meta_slice(META_FLUSH_CHUNK)
        with _floor_lock:
            pfloor = _mem_floors[PROOF_FLOOR_KEY]
        if not batch and not floors and not seals:
            break
        n = _flush_meta_slice(batch, seals, floors, pfloor)
        if n is None:
            break                                        # re-queued: the next tick retries
        total, wrote, floors = total + n, True, {}
    if wrote:
        _meta_flush_stats["flushes"] += 1
    return total


def _flush_meta_slice(batch: dict, seals: dict, floors: dict, pfloor) -> int | None:
    """ONE transaction: `floors`, the proofs in `batch` and the seal ops in `seals`. Rows written, or None when it
    failed (everything re-queued)."""
    seal_params = sum(len(v) for v in seals.values())

    def _write(c):
        if floors:
            c.executemany(
                "INSERT INTO store_meta(k, v) VALUES (?, ?) "
                "ON CONFLICT(k) DO UPDATE SET v = max(store_meta.v, excluded.v)",
                [kv for kv in floors.items() if kv[0] != GLOBAL_UNSEALED_FROM_KEY])
            if GLOBAL_UNSEALED_FROM_KEY in floors:
                c.execute("INSERT INTO store_meta(k, v) VALUES (?, ?) "
                          "ON CONFLICT(k) DO UPDATE SET v = min(store_meta.v, excluded.v)",
                          (GLOBAL_UNSEALED_FROM_KEY, floors[GLOBAL_UNSEALED_FROM_KEY]))
        if floors:
            _stamp_txn_all(c)
        if batch:
            _stamp_txn(c, list(batch))
            sf = max(float(pfloor or 0.0), float(_store_floors(c)[1] or 0.0))
            c.executemany(_VERIFIED_UPSERT_SQL,
                          [{"t": t, "tf": tf, "vt": vt, "ck": ck, "sf": sf}
                           for (t, tf), (vt, ck) in batch.items()])
        if seals:
            _persist_seals(c, seals)

    try:
        t0 = time.perf_counter()
        with _WRITE_LOCK:
            c = _conn()
            try:
                _write(c)
            except sqlite3.OperationalError as e:
                msg = str(e).lower()
                if "no such table" not in msg and "no column" not in msg and "no such column" not in msg:
                    raise
                c.rollback()
                _rolled_back(c)
                _create_meta_tables(c)
                _write(c)
            c.commit()
            _committed(c)
        held = (time.perf_counter() - t0) * 1000.0
        _meta_flush_stats["chunks"] += 1
        n = len(batch) + len(floors) + seal_params
        _meta_flush_stats["rows"] += n
        _meta_flush_stats["lock_ms_total"] += held
        _meta_flush_stats["lock_ms_max"] = max(_meta_flush_stats["lock_ms_max"], held)
        return n
    except Exception as e:                               # noqa: BLE001 — retried next tick
        _meta_flush_stats["errors"] += 1
        _logger.warning("[sqlite] meta flush failed (%s); re-queued", type(e).__name__)
        try:
            _conn().rollback()
            _rolled_back(_conn())
        except Exception:                                # noqa: BLE001
            pass
        with _pending_lock:
            for k, proof in batch.items():
                _pending_verified[k] = _merge_proof(_pending_verified.get(k), proof)
            for k, lst in seals.items():
                _pending_seals[k] = lst + _pending_seals.get(k, [])
        with _floor_lock:
            for k, v in floors.items():
                _pending_floors[k] = max(_pending_floors.get(k, 0.0), v)
        return None


def _persist_seals(c: sqlite3.Connection, seals: dict) -> None:
    """Apply queued seal ops to the persisted state with `_apply_seal` (read-modify-write
    under the caller's write transaction — the rule exists once, in Python)."""
    rev_floor, store_pfloor = _store_floors(c)
    glob = _store_unsealed(c)
    _stamp_txn(c, list(seals))
    for (t, tf), ops in seals.items():
        row = c.execute("SELECT sealed_through, sealed_checked_at, unsealed_from, covered_at, "
                        "proof_floor FROM series_meta WHERE ticker=? AND tf=?", (t, tf)).fetchone()
        base = row[:4] if row else (None, None, None, None)
        pf = max(store_pfloor, float(row[4] or 0)) if row else store_pfloor
        st = _seal_state(base, ops, pf, glob)
        c.execute("INSERT INTO series_meta(ticker, tf, rev, sealed_through, sealed_checked_at, "
                  "unsealed_from, covered_at) VALUES (?, ?, 0, ?, ?, ?, ?) "
                  "ON CONFLICT(ticker, tf) DO UPDATE SET sealed_through = excluded.sealed_through, "
                  "sealed_checked_at = excluded.sealed_checked_at, "
                  "unsealed_from = excluded.unsealed_from, covered_at = excluded.covered_at",
                  (t, tf, st[0], st[1], None if st[2] is None else int(st[2]), st[3]))


def reset_meta_state_for_tests() -> None:
    """Test-only: forget every unflushed proof / seal / floor and cached floor read
    (what a process restart forgets). The persisted store is untouched."""
    with _pending_lock:
        _pending_verified.clear()
        _pending_seals.clear()
    with _floor_lock:
        _pending_floors.clear()
        for k in list(_mem_floors):
            if k in (GLOBAL_UNSEALED_FROM_KEY, GLOBAL_UNSEALED_AT_KEY):
                del _mem_floors[k]
            else:
                _mem_floors[k] = 0.0
    _floors_cache.clear()


def meta_flush_stats() -> dict:
    with _pending_lock:
        pending = len(_pending_verified)
    return dict(_meta_flush_stats, pending=pending)


def _ensure_meta_flusher() -> None:
    global _flusher_started
    if _flusher_started or _META_FLUSH_S <= 0:
        return
    with _flusher_lock:
        if _flusher_started:
            return
        _flusher_started = True

        def _loop():
            while True:
                time.sleep(_META_FLUSH_S)
                try:
                    with _rth.bulk_writes("meta flush"):     # between its slices, a live push goes first
                        flush_meta()
                except Exception:                        # noqa: BLE001
                    pass

        threading.Thread(target=_cpu_pin.bg(_loop), name="bars-meta-flush", daemon=True).start()


_FLOORS_TTL_S = 1.0
_floors_cache: dict = {}        # db path -> (monotonic read time, epoch, rev_floor, proof_floor)


def _store_meta_cached(c: sqlite3.Connection) -> dict:
    """store_meta, re-read at most once a second (and after every epoch bump): it moves
    only on wholesale changes."""
    now = time.monotonic()
    hit = _floors_cache.get(_DB_PATH)
    if hit is not None and hit[1] == _db_epoch and now - hit[0] < _FLOORS_TTL_S:
        return hit[2]
    vals: dict = {}
    try:
        vals = {k: float(v) for k, v in c.execute("SELECT k, v FROM store_meta").fetchall()
                if v is not None}
    except sqlite3.OperationalError:
        pass
    _floors_cache[_DB_PATH] = (now, _db_epoch, vals)
    return vals


def _store_floors(c: sqlite3.Connection) -> tuple[float, float]:
    """The store-wide floors (persisted; another process may have raised them) merged
    with this process's."""
    vals = _store_meta_cached(c)
    return (max(_mem_floors[REV_FLOOR_KEY], vals.get(REV_FLOOR_KEY, 0.0)),
            max(_mem_floors[PROOF_FLOOR_KEY], vals.get(PROOF_FLOOR_KEY, 0.0)))


def _store_unsealed(c: sqlite3.Connection) -> tuple:
    """(oldest bulk-deleted key, when) — persisted merged with this process's — or (None, None)."""
    vals = _store_meta_cached(c)
    frm = [x for x in (vals.get(GLOBAL_UNSEALED_FROM_KEY), _mem_floors.get(GLOBAL_UNSEALED_FROM_KEY))
           if x]
    at = [x for x in (vals.get(GLOBAL_UNSEALED_AT_KEY), _mem_floors.get(GLOBAL_UNSEALED_AT_KEY)) if x]
    return (min(frm), max(at)) if frm and at else (None, None)


_META_SELECT = ("SELECT rev, history_rev, verified_through, proof_floor, sealed_through, "
                "sealed_checked_at, unsealed_from, covered_at{} FROM series_meta "
                "WHERE ticker=? AND tf=?")


_NO_ROW = object()


def series_meta(ticker: str, tf: str, _conn_override=None, _row=_NO_ROW) -> dict:
    """{"rev", "history_rev", "verified_through", "sealed_through", "adj_basis"} for a stored
    series, as THIS store states it (persisted value merged with this process's unflushed
    proofs). rev 0 = no write recorded since the meta table existed (still a valid rev; it
    only grows). `adj_basis` = the split-adjustment basis id the stored rows are on
    (`adjustment_basis.basis_id`; None = unknown); `adj_events` = the applied events it
    names (the column stores their canonical text). Never raises: an unreadable store
    answers rev 0 / no proof."""
    key = (ticker.upper(), str(tf))
    rev, hrev, vt, pfloor = 0, 0, None, _mem_floors[PROOF_FLOOR_KEY]
    vck = None
    hrow, floor_ms = 0, 0
    adj = None
    hcf = hcs = None
    kind_col = None
    seal_row = (None, None, None, None)
    glob = (None, None)
    try:
        c = _conn_override if _conn_override is not None else _conn()
        rev_floor, store_pfloor = _store_floors(c)
        if _row is not _NO_ROW:
            row = _row             # series_meta_many: the row of its ONE bulk read (same columns, same order)
        else:
            row = None
            # A store installed from a snapshot that predates a column (never ALTERed on a read path): every other
            # field still reads; the basis / the changed-from pair are unknown.
            for extra in (", adj_basis, history_changed_from, history_changed_since, history_change_kind, verified_checked_at",
                          ", adj_basis, history_changed_from, history_changed_since, history_change_kind",
                          ", adj_basis, history_changed_from, history_changed_since", ", adj_basis", ""):
                try:
                    row = c.execute(_META_SELECT.format(extra), key).fetchone()
                    break
                except sqlite3.OperationalError:
                    continue
        if row:
            if len(row) > 8:
                adj = row[8]           # canonical applied-event text (adjustment_basis)
            if len(row) > 10:
                hcf, hcs = row[9], row[10]
            if len(row) > 11:
                kind_col = row[11]     # (review B1 of #3435) the kind from the SAME row as the pair: never a second read
            if len(row) > 12 and row[12] is not None:
                vck = float(row[12])   # when the stored proof was ASKED (NULL: an older proof, judged by its value)
            rev = int(row[0] or 0)
            hrev = int(row[1] or 0)
            vt = float(row[2]) if row[2] is not None else None
            pfloor = max(pfloor, float(row[3] or 0))
            seal_row = (row[4], row[5], row[6], row[7])
        hrow, floor_ms = hrev, int(rev_floor)            # the series' own number, for the stamp (D6)
        # The shared floor covers every series this store HOLDS; one never written keeps "rev 0 = no write".
        shared = HISTORY_REV_SHARED_FLOOR_MS if row else 0
        # The changed-from pair holds only while the series' OWN history_rev is what is served: a floor above it is a
        # wholesale change (an install) that says nothing about which rows moved.
        if not row or hrev < max(floor_ms, shared) or hcf is None or hcs is None:
            hcf = hcs = None
        hrev = max(hrev, floor_ms, shared)
        rev = max(rev, floor_ms, shared, hrev if row else 0)          # a history change is a change
        pfloor = max(pfloor, store_pfloor)
        glob = _store_unsealed(c)
    except Exception:                                    # noqa: BLE001
        hcf = hcs = None
    with _pending_lock:
        pend = _pending_verified.get(key)
        seals = list(_pending_seals.get(key, ()))
    # ⛔ A proof is void when its ASK predates the floor, not its value (see `verified_checked_at`): the stored one
    # and this process's queued one are each judged so, then the newer reach wins.
    valid = [p for p, asked in ((vt, vck if vck is not None else vt), (pend or (None, None)))
             if p is not None and asked > pfloor]
    vt = max(valid) if valid else None
    sealed, sealed_ck, _uns, _cov = _seal_state(seal_row, seals, pfloor, glob)
    adj_events = adj_id = None
    if adj is not None:
        # ⛔ The stamp holds only while the series is the one it was taken on (review of
        # #1144 D3): same history_rev AND same first stored row — a later write that changed
        # held history or prepended rows (an old-basis fallback, a merge) voids it.
        from api.services import adjustment_basis as _ab
        st = _ab.parse_stamp(adj)
        # ⭐ D6 (2026-11-21): a stamp binds to the series' OWN history_rev (`hrow`), so a floor (a store's or the
        # shared one) never voids it; one bound before that, to max(own, store floor), still holds.
        if st is not None and st[0] in (hrow, max(hrow, floor_ms)):
            try:
                first = c.execute("SELECT MIN(ts) FROM ohlcv WHERE ticker=? AND tf=?", key).fetchone()[0]
            except Exception:                            # noqa: BLE001
                first = -1
            if first == st[1]:
                adj_events = st[2]
                adj_id = _ab.basis_id(adj_events)
    if hcs is not None and int(hcs) >= hrev:
        hcf = hcs = None                                  # a pair that does not describe a step up: unknown
    # (2026-11-30) "additive" only with a known pair, read from the same row (unknown / an old store = a reset)
    kind = kind_col if (hcf is not None and kind_col == "additive") else None
    return {"rev": rev, "history_rev": hrev, "verified_through": vt,
            "sealed_through": sealed, "sealed_checked_at": sealed_ck,
            "adj_basis": adj_id, "adj_events": adj_events,
            # ⭐ every row keyed before `history_changed_from` is what this store served at any history_rev in
            # [history_changed_since, history_rev); None = unknown (everything may have changed). _HCF_SET.
            "history_changed_from": None if hcf is None else int(hcf),
            "history_changed_since": None if hcs is None else int(hcs),
            "history_change_kind": kind}


def series_meta_many(keys=None) -> dict:
    """{(TICKER, tf): series_meta(...)} for every series in the store (or for `keys`), from ONE bulk SELECT of
    series_meta (the contract stamp's full, api/services/contract_stamp.py). Each value is `series_meta`'s own answer
    for that row (the same function, handed the row), so the two can never differ. A key with no row answers as
    `series_meta` does for a series with no row."""
    c = _conn()
    cols = "rev, history_rev, verified_through, proof_floor, sealed_through, sealed_checked_at, unsealed_from, covered_at"
    rows = None
    for extra in (", adj_basis, history_changed_from, history_changed_since, history_change_kind, verified_checked_at",
                  ", adj_basis, history_changed_from, history_changed_since, history_change_kind",
                  ", adj_basis, history_changed_from, history_changed_since", ", adj_basis", ""):
        try:                                             # the same column fallback as series_meta's own read
            rows = c.execute(f"SELECT ticker, tf, {cols}{extra} FROM series_meta").fetchall()
            break
        except sqlite3.OperationalError:
            continue
    rows = rows or []
    by = {(str(r[0]).upper(), str(r[1])): tuple(r[2:]) for r in rows}
    want = sorted(by) if keys is None else sorted({(str(t).upper(), str(tf)) for t, tf in keys})
    return {k: series_meta(k[0], k[1], _conn_override=c, _row=by.get(k)) for k in want}


def daily_bydate_index_ready() -> bool:
    """True if the by-date daily index exists — a cheap catalog check (no build)."""
    try:
        return _conn().execute(
            "SELECT 1 FROM sqlite_master WHERE type='index' AND name=? AND tbl_name='ohlcv'",
            (DAILY_BYDATE_INDEX,),
        ).fetchone() is not None
    except Exception:
        return False


#: How long the by-date build may WAIT for bars.db's write lock before giving up
#: (it then retries at its next opportunity). ⛔ SHORT ON PURPOSE. This used to be
#: 600 000 ms: a build that could queue ten minutes behind another writer and then
#: hold the write lock itself for the whole multi-minute build. A build that cannot
#: get the lock promptly steps aside; it never queues.
BYDATE_BUILD_BUSY_MS = 2000

_bydate_build_lock = threading.Lock()     # held for a build's duration (dedupe only)
_bydate_state_lock = threading.Lock()     # guards the dict below; never held across I/O
_bydate_build_state = {
    "running": False,
    "started_at": None,
    "finished_at": None,
    "last_outcome": None,    # "built" | "already_present" | "busy" | "error: ..."
    "last_seconds": None,
    "trigger": None,
}


def bydate_build_state() -> dict:
    """Snapshot of the by-date build's last/current attempt (for the admin route)."""
    with _bydate_state_lock:
        out = dict(_bydate_build_state)
    out["index_present"] = daily_bydate_index_ready()
    out["busy_timeout_ms"] = BYDATE_BUILD_BUSY_MS
    return out


def ensure_daily_bydate_index(busy_timeout_ms: int = BYDATE_BUILD_BUSY_MS,
                              trigger: str = "manual") -> bool:
    """Build (once) a PARTIAL, COVERING index over daily rows keyed BY DATE, so a
    whole-market "every ticker's close on date X" read is one contiguous index range-
    scan instead of a scan of the multi-GB daily partition.

    The base index (ticker, tf, ts DESC) leads with `ticker`, so `WHERE tf='D' AND
    ts BETWEEN…` can't use it — that read (the pre-~2004 Custom-Period Sort fallback)
    took MINUTES on cold, network-backed storage. `(ts, ticker, c) WHERE tf='D'` is
    daily-ONLY and COVERING, so the windowed read is index-only and fast even cold.
    Returns True when the index exists afterwards.

    ⛔⛔ NEVER CALL THIS FROM A BOOT OR REQUEST PATH (incident 2026-10-02). On the
    31 GB production store it is a ~13-minute full scan at the network volume's
    ~40 MB/s that holds bars.db's write transaction the whole time. Started 90 s
    after every boot, it ran while three deploys in a row failed their 600 s
    healthcheck. The index normally ARRIVES with the R2 snapshot
    (`data_sync._make_tarball` creates every `BARS_INDEX_DDL` index on the copy);
    on web this build is a fallback, reachable only through `bars_bydate_index`
    (the owner's admin trigger, or the flag-gated low-traffic window).

    Bounded two ways: a concurrent second call returns False at once instead of
    queueing a second build, and the build waits at most `busy_timeout_ms` for the
    write lock (another writer holding it => outcome "busy", False, retry later).

    Do NOT hold _WRITE_LOCK here: CREATE INDEX holds a SQLite write transaction for
    its entire build and every put_bars acquires _WRITE_LOCK, so holding it would
    block every bar write site-wide for minutes. Without it, put_bars contends at the
    SQLite level (fail-fast 2 s + retry) for the build's duration."""
    if daily_bydate_index_ready():
        with _bydate_state_lock:
            _bydate_build_state["last_outcome"] = "already_present"
        return True
    if not _bydate_build_lock.acquire(blocking=False):
        return False  # a build is already running; never queue a second one
    t0 = time.time()
    with _bydate_state_lock:
        _bydate_build_state.update(running=True, started_at=int(t0), finished_at=None,
                                   trigger=trigger)
    outcome = "error"
    try:
        bc = sqlite3.connect(_DB_PATH, check_same_thread=False,
                             timeout=max(0.0, busy_timeout_ms / 1000.0))
        try:
            bc.execute("PRAGMA journal_mode=WAL")
            bc.execute(f"PRAGMA busy_timeout={int(busy_timeout_ms)}")
            bc.execute("PRAGMA temp_store=MEMORY")
            bc.execute(BARS_INDEX_DDL[DAILY_BYDATE_INDEX])
            bc.commit()
            _committed(bc)
        finally:
            bc.close()
        outcome = "built"
        print(f"[sqlite-index] built {DAILY_BYDATE_INDEX} in {time.time() - t0:.1f}s "
              f"(trigger={trigger})")
        return True
    except sqlite3.OperationalError as e:
        msg = str(e).lower()
        outcome = "busy" if ("locked" in msg or "busy" in msg) else f"error: {e}"
        print(f"[sqlite-index] {DAILY_BYDATE_INDEX} not built after {time.time() - t0:.1f}s "
              f"({outcome}); will retry later")
        return False
    except Exception as e:
        outcome = f"error: {e}"
        print(f"[sqlite-index] {DAILY_BYDATE_INDEX} build failed after {time.time() - t0:.1f}s: {e}")
        return False
    finally:
        with _bydate_state_lock:
            _bydate_build_state.update(running=False, finished_at=int(time.time()),
                                       last_outcome=outcome,
                                       last_seconds=round(time.time() - t0, 1))
        _bydate_build_lock.release()


def ensure_indexes_at(db_path: str) -> list[str]:
    """Create every `BARS_INDEX_DDL` index MISSING from the bars.db at `db_path`.

    For a PRIVATE copy -- the snapshot `data_sync._make_tarball` is about to ship.
    Nothing else has it open, so there is no lock to wait on and no member traffic
    to starve. Returns the names it had to create ([] when the copy already carried
    them all). Raises on failure: a snapshot that cannot be given its indexes must
    not ship without them."""
    c = sqlite3.connect(db_path)
    try:
        present = {r[0] for r in c.execute(
            "SELECT name FROM sqlite_master WHERE type='index'").fetchall()}
        created = []
        for name, ddl in expected_index_ddl(c).items():
            if name in present:
                continue
            c.execute(ddl)
            created.append(name)
        c.commit()
        _committed(c)
        return created
    finally:
        c.close()


def daily_coverage_probe(start_ymd: int, end_ymd: int) -> dict:
    """Fast diagnostic: does bars.db actually HOLD daily data near these dates?
    Uses the by-date index when present (else best-effort). Answers the real question
    behind a stuck pre-2004 sort — is it slow, or is the deep history simply absent on
    this pod?"""
    import time as _t
    out = {"index_ready": daily_bydate_index_ready(), "path": _DB_PATH}
    c = _conn()

    def _window(to_ymd):
        frm = int(to_ymd) - 30
        t0 = _t.time()
        try:
            n = c.execute(
                "SELECT COUNT(*) FROM ohlcv WHERE tf='D' AND ts<=? AND ts>=? AND c>0",
                (int(to_ymd), frm),
            ).fetchone()[0]
            samp = [r[0] for r in c.execute(
                "SELECT DISTINCT ticker FROM ohlcv WHERE tf='D' AND ts<=? AND ts>=? AND c>0 LIMIT 8",
                (int(to_ymd), frm),
            ).fetchall()]
        except Exception as e:
            return {"error": str(e), "ms": round((_t.time() - t0) * 1000)}
        return {"count": n, "sample": samp, "ms": round((_t.time() - t0) * 1000)}

    try:
        t0 = _t.time()
        row = c.execute("SELECT MIN(ts), MAX(ts) FROM ohlcv WHERE tf='D'").fetchone()
        out["daily_min_ts"], out["daily_max_ts"] = (row or (None, None))
        out["minmax_ms"] = round((_t.time() - t0) * 1000)
    except Exception as e:
        out["minmax_error"] = str(e)
    out["start_window"] = _window(start_ymd)
    out["end_window"] = _window(end_ymd)
    return out


_COVERAGE_CACHE = {"ts": 0.0, "data": None}


def coverage_stats(sample: list[str] | None = None, universe: list[str] | None = None,
                   *, fresh_within_days: int = 5, n: int = 400) -> dict:
    """Universe-WARMTH snapshot — the ground-truth measure of "how much of the
    universe is instant on first view". SAMPLE-BASED and FAST by design: a
    COUNT(DISTINCT ticker) walks 100M+ rows on the multi-GB db (>55s, RAM-heavy),
    so instead we probe a random N of each passed list via the PK-indexed
    get_last_ts (~1ms each) and report the % with a RECENT daily bar. `sample` =
    the liquid set (cap_universe); `universe` = the full long-tail set — the
    long-tail % is the real "are obscure movers warm" number. Cached 5min. READ-ONLY."""
    import time as _t
    now = _t.time()
    cached = _COVERAGE_CACHE["data"]
    if cached and now - _COVERAGE_CACHE["ts"] < 300:
        return cached
    from datetime import datetime, timedelta
    import random
    cutoff = int((datetime.utcnow() - timedelta(days=fresh_within_days)).strftime("%Y%m%d"))
    out = {"path": _DB_PATH, "at": int(now)}

    def _probe(syms, label):
        try:
            pool = list({s for s in syms if s})
            if not pool:
                return
            picked = random.sample(pool, min(n, len(pool)))
            t0 = _t.time()
            have = fresh = 0
            for s in picked:
                lt = get_last_ts(s, "D")
                if lt:
                    have += 1
                    if int(lt) >= cutoff:
                        fresh += 1
            k = len(picked)
            out[f"{label}_n"] = k
            out[f"{label}_have_pct"] = round(100.0 * have / k, 1) if k else 0.0
            out[f"{label}_fresh_pct"] = round(100.0 * fresh / k, 1) if k else 0.0  # % WARM
            out[f"{label}_ms"] = round((_t.time() - t0) * 1000)
        except Exception as e:  # noqa: BLE001
            out[f"{label}_error"] = str(e)

    if sample:
        _probe(sample, "cap")
    if universe:
        _probe(universe, "univ")
        # extrapolate an approximate warm-ticker count for the whole universe
        fp = out.get("univ_fresh_pct")
        if fp is not None:
            out["univ_size"] = len({s for s in universe if s})
            out["est_warm_tickers"] = int(round(out["univ_size"] * fp / 100.0))
    _COVERAGE_CACHE.update(ts=now, data=out)
    return out


def delete_bars(ticker: str | None = None, tf: str | None = None) -> int:
    """Delete rows by (ticker, tf). Either may be None to wildcard.
    Returns rows deleted."""
    c = _conn()
    if ticker and tf:
        cur = c.execute("DELETE FROM ohlcv WHERE ticker=? AND tf=?", (ticker.upper(), tf))
        if cur.rowcount:
            bump_series_revs(c, [(ticker, tf)], deleted=True, deleted_from=None)   # every row went
    elif tf:
        cur = c.execute("DELETE FROM ohlcv WHERE tf=?", (tf,))
    elif ticker:
        cur = c.execute("DELETE FROM ohlcv WHERE ticker=?", (ticker.upper(),))
    else:
        cur = c.execute("DELETE FROM ohlcv")
    c.commit()
    _committed(c)
    if cur.rowcount and not (ticker and tf):
        bump_store_floor("delete_bars wildcard")
    return cur.rowcount


def delete_rows_if_unchanged(ticker: str, tf: str, snapshot: dict, before_commit=None) -> list:
    """Delete the rows of (ticker, tf) at the keys of `snapshot` ({ts: (ts, o, h, l, c, v)}) ONLY where the stored row
    still equals its snapshot, read and deleted under the write lock in one transaction, so a late write (a live fold,
    a repair) between a reconcile's read and its delete is never erased. `before_commit(c, gone)` runs INSIDE that
    transaction with exactly the keys deleted (an undo log written atomically with the delete; raising rolls the delete
    back). Returns the keys deleted."""
    if not snapshot:
        return []
    tkr = ticker.upper()
    keys = sorted(int(k) for k in snapshot)
    gone = []
    with _WRITE_LOCK:
        c = _conn()
        try:
            for i in range(0, len(keys), 500):
                part = keys[i:i + 500]
                rows = c.execute(f"SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts IN "
                                 f"({','.join('?' * len(part))})", [tkr, str(tf), *part]).fetchall()
                for r in rows:
                    want = snapshot[int(r[0])]
                    if tuple(r[1:6]) == tuple(want[1:6]):
                        gone.append(int(r[0]))
            for i in range(0, len(gone), 500):
                part = gone[i:i + 500]
                c.execute(f"DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts IN ({','.join('?' * len(part))})",
                          [tkr, str(tf), *part])
            if gone:
                bump_series_revs(c, [(tkr, str(tf))], deleted=True, deleted_from=min(gone))
                if before_commit is not None:
                    before_commit(c, list(gone))
            c.commit()
            _committed(c)
        except BaseException:
            c.rollback()
            _rolled_back(c)
            raise
    return gone


def delete_rows(ticker: str, tf: str, keys) -> int:
    """Delete the stored rows of (ticker, tf) at exactly `keys` (a targeted repair: the reseal cleanup's artifacts), one
    transaction under the write lock, with the history bump a delete is (`deleted_from` = the oldest key removed)."""
    keys = sorted({int(k) for k in keys})
    if not keys:
        return 0
    tkr = ticker.upper()
    n = 0
    with _WRITE_LOCK:
        c = _conn()
        try:
            for i in range(0, len(keys), 500):
                part = keys[i:i + 500]
                cur = c.execute(f"DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts IN ({','.join('?' * len(part))})",
                                [tkr, str(tf), *part])
                n += cur.rowcount
            if n:
                bump_series_revs(c, [(tkr, str(tf))], deleted=True, deleted_from=keys[0])
            c.commit()
            _committed(c)
        except BaseException:
            c.rollback()
            _rolled_back(c)
            raise
    return n


def revert_seal(ticker: str, tf: str, to: float) -> int:
    """Lower (ticker, tf)'s seal to `to` where it is above it (never raise one; a seal claimed over rows that were
    wrong is withdrawn: the reseal cleanup). Pending seal ops are flushed first so none re-applies after. 1 if lowered."""
    flush_meta()
    key = (ticker.upper(), str(tf))
    with _WRITE_LOCK:
        c = _conn()
        try:
            cur = c.execute("UPDATE series_meta SET sealed_through = ? WHERE ticker=? AND tf=? "
                            "AND sealed_through IS NOT NULL AND sealed_through > ?",
                            (float(to), key[0], key[1], float(to)))
            if cur.rowcount:
                _stamp_txn(c, [key])
            c.commit()
            _committed(c)
        except BaseException:
            c.rollback()
            _rolled_back(c)
            raise
    return 1 if cur.rowcount else 0


def prune_before(tickers, tf: str, before_ts: int, *, chunk: int = 100) -> int:
    """Delete every `tf` row older than `before_ts` of each of `tickers`: a bounded-retention
    trim of the OLDEST rows (the first-frame seed's long-tail 1m, `ffseed_onemin.retention`).
    Returns rows deleted.

    One short write transaction per `chunk` tickers, so the trim never holds the write lock
    for long. The series it trims get `bump_series_revs(deleted=True)` (history changed, the
    one-writer rule) with `deleted_from=None`: a PREFIX trim leaves nothing below the kept rows
    to distrust, so the series may seal again from its new head; naming the oldest deleted row
    there would demand a provider answer reaching back below rows that were removed on purpose,
    and the series could never seal again."""
    total = 0
    names = sorted({str(t).upper() for t in (tickers or ()) if t})
    for i in range(0, len(names), max(1, int(chunk))):
        part = names[i:i + max(1, int(chunk))]
        qs = ",".join("?" * len(part))
        with _WRITE_LOCK:
            c = _conn()
            hit = [r[0] for r in c.execute(
                f"SELECT DISTINCT ticker FROM ohlcv WHERE tf=? AND ticker IN ({qs}) AND ts < ?",
                [str(tf), *part, int(before_ts)])]
            if not hit:
                continue
            hq = ",".join("?" * len(hit))
            cur = c.execute(f"DELETE FROM ohlcv WHERE tf=? AND ticker IN ({hq}) AND ts < ?",
                            [str(tf), *hit, int(before_ts)])
            bump_series_revs(c, [(t, str(tf)) for t in hit], deleted=True, deleted_from=None)
            c.commit()
            _committed(c)
            total += cur.rowcount
    return total


def retain_before(ticker: str, tf: str, before_ts: int, *, max_rows: int = 20000, lock_warn_ms: float = 250.0) -> dict:
    """A RETENTION trim (bars-api's own 1m retention, `bars_live_store` RETAIN1; review of #3595, 2 and 6): delete
    `ticker`'s `tf` rows older than `before_ts`, at most `max_rows` per write transaction (oldest first, so every
    transaction is itself a prefix trim), each holding the write lock only for its own chunk (a hold over
    `lock_warn_ms` is logged).

    ⭐ SEALS ARE KEPT WHEN THE TRIM IS ENTIRELY BELOW THEM. `prune_before` bumps with `deleted=True`, which NULLs
    `sealed_through` / `verified_through` and moves `proof_floor` (every proof of the series invalid), so a trimmed
    series would have to be re-proven by a provider read before its tail is served as sealed again. A prefix trim
    that leaves every row at or above `before_ts` untouched changes nothing those proofs vouch for when they reach
    at or past `before_ts`: such a series gets a HISTORY bump only (rev and history_rev move, history_changed_from
    NULL so a holder re-reads, proofs kept). A series whose seal or verified mark is BELOW `before_ts` (its proven
    rows are among those deleted) is bumped as a delete, exactly as `prune_before`.
    {rows, chunks, kept_seals, max_hold_ms}."""
    import logging as _lg
    tk, tfu, cut = str(ticker).upper(), str(tf), int(before_ts)
    out = {"rows": 0, "chunks": 0, "kept_seals": None, "max_hold_ms": 0.0}
    step = max(1, int(max_rows))
    while True:
        t0 = time.perf_counter()
        with _WRITE_LOCK:
            c = _conn()
            nth = c.execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf=? AND ts<? ORDER BY ts LIMIT 1 OFFSET ?",
                            (tk, tfu, cut, step)).fetchone()
            bound = cut if nth is None else int(nth[0])     # this chunk: rows below `bound` (at most `step` of them)
            cur = c.execute("DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts<?", (tk, tfu, bound))
            n = int(cur.rowcount or 0)
            if n:
                m = c.execute("SELECT sealed_through, verified_through FROM series_meta WHERE ticker=? AND tf=?",
                              (tk, tfu)).fetchone()
                proven = [x for x in (m or ()) if x is not None]
                keep = all(float(x) >= cut for x in proven)
                if keep:
                    bump_series_revs(c, [(tk, tfu)], history=True, changed_from=None)
                else:
                    bump_series_revs(c, [(tk, tfu)], deleted=True, deleted_from=None)
                out["kept_seals"] = keep if out["kept_seals"] is None else (out["kept_seals"] and keep)
            c.commit()
            _committed(c)
        held = (time.perf_counter() - t0) * 1000.0
        out["max_hold_ms"] = max(out["max_hold_ms"], round(held, 1))
        if held > lock_warn_ms:
            _lg.getLogger(__name__).warning("[bars] retain_before %s tf=%s: %d rows held the write lock %.0f ms",
                                            tk, tfu, n, held)
        out["rows"] += n
        out["chunks"] += 1 if n else 0
        if nth is None or not n:
            return out


def iter_tickers(conn: sqlite3.Connection):
    """Yield each distinct ticker in ohlcv, in order, by seeking the primary key.

    `SELECT DISTINCT ticker` reads every index entry, about 58M on the worker.
    Each step here is one index seek, so the cost follows the number of tickers."""
    current = ""
    while True:
        row = conn.execute(
            "SELECT ticker FROM ohlcv WHERE ticker>? ORDER BY ticker LIMIT 1",
            (current,),
        ).fetchone()
        if row is None:
            return
        current = row[0]
        yield current


# ── 60m grid migration (2026-11-10: clock hours → TradingView session grid) ──
# The stored tf=60 layout moved from 09:30(30 min), 10:00, 11:00 … 15:00 to
# TradingView's 09:30, 10:30 … 15:30 (bars_fetch.SIXTY_MIN_GRID). A row stamped
# on an ET :00 between 10:00 and the regular close can ONLY come from the old
# layout, and an old ticker's 09:30 row has the right key but 30 minutes of
# content — so detection is per row, healing is per TICKER: drop every 60m row
# of a ticker that has any, and the next request re-resamples from 15m.
_ET_ZONE = None


def is_old_grid_60m_ts(ts: int) -> bool:
    """True when a stored tf=60 ``ts`` is a pre-2026-11-10 clock-hour RTH bucket
    (an ET :00 in [10:00, regular close)), which the session grid never emits."""
    global _ET_ZONE
    from datetime import datetime
    if _ET_ZONE is None:
        from zoneinfo import ZoneInfo
        _ET_ZONE = ZoneInfo("America/New_York")
    try:
        dt = datetime.fromtimestamp(int(ts), tz=_ET_ZONE)
    except (TypeError, ValueError, OverflowError, OSError):
        return False
    if dt.minute != 0 or dt.second != 0:
        return False
    close_h = 16
    try:
        from api.services.nyse_calendar import NYSE_EARLY_CLOSES_YYYYMMDD
        if dt.year * 10000 + dt.month * 100 + dt.day in NYSE_EARLY_CLOSES_YYYYMMDD:
            close_h = 13
    except Exception:  # noqa: BLE001 — calendar unreadable → regular day
        pass
    return 10 <= dt.hour < close_h


def ticker_has_old_grid_60m(c: sqlite3.Connection, ticker: str, probe: int = 120) -> bool:
    """Index-seek both ends of a ticker's tf=60 rows for an old-layout bucket."""
    for order in ("DESC", "ASC"):
        rows = c.execute(
            f"SELECT ts FROM ohlcv WHERE ticker=? AND tf='60' ORDER BY ts {order} LIMIT ?",
            (ticker, int(probe)),
        ).fetchall()
        if any(is_old_grid_60m_ts(r[0]) for r in rows):
            return True
    return False


def _invalidate_60m_caches(tkr: str) -> None:
    try:
        from api.services import bars_disk_cache as _disk
        _disk.delete(tkr, "60")
    except Exception:  # noqa: BLE001 — a stale disk JSON is re-validated on read anyway
        pass
    try:
        from api.services.cache import cache as _mem
        _mem.delete_prefix(f"bars_{tkr}_60_")
        _mem.delete_prefix(f"histfull_{tkr}_60")
    except Exception:  # noqa: BLE001
        pass


def replace_ticker_tf_rows(ticker: str, tf: str, bars: list[dict]) -> tuple[int, int]:
    """Atomically replace ALL of (ticker, tf)'s rows with ``bars`` (validated like
    ``put_bars``). One transaction under the write lock: a reader sees the old set
    or the new one, never a mix. Returns (rows deleted, rows written)."""
    tkr = ticker.upper()
    keep, _rej = _writable_bars(tkr, tf, _grained(bars))
    rows = [(tkr, tf, int(b["t"]), *_row_values(b)) for b in keep]
    c = _conn()
    with _WRITE_LOCK:
        # ⛔ A rewrite that changes no value moves nothing (lead, 2026-11-29): the same rows -> no write, no rev, no
        # history_rev (every client holding the series would otherwise re-read all of it for nothing).
        old = c.execute("SELECT ticker, tf, ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts",
                        (tkr, tf)).fetchall()
        if len(old) == len(rows) and all(o[2] == n[2] and not _differs(tuple(o[3:8]), tuple(n[3:8]))
                                         for o, n in zip(old, sorted(rows, key=lambda r: r[2]))):
            return 0, 0
        try:
            cur = c.execute("DELETE FROM ohlcv WHERE ticker=? AND tf=?", (tkr, tf))
            deleted = cur.rowcount
            if rows:
                c.executemany(
                    "INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)", rows)
            if deleted or rows:
                bump_series_revs(c, [(tkr, tf)], deleted=bool(deleted), history=True,
                                 deleted_from=None, changed_from=None)        # the whole series replaced: unknown
            c.commit()
            _committed(c)
        except BaseException:
            c.rollback()
            _rolled_back(c)
            raise
    return deleted, len(rows)


_ADJ_STAMP_SQL = ("INSERT INTO series_meta(ticker, tf, rev, adj_basis) VALUES (?, ?, 0, ?) "
                  "ON CONFLICT(ticker, tf) DO UPDATE SET adj_basis = excluded.adj_basis")

#: ⭐ THE INTRADAY SPLIT HEAL'S UNDO (2026-11-21). Every rescale writes the EXACT pre-image of each
#: row it touches (o2..v2 = what the heal wrote) IN THE SAME TRANSACTION as the rows: a heal that
#: rolls back leaves neither. The pre-image is the stored original, so a reverse split's volume
#: rounding (`round(v x 0.25)`) is undone exactly, not inverted. The tables live in bars.db itself:
#: a WAL store makes a transaction over two attached databases non-atomic. One log row per heal.
#: Revert: `undo_split_basis` (compare-and-set) / `python -m api.services.intraday_split_heal undo`.
_UNDO_DDL = (
    "CREATE TABLE IF NOT EXISTS split_heal_undo ("
    " ticker TEXT NOT NULL, tf TEXT NOT NULL, healed_at_ms INTEGER NOT NULL, ts INTEGER NOT NULL,"
    " o REAL, h REAL, l REAL, c REAL, v INTEGER,"
    " o2 REAL, h2 REAL, l2 REAL, c2 REAL, v2 INTEGER,"
    " PRIMARY KEY (ticker, tf, healed_at_ms, ts)) WITHOUT ROWID",
    "CREATE TABLE IF NOT EXISTS split_heal_undo_log ("
    " ticker TEXT NOT NULL, tf TEXT NOT NULL, healed_at_ms INTEGER NOT NULL, rescale TEXT NOT NULL,"
    " rows INTEGER NOT NULL, rev_before INTEGER, history_rev_after INTEGER,"
    " reverted_at_ms INTEGER, restored INTEGER, skipped INTEGER,"
    " PRIMARY KEY (ticker, tf, healed_at_ms))",
)
_UNDO_PRE_SQL = ("INSERT INTO split_heal_undo (ticker, tf, healed_at_ms, ts, o, h, l, c, v) "
                 "SELECT ticker, tf, ?, ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts < ?")
_UNDO_PRE_SPAN_SQL = ("INSERT INTO split_heal_undo (ticker, tf, healed_at_ms, ts, o, h, l, c, v) "
                      "SELECT ticker, tf, ?, ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts >= ? AND ts < ?")
_UNDO_PRE_ROW_SQL = ("INSERT INTO split_heal_undo (ticker, tf, healed_at_ms, ts, o, h, l, c, v) "
                     "SELECT ticker, tf, ?, ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts=?")
_UNDO_POST_SQL = ("UPDATE split_heal_undo AS u SET o2 = x.o, h2 = x.h, l2 = x.l, c2 = x.c, v2 = x.v "
                  "FROM ohlcv AS x WHERE u.ticker=? AND u.tf=? AND u.healed_at_ms=? "
                  "AND x.ticker = u.ticker AND x.tf = u.tf AND x.ts = u.ts")


#: (2026-12-10) the store's 4 decimals, as every other writer keeps (`scale_bar`, `bars_fetch._px`): x / (1/6) left
#: 14.879999999999999 in the rows, a price the device packs cannot encode, so the timeframe dropped off devices. Never
#: rounded away to 0.
_SCALED = ", ".join(f"{k} = max(round({k} / ?, 4), 0.0001)" for k in ("o", "h", "l", "c"))


def apply_split_basis(ticker: str, plans: dict) -> dict:
    """THE intraday split heal's write: ONE short transaction PER SERIES of `ticker`.

    `plans` = {tf: {"rev": <series rev the plan was computed at>, "adj_events": <applied
    [(iso, ratio)] | None = unknown>, "rescale": [(boundary_ts, ratio), ...]}}. Per series,
    under the write lock (`BEGIN IMMEDIATE`):
      1. the series must still be at the rev it was planned at (optimistic concurrency: a
         write that landed after the plan's read may have put rows on another basis, so the
         plan is void — "raced", nothing written for that series);
      2. each rescale divides the rows before its boundary (one indexed UPDATE per event;
         the planner caps the rows one series may touch — `intraday_split_heal._max_rows`);
      3. `bump_series_revs(history=True)` once when rows were rescaled — `history_rev` moves
         exactly once, in the same commit as the rows;
      4. `adj_basis` is stamped, BOUND to the series' history_rev and first row after the
         write (`adjustment_basis.bind_stamp`).
    A reader sees the old basis + old stamp or the new basis + new stamp of a series, never a
    mix; series are independent row sets (one client key each), so the lock is held per
    series, not for the whole ticker. Returns {"status", "rows", "rows_by_tf", "rescaled",
    "by_tf": {tf: {"status": "applied"|"raced", "rows", "held_ms", "rev" after it, "at_ms" of its undo}}}."""
    from api.services import adjustment_basis as _ab
    tkr = ticker.upper()
    plans = {str(tf): p for tf, p in (plans or {}).items()}
    by_tf = {}
    for tf, p in plans.items():
        last_lock_err = None
        for attempt in range(3):
            try:
                t0 = time.perf_counter()
                with _WRITE_LOCK:
                    c = _conn()
                    if c.in_transaction:
                        c.commit()
                        _committed(c)
                    c.execute("BEGIN IMMEDIATE")
                    try:
                        if int(series_meta(tkr, tf, _conn_override=c)["rev"]) != int(p.get("rev") or 0):
                            c.rollback()
                            _rolled_back(c)
                            by_tf[tf] = {"status": "raced", "rows": 0, "rev": None, "at_ms": None,
                                         "held_ms": (time.perf_counter() - t0) * 1000.0}
                            break
                        # An entry is (boundary, ratio): every row BEFORE the boundary; or a SPAN (lo, hi, ratio):
                        # the rows lo <= ts < hi (the row planner's raw islands and interleaved rows).
                        rescale = [(int(e[0]), float(e[1])) if len(e) == 2 else (int(e[0]), int(e[1]), float(e[2]))
                                   for e in (p.get("rescale") or ())]
                        # "rows" (never beside "rescale"): stored bars replaced whole, for a bar that is itself on two
                        # scales, which no one ratio puts right (`split_auto._mixed`). Undone like a rescale.
                        whole = [] if rescale else [
                            (float(b["o"]), float(b["h"]), float(b["l"]), float(b["c"]), int(b["v"] or 0), tkr, tf, int(b["t"]))
                            for b in (p.get("rows") or ())]
                        healed_at = None
                        if whole:
                            healed_at = _now_ms()
                            for ddl in _UNDO_DDL:
                                c.execute(ddl)
                            c.executemany(_UNDO_PRE_ROW_SQL, [(healed_at, *w[-3:]) for w in whole])
                        if rescale:
                            healed_at = _now_ms()
                            for ddl in _UNDO_DDL:
                                c.execute(ddl)
                            hi_all = max(e[-2] for e in rescale)
                            if all(len(e) == 3 for e in rescale):
                                c.execute(_UNDO_PRE_SPAN_SQL, (healed_at, tkr, tf, min(e[0] for e in rescale), hi_all))
                            else:
                                c.execute(_UNDO_PRE_SQL, (healed_at, tkr, tf, hi_all))
                        n = 0
                        for w in whole:
                            n += max(0, c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? "
                                                  "WHERE ticker=? AND tf=? AND ts=?", w).rowcount or 0)
                        for ent in rescale:
                            ratio = ent[-1]
                            f = float(ratio)
                            if len(ent) == 3:
                                cur = c.execute(
                                    f"UPDATE ohlcv SET {_SCALED}, "
                                    "v = CAST(round(v * ?) AS INTEGER) "
                                    "WHERE ticker=? AND tf=? AND ts >= ? AND ts < ?",
                                    (f, f, f, f, f, tkr, tf, ent[0], ent[1]))
                                n += max(0, cur.rowcount or 0)
                                continue
                            boundary = ent[0]
                            # Every price of the rows BEFORE the boundary / ratio, volume x
                            # ratio (`bars_sanitize.split_factor` / `scale_bar` semantics).
                            cur = c.execute(
                                f"UPDATE ohlcv SET {_SCALED}, "
                                "v = CAST(round(v * ?) AS INTEGER) "
                                "WHERE ticker=? AND tf=? AND ts < ?",
                                (f, f, f, f, f, tkr, tf, int(boundary)))
                            n += max(0, cur.rowcount or 0)
                        if n:
                            bump_series_revs(c, [(tkr, tf)], history=True, changed_from=None)   # a rescale reaches the first row
                        if healed_at is not None:
                            c.execute(_UNDO_POST_SQL, (tkr, tf, healed_at))
                            c.execute("INSERT INTO split_heal_undo_log (ticker, tf, healed_at_ms, rescale, rows, "
                                      "rev_before, history_rev_after) VALUES (?, ?, ?, ?, ?, ?, ?)",
                                      (tkr, tf, healed_at, json.dumps(rescale), n, int(p.get("rev") or 0),
                                       series_meta(tkr, tf, _conn_override=c)["history_rev"]))
                        stamp = None
                        if p.get("adj_events") is not None:
                            # D6: the series' OWN history_rev (just moved by this write), never the floored one.
                            hrev = int((c.execute("SELECT history_rev FROM series_meta WHERE ticker=? AND tf=?",
                                                  (tkr, tf)).fetchone() or (0,))[0] or 0)
                            first = c.execute("SELECT MIN(ts) FROM ohlcv WHERE ticker=? AND tf=?",
                                              (tkr, tf)).fetchone()[0]
                            stamp = _ab.bind_stamp(p["adj_events"], hrev, first)
                        _stamp_txn(c, [(tkr, tf)])
                        try:
                            c.execute(_ADJ_STAMP_SQL, (tkr, tf, stamp))
                        except sqlite3.OperationalError as e:
                            if "adj_basis" not in str(e).lower() and "no column" not in str(e).lower():
                                raise
                            _create_meta_tables(c)
                            c.execute(_ADJ_STAMP_SQL, (tkr, tf, stamp))
                        rev_after = int(series_meta(tkr, tf, _conn_override=c)["rev"])
                        c.commit()
                        _committed(c)
                    except BaseException:
                        c.rollback()
                        _rolled_back(c)
                        raise
                by_tf[tf] = {"status": "applied", "rows": n, "rev": rev_after, "at_ms": healed_at,
                             "held_ms": (time.perf_counter() - t0) * 1000.0}
                if n:
                    _track(((tkr, tf),))
                break
            except sqlite3.OperationalError as e:
                if "locked" not in str(e).lower():
                    raise
                last_lock_err = e
                time.sleep(0.05 * (attempt + 1))
        else:
            raise last_lock_err
    rows_by_tf = {tf: r["rows"] for tf, r in by_tf.items() if r["rows"]}
    statuses = {r["status"] for r in by_tf.values()}
    return {"status": "raced" if "raced" in statuses else "applied",
            "rows": sum(rows_by_tf.values()), "rows_by_tf": rows_by_tf,
            "rescaled": sorted(rows_by_tf), "by_tf": by_tf}


def list_split_heals(ticker: str, tf: str) -> list[dict]:
    """The intraday split heals recorded for one series (`split_heal_undo_log`), oldest first."""
    c = _conn()
    try:
        rows = c.execute("SELECT healed_at_ms, rescale, rows, rev_before, history_rev_after, reverted_at_ms, "
                         "restored, skipped FROM split_heal_undo_log WHERE ticker=? AND tf=? "
                         "ORDER BY healed_at_ms", (ticker.upper(), str(tf))).fetchall()
    except sqlite3.OperationalError as e:
        if "no such table" in str(e).lower():
            return []
        raise
    keys = ("healed_at_ms", "rescale", "rows", "rev_before", "history_rev_after", "reverted_at_ms",
            "restored", "skipped")
    return [dict(zip(keys, r)) for r in rows]


def undo_split_basis(ticker: str, tf: str, healed_at_ms: int | None = None) -> dict:
    """REVERT one intraday split heal of one series (default: its newest one not yet reverted).

    ONE transaction. COMPARE-AND-SET per row: a pre-image is restored only where the stored row
    is still EXACTLY what the heal wrote (o2..v2); a row rewritten or deleted since is left as it
    is and counted in `skipped` (it is on whatever basis that later write put it). Then
    history_rev moves once (clients refetch), `adj_basis` is cleared (basis unknown again: the
    planner re-checks it), and the heal's log row is marked reverted. A later heal of the same
    series that is not reverted must be undone first ("later-heal-first").
    ⚠️ Take the series out of INTRADAY_SPLIT_HEAL_ALLOW (or MODE=report) first, or the next serve
    plans the same rescale again.
    Returns {"status": "reverted"|"nothing-to-undo"|"unknown-heal"|"already-reverted"|
    "later-heal-first", "healed_at_ms", "restored", "skipped"}."""
    tkr, tf = ticker.upper(), str(tf)
    out = {"status": "nothing-to-undo", "healed_at_ms": healed_at_ms, "restored": 0, "skipped": 0}
    with _WRITE_LOCK:
        c = _conn()
        if c.in_transaction:
            c.commit()
            _committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            for ddl in _UNDO_DDL:
                c.execute(ddl)
            if healed_at_ms is None:
                healed_at_ms = c.execute(
                    "SELECT MAX(healed_at_ms) FROM split_heal_undo_log WHERE ticker=? AND tf=? "
                    "AND reverted_at_ms IS NULL", (tkr, tf)).fetchone()[0]
                if healed_at_ms is None:
                    c.rollback()
                    _rolled_back(c)
                    return out
            out["healed_at_ms"] = int(healed_at_ms)
            log = c.execute("SELECT reverted_at_ms FROM split_heal_undo_log WHERE ticker=? AND tf=? "
                            "AND healed_at_ms=?", (tkr, tf, int(healed_at_ms))).fetchone()
            later = c.execute("SELECT COUNT(*) FROM split_heal_undo_log WHERE ticker=? AND tf=? "
                              "AND healed_at_ms > ? AND reverted_at_ms IS NULL",
                              (tkr, tf, int(healed_at_ms))).fetchone()[0]
            why = ("unknown-heal" if log is None else "already-reverted" if log[0] is not None
                   else "later-heal-first" if later else None)
            if why:
                c.rollback()
                _rolled_back(c)
                out["status"] = why
                return out
            total = c.execute("SELECT COUNT(*) FROM split_heal_undo WHERE ticker=? AND tf=? AND healed_at_ms=?",
                              (tkr, tf, int(healed_at_ms))).fetchone()[0]
            cur = c.execute(
                "UPDATE ohlcv AS x SET o = u.o, h = u.h, l = u.l, c = u.c, v = u.v "
                "FROM split_heal_undo AS u WHERE u.ticker=? AND u.tf=? AND u.healed_at_ms=? "
                "AND x.ticker = u.ticker AND x.tf = u.tf AND x.ts = u.ts "
                "AND x.o IS u.o2 AND x.h IS u.h2 AND x.l IS u.l2 AND x.c IS u.c2 AND x.v IS u.v2",
                (tkr, tf, int(healed_at_ms)))
            restored = max(0, cur.rowcount or 0)
            if restored:
                bump_series_revs(c, [(tkr, tf)], history=True, changed_from=None)   # a rescale reaches the first row
            c.execute(_ADJ_STAMP_SQL, (tkr, tf, None))
            _stamp_txn(c, [(tkr, tf)])
            c.execute("UPDATE split_heal_undo_log SET reverted_at_ms=?, restored=?, skipped=? "
                      "WHERE ticker=? AND tf=? AND healed_at_ms=?",
                      (_now_ms(), restored, total - restored, tkr, tf, int(healed_at_ms)))
            c.commit()
            _committed(c)
        except BaseException:
            c.rollback()
            _rolled_back(c)
            raise
    if restored:
        _track(((tkr, tf),))
    out.update(status="reverted", restored=restored, skipped=total - restored)
    return out


#: One-time marker: set once a full sweep finds no old-grid 60m ticker. After
#: it, boot/snapshot passes skip the per-ticker probe entirely (snapshot merges
#: reject old-grid 60m rows at the door — data_sync._merge_pair).
SIXTY_GRID_CLEAN_MARKER = "sixty_min_grid_tv_2026_11_10_clean"
#: Tickers rebuilt per sweep pass (local 15m/30m resample, no provider call).
#: The rest are rebuilt lazily on serve, or by the next pass.
SIXTY_GRID_REBUILDS_PER_PASS = int(os.environ.get("BARS_SIXTY_GRID_REBUILDS_PER_PASS", "400"))


def _sixty_grid_clean(c: sqlite3.Connection) -> bool:
    try:
        return c.execute("SELECT 1 FROM _migrations WHERE name=?",
                         (SIXTY_GRID_CLEAN_MARKER,)).fetchone() is not None
    except Exception:  # noqa: BLE001
        return False


#: Set once a boot pass has scanned EVERY ticker's full daily history for off-calendar
#: keys (`purge_off_calendar_daily`). After it, each pass scans only the last
#: `OFF_CALENDAR_RECENT_DAYS` — the write door and the serve guard stop new bad rows,
#: so the full scan (tens of millions of D rows, and the R2 uploader waits on this
#: pass) is a one-time cost. It lives IN bars.db, so a restored snapshot that never
#: had the full pass carries no marker and gets one.
OFF_CALENDAR_CLEAN_MARKER = "daily_off_calendar_2026_11_11_clean"
OFF_CALENDAR_RECENT_DAYS = 30
#: The one-off purge of intraday rows outside their ET day's extended session (the SPY 60m rows stamped 20:00 ET): a
#: full pass until a clean one sets this, then the recent window each boot, like the off-calendar daily purge.
OFF_SESSION_CLEAN_MARKER = "intraday_off_session_2026_11_25_clean"
OFF_SESSION_TFS = ("1", "5", "15", "30", "60")
#: The full pass reaches back to the vendor's intraday floor (2003-09-10); every hour from here on is judged once.
OFF_SESSION_FLOOR_TS = 1_041_379_200     # 2003-01-01T00:00:00Z
#: The per-boot share of the off-session pass (seconds); the rest resumes on the next boot.
OFF_SESSION_BOOT_BUDGET_S = float(os.environ.get("BARS_OFF_SESSION_BUDGET_S", "600"))
#: (2026-12-20) A COUNT pass that reached the end once has stated the blast radius; later boots skip it (see
#: `_off_session_count_once`). Only `count` mode reads it: an apply pass never looks at it.
OFF_SESSION_COUNTED_MARKER = "intraday_off_session_count_done"
#: Tries of the pass's cursor write when another process holds bars.db's write lock (web's busy_timeout is 2 s).
OFF_SESSION_CURSOR_TRIES = 6
OFF_SESSION_CURSOR_BACKOFF_S = 2.0


def _marker_set(c: sqlite3.Connection, name: str) -> bool:
    try:
        return c.execute("SELECT 1 FROM _migrations WHERE name=?", (name,)).fetchone() is not None
    except Exception:  # noqa: BLE001
        return False


def _set_marker(c: sqlite3.Connection, name: str) -> None:
    try:
        with _WRITE_LOCK:
            c.execute("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER)")
            c.execute("INSERT OR IGNORE INTO _migrations(name, applied_at) VALUES (?, ?)",
                      (name, int(time.time())))
            c.commit()
            _committed(c)
    except Exception as e:  # noqa: BLE001
        _logger.warning(f"[sqlite] marker {name} not written (non-fatal): {e}")


def _mark_sixty_grid_clean(c: sqlite3.Connection) -> None:
    try:
        with _WRITE_LOCK:
            c.execute("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER)")
            c.execute("INSERT OR IGNORE INTO _migrations(name, applied_at) VALUES (?, ?)",
                      (SIXTY_GRID_CLEAN_MARKER, int(time.time())))
            c.commit()
            _committed(c)
    except Exception as e:  # noqa: BLE001
        _logger.warning(f"[sqlite] 60m grid clean marker not written (non-fatal): {e}")


def purge_mis_keyed_weekly_rows() -> int:
    """Delete weekly rows whose date key is not the FRIDAY of its ISO week.

    Weekly candles are keyed to the calendar Friday of their ISO week
    (commit e9c75603) — under that scheme a non-Friday `tf='W'` key can only
    be a leftover from the old Monday keying. Because the date IS the primary
    key, stale Monday rows coexist with the Friday rows every fetch writes,
    and the chart shows two identical candles per week.

    Content-based and idempotent on purpose: the original flag-gated one-shot
    heal only ran in api.main's lifespan, so the worker's bars.db kept its
    Monday rows and every R2 snapshot pull re-poisoned the web pod while the
    flag file blocked a re-heal.

    PERFORMANCE (2026-07-03 hard lesson): `WHERE tf='W'` alone cannot use the
    (ticker, tf, ts) primary key, so a global `DELETE ... WHERE tf='W' AND ts
    IN (...)` full-scans the ~58M-row table PER CHUNK. The first deploy of
    this purge did exactly that while holding _WRITE_LOCK at worker boot,
    blocked the healthcheck past its 600s budget, and FAILED the deploy.
    This version reads and deletes per-ticker (PK-prefixed → indexed) and
    takes the write lock only for a ticker with something to delete, so the
    prewarmer is never starved. Callers on a boot path MUST use
    purge_mis_keyed_weekly_rows_async().

    2026-11-09: discovery was still one `WHERE tf='W'` table scan. It took 35
    minutes on the worker, and the R2 uploader waits for this purge, so
    frequent deploys kept the uploader from ever running.

    Returns rows deleted.
    """
    from api.services import date_bar_keys as _dk

    def _is_bad(ts: int) -> bool:
        return not _dk.key_ok("W", ts)  # the ISO-week-Friday rule — `date_bar_keys`

    c = _conn()
    deleted = 0
    off_calendar = 0
    # Full daily history once (until the marker), then a bounded recent window.
    off_full = not _marker_set(c, OFF_CALENDAR_CLEAN_MARKER)
    off_since = None if off_full else _off_calendar_window_start()
    off_errors = 0
    # ⭐ Same pass, same PK-prefixed seeks: a ticker still carrying the
    # pre-2026-11-10 clock-hour 60m layout is REBUILT in place from its own stored
    # 15m/30m rows (bars_fetch.rebuild_sixty_min_grid — local, no provider call),
    # bounded per pass. Skipped entirely once a pass has found none (marker).
    sixty_probe = not _sixty_grid_clean(c)
    sixty_old = sixty_rebuilt = 0
    for tkr in iter_tickers(c):
        # ⚡ One ticker per lane turn on the web pod (api/services/bg_lane.py): after the boot
        # settles, one item of background sweep work at a time, at a bounded share of the clock.
        # A pass-through in every other process (the worker's SYNC purge is never paced).
        with _bg_lane.turn("weekly-key-purge"):
            if sixty_probe:
                try:
                    if ticker_has_old_grid_60m(c, tkr):
                        sixty_old += 1
                        if sixty_rebuilt < SIXTY_GRID_REBUILDS_PER_PASS:
                            from api.services.bars_fetch import rebuild_sixty_min_grid
                            rebuild_sixty_min_grid(tkr)
                            sixty_rebuilt += 1
                except Exception as e:  # noqa: BLE001 — never let the 60m check stop the weekly purge
                    _logger.warning(f"[sqlite] 60m grid rebuild {tkr} failed (non-fatal): {e}")
            # Same pass, same PK-prefixed seek: daily rows on a non-trading day (+ the
            # weeks/months they were summed into). Runs before the W scan below so a W row
            # it rewrites is judged by that scan like any other.
            try:
                off_calendar += purge_off_calendar_daily(tkr, c, since_ymd=off_since)
            except Exception as e:  # noqa: BLE001 — never let it stop the weekly purge
                off_errors += 1
                _logger.warning(f"[sqlite] off-calendar daily purge {tkr} failed (non-fatal): {e}")
            bad = [
                ts for (ts,) in c.execute(
                    "SELECT ts FROM ohlcv WHERE ticker=? AND tf='W'", (tkr,)
                ).fetchall()
                if _is_bad(ts)
            ]
            if not bad:
                continue
            with _WRITE_LOCK:
                for i in range(0, len(bad), 500):
                    chunk = bad[i:i + 500]
                    qs = ",".join("?" for _ in chunk)
                    cur = c.execute(
                        f"DELETE FROM ohlcv WHERE ticker=? AND tf='W' AND ts IN ({qs})",
                        [tkr, *chunk],
                    )
                    deleted += cur.rowcount
                bump_series_revs(c, [(tkr, "W")], deleted=True, deleted_from=min(bad))
                c.commit()
                _committed(c)
    if sixty_probe:
        _logger.info(f"[sqlite] 60m grid: {sixty_old} old-layout ticker(s), {sixty_rebuilt} rebuilt this pass")
        if sixty_old == 0:
            _mark_sixty_grid_clean(c)
    if deleted:
        _logger.info(f"[sqlite] purge_mis_keyed_weekly_rows: deleted {deleted} stale weekly rows")
    if off_calendar:
        _logger.warning(f"[sqlite] purge_off_calendar_daily: deleted {off_calendar} non-trading-day daily rows")
    if off_full and not off_errors:
        _set_marker(c, OFF_CALENDAR_CLEAN_MARKER)
    return deleted


def _off_session_hours_table(c: sqlite3.Connection) -> None:
    """`temp.off_session_hours`: every UTC hour index from OFF_SESSION_FLOOR_TS to two days ahead that lies OUTSIDE
    the extended session (`extended_session.inside`, the one rule), so a ticker's scan stays in C (~150k rows for 24
    years). ⛔ IT ASKS THE TABLE WHERE IT REACHES, never a side record of "already built": a fresh connection (or one
    whose temp table is gone) builds it from the floor, so the purge can never find an empty table, delete nothing and
    call the store clean (review of #2793)."""
    from api.services.extended_session import inside as in_extended_session
    top = int(time.time()) // 3600 + 48
    c.execute("CREATE TEMP TABLE IF NOT EXISTS off_session_hours (h INTEGER PRIMARY KEY)")
    row = c.execute("SELECT MAX(h), COUNT(*) FROM temp.off_session_hours").fetchone()
    start = OFF_SESSION_FLOOR_TS // 3600 if not row or not row[1] else int(row[0]) + 1
    if start >= top:
        return
    c.executemany("INSERT OR IGNORE INTO temp.off_session_hours(h) VALUES (?)",
                  ((h,) for h in range(start, top) if not in_extended_session(h * 3600)))


def _off_session_mode() -> str:
    """`BARS_OFF_SESSION_PURGE`: `count` (default: find and LOG what would go, delete nothing, so the first boot states
    the history_rev blast radius), `apply` (delete, one history_rev bump per series that loses a row), or `off`."""
    v = os.environ.get("BARS_OFF_SESSION_PURGE", "count").strip().lower()
    return v if v in ("count", "apply", "off") else "count"


def purge_off_session_intraday(ticker: str, c: sqlite3.Connection | None = None,
                               since_ts: int | None = None, apply: bool = True) -> dict:
    """``ticker``'s intraday rows (1/5/15/30/60) whose bucket starts outside its ET day's extended session
    (`extended_session.inside`): the SPY 60m rows stamped 20:00 ET, a print on a weekend or holiday. With `apply`
    they are deleted and each series that lost a row has its history_rev bumped ONCE (`bump_series_revs(deleted=True)`),
    so a client holding it does one full read and converges; without, they are only counted. Idempotent; one
    PK-prefixed read per ticker; writes only for a ticker with something to delete. Names no NYSE session governs are
    left alone (`extended_session.applies`). Returns {tf: rows} (found, or deleted with `apply`)."""
    from api.services.extended_session import applies as session_clamp_applies
    tkr = ticker.upper()
    if not session_clamp_applies(tkr):
        return {}
    c = c or _conn()
    _off_session_hours_table(c)
    qs = ",".join("?" for _ in OFF_SESSION_TFS)
    lo = "" if since_ts is None else " AND ts>=?"
    bad = c.execute(
        f"SELECT tf, ts FROM ohlcv WHERE ticker=? AND tf IN ({qs}){lo} "
        f"AND (ts / 3600) IN (SELECT h FROM temp.off_session_hours)",
        [tkr, *OFF_SESSION_TFS, *([] if since_ts is None else [int(since_ts)])]).fetchall()
    if not bad:
        return {}
    by_tf: dict[str, list[int]] = {}
    for tf, ts in bad:
        by_tf.setdefault(str(tf), []).append(int(ts))
    counts = {tf: len(v) for tf, v in sorted(by_tf.items())}
    if not apply:
        _logger.warning("[sqlite] %s: %s intraday row(s) outside the extended session WOULD be deleted (count mode)",
                        tkr, ", ".join(f"{tf}:{k}" for tf, k in counts.items()))
        return counts
    n = 0
    with _WRITE_LOCK:
        for tf, tss in by_tf.items():
            for i in range(0, len(tss), 500):
                chunk = tss[i:i + 500]
                cur = c.execute(f"DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts IN ({','.join('?' for _ in chunk)})",
                                [tkr, tf, *chunk])
                n += cur.rowcount
        bump_series_revs(c, [(tkr, tf) for tf in by_tf], deleted=True,
                         deleted_from={(tkr, tf): min(tss) for tf, tss in by_tf.items()})
        c.commit()
        _committed(c)
    _logger.warning("[sqlite] %s: deleted %d intraday row(s) outside the extended session (%s); %d series bumped",
                    tkr, n, ", ".join(f"{tf}:{k}" for tf, k in counts.items()), len(counts))
    return counts


OFF_SESSION_CURSOR_KEY = "intraday_off_session_cursor"


def _cursor_get(c: sqlite3.Connection) -> str | None:
    try:
        row = c.execute("SELECT value FROM off_session_cursor WHERE name=?", (OFF_SESSION_CURSOR_KEY,)).fetchone()
        return row[0] if row else None
    except Exception:  # noqa: BLE001 - no table yet
        return None


def _cursor_set_once(c: sqlite3.Connection, value: str | None) -> None:
    with _WRITE_LOCK:
        try:
            c.execute("CREATE TABLE IF NOT EXISTS off_session_cursor (name TEXT PRIMARY KEY, value TEXT)")
            if value is None:
                c.execute("DELETE FROM off_session_cursor WHERE name=?", (OFF_SESSION_CURSOR_KEY,))
            else:
                c.execute("INSERT OR REPLACE INTO off_session_cursor(name, value) VALUES (?, ?)",
                          (OFF_SESSION_CURSOR_KEY, value))
            c.commit()
            _committed(c)
        except BaseException:
            try:
                c.rollback()
                _rolled_back(c)
            except Exception:  # noqa: BLE001
                pass
            raise


def _cursor_set(c: sqlite3.Connection, value: str | None) -> bool:
    """Record (or clear) the pass's cursor. True when it was written.

    ⚰️ WHY THE RETRIES (2026-12-20, iOS App Store lane Q). On web this one-row write raced the other web processes'
    bars.db writes under web's 2 s busy_timeout and lost on EVERY boot read (12-18 +2227 s; 12-20 four boots, each
    ending `off-session purge failed (non-fatal): database is locked`). The exception skipped the cursor, so each boot
    began the full-history scan again at "A" for its whole 600 s budget, logged ~4,400 per-ticker lines, and never
    reached the end. Now: a few short tries, sleeping OUTSIDE the store write lock between them, and a failure that is
    logged and returned, never raised past the pass's own totals line."""
    last = None
    for attempt in range(OFF_SESSION_CURSOR_TRIES):
        try:
            _cursor_set_once(c, value)
            return True
        except sqlite3.OperationalError as e:
            msg = str(e).lower()
            if "locked" not in msg and "busy" not in msg:
                raise
            last = e
            if attempt + 1 < OFF_SESSION_CURSOR_TRIES:
                time.sleep(OFF_SESSION_CURSOR_BACKOFF_S)
    _logger.warning("[sqlite] off-session purge cursor not written after %d tries (non-fatal): %s",
                    OFF_SESSION_CURSOR_TRIES, last)
    return False


def _off_session_count_once() -> bool:
    """`BARS_OFF_SESSION_COUNT_ONCE` (default on): a count pass that has reached the end once is not run again. Count
    mode deletes nothing and logs what it WOULD delete; the write door and the serve guard stop new bad rows, so a
    second full count only re-reads 24 years of intraday rows to print the same list. Off (`0`) = every boot counts,
    the behaviour before 2026-12-20."""
    return os.environ.get("BARS_OFF_SESSION_COUNT_ONCE", "1").strip().lower() not in ("0", "false", "no", "off")


def _off_session_checkpoint_s() -> float:
    """`BARS_OFF_SESSION_CHECKPOINT_S` (default 60; 0 = off): how often a running pass records how far it got.
    ⚰️ 2026-12-20: the cursor was written only when the pass ended (its budget or the last ticker). The pass starts
    ~16 minutes after a web boot and runs up to 10 minutes, and web deployed every 15-20 minutes that day, so a pass
    was usually stopped by the next deploy first and every boot began again at "A" (production 435a271f: A..EP, then
    SIGTERM). A checkpoint keeps what a stopped pass finished."""
    try:
        v = float(os.environ.get("BARS_OFF_SESSION_CHECKPOINT_S", "") or 60.0)
    except ValueError:
        return 60.0
    return v if v >= 0 else 60.0


def purge_off_session_pass(budget_s: float | None = None, mode: str | None = None) -> dict:
    """One pass of the off-session purge over every ticker, RESUMABLE: it stops when `budget_s` is spent and records
    the last ticker it finished, and the next call (the next boot) carries on after it. The FULL history once (until a
    clean apply pass sets OFF_SESSION_CLEAN_MARKER), then the last OFF_CALENDAR_RECENT_DAYS each pass. Runs in the
    BACKGROUND, never ahead of the worker's R2 uploader (worker_main starts the uploader first) nor web's readiness.
    Logs the totals: rows, the series that lost (or would lose) rows, tickers scanned. Returns them."""
    mode = mode or _off_session_mode()
    out = {"mode": mode, "rows": 0, "series": 0, "tickers": 0, "errors": 0, "complete": False}
    if mode == "off":
        return out
    c = _conn()
    if mode == "count" and _off_session_count_once() and _marker_set(c, OFF_SESSION_COUNTED_MARKER):
        out.update(complete=True, skipped="counted")
        _logger.info("[sqlite] off-session purge (count): already counted to the end once; skipped "
                     "(BARS_OFF_SESSION_COUNT_ONCE=0 counts again)")
        return out
    full = not _marker_set(c, OFF_SESSION_CLEAN_MARKER)
    since = None if full else int(time.time()) - OFF_CALENDAR_RECENT_DAYS * 86400
    # ⛔ THE CURSOR CARRIES ITS PASS (review of #2793, delta): a count pass stopped at "M..." must never let an apply
    # pass resume after "M..." and call the store clean with A..M never purged. The cursor records the mode, the scope
    # (full history or the recent window) and the errors so far; a cursor of another pass is ignored (start over), and
    # an earlier boot's failed ticker in the same pass still blocks the clean marker.
    after, prior_errors = None, 0
    cur = _cursor_get(c)
    if cur:
        try:
            st = json.loads(cur)
            if st.get("mode") == mode and bool(st.get("full")) == full:
                after, prior_errors = st.get("after"), int(st.get("errors") or 0)
        except Exception:  # noqa: BLE001 - an unreadable cursor: start over
            pass
    t0 = time.monotonic()
    t_ck, ckpt_s = t0, _off_session_checkpoint_s()
    last = None
    stopped = False
    for tkr in iter_tickers(c):
        if after is not None and tkr <= after:
            continue
        now = time.monotonic()
        if budget_s is not None and now - t0 >= budget_s:
            stopped = True
            break
        if ckpt_s > 0 and last is not None and now - t_ck >= ckpt_s:
            # every ticker up to `last` is done: a pass stopped from here on (a deploy's SIGTERM) resumes after it
            _cursor_set(c, json.dumps({"mode": mode, "full": full, "after": last,
                                       "errors": prior_errors + out["errors"]}))
            t_ck = now
        with _bg_lane.turn("off-session-purge"):
            try:
                got = purge_off_session_intraday(tkr, c, since_ts=since, apply=(mode == "apply"))
                out["rows"] += sum(got.values())
                out["series"] += len(got)
            except Exception as e:  # noqa: BLE001 — one ticker's failure never stops the pass
                out["errors"] += 1
                _logger.warning(f"[sqlite] off-session intraday purge {tkr} failed (non-fatal): {e}")
        out["tickers"] += 1
        last = tkr
    errors = prior_errors + out["errors"]
    if stopped:
        _cursor_set(c, json.dumps({"mode": mode, "full": full, "after": last if last is not None else after,
                                   "errors": errors}))
    else:
        _cursor_set(c, None)
        out["complete"] = True
        if mode == "apply" and full and not errors:
            _set_marker(c, OFF_SESSION_CLEAN_MARKER)
        if mode == "count" and full and not errors:
            _set_marker(c, OFF_SESSION_COUNTED_MARKER)
    _logger.warning(
        "[sqlite] off-session purge (%s, %s): %d row(s) in %d series over %d ticker(s), %d error(s), %s",
        mode, "full history" if full else f"last {OFF_CALENDAR_RECENT_DAYS} days", out["rows"], out["series"],
        out["tickers"], out["errors"], "complete" if out["complete"] else f"resumes after {last}")
    return out


_off_session_running = False
_off_session_lock = threading.Lock()


def purge_off_session_async(budget_s: float | None = None, delay_s: float = 0.0) -> None:
    """`purge_off_session_pass` in a daemon thread (deduped)."""
    global _off_session_running
    with _off_session_lock:
        if _off_session_running:
            return
        _off_session_running = True

    def _run():
        global _off_session_running
        try:
            if delay_s:
                time.sleep(delay_s)
            purge_off_session_pass(budget_s=budget_s)
        except Exception as e:  # noqa: BLE001
            _logger.warning(f"[sqlite] off-session purge failed (non-fatal): {e}")
        finally:
            with _off_session_lock:
                _off_session_running = False

    threading.Thread(target=_cpu_pin.bg(_run), daemon=True, name="off-session-purge").start()


def _off_calendar_window_start() -> int:
    """YYYYMMDD of the bounded per-boot scan's lower edge (ET date − N days)."""
    import datetime as _dt
    from zoneinfo import ZoneInfo
    d = _dt.datetime.now(ZoneInfo("America/New_York")).date() - _dt.timedelta(days=OFF_CALENDAR_RECENT_DAYS)
    return int(d.strftime("%Y%m%d"))


def _off_calendar_candidate_sql() -> tuple[str, list]:
    """A SQL PRE-FILTER (superset) for D keys that are not NYSE trading days:
    Saturday/Sunday, a calendar holiday, or not a real date. Every candidate is
    re-judged by `date_bar_keys.key_ok` — the SQL never decides a deletion alone
    (same discipline as `_IMPOSSIBLE_CANDIDATE_SQL`). Spelled in SQL so the scan of
    a ticker's daily rows stays in C instead of one Python call per row."""
    from api.services import session_calendar as _sc
    hol = sorted(int(d.strftime("%Y%m%d")) for d in _sc.calendar().holidays)
    iso = "printf('%04d-%02d-%02d', ts / 10000, (ts / 100) % 100, ts % 100)"
    sql = (f"(date({iso}) IS NULL OR date({iso}) != {iso} "
           f"OR strftime('%w', {iso}) IN ('0','6')"
           + (f" OR ts IN ({','.join('?' for _ in hol)})" if hol else "") + ")")
    return sql, hol


def purge_off_calendar_daily(ticker: str, c: sqlite3.Connection | None = None,
                             since_ymd: int | None = None) -> int:
    """Delete ``ticker``'s daily rows keyed on a non-trading day, then rebuild the
    stored W / M rows those days were summed into from the remaining daily rows.

    Idempotent (a second run finds nothing) and bounded (one PK-prefixed read per
    ticker; writes only for a ticker that has a bad row). A W/M row is rebuilt only
    when the store holds the period's daily rows from its start — otherwise it is
    left as it is rather than replaced by a partial period. ``since_ymd`` bounds the
    scan to keys at/after it (the per-boot window once the full pass has run; see
    `OFF_CALENDAR_CLEAN_MARKER`); None scans the whole history. Returns D rows deleted.
    Rule: `date_bar_keys`. The write gate (`_writable_bars`) stops new ones."""
    from api.services import date_bar_keys as _dk
    tkr = ticker.upper()
    if not _dk.calendar_applies(tkr):
        return 0
    c = c or _conn()
    pred, params = _off_calendar_candidate_sql()
    lo = "" if since_ymd is None else " AND ts>=?"
    cand = [ts for (ts,) in c.execute(
        f"SELECT ts FROM ohlcv WHERE ticker=? AND tf='D'{lo} AND {pred}",
        [tkr, *([] if since_ymd is None else [int(since_ymd)]), *params]).fetchall()]
    bad = [ts for ts in cand if not _dk.key_ok("D", ts)]
    if not bad:
        return 0
    with _WRITE_LOCK:
        qs = ",".join("?" for _ in bad)
        cur = c.execute(f"DELETE FROM ohlcv WHERE ticker=? AND tf='D' AND ts IN ({qs})", [tkr, *bad])
        if cur.rowcount:
            bump_series_revs(c, [(tkr, "D")], deleted=True, deleted_from=min(bad))
        c.commit()
        _committed(c)
    n = cur.rowcount
    _logger.warning("[sqlite] %s: deleted %d non-trading-day daily row(s): %s", tkr, n, bad[:5])
    _rebuild_periods_from_daily(tkr, bad, c)
    return n


def _rebuild_periods_from_daily(tkr: str, bad_ts: list[int], c: sqlite3.Connection) -> None:
    """Recompute the stored W and M rows covering ``bad_ts`` from stored D rows,
    with the one W/M resampler (`bars_fetch._resample_*_iso`)."""
    import datetime as _dt
    from api.services import date_bar_keys as _dk
    from api.services.bars_fetch import _resample_monthly_iso, _resample_weekly_iso

    def ymd(x) -> int:
        return int(x.strftime("%Y%m%d"))

    first_d = get_first_ts(tkr, "D")
    periods = set()
    for ts in bad_ts:
        d = _dk.key_date(ts)
        if d is None:
            continue
        mon = d - _dt.timedelta(days=d.weekday())
        periods.add(("W", mon, mon + _dt.timedelta(days=6), mon + _dt.timedelta(days=4)))
        m1 = d.replace(day=1)
        nxt = (m1 + _dt.timedelta(days=32)).replace(day=1)
        periods.add(("M", m1, nxt - _dt.timedelta(days=1), m1))
    for tf, start, end, key in sorted(periods):
        if not first_d or first_d > ymd(start):
            continue  # the store's daily history does not reach the period start
        if not c.execute("SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts=?",
                         (tkr, tf, ymd(key))).fetchone():
            continue  # no stored row to correct
        rows = c.execute("SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker=? AND tf='D' AND ts>=? AND ts<=? "
                         "ORDER BY ts", (tkr, ymd(start), ymd(end))).fetchall()
        daily = [{"t": f"{str(r[0])[:4]}-{str(r[0])[4:6]}-{str(r[0])[6:]}", "o": r[1], "h": r[2],
                  "l": r[3], "c": r[4], "v": r[5]} for r in rows if None not in r[1:5]]
        if not daily:
            continue
        built = (_resample_weekly_iso if tf == "W" else _resample_monthly_iso)(daily, ticker=tkr)
        if built:
            put_bars(tkr, tf, built[-1:], date_tf=True)


_purge_weekly_thread_lock = threading.Lock()
_purge_weekly_running = False


def purge_mis_keyed_weekly_rows_async() -> None:
    """Run the weekly-key purge in a daemon thread (deduped).

    The purge's discovery pass scans the ohlcv table — minutes on the
    worker's ~58M-row DB — so it must NEVER run inline on a boot path
    (Railway healthcheck budget is 600s; the 2026-07-03 worker deploy
    failure was this exact mistake). The serve-time weekly guard in
    _fmt_sqlite_bars keeps charts clean during the window before the
    background purge lands."""
    global _purge_weekly_running
    with _purge_weekly_thread_lock:
        if _purge_weekly_running:
            return
        _purge_weekly_running = True

    def _run():
        global _purge_weekly_running
        try:
            purge_mis_keyed_weekly_rows()
        except Exception as e:
            _logger.warning(f"[sqlite] weekly key purge failed (non-fatal): {e}")
        try:                       # after it, on the same background thread: never ahead of anything a boot waits on
            purge_off_session_pass(budget_s=OFF_SESSION_BOOT_BUDGET_S)
        except Exception as e:  # noqa: BLE001
            _logger.warning(f"[sqlite] off-session purge failed (non-fatal): {e}")
        finally:
            with _purge_weekly_thread_lock:
                _purge_weekly_running = False

    threading.Thread(target=_cpu_pin.bg(_run), daemon=True, name="weekly-key-purge").start()


#: A SUPERSET of `bar_validation.possible_bar_reasons`, spelled in SQL so the
#: scan is an index-free single pass rather than 17,144,361 Python calls.
#: ⛔ IT IS A PRE-FILTER, NOT THE RULE. Every candidate it returns is re-judged in
#: Python by `possible_bar_reasons`, which stays the single authority — a SQL
#: predicate that had quietly drifted from the Python one would delete rows the
#: write path considers fine. It only has to be a superset, and a superset that
#: is too wide costs a Python call, never a wrong deletion.
#: (SQLite stores a NaN REAL as NULL, so the NaN class is caught by `IS NULL`.)
_IMPOSSIBLE_CANDIDATE_SQL = (
    "o IS NULL OR h IS NULL OR l IS NULL OR c IS NULL OR v IS NULL "
    "OR o <= 0 OR h <= 0 OR l <= 0 OR c <= 0 "
    "OR h < l OR h < o OR h < c OR l > o OR l > c OR v < 0"
)


def impossible_bars(tf: str | None = None, limit: int | None = None) -> list[dict]:
    """Every stored row that does not describe a bar that could have happened.

    ⭐ THE SELECTOR IS THE RULE, NOT THE SYMPTOM. A repair keyed on "open above
    high" cannot re-find its own failures once it has changed them, and this repo
    has been bitten by exactly that. This asks the same question the write path
    now asks, so a re-scan after a repair is a real measurement.
    """
    from api.services.bar_validation import possible_bar_reasons
    sql = ("SELECT ticker, tf, ts, o, h, l, c, v FROM ohlcv WHERE ("
           + _IMPOSSIBLE_CANDIDATE_SQL + ")")
    params: list = []
    if tf is not None:
        sql += " AND tf=?"
        params.append(tf)
    sql += " ORDER BY ticker, tf, ts"
    if limit:
        sql += f" LIMIT {int(limit)}"
    out: list[dict] = []
    for r in _conn().execute(sql, params).fetchall():
        bar = {"t": r[2], "o": r[3], "h": r[4], "l": r[5], "c": r[6], "v": r[7]}
        reasons = possible_bar_reasons(bar)
        if reasons:
            out.append({"ticker": r[0], "tf": r[1], "ts": r[2],
                        "bar": bar, "reasons": reasons})
    return out


def purge_impossible_bars(tf: str | None = None, *, apply: bool = False,
                          limit: int | None = None) -> dict:
    """Delete the rows `impossible_bars` names. ``apply=False`` is a real dry run.

    ⛔ DELETION, NEVER COERCION, AND THAT IS THE WHOLE DESIGN. Clamping an open
    into `[low, high]`, or widening the high to admit it, invents a print that did
    not happen — which is the defect class the 2026-08-09 audit exists to remove,
    not a repair of it. A row that cannot be recovered from a provider is ABSENT,
    and `_fmt_sqlite_bars` already drops absent-shaped rows at serve time, so
    nothing user-visible regresses.

    ⚠️ RUN THE REFETCH PASS FIRST. `tools/bars_integrity_repair.py --refetch` asks
    the provider for the affected sessions before this runs, so a settled session
    the provider can still supply is REPLACED rather than lost. What survives to
    here is what no source has — a vendor's `0.0` open sentinel, an all-NULL
    placeholder — and those are honest absences.
    """
    found = impossible_bars(tf=tf, limit=limit)
    summary = {"found": len(found), "deleted": 0, "applied": bool(apply),
               "by_reason": {}}
    for row in found:
        key = row["reasons"][0]
        summary["by_reason"][key] = summary["by_reason"].get(key, 0) + 1
    if not found or not apply:
        return summary
    with _WRITE_LOCK:
        c = _conn()
        c.executemany("DELETE FROM ohlcv WHERE ticker=? AND tf=? AND ts=?",
                      [(r["ticker"], r["tf"], r["ts"]) for r in found])
        _oldest: dict = {}
        for r in found:
            k = (r["ticker"], r["tf"])
            _oldest[k] = min(_oldest.get(k, r["ts"]), r["ts"])
        bump_series_revs(c, list(_oldest), deleted=True, deleted_from=_oldest)
        c.commit()
        _committed(c)
    summary["deleted"] = len(found)
    _logger.warning("[sqlite] purged %d impossible bars: %s",
                    len(found), summary["by_reason"])
    return summary


# ── A READ SEES THE TAIL IT DERIVED ITSELF ──────────────────────────────────
#
# ⚰️ (2026-12-30) The newest rows of a 15m / 30m / 60m series are rebuilt from the live 5m by the read that wants them
# (`bars_fetch._live_derive_on_read`), and that read saw them only once they were WRITTEN. Only the leader writes, so a
# follower handed it the whole request; the leader started a thread for the write, waited for it at most
# BARS_LOCAL_DERIVE_DEADLINE_SECONDS (0.15 s on bars-api), and when the write came later than that it read on without
# those rows, found the series behind and repaired it a second time. Production's own `[bars-slow]` lines of the session
# of Tuesday 2026-12-29: 1,155 answers of these three timeframes over 500 ms; 856 of them had stood there, and half of
# those took more than 0.9 s. Of the 162 slow answers of the 5m, which nobody derives, not one had.
#
# Inside `own_tails()` a thread lays such rows over its OWN reads (`lay_tail`), and the readers of a series' end
# (`get_last_ts`, `get_bars`, `get_bars_without_night`, `get_bars_since`, `get_bars_before`) answer as if they were
# stored. Nothing is written, no other thread sees them, and they are gone with the block. What may be laid is what the
# store would hold after the write, judged by the write's own rules (`tail_as_stored`): the answer is the same either way.
# ⭐ AND IT SAYS HOW NEW THEY ARE (`rows_as_of`). An answer is labelled with its series' `rev`, and the page puts a server's
# closed candle and the stream's in order by it. A laid tail is as new as the 5m it was made from, while its own series
# still carries the `rev` of its last WRITE.
_laid = threading.local()


@contextmanager
def own_tails():
    """This thread may lay tails over its reads inside the block (above). Gives {(TICKER, tf): rows}, what it laid."""
    before, tails = (getattr(_laid, "tails", None), getattr(_laid, "as_of", None)), {}
    _laid.tails, _laid.as_of = tails, {}
    try:
        yield tails
    finally:
        _laid.tails, _laid.as_of = before


def own_tails_open() -> bool:
    return getattr(_laid, "tails", None) is not None


def lay_tail(ticker: str, tf: str, rows: list[tuple]) -> None:
    """To the end of the block this thread reads `rows` ((ts, o, h, l, c, v), oldest first) as if they were stored."""
    _laid.tails[(ticker.upper(), str(tf))] = rows


def no_own_tails() -> None:
    """The rest of the block reads the store, as outside of it: nothing laid, nothing to lay."""
    if _laid.tails:
        _laid.tails.clear()
    if getattr(_laid, "as_of", None):
        _laid.as_of.clear()
    _laid.tails = None


def newest_rev(ticker: str, tfs) -> int:
    """The newest `rev` of `ticker`'s stored series `tfs` (0: none was ever written)."""
    return max(int(r or 0) for r in _series_revs(_conn(), ticker, tfs).values())


def rows_as_of(ticker: str, tf: str, rev: int | None = None) -> None:
    """In a block: the (ticker, tf) rows this thread reads from here on are at least as new as `rev` (None: as the series'
    stored one is now). ⛔ Read `rev` BEFORE the rows (the contract's rule: rows are never older than their label)."""
    if getattr(_laid, "as_of", None) is not None:
        _laid.as_of[(ticker.upper(), str(tf))] = newest_rev(ticker, (tf,)) if rev is None else int(rev)


def read_as_of(ticker: str, tf: str) -> int:
    """What `rows_as_of` said of (ticker, tf) in this thread's block; 0 = nothing."""
    return (getattr(_laid, "as_of", None) or {}).get((ticker.upper(), str(tf)), 0)


def _own_tail(ticker: str, tf: str) -> list[tuple] | None:
    tails = getattr(_laid, "tails", None)
    return tails.get((ticker.upper(), str(tf))) if tails else None


def _under(tail: list[tuple], rows: list[tuple], newest: int | None = None) -> list[tuple]:
    """`rows` (as stored, oldest first) with `tail` laid over them: at a key both hold, the tail's row. `newest`: no more
    than that many, counted from the end (a negative one is no limit, as sqlite's LIMIT reads it)."""
    if not tail:
        return rows
    cut = len(rows)
    while cut and rows[cut - 1][0] >= tail[0][0]:
        cut -= 1
    end = {r[0]: r for r in rows[cut:]}
    end.update((r[0], r) for r in tail)
    out = [*rows[:cut], *(end[k] for k in sorted(end))]
    return out if newest is None or newest < 0 else out[max(0, len(out) - newest):]


def tail_as_stored(ticker: str, tf: str, bars: list[dict]) -> list[tuple] | None:
    """READ ONLY: the rows `put_bars(ticker, tf, bars)` would write now, as a reader returns them (oldest first; a bar
    that only restates its stored row is not written, so it is not among them). None = that write would do more than
    grow or rewrite the end of an INTRADAY series: refuse a bar, move one to its bucket, leave one to another writer, or
    change history a client holds (`history_rev` moves). What a reader sees after such a write, only the write can say."""
    ticker, tf = ticker.upper(), str(tf)
    if os.environ.get("ONE_WRITER_YIELD", "0").strip() == "1":
        return None
    kept, refused = _writable_bars(ticker, tf, _grained(bars))
    kept, moved = _grid_rows(ticker, tf, kept, False)
    if refused or moved or len(kept) != len(bars):
        return None
    c = _conn()
    rows = _without_restatements(c, ticker, tf, sorted((ticker, tf, int(b["t"]), *_row_values(b)) for b in kept))
    if _history_keys(c, tf, rows):
        return None
    return [(r[2], *(None if x is None else float(x) for x in r[3:7]), r[7]) for r in rows]   # REAL prices: read as floats


def get_last_ts(ticker: str, tf: str) -> int | None:
    """Return the largest stored ts for (ticker, tf), or None if no rows."""
    row = _conn().execute(
        "SELECT MAX(ts) FROM ohlcv WHERE ticker=? AND tf=?",
        (ticker.upper(), tf),
    ).fetchone()
    last = row[0] if row and row[0] is not None else None
    tail = _own_tail(ticker, tf)
    return max(last or 0, tail[-1][0]) if tail else last


def ts_bounds(ticker: str, tf: str) -> tuple[int, int] | None:
    """(oldest, newest) stored ts of (ticker, tf), or None if no rows (bars_rth_window). Two index seeks: ONE query
    asking MIN and MAX together cannot use sqlite's min/max optimisation and walks the whole series (0.83 ms on AAPL 5m,
    against ~0.01 ms for the two)."""
    lo = get_first_ts(ticker, tf)
    if lo is None:
        return None
    hi = get_last_ts(ticker, tf)
    return (lo, hi) if hi is not None else None


def count_from(ticker: str, tf: str, from_ts: int, limit: int | None = None, without_night: bool = False) -> int:
    """How many stored (ticker, tf) rows have ts >= from_ts: one index range, no row read (bars_rth_window). `limit`:
    counted no further than that many. `without_night`: only those `get_bars_without_night` reads (intraday)."""
    day = f" AND {_NOT_NIGHT}" if without_night else ""
    if limit is not None:
        row = _conn().execute(
            f"SELECT COUNT(*) FROM (SELECT 1 FROM ohlcv WHERE ticker=? AND tf=? AND ts>=?{day} LIMIT ?)",
            (ticker.upper(), tf, int(from_ts), max(0, int(limit))),
        ).fetchone()
        return int(row[0]) if row and row[0] is not None else 0
    row = _conn().execute(
        f"SELECT COUNT(*) FROM ohlcv WHERE ticker=? AND tf=? AND ts>=?{day}",
        (ticker.upper(), tf, int(from_ts)),
    ).fetchone()
    return int(row[0]) if row and row[0] is not None else 0


def has_daily_trade_after(ticker: str, after_ymd: int) -> bool:
    """Does the store hold a daily row for `ticker` dated AFTER `after_ymd` (YYYYMMDD) with a
    trade in it (v > 0)? One index seek, at most a few rows walked. A zero-volume row is a
    vendor's ghost print after a halt (ROKU 2026-11-09, EA 2026-08-10), never a trade."""
    row = _conn().execute(
        "SELECT 1 FROM ohlcv WHERE ticker=? AND tf='D' AND ts>? AND v>0 LIMIT 1",
        (ticker.upper(), int(after_ymd)),
    ).fetchone()
    return row is not None


def get_first_ts(ticker: str, tf: str) -> int | None:
    """Return the SMALLEST stored ts for (ticker, tf), or None if no rows.

    The mirror of `get_last_ts`, and the only honest answer to "how far back does
    this series actually reach?". A row COUNT cannot answer that — see
    `deep_history_warm._already_deep`, where a count-based depth test silently
    stopped working once Massive's own 2003-09-10 floor grew past the threshold.
    ⚠️ The key AS STORED, another company's rows under a reused symbol included (`bars_series_start`): the store's
    own bookkeeping (stamps, heals, audits) reads this. The first ROWS a chart may draw are `get_bars_first`'s.
    """
    row = _conn().execute(
        "SELECT MIN(ts) FROM ohlcv WHERE ticker=? AND tf=?",
        (ticker.upper(), tf),
    ).fetchone()
    return row[0] if row and row[0] is not None else None


def get_first_served_ts(ticker: str, tf: str) -> int | None:
    """The smallest key the read door SERVES for (ticker, tf): `get_first_ts`, but never a row before the symbol's
    current company (`_series_floor`). What the server may state as the first row it holds of the series
    (`held_from`, `series_from`): a key no served row can reach proves nothing to a client and never can."""
    floor = _series_floor(ticker, tf)
    if not floor:
        return get_first_ts(ticker, tf)
    row = _conn().execute(
        "SELECT MIN(ts) FROM ohlcv WHERE ticker=? AND tf=? AND ts>=?",
        (ticker.upper(), tf, floor),
    ).fetchone()
    return row[0] if row and row[0] is not None else None


def _series_floor(ticker: str, tf: str) -> int:
    """The smallest key `get_bars_first` / `get_first_served_ts` may return: the first day of the symbol's current company for an intraday
    series another company's rows sit under (`bars_series_start.cut_key`: the read door's own rule, for the one
    read that asks for the OLDEST rows and so cannot be cut after the read), else 0. Rows as stored (0) inside
    `bars_corrections.raw_reads()`."""
    try:
        from api.services import bars_corrections as _cor
        from api.services import bars_series_start as _start
        if _cor._raw.get():
            return 0
        return int(_start.cut_key(ticker, tf) or 0)
    except Exception:  # noqa: BLE001 - the stored rows still read
        return 0


def get_count(ticker: str, tf: str) -> int:
    row = _conn().execute(
        "SELECT COUNT(*) FROM ohlcv WHERE ticker=? AND tf=?",
        (ticker.upper(), tf),
    ).fetchone()
    return row[0] if row else 0


_ROWS_SQL = """SELECT ts,o,h,l,c,v FROM (
               SELECT ts,o,h,l,c,v FROM ohlcv
               WHERE ticker=? AND tf=?
               ORDER BY ts DESC LIMIT ?
           ) ORDER BY ts ASC"""


def _get_bars_rows(ticker: str, tf: str, max_bars: int) -> list[tuple]:
    """Up to max_bars rows as (ts, o, h, l, c, v), oldest-first, ONE `sqlite3_step` PER ROW.

    The fastest read there is while nothing else in the process runs Python, and the slowest
    while something does (see "THE SAME ROWS IN A FEW STEPS" below). `get_bars` is the reader
    to call; this is the one it starts with and the one every other read is held equal to."""
    return _conn().execute(_ROWS_SQL, (ticker.upper(), tf, max_bars)).fetchall()


# ── THE STORE'S READER NOTICES A CONVOY AND LEAVES IT ────────────────────────
#
# ⚰️ MEASURED ON PRODUCTION 2026-11-13 (the web pod's own thread report, sampled 60 times in
# 25 s): on average TWELVE threads were inside the row reader at once (the gainers scan, the
# theme index, background refreshes, the bars API itself) and four more queued to write. Each
# of them gives the GIL up and takes it back once per row, so each waits on all the others,
# once per row. A member's `/api/bars` for a symbol not in memory read its 5,000 rows that
# way: 1 to 7 s in those stretches. On a desk with the pod's own switch interval, beside
# eight busy threads: 1,390 to 1,606 ms row by row, 65 ms in chunks (below).
#
# The cure for one lane (the RS columns, the split label) was to read in one step,
# unconditionally. That is the wrong default for EVERY reader:
#   * alone, the row reader is the fastest (4.8 ms for 5,000 rows against 18.8 ms);
#   * the one-step read parses one long string with the GIL held, and eight background jobs
#     doing that back to back made a bystander's small request wait 30 to 46 ms (p90 to p99).
#     Row by row it waited 2 ms.
#
# So `get_bars` reads rows and WATCHES them. sqlite does the whole query in the first step;
# every later step only hands a row over, which takes about a microsecond unless somebody
# else holds the GIL. A batch of `_WATCH_ROWS` rows that takes longer than `_WATCH_BUDGET_S`
# is a convoy: the read stops and starts over in chunks (`get_bars_packed`, `_PACK_CHUNK_ROWS`
# rows a step: about ten handoffs for 5,000 rows, and no parse long enough to hold anybody up.
# Bystander beside eight chunked readers: p99 7 ms). The rows are the same either way, bit
# for bit: only the time differs.
#
# ⚰️ AND THE WATCH ITSELF MUST NOT WAIT IN THE CONVOY IT IS LOOKING FOR. Measured on
# production the night this shipped (the `get_bars` stage of `/api/bars`' own Server-Timing,
# 183 reads after against 2,665 before): p99 1,229 -> 109 ms and no read over a second (31
# before), but ONE read of 600 rows still took 739 ms. That was the first watched batch: 128
# rows handed over at 5 ms each, timed only once all 128 had arrived. So the first two
# watched batches are small (`_WATCH_FIRST`): eight rows at that pace is 44 ms, and eight
# rows that take over the budget are stronger evidence of a convoy than 128 that do. After
# them the batch is `_WATCH_ROWS`, so an uncontended read still makes few calls.
#
# Knob: `BARS_PACKED_READS` (docs/feature_flags.json). `0` reads row by row always.
_WATCH_ROWS = 128
_WATCH_FIRST = (8, 32)
_WATCH_BUDGET_S = 0.002

# ⚰️ (2026-12-30) ON ONE CPU, ONE PAUSE IS NOT A CONVOY. Production, one series read ten times in a row, one request at a
# time, its pages in memory (ORCL and INTC, the all-hours 1h chart: 15m rows): 22 to 27 ms, or 82 to 173 ms. Every thread
# of a bars-api follower runs on one CPU (`bars_cpu_pin`, mode "process"), so another thread's turn there, or a neighbour's,
# stops a read for a few milliseconds. One such pause in the read's dozens of batches and it started over in chunks: about
# four times the work, just when the CPU was wanted by somebody else.
#
# A convoy makes EVERY batch slow, a pause makes one. So in such a process a slow batch is asked about, with the few rows
# behind it: `_WATCH_ASK_ROWS`, fetched ONE BY ONE, so that the question itself never waits in a convoy (the lesson above):
# about 0.03 ms after a pause; in a convoy the read leaves with the row that takes their sum over `_WATCH_ASK_BUDGET_S`.
# They came at once: it goes on, and leaves if the next batch is slow again, or once its slow batches add up to
# `_WATCH_LOST_S` (a convoy with gaps). So a read loses at most that much, and one batch, before it starts over.
# Everywhere else (web, the worker, bars-api's leader: threads on many CPUs, where a slow batch IS the convoy above) the
# first slow batch ends the read, as before. The rows are the same either way.
#
# Knob: `BARS_READ_ONE_PAUSE` (docs/feature_flags.json). `0`: the first slow batch ends the read in every process.
_WATCH_ASK_ROWS = 16
_WATCH_ASK_BUDGET_S = 0.001
_WATCH_LOST_S = 0.1


def _asks_after_a_pause() -> bool:
    return _cpu_pin.STATE.get("mode") == "process" and os.environ.get("BARS_READ_ONE_PAUSE", "1").strip() != "0"


def _packed_default_on() -> bool:
    return os.environ.get("BARS_PACKED_READS", "1").strip() != "0"


def _rows_while_fast(cur, clock=time.perf_counter) -> list[tuple] | None:
    """Every row of `cur`, or None the moment a FULL watched batch runs over
    `_WATCH_BUDGET_S`. The first row is not timed (it carries the query's own work); the
    watched batches are `_WATCH_FIRST` in turn, then `_WATCH_ROWS` each.

    In a process on one CPU that batch may be a pause (above): None only if the rows behind it come slowly too, if the
    next batch does, or if the slow batches of this read add up to more than `_WATCH_LOST_S`."""
    out = cur.fetchmany(1)
    if not out:
        return out
    step, asks, doubted, lost = 0, _asks_after_a_pause(), False, 0.0
    while True:
        size = _WATCH_FIRST[step] if step < len(_WATCH_FIRST) else _WATCH_ROWS
        step += 1
        t0 = clock()
        batch = cur.fetchmany(size)
        if not batch:
            return out
        out.extend(batch)
        took = clock() - t0 if len(batch) == size else 0.0
        if took <= _WATCH_BUDGET_S:
            doubted = False
            continue
        lost += took
        if not asks or doubted or lost > _WATCH_LOST_S:
            return None
        doubted, t0 = True, clock()
        for _ in range(_WATCH_ASK_ROWS):
            row = cur.fetchmany(1)
            if not row:
                return out                       # the series ended: nothing left to save
            out.extend(row)
            if clock() - t0 > _WATCH_ASK_BUDGET_S:
                return None


def get_bars(ticker: str, tf: str, max_bars: int) -> list[tuple]:
    """Return up to max_bars rows as (ts, o, h, l, c, v), oldest-first.

    Row by row while the rows come at once; in chunks from the moment they do not (the block
    above). The answer is the row reader's, value for value, whichever way it was read. D/W/M rows then pass the store's read door (`_door`: the published corrections
    ledger, unless the caller is inside `bars_corrections.raw_reads()`)."""
    tail = _own_tail(ticker, tf)
    rows = _stored_bars(ticker, tf, max_bars)
    return _under(tail, rows, max_bars) if tail else rows


def _stored_bars(ticker: str, tf: str, max_bars: int) -> list[tuple]:
    if not _packed_default_on():
        return _door(ticker, tf, _get_bars_rows(ticker, tf, max_bars))
    cur = _conn().execute(_ROWS_SQL, (ticker.upper(), tf, max_bars))
    try:
        rows = _rows_while_fast(cur)
    except AttributeError:                    # a stand-in connection without `fetchmany`: its rows, its way
        return _door(ticker, tf, cur.fetchall())
    if rows is not None:
        return _door(ticker, tf, rows)
    try:
        cur.close()
    except Exception:                         # noqa: BLE001 — nothing depends on the abandoned cursor
        pass
    packed = get_bars_packed(ticker, tf, max_bars)          # already through the door
    return packed if packed is not None else _door(ticker, tf, _get_bars_rows(ticker, tf, max_bars))


def _door(ticker: str, tf: str, rows):
    """⭐ THE STORE'S READ DOOR for D/W/M rows: the published corrections ledger (`bars_corrections.apply_rows`,
    compare-and-set, the ONE applier the serve path also runs), so every reader of the store API -- the chart, RS
    Rating, the screener, the alert evaluator -- reads one authority. A read-modify-write caller (split repair, the
    audits) reads inside `bars_corrections.raw_reads()` and gets the rows exactly as stored, so a correction is never
    written into a row. Never raises.
    INTRADAY rows (2026-12-22): the rows keyed before the symbol's current company (`bars_series_start.clip`: another
    company's bars under a reused symbol) are not read; every other intraday row passes untouched."""
    if not rows:
        return rows
    if tf not in ("D", "W", "M"):
        from api.services import bars_series_start as _start
        return _start.clip(ticker, tf, rows)
    try:
        from api.services import bars_corrections as _cor
        return _cor.apply_rows(ticker, tf, rows)
    except Exception:  # noqa: BLE001 — the stored rows still read
        return rows


#: The store's own reader, by identity. A caller that goes around it to the packed read does
#: so only while `get_bars` IS this function: a test (or a host) that swaps the reader keeps
#: every row it serves on the reader it swapped in. (The name is from when the store's reader
#: read rows and nothing else.)
ROW_READER = get_bars

# ── THE SAME ROWS IN A FEW STEPS ─────────────────────────────────────────────
#
# (Read "one step" below as "one step per `_PACK_CHUNK_ROWS` rows": since 2026-11-13 the
# aggregate is grouped, so that no single string is long enough for its parse to hold the GIL
# against a bystander. sqlite still does the whole walk in the first step.)
#
# ⚰️ WHY (measured on production 2026-11-12/13). `get_bars` hands rows to Python one
# `sqlite3_step` at a time, and CPython's sqlite3 releases the GIL around every step. A
# thread that has released the GIL waits a full switch interval to get it back whenever
# another thread is running Python, so on the web pod (dozens of live threads) a read costs
# about one interval PER ROW: Server-Timing `rs-bars` 0.9 to 3.4 s for a ~5,000-bar daily
# series whose rows sqlite finds in a few ms, and, with a member scanning a list fast,
# 44 such requests at once took a median 37 s each (the pod's own request log). The
# switch interval was already cut from 5 ms to 0.5 ms (`api/services/gil_tuning.py`); the
# number of handoffs is what is left.
#
# So the rows are aggregated INSIDE sqlite and come back as ONE result row: one step, one
# handoff, however many bars. sqlite does the whole walk with the GIL released; Python then
# parses one string.
#
# ⛔ AND THE VALUES ARE BIT-FOR-BIT THE ROW READER'S, not "close". sqlite renders a REAL
# into JSON with 15 significant digits, which does not round-trip a double (a split-adjusted
# price needs 17). No float is ever rendered here: each price is split, in sqlite, into
# three INTEGERS
#
#     a = trunc(x)        b = trunc((x - a) * 2^52)        c = ((x - a) * 2^52 - b) * 2^52
#
# and rebuilt in Python as `a + (b + c * 2^-52) * 2^-52`. Every operation is a subtraction
# of an integer part or a multiplication by a power of two, which binary floating point
# does without rounding, so the rebuilt double IS the stored one for every |x| < 2^53 whose
# lowest bit is at or above 2^-104 (any price). The statement checks that itself, per row
# (`c` must come out a whole number, the value must be a REAL below 2^53, the volume an
# INTEGER); if one row fails, or this sqlite has no JSON functions, the answer is None and
# the caller reads the rows the old way. (-0.0 comes back as 0.0: equal, and not a price.)
_PACK_SCALE = 1 << 52
_PACK_INV = 2.0 ** -52
_PACK_PRICES = ("o", "h", "l", "c")


def _packed_sql(source: str = "WHERE ticker=? AND tf=? ORDER BY ts DESC LIMIT ?") -> str:
    """`source`: which of the series' rows (its parameters follow the chunk size)."""
    scale, limit = str(_PACK_SCALE), str(1 << 53)
    whole = ", ".join(f"CAST({x} AS INTEGER) AS {x}_a" for x in _PACK_PRICES)
    frac = ", ".join(f"({x} - {x}_a) * {scale} AS {x}_p" for x in _PACK_PRICES)
    mid = ", ".join(f"CAST({x}_p AS INTEGER) AS {x}_b" for x in _PACK_PRICES)
    rest = ", ".join(f"({x}_p - {x}_b) * {scale} AS {x}_q" for x in _PACK_PRICES)
    cells = ", ".join(f"{x}_a, {x}_b, CAST({x}_q AS INTEGER)" for x in _PACK_PRICES)
    exact = " AND ".join(
        f"({x} IS NULL OR (typeof({x}) = 'real' AND abs({x}) < {limit} AND {x}_q = CAST({x}_q AS INTEGER)))"
        for x in _PACK_PRICES)
    # Parameters: (rows per chunk, ticker, tf, max_bars). One result row per chunk.
    return (
        f"SELECT json_group_array(json_array(ts, {cells}, v)),"
        f" min(({exact}) AND typeof(v) IN ('integer', 'null')), count(*) "
        f"FROM (SELECT *, {rest} FROM (SELECT *, {mid} FROM (SELECT *, {frac} FROM ("
        f"SELECT ts, o, h, l, c, v, {whole}, (row_number() OVER (ORDER BY ts DESC) - 1) / ? AS g FROM ("
        f"SELECT ts, o, h, l, c, v FROM ohlcv {source}))))) GROUP BY g"
    )


_PACKED_SQL = _packed_sql()
_PACKED_SINCE_SQL = _packed_sql("WHERE ticker=? AND tf=? AND ts>?")
_PACKED_BEFORE_SQL = _packed_sql("WHERE ticker=? AND tf=? AND ts<=? ORDER BY ts DESC LIMIT ?")
#: Rows per result row of the packed read. Parsing one chunk holds the GIL for well under a
#: millisecond; one string for a whole 5,000-bar series held it for several.
_PACK_CHUNK_ROWS = 512


def _packed_ts(row: tuple) -> int:
    return row[0]


def _unpack(results) -> list[tuple] | None:
    """The packed statement's result rows (one per chunk; a cursor is read as it goes, so the
    GIL changes hands between chunks), as `get_bars`' tuples. None: not exact."""
    inv = _PACK_INV
    out = []
    for text, exact, count in results:
        if not count:
            continue
        if exact != 1:
            return None
        for ts, oa, ob, oc, ha, hb, hc, la, lb, lc, ca, cb, cc, v in json.loads(text):
            out.append((ts,
                        None if oa is None else oa + (ob + oc * inv) * inv,
                        None if ha is None else ha + (hb + hc * inv) * inv,
                        None if la is None else la + (lb + lc * inv) * inv,
                        None if ca is None else ca + (cb + cc * inv) * inv,
                        v))
    out.sort(key=_packed_ts)        # neither the groups nor an aggregate's input come in a promised order
    return out


# ⛔ PROVEN ON THE SQLITE THIS PROCESS RUNS, BEFORE THE FIRST ANSWER. The arithmetic above is
# exact by the rules of binary floating point, and the suite holds it bit for bit, but the
# suite ran on the sqlite of the machine that ran it: production is `python:3.12-slim-bookworm`
# (sqlite 3.40), a laptop is not, and CI does not run that file on that image. So the first
# call in every process pushes a fixed set of doubles (values that do not survive 15 digits,
# sub-dollar and very large ones, negatives, and 256 with every mantissa bit in play)
# through the SAME statement on an in-memory database and compares them with the row read by
# their 64 bits. Anything but a perfect match, or any error, turns the one-step read OFF for
# the life of the process (every read is then row by row) and says so in the log, once.
_packed_proof: bool | None = None
_packed_proof_lock = threading.Lock()


def _proof_values() -> list:
    vals = [0.1 + 0.2, 1 / 3, 2 / 3, 123456.78901234567, 1.0000000000000002, 0.9999999999999999,
            33.333333333333336, 4503599627370495.5, 9007199254740991.0, 2.0 ** -20, 5e-10, -17.25, -0.1,
            0.0, 1.0, 1e15 + 0.125, 0.0007, 32.78, 711000.0]
    state = 0x9E3779B97F4A7C15
    for _ in range(256):
        state = (state * 6364136223846793005 + 1442695040888963407) & 0xFFFFFFFFFFFFFFFF
        exponent = 1023 - 30 + (state & 0xFFF) % 70             # 2^-30 .. 2^39: what a price can be
        vals.append(struct.unpack("<d", struct.pack("<Q", (exponent << 52) | (state >> 12)))[0])
    return vals


def _same_bits(a, b) -> bool:
    if a is None or b is None:
        return a is b
    return struct.pack("<d", a) == struct.pack("<d", b)


#: The proof reads its ~275 values in chunks this small, so it crosses chunk edges as a real read does.
_PROOF_CHUNK_ROWS = 16


def _packed_self_test() -> bool:
    """True when this sqlite reproduces `_proof_values` bit for bit through `_PACKED_SQL`."""
    try:
        mem = sqlite3.connect(":memory:")
        try:
            mem.execute(ohlcv_ddl())
            rows = [("T", "D", i, x, x / 3, x * 0.7, x / 2 + 0.1, i) for i, x in enumerate(_proof_values())]
            mem.executemany("INSERT INTO ohlcv(ticker, tf, ts, o, h, l, c, v) VALUES (?,?,?,?,?,?,?,?)", rows)
            want = mem.execute("SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker='T' AND tf='D' ORDER BY ts").fetchall()
            got = _unpack(mem.execute(_PACKED_SQL, (_PROOF_CHUNK_ROWS, "T", "D", len(rows))))
        finally:
            mem.close()
    except Exception:                                     # noqa: BLE001 — any failure is "not proven"
        return False
    return (got is not None and len(got) == len(want) == len(rows)
            and all(g[0] == w[0] and g[5] == w[5] and all(_same_bits(x, y) for x, y in zip(g[1:5], w[1:5]))
                    for g, w in zip(got, want)))


def packed_reads_proven() -> bool:
    """Has this process proven the one-step read exact on its own sqlite? (Run once, remembered.)"""
    global _packed_proof
    if _packed_proof is None:
        with _packed_proof_lock:
            if _packed_proof is None:
                ok = _packed_self_test()
                if ok:
                    _logger.info("[bars] one-step reads ON: sqlite %s reproduced the proof set bit for bit",
                                 sqlite3.sqlite_version)
                else:
                    _logger.error("[bars] one-step reads OFF for this process: sqlite %s did not reproduce the "
                                  "proof set; every read is row by row", sqlite3.sqlite_version)
                _packed_proof = ok
    return _packed_proof


def get_bars_packed(ticker: str, tf: str, max_bars: int) -> list[tuple] | None:
    """`get_bars(ticker, tf, max_bars)`, read in ONE sqlite step (see above): the same
    tuples, oldest first, every value equal to the row reader's. ``None`` means "this read
    cannot be made exactly in one step" (this sqlite did not pass the proof, a value outside
    the proven range, a fractional volume, a sqlite without JSON functions): read the rows
    with `get_bars` instead. A database error other than a missing JSON function is the row
    reader's to raise."""
    rows = _packed_rows(ticker, tf, max_bars)
    return None if rows is None else _door(ticker, tf, rows)


def _packed_rows(ticker: str, tf: str, max_bars: int) -> list[tuple] | None:
    """`get_bars_packed` before the read door (the rows exactly as stored)."""
    if not packed_reads_proven():
        return None
    try:
        return _unpack(_conn().execute(_PACKED_SQL, (_PACK_CHUNK_ROWS, ticker.upper(), tf, max_bars)))
    except sqlite3.OperationalError:
        return None


def get_bars_fast(ticker: str, tf: str, max_bars: int) -> list[tuple]:
    """`get_bars(ticker, tf, max_bars)`: the same rows, read in ONE sqlite step when that
    is exact (`get_bars_packed`), row by row otherwise.

    ⚡ 2026-11-13. For a request-path caller that reads a few hundred to a few thousand rows
    on the busy web pod. Measured on production: `/api/adjustment-basis/{ticker}` (the chart
    header's split label, 400 daily rows) answered in 3.2 s at the median while a member
    scanned a list, because a row-by-row read waits about one thread switch interval per
    row whenever another thread runs Python (the same cause, and the same cure, as the RS
    lane's `signature._lane_rows`).

    ⛔ ONLY WHILE THE STORE'S READER IS ITS OWN. A reader somebody swapped in (a test's, a
    host's) serves every row itself: the one-step read would go around it to the database.
    `RS_PACKED_READS=0` turns the one-step read off here too (docs/feature_flags.json, knobs)."""
    if get_bars is not ROW_READER:
        return get_bars(ticker, tf, max_bars)
    if os.environ.get("RS_PACKED_READS", "1").strip() != "0":
        rows = get_bars_packed(ticker, tf, max_bars)         # already through the door
        if rows is not None:
            return rows
    return _door(ticker, tf, _get_bars_rows(ticker, tf, max_bars))


def _rows_watched(rows_sql: str, packed_sql: str, params: tuple) -> list[tuple]:
    """The rows of `rows_sql` exactly as stored, read as `get_bars` reads them: row by row while they come at once, in
    chunks from the moment they do not (THE STORE'S READER NOTICES A CONVOY AND LEAVES IT, above).

    ⚰️ 2026-12-23: of 91 stack reports taken while web's event loop was held, `get_bars_since` was in most of them, in up
    to five threads at once (the tail heals, the returns warm, the bars API's own contract check), each a row at a time."""
    cur = _conn().execute(rows_sql, params)
    if not _packed_default_on():
        return cur.fetchall()
    try:
        rows = _rows_while_fast(cur)
    except AttributeError:                    # a stand-in connection without `fetchmany`: its rows, its way
        return cur.fetchall()
    if rows is not None:
        return rows
    try:
        cur.close()
    except Exception:                         # noqa: BLE001 - nothing depends on the abandoned cursor
        pass
    if packed_reads_proven():
        try:
            packed = _unpack(_conn().execute(packed_sql, (_PACK_CHUNK_ROWS, *params)))
        except sqlite3.OperationalError:
            packed = None
        if packed is not None:
            return packed
    return _conn().execute(rows_sql, params).fetchall()


# ── THE NIGHT STAYS IN THE STORE ─────────────────────────────────────────────
#
# ⚰️ (2026-12-30) A name that trades overnight has rows a chart never draws (20:00 to 04:00 ET). `bars_fetch.read_newest`
# read the newest N rows, dropped those, came up short and read twice as many from the start: three rows read for every row
# drawn, on every intraday answer of the names members look at most. sqlite can leave the night out itself, for nothing (a
# comparison a row, in C), and then one read is enough.
#
# 01:00 to 08:00 UTC is 20:00 to 03:00 ET in winter and 21:00 to 04:00 ET in summer: outside every extended session
# ([04:00, 20:00) ET at its longest), whatever the day. Only those rows are left out here; the hour beside them that is
# night in one season alone, weekends, holidays and half days stay the calendar's to judge (`extended_session.inside`).
_NOT_NIGHT = "(ts % 86400 < 3600 OR ts % 86400 >= 28800)"
_DAY_ROWS_SQL = f"""SELECT ts,o,h,l,c,v FROM (
               SELECT ts,o,h,l,c,v FROM ohlcv
               WHERE ticker=? AND tf=? AND {_NOT_NIGHT}
               ORDER BY ts DESC LIMIT ?
           ) ORDER BY ts ASC"""
_PACKED_DAY_SQL = _packed_sql(f"WHERE ticker=? AND tf=? AND {_NOT_NIGHT} ORDER BY ts DESC LIMIT ?")


def get_bars_without_night(ticker: str, tf: str, max_bars: int) -> list[tuple]:
    """The newest `max_bars` rows of an INTRADAY series, oldest first, without those keyed 01:00 to 08:00 UTC (above).
    Only for a name the extended session governs (`extended_session.applies`): crypto trades through the night."""
    rows = _door(ticker, tf, _rows_watched(_DAY_ROWS_SQL, _PACKED_DAY_SQL, (ticker.upper(), tf, max_bars)))
    tail = _own_tail(ticker, tf)
    return _under([r for r in tail if not 3600 <= r[0] % 86400 < 28800], rows, max_bars) if tail else rows


def get_bars_before(ticker: str, tf: str, max_bars: int, to_key: int) -> list[tuple]:
    """Up to max_bars rows with ts <= to_key, oldest-first — the pre-cutoff window used
    by replay mode. Uses the (ticker, tf, ts DESC) index, so it's a fast index seek even
    for a deep window. (ts is YYYYMMDD for D/W/M, unix seconds for intraday.) D/W/M rows pass the read door."""
    rows = _door(ticker, tf, _rows_watched(
        """SELECT ts,o,h,l,c,v FROM (
               SELECT ts,o,h,l,c,v FROM ohlcv
               WHERE ticker=? AND tf=? AND ts<=?
               ORDER BY ts DESC LIMIT ?
           ) ORDER BY ts ASC""",
        _PACKED_BEFORE_SQL, (ticker.upper(), tf, int(to_key), max_bars)))
    tail = _own_tail(ticker, tf)
    return _under([r for r in tail if r[0] <= int(to_key)], rows, max_bars) if tail else rows


def get_bars_first(ticker: str, tf: str, max_bars: int, floor: int = 0) -> list[tuple]:
    """The series' FIRST max_bars rows held, oldest-first (a past-date window before its first bar: the earliest bars
    the chart shows beside the empty answer, bars_fetch._get_bars_to_response). D/W/M rows pass the read door.
    `floor` (2026-12-26): no row keyed before it either (a reused symbol's current company, bars_symbol_since)."""
    return _door(ticker, tf, _conn().execute(
        "SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? ORDER BY ts ASC LIMIT ?",
        (ticker.upper(), tf, max(_series_floor(ticker, tf), int(floor or 0)), int(max_bars)),
    ).fetchall())


def get_bars_since(ticker: str, tf: str, since_ts: int) -> list[tuple]:
    """Return bars with ts > since_ts, oldest-first (for browser delta sync). D/W/M rows pass the read door."""
    rows = _door(ticker, tf, _rows_watched(
        "SELECT ts,o,h,l,c,v FROM ohlcv WHERE ticker=? AND tf=? AND ts>? ORDER BY ts ASC",
        _PACKED_SINCE_SQL, (ticker.upper(), tf, since_ts)))
    tail = _own_tail(ticker, tf)
    return _under([r for r in tail if r[0] > since_ts], rows) if tail else rows


def max_daily_volume_in_range(from_ymd: int, to_ymd: int, min_sessions: int = 2) -> dict:
    """{TICKER: max daily volume} over DAILY bars with from_ymd <= ts < to_ymd,
    for tickers having >= min_sessions bars in that window.

    Daily bars store `ts` as a YYYYMMDD int, so the range is a plain int compare.
    One indexed GROUP BY builds the volume-scan's 1-year reference in a single
    query instead of thousands of per-ticker reads."""
    rows = _conn().execute(
        """SELECT ticker, MAX(v) AS mv, COUNT(*) AS n FROM ohlcv
           WHERE tf='D' AND ts>=? AND ts<?
           GROUP BY ticker HAVING n>=? AND mv>0""",
        (int(from_ymd), int(to_ymd), int(min_sessions)),
    ).fetchall()
    return {str(r[0]).upper(): int(r[1]) for r in rows}


def daily_volume_stats_in_range(from_ymd: int, to_ymd: int) -> dict:
    """{TICKER: (max daily volume, session count)} over DAILY bars with from_ymd <= ts < to_ymd.
    The building block of the all-time volume reference's incremental fold
    (`scan_volume._ever_reference`): a short recent window rides the by-date index."""
    rows = _conn().execute(
        """SELECT ticker, MAX(v), COUNT(*) FROM ohlcv
           WHERE tf='D' AND ts>=? AND ts<? GROUP BY ticker""",
        (int(from_ymd), int(to_ymd)),
    ).fetchall()
    return {str(r[0]).upper(): (int(r[1] or 0), int(r[2])) for r in rows}


_NEAR_ROWS_SQL = "SELECT ticker, ts, c FROM ohlcv WHERE tf='D' AND ts<=? AND ts>=? AND c>0"


def _near_date_sql() -> str:
    """`_NEAR_ROWS_SQL` reduced inside sqlite to each ticker's newest row (the bare `c` beside MAX(ts) is that row's), its
    close in the three integers of THE SAME ROWS IN A FEW STEPS. LIMIT -1 keeps the inner statement a unit, so it is
    planned exactly as it is alone (the by-date index), never as a walk of every ticker for the GROUP BY."""
    scale, limit = str(_PACK_SCALE), str(1 << 53)
    return (
        "SELECT json_group_array(json_array(ticker, ts, a, b, CAST(q AS INTEGER))),"
        f" min(typeof(c) = 'real' AND c < {limit} AND q = CAST(q AS INTEGER)), count(*) "
        f"FROM (SELECT *, (p - b) * {scale} AS q FROM (SELECT *, CAST(p AS INTEGER) AS b FROM ("
        f"SELECT *, (c - a) * {scale} AS p FROM ("
        "SELECT ticker, ts, c, CAST(c AS INTEGER) AS a, (row_number() OVER () - 1) / ? AS g FROM ("
        f"SELECT ticker, MAX(ts) AS ts, c FROM ({_NEAR_ROWS_SQL} LIMIT -1) GROUP BY ticker))))) GROUP BY g"
    )


_NEAR_SQL = _near_date_sql()


def _near_date_rows(to_ymd: int, from_ymd: int):
    """(ticker, ts, close) rows for `closes_near_date`: one per ticker in a few steps when that is exact, else every row.
    The window holds about 70,000 rows, so a row-by-row read on a busy pod gave the GIL up 70,000 times."""
    if _packed_default_on() and packed_reads_proven():
        try:
            out = []
            for text, exact, _n in _conn().execute(_NEAR_SQL, (_PACK_CHUNK_ROWS, to_ymd, from_ymd)):
                if exact != 1:
                    break
                out.extend((t, ts, a + (b + q * _PACK_INV) * _PACK_INV) for t, ts, a, b, q in json.loads(text))
            else:
                return out
        except sqlite3.OperationalError:
            pass
    return _conn().execute(_NEAR_ROWS_SQL, (to_ymd, from_ymd)).fetchall()


def closes_near_date(to_ymd: int, from_ymd: int) -> dict:
    """{TICKER: most-recent daily close with from_ymd <= ts <= to_ymd} — each ticker's close
    on the nearest trading day on/before `to_ymd` within the window (one scan handles
    holidays). This is bars.db's deep (yfinance-sourced) fallback for whole-market grouped
    closes on PRE-~2004 dates, which the provider's grouped-daily endpoint doesn't cover.
    Tickers are app/hyphen form (BRK-B), matching storage. With idx_ohlcv_daily_bydate
    (see ensure_daily_bydate_index) this is an index-only range scan of the ~9-day window
    (fast even cold); WITHOUT it, a full scan of the daily partition — so the caller must
    ensure the index first. ⚠️ SURVIVORSHIP-BIASED: only names still in the warmed universe
    are present; companies delisted before now are absent."""
    rows = _near_date_rows(int(to_ymd), int(from_ymd))
    out: dict[str, float] = {}
    best: dict[str, int] = {}
    for t, ts, c in rows:
        u = str(t).upper()
        if ts > best.get(u, 0):
            best[u] = ts
            out[u] = float(c)
    return out


def closes_asof(symbols, to_ymd: int, from_ymd: int) -> dict:
    """{TICKER: close on the nearest daily trading day in [from_ymd, to_ymd]} via ONE
    INDEXED point-lookup per ticker — the fast pre-~2004 whole-market fallback.

    closes_near_date() does a single `WHERE tf='D' AND ts BETWEEN…` which the only index
    (ticker, tf, ts DESC) can't serve → a full scan of the multi-GB daily partition (minutes).
    Here each `WHERE ticker=? AND tf='D' AND ts<=? AND ts>=? ORDER BY ts DESC LIMIT 1` IS a
    pure index seek, so looping the ~CS universe (a few thousand seeks) resolves in seconds.
    Pass app/hyphen-form tickers (BRK-B), matching storage. SURVIVORSHIP-BIASED like
    closes_near_date (only names still warmed are present)."""
    conn = _conn()
    q = ("SELECT c FROM ohlcv WHERE ticker=? AND tf='D' AND ts<=? AND ts>=? AND c>0 "
         "ORDER BY ts DESC LIMIT 1")
    to_i, from_i = int(to_ymd), int(from_ymd)
    out: dict[str, float] = {}
    for s in symbols:
        row = conn.execute(q, (s, to_i, from_i)).fetchone()
        if row and row[0] and row[0] > 0:
            out[str(s).upper()] = float(row[0])
    return out


def recent_first_trade(since_ymd: int) -> dict:
    """{TICKER: earliest daily-bar ts (YYYYMMDD)} for tickers whose FIRST daily bar is
    on/after since_ymd — a proxy for "first traded (IPO'd) within the window", given
    bars.db's since-inception daily coverage for the tracked universe. Powers the
    IPO-in-last-year scan.

    ⚡ SKIP-SCAN, one index seek per ticker (2026-11-12). The old
    `WHERE tf='D' GROUP BY ticker` walked EVERY index entry of every timeframe (~92M
    locally, more on the pods) to read one MIN per ticker: 19.3 s on a 3.3 GB local
    store, and the boot probe's `ipo-scan-ref` thread at ~90% of a core right after
    each deploy. Hopping ticker to ticker and asking each for its first daily bar is
    two seeks per ticker: 0.03 s, identical result. Works on both layouts (the rowid
    store's (ticker, tf, ts) lookup index and the clustered store's primary key)."""
    rows = _conn().execute(
        """WITH RECURSIVE t(x) AS (
               SELECT (SELECT MIN(ticker) FROM ohlcv)
               UNION ALL
               SELECT (SELECT MIN(ticker) FROM ohlcv WHERE ticker > t.x) FROM t
               WHERE t.x IS NOT NULL)
           SELECT x, first_ts FROM (
               SELECT x, (SELECT MIN(ts) FROM ohlcv WHERE ticker = t.x AND tf = 'D') AS first_ts
               FROM t WHERE x IS NOT NULL)
           WHERE first_ts >= ? AND first_ts > 0""",
        (int(since_ymd),),
    ).fetchall()
    return {str(r[0]).upper(): int(r[1]) for r in rows}


def recent_relisting_candidates(since_ymd: int, floor_ymd: int,
                                gap_days: int = 21, price_factor: float = 4.0) -> dict:
    """{TICKER: resume YYYYMMDD} for tickers that RESUMED trading on/after since_ymd after a
    long gap with a big price jump — a recycled symbol whose NEW listing is recent (SPCX).

    Deliberately requires an ACTUAL gap (never a ticker's first bar), so continuous names and
    short-history on-demand names are NOT flagged — this is the small reuse OVERLAY for the
    IPO scan (recent_first_trade already covers normal IPOs), and callers verify each hit
    against the chart sanitize. Matches bars_sanitize's metadata-free reuse signal (gap >=
    gap_days days + a >= price_factor / <= 1/price_factor close jump). `floor_ymd` bounds the
    window scan for performance."""
    lo = 1.0 / price_factor if price_factor else 0.0
    rows = _conn().execute(
        """
        WITH parsed AS (
          SELECT ticker, ts, c,
                 julianday(substr(printf('%08d', ts),1,4)||'-'||
                           substr(printf('%08d', ts),5,2)||'-'||
                           substr(printf('%08d', ts),7,2)) AS jd
          FROM ohlcv WHERE tf='D' AND c>0 AND ts>=?
        ),
        seg AS (
          SELECT ticker, ts,
                 jd - LAG(jd) OVER w AS gap_days,
                 c*1.0 / NULLIF(LAG(c) OVER w, 0) AS ratio
          FROM parsed
          WINDOW w AS (PARTITION BY ticker ORDER BY ts)
        )
        SELECT ticker, MAX(ts) FROM seg
        WHERE gap_days>=? AND (ratio>=? OR ratio<=?) AND ts>=?
        GROUP BY ticker
        """,
        (int(floor_ymd), int(gap_days), float(price_factor), float(lo), int(since_ymd)),
    ).fetchall()
    return {str(r[0]).upper(): int(r[1]) for r in rows}


def avg_daily_volume(tickers, sessions: int = 20, before_ymd: int | None = None) -> dict:
    """{TICKER: average daily volume over its last `sessions` COMPLETED daily bars}.

    Excludes today's evolving bar when `before_ymd` (a YYYYMMDD int) is given. The
    last-N-per-ticker window can't be a single GROUP BY, so this runs one small
    indexed query per ticker — callers pass a bounded batch (the watchlist meta
    batch caps at 100). Powers the RVOL column (live volume / this average)."""
    conn = _conn()
    upper = int(before_ymd) if before_ymd is not None else 99999999
    out: dict = {}
    for t in tickers or []:
        tu = str(t).upper()
        try:
            row = conn.execute(
                """SELECT AVG(v) FROM (
                       SELECT v FROM ohlcv
                       WHERE ticker=? AND tf='D' AND v>0 AND ts<?
                       ORDER BY ts DESC LIMIT ?
                   )""",
                (tu, upper, int(sessions)),
            ).fetchone()
        except Exception:
            continue
        if row and row[0]:
            out[tu] = int(round(row[0]))
    return out


def first_trade_dates(tickers) -> dict:
    """{TICKER: earliest daily-bar ts (YYYYMMDD)} for the GIVEN tickers — a proxy for the
    IPO / first-trade date, given bars.db's since-inception daily coverage for the tracked
    universe. One indexed GROUP BY over a bounded ticker list. Powers the watchlist
    'IPO Date' column (callers pass the meta batch's ≤100 tickers)."""
    syms = [str(t).upper() for t in (tickers or []) if t]
    if not syms:
        return {}
    ph = ",".join("?" * len(syms))
    rows = _conn().execute(
        f"""SELECT ticker, MIN(ts) AS first_ts FROM ohlcv
            WHERE tf='D' AND ticker IN ({ph}) GROUP BY ticker HAVING first_ts>0""",
        syms,
    ).fetchall()
    return {str(r[0]).upper(): int(r[1]) for r in rows}


def current_listing_starts(since_ymd: int, gap_days: int = 21, price_factor: float = 4.0) -> dict:
    """{TICKER: current-listing-start YYYYMMDD} — the first daily bar of each ticker's
    MOST-RECENT continuous listing, detecting ticker REUSE (a recycled symbol whose new
    security starts after a long gap with a big price discontinuity: SPCX, DRAM, RMIX…).

    A reuse boundary is a gap ≥ `gap_days` calendar days WITH a ≥ `price_factor` (or
    ≤ 1/price_factor) close jump — the same metadata-free signal bars_sanitize uses. The
    scan is bounded to bars on/after `since_ymd` (a ~2-year floor is plenty to place any
    listing that began within the last year and keeps the window query fast). Continuous
    names report their earliest IN-WINDOW bar — fine, since callers only test recency /
    an as-of date, never treat it as the true multi-year IPO date.

    One window-function pass (julianday gap + close-ratio) — powers the reuse-aware IPO
    scan and the gainers scans' "listed after the lookback start ⇒ drop" filter."""
    lo = 1.0 / price_factor if price_factor else 0.0
    rows = _conn().execute(
        """
        WITH parsed AS (
          SELECT ticker, ts, c,
                 julianday(substr(printf('%08d', ts),1,4)||'-'||
                           substr(printf('%08d', ts),5,2)||'-'||
                           substr(printf('%08d', ts),7,2)) AS jd
          FROM ohlcv WHERE tf='D' AND c>0 AND ts>=?
        ),
        seg AS (
          SELECT ticker, ts,
                 jd - LAG(jd) OVER w AS gap_days,
                 c*1.0 / NULLIF(LAG(c) OVER w, 0) AS ratio
          FROM parsed
          WINDOW w AS (PARTITION BY ticker ORDER BY ts)
        )
        SELECT ticker, MAX(ts) FROM seg
        WHERE gap_days IS NULL OR (gap_days>=? AND (ratio>=? OR ratio<=?))
        GROUP BY ticker
        """,
        (int(since_ymd), int(gap_days), float(price_factor), float(lo)),
    ).fetchall()
    return {str(r[0]).upper(): int(r[1]) for r in rows}


def nth_recent_trading_date(n: int, before_ymd: int) -> int | None:
    """The Nth most-recent DISTINCT daily-bar date (YYYYMMDD int) strictly before
    before_ymd — the market trading calendar (distinct ts across all tickers, so a
    single-name gap can't skew it). Powers the Top-Gainers scans' "N trading days back"
    reference date. None when fewer than N sessions exist.

    ⛔⛔ THE QUERY THAT HELD THE BOOT, incident 2026-10-02. With
    `idx_ohlcv_daily_bydate` this is a SEARCH that reads ~N index entries. WITHOUT
    it the only usable index leads with `ticker`, and SQLite's plan is a SCAN of
    the whole `idx_ohlcv_lookup` (every row of every timeframe) plus two temp
    b-trees -- measured 10,017,000 vs 6,000 VM steps on a 2M-row fixture; on the
    31 GB production store it is a full read of the volume. The lifespan reached
    it through the pattern-vision contract line, on the event-loop thread.
    So the full-market query runs ONLY when the by-date index exists; otherwise the
    calendar is the DISTINCT union of a few always-trading index ETFs, read through
    the (ticker, tf, ts DESC) lookup index -- a few thousand rows, never a scan.
    (Four names, not one, so a single-name gap still cannot skew it.)"""
    if daily_bydate_index_ready():
        row = _conn().execute(
            """SELECT ts FROM (
                   SELECT DISTINCT ts FROM ohlcv WHERE tf='D' AND ts<? ORDER BY ts DESC LIMIT ?
               ) ORDER BY ts ASC LIMIT 1""",
            (int(before_ymd), int(n)),
        ).fetchone()
    else:
        marks = ",".join("?" * len(CALENDAR_REFERENCE_TICKERS))
        row = _conn().execute(
            f"""SELECT ts FROM (
                    SELECT DISTINCT ts FROM ohlcv
                    WHERE ticker IN ({marks}) AND tf='D' AND ts<?
                    ORDER BY ts DESC LIMIT ?
                ) ORDER BY ts ASC LIMIT 1""",
            (*CALENDAR_REFERENCE_TICKERS, int(before_ymd), int(n)),
        ).fetchone()
    return int(row[0]) if row and row[0] else None


#: Always-trading names whose daily bars define the session calendar when the
#: by-date index is absent (see `nth_recent_trading_date`).
CALENDAR_REFERENCE_TICKERS = ("SPY", "QQQ", "IWM", "DIA")


def close_n_sessions_back(n: int, before_ymd: int) -> dict:
    """{TICKER: close} of the Nth most-recent COMPLETED daily session strictly BEFORE
    before_ymd (YYYYMMDD int) — the reference close for an "N-day change" measured against
    a live price (matches the frontend's N-day column: N trading days back).

    One window-function pass over daily bars. Tickers with fewer than N completed sessions
    are absent (they can't form an N-day move — e.g. recent IPOs). Powers the Top-Gainers
    scans."""
    rows = _conn().execute(
        """SELECT ticker, c FROM (
               SELECT ticker, c,
                      ROW_NUMBER() OVER (PARTITION BY ticker ORDER BY ts DESC) AS rn
               FROM ohlcv
               WHERE tf='D' AND ts<? AND c>0
           ) WHERE rn=?""",
        (int(before_ymd), int(n)),
    ).fetchall()
    return {str(r[0]).upper(): float(r[1]) for r in rows}


def avg_dollar_volume_bulk(sessions: int, before_ymd: int, floor_ymd: int) -> dict:
    """{TICKER: AVG(close*volume) over its last `sessions` COMPLETED daily bars strictly
    before before_ymd} — the tradability metric for the preset scans. One window-function
    pass, bounded to bars on/after floor_ymd for speed (floor should cover `sessions` days)."""
    rows = _conn().execute(
        """
        WITH recent AS (
          SELECT ticker, c*v AS dv,
                 ROW_NUMBER() OVER (PARTITION BY ticker ORDER BY ts DESC) AS rn
          FROM ohlcv WHERE tf='D' AND ts<? AND ts>=? AND c>0 AND v>0
        )
        SELECT ticker, AVG(dv) FROM recent WHERE rn<=? GROUP BY ticker
        """,
        (int(before_ymd), int(floor_ymd), int(sessions)),
    ).fetchall()
    return {str(r[0]).upper(): float(r[1]) for r in rows if r[1]}


def get_all_tickers() -> list[tuple]:
    """Return all (ticker, tf) pairs that have at least one row stored, ordered by ticker."""
    return _conn().execute(
        "SELECT DISTINCT ticker, tf FROM ohlcv ORDER BY ticker, tf"
    ).fetchall()


def integrity_ok() -> bool:
    """Return True if /data/bars.db passes ``PRAGMA integrity_check``.

    Used at startup to detect "disk image is malformed" corruption before
    any handler tries to write. Returns:
      - True if the file does not exist (init_db will create a fresh DB)
      - True if integrity_check returns "ok"
      - False if integrity_check returns anything else, or if SQLite cannot
        even open the file (which itself indicates structural corruption).

    Opens a one-off connection (not the thread-local cached one) so a
    failed check doesn't poison subsequent normal operation.
    """
    if not os.path.exists(_DB_PATH):
        return True
    try:
        c = sqlite3.connect(_DB_PATH, timeout=10)
        try:
            # PRAGMA quick_check, NOT integrity_check. The full integrity_check
            # cross-verifies every index against its table content — on this 58M-row
            # store that grew to 283 SECONDS at boot (2026-08-19), and it runs in a
            # CPU-heavy background thread that starved the single event loop for ~5
            # min after every deploy (warm charts served at 20-42s during the window).
            # quick_check reads the same b-tree pages and catches the "disk image is
            # malformed" / structural corruption this probe exists to detect (its whole
            # purpose per the docstring), but SKIPS the expensive index-content pass —
            # ~an order of magnitude faster. Deep index/content drift is caught at
            # runtime + by bars_reconciliation, not needed on the boot-safety path.
            row = c.execute("PRAGMA quick_check").fetchone()
            return bool(row and row[0] == "ok")
        finally:
            c.close()
    except sqlite3.DatabaseError as e:
        _logger.error(f"[sqlite] quick_check failed to open bars.db: {e}")
        return False


def integrity_smoke_ok() -> bool:
    """Near-instant structural smoke probe for /data/bars.db — the BOOT-path
    replacement for the full ``PRAGMA quick_check``.

    quick_check reads every b-tree page (~200-280s on this 58M-row store) and,
    even in a background thread, its CPU/IO starved the single-process web pod for
    ~5 min after EVERY deploy (warm charts served at 20-42s during the window).
    This does NOT scan the whole file: it opens the db and exercises the header,
    the schema b-tree, the ohlcv table b-tree (head + tail pages), and the lookup
    index b-tree with a handful of O(1) reads. A "disk image is malformed" from a
    crash mid-write or disk fault trips one of these instantly.

    Coverage trade — deliberate, and the same one quick_check already accepted for
    index/content drift: deep corruption in a COLD interior page this probe never
    touches is left to (1) the runtime malformed-error path (``_is_malformed_error``
    → resync), (2) the deferred periodic full ``integrity_ok`` deep pass, and
    (3) bars_reconciliation. The snapshot web pulls was already integrity-checked
    on the worker before upload (data_sync assert-shippable), so a web-local
    mid-write crash is the realistic corruption this guards, and it lives on the
    hot pages this touches.

    Returns True on a missing file (init_db creates fresh) or when every probe read
    succeeds; False on any DatabaseError (structural corruption).
    """
    if not os.path.exists(_DB_PATH):
        return True
    try:
        c = sqlite3.connect(_DB_PATH, timeout=10)
        try:
            c.execute("PRAGMA schema_version").fetchone()               # db header
            c.execute("SELECT count(*) FROM sqlite_master").fetchone()  # schema b-tree
            # ohlcv table b-tree — head page (LIMIT 1) + tail page.
            # Any ticker: this validates STRUCTURE, not the presence of a symbol.
            c.execute("SELECT ticker,tf,ts,c FROM ohlcv LIMIT 1").fetchone()
            # ⛔ A CLUSTERED (WITHOUT ROWID) store has no rowid: `ORDER BY rowid` raises
            # "no such column: rowid", an OperationalError, i.e. a DatabaseError -- and
            # this probe read a HEALTHY store as corrupt, so web's boot force_resync
            # deleted its freshly adopted 19.7 GB store (2026-11-14). Its tail page is
            # the primary key's last entry.
            if ohlcv_layout(c) == "clustered":
                c.execute("SELECT ts FROM ohlcv ORDER BY ticker DESC, tf DESC, ts DESC "
                          "LIMIT 1").fetchone()
            else:
                c.execute("SELECT ts FROM ohlcv ORDER BY rowid DESC LIMIT 1").fetchone()
            # Lookup index b-tree via the exact hot serve path (idx_ohlcv_lookup).
            c.execute("SELECT ts FROM ohlcv WHERE ticker='AAPL' AND tf='D' "
                      "ORDER BY ts DESC LIMIT 1").fetchone()
            return True
        finally:
            c.close()
    except sqlite3.DatabaseError as e:
        _logger.error(f"[sqlite] integrity smoke probe failed: {e}")
        return False


def _is_malformed_error(exc: BaseException) -> bool:
    """True if the SQLite exception indicates on-disk corruption.

    ``database disk image is malformed`` is the canonical message; we also
    match the lowercase substring as a defense against minor wording
    changes between SQLite versions."""
    msg = str(exc).lower()
    return "malformed" in msg


#: The distinct things that can be wrong with the bars store, named by what an
#: operator must DO about each rather than by what SQLite happened to say.
STORE_OK = "ok"
STORE_EMPTY = "empty"                    # table is there, holds nothing
STORE_SCHEMA_MISSING = "schema-missing"  # self-repairable: init_db() recreates it
STORE_MALFORMED = "malformed"            # needs a snapshot restore and a human
STORE_TRANSIENT = "transient"            # the ~30 s inode swap during force_resync


def classify_fault(exc: BaseException) -> str:
    """Classify a bars-store exception into something actionable.

    ⭐ THIS LIVES HERE, BESIDE THE CONNECTION CODE, ON PURPOSE. It is the
    store's own knowledge, and it now drives TWO callers — the request path's
    self-repair (`api/routers/bars.py`) and the background monitor's alerting
    (`bars_continuous_audit`). A second copy in either of them would be a
    second authority over one value, which is the defect that has cost this
    repo more outages than any other.

    ⛔ `malformed` is checked BEFORE `no such table`: a corrupt image can
    report a missing table as a *symptom*, and treating that as self-repairable
    would run `CREATE TABLE` against damage.
    """
    if _is_malformed_error(exc):
        return STORE_MALFORMED
    text = str(exc).lower()
    if "no such table" in text:
        return STORE_SCHEMA_MISSING
    if "not a database" in text or "corrupt" in text:
        return STORE_MALFORMED
    return STORE_TRANSIENT


def store_health() -> dict:
    """Ask the store, right now, whether it can answer for any bar at all.

    🔴 WRITTEN AFTER 2026-08-10, WHERE NOTHING NOTICED THE STORE WAS GONE.
    `/data/bars.db` lost its `ohlcv` table mid-session and charts were dead for
    a session, and the only thing watching — `bars_continuous_audit` — went
    SILENT rather than red, two different ways (see that module).

    ⭐ IT READS THE ARTIFACT, NOT A PROXY. One `SELECT 1 ... LIMIT 1` against
    the same thread-local handle a request would use, so the answer is what a
    member's chart would get — not a counter, not a streak, not a sample.
    ⛔ Deliberately NOT `COUNT(*)`: on 119M rows that is a table scan, and a
    monitor that is expensive gets its interval raised until it is useless.

    Returns ``{"ok": bool, "kind": <STORE_*>}``. Never raises — a health check
    that can crash its own caller is how the last one stayed quiet.
    """
    try:
        row = _conn().execute("SELECT 1 FROM ohlcv LIMIT 1").fetchone()
    except Exception as e:      # noqa: BLE001
        kind = classify_fault(e)
        return {"ok": False, "kind": kind, "detail": str(e)[:200]}
    if row is None:
        # ⚠️ An intact, EMPTY table is its own fault kind. It cannot be reached
        # by the request path's exception handler (nothing throws — every query
        # just answers "no rows"), so if this function did not name it, it
        # would stay invisible exactly as it did on 8/10.
        return {"ok": False, "kind": STORE_EMPTY, "detail": "ohlcv holds 0 rows"}
    return {"ok": True, "kind": STORE_OK, "detail": ""}


def _drop_local_conn() -> None:
    """Close and forget this thread's cached SQLite connection.

    Called after a malformed-image error so the next ``_conn()`` call (after
    recovery has bumped the epoch) opens a fresh handle to the replaced
    inode instead of reusing the poisoned one."""
    c = getattr(_local, "conn", None)
    if c is not None:
        try:
            c.close()
        except Exception:
            pass
    _local.conn = None


def _trigger_corruption_recovery() -> None:
    """Spawn a one-shot background recovery: pull a fresh snapshot from R2
    and atomically replace bars.db (which also bumps the epoch, refreshing
    every thread's connection on next use).

    No-op if a recovery is already in flight, if one finished within the
    last ``_RECOVERY_COOLDOWN_SECONDS``, or if the recovery is gated off
    via env var (default OFF — see below).

    GATED 2026-05-08: while the worker prewarmer is broken, the R2 snapshot
    is itself stale (last upload from worker frozen at some past point).
    A malformed-image error on the WEB then triggers force_resync, which
    REPLACES the web's local bars.db with R2's stale snapshot — rolling
    back hours of fresh data we already wrote correctly. Symptom: large
    cluster of tickers stuck at the exact same recent timestamp.

    Until the worker is fixed AND R2 sync is switched to per-bar MERGE
    semantics (INSERT OR IGNORE), default this OFF. With the gate off,
    malformed-image errors propagate to put_bars callers which log + retry
    on next request; local data is preserved.

    Set ``R2_RECOVERY_ENABLED=1`` to re-enable when R2 is trustworthy.
    """
    global _recovery_active, _recovery_last_attempt
    if _multiprocess_tier():
        # ⛔ (review of #2962, H1) force_resync DELETES bars.db and its -wal/-shm by name; with several processes
        # on the file that cannot be made safe under live readers, so it is refused (fail closed, data kept).
        _logger.warning("[sqlite] malformed-image detected with several bars-api processes: force_resync "
                        "refused (it deletes the store under live readers); local data kept")
        return
    if os.environ.get("R2_RECOVERY_ENABLED", "0") != "1":
        _logger.warning(
            "[sqlite] malformed-image detected but R2_RECOVERY_ENABLED!=1; "
            "skipping force_resync to preserve local data. Set "
            "R2_RECOVERY_ENABLED=1 to re-enable when R2 snapshot is fresh."
        )
        return
    with _recovery_lock:
        now = time.time()
        if _recovery_active:
            return
        if now - _recovery_last_attempt < _RECOVERY_COOLDOWN_SECONDS:
            return
        _recovery_active = True
        _recovery_last_attempt = now

    def _run() -> None:
        global _recovery_active
        try:
            _logger.error(
                "[sqlite] corruption detected — pulling fresh snapshot from R2"
            )
            try:
                # Late import: data_sync imports bars_sqlite indirectly via
                # bump_db_epoch, so a top-level import here would create a
                # cycle at module-load time. Importing inside the recovery
                # thread is safe because the modules are fully loaded by
                # the time any put_bars call has fired.
                from api.services import data_sync
            except Exception as e:
                _logger.exception(f"[sqlite] cannot import data_sync: {e}")
                return
            try:
                ok = data_sync.force_resync()
            except Exception as e:
                _logger.exception(f"[sqlite] force_resync raised: {e}")
                return
            if ok:
                _logger.info("[sqlite] recovery succeeded — bars.db restored from R2")
            else:
                _logger.error(
                    "[sqlite] recovery FAILED — no usable snapshot available; "
                    "manual intervention required"
                )
        finally:
            with _recovery_lock:
                _recovery_active = False

    threading.Thread(
        target=_cpu_pin.bg(_run), daemon=True, name="sqlite-recovery"
    ).start()


#: 🔴 THE WRITE-PATH INVARIANT, AND IT LIVES HERE BECAUSE HERE IS THE ONLY PLACE
#: EVERY APPLICATION WRITE PASSES. The 2026-08-09 audit found **3,533 daily bars
#: whose open sits outside `[low, high]`** (`GME 2026-08-03 o=20.46 h=20.45`;
#: `MSC 2026-07-10 o=1.89 h=1.76`), 32 with the close outside it, 119 with a NULL
#: close beside 20 M shares of volume, and **ZERO intraday violations**. That
#: asymmetry is the diagnosis: `bar_validation.validate_bar` already encoded
#: every one of these rules, and its callers were the INTRADAY fetch chain, the
#: disk serving cache and two read-only auditors. The daily chain — `_fetch_daily`,
#: `_fetch_daily_yf`, `_delta_daily` — called none of them, and this function
#: validated nothing. The deep-warm path demonstrates it in twelve lines: it
#: writes a payload to SQLite unvalidated, then writes the SAME object through
#: `bars_disk_cache.put`, which validates it and quarantines the bad bars. The
#: chart cache came out clean; the store kept the impossible row.
#:
#: ⛔ IT IS THE GEOMETRY ONLY, NEVER THE PLAUSIBILITY. `possible_bar_reasons`
#: asks whether the bar COULD have happened; `validate_bar`'s wide-bar and
#: prior-close gates are thresholded heuristics, right for a cache boundary and
#: wrong here — they would refuse to store a genuinely violent session.
#:
#: ⛔ AND A REJECTED BAR IS DROPPED, NEVER COERCED. Clamping `o` into `[l, h]`, or
#: widening `h` to admit it, fabricates a print that did not happen — which is
#: the defect class this audit exists to remove, not a repair of it. The
#: `_delta_daily` path refetches the last ten sessions on every touch, so a
#: rejected frontier bar is re-supplied from the provider once the session
#: settles; that is what makes dropping the honest answer rather than the lossy
#: one.
#:
#: ⚠️ THE RETURN VALUE IS NOW THE ACCEPTED COUNT. `alert_bars_freshness` reads it
#: as `if not rows: status = "empty"`, so returning `len(bars)` after rejecting
#: all of them would report success on a batch that stored nothing.
#:
#: Kill switch: `BARS_WRITE_VALIDATION=0` — an escape hatch, not a mode. With it
#: off the store can accept an impossible bar again.
def _writable_bars(ticker: str, tf: str, bars: list[dict]) -> tuple[list[dict], list[tuple]]:
    """Split `bars` into (storable, [(bar, reasons)]). Never raises."""
    if os.environ.get("BARS_WRITE_VALIDATION", "1") == "0":
        return list(bars), []
    try:
        from api.services.bar_validation import possible_bar_reasons
    except Exception:                                    # pragma: no cover
        return list(bars), []
    # 🔴 THE DATE-KEY INVARIANT, AT THE SAME DOOR (2026-11-11): a D row only on an NYSE
    # trading day, a W row only on its ISO-week Friday, an M row only on the 1st. Prod
    # held a SATURDAY daily bar (META et al. 2026-11-07) that drew as an extra candle
    # and was summed into the week. Rule + rationale: `date_bar_keys` module doc.
    key_reason = None
    if tf in ("D", "W", "M"):
        try:
            from api.services import date_bar_keys as _dk
            if tf != "D" or _dk.calendar_applies(ticker):
                key_reason = _dk.key_reason
        except Exception:                                # pragma: no cover
            key_reason = None
    keep, rejected = [], []
    for b in bars:
        try:
            reasons = possible_bar_reasons(b)
            if key_reason is not None:
                why = key_reason(tf, b.get("t"))
                if why:
                    reasons = [*reasons, why]
        except Exception:                                # pragma: no cover
            reasons = []
        if reasons:
            rejected.append((b, reasons))
        else:
            keep.append(b)
    if rejected:
        _logger.warning(
            "[sqlite] put_bars refused %d/%d impossible bars for %s tf=%s; first: t=%r %s",
            len(rejected), len(bars), ticker, tf,
            rejected[0][0].get("t"), rejected[0][1])
    return keep, rejected


#: ⛔ THE STORE'S GRAIN, AT THE SAME DOOR (2026-12-13). Every price a writer hands `put_bars` / `put_bars_many` /
#: `replace_ticker_tf_rows` is stored at `bars_fetch.PRICE_DP` (its `_px`: Python's round, the tape's own sub-dollar
#: grain), every volume in whole shares (`int`, as these doors always kept it). The providers already rounded
#: (`bars_fetch._px` at each boundary) and the live feed since 25a3d5530b; the doors did not, so one writer that
#: forgot was enough: the 12-12/13 sweeps found 57 rows past 4 decimals (0.270001, FFR 0.43615 against the vendor's
#: 0.4361, OTGAW 0.30995 against 0.31), some in the worker's store (the device packs carry them exactly:
#: `ffseed_format.smallest_exact_scale`), some in bars-api's (/api/bars), every comparison rounding them away first,
#: so nothing ever repaired them. A 4-decimal price is unchanged (a double already at the grain rounds to itself);
#: the most a price moves is 0.00005. A re-read that only restates a stored row is still no change (`_restates`):
#: a row stored past the grain before this door stays until `bars_regrain` (BARS_REGRAIN) re-grains it.
_GRAIN_PRICES = ("o", "h", "l", "c")
_GRAIN_PX: list = [None]


def _grain_px(x):
    """One price at the store's grain; what is not a finite number (None, junk, NaN) is returned as it is, for the
    validity gate to judge."""
    if x is None or isinstance(x, bool):
        return x
    try:
        f = float(x)
    except (TypeError, ValueError):
        return x
    if f != f or f in (float("inf"), float("-inf")):
        return x
    px = _GRAIN_PX[0]
    if px is None:
        from api.services.bars_fetch import _px as px           # (bars_fetch imports this module: bound on first use)
        _GRAIN_PX[0] = px
    return px(f)


def off_grain(o, h, l, c, v) -> bool:
    """A row past the store's grain: a price with more than PRICE_DP decimals, or a volume that is not whole shares.
    A missing or non-finite value is not judged (the validity gate's)."""
    for x in (o, h, l, c):
        g = _grain_px(x)
        if g is not x and g != x:
            return True
    try:
        f = float(v)
    except (TypeError, ValueError):
        return False
    return f == f and f not in (float("inf"), float("-inf")) and f != int(f)


def _grained(bars: list[dict]) -> list[dict]:
    """`bars` with every price at the store's grain (`_grain_px`). A bar already at it is passed on as it is."""
    out = []
    for b in bars:
        g = {k: _grain_px(b[k]) for k in _GRAIN_PRICES if k in b}
        out.append({**b, **g} if any(g[k] is not b[k] and g[k] != b[k] for k in g) else b)
    return out


def _row_values(b: dict) -> tuple:
    """(o, h, l, c, v) of a bar the doors have already grained (`_grained`): the values its row is written with."""
    return (b.get("o"), b.get("h"), b.get("l"), b.get("c"), int(b.get("v") or 0))


#: ⛔ AN UNDO LOG RECORDS THE ROW AS STORED, NOT AS ASKED (2026-12-15). Every undo here is compare-and-set: a row is put
#: back only while it still holds EXACTLY the values the repair wrote (`x.o IS u.o2`, `delete_rows_if_unchanged`). Since
#: #5214 the doors store every price at the grain, so a repair that logged its post-image as it handed it to a door
#: (`bars_split_repair`'s 6-decimal rescales, `junction_repair.rederive` over a 5m held past the grain) logged values
#: the store never held: its undo matched nothing, restored nothing and still said "reverted" (`daily_basis_rewrite`'s
#: all-or-nothing rollback left a failed symbol's D rewritten). A writer that logs what it hands a door logs
#: `stored_image(bar)`: the doors' own two steps (`_grained`, then `_row_values`), so the log cannot drift from them. A
#: writer that UPDATEs the row itself logs the very tuple it binds, or reads the row back in the same transaction
#: (`_UNDO_POST_SQL`). Rails: tests/test_undo_at_the_grain.py.
def stored_image(b: dict) -> tuple:
    """(o, h, l, c, v): `b` exactly as `put_bars` / `put_bars_many` / `replace_ticker_tf_rows` store it."""
    return _row_values(_grained([b])[0])


#: 🔴 THE GRID INVARIANT, AT THE SAME DOOR (2026-11-10). An intraday row is keyed on
#: its BUCKET START. Prod held post-market rows stamped at a trade time (SPY 5m
#: 16:35:50 beside 16:35:00), each drawn as an extra candle — the yfinance fallback's
#: separate live row, written add-only beside the Massive grid row. A misaligned row
#: whose bucket has a row in the batch is dropped (that row wins); otherwise it is
#: snapped to the bucket start and written INSERT OR IGNORE (fills an empty bucket,
#: never replaces a stored one). Rule + rationale: `intraday_grid` module doc.
def _grid_rows(ticker: str, tf: str, bars: list[dict], date_tf: bool) -> tuple[list[dict], list[dict]]:
    if date_tf or not bars:
        return bars, []
    try:
        from api.services import intraday_grid
        return intraday_grid.fold_for_write(ticker, tf, bars)
    except Exception as e:                               # pragma: no cover
        _logger.warning("[sqlite] grid fold failed for %s tf=%s (writing as-is): %s", ticker, tf, e)
        return bars, []


#: ⭐ THE PUSH'S PAGES, READ BEFORE ITS LOCK AND IN PARALLEL (2026-12-17).
#: bars-api, derive dry, no bulk contention, write-lock wait 0-1 ms:
#:     `[bars-write-phases] put_bars_many tf=5 rows=1353 total=3486ms ... hist=2961ms insert=379ms bump=13ms commit=133ms`
#:     `[bars-write-phases] put_bars_many tf=5 rows=306  total=1118ms ... hist=949ms  insert=79ms  bump=3ms  commit=89ms`
#: The same call on a local store of the same shape (1,353 tickers x 600 bars, every series sealed): hist=9ms
#: insert=2ms bump=3ms. So the phase is not the SQL's work: `hist` is the FIRST touch of each series' tail page (one PK
#: seek per series in `_series_ends`, one series_meta row each in `_sealed_through_many`), 2-3 ms a series, one after
#: another: storage reads of pages not in the page cache (the volume is 29 GB, bigger than what the container caches,
#: and this connection's own cache is emptied by every other connection's commit). `bump`, which reads only the
#: series_meta pages `hist` just pulled in, took 13 ms for the same 1,353 series: the thread had its CPU; it was the
#: reads. They are the very pages the INSERT then modifies (the new bucket lands in the tail's leaf), so the cost is
#: inherent to the write; what is not inherent is paying it one read at a time, inside the store write lock.
#: So a write of many series first reads the same pages (the series' tail seek and its series_meta row) on
#: PREFETCH_THREADS threads at once, outside the lock: the reads overlap, and the judgement and the write inside the
#: lock meet a warm page cache. Reads only, through `_conn()` (each pool thread's own connection, no transaction left
#: open); what is written and judged is unchanged: the in-lock `_history_keys` re-reads everything it decides by.
#: Never raises; bounded by PREFETCH_TIMEOUT_S (the write goes ahead regardless). Kill switch:
#: BARS_WRITE_PREFETCH_THREADS=0.
PREFETCH_THREADS = int(os.environ.get("BARS_WRITE_PREFETCH_THREADS", "8") or 0)
PREFETCH_MIN_SERIES = int(os.environ.get("BARS_WRITE_PREFETCH_MIN_SERIES", "32") or 32)
PREFETCH_TIMEOUT_S = float(os.environ.get("BARS_WRITE_PREFETCH_TIMEOUT_S", "3.0") or 3.0)
#: ⭐ AND THE PAGES THE INSERT'S SPLIT READS (2026-12-17, after #5326). With the tail and series_meta pages warm, the
#: pushes that still read 20-90 MB inside the lock are the ones that ADD a key to every series (the first push of a
#: 5m bucket, `m1` == `rows`; the 1m write at each minute), never the ones that replace the forming bucket (0.1-1 MB):
#:     `[bars-write-phases] put_bars_many tf=5 rows=3902 prefetch=59ms ... hist=177ms insert=1325ms ... | cpu: ...
#:      insert=94 ... | cpu=302ms runq=47ms off=1199ms read=89280KB`        (14:51:03Z, the 14:50 bucket's first push)
#:     `[bars-write-phases] put_bars_many tf=1 rows=1830 ... insert=747ms ... off=1238ms read=52368KB`   (18:05:03Z)
#: The clustered table is one b-tree of interleaved series, built packed (a sorted copy), so a series' tail leaf is
#: usually full: a new key overflows it and SQLite rebalances it with its SIBLINGS (balance_nonroot reads both: the
#: series' previous leaf, older bars no push reads, and the leaf after it, the next series' oldest bars), and as the
#: cells shift right the tail stays full, so the next key does it again. Neither sibling is a page any reader keeps
#: warm. Measured on a sorted-built copy of the same shape (4,000 series, page-level read trace, 45 rounds of one new
#: 5m key a series): the INSERT read 72,158 pages the tail prefetch never touched; with the reads below, 359.
#: So for a series whose write ADDS a key past its stored tail, the prefetch also walks PREFETCH_NEIGHBOUR_ROWS keys
#: back from the tail and as many past the series (PK range seeks, `_neighbour_sql`): about two leaves on each
#: side, the pages a split rebalances with. A push that only replaces keys reads nothing more. 0 switches it off.
#: ⛔ THE READ PAST THE SERIES STARTS PAST IT (2026-12-21). It was one row-value range,
#: `WHERE (ticker, tf) > (w.t, ?) ORDER BY ticker, tf, ts LIMIT ?`, whose plan line reads `SEARCH ... ((ticker,tf)>(?,?))`.
#: SQLite seeks a row-value range INCLUSIVELY (OP_SeekGE, to the first key of the series being written) and tests the
#: comparison on each row it then steps over, so the statement walked that WHOLE series before the first row it
#: wanted: 6,007 VM steps for a 300-row series, 303,003 for a 30,000-row one, the same 128 rows counted. On bars-api's
#: own store (read-only, SQLite 3.46.1): AAPL 5m, 73,386 rows: ~662,400 steps and 4.5 MB asked for; ZTS 5m, 17,075
#: rows: ~155,400 steps and 1.0 MB; the statement below: ~1,700 steps and 33-49 KB for either. The 12-18
#: rail bounded the steps by a share of the TABLE, with a series 0.17% of it, so it could not see a walk of the series.
#: bars-api, 2026-12-21 23:52Z (per-thread /proc io, a 230-row post-market push): the 8 prefetch threads asked for
#: 11-86 MB each in 8 s (up to 21,034 page reads a thread), the volume's readahead (64 MB windows) made 60-70 MB/s of it,
#: the whole read cap, and the container's file pages (1.8 GB) turned over about every 30 s (137k stolen, 154k
#: refaulted in 10 s): every tail page was cold again by the next minute, for the push and for members' reads alike.
#: In the regular session `prefetch=3000ms` (the timeout) stood on every logged write of >= 1,000 rows (259 of tf=5, 89
#: of tf=1): 6 s of each minute-roll push before either lock, slow pushes p50 6.9-9.7 s an hour and ~70 an hour, against
#: p50 1.1-1.5 s and ~10 an hour on 12-17, the last session before this read shipped (#5337).
#: Now two scalar ranges, each a seek to its own first row: the rest of the ticker (`ticker = ? AND tf > ?`), then the
#: tickers after it (`ticker > ?`), `rows` in all. The same rows are counted (rail: equal to the row-value form on
#: random stores, both layouts) and the work no longer grows with the series (rail: VM steps).
PREFETCH_NEIGHBOUR_ROWS = int(os.environ.get("BARS_WRITE_PREFETCH_NEIGHBOUR_ROWS", "128") or 0)
_prefetch_pool: list = [None]
_prefetch_pool_lock = threading.Lock()
_prefetch_stats = {"writes": 0, "series": 0, "ms_total": 0.0, "ms_max": 0.0, "timeouts": 0, "errors": 0,
                   "neighbour_series": 0, "skipped_lagging": 0}
#: ⭐ A WRITE NEVER WAITS BEHIND A PREFETCH THAT ALREADY RAN OUT OF TIME (2026-12-21). A slice still reading at
#: PREFETCH_TIMEOUT_S goes on reading (a pool thread is not interrupted), and the next write's slices queued behind it:
#: that write waited its own full timeout for reads that had not started, then entered the lock as cold as without
#: them. While any slice of a timed-out prefetch is still running, a write skips the prefetch (`skipped_lagging`)
#: and goes straight to its lock; the first write after they finish prefetches again.
_prefetch_lagging: list = []
_prefetch_tl = threading.local()


def _neighbour_sql(n: int) -> str:
    """For `n` series, the keys a split of each one's tail leaf rebalances with: PREFETCH_NEIGHBOUR_ROWS back from its
    newest key, and as many after the series in primary-key order (the rest of its ticker, then the tickers after it).
    Params: *tickers, tf, rows, tf, rows. Every read is a PK seek that starts at its own first row (block above)."""
    vals = ",".join(f"(?{i + 1})" for i in range(n))
    tf_back, rows_back, tf_past, rows_past = (f"?{n + i}" for i in (1, 2, 3, 4))
    return (f"WITH w(t) AS (VALUES {vals}) SELECT w.t, "
            f"(SELECT count(*) FROM (SELECT 1 FROM ohlcv WHERE ticker=w.t AND tf={tf_back} "
            f"ORDER BY ts DESC LIMIT {rows_back})), "
            "(SELECT count(*) FROM ("
            f"SELECT 1 FROM (SELECT 1 FROM ohlcv WHERE ticker=w.t AND tf>{tf_past} ORDER BY tf, ts LIMIT {rows_past}) "
            f"UNION ALL SELECT 1 FROM (SELECT 1 FROM ohlcv WHERE ticker>w.t ORDER BY ticker, tf, ts LIMIT {rows_past}) "
            f"LIMIT {rows_past})) "
            "FROM w")


def _prefetch_slice(tf: str, tickers: list, newest: dict | None = None) -> int:
    """Read what `_history_keys` reads for `tickers` (each series' newest key, its series_meta row) and, for a series
    whose write adds a key past its stored tail (`newest`: {TICKER: the write's newest key}), the leaves a split of
    its tail reads (block above). Returns rows read: one per series' tail, one per series_meta row, one per series
    whose neighbours were read."""
    c = _conn()
    tails = _series_ends(c, tf, tickers, newest=True)
    n = len(tails)
    for i in range(0, len(tickers), 400):
        chunk = tickers[i:i + 400]
        n += len(c.execute(f"SELECT ticker, sealed_through FROM series_meta WHERE tf=? AND ticker IN "
                           f"({','.join('?' for _ in chunk)})", [tf, *chunk]).fetchall())
    if newest and PREFETCH_NEIGHBOUR_ROWS > 0:
        grows = [t for t in tickers if t in tails and newest.get(t) is not None and int(newest[t]) > tails[t]]
        for i in range(0, len(grows), 400):
            chunk = grows[i:i + 400]
            got = c.execute(_neighbour_sql(len(chunk)),
                            [*chunk, tf, PREFETCH_NEIGHBOUR_ROWS, tf, PREFETCH_NEIGHBOUR_ROWS]).fetchall()
            n += len(got)
            with _prefetch_pool_lock:
                _prefetch_stats["neighbour_series"] += len(got)
    return n


def _prefetch_executor():
    ex = _prefetch_pool[0]
    if ex is None:
        with _prefetch_pool_lock:
            ex = _prefetch_pool[0]
            if ex is None:
                from concurrent.futures import ThreadPoolExecutor
                ex = ThreadPoolExecutor(max_workers=max(1, PREFETCH_THREADS), thread_name_prefix="bars-prefetch",
                                        initializer=_cpu_pin.to_background)
                _prefetch_pool[0] = ex
    return ex


def prefetch_write_pages(tf: str, tickers, newest: dict | None = None) -> float | None:
    """Read the pages a write of `tickers`' `tf` series will touch, PREFETCH_THREADS slices at once, before the caller
    takes the store write lock (blocks above). `newest`: {TICKER: the newest key the write carries for it}; a series
    it adds a key to also gets its split neighbours read. Returns the milliseconds it took, or None when it did not run
    (fewer than PREFETCH_MIN_SERIES series, switched off, in a follower, or an earlier prefetch that ran out of time
    is still reading: `_prefetch_lagging`). Never raises."""
    try:
        tickers = sorted({str(t).upper() for t in tickers})
        if PREFETCH_THREADS <= 0 or len(tickers) < PREFETCH_MIN_SERIES or _roles.is_follower():
            return None
        with _prefetch_pool_lock:
            _prefetch_lagging[:] = [f for f in _prefetch_lagging if not f.done()]
            if _prefetch_lagging:                        # an earlier prefetch ran out of time and is still reading
                _prefetch_stats["skipped_lagging"] += 1
                return None
        t0 = time.perf_counter()
        k = max(1, min(PREFETCH_THREADS, len(tickers) // max(1, PREFETCH_MIN_SERIES // 2)))
        size = -(-len(tickers) // k)
        ex = _prefetch_executor()
        futs = [ex.submit(_prefetch_slice, tf, tickers[i:i + size], *((newest,) if newest else ()))
                for i in range(0, len(tickers), size)]
        from concurrent.futures import wait as _wait
        done, pending = _wait(futs, timeout=PREFETCH_TIMEOUT_S)
        errors = sum(1 for f in done if f.exception() is not None)
        ms = (time.perf_counter() - t0) * 1000.0
        with _prefetch_pool_lock:
            _prefetch_stats["writes"] += 1
            _prefetch_stats["series"] += len(tickers)
            _prefetch_stats["ms_total"] += ms
            _prefetch_stats["ms_max"] = max(_prefetch_stats["ms_max"], ms)
            _prefetch_stats["timeouts"] += int(bool(pending))
            _prefetch_stats["errors"] += errors
            _prefetch_lagging.extend(pending)
        _prefetch_tl.ms = getattr(_prefetch_tl, "ms", 0.0) + ms
        return ms
    except Exception:  # noqa: BLE001 - a prefetch never stops a write
        return None


def prefetch_stats() -> dict:
    with _prefetch_pool_lock:
        return dict(_prefetch_stats)


def prefetch_thread_ms() -> float:
    """Milliseconds THE CALLING THREAD has waited in `prefetch_write_pages` so far (two readings around a span give the
    prefetch inside it: `bars_live_store.ingest`)."""
    return getattr(_prefetch_tl, "ms", 0.0)


def _one_writer_yield(c, tf: str, rows: list) -> list:
    """⭐ THE ONE WRITER'S GATE (docs/charts/one-writer.md slice 3; ONE_WRITER_YIELD, default 0: one env read and
    nothing else). On: `one_writer.gate` drops a replacing write of a CLOSED regular-session row that bars-api INSTALLED
    from the worker (its `one_writer_authority` marker) and keeps it as a proposal for the worker. Never raises: a
    failing gate lets the write through (fail open), as today."""
    if not rows or os.environ.get("ONE_WRITER_YIELD", "0").strip() != "1":
        return rows
    try:
        from api.services import one_writer
        return one_writer.gate(c, tf, rows)
    except Exception:  # noqa: BLE001 - never stop a write over the gate
        return rows


#: rows a `_without_same_many` statement looks up at once (one JSON argument, one PK seek a row)
SAME_MANY_CHUNK = 2000
_SAME_MANY_SQL = ("SELECT b.ticker, b.ts, b.o, b.h, b.l, b.c, b.v FROM json_each(?) AS j CROSS JOIN ohlcv AS b "
                  "ON b.ticker = json_extract(j.value, '$[0]') AND b.tf = ? AND b.ts = json_extract(j.value, '$[1]')")


def _without_same_many(c, tf: str, rows: list) -> list:
    """`rows` (a `put_bars_many` batch, (ticker, tf, ts, o, h, l, c, v)) without those that are the stored row itself
    (`_same_row`; `_without_restatements` says why), read on `c` inside the write's transaction, ONE statement per
    SAME_MANY_CHUNK rows. A (ticker, key) named twice in the batch is always written. Never raises: what cannot be read
    leaves the batch as it is."""
    if not rows:
        return rows
    try:
        held: dict = {}
        for i in range(0, len(rows), SAME_MANY_CHUNK):
            arg = json.dumps([[r[0], int(r[2])] for r in rows[i:i + SAME_MANY_CHUNK]])
            for t, ts, *v in c.execute(_SAME_MANY_SQL, (arg, tf)):
                held[(t, int(ts))] = v
        if not held:
            return rows
        twice = _repeated_keys((r[0], int(r[2])) for r in rows)
        out = [r for r in rows if not ((r[0], int(r[2])) in held and (r[0], int(r[2])) not in twice
                                       and _same_row(held[(r[0], int(r[2]))], r[3:8]))]
        return rows if len(out) == len(rows) else out
    except Exception:  # noqa: BLE001 - the batch goes ahead as asked
        return rows


#: ⭐ A LONG BATCH COMMITS IN SLICES OF WHOLE SERIES (2026-12-22). bars-api 16:46:08-16:46:36Z: the catch-up push after a
#: restart (`bars_live_store._write_rows` -> put_bars_many, ONE transaction for the whole batch) held the store write
#: lock 28.6 s; requests waited ~30 s behind it. Now the batch is cut into groups of whole tickers (a group: at least one
#: ticker, at most about MANY_GROUP_ROWS rows); every group is judged and written exactly as the whole batch was (each
#: judgement reads per ticker: `_one_writer_yield`, `_without_same_many`, `_history_keys`, `bump_series_revs`), and once
#: a transaction has held the lock MANY_SLICE_S it COMMITS after its current group and gives the lock to a waiting
#: writer (`between_write_slices`) before the next group opens the next one. So a series is never split across two
#: transactions (a reader never sees one half-written), every row lands as the one transaction wrote it, and a batch that
#: is fast (every live push of a quiet disk) is still ONE transaction: the slice costs nothing until the hold is long.
#: Kill switch: BARS_WRITE_MANY_SLICE_S=0 (one transaction, as before).
MANY_SLICE_S = float(os.environ.get("BARS_WRITE_MANY_SLICE_S", "0.25") or 0)
MANY_GROUP_ROWS = max(1, int(os.environ.get("BARS_WRITE_MANY_GROUP_ROWS", "500")))
#: The most a writer waits between two slices for a thread already waiting for the lock to take it.
GIVE_WAY_MAX_S = float(os.environ.get("BARS_WRITE_GIVE_WAY_MAX_S", "0.05"))


def between_write_slices() -> float:
    """Between two slices of a long write (the caller does not hold the store write lock): the market-hours rest
    (`rth_write_budget.market_rest`), then the lock given to a thread already waiting for it (`LeaderOnlyLock.give_way`;
    nobody waiting: no wait). Returns the seconds it gave way. Never raises."""
    try:
        _rth.market_rest()
    except Exception:  # noqa: BLE001 - a rest never stops the writer
        pass
    return _WRITE_LOCK.give_way(GIVE_WAY_MAX_S)


def _ticker_groups(rows: list, snapped_rows: list, size: int) -> list:
    """`rows` and `snapped_rows` ((ticker, tf, ts, ...) tuples) as [(rows, snapped_rows)] groups of WHOLE tickers, in
    the batch's own order, each of at least one ticker and closed once it holds `size` rows or more."""
    order: list = []
    by_t: dict = {}
    for r in rows:
        g = by_t.get(r[0])
        if g is None:
            g = by_t[r[0]] = ([], [])
            order.append(r[0])
        g[0].append(r)
    for r in snapped_rows:
        g = by_t.get(r[0])
        if g is None:
            g = by_t[r[0]] = ([], [])
            order.append(r[0])
        g[1].append(r)
    groups: list = []
    cur_r: list = []
    cur_s: list = []
    for t in order:
        gr, gs = by_t[t]
        cur_r.extend(gr)
        cur_s.extend(gs)
        if len(cur_r) + len(cur_s) >= size:
            groups.append((cur_r, cur_s))
            cur_r, cur_s = [], []
    if cur_r or cur_s:
        groups.append((cur_r, cur_s))
    return groups


def _many_group(c, tf: str, rows: list, snapped_rows: list, ph) -> tuple:
    """Judge and write ONE group of `put_bars_many` inside the open transaction on `c`: (rows written, snapped rows
    written, rows that are the stored row itself). The whole batch's own steps, in its own order."""
    rows = _one_writer_yield(c, tf, rows)
    if not rows and not snapped_rows:
        return [], [], 0                                 # the one writer's rows stand
    _n = len(rows)
    rows = _without_same_many(c, tf, rows)
    _same = _n - len(rows)                               # the stored rows themselves: accepted, never rewritten
    ph.mark("same")
    if not rows and not snapped_rows:
        return [], [], _same                             # every row is already stored
    _kinds: dict = {}
    _hist = _min_merge(_history_keys(c, tf, rows, kinds=_kinds),
                       _history_keys(c, tf, snapped_rows, replace=False, kinds=_kinds))
    ph.mark("hist")
    c.executemany(
        "INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
        rows,
    )
    if snapped_rows:
        c.executemany(
            "INSERT OR IGNORE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
            snapped_rows,
        )
    ph.mark("insert")
    bump_series_revs(c, {(r[0], tf) for r in rows} | {(r[0], tf) for r in snapped_rows},
                     history=_hist, changed_from=_hist, change_kind=_kinds)
    ph.mark("bump")
    return rows, snapped_rows, _same


def put_bars_many(tf: str, bars_by_ticker: dict[str, list[dict]], rejected_out: set | None = None) -> int:
    """Upsert many tickers' bars of ONE timeframe, every ticker's rows in ONE transaction.

    The universe live feed (`bars_live_store`) lands ~10k tickers' newest bucket a
    minute; one `put_bars` per ticker would be ~10k transactions, each taking the
    write lock. Same validity gate and the same INSERT OR REPLACE as `put_bars`.
    `t` is the stored integer key (unix seconds intraday, YYYYMMDD for D).
    `rejected_out` (review of #2738): the tickers the validity gate refused a bar of are
    added to it, so the live store's per-ticker proof skips only those.
    A row that is the stored row itself is not written, moves no revision and is handed to no derive hook
    (`_without_same_many`, 2026-12-19); it is counted as accepted, as `put_bars` counts it.
    A batch that holds the lock MANY_SLICE_S commits in slices of whole tickers (the block above)."""
    rows = []
    snapped_rows = []
    for ticker, bars in (bars_by_ticker or {}).items():
        keep, _rejected = _writable_bars(ticker.upper(), tf, _grained(bars))
        if _rejected and rejected_out is not None:
            rejected_out.add(ticker.upper())
        keep, snapped = _grid_rows(ticker.upper(), tf, keep, False)
        for b in keep:
            rows.append((ticker.upper(), tf, int(b.get("t", 0)), *_row_values(b)))
        for b in snapped:
            snapped_rows.append((ticker.upper(), tf, int(b["t"]), *_row_values(b)))
    if not rows and not snapped_rows:
        return 0
    prime_clock()                                        # the clock's one-time seed read, never under the lock
    # the pages the judgement and the write will touch, read in parallel BEFORE the lock (prefetch_write_pages)
    _newest: dict = {}
    for r in (*rows, *snapped_rows):
        if r[2] > _newest.get(r[0], r[2] - 1):
            _newest[r[0]] = r[2]
    _pf_ms = prefetch_write_pages(tf, set(_newest), _newest)
    slice_s = MANY_SLICE_S
    groups = (_ticker_groups(rows, snapped_rows, MANY_GROUP_ROWS) if slice_s > 0 and len(rows) + len(snapped_rows)
              > MANY_GROUP_ROWS else [(rows, snapped_rows)])
    wrote_rows: list = []
    wrote_snapped: list = []
    same = 0
    done = 0                                             # groups committed so far
    try:
        while done < len(groups):
            if done:
                between_write_slices()                   # a writer waiting for the lock takes it before the next slice
            last_lock_err: sqlite3.OperationalError | None = None
            for attempt in range(3):
                c, began = None, False
                try:
                    _rows_n = sum(len(g[0]) + len(g[1]) for g in groups[done:])
                    _ph = WritePhases(f"put_bars_many tf={tf} rows={_rows_n}"
                                      + (f" slice={done}/{len(groups)}" if len(groups) > 1 else "")
                                      + (f" prefetch={_pf_ms:.0f}ms" if _pf_ms is not None and not done else ""))
                    with _WRITE_LOCK:
                        _ph.mark("lock")
                        t_held = time.perf_counter()
                        c = _conn()
                        began = _begin_immediate(c)          # the judgement and the write: one transaction
                        _ph.mark("begin")
                        k, t_rows, t_snapped, t_same = done, [], [], 0
                        while k < len(groups):
                            g_rows, g_snapped, g_same = _many_group(c, tf, groups[k][0], groups[k][1], _ph)
                            t_rows.extend(g_rows)
                            t_snapped.extend(g_snapped)
                            t_same += g_same
                            k += 1
                            # a caller's open transaction (`began` False) is never cut: it is the caller's to commit
                            if began and k < len(groups) and time.perf_counter() - t_held >= slice_s:
                                break
                        if not t_rows and not t_snapped:
                            if began:
                                c.rollback()                 # nothing to write in this slice: release the write lock
                                _rolled_back(c)
                        else:
                            c.commit()
                            _committed(c)
                            _ph.mark("commit")
                    _ph.done()
                    if t_rows or t_snapped:
                        _track({(r[0], tf) for r in t_rows} | {(r[0], tf) for r in t_snapped})
                    wrote_rows.extend(t_rows)
                    wrote_snapped.extend(t_snapped)
                    same += t_same
                    done = k
                    last_lock_err = None
                    break
                except sqlite3.OperationalError as e:
                    if began:
                        _rollback_quietly(c)
                    if "locked" not in str(e).lower():
                        raise
                    last_lock_err = e
                    time.sleep(0.05 * (attempt + 1))
            if last_lock_err is not None:
                raise last_lock_err
    except BaseException:
        # ⛔ (review of #6038, M2) a later slice failed: the slices already COMMITTED still get their derive hook, or
        # their 15m/30m/60m stay stale (a re-push finds the rows stored and hands them to no hook), then the error
        if (wrote_rows or wrote_snapped) and tf in _DERIVE_BASE_TFS:
            try:
                _rederive_above_many(tf, wrote_rows + wrote_snapped)
            except Exception as e:  # noqa: BLE001 - the write's own error is the one raised
                _logger.warning(f"[sqlite] put_bars_many tf={tf}: derive hook after a failed slice: {e}")
        raise
    if (wrote_rows or wrote_snapped) and tf in _DERIVE_BASE_TFS:
        _rederive_above_many(tf, wrote_rows + wrote_snapped)   # put_bars' own hook, for the whole batch at once
    return len(wrote_rows) + len(wrote_snapped) + same


# ── PROVIDER CHECK INSTANT OF A WRITE (bar contract, review #1098 F2) ────────────
# ⛔ Concurrent repairs of one series (the request tail repair, the since= background
# repair, the background gap-fill, the warm loop) each persist what the provider said AT
# THEIR CHECK. One that checked EARLIER but writes LATER would REPLACE final rows with an
# older partial aggregate inside the span a newer check already sealed — and
# complete_through would call that partial final. A write that knows its check instant
# (`checked_at=`, or the thread's `provider_check` context the repair opens) may not
# change rows inside the sealed span when that instant predates the seal's own check.
# Writes with no check instant (corrections: split repair, merges, rebuilds) are not
# filtered — they are what `history_rev` announces.
_check_ctx = threading.local()


class provider_check:
    """`with provider_check(checked_at):` — every `put_bars` on this thread inside the
    block persists a provider answer taken at `checked_at`. `read`: a READ asked for it
    (`bars_fetch._provider_write`), not a repair, which judges its rows itself (`_without_thinner`);
    `through`: how far the provider had published for the market then (None: not known)."""

    def __init__(self, checked_at: float, read: bool = False, through: "float | None" = None):
        self.checked_at, self.read, self.through = float(checked_at), bool(read), through

    def __enter__(self):
        c = _check_ctx
        self._prev = getattr(c, "at", None), getattr(c, "read", None), getattr(c, "through", None)
        _check_ctx.at, _check_ctx.read, _check_ctx.through = self.checked_at, self.read, self.through
        return self

    def __exit__(self, *exc):
        _check_ctx.at, _check_ctx.read, _check_ctx.through = self._prev
        return False


_stale_sealed_drops = {"rows": 0, "writes": 0}


def _sealed_keep(m: dict, tf: str, checked_at: float):
    """The test a key of a write checked at `checked_at` must pass to be written over series meta `m`: outside a seal
    taken by a NEWER check. None: every key passes. The one rule of `_drop_stale_sealed` and `sealed_drops`."""
    sealed, sealed_ck = m.get("sealed_through"), m.get("sealed_checked_at")
    if sealed is None or sealed_ck is None or checked_at >= sealed_ck:
        return None
    try:
        from api.services import bar_contract
        grid = bar_contract.grid_for(tf)

        def keep(ts: int) -> bool:
            b = bar_contract.bucket_bounds(tf, int(ts), grid)
            return b is None or b[1] > sealed
    except Exception:                                    # noqa: BLE001
        return None
    return keep


def sealed_drops(ticker: str, tf: str, keys, checked_at: float) -> list:
    """(2026-12-11, pack_reconcile / settle_share dry) The intraday keys a `put_bars(checked_at=...)` of this series
    would DROP now (`_drop_stale_sealed`), ascending. A dry pass that never writes would otherwise list them as
    changes. READ ONLY."""
    keep = _sealed_keep(series_meta(ticker.upper(), tf), tf, float(checked_at))
    return [] if keep is None else sorted(int(t) for t in keys if not keep(int(t)))


def _drop_stale_sealed(c, ticker: str, tf: str, rows: list, snapped: list, checked_at: float):
    """Rows of a write checked at `checked_at` minus those inside a seal taken by a NEWER
    check (see the block above)."""
    keep = _sealed_keep(series_meta(ticker, tf, _conn_override=c), tf, checked_at)
    if keep is None:
        return rows, snapped
    k_rows = [r for r in rows if keep(r[2])]
    k_snap = [r for r in snapped if keep(r[2])]
    dropped = len(rows) + len(snapped) - len(k_rows) - len(k_snap)
    if dropped:
        _stale_sealed_drops["rows"] += dropped
        _stale_sealed_drops["writes"] += 1
        _logger.info("[sqlite] %s tf=%s: kept %d sealed row(s) from an older check's write",
                     ticker, tf, dropped)
    return k_rows, k_snap


class AddOnlyBar(dict):
    """A bar a writer may ADD to the store but must never let REPLACE a row the store already holds:
    `put_bars` writes it INSERT OR IGNORE even inside a replacing write. It is the plain dict it wraps
    (JSON, `.get`, comparisons), so a reader that is not a writer never notices it.

    ⚰️ 2026-11-21, web's CX: a deep fetch's yfinance graft (bars older than Massive's 2003-09-10 floor)
    written on Yahoo's basis, which is 1.04^4 below the vendor's for CX, REPLACED the 1,001 stored rows
    before the floor. That put a x1.16 cliff at 2003-09-10, an overnight move that never traded. A graft
    whose join cannot be proven (`bars_fetch._yf_join_factor` None) is AddOnlyBar
    (`bars_fetch._merge_daily_bars`). Rails: tests/test_deep_merge_join.py."""
    __slots__ = ()


#: ⭐ PROVENANCE OF UNJOINED ROWS (ruling 2026-11-21). Every write that FILLED dates from an AddOnlyBar
#: (an unjoined source: no proven join factor, or an empty Massive answer) logs the span it filled, so
#: rows on an unproven basis can be found and rebased. A later proven join rebases them on its own: it
#: is a plain, replacing write. Best effort: the log never fails the bar write.
#: ⭐ A ROW IS ONE LOGGED FILL, so its key is a rowid alias (`id INTEGER PRIMARY KEY`): two fills of one series in
#: one millisecond are two rows, never one replacing the other (a natural key of ticker/tf/ts_min/written_at_ms
#: could collide and drop a note). The address book requires every table to say what one row is one of.
_UNJOINED_DDL = ("CREATE TABLE IF NOT EXISTS unjoined_writes (id INTEGER PRIMARY KEY, ticker TEXT NOT NULL, "
                 "tf TEXT NOT NULL, ts_min INTEGER NOT NULL, ts_max INTEGER NOT NULL, rows INTEGER NOT NULL, "
                 "written_at_ms INTEGER NOT NULL, source TEXT NOT NULL)")


def _bar_key(b: dict, date_tf: bool) -> int | None:
    try:
        t = b.get("t")
        return int(str(t).replace("-", "")) if date_tf else int(t)
    except (TypeError, ValueError):
        return None


def _held_keys(ticker: str, tf: str, bars: list, date_tf: bool) -> set:
    """The stored keys among `bars`' key range (one PK range seek), read just before an add-only write."""
    keys = [k for k in (_bar_key(b, date_tf) for b in bars) if k is not None]
    if not keys:
        return set()
    try:
        rows = _conn().execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf=? AND ts BETWEEN ? AND ?",
                               (ticker.upper(), tf, min(keys), max(keys))).fetchall()
    except sqlite3.Error:
        return set(keys)                  # unknown: claim nothing was filled
    return {r[0] for r in rows}


def _note_unjoined(ticker: str, tf: str, bars: list, date_tf: bool, held_before: set) -> None:
    filled = sorted(k for k in {_bar_key(b, date_tf) for b in bars} - set(held_before) if k is not None)
    if not filled:
        return
    try:
        present = _held_keys(ticker, tf, [{"t": k} for k in filled], False)
        filled = [k for k in filled if k in present]   # refused bars (validation, calendar) were not written
        if not filled:
            return
        with _WRITE_LOCK:
            c = _conn()
            c.execute(_UNJOINED_DDL)
            c.execute("INSERT INTO unjoined_writes (ticker, tf, ts_min, ts_max, rows, written_at_ms, source) "
                      "VALUES (?, ?, ?, ?, ?, ?, ?)",
                      (ticker.upper(), tf, filled[0], filled[-1], len(filled), _now_ms(), "unjoined-yfinance"))
            c.commit()
            _committed(c)
    except Exception:  # noqa: BLE001 — provenance never fails the write
        _logger.warning("[sqlite] %s tf=%s: unjoined-provenance log failed", ticker, tf)


def unjoined_writes(ticker: str, tf: str) -> list[dict]:
    """The logged unjoined fills of one series, oldest first."""
    try:
        rows = _conn().execute("SELECT ts_min, ts_max, rows, written_at_ms, source FROM unjoined_writes "
                               "WHERE ticker=? AND tf=? ORDER BY written_at_ms", (ticker.upper(), tf)).fetchall()
    except sqlite3.OperationalError:
        return []
    return [dict(zip(("ts_min", "ts_max", "rows", "written_at_ms", "source"), r)) for r in rows]


# ── A LONGER WICK THAT COMES LATER (2026-12-10) ─────────────────────────────────
# ⛔ The vendor adds late and bad prints to its bars AFTER our evening read, so any re-read of a finished session may
# bring one in, over a bar that never had it or that the spike repair had cleaned. 2026-12-07 11:25 ET came back on the
# 15m of SPY (724.02), META (644.385), CRWD and some 20 more: a 30m / 60m heal stored the vendor's 15m of up to 14 days
# (`bars_fetch._delta_intraday`), while our 5m and 60m stayed clean. Every write comes through `put_bars`, so it is
# judged here, whichever read it is (that heal, the 8-hour refreshes, the full-depth fetches, the packs' pass):
#   * a bar the spike repair changed (it, or a shorter bar inside it) never gets a longer wick again: where the two
#     closes are within 0.5%, the same price; further apart (a reverse split's re-read) the bar is the read's, or it
#     would stay on the old scale among neighbours on the new one;
#   * a bar of an EARLIER ET day never gets one on the very open and close it has, whatever the volume (the vendor
#     check's rule, `bars_vendor_check.wrong`). Never the series' newest bar: that one may have been caught forming.
# Held to it: what a READ stores (inside `provider_check`, as every fetch does). Not a repair that names its own check
# (`checked_at=`: the settle, whose read of a day is the one that counts and whose pass ends with the spike repair; the
# reseal reconcile) or names none. Off: BARS_KEEP_WICKS=0.
_WICK_TFS = ("1", "5", "15", "30", "60")
# ⭐ THE KEPT WICKS ARE RECORDED (2026-12-18): every bar this rule keeps (`drop` below) is recorded in `wick_kept_keys`
# with its ET day, in the write's own transaction (kept even when nothing else is written). WHY: the vendor's later
# aggregates (and its minute files, which the history lake folds) carry the late print this rule kept out (SPY 5m
# 2026-12-14 11:10: a 48-share condition-32 trade at 710.125, executed 10:32, reported 11:12; bars-api 708.71), so a
# lake-first chart painted the print and redrew when bars-api answered. `spike_share` publishes these keys' rows (as
# bars-api stores them) in the day's `spike-repaired/<day>` object beside the spike repair's, and the worker and the
# lake lay them over their copies by the same rule. ONE AUTHORITY: this rule's own decision; nothing re-judges it.
# UNDO: `python -m api.services.spike_share unkeep TICKER [YYYYMMDD]` takes keys out of the record (logged; the next
# object lists them as released, with the rows as stored). Off: BARS_KEEP_WICKS_RECORD=0 (the rule itself still keeps).
KEPT_DDL = ("CREATE TABLE IF NOT EXISTS wick_kept_keys (ticker TEXT NOT NULL, tf TEXT NOT NULL, ts INTEGER NOT NULL, "
            "ymd INTEGER NOT NULL, at REAL NOT NULL, PRIMARY KEY (ticker, tf, ts)) WITHOUT ROWID")
_SAME_PRICE = 0.005
_kept_wicks = {"rows": 0, "writes": 0, "recorded": 0}


def _rescaled(o, c, o0, c0) -> bool:
    """(review of #4653) The read moved the bar's open AND close by one ratio, within `_SAME_PRICE`, and further than
    `_SAME_PRICE`: a scale change (a split's re-read), so the bar is the read's. A close that moved alone (a vendor's
    corrected close, the bad print still in its aggregate) is no scale change: the repaired wick stays."""
    try:
        ro, rc = float(o) / float(o0), float(c) / float(c0)
    except (TypeError, ValueError, ZeroDivisionError):
        return False
    return abs(ro - 1) > _SAME_PRICE and abs(rc - 1) > _SAME_PRICE and abs(ro / rc - 1) <= _SAME_PRICE


def _restates(old, new) -> bool:
    """Is `new` (o, h, l, c, v) the stored row `old` again, told apart only BELOW the store's grain: every price the same
    price (`bars_fetch.same_price`, half a PRICE_DP tick) and the volume the same whole shares? An identical row is not
    a restatement (`_same_row` says it: it is not written either), nor is a row with a missing value."""
    if len(old) < 5 or len(new) < 5 or None in old[:5] or None in new[:5]:
        return False
    from api.services.bars_fetch import same_price
    try:
        if tuple(float(x) for x in old[:5]) == tuple(float(x) for x in new[:5]):
            return False
        if int(float(old[4])) != int(float(new[4])):
            return False
        return all(same_price(a, b) for a, b in zip(old[:4], new[:4]))
    except (TypeError, ValueError):
        return False


def _same_row(old, new) -> bool:
    """Is `new` (o, h, l, c, v) the stored row `old` itself: every field the same number (a missing value the same only
    as a missing value)? Writing it changes nothing (`_without_restatements`, `_without_same_many`)."""
    if len(old) < 5 or len(new) < 5:
        return False
    try:
        return all((a is None) == (b is None) and (a is None or float(a) == float(b)) for a, b in zip(old[:5], new[:5]))
    except (TypeError, ValueError):
        return False


def _repeated_keys(keys) -> set:
    """The keys named more than once in one write: the LAST of them is what the store keeps, so none of them is judged
    against the stored row alone (an earlier one may differ, a later one may put the stored row back)."""
    seen, rep = set(), set()
    for k in keys:
        (rep if k in seen else seen).add(k)
    return rep


def _without_restatements(c, ticker: str, tf: str, rows: list) -> list:
    """`rows` (a replacing write of one series) without those that only RESTATE the stored row (`_restates`) and those
    that are the stored row itself (`_same_row`).

    ⛔ WHY (2026-12-13, the extended-hours sweep): rows stored before the grain held everywhere (the live feed's
    0.270001 before 2026-12-10, a fractional volume 925.276412) were served as they are; the first view of such a
    series kicked a deeper read of the vendor, whose rows come in AT the grain (0.27, 925), and that write replaced
    them, moved `history_rev` and sent every holder a re-read: IRAB-WS, COPR-WS, BWIV-WS and FLYX-WS redrew 1 to 12
    candles 150-600 ms after their first paint, by 0.0001 or less. A row that is the same bar at the grain is not a
    change: the stored row (and its digits) stays, no revision moves. A real change (a tick or more, any whole share)
    is written as before, and so is an upgrade of a row stored coarser than the grain (0.94 -> 0.9427).

    ⛔ WHY THE STORED ROW ITSELF TOO (2026-12-19, the worker's derive hook): the deep re-reads (`_put_bars_bounded_now`
    outside market hours, `_heal_intraday_tail`, `ffseed_onemin._store`) re-put whole windows the store already holds
    row for row. Each identical row was rewritten (INSERT OR REPLACE counts it), moved `rev` and went to the derived-bar
    hook (`_rederive_above`): 100k-470k 15m buckets queued every 5 minutes, the plan throttle busy ~270 s of every 300 s,
    the 200k pending cap full and up to 1.25M buckets dropped a window, every one of them planned over a base that had
    not moved. Writing the stored row again changes no byte a reader sees, so it is not written (as
    `bars_fetch._put_bars_bounded_now` already never wrote a twin in market hours): counted as accepted, no revision
    moves, nothing is planned above it. A key named twice in one write is always written (`_repeated_keys`).
    Never raises: what cannot be read leaves the write as it is."""
    if not rows:
        return rows
    try:
        held = {int(r[0]): r[1:] for r in c.execute(
            "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?",
            (ticker, tf, min(int(r[2]) for r in rows), max(int(r[2]) for r in rows)))}
        if not held:
            return rows
        twice = _repeated_keys(int(r[2]) for r in rows)
        out = [r for r in rows if not (int(r[2]) in held and int(r[2]) not in twice
                                       and (_same_row(held[int(r[2])], r[3:8]) or _restates(held[int(r[2])], r[3:8])))]
        return rows if len(out) == len(rows) else out
    except Exception:  # noqa: BLE001 - the write goes ahead as asked
        return rows


def _record_kept(c, ticker: str, tf: str, keys, at: float) -> int:
    """Record the kept bars' keys (`wick_kept_keys`, the block above) on `c`, in its transaction. The keys recorded."""
    if os.environ.get("BARS_KEEP_WICKS_RECORD", "1") == "0" or not keys:
        return 0
    from api.services import spike_repair
    c.execute(KEPT_DDL)
    c.executemany("INSERT OR REPLACE INTO wick_kept_keys(ticker, tf, ts, ymd, at) VALUES (?, ?, ?, ?, ?)",
                  [(ticker.upper(), str(tf), int(t), spike_repair._et_ymd(t), float(at)) for t in sorted(keys)])
    return len(keys)


def _without_late_wicks(c, ticker: str, tf: str, rows: list, recorded: "list | None" = None) -> list:
    """`rows` (a replacing intraday write of one series) without those that may not be written (see the block above).
    The keys of the bars kept are recorded (`_record_kept`) and appended to `recorded`. Never raises: what cannot be
    read leaves the write as it is."""
    if not rows or os.environ.get("BARS_KEEP_WICKS", "1") == "0":
        return rows
    try:
        held = {int(r[0]): r[1:] for r in c.execute(
            "SELECT ts, o, h, l, c FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?",
            (ticker, tf, min(r[2] for r in rows), max(r[2] for r in rows))) if None not in r}
        longer, near = {}, set()
        for r in rows:
            old = held.get(r[2])
            if old is not None and tuple(r[3:7]) != old and None not in r[3:7]:     # (most of a re-read is identical)
                (o, h, l, cl), (o0, h0, l0, c0) = ([round(float(x), 4) for x in b] for b in (r[3:7], old))
                if h > h0 or l < l0:
                    longer[r[2]] = (o, cl) == (o0, c0)
                    if not _rescaled(o, cl, o0, c0):
                        near.add(r[2])
        if not longer:
            return rows
        from zoneinfo import ZoneInfo
        from api.services import spike_repair
        et, step = ZoneInfo("America/New_York"), int(tf) * 60
        now = datetime.now(et)
        today = int(datetime(now.year, now.month, now.day, tzinfo=et).timestamp())
        newest = c.execute("SELECT MAX(ts) FROM ohlcv WHERE ticker=? AND tf=?", (ticker, tf)).fetchone()[0]
        repaired = [k for src in ("1", "5", "15") if int(src) <= int(tf)
                    for k in spike_repair.repaired_keys(ticker, src, min(longer), max(longer) + step)]
        drop = {t for t, same in longer.items()
                if (same and t < today and t != newest) or (t in near and any(t <= k < t + step for k in repaired))}
        if drop:
            _kept_wicks["rows"] += len(drop)
            _kept_wicks["writes"] += 1
            n = 0
            try:
                n = _record_kept(c, ticker, tf, drop, time.time())
            except Exception as e:                       # noqa: BLE001 - the bar is still kept; only the record is lost
                _logger.warning(f"[sqlite] kept wicks of {ticker} tf={tf} not recorded: {type(e).__name__}")
            if n and recorded is not None:
                recorded.extend((ticker, tf, int(t)) for t in drop)
            _kept_wicks["recorded"] = _kept_wicks.get("recorded", 0) + n
            _logger.info(f"[sqlite] {ticker} tf={tf}: {len(drop)} bar(s) kept as they are: the write only lengthened a wick"
                         + (f" (recorded for the packs and the lake: {sorted(drop)[:5]})" if n else ""))
        return [r for r in rows if r[2] not in drop]
    except Exception as e:                               # noqa: BLE001
        _logger.warning(f"[sqlite] late wicks of {ticker} tf={tf} not judged: {type(e).__name__}")
        return rows


# ── A REQUEST'S ANSWER NEVER TAKES A MINUTE AWAY (2027-01-01) ────────────────────
# ⛔ After a new connection or a restart the vendor is asked for every ticker: by the live tier's repair, and by each chart
# opened before that repair got there. The vendor has a minute 2 to 5 s after its end as a rule, 7 to 42 s at the open, so
# the chart's answer may lack the last one. It lands a moment later. By then the repair may have finished the candle, from
# the stream's own minutes: the shorter answer replaced it, nobody asks for a covered ticker again, and the candle stayed
# short until the night's settle. The same over a candle that a process before this one had written whole.
# THE RULE: a candle on which the answer is not the vendor's last word yet is not replaced by it where it holds LESS volume:
# every trade adds to a candle, so the one with less lacks some. The last word is an answer asked for `bar_contract.SEAL_LAG_S`
# after the candle's end or later, where the vendor had published that far for the market. It counts whatever it holds (a
# correction may take volume away again), and so does any answer FRESH_S after the end, where that is not known. With as much
# volume or more the answer's is written, as before; so is everything on a server without the live tier, which has nothing but
# earlier answers.
# Not a repair (`provider_check` without `read`): it has its own rule (`bars_live_store._backfill_one`). Off: BARS_KEEP_FULLER=0.
FRESH_S = 300


def _last_word_until() -> "float | None":
    """For a request's answer under the rule above: the instant up to which it is the vendor's last word on a candle that had
    ended. None: any other write, or switched off. Asked before the write lock is taken. Never raises. (`at` is None for a
    derivation inside a request: `bars_fetch._no_provider_check`.)"""
    at, through = getattr(_check_ctx, "at", None), getattr(_check_ctx, "through", None)
    if at is None or not getattr(_check_ctx, "read", False) or os.environ.get("BARS_KEEP_FULLER", "1") == "0":
        return None
    try:
        from api.services import bar_contract, bars_live_store
        if not bars_live_store.enabled():
            return None
        latest = at - FRESH_S
        return latest if through is None else max(latest, min(at - bar_contract.SEAL_LAG_S, float(through)))
    except Exception:  # noqa: BLE001 - the write goes ahead as asked
        return None


def _without_thinner(c, ticker: str, tf: str, rows: list, until: float) -> list:
    """`rows` (a request's replacing intraday write of one series) without the candles that ended after `until`
    (`_last_word_until`) and that the store holds with more volume, read on `c` inside the write's transaction: nothing can
    land in between."""
    fresh = {r[2]: r[7] for r in rows if r[2] + int(tf) * 60 > until}
    if not fresh:
        return rows
    stay = {t for t, v in c.execute("SELECT ts, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<=?",
                                    (ticker, tf, min(fresh), max(fresh))) if t in fresh and (v or 0) > fresh[t]}
    if not stay:
        return rows
    _logger.info("[sqlite] %s tf=%s: %d fresh candle(s) kept: a request's answer held less volume (%s)",
                 ticker, tf, len(stay), sorted(stay))
    return [r for r in rows if r[2] not in stay]


#: (BARS_DERIVE_FROM_BASE, 2026-12-14) the timeframes whose write rebuilds the derived buckets above it
_DERIVE_BASE_TFS = ("5", "15")


class RevConflict(Exception):
    """`put_bars(expect_revs=...)`: a series it names was written after the caller read it (its `rev` moved). Nothing
    was written; the caller plans again from the store as it now stands (the derived-bar rule's compare-and-set)."""


def _series_revs(c, ticker: str, tfs) -> dict:
    """{tf: series_meta.rev or None (no row)} of `ticker`'s series `tfs`, read on `c` (inside its transaction)."""
    tfs = [str(tf) for tf in tfs]
    got = {str(tf): rev for tf, rev in c.execute(
        f"SELECT tf, rev FROM series_meta WHERE ticker=? AND tf IN ({','.join('?' * len(tfs))})",
        (ticker.upper(), *tfs)).fetchall()}
    return {tf: got.get(tf) for tf in tfs}


def _rederive_above(ticker: str, tf: str, keys: list) -> None:
    """ONE RULE FOR A DERIVED BAR (`bars_fetch.rederive_above`): after a 5m / 15m write commits, the 15m buckets above
    it are rebuilt from the stored 5m and the 30m / 60m above those from the stored 15m. Off (the default): one
    environment read. Never raises into the write, which stands as written."""
    try:
        from api.services import bars_fetch
        if bars_fetch.derive_mode() != "off":
            bars_fetch.rederive_above(ticker, tf, keys)
    except Exception as e:  # noqa: BLE001
        _logger.warning(f"[sqlite] {ticker} tf={tf}: the derived bars above the write were not rebuilt: {type(e).__name__}")


#: (2026-12-18) the timeframe a provider's write of passes the derived-bar rule before it is written
_RULED_TFS = ("15",)


def _provider_under_rule(ticker: str, bars: list) -> tuple:
    """ONE AUTHORITY OVER A REBUILT 15m (`bars_fetch.provider_rows_under_rule`): a provider's replacing 15m write, as the
    rule would leave each row (rebuilt, or not written where the stored row is already the rule's), so the vendor and the
    rule never take turns at one row. (rows to write, rows not written). Off: one environment read. Never raises."""
    try:
        from api.services import bars_fetch
        if bars_fetch.derive_mode() != "on":
            return bars, 0, set()
        return bars_fetch.provider_rows_under_rule(ticker, bars)
    except Exception as e:  # noqa: BLE001
        _logger.warning(f"[sqlite] {ticker}: a provider's 15m was not judged by the derived-bar rule: {type(e).__name__}")
        return bars, 0, set()


def _rederive_above_many(tf: str, rows: list) -> None:
    """`_rederive_above` for a `put_bars_many` batch (rows (ticker, tf, ts, ...) as written): every ticker's derived
    buckets above its rows, by the same rule, read in ONE statement for the batch (`bars_fetch.rederive_above_many`).
    (2026-12-15) Before, a batch write skipped the hook, so a 15m / 30m / 60m above a 5m the live tier rewrote stayed
    what it was. Off (the default): one environment read. Never raises into the write, which stands as written."""
    try:
        from api.services import bars_fetch
        if bars_fetch.derive_mode() != "off":
            keys: dict = {}
            for r in rows:
                keys.setdefault(r[0], []).append(r[2])
            bars_fetch.rederive_above_many(tf, keys)
    except Exception as e:  # noqa: BLE001
        _logger.warning(f"[sqlite] a batch tf={tf}: the derived bars above it were not rebuilt: {type(e).__name__}")


def put_bars(ticker: str, tf: str, bars: list[dict], date_tf: bool = False,
             on_conflict: str = "replace", checked_at: float | None = None, history_acc: dict | None = None,
             expect_revs: dict | None = None, revs_out: dict | None = None) -> int:
    """Upsert bars.  date_tf=True means bar["t"] is 'YYYY-MM-DD' → YYYYMMDD int.

    ``on_conflict``: "replace" (default — INSERT OR REPLACE, the authoritative
    serve/prewarm write) or "ignore" (INSERT OR IGNORE — ADD-ONLY, keeps any
    existing row on a PK collision). "ignore" is for gap-fillers that must NEVER
    downgrade a fresher local bar (the web-side Bars Pack ingest).
    Returns the number of rows ACCEPTED and written — see ``_writable_bars``: a
    bar that does not describe a possible session is dropped, counted and logged,
    never stored and never coerced into shape.

    On ``OperationalError: database is locked`` retries up to 3 times with
    short backoff (busy_timeout already gives 10s of in-driver waiting; the
    extra retries cover edge cases like ``BEGIN IMMEDIATE`` failing fast).
    On ``DatabaseError: disk image is malformed`` schedules a background
    recovery (snapshot re-pull from R2) and re-raises so the caller's
    exception handler can return an empty result for this single request.

    An ``AddOnlyBar`` in a replacing write is written ADD-ONLY (its own INSERT OR IGNORE
    write): it may fill a date the store lacks, never replace a row the store holds.

    ``history_acc`` (2026-11-30, a write split into slices): this write bumps the series' ``rev`` only and folds what
    its history bump WOULD have been into the dict; the caller makes ONE history bump for all its slices with
    ``bump_history_once``. Per-slice bumps would each move ``history_changed_since``, so a client one fill behind
    would lose its additive claim after the second slice and take a full re-read.

    ``expect_revs`` / ``revs_out`` (2026-12-14, the derived-bar rule's compare-and-set, `bars_fetch._rederive`): the
    write goes ahead only if every series named in ``expect_revs`` ({tf: rev}, this ticker) still has the ``rev`` the
    caller planned from, checked inside the write transaction; otherwise nothing is written and ``RevConflict`` is
    raised. ``revs_out`` receives this series' ``rev`` as the write committed it. Neither given: unchanged.
    """
    if not bars:
        return 0
    if on_conflict != "ignore" and any(isinstance(b, AddOnlyBar) for b in bars):
        plain = [b for b in bars if not isinstance(b, AddOnlyBar)]
        add = [b for b in bars if isinstance(b, AddOnlyBar)]
        n = put_bars(ticker, tf, plain, date_tf, on_conflict, checked_at, history_acc) if plain else 0
        held = _held_keys(ticker, tf, add, date_tf)
        n += put_bars(ticker, tf, add, date_tf, "ignore", checked_at, history_acc)
        _note_unjoined(ticker, tf, add, date_tf, held)
        return n
    ticker = ticker.upper()
    bars, _rejected = _writable_bars(ticker, tf, _grained(bars))
    bars, snapped = _grid_rows(ticker, tf, bars, date_tf)
    if not bars and not snapped:
        return 0
    _ruled, _own = 0, set()                              # rows the rule holds as stored / keys written as its bar
    if (str(tf) in _RULED_TFS and bars and not date_tf and on_conflict != "ignore" and checked_at is None
            and expect_revs is None and getattr(_check_ctx, "at", None) is not None):
        bars, _ruled, _own = _provider_under_rule(ticker, bars)
        if not bars and not snapped:
            return _ruled
    rows = []
    for b in bars:
        t = b.get("t", 0)
        ts = int(str(t).replace("-", "")) if date_tf else int(t)
        rows.append((ticker, tf, ts, *_row_values(b)))
    snapped_rows = [(ticker, tf, int(b["t"]), *_row_values(b)) for b in snapped]

    _verb = "INSERT OR IGNORE" if on_conflict == "ignore" else "INSERT OR REPLACE"
    last_lock_err: sqlite3.OperationalError | None = None
    prime_clock()                                        # the clock's one-time seed read, never under the lock
    _until = _last_word_until() if checked_at is None and tf in _WICK_TFS else None
    for attempt in range(3):
        c, began = None, False
        try:
            with _WRITE_LOCK:
                c = _conn()
                began = _begin_immediate(c)              # the judgements and the write: one transaction
                if expect_revs is not None and _series_revs(c, ticker, expect_revs) != {
                        str(k): v for k, v in expect_revs.items()}:
                    if began:
                        c.rollback()                     # planned from rows that have moved since: write nothing
                        _rolled_back(c)
                    raise RevConflict(f"{ticker} tf={tf}: {sorted(expect_revs)} moved since the plan")
                _ck = checked_at if checked_at is not None else getattr(_check_ctx, "at", None)
                if _ck is not None and not date_tf:
                    rows, snapped_rows = _drop_stale_sealed(c, ticker, tf, rows, snapped_rows, _ck)
                    if not rows and not snapped_rows:
                        if began:
                            c.rollback()                 # nothing to write: release the write lock
                            _rolled_back(c)
                        return 0
                if not date_tf and on_conflict != "ignore" and rows:
                    rows = _one_writer_yield(c, tf, rows)
                    if not rows and not snapped_rows:
                        if began:
                            c.rollback()                 # the one writer's row stands: release the write lock
                            _rolled_back(c)
                        return 0
                _kept = len(rows)
                if _until is not None and rows:
                    rows = _without_thinner(c, ticker, tf, rows, _until)
                _recorded: list = []                     # kept wicks recorded in this transaction (commit them)
                if not date_tf and on_conflict != "ignore" and tf in _WICK_TFS and checked_at is None and _ck is not None:
                    # the derived-bar rule's own bars (`_provider_under_rule`) are not a provider's late print: its
                    # wick is its stored base's, which the rule's guards judged (its hook writes are never held here)
                    rows = (_without_late_wicks(c, ticker, tf, [r for r in rows if r[2] not in _own], _recorded)
                            + [r for r in rows if r[2] in _own]) if _own else _without_late_wicks(c, ticker, tf, rows,
                                                                                               _recorded)
                _kept -= len(rows)
                if on_conflict != "ignore" and rows:
                    _n = len(rows)
                    rows = _without_restatements(c, ticker, tf, rows)
                    if tf in ("W", "M"):                 # a period the split repair corrected stays corrected
                        from api.services import bars_split_repair
                        rows = bars_split_repair.keep_corrected(c, ticker, tf, rows)
                    _kept += _n - len(rows)              # held already (or at the grain): accepted, as a kept wick is
                if not rows and not snapped_rows:
                    if began and _recorded:
                        c.commit()                       # every bar stays; the kept wicks' record is kept
                        _committed(c)
                    elif began:
                        c.rollback()                     # every bar stays as it is: release the write lock
                        _rolled_back(c)
                    return _kept + _ruled
                _kinds = {}
                _hist = _min_merge(_history_keys(c, tf, rows, replace=(on_conflict != "ignore"), kinds=_kinds),
                                   _history_keys(c, tf, snapped_rows, replace=False, kinds=_kinds))
                _changes0 = c.total_changes
                if rows:
                    c.executemany(
                        f"{_verb} INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                        rows,
                    )
                if snapped_rows:
                    # Snapped off-grid rows fill an EMPTY bucket only (intraday_grid doc).
                    c.executemany(
                        "INSERT OR IGNORE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                        snapped_rows,
                    )
                _wrote = c.total_changes != _changes0
                if _wrote:
                    if history_acc is None:
                        bump_series_revs(c, [(ticker, tf)], history=_hist, changed_from=_hist, change_kind=_kinds)
                    else:
                        bump_series_revs(c, [(ticker, tf)])        # rev only: the caller bumps history ONCE
                        _fold_history(history_acc, _hist, _kinds)
                if revs_out is not None:
                    revs_out.update(_series_revs(c, ticker, (tf,)))
                c.commit()
                _committed(c)
            _track(((ticker, tf),))
            if _wrote and not date_tf and tf in _DERIVE_BASE_TFS:
                _rederive_above(ticker, tf, [r[2] for r in rows] + [r[2] for r in snapped_rows])
            return len(rows) + len(snapped_rows) + _kept + _ruled
        except sqlite3.OperationalError as e:
            if began:
                _rollback_quietly(c)
            # OperationalError covers "locked" (contention) and a few non-
            # corruption cases; only retry the locked variant. Other
            # OperationalErrors propagate immediately so callers see them.
            if "locked" not in str(e).lower():
                raise
            last_lock_err = e
            time.sleep(0.05 * (attempt + 1))
            continue
        except sqlite3.DatabaseError as e:
            if began:
                _rollback_quietly(c)
            if _is_malformed_error(e):
                _logger.error(
                    f"[sqlite] put_bars hit malformed image for {ticker} tf={tf}; "
                    f"scheduling recovery"
                )
                _trigger_corruption_recovery()
                _drop_local_conn()
            raise

    if last_lock_err is not None:
        raise last_lock_err
    return 0  # unreachable


def iter_ts_close(ticker: str, tf: str, batch: int = 20_000):
    """Yield ``(ts, c)`` for every stored row of (ticker, tf), oldest first, paged by
    primary-key seeks of ``batch`` rows. O(batch) memory however deep the series is —
    the intraday split detector only needs closes, never a materialised bar list."""
    ticker = ticker.upper()
    last = None
    while True:
        if last is None:
            rows = _conn().execute(
                "SELECT ts, c FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts LIMIT ?",
                (ticker, tf, int(batch))).fetchall()
        else:
            rows = _conn().execute(
                "SELECT ts, c FROM ohlcv WHERE ticker=? AND tf=? AND ts>? ORDER BY ts LIMIT ?",
                (ticker, tf, int(last), int(batch))).fetchall()
        if not rows:
            return
        yield from rows
        last = rows[-1][0]
        if len(rows) < batch:
            return



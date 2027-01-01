"""Dedicated bars-SERVING tier (Path B, 2026-09-02).

⭐ WHY THIS EXISTS. Charts are slow-on-deploy because the WEB (app) pod serves
the live chart data, so every app/partner deploy restarts it and the charts blip
+ cold-start. This entrypoint serves ONLY the chart-data HTTP endpoints
(`/api/bars` + `/api/bars-history`) from a fresh, R2-synced `bars.db`, with NO
warmers, NO market-data socket, and (once its Railway watch paths are narrowed)
its OWN deploy triggers — so app/partner deploys can NEVER restart chart serving.

It runs the SAME shared serve core as the web pod — `api.routers.bars.serve_bars`
and `serve_bars_history` — so the two can never diverge. Selected by the
railway.json dispatcher when `BARS_API_ENABLED=1`.

⛔ Does NOT run the prewarmer, R2 uploader, Massive WS, or reconciliation/audit.
⭐ It DOES run the cash-index warm loop (`index_bars.start_index_warm`, 7 symbols, date
   series + the 5m one today's daily bar is built from): the index store is per volume,
   and members read this pod's (2026-11-17).
⛔ NEVER opens a Massive WS (~1 conn/key — a second kicks web's live feed offline).
⛔ Only READS + newer-wins MERGES the local db. NEVER force_resync / replace-pull.

── The boot install (2026-09-02, hard-won) ─────────────────────────────────────
On a fresh pod the local bars.db is INSTALLED from R2 via `download_snapshot`
(streams the tarball to disk in 8MB chunks — data_sync.py:599). Two traps this
survived:
  1. init_db() before the pull created an EMPTY db → the slow row-by-row merge
     (loads whole snapshot into RAM). Fixed: install first, init_db after.
  2. The install ran in a lifespan THREAD → its GIL-heavy extract starved
     /api/health → Railway silently restart-looped it (even with 32GB/50GB).
     Fixed: run the install SYNCHRONOUSLY in main() BEFORE uvicorn, so it's
     covered by the 600s startup-healthcheck grace and there is no live health
     to starve. Also extract onto the 50GB VOLUME (TMPDIR), not the small
     ephemeral /tmp.
"""
import asyncio
import os
import logging
import threading
import time
from contextlib import asynccontextmanager

import uvicorn
from fastapi import Body, Depends, FastAPI, Query, Request

# ⛔ SECURITY (2026-11-10): redact credential query params (Massive `apiKey=`) on
# EVERY log record of this pod -- httpx logs each request URL at INFO and an
# HTTPStatusError's text carries the full URL. api/main.py does this for web; this
# entrypoint never imports api.main, so it must install it itself.
from api.services.log_redaction import install as _install_log_redaction
_install_log_redaction()

_log = logging.getLogger("uvicorn.error")
_DATA_DIR = os.environ.get("DATA_DIR", "/data")


def _rss_mb():
    try:
        import resource
        return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1)
    except Exception:
        return None


def _distinct_tickers_at_least(conn, n: int) -> int:
    """How many distinct tickers `ohlcv` holds, counting up to `n`: one primary-key seek per ticker
    (`ticker > ? ORDER BY ticker LIMIT 1`, the walk intraday_grid uses), so ~n index descents.

    ⚡ It replaced `SELECT COUNT(*) FROM (SELECT ticker FROM ohlcv GROUP BY ticker LIMIT 3000)`
    (2026-11-19): GROUP BY reads EVERY row of the first 3,000 tickers, which on bars-api's cold
    20 GB store took 70-82 s of full-store IO at every boot, while members' bar reads on that pod ran
    p90 350-810 ms (Railway HTTP logs after the 23:02Z boot, against 10-30 ms settled)."""
    cur, k = "", 0
    while k < n:
        row = conn.execute("SELECT ticker FROM ohlcv WHERE ticker > ? ORDER BY ticker LIMIT 1", (cur,)).fetchone()
        if not row:
            break
        cur, k = row[0], k + 1
    return k


def _ensure_local_db_installed() -> None:
    """SYNCHRONOUS boot install — CALLED FROM main() BEFORE uvicorn.

    A real R2 install holds thousands of distinct tickers; a db contaminated only
    by a few on-demand cold-fetches holds <100 (but easily >1000 bar ROWS — which
    a row-count check wrongly reads as populated). So gate on DISTINCT TICKERS.
    Remove a sparse/missing db so `download_snapshot` does a FAST streamed full
    install (not a RAM-heavy merge into an empty db). Step-logged so any failure
    is pinpointed. Never raises (serving cold-fetches until the periodic pull lands).
    """
    from api.services import data_sync
    import sqlite3
    import shutil
    p = os.path.join(_DATA_DIR, "bars.db")
    # ⭐ Clear stale temp from interrupted prior installs FIRST. A redeploy mid-download
    # leaves download_snapshot's tmpdir uncleaned; across many deploys these accumulated
    # in /data/tmp and filled the 50GB volume → "[Errno 28] No space left on device".
    # Start each boot with a clean temp dir so a clean install fits. Never touches bars.db.
    try:
        du = shutil.disk_usage(_DATA_DIR)
        _log.info("[bars-api] volume %s: %.1fGB used / %.1fGB total (%.1fGB free) BEFORE cleanup",
                  _DATA_DIR, (du.used) / 1e9, du.total / 1e9, du.free / 1e9)
        # Log the biggest offenders on /data so we KNOW what filled it (not guess).
        for name in sorted(os.listdir(_DATA_DIR)):
            fp = os.path.join(_DATA_DIR, name)
            try:
                if os.path.isfile(fp):
                    sz = os.path.getsize(fp)
                else:
                    sz = sum(os.path.getsize(os.path.join(r, f))
                             for r, _, fs in os.walk(fp) for f in fs
                             if os.path.exists(os.path.join(r, f)))
                if sz > 50e6:
                    _log.info("[bars-api]   /data/%s = %.2fGB", name, sz / 1e9)
            except Exception:  # noqa: BLE001
                pass
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] disk-usage probe failed (non-fatal): %s", e)
    try:
        _tmp = os.path.join(_DATA_DIR, "tmp")
        if os.path.isdir(_tmp):
            shutil.rmtree(_tmp, ignore_errors=True)
        os.makedirs(_tmp, exist_ok=True)
        _log.info("[bars-api] cleared stale temp dir %s before install", _tmp)
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] temp cleanup failed (non-fatal): %s", e)
    try:
        # Clustered-layout adoption (BARS_ADOPT_CLUSTERED=1, one-shot): swaps in a verified
        # clustered snapshot carrying this pod's own newer rows; else the store is kept.
        data_sync.adopt_clustered_store(_DATA_DIR)
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] adopt-clustered check failed (non-fatal): %s", e)
    try:
        populated = False
        if os.path.exists(p):
            c = sqlite3.connect(p, timeout=5)
            try:
                t0 = time.monotonic()
                n = _distinct_tickers_at_least(c, 2000)
                populated = n >= 2000
                _log.info("[bars-api] local bars.db >=%d distinct tickers (populated=%s, %.1fs)",
                          n, populated, time.monotonic() - t0)
            except Exception:
                populated = False
            finally:
                c.close()
        if populated and os.environ.get("FORCE_BOOT_R2_PULL") != "1":
            _log.info("[bars-api] boot install skipped — local bars.db already populated")
            return
        if os.path.exists(p) and not populated:
            # ⛔ (review of #2962, L1) followers may already be reading: remove the files under the swap barrier
            # (no follower read in flight, none starts; refused -> keep the sparse store and install over it).
            from api.services import bars_api_roles as _roles
            try:
                with _roles.store_swap_barrier(reason="sparse store removed"):
                    for f in (p, p + "-wal", p + "-shm"):
                        try:
                            os.remove(f)
                        except FileNotFoundError:
                            pass
                        except Exception as e:  # noqa: BLE001
                            _log.warning("[bars-api] could not remove %s: %s", f, e)
                _log.info("[bars-api] removed sparse local bars.db → R2 full install")
            except _roles.SwapBarrierBusy as e:
                _log.error("[bars-api] sparse bars.db NOT removed (%s); the install replaces it", e)
        latest = data_sync.get_latest_snapshot_ts()
        if not latest:
            _log.warning("[bars-api] no R2 snapshot available yet — will cold-fetch "
                         "until the periodic pull lands one")
            return
        _log.info("[bars-api] STEP install: download+extract snapshot %s onto %s …",
                  latest, os.environ.get("TMPDIR", "/tmp"))
        t0 = time.time()
        ok = data_sync.download_snapshot(latest)
        _log.info("[bars-api] STEP install: download_snapshot returned %s in %.1fs",
                  ok, time.time() - t0)
        try:
            from api.services import bars_sqlite
            bars_sqlite.init_db()
            _log.info("[bars-api] STEP install: init_db done — boot install COMPLETE")
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-api] post-install init_db failed (non-fatal): %s", e)
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] boot install FAILED (non-fatal, cold cache): %s", e)


def _wait_out_the_open(sleep=time.sleep) -> float:
    """⛔ The pull's merge never runs at the open (data_sync.open_hold_s, its WHY: the 09:25-09:30 ET merge of 2026-12-14
    held the write lock 125 s and the open's live pushes took 2.6-5.5 s). Sleeps out the hold; returns how long."""
    from api.services import data_sync
    try:
        hold = data_sync.open_hold_s()
    except Exception:  # noqa: BLE001 - never stops the pull
        return 0.0
    if hold > 0:
        _log.info("[bars-api] periodic pull held %.0f s: the open (09:00-09:35 ET) is the members'", hold)
        sleep(hold)
    return hold


def _start_periodic_pull() -> None:
    """Periodic R2 newer-wins pull (same as the web pod). Runs post-startup in a
    daemon thread; applies small deltas onto the already-installed db (low GIL)."""
    from api.services import data_sync

    def _loop():
        legacy = os.environ.get("R2_PERIODIC_PULL_LEGACY_REPLACE") == "1"
        while True:
            time.sleep(data_sync.SNAPSHOT_INTERVAL_SECONDS)
            _wait_out_the_open()
            try:
                # One-shot clustered adoption, retried here in a later quiet window
                # if the boot attempt fell outside one (no-op once done / when off).
                data_sync.adopt_clustered_store(_DATA_DIR)
            except Exception as e:  # noqa: BLE001
                _log.warning("[bars-api] adopt-clustered retry failed (non-fatal): %s", e)
            try:
                if data_sync.DELTA_ENABLED:
                    data_sync.sync_with_deltas()
                elif legacy:
                    data_sync.sync_if_newer()
                else:
                    data_sync.sync_if_newer_merge()   # newer-wins; never wipes
            except Exception as e:  # noqa: BLE001
                _log.warning("[bars-api] periodic pull error (non-fatal): %s", e)

    from api.services import bars_cpu_pin
    bars_cpu_pin.background_thread(_loop, "bars-api-s3-pull").start()
    _log.info("[bars-api] periodic R2 puller started (%s-min cadence)",
              data_sync.SNAPSHOT_INTERVAL_SECONDS // 60)


def _start_hotset_push() -> None:
    """Publish THIS tier's recorded hot-set to R2 so the worker prewarmer keeps
    prioritising what users view. Gated BARS_API_PUSH_HOTSET (default OFF) — flips
    ON at cutover when the web pod's own hot-set push flips OFF."""
    from api.services import data_sync
    from api.services.bars_fetch import get_hot_intraday_tickers

    def _loop():
        while True:
            time.sleep(120)
            try:
                hs = get_hot_intraday_tickers(500)
                if hs:
                    data_sync.put_hotset(hs)
            except Exception as e:  # noqa: BLE001
                _log.warning("[bars-api] hotset push error (non-fatal): %s", e)

    from api.services import bars_cpu_pin
    bars_cpu_pin.background_thread(_loop, "bars-api-hotset-push").start()
    _log.info("[bars-api] hot-set push loop started")


def _tune_interpreter() -> None:
    """⚡ The GIL switch interval, as on web (`api/services/gil_tuning.py`, 0.5 ms). Every bar read
    here is a row-by-row sqlite read, one GIL hand-off per row, and each hand-off waited up to 5 ms
    behind any busy thread: this process runs seven (install, off-grid sweep, pull, checkpointer,
    pack ingest, live store, index warm). Web was tuned on 2026-11-12; this tier never was, and it
    answers the cold first opens (the 2026-11-17 audit's slow-first-open gap: FROG 1.5 s cold)."""
    try:
        from api.services import gil_tuning
        g = gil_tuning.apply()
        _log.info("[bars-api] thread switch interval %.2f ms (was %.2f ms; %s=%r; %s)", g["ms"], g["was_ms"],
                  gil_tuning.ENV, g["raw"], "applied" if g["applied"] else "REFUSED, left as it was")
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] thread switch interval tuning failed (non-fatal): %s", e)


def _own_turn(ts: float | None = None) -> bool:
    """No US session trades, and these two minutes are this process's own. The processes start together and so would look
    through everything in the same seconds; that stops each of them (the leader for more than a second)."""
    from api.services import bars_api_roles, gc_watch
    ts = time.time() if ts is None else ts
    n = max(1, bars_api_roles.workers())
    return int(ts // 120) % n == os.getpid() % n and gc_watch.session_over(ts)


def _watch_collections(role: str) -> None:
    """⛔ (2026-12-30) PYTHON'S OWN FULL COLLECTIONS STOPPED THE LEADER FOR MORE THAN A SECOND AT A TIME (gc_watch; the website
    had the same until 12-23, the live-price servers until 12-29). It holds 2.5 GB of live rows and coverage, and nobody is
    served while they are walked: not the web pod's pushes (the newest candles of every chart), not a request a follower hands
    over, not a member whose connection landed here. From outside, 08:49-08:53Z that day, before the pre-market: 2 of the
    leader's 26 answers on the health page took 1,170 and 1,510 ms, none of the followers' 2,074 more than 240. Now a pass runs
    every two minutes over what is new, and all of it is looked through only while no US session trades, one process after
    the other (`_own_turn`), or after 3 GB more in use (a follower: 1 GB; they share the container's 32). The numbers
    are on the health page (`gc`). Off: GC_RELIEF=0."""
    try:
        from api.services import gc_watch
        gc_watch.let_grow(1000 if role == "follower" else 3000)
        gc_watch.start(deep_ok=_own_turn)
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] the collections are Python's own (non-fatal): %s", e)


#: files and sockets one process may hold open, where the container allows that many (`_raise_file_limit`)
_FILE_LIMIT = 65_536
#: a line from every process about the ones it holds, this often (`_say_open_files`)
_FILES_EVERY_S = 600.0


def _raise_file_limit() -> None:
    """(2026-12-30) A process starts with a limit on the files and sockets it may hold open, 1,024 on many systems, and may
    raise it up to the container's own. One that reaches it takes no connection and opens no store. Over the New Year's weekend
    these run 64 hours without a restart for the first time, so something small left open an hour could get there. Never lowered.
    Off: BARS_API_RAISE_FILE_LIMIT=0."""
    if os.environ.get("BARS_API_RAISE_FILE_LIMIT", "1").strip() == "0":
        return
    try:
        import resource                      # (a workstation has none)
        soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        want = _FILE_LIMIT if hard == resource.RLIM_INFINITY else min(hard, _FILE_LIMIT)
        if soft != resource.RLIM_INFINITY and soft < want:
            resource.setrlimit(resource.RLIMIT_NOFILE, (want, hard))
            _log.info("[bars-api] this process may hold %d files and sockets open (it was %d)", want, soft)
    except ImportError:
        pass
    except Exception as e:  # noqa: BLE001 - whatever the system says, the server starts
        _log.warning("[bars-api] the limit of open files stays as it was (non-fatal): %s", e)


def _open_files() -> tuple[int, int] | None:
    """(files and sockets this process holds open, how many it may); None where the system does not say."""
    try:
        import resource
        return len(os.listdir("/proc/self/fd")) - 1, resource.getrlimit(resource.RLIMIT_NOFILE)[0]      # (less the listing's own)
    except (ImportError, OSError):
        return None


async def _say_open_files() -> None:
    """How many files and sockets this process holds open: at its start and every ten minutes, a warning when it is more than half
    of what it may. One listing on the event loop; no thread."""
    from api.services import bars_api_roles
    while True:
        try:
            got = _open_files()
            if got:
                held, may = got
                (_log.warning if held * 2 > may else _log.info)(
                    "[bars-api] %s pid=%d holds %d files and sockets open, of %d%s", bars_api_roles.role(), os.getpid(), held, may,
                    ": MORE THAN HALF" if held * 2 > may else "")
        except Exception as e:  # noqa: BLE001 - a line lost, never the task
            _log.warning("[bars-api] open files not counted (non-fatal): %s", e)
        await asyncio.sleep(_FILES_EVERY_S)


@asynccontextmanager
async def _lifespan(app: FastAPI):
    _tune_interpreter()          # first: before any of the threads below exists
    _raise_file_limit()
    files = asyncio.create_task(_say_open_files())      # (kept here: the loop itself holds a task only weakly)
    # ⭐ The SERVING threads on one CPU of their own (api/services/bars_cpu_pin.py, armed by BARS_API_PIN_CPUS_ENABLED=1): the
    # bench measured a multi-core GIL convoy (66 -> 27 req/s from 1 to 16 concurrent on 32 cores; 59 -> 107 pinned).
    # This thread (the event loop; the anyio workers it creates inherit it) is pinned here; every background thread
    # started below runs on the OTHER CPUs (`background_spawning`), so the C work in the jobs stays parallel.
    from api.services import bars_cpu_pin
    bars_cpu_pin.claim_serving(_DATA_DIR)
    # The vendor's trade-condition rules (fix 4, 2026-11-30): this service classifies prints (halfday_gap, spike_repair)
    # and never loaded the live table; one background GET per process, the recorded table until it lands.
    from api.services import trade_conditions as _tc
    _tc.start_background_load()
    # ⭐ SEVERAL PROCESSES (BARS_API_WORKERS > 1, capacity-500): one LEADER runs everything below, exactly as the
    # single process did; every other process is a FOLLOWER that only serves reads (api/services/bars_api_roles.py
    # says why each piece must stay single). Unset / 1 = "solo": the same work, in the same order, as before.
    from api.services import bars_api_roles
    role = bars_api_roles.elect()
    bars_cpu_pin.settle_role(role)          # a follower: process-level (every thread on its CPU); leader/solo: thread-level
    _log.info("[bars-api] %s: BARS_READ_OWN_TAIL=%d (a 15m/30m/60m read sees the tail it derived itself), "
              "BARS_OWN_TAIL_CHECK=%d (that tail is compared with the store behind the answer)", role, _READ_OWN_TAIL,
              bars_api_roles.OWN_TAIL_CHECK)
    if role == "follower":
        with bars_cpu_pin.background_spawning():
            _watch_collections(role)
            bars_api_roles.start_follower_services(_promoted_background_work)
            from api.services import bars_boot_warm
            # Step 1 only (its own memory cache): the page-cache pre-read is the leader's, and the page cache is shared.
            bars_boot_warm.start(None, pre_read=False)
        _log.info("[bars-api] serving tier UP (follower) - /api/bars + /api/bars-history")
        yield
        files.cancel()
        return
    with bars_cpu_pin.background_spawning():
        _watch_collections(role)
        _start_background_work()
    bars_api_roles.start_leader_services()      # a no-op in the single process; its hand-off port SERVES (this CPU)
    yield
    files.cancel()


def _promoted_background_work() -> None:
    """A follower PROMOTED to leader (its leader died): its pin turns thread-level before the leader's background work
    starts, so the heavy jobs run on the background set, not on its serving CPU."""
    from api.services import bars_cpu_pin
    bars_cpu_pin.settle_role("leader")
    bars_cpu_pin.to_background()             # this (the promote-watch) thread starts them: they inherit its set
    _watch_collections("leader")             # (already running: only what it may hold is the leader's now)
    _start_background_work()


def _cpu_pin():
    from api.services import bars_cpu_pin
    return bars_cpu_pin.report()


def _start_background_work() -> None:
    """Everything the single process starts after the interpreter tuning (the leader's work)."""
    try:   # one boot line: can THIS process's environment import numpy/pandas/curl_cffi/yfinance (child process)
        from api.services import native_import_check
        native_import_check.start_once("bars-api")
    except Exception as e:  # noqa: BLE001
        _log.warning(f"native import check did not start (non-fatal): {e}")
    # ⭐ Install the DB in a BACKGROUND THREAD (uvicorn has already bound the port,
    # so Railway's readiness check is satisfied — running the install BEFORE uvicorn
    # made the port bind too late and Railway restart-looped the container at ~40s).
    # The extract goes to the 50GB volume (TMPDIR set in main), not ephemeral /tmp.
    # Serving cold-fetches until this completes; then it serves from the R2-installed db.
    from api.services import bars_cpu_pin
    _install = bars_cpu_pin.background_thread(_ensure_local_db_installed, "bars-api-boot-install")
    _install.start()
    # ⭐ Boot warm-up (api/services/bars_boot_warm.py), in the BACKGROUND from process start: the hottest tickers x
    # D/5 first, so the first member requests after a restart meet a warm cache. Bounded (install wait <= 60 s,
    # reads <= 45 s). It never gates /api/health (that would hard-down a volume service on every deploy).
    from api.services import bars_boot_warm
    bars_boot_warm.start(_install)
    bars_boot_warm.start_hotset_persist()
    # ⭐ The intraday page warm (5m/15m at the depths members' charts read): once after the boot warm, then 08:00 ET on
    # every trading day. Leader only: the page cache it fills is the volume's, shared by every process.
    bars_boot_warm.start_page_warm_loop()
    # ⭐ The per-write contract stamp (api/services/contract_stamp.py): the leader's work only (the writers run here),
    # OFF unless CONTRACT_STAMP_ENABLED=1, after the install so its first full describes the installed store.
    def _stamp_after_install():
        _install.join()
        try:
            from api.services import contract_stamp
            contract_stamp.start()
        except Exception as e:  # noqa: BLE001 - the stamp never stops the tier
            _log.warning(f"contract stamp did not start (non-fatal): {e}")
    bars_cpu_pin.background_thread(_stamp_after_install, "bars-api-contract-stamp").start()

    def _clock_after_install():
        # ⭐ The store clock's one-time seed (two scans of series_meta) read HERE, once the install is done (the seed
        # must read the installed store), not inside the first writer's hold of the store write lock (2026-12-17: the
        # first push after a restart held it 5,451 ms, `bump=2513ms`). bars_sqlite.prime_clock.
        _install.join()
        try:
            from api.services import bars_sqlite
            bars_sqlite.prime_clock()
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-api] store clock prime failed (the first write primes it): %s", e)

    bars_cpu_pin.background_thread(_clock_after_install, "bars-api-clock-prime").start()

    def _offgrid_sweep_after_install():
        # Off-grid intraday rows (intraday_grid): repair the installed store once the
        # install is done. Background, paced, idempotent; reads are guarded meanwhile.
        _install.join()
        try:
            from api.services import intraday_grid
            intraday_grid.sweep_async()
        except Exception as e:  # noqa: BLE001
            _log.warning("[bars-api] off-grid sweep did not start (non-fatal): %s", e)

    bars_cpu_pin.background_thread(_offgrid_sweep_after_install, "bars-api-offgrid-sweep-wait").start()
    _start_periodic_pull()
    try:
        # Web's coins board and list of pairs, copied while web is up, so coins keep their prices through its restarts.
        from api.services import crypto_standin
        crypto_standin.start()
    except Exception as e:  # noqa: BLE001
        _log.warning(f"coin stand-in did not start (non-fatal): {e}")
    try:
        # The market's split list on this pod's disk, so a chart's first answer already knows its ticker's splits.
        from api.services import split_known
        split_known.start()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] the split list did not start (non-fatal): %s", e)
    try:
        # The daily split repair's nightly sweep on THIS store (OFF unless BARS_SPLIT_REPAIR_NIGHTLY=1).
        from api.services import split_repair_sweep
        split_repair_sweep.start_nightly_loop()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] split repair nightly did not start (non-fatal): %s", e)
    try:
        # Every split the vendor lists, applied to THIS store and alerted when it cannot be (OFF unless BARS_SPLIT_AUTO).
        from api.services import split_auto
        split_auto.start()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] the split check did not start (non-fatal): %s", e)
    try:
        # Where a short intraday series starts, asked of the vendor in quiet hours (OFF unless BARS_FIRST_ROW_PROOF).
        from api.services import first_row_proof
        first_row_proof.start()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] the first-row proof did not start (non-fatal): %s", e)
    try:
        # Sessions a stored daily lacks, found and filled at night on THIS store (dry unless BARS_DAILY_HOLES=1).
        from api.services import bars_daily_holes
        bars_daily_holes.start("bars-api")
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] the daily hole repair did not start (non-fatal): %s", e)
    try:
        # The W / M rows members are served, published nightly for the seed builder (wm_served; FFSEED_WM=0 = off).
        from api.services import wm_served
        wm_served.start_nightly_loop()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] W/M served rows did not start (non-fatal): %s", e)
    try:
        # W / M rebuilt from the store's own daily, nightly (DARK: not started unless BARS_WM_FROM_D or BARS_WM_CUT is set).
        from api.services import wm_from_daily
        wm_from_daily.start_nightly_loop(serves=True)
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] W/M from the daily did not start (non-fatal): %s", e)
    try:
        from api.services import bars_wal_checkpointer
        bars_wal_checkpointer.start_bars_wal_checkpointer()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] WAL checkpointer start failed: %s", e)
    try:
        if os.environ.get("BARSPACK_WEB_INGEST_ENABLED") == "1":
            from api.services import barspack_web_ingest as _bpwi
            _bpwi.start_web_ingest()
            _log.info("[bars-api] barspack web-ingest started")
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] barspack ingest start failed (non-fatal): %s", e)
    if os.environ.get("BARS_API_PUSH_HOTSET") == "1":
        _start_hotset_push()
    try:
        # Universe live bars (5m from the web pod's stream, daily from the
        # whole-market snapshot). The threads idle while BARS_LIVE_COVERAGE_ENABLED
        # is off, so flipping the flag needs no restart to stop it.
        from api.services import bars_live_store
        bars_live_store.start()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] live store start failed (non-fatal): %s", e)
    try:
        # ⭐ THE CASH-INDEX STORE MEMBERS READ IS THIS POD'S. `index_bars` keeps SPX/NDX/VIX/
        # RUT/DJX/XSP/XND in `<DATA_DIR>/index_bars_cache`, per volume, and the edge sends
        # `/api/bars/<sym>` here. Web's warm loop warms web's volume only, so until
        # 2026-11-17 this tier's daily copies moved only when a read kicked them (RUT, DJX,
        # XSP answered a 10-22 tail on 11-17). Same loop, same vendors, same pacing.
        from api import index_bars
        index_bars.start_index_warm(tfs=index_bars.SERVING_TIER_WARM_TFS)
        _log.info("[bars-api] index warm loop started: %s",
                  ",".join(index_bars.SERVING_TIER_WARM_TFS))
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] index warm loop start failed (non-fatal): %s", e)
    try:
        # Deep daily history rebuilt from one checked source, served per ticker (bars_rebuild):
        # the local copy loads at once, then syncs from the bars bucket. BARS_REBUILD_SERVE=0 = off.
        from api.services import bars_rebuild
        bars_rebuild.start_background_sync()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] rebuilt-history sync start failed (non-fatal): %s", e)
    try:
        # The published corrections ledger for served D/W/M bars (bars_corrections): the local copy loads at once,
        # then syncs from the bars bucket. Inert with no manifest. BARS_CORRECTIONS_SERVE=0 = off.
        from api.services import bars_corrections
        bars_corrections.start_background_sync()
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] bars-corrections sync start failed (non-fatal): %s", e)
    _log.info("[bars-api] serving tier UP — /api/bars + /api/bars-history "
              "(no universe warmers, no uploader, no WS; index warm on)")


# -- currency pairs (Bitcoin, 2026-11-19): this tier hands them to the web pod ----------
# A pair (`BTCUSD`) is served by the WEB pod only (`api/crypto_bars.py`, behind
# `CRYPTO_BARS_ENABLED` and the member check). This tier has no member identity and holds
# no pair series, and the edge Worker sends `/api/bars/BTCUSD` here first because the
# symbol is shaped like a stock. So this tier answers a pair with 501: the Worker treats
# every 5xx that is not a deliberate 503 shed as "ask web" and asks web at once
# (`edge/bars-edge-router/worker.js` `routeToTier`; pinned by `tests/test_crypto_bars.py`).
# Whatever the switch says on web, web then answers: the pair when it is on, the stock
# path (which carries no such stock) when it is off. Nothing else reaches these lines.
PAIR_HANDOFF_STATUS = 501


def _pair_is_webs(ticker) -> bool:
    try:
        from api import crypto_bars
        # every served pair, and (while this tier holds no pair list) any pair-shaped symbol
        # that is not a site ticker: web then serves it, as a pair or by its own stock path
        return crypto_bars.handoff_candidate(ticker)
    except Exception:                             # noqa: BLE001 - never between a stock and its bars
        return False


def _pair_handed_to_web(ticker):
    from fastapi.responses import JSONResponse
    return JSONResponse(
        status_code=PAIR_HANDOFF_STATUS,
        content={"ticker": str(ticker).strip().upper(), "bars": [], "error": "served_by_web",
                 "detail": "currency pairs are served by the web pod"},
        headers={"Cache-Control": "no-store"})


def _build_app() -> FastAPI:
    app = FastAPI(title="UCT Bars API", docs_url=None, redoc_url=None, lifespan=_lifespan)
    from api.app_response_stamp import AppResponseStamp
    app.add_middleware(AppResponseStamp)     # X-UCT-App: 1 on every answer: an app 502/503 is never "the gateway"
    from api.routers.bars import serve_bars, serve_bars_history
    from api.routers.bars import serve_bars_http   # edge-budgeted HTTP entry (8 s abort)
    # 🔴 THIS SERVICE IS PUBLICLY ROUTABLE. Railway serves it at a public domain as
    # well as on private networking, so every data route below is directly reachable
    # from the internet and a gate on the web pod alone would protect one of TWO doors.
    #
    # 🔴🔴 THE DATA ROUTES BELOW ARE DELIBERATELY UNGATED, AND THIS COMMENT IS THE
    # RECEIPT. The obvious change — `Depends(require_bars_service)` on them — was
    # shipped on 2026-09-13 and TOOK PRODUCTION DOWN. Do not re-add it from reading
    # the source tree; read this first.
    #
    # ⛔ THE FALSE PREMISE. This block used to say "no browser ever calls it — the
    # frontend is same-origin only". That is true of the REPO and FALSE of the
    # DEPLOYMENT: an EDGE ROUTE forwards member traffic for `/api/bars/{ticker}` on
    # the app's own domain straight to THIS service, verbatim. `app/src` really does
    # contain no absolute bars host — which is exactly why a source-only audit
    # concluded the opposite and shipped a gate in front of every paying member.
    #
    # ⭐ THE PROOF, measured in production, not reasoned from the tree:
    #   1. A browser fetch of a RELATIVE `/api/bars/AAPL?…&_cb=<tag>` arrived in THIS
    #      service's logs still carrying `_cb` — a param the web pod's proxy never
    #      forwards (`_proxy_bars_to_tier` sends only tf/bars/since/to/warm). So the
    #      caller was the BROWSER, not the web pod.
    #   2. On the app's own domain, `POST /api/bars/warm` answers 405 and
    #      `/api/bars/_debug_source/X` answers a JSON 404 — THIS app's shapes. The web
    #      app defines both routes and would have answered them.
    #   3. `warm=1` reached here too, though `_bars_proxy_should_route` keeps every
    #      warm local — more traffic than the proxy can explain.
    #
    # ⛔ CONSEQUENCE: a service-credential gate here is a gate on every member's
    # chart, because a browser cannot present `PUSH_SECRET` and must never be asked
    # to. Equities/ETFs/indices all 401'd; only breadth survived, because the edge
    # keeps `UCT*` on the web pod. Until edge entitlement exists, the member question
    # is answered on the WEB pod and this tier stays open.
    #
    # ⭐ WHAT STILL HOLDS, so this is not a retreat: the WEB pod gates the member
    # surface (`require_bars_access`) and the WORKER gates the deep 20 GB store
    # (`require_bars_service`) — the worker is NOT edge-routed, so its gate costs
    # members nothing. `/api/coverage` KEEPS its gate below for the same reason:
    # measured on the app's own domain, `/api/coverage` resolves to the web pod
    # (SPA fallback), so the edge does not route it and no member needs it.
    #
    # ⭐ HEALTH AND READY STAY OPEN DELIBERATELY: Railway’s healthcheck presents no
    # credential, and gating it would fail the deploy rather than secure anything.
    from api.bars_auth import require_bars_service

    def _health():
        from api.services import bars_api_roles
        return {"alive": True, "service": "bars-api",
                "threads": threading.active_count(), "rss_mb": _rss_mb(),
                "role": bars_api_roles.role(), "pid": os.getpid(), "workers": bars_api_roles.workers(),
                "swap_refused": bars_api_roles.SWAP_REFUSALS[0], "cpu": _cpu_pin(),
                "reloads": dict(bars_api_roles.RELOADS), "trade_rules": _trade_rules_source(),
                "push_yield": _push_yield(), "series_start": _series_start_status(), "gc": _collections()}

    def _collections():
        # (2026-12-30) this process's own garbage collections: how many, how long (`_watch_collections`)
        from api.services import gc_watch
        return gc_watch.stats()

    def _series_start_status():
        # (review of #5949 r2, F3) the series-start rule's mode / term / high-water: compared across services
        try:
            from api.services import bars_series_start
            return bars_series_start.status()
        except Exception as e:  # noqa: BLE001 - health answers whatever happens
            return {"error": type(e).__name__}

    def _push_yield():
        # (2026-12-17, A LIVE PUSH FIRST) how long each bulk writer gave way to a live push since the process started
        from api.services import rth_write_budget
        return rth_write_budget.push_yield_stats()

    def _trade_rules_source():
        from api.services import trade_conditions
        return trade_conditions.rules_source()

    def _warm_state():
        from api.services import bars_boot_warm
        return {k: v for k, v in bars_boot_warm.STATE.items() if not k.startswith("_")}

    @app.get("/api/health")
    def health():
        # ⛔⛔ NEVER GATED (review of #3105, H1): bars-api has a VOLUME, so Railway stops the old container before the
        # new one is healthy; a not-ready answer here makes every deploy/restart HARD-DOWN and the edge then breaks
        # every bars read to web (the 2026-07-26 3-minute outage). 200 at once, always; the boot warm-up
        # (bars_boot_warm) runs in the background from process start and its state is only REPORTED here.
        body = _health()
        body["warm"] = _warm_state()
        return body

    @app.get("/internal/health")
    def internal_health():
        return _health()

    @app.get("/api/ready")
    def ready():
        return {"ready": True, "service": "bars-api", "pending": [], "warm": _warm_state()}   # observability only

    # ⭐ S1 (2026-11-29): WHO reads the public data routes. Shadow by default: counted, never refused; enforced only
    # with BARS_TIER_GATE=enforce AND the edge's origin secret configured (it fails OPEN without it, so the
    # 2026-09-13 outage above cannot repeat). api/services/tier_origin_gate.py has the whole story.
    from api.services import tier_origin_gate
    tier_origin_gate.install(app)

    @app.get("/api/tier-gate/stats")
    def tier_gate_stats(_svc: dict = Depends(require_bars_service)):
        return tier_origin_gate.stats()

    @app.get("/api/coverage")
    def coverage(_svc: dict = Depends(require_bars_service)):
        # Ground-truth universe warmth: how many tickers this tier holds per TF +
        # a freshness sample. This is how "instant everything" is MEASURED (watch
        # d_tickers climb toward the ~22-26k full universe) rather than hoped.
        from api.services import bars_sqlite
        sample = None       # liquid set (cap_universe)
        universe = None     # full long-tail (reference feed) — the real "obscure movers" set
        try:
            from api.services import cap_universe
            sample = list(cap_universe.symbols())
        except Exception:  # noqa: BLE001
            pass
        from api.services import bars_api_roles
        try:
            # A vendor call: the leader's (review of #2962, L4). A follower reports the store without the long tail.
            if not bars_api_roles.is_follower():
                from api.services import massive
                refs = massive.list_reference_tickers(active=True, market="stocks")
                universe = [d.get("ticker") for d in (refs or []) if d.get("ticker")]
        except Exception:  # noqa: BLE001
            pass
        try:
            st = bars_sqlite.coverage_stats(sample=sample, universe=universe or None)
        except Exception as e:  # noqa: BLE001
            return {"service": "bars-api", "error": str(e)}
        st["service"] = "bars-api"
        st["cap_universe_size"] = len(sample) if sample else None
        return st

    # Universe live bars feed from the web pod. GATED: the edge only routes
    # /api/bars*, so no member browser reaches /internal/*, and only the web pod
    # (PUSH_SECRET) may write bars into this tier.
    # ⭐ In a FOLLOWER process the push and the status are the LEADER's (the only process the live store runs
    # in): the body is handed over verbatim on the leader's loopback port and its answer returned, so the web
    # pod's flusher sees exactly what it saw from one process (a 503 = re-queue, `bars_live_ingest.requeue`).
    from fastapi import Request
    from fastapi.responses import Response

    @app.post("/internal/live-bars")
    async def live_bars_ingest(request: Request, _svc: dict = Depends(require_bars_service)):
        from api.services import bars_api_roles, bars_live_store
        body = await request.body()
        if bars_api_roles.role() == "follower":
            import anyio
            code, out = await anyio.to_thread.run_sync(
                bars_api_roles.forward_to_leader, "POST", "/internal/live-bars", body,
                request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="application/json")
        import json as _json
        import anyio
        try:
            payload = _json.loads(body or b"{}")
        except ValueError:
            return Response(content=b'{"detail":"body is not JSON"}', status_code=400, media_type="application/json")
        if not isinstance(payload, dict):
            return Response(content=b'{"detail":"body must be an object"}', status_code=422,
                            media_type="application/json")
        out = await anyio.to_thread.run_sync(bars_live_store.ingest, payload)
        # A no-op unless this process leads several. ⛔ OFF the event loop (review of #2962, L1): it pickles the
        # whole coverage view and replaces a file, which would stall every request this process holds.
        await anyio.to_thread.run_sync(bars_api_roles.publish_view)
        return out

    # ⭐ Every thread's Python stack (2026-12-01: the settle sat in a futex wait for 1.5 h and nothing could say on which
    # lock). Read-only; service bearer; the LEADER's (a follower forwards it, unless ?local=1 asks for its own).
    @app.get("/internal/threads-dump")
    def bars_threads_dump(request: Request, cpu: float = 0.0, local: int = 0,
                          _svc: dict = Depends(require_bars_service)):
        from api.services import bars_api_roles
        if bars_api_roles.role() == "follower" and not local:
            code, out = bars_api_roles.forward_to_leader("GET", f"/internal/threads-dump?{request.url.query}", b"",
                                                         request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="text/plain")
        from api import debug_dump_router
        return Response(content=debug_dump_router.render_threads(cpu), media_type="text/plain")

    # The settle's own stop (2026-12-01): the workers finish the series they hold and take no more; the pass then
    # records itself stopped. Service bearer; the LEADER's.
    @app.post("/internal/live-settle/stop")
    def live_settle_stop(request: Request, _svc: dict = Depends(require_bars_service)):
        from api.services import bars_api_roles, bars_live_store
        if bars_api_roles.role() == "follower":
            code, out = bars_api_roles.forward_to_leader("POST", "/internal/live-settle/stop", b"",
                                                         request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="application/json")
        return bars_live_store.settle_stop()

    # Settle ONE named day now (2026-12-01: the loop only settles TODAY's, so a pass cut short by a deploy after
    # midnight ET was never redone). 202 when started in the background; 4xx refusals: a bad / future / non-trading
    # day, today before it is due, the regular session's write window open, the settle disabled, a pass already running.
    # Resumes from the day's progress file. The work list is the CURRENT coverage set, not the named day's.
    # Service bearer; the LEADER's (a follower forwards).
    @app.post("/internal/live-settle/run")
    def live_settle_run(request: Request, day: str = "", _svc: dict = Depends(require_bars_service)):
        from api.services import bars_api_roles, bars_live_store
        if bars_api_roles.role() == "follower":
            code, out = bars_api_roles.forward_to_leader("POST", f"/internal/live-settle/run?{request.url.query}", b"",
                                                         request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="application/json")
        from fastapi.responses import JSONResponse
        code, out = bars_live_store.settle_run_day(day)
        return JSONResponse(out, status_code=code)

    # The epoch PRE-COVER seed's member list (bars_live_store.set_member_seed, 2026-12-01): the web tier pushes the
    # symbols on members' watchlists, tags, boards and scans, most relevant first; the LEADER keeps it on disk and
    # pre-covers them for 1m at every epoch start. Service bearer; a follower forwards.
    @app.post("/internal/live-1m/seed")
    async def live_1m_seed(request: Request, _svc: dict = Depends(require_bars_service)):
        from api.services import bars_api_roles, bars_live_store
        body = await request.body()
        import asyncio
        if bars_api_roles.role() == "follower":     # off the event loop: a blocking loopback hand-off
            code, out = await asyncio.to_thread(bars_api_roles.forward_to_leader, "POST", "/internal/live-1m/seed",
                                                body, request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="application/json")
        import json as _json
        from fastapi.responses import JSONResponse
        try:
            payload = _json.loads(body or b"{}")
        except ValueError:
            return JSONResponse({"detail": "bad json"}, status_code=400)
        return await asyncio.to_thread(bars_live_store.set_member_seed, payload.get("symbols") or [],
                                       payload.get("source") or "web")

    @app.get("/internal/live-status")
    def live_bars_status(request: Request, _svc: dict = Depends(require_bars_service)):
        from api.services import bars_api_roles, bars_live_store
        if bars_api_roles.role() == "follower":
            code, out = bars_api_roles.forward_to_leader("GET", "/internal/live-status", b"",
                                                         request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="application/json")
        return bars_live_store.status()

    # (2026-12-22) A few symbols' stored intraday bars and how far each one's feed is proven, for web's alert evaluator
    # (api/services/alert_other_symbols.py). ⛔ The store only, never the vendor (api/services/stored_bars_window.py). Any
    # process: a follower holds the same store and the leader's proof.
    @app.get("/internal/stored-bars")
    def stored_bars(tf: str = Query(...), symbols: str = Query(...), since: int = Query(..., gt=0),
                    _svc: dict = Depends(require_bars_service)):
        from fastapi import HTTPException
        from api.services import stored_bars_window
        names = list(dict.fromkeys(s.strip().upper() for s in symbols.split(",") if s.strip()))
        if tf not in stored_bars_window.TFS:
            raise HTTPException(status_code=422, detail="tf must be one of " + ", ".join(stored_bars_window.TFS))
        if not names or len(names) > stored_bars_window.MAX_SYMBOLS:
            raise HTTPException(status_code=422, detail=f"name 1 to {stored_bars_window.MAX_SYMBOLS} symbols")
        return stored_bars_window.read(tf, names, since)

    # (2026-12-12) The daily data invariant (api/services/chart_data_invariant.py): one row per as-of session of pack
    # reconcile's flags after arbitration, the one-writer measurement and the settle / spike shares. READ ONLY, any
    # process (the rows are files on the shared volume); web's admin `GET /api/admin/charts/daily` asks it.
    @app.get("/internal/data-invariant")
    def data_invariant(sessions: int = Query(default=14, ge=1, le=90), _svc: dict = Depends(require_bars_service)):
        from api.services import chart_data_invariant
        return chart_data_invariant.read(sessions)

    # The one-off reseal backfill (api/services/reseal_backfill.py): READ-ONLY plan + status on GET, start / stop on
    # POST, service bearer only, always in the LEADER (the process that fetches): a follower forwards.
    def _reseal(request: Request, method: str, path: str):
        from api.services import bars_api_roles
        if bars_api_roles.role() == "follower":
            code, out = bars_api_roles.forward_to_leader(method, path, b"", request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="application/json")
        return None

    @app.get("/internal/reseal-backfill")
    def reseal_backfill_plan(request: Request, _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "GET", "/internal/reseal-backfill")
        if fwd is not None:
            return fwd
        from api.services import reseal_backfill
        return {"plan": reseal_backfill.plan(), "status": reseal_backfill.status(),
                "reconcile_plan": reseal_backfill.last_reconcile_plan()}

    @app.post("/internal/reseal-backfill/start")
    def reseal_backfill_start(request: Request, limit: int = Query(default=0, ge=0),
                              _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/reseal-backfill/start?limit={int(limit)}")
        if fwd is not None:
            return fwd
        from api.services import reseal_backfill
        return reseal_backfill.start(limit=limit or None)

    @app.post("/internal/reseal-backfill/plan-reconcile")
    def reseal_backfill_plan_reconcile(request: Request, limit: int = Query(default=0, ge=0),
                                       _svc: dict = Depends(require_bars_service)):
        """READ-ONLY (background): what the vendor-authority reconcile would delete / replace, per kind."""
        fwd = _reseal(request, "POST", f"/internal/reseal-backfill/plan-reconcile?limit={int(limit)}")
        if fwd is not None:
            return fwd
        from api.services import reseal_backfill
        return reseal_backfill.start_reconcile_plan(limit=limit or None)

    @app.post("/internal/reseal-backfill/trim-changes")
    def reseal_backfill_trim_changes(request: Request, before: float = Query(..., gt=0),
                                     _svc: dict = Depends(require_bars_service)):
        """The operator's trim of the reseal undo log: rows recorded before `before` (unix s) are dropped."""
        fwd = _reseal(request, "POST", f"/internal/reseal-backfill/trim-changes?before={float(before)}")
        if fwd is not None:
            return fwd
        from api.services import reseal_backfill
        return {"trimmed": reseal_backfill.trim_changes(before)}

    @app.post("/internal/reseal-backfill/stop")
    def reseal_backfill_stop(request: Request, _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", "/internal/reseal-backfill/stop")
        if fwd is not None:
            return fwd
        from api.services import reseal_backfill
        return reseal_backfill.stop()

    # The one-off reseal CLEANUP (api/services/reseal_cleanup.py): GET = the last plan + status; POST plan (read-only,
    # background), start, stop. Service bearer; always in the LEADER (a follower forwards).
    # The DAILY SPLIT REPAIR sweep on THIS store (api/services/split_repair_sweep.py): GET = the last plan + run; POST
    # plan (read-only, background; ?symbols=A,B, ?limit=), start (writes only vendor-proven plans, undo first). Service
    # bearer; always in the LEADER.
    @app.get("/internal/split-repair")
    def split_repair_status(request: Request, _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "GET", "/internal/split-repair")
        if fwd is not None:
            return fwd
        from api.services import split_repair_sweep
        return split_repair_sweep.status()

    @app.post("/internal/split-repair/plan")
    def split_repair_plan(request: Request, symbols: str = Query(default=""), limit: int = Query(default=0, ge=0),
                          _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/split-repair/plan?{request.url.query}")
        if fwd is not None:
            return fwd
        from api.services import split_repair_sweep
        syms = [s.strip().upper() for s in symbols.split(",") if s.strip()]
        return split_repair_sweep.start_plan(syms or None, limit or None)

    @app.post("/internal/split-repair/start")
    def split_repair_start(request: Request, symbols: str = Query(default=""), limit: int = Query(default=0, ge=0),
                           digests: str = Query(default=""),
                           _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/split-repair/start?{request.url.query}")
        if fwd is not None:
            return fwd
        from api.services import split_repair_sweep
        syms = [s.strip().upper() for s in symbols.split(",") if s.strip()]
        digs = [s.strip() for s in digests.split(",") if s.strip()]
        # ?digests= from the plan: only those plans are written; a VENDOR-JUDGED plan is written only with its digest
        return split_repair_sweep.start(syms or None, limit or None, digests=digs or None)
    # The intraday SPLIT HEAL DRIVER (api/services/split_heal_driver.py): GET = the last plan + run; POST plan
    # (read-only, background; ?symbols=A,B the canary, ?limit=), start (?symbols= &digests= from the plan: only those
    # series are written, by the heal's own apply_split_basis). Service bearer; always in the LEADER.
    @app.get("/internal/split-heal")
    def split_heal_status(request: Request, _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "GET", "/internal/split-heal")
        if fwd is not None:
            return fwd
        from api.services import split_heal_driver
        return split_heal_driver.status()

    @app.post("/internal/split-heal/plan")
    def split_heal_plan(request: Request, symbols: str = Query(default=""), limit: int = Query(default=0, ge=0),
                        _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/split-heal/plan?{request.url.query}")
        if fwd is not None:
            return fwd
        from api.services import split_heal_driver
        syms = [s.strip().upper() for s in symbols.split(",") if s.strip()]
        return split_heal_driver.start_plan(symbols=syms or None, limit=limit or None)

    @app.post("/internal/split-heal/start")
    def split_heal_start(request: Request, symbols: str = Query(default=""), digests: str = Query(default=""),
                         _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/split-heal/start?{request.url.query}")
        if fwd is not None:
            return fwd
        from api.services import split_heal_driver
        return split_heal_driver.start([s.strip().upper() for s in symbols.split(",") if s.strip()],
                                       [d.strip() for d in digests.split(",") if d.strip()])

    # The STORED W/M BACKLOG finalizer (api/services/wm_finalize.py): GET = the last plan + run; POST plan (?symbols=,
    # ?limit=, read-only, background), start (?symbols= &digests= from the plan). Service bearer; always in the LEADER.
    @app.get("/internal/wm-finalize")
    def wm_finalize_status(request: Request, _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "GET", "/internal/wm-finalize")
        if fwd is not None:
            return fwd
        from api.services import wm_finalize
        return wm_finalize.status()

    @app.post("/internal/wm-finalize/plan")
    def wm_finalize_plan(request: Request, symbols: str = Query(default=""), limit: int = Query(default=0, ge=0),
                         _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/wm-finalize/plan?{request.url.query}")
        if fwd is not None:
            return fwd
        from api.services import wm_finalize
        syms = [s.strip().upper() for s in symbols.split(",") if s.strip()]
        return wm_finalize.start_plan(syms or None, limit or None)

    @app.post("/internal/wm-finalize/start")
    def wm_finalize_start(request: Request, symbols: str = Query(default=""), digests: str = Query(default=""),
                          plan_digest: str = Query(default=""), _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/wm-finalize/start?{request.url.query}")
        if fwd is not None:
            return fwd
        from api.services import wm_finalize
        if plan_digest:
            return wm_finalize.start_stored(plan_digest)
        return wm_finalize.start([s.strip().upper() for s in symbols.split(",") if s.strip()],
                                 [d.strip() for d in digests.split(",") if d.strip()])
    # The JUNCTION WICK repair (api/services/junction_repair.py): GET = the last plan + run; POST plan (?symbols=,
    # read-only, background), start (?symbols= &digests= from the plan). Service bearer; always in the LEADER.
    @app.get("/internal/junction-repair")
    def junction_repair_status(request: Request, _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "GET", "/internal/junction-repair")
        if fwd is not None:
            return fwd
        from api.services import junction_repair
        return junction_repair.status()

    @app.post("/internal/junction-repair/plan")
    def junction_repair_plan(request: Request, symbols: str = Query(default=""),
                             _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/junction-repair/plan?{request.url.query}")
        if fwd is not None:
            return fwd
        from api.services import junction_repair
        return junction_repair.start_plan([s.strip().upper() for s in symbols.split(",") if s.strip()])

    @app.post("/internal/junction-repair/start")
    def junction_repair_start(request: Request, symbols: str = Query(default=""), digests: str = Query(default=""),
                              _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/junction-repair/start?{request.url.query}")
        if fwd is not None:
            return fwd
        from api.services import junction_repair
        return junction_repair.start([s.strip().upper() for s in symbols.split(",") if s.strip()],
                                     [d.strip() for d in digests.split(",") if d.strip()])

    @app.get("/internal/reseal-cleanup")
    def reseal_cleanup_status(request: Request, _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "GET", "/internal/reseal-cleanup")
        if fwd is not None:
            return fwd
        from api.services import reseal_cleanup
        return {"plan": reseal_cleanup.last_plan(), "status": reseal_cleanup.status()}

    @app.post("/internal/reseal-cleanup/plan")
    def reseal_cleanup_plan(request: Request, limit: int = Query(default=0, ge=0),
                            all: int = Query(default=0, ge=0, le=1),  # noqa: A002 - the query name; 1 = verify ALL
                            _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/reseal-cleanup/plan?limit={int(limit)}&all={int(all)}")
        if fwd is not None:
            return fwd
        from api.services import reseal_cleanup
        return reseal_cleanup.start_plan(limit=limit or None, all_series=bool(all))

    @app.post("/internal/reseal-cleanup/start")
    def reseal_cleanup_start(request: Request, limit: int = Query(default=0, ge=0),
                             _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", f"/internal/reseal-cleanup/start?limit={int(limit)}")
        if fwd is not None:
            return fwd
        from api.services import reseal_cleanup
        return reseal_cleanup.start(limit=limit or None)

    # (2026-12-22) The deep re-fetch of named tickers into THIS pod's store (api/services/bars_regraft.py; web's own is
    # `POST /api/admin/bars/regraft`). Service bearer only, dry run unless told otherwise, always in the LEADER: a
    # follower neither writes nor asks a provider, and the job's status is held in memory.
    @app.post("/internal/regraft")
    def regraft_start(request: Request, payload: dict = Body(...), _svc: dict = Depends(require_bars_service)):
        import json as _json
        from fastapi.responses import JSONResponse
        from api.services import bars_api_roles, bars_regraft
        if bars_api_roles.role() == "follower":
            code, out = bars_api_roles.forward_to_leader("POST", "/internal/regraft", _json.dumps(payload).encode(),
                                                         request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="application/json")
        code, out = bars_regraft.start(payload, poll="/internal/regraft")
        return JSONResponse(out, status_code=code)

    @app.get("/internal/regraft")
    def regraft_status(request: Request, _svc: dict = Depends(require_bars_service)):
        from api.services import bars_api_roles, bars_regraft
        if bars_api_roles.role() == "follower":
            code, out = bars_api_roles.forward_to_leader("GET", "/internal/regraft", b"",
                                                         request.headers.get("authorization", ""))
            return Response(content=out, status_code=code, media_type="application/json")
        return bars_regraft.status()

    @app.post("/internal/reseal-cleanup/stop")
    def reseal_cleanup_stop(request: Request, _svc: dict = Depends(require_bars_service)):
        fwd = _reseal(request, "POST", "/internal/reseal-cleanup/stop")
        if fwd is not None:
            return fwd
        from api.services import reseal_cleanup
        return reseal_cleanup.stop()

    # ⛔ NO GATE HERE ON PURPOSE — the edge routes member browsers to this route.
    # See the block at the top of `_build_app`. Re-adding a credential here is a
    # production outage, not a hardening.
    @app.get("/api/bars/{ticker}")
    def bars_route(
        ticker: str,
        tf: str = "D",
        bars: int = Query(default=200, ge=1, le=60000),
        since: str = "",
        to: str = "",
        warm: int = 0,
        session: str = "",
        rth_rows: int = Query(default=0, ge=0, le=60000),
        after: str = "",
        split: int = 0,
    ):
        if _pair_is_webs(ticker):
            return _pair_handed_to_web(ticker)
        # ⛔ (2026-11-30) the canonical tf BEFORE the hand-off, the serve and the tail split: "5m" is served as "5", and a
        # tf naming no timeframe (or two: "1m") answers 400 here, never a cold fetch (api/services/bars_tf.py).
        from api.services.bars_tf import canonical_tf
        _ctf = canonical_tf(tf)
        if _ctf is None:
            from api.routers.bars import _unsupported_tf
            return _unsupported_tf(tf)
        tf = _ctf
        # ⛔ No `Request` parameter: this route takes no identity input (tests/test_bars_tail_edge_cache.py); a
        # hand-off rebuilds the query from the route's own parameters.
        # (2026-12-09) `rth_rows` (api/services/bars_rth_window.py) rides the hand-off only when asked (an old ask's query is
        # unchanged); 0 is no ask, and serve_bars_http then serves exactly as before
        resp = _served_here_or_by_leader(
            "/api/bars/%s" % _q(ticker),
            {"tf": tf, "bars": bars, "since": since, "to": to, "warm": warm, "session": session,
             **({"rth_rows": rth_rows} if rth_rows else {})},
            lambda: serve_bars_http(ticker, tf, bars, since=since, to=to, warm=warm, session=session, rth_rows=rth_rows))
        # ⭐ The edge's two halves (api/services/bars_tail_split.py, zero-network F): the SAME full answer, computed as
        # always, then `split=1` adds `complete_t` or `after=<t>` drops the rows at or before it. Neither param changes
        # how the answer is computed, and any doubt returns it unchanged.
        if after or split:
            from api.services import bars_tail_split
            resp = bars_tail_split.apply_to_response(resp, tf, after=after, split=split, since=since, to=to)
        return resp

    # ⛔ NO GATE HERE ON PURPOSE — same reason as `/api/bars/{ticker}` above.
    # ⛔ ASYNC, ON THE ROUTE'S OWN LIMITER, ONE BUILD PER URL (2026-11-28): never behind `/api/bars` serves in anyio's
    # default pool. `serve_bars_history_origin` (routers/bars.py) owns the why.
    @app.get("/api/bars-history/{ticker}")
    async def bars_history_route(
        ticker: str,
        request: Request,
        tf: str = "D",
        bars: int = Query(default=60000, ge=1, le=60000),
        v: str = "",
        d: str = "",
    ):
        if _pair_is_webs(ticker):
            return _pair_handed_to_web(ticker)
        from api.routers import bars as _bars_router
        from api.services import bars_api_roles
        accept_encoding = request.headers.get("accept-encoding", "")
        if not bars_api_roles.is_follower():
            return await _bars_router.serve_bars_history_origin(ticker, tf, bars, v, d, accept_encoding)
        return await _history_here_or_by_leader(ticker, tf, bars, v, d, accept_encoding)

    # A coin while web restarts (2026-12-25): the edge Worker alone, by its secret; anyone else is answered 404
    # (api/routers/crypto.py `standin_answer`). The public routes above keep handing a pair to web.
    @app.get("/internal/coin/{kind}/{ticker}")
    async def coin_standin_route(
        kind: str,
        ticker: str,
        request: Request,
        tf: str = "D",
        bars: int = Query(default=200, ge=1, le=60000),
        since: str = "",
        to: str = "",
    ):
        from api.routers import crypto as _crypto
        return await _coin_here_or_by_leader(
            request, lambda: _crypto.standin_answer(request.headers, kind, ticker, tf, bars, since, to))

    # The same for its prices: the coins board, a header's quote, a list's rows (api/services/crypto_standin.py).
    @app.get("/internal/coin-live/{kind}")
    async def coin_prices_route(kind: str, request: Request, symbol: str = Query(default="", max_length=32),
                                tickers: str = Query(default="", max_length=6000)):
        from api.routers import crypto as _crypto
        return await _coin_here_or_by_leader(request, lambda: _crypto.standin_prices(kind, symbol, tickers))

    return app


#: What a follower counts as already spent when it hands a coin ask to the leader, so that hand-off gives up after 3.5 s
#: and the follower can still answer inside the edge's own limit (coins.js COIN_TIER_TIMEOUT_MS, 6 s).
COIN_HANDOFF_SPENT_S = 4.0


async def _coin_here_or_by_leader(request, serve):
    """A coin ask of the edge's (anyone else: 404, before anything runs). A FOLLOWER hands it to the leader, so one live
    feed prices every coin and no two answers disagree; it answers itself when the leader gives no answer."""
    import anyio
    from fastapi.responses import JSONResponse, Response
    from api.services import bars_api_roles, tier_origin_gate
    if tier_origin_gate.classify(request.headers) != "edge":
        return JSONResponse(status_code=404, content={"detail": "Not found"}, headers={"Cache-Control": "no-store"})
    if bars_api_roles.is_follower():
        path_qs = request.url.path + ("?" + request.url.query if request.url.query else "")
        code, headers, body = await anyio.to_thread.run_sync(
            bars_api_roles.proxy_to_leader, path_qs, COIN_HANDOFF_SPENT_S)
        hdrs = {k: v for k, v in headers if k.lower() not in _HOP_HEADERS}
        if code < 500 or {k.lower(): v for k, v in hdrs.items()}.get("x-bars-shed") == "warming":
            return Response(content=body, status_code=code, headers=hdrs)
    return await serve()


def _coin_for_follower(parts, q, bars):
    """The leader's answer to a follower's coin ask (the follower has already proven the edge)."""
    import asyncio
    from urllib.parse import unquote
    from api.routers import crypto as _crypto
    if parts[2] == "coin-live" and len(parts) == 4:
        return asyncio.run(_crypto.standin_prices(parts[3], q.get("symbol", ""), q.get("tickers", "")))
    if parts[2] == "coin" and len(parts) == 5:
        return asyncio.run(_crypto.standin_bars(parts[3], unquote(parts[4]), q.get("tf") or "D", bars,
                                                q.get("since", ""), q.get("to", "")))
    return None


#: Headers a hand-off never copies (the serving process sets its own).
_HOP_HEADERS = frozenset({"content-length", "transfer-encoding", "connection", "date", "server", "keep-alive"})


def _q(s) -> str:
    from urllib.parse import quote
    return quote(str(s), safe="")


#: A 15m / 30m / 60m read lays the tail it derived over its own reads instead of waiting for the leader's write
#: (`bars_sqlite.own_tails`). `0`: it waits, as before 2026-12-30 (read once, at the start; docs/feature_flags.json).
_READ_OWN_TAIL = os.environ.get("BARS_READ_OWN_TAIL", "1").strip() != "0"


def _with_own_tails(serve):
    """One answer of this process, `X-Bars-Tail: own` on it when it carries a tail of this read's own."""
    if not _READ_OWN_TAIL:
        return serve()
    from api.services import bars_api_roles, bars_sqlite
    with bars_sqlite.own_tails() as laid:
        answer = serve()
    if laid:
        answer.headers["X-Bars-Tail"] = "own"
        bars_api_roles.note_own_tail(laid)
    return answer


def _served_here_or_by_leader(path: str, params: dict, serve):
    """The bars answer. In a FOLLOWER (BARS_API_WORKERS > 1) it is read here, under the store swap barrier, unless
    it needs leader-only work (a store write, a provider fetch, a capped job: `bars_api_roles.LeaderOnly`); then
    the WHOLE request is answered by the leader, which runs it exactly as the single process does, under the one
    set of caps (review of #2962, H1 + M1). The leader and the single process just serve."""
    from api.services import bars_api_roles
    if not bars_api_roles.is_follower():
        return _with_own_tails(serve)
    from fastapi.responses import Response
    t0 = time.monotonic()
    from urllib.parse import urlencode
    path_qs = path + "?" + urlencode([(k, v) for k, v in params.items() if v not in ("", None)])
    bars_api_roles.set_current_request(path_qs)        # what `defer_to_leader` replays at the leader
    try:
        with bars_api_roles.follower_read_scope():
            return _with_own_tails(serve)
    except bars_api_roles.LeaderOnly as e:     # the scope is released BEFORE the hand-off (no barrier is held)
        why = e.what
        bars_api_roles.note_handed_over(why)
    finally:
        bars_api_roles.set_current_request(None)
    code, headers, body = bars_api_roles.proxy_to_leader(path_qs, time.monotonic() - t0)
    hdrs = {k: v for k, v in headers if k.lower() not in _HOP_HEADERS}
    hdrs["X-Bars-Served-By"] = "leader"
    hdrs["X-Bars-Leader-For"] = why            # what this process could not do itself
    return Response(content=body, status_code=code, headers=hdrs)


async def _history_here_or_by_leader(ticker, tf, bars, v, d, accept_encoding):
    """`/api/bars-history` in a FOLLOWER: the origin entry (`serve_bars_history_origin`: its own limiter, single-flight,
    memo, gzip by Accept-Encoding) under the store swap barrier; a swap announced or in progress (`LeaderOnly`)
    hands the request, Accept-Encoding included, to the leader. The scope owns its OWN descriptor: several requests
    share this event-loop thread, and one's unlock must not drop another's hold."""
    import anyio
    from fastapi.responses import Response
    from api.routers import bars as _bars_router
    from api.services import bars_api_roles
    t0 = time.monotonic()
    try:
        with bars_api_roles.follower_read_scope(own_fd=True):
            return await _bars_router.serve_bars_history_origin(ticker, tf, bars, v, d, accept_encoding)
    except bars_api_roles.LeaderOnly:
        pass
    from urllib.parse import urlencode
    path_qs = "/api/bars-history/%s?%s" % (_q(ticker), urlencode(
        [(k, x) for k, x in (("tf", tf), ("bars", bars), ("v", v), ("d", d)) if x not in ("", None)]))
    code, headers, body = await anyio.to_thread.run_sync(
        bars_api_roles.proxy_to_leader, path_qs, time.monotonic() - t0, accept_encoding)
    hdrs = {k: x for k, x in headers if k.lower() not in _HOP_HEADERS}
    hdrs["X-Bars-Served-By"] = "leader"
    return Response(content=body, status_code=code, headers=hdrs)


_hist_flights: dict = {}
_hist_flights_lock = threading.Lock()
HANDOFF_FLIGHT_WAIT_S = 7.0


def _history_for_follower(ticker, tf, bars, v, d, accept_encoding):
    """(status, headers, body) of a handed-off history read: the router's memo, else ONE build per memo key at a
    time across the leader's hand-off threads (the others wait for it and share it); a failed build is never shared."""
    from api.routers import bars as rb
    key = rb._history_memo_key(ticker, tf, bars, v, d, accept_encoding)
    hit = rb._history_memo_get(key)
    if hit is not None:
        return hit[2], [(k, x) for k, x in hit[3] if k.lower() not in _HOP_HEADERS], bytes(hit[4])
    with _hist_flights_lock:
        fl = _hist_flights.get(key)
        mine = fl is None
        if mine:
            fl = _hist_flights[key] = {"ev": threading.Event(), "out": None}
    if not mine:
        if fl["ev"].wait(HANDOFF_FLIGHT_WAIT_S) and fl["out"] is not None:
            return fl["out"]
        mine = True                                    # the build failed or outran the wait: build our own
        fl = {"ev": threading.Event(), "out": None}
    try:
        resp = rb.gzip_with_length(rb.serve_bars_history(ticker, tf, bars, v, d), accept_encoding)
        try:
            rb._history_memo_put(key, resp)
        except Exception:  # noqa: BLE001 - the memo is an optimisation
            pass
        out = (resp.status_code, [(k.decode("latin-1"), x.decode("latin-1")) for k, x in resp.raw_headers
                                  if k.decode("latin-1").lower() not in _HOP_HEADERS], bytes(resp.body))
        fl["out"] = out
        return out
    finally:
        fl["ev"].set()
        with _hist_flights_lock:
            if _hist_flights.get(key) is fl:
                _hist_flights.pop(key, None)


def serve_for_follower(path_qs: str, spent_s: float = 0.0, accept_encoding: str = ""):
    """The leader's answer to a follower's handed-off bars request: (status, [(header, value)], body), produced by
    the same functions and the same parameter rules as the public routes. `spent_s` is what the follower already
    spent of the edge's budget, so the sum of every wait still fits the 8 s abort."""
    import json as _json
    from urllib.parse import parse_qs, unquote, urlsplit
    from fastapi import HTTPException
    from fastapi.encoders import jsonable_encoder
    from starlette.responses import Response as _Resp
    from api.routers.bars import gzip_with_length, serve_bars_history, serve_bars_http
    from api.services import bars_fetch as _bf

    def _json_answer(code, obj, extra=()):
        return code, [("Content-Type", "application/json"), *extra], _json.dumps(jsonable_encoder(obj)).encode()

    u = urlsplit(path_qs)
    q = {k: v[-1] for k, v in parse_qs(u.query, keep_blank_values=True).items()}
    parts = u.path.split("/")
    if len(parts) > 3 and parts[1] == "internal":
        try:
            got = _coin_for_follower(parts, q, min(60000, max(1, int(q.get("bars") or 200))))
        except Exception as e:  # noqa: BLE001 - the follower then answers itself
            _log.warning("[bars-api] coin hand-off %s failed: %s", parts[2], type(e).__name__)
            return _json_answer(500, {"detail": "Internal Server Error"})
        if got is None:
            return _json_answer(404, {"detail": "Not Found"})
        return got.status_code, [(k.decode("latin-1"), v.decode("latin-1")) for k, v in got.raw_headers
                                 if k.decode("latin-1").lower() not in _HOP_HEADERS], bytes(got.body)
    if len(parts) != 4 or parts[1] != "api" or parts[2] not in ("bars", "bars-history") or not parts[3]:
        return _json_answer(404, {"detail": "Not Found"})
    ticker, history = unquote(parts[3]), parts[2] == "bars-history"
    try:
        bars = int(q.get("bars") or (60000 if history else 200))
        warm = int(q.get("warm") or 0)
    except ValueError:
        return _json_answer(422, {"detail": "bars/warm must be integers"})
    if not 1 <= bars <= 60000:
        return _json_answer(422, {"detail": "bars out of range"})
    tf = q.get("tf") or "D"
    if _pair_is_webs(ticker):
        out = _pair_handed_to_web(ticker)
    else:
        _bf._req_ctx.budget_spent = max(0.0, float(spent_s or 0.0))
        try:
            if history:
                # The origin entry's answer (`serve_bars_history_origin`): the same build, gzipped by the member's
                # Accept-Encoding (forwarded by the follower), through the router's own MEMO and a hand-off
                # SINGLE-FLIGHT keyed like it (review F2: during a swap every follower history read lands here).
                return _history_for_follower(ticker, tf, bars, q.get("v", ""), q.get("d", ""), accept_encoding)
            else:
                _rr = int(q.get("rth_rows") or 0) if str(q.get("rth_rows") or "0").isdigit() else 0
                out = serve_bars_http(ticker, tf, bars, since=q.get("since", ""), to=q.get("to", ""), warm=warm,
                                      session=q.get("session", ""), **({"rth_rows": _rr} if _rr > 0 else {}))
        except HTTPException as e:
            return _json_answer(e.status_code, {"detail": e.detail}, tuple((e.headers or {}).items()))
        except Exception as e:  # noqa: BLE001 - what the public route would answer: a 500, never a hung hand-off
            _log.warning("[bars-api] leader hand-off %s failed: %s", u.path, e)
            return _json_answer(500, {"detail": "Internal Server Error"})
        finally:
            _bf._req_ctx.budget_spent = 0.0
    if isinstance(out, _Resp):
        headers = [(k.decode("latin-1"), v.decode("latin-1")) for k, v in out.raw_headers
                   if k.decode("latin-1").lower() not in _HOP_HEADERS]
        return out.status_code, headers, bytes(out.body)
    return _json_answer(200, out)


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    _install_log_redaction()   # filter on the handlers basicConfig just made
    # Quiet httpx/httpcore like web and worker do (api/main.py). At INFO httpx
    # logs every request URL, and the Massive URLs carry `apiKey=` in the query
    # string, so this tier was writing the provider key into its logs.
    for _noisy in ("httpx", "httpcore"):
        logging.getLogger(_noisy).setLevel(logging.WARNING)
    # Extract/install onto the 50GB VOLUME, not the small ephemeral /tmp (a big
    # extract there was a suspected silent-kill cause). Set in-process so it also
    # overrides any mangled Railway TMPDIR value.
    try:
        import tempfile
        _tmp = os.path.join(_DATA_DIR, "tmp")
        os.makedirs(_tmp, exist_ok=True)
        # ⭐ Set BOTH the env vars AND tempfile.tempdir directly. tempfile CACHES its
        # dir on first use (during imports, before main runs) → the env var alone was
        # ignored and the ~GB snapshot download went to the tiny ephemeral /tmp →
        # "[Errno 28] No space left on device" after 78s. Setting tempfile.tempdir
        # overrides the cache so download_snapshot's mkdtemp uses the 50GB volume.
        os.environ["TMPDIR"] = _tmp
        os.environ["TEMP"] = _tmp
        os.environ["TMP"] = _tmp
        tempfile.tempdir = _tmp
    except Exception as e:  # noqa: BLE001
        _log.warning("[bars-api] could not set volume TMPDIR (%s): %s", _DATA_DIR, e)
    # The DB install runs in a background thread from the lifespan (AFTER uvicorn
    # binds the port), so the container passes Railway's readiness check immediately.
    port = int(os.environ.get("PORT", "8080"))
    from api.services import bars_api_roles
    n = bars_api_roles.workers()
    if n > 1:
        # One listening socket, N processes (uvicorn's supervisor spawns them and replaces one that dies);
        # each builds the app itself through the factory and elects its role in the lifespan.
        _log.info("[bars-api] starting %d worker processes on one socket (BARS_API_WORKERS)", n)
        uvicorn.run("api.bars_api_main:_build_worker_app", factory=True, workers=n, host=_listen_host(),
                    port=port, log_level="info", timeout_graceful_shutdown=5, access_log=_access_log())
        return
    uvicorn.run(_build_app(), host=_listen_host(), port=port, log_level="info",
                timeout_graceful_shutdown=5, access_log=_access_log())


def _access_log() -> bool:
    """uvicorn's per-request access line, OFF unless BARS_API_ACCESS_LOG_ENABLED=1 (2026-11-28). Every process
    writes it synchronously from its event loop to one shared stdout, which Railway rate-limits (~500 lines/s per
    replica): at 500 members (~1,500 req/s) a blocked stdout would stall every request OUTSIDE its handler (the bench's
    night run measured seconds of exactly that). Railway's own HTTP logs carry each request's path, status and
    duration (`railway logs --http`), and a slow answer still logs itself (`[bars-slow]`, api/routers/bars.py)."""
    return os.environ.get("BARS_API_ACCESS_LOG_ENABLED") == "1"


def _listen_host() -> str:
    """The listen address: all interfaces in production (Railway routes to it). The capacity replay sets
    BARS_API_LISTEN_HOST=127.0.0.1 so a sandboxed run on the dev box is never reachable from the LAN."""
    return (os.environ.get("BARS_API_LISTEN_HOST") or "0.0.0.0").strip() or "0.0.0.0"


def _build_worker_app() -> FastAPI:
    """The app of ONE worker process of several (uvicorn factory). A spawned worker never ran `main()`, so it
    sets up the same logging first (root INFO, httpx quiet, credential redaction on the new handlers)."""
    if not logging.getLogger().handlers:
        logging.basicConfig(level=logging.INFO)
        _install_log_redaction()
        for _noisy in ("httpx", "httpcore"):
            logging.getLogger(_noisy).setLevel(logging.WARNING)
    return _build_app()


if __name__ == "__main__":
    main()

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
import time
from typing import Optional

_log = logging.getLogger("uvicorn.error")

ENV_ON = "WEB_JOBS_PROCESS"
ENV_MOVED = "WEB_JOBS_MOVED"
ENV_KEEP = "WEB_JOBS_KEEP"

#: name -> (starter as "module:function", why it may run outside the leader). A starter takes no arguments, returns at
#: once (it starts its own thread or loop) and never imports api.main. A task joins only with its reader proven: every
#: request-side reader reads what the producer PERSISTS, never only what it holds in memory (stage 2 rails,
#: tests/test_web_jobs_process.py).
MOVABLE: dict[str, tuple[str, str]] = {
    "flow_conviction_refresh": (
        "api.flow_summary:start_warmer_if_enabled",
        "the conviction board's 45 s warmer: it persists every board to FLOW_CONVICTION_CACHE_FILE, and the "
        "request path reads that file when the producer is elsewhere (computes itself only if it goes stale)"),
    "options_oi_market": (
        "api.services.options_analytics.oi_market:start_in_jobs",
        "the OIC market lists' pair scan: it persists every build (OI_MARKET_PERSIST_DIR, #3468), and the request "
        "path loads that file and never starts a scan while the producer is elsewhere"),
    # Stage 3 (2026-12-01): the two producers next in the leader's CPU ranking.
    "group_stats_build": (
        "api.services.group_stats:start_in_jobs",
        "GRP / GRPS's evening build (40-46% of a core on the leader, 1,349 s of CPU): it writes group_stats_v1.json "
        "atomically, every other process re-reads that file when its (mtime, size) changes, and the leader builds "
        "only as the G1 fallback once the jobs process is PRODUCER_GRACE_S overdue or marked a failure"),
    # 2026-12-01: the members' watchlists/tags for bars-api's 1m epoch pre-cover seed. Its only output is a POST to
    # bars-api; nothing on web's request path reads anything it holds.
    "m1_seed_push": (
        "api.services.bars_m1_seed_push:start_web_loop",
        "the 1m seed's member list: one auth.db query every 10 min, POSTed to bars-api (/internal/live-1m/seed); no "
        "reader on web's request path, so it may run in any process that can read auth.db (the same volume)"),
    # 2026-12-01: the members' watchlists/tags published to R2 for the worker (its own auth.db is a stale copy).
    # Its only output is an R2 object the WORKER reads; nothing on web's request path reads it.
    "member_list_publish": (
        "api.services.member_list:start_publisher",
        "the member list for the worker: one auth.db query every 10 min, written to R2 (member_lists.json); no "
        "reader on web's request path, so any process that can read auth.db (the same volume) may run it"),
    # 2026-12-01: the /chart hot-chart warm (the largest named work in the leader's generic pools). Its renders reach
    # the leader's slash command through the PNG cache's copy on the volume (discord_chart_cache._disk_*), and the
    # demand it warms through the hot set on the volume (discord_chart_hotset.load_shared).
    "discord_chart_hot_warm": (
        "api.services.discord_chart_warm:start_in_jobs",
        "re-renders what members keep asking /chart for: every render is written to the volume "
        "(discord_chart_cache, atomic, byte-bounded, same TTL) and the leader's slash command reads it on a memory "
        "miss; the demand comes from the hot set the leader writes to the volume (discord_chart_hotset)"),
    # 2026-12-01: the bars watchdog (6.7% of a core on the leader). Read-only of bars; its sweep resolves through
    # api.services.priority_tickers and its hot-set alert reads the leader's viewed set from the volume.
    "bars_continuous_audit": (
        "api.services.bars_continuous_audit:start_in_jobs",
        "the bars freshness watchdog + audit sweeps: it reads the bars store and the cached payloads and writes only "
        "audit reports, audit_runs rows and health alerts; its priority tickers come from wire data / auth.db "
        "(priority_tickers) and its hot set from the leader's file on the volume (hot_intraday_tickers.json); the "
        "leader's loop skips its passes while the jobs process has it"),
    "company_news_percompany": (
        "api.services.news.ingest:start_percompany_in_jobs",
        "the per-company SEC + tweet-store news sweep (every 20 min): it writes only company_news.db (SQLite, "
        "WAL), which every reader reads on every call; one body (`ingest.percompany_sweep`) for both processes"),
    # 2026-12-01: the calendar's earnings enrichment re-warm (~23 of 25 thread-dump samples of the leader sat in it).
    # Its payloads reach the leader's request path through the volume (calendar_enrichment_store), and the weeks it
    # needs are the ones the leader built and persisted there: the jobs process never builds a week.
    "calendar_enrichment_rewarm": (
        "api.services.calendar_enrichment_warm:start_in_jobs",
        "the calendar enrichment re-warm (every 240 s): every payload it computes is written to the volume per date "
        "(atomic, bounded, the same TTL on the wall clock) and the leader's request path reads it on a memory miss "
        "before it builds; the week's reporters come from the weeks the leader persists (calendar._persist_week), "
        "and the leader keeps the +/-2 weeks built while the jobs process has the task (rewarm_neighbour_weeks)"),
    # 2026-12-08 (infrastructure plan phase 0): the 5-minute FMP news poll. news/store.py writes were the most frequent
    # named work in the leader's generic pools in the production [cpu-probe] samples of 12-08 (9 of ~30).
    "company_news_fmp": (
        "api.services.news.ingest:start_fmp_in_jobs",
        "the 5-minute FMP latest-news poll: it writes only company_news.db (SQLite, WAL), which every reader reads on "
        "every call; one body (`ingest.fmp_poll`) for both processes"),
    # 2026-12-08 (infra-for-scale phase 0): two RTH producers whose output was only in the leader's memory.
    "market_tide_rth_warm": (
        "api.services.options_analytics.market_tide:start_in_jobs",
        "Market Tide's RTH rebuild (about once per TTL_S): each scope's answer and the extras of the same build are "
        "written atomically to <DATA_DIR>/market_tide/; every reader (/market-tide, /sectors, /minute, multi-leg and "
        "block trades) goes through market_tide.get, which serves that file and builds only once it is "
        "PRODUCER_GRACE_S old; the tape is read from flow-worker (FLOW_READS_PROXY_ENABLED), not the leader"),
    "theme_index_prewarm": (
        "api.services.theme_index:start_in_jobs",
        "the thematic indexes' history pass (every 15 min): each theme's base is written atomically to "
        "<DATA_DIR>/theme_index/ and /api/theme-index/{slug} reads it (mtime-checked), adding today's candle from "
        "the leader's snapshot on read; the leader rebuilds a base only once it is PRODUCER_GRACE_S old"),
    # 2026-12-08: the breadth live tip (56% of the leader's time, 1.66 s every 2 s) AND the minute sample (~27 s a
    # minute), one name: the sampler records the tip's own read, in the tip's process.
    "breadth_live_tip": (
        "api.services.breadth_tip:start_in_jobs",
        "the 2 s breadth tip + the minute sample: the tip's row goes to breadth_tip.db, the candles to "
        "breadth_minute_bars.db, the path / OHLC / custom frames to their SQLite stores (WAL), and every live read "
        "to breadth_live_share.pkl (atomic), which the leader's live routes, drill and universes read on a change "
        "(breadth_live.adopt_shared; it computes only once that copy is PRODUCER_GRACE_S past its TTL); the "
        "universes' state + anchor come from the leader's compute through the volume (adopt_tip_state)"),
    # 2026-12-09 (Journal workspace, 1d): a NEW task, born here. It never ran on the leader, so there is no leader
    # copy to step aside: with the jobs process off, the nightly 03:10 run is what computes these rows.
    "j2_excursion_catchup": (
        "api.services.journal_two.excursion_jobs:start_catchup_in_jobs",
        "best and worst move for trades closed in the last 5 days, every 20 min in the session: each result is a "
        "j2_trade_excursions row in auth.db (WAL, short writes), and every reader reads that table"),
    # 2026-12-10: a NEW task, born here. With the jobs process off, a report waits for the record's own 15-minute window.
    "earnings_live": (
        "api.services.earnings_live:start_in_jobs",
        "report night: one vendor call a minute finds who has reported, and each such company's earnings record is "
        "rebuilt into fundamentals_tables.db (SQLite, WAL) with the changed list beside it; a web process drops its "
        "own copy of a record the list says is older (earnings_intel._superseded)"),
    # 2026-12-10: a NEW task, born here.
    "earnings_pack": (
        "api.services.earnings_pack:start_in_jobs",
        "every company's earnings record for the browser to hold: records into fundamentals_tables.db (SQLite, WAL), "
        "the pack into R2, which the request path reads (earningspack_router)"),
    # 2026-12-23: the 05:00 ET scan sweep + its boot catch-up. On the leader it froze the event loop 1-2 s every 6-10 s
    # from 05:00 to 09:00 ET, and every deploy started it over.
    "scan_sweep": (
        "api.services.screener.scan_sweep_jobs:start_in_jobs",
        "the nightly member-scan sweep and its boot catch-up, in a child process of the jobs process: it reads the "
        "definitions, the bars store and the screener snapshot and writes scan_hits / scan_coverage / scan_refused "
        "(SQLite), which every reader reads on every call; the leader's jobs step aside at run time"),
    # 2026-12-23: moved off the leader the day after it was added there.
    "tweet_own_pages": (
        "api.services.tweet_poller:start_own_pages_in_jobs",
        "our own X accounts' pages, six times a day: it writes only the tweet store (SQLite, WAL), which every reader "
        "reads on every call; what it spends is added to the leader's under one lock (twitterapi_io.SharedBudget)"),
    # 2026-12-23: a NEW task, born here (help and feedback, Release 1). It was never an APScheduler job: with the jobs
    # process off, the leader runs the same loop (api/main.py).
    "support_digest": (
        "api.services.support_digest:start_in_jobs",
        "the support inbox's 08:00 ET digest and 16:30 ET overdue alarm: on a weekday, two auth.db reads, one Discord "
        "post and a push per admin, once per ET day by a row in auth.db (support_digest_runs); no request path reads "
        "anything this process holds (the admin's own digest is built live from the same tables); and the 03:00 ET "
        "delete of report pictures 180 days after their conversation closed (rows in auth.db and files on the shared "
        "volume, read by request paths on every call)"),
    # 2026-12-24: a NEW task, born here.
    "split_read_scale": (
        "api.services.split_read_scale:start_in_jobs",
        "the nightly proof of which stored days are on the scale of before a split: it reads bars.db and writes only "
        "<DATA_DIR>/split_read_scale.json (atomic), which the store's read door looks at once a minute in every process"),
    # 2026-12-25: 10 million rows in 12 minutes on the leader, beside every member request, for over an hour a day.
    "darkpool_flatfile": (
        "api.darkpool_flatfile_jobs:start_in_jobs",
        "every stock's dark-pool prints from the vendor's day file, in a child process of the jobs process: it writes "
        "darkpool.db only (SQLite, WAL), which every reader reads on every call or on a change of its row count"),
    # 2026-12-28: a NEW task, born here. Each restart had the first member's request fetch and rank all of this instead.
    "options_log_kept": (
        "api.services.research.options_log_kept:start",
        "the options log's newest screen files and its rankings, looked at every 10 min: files in "
        "<DATA_DIR>/options_log_kept/ named by kept.json (atomic), which every web process reads when it is replaced; "
        "with nothing kept the leader mirrors the log itself, as it did"),
    # 2026-12-29: a NEW task, born here.
    "screener_chart_prices": (
        "api.services.screener.chart_prices:start",
        "the nightly look at where this pod's stored daily prices are not the chart's: it asks bars-api, reads bars.db and "
        "writes only <DATA_DIR>/screener_chart_prices.db (WAL), which every web process reads"),
    # 2026-12-29: a NEW task, born here.
    "trade_alert_watch": (
        "api.services.trade_alert_watch:start_in_jobs",
        "the Discord trade alerts' stops, looked at every 10 s in market hours with one vendor call, and a private note "
        "after the close: what it reads and marks is trade_alerts.db (SQLite, WAL), which the leader's commands read on "
        "every call; what it says goes out through Discord"),
}

#: Tasks that move BY CODE (2026-12-08): with the jobs process on (WEB_JOBS_PROCESS=1) each of these runs there as if
#: WEB_JOBS_MOVED named it, so a move ships as one reviewed change instead of a hand edit of a Railway variable.
#: WEB_JOBS_KEEP=name,name keeps any task (listed here or in WEB_JOBS_MOVED) on the leader: the kill switch.
MOVED_BY_DEFAULT: tuple[str, ...] = ("company_news_fmp", "market_tide_rth_warm", "theme_index_prewarm", "breadth_live_tip",
                                      "j2_excursion_catchup", "earnings_live",
                                      "earnings_pack", "scan_sweep", "tweet_own_pages", "support_digest",
                                      "split_read_scale", "darkpool_flatfile", "options_log_kept",
                                      "screener_chart_prices", "trade_alert_watch")

#: True in the jobs process only (api/jobs_main.py sets it before any starter runs).
in_jobs_process = False

_warned: set = set()
_warn_lock = threading.Lock()


def enabled() -> bool:
    return os.environ.get(ENV_ON, "") == "1"


def kept() -> set[str]:
    """The task names WEB_JOBS_KEEP holds on the leader."""
    return {n.strip() for n in (os.environ.get(ENV_KEEP) or "").split(",") if n.strip()}


def moved() -> list[str]:
    """The movable task names the jobs process takes: WEB_JOBS_MOVED's in listed order, then MOVED_BY_DEFAULT's, less
    WEB_JOBS_KEEP's (none when the process switch is off)."""
    if not enabled():
        return []
    keep = kept()
    out = []
    for raw in (os.environ.get(ENV_MOVED) or "").split(",") + list(MOVED_BY_DEFAULT):
        name = raw.strip()
        if not name or name in keep:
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
    """The leader (or the single process) runs `name` unless the jobs process has it; and ALSO once the tasks were
    handed back (`handed_back()`: the supervisor gave up, or the leader took the jobs lock after it stayed free)."""
    return name not in moved() or handed_back()


def jobs_runs(name: str) -> bool:
    return name in moved() and not handed_back()


def produces_here(name: str) -> bool:
    """Whether THIS process produces task `name`: the jobs process for what it took, every other process (the leader,
    a follower, the single process) for what it did not. A request-side reader that is not the producer reads what the
    producer persisted and never starts the work itself."""
    return jobs_runs(name) if in_jobs_process else leader_runs(name)


def starter(name: str):
    """The callable that starts task `name` (imported from its own module, never api.main)."""
    import importlib
    mod, fn = MOVABLE[name][0].split(":", 1)
    return getattr(importlib.import_module(mod), fn)


# ── the jobs process's own lock: exactly one, even if a parent ever started two ───────────────────────────────────
_lock_fh = None


def lock_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), ".web-jobs.lock")


def _try_flock(p: str):
    """The jobs lock's file, locked without waiting, or None when another process holds it."""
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
        return None
    return fh


def take_lock(path: Optional[str] = None, wait_s: float = 0.0) -> bool:
    """Take the jobs lock (retrying up to `wait_s`, so the leader's brief probe never turns a start away); the handle
    stays open for the life of the process. Whoever holds it runs the moved tasks: the jobs process, or the leader
    after a hand-back. Never both."""
    global _lock_fh
    if _lock_fh is not None:
        return True
    p = path or lock_path()
    deadline = time.monotonic() + max(0.0, wait_s)
    while True:
        fh = _try_flock(p)
        if fh is not None:
            _lock_fh = fh
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.1)


def lock_free(path: Optional[str] = None) -> bool:
    """A non-blocking probe: True when NO process holds the jobs lock (taken and released at once). False in the
    process that holds it."""
    if _lock_fh is not None:
        return False
    fh = _try_flock(path or lock_path())
    if fh is None:
        return False
    fh.close()                                   # closing the handle releases the lock (flock and msvcrt alike)
    return True


# ── the hand-back (stage 2; review of #3480, S1): a task named in WEB_JOBS_MOVED never stays OFF at runtime ────────
#: The leader takes the moved tasks back when the supervisor wrote `.web-jobs.gaveup`, or when the jobs lock stayed
#: free this long. It must outlast the longest legitimate gap with no holder: the supervisor's longest backoff (60 s)
#: plus a child's spawn and imports (allowed 30 s). A plain "free right now" probe is true during every boot and every
#: restart backoff, and the leader would then run the task beside the child that comes back.
HANDBACK_FREE_S = 120.0
HANDBACK_POLL_S = 5.0

_handbacks: dict = {}                            # name -> the leader-side start for that task
_handback_lock = threading.Lock()
_watch_started = False
took_over = False                                # read by the tests


def gaveup_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), ".web-jobs.gaveup")


def handback_path() -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), ".web-jobs.handback")


def handed_back() -> bool:
    """The moved tasks are back on the leader for the rest of this deploy (a marker file: every process reads it)."""
    return os.path.exists(gaveup_path()) or os.path.exists(handback_path())


def _touch(p: str, text: str) -> None:
    try:
        os.makedirs(os.path.dirname(p) or ".", exist_ok=True)
        tmp = f"{p}.tmp-{os.getpid()}"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, p)
    except OSError as e:
        _log.warning("[jobs-split] could not write %s: %s", p, e)


def mark_gave_up(reason: str) -> None:
    """The supervisor's last word: its child will not be restarted, so the leader takes the tasks back."""
    _touch(gaveup_path(), f"{time.time():.0f} {reason}\n")


def clear_markers() -> None:
    """serve_dual's parent, before any worker starts: a new deploy starts with the tasks where WEB_JOBS_MOVED says."""
    for p in (gaveup_path(), handback_path()):
        try:
            os.remove(p)
        except OSError:
            pass


def on_handback(name: str, start) -> None:
    """Register the leader's own start for task `name`, run once if the task is handed back."""
    with _handback_lock:
        _handbacks[name] = start


def take_over(reason: str) -> bool:
    """The leader takes the moved tasks back. It takes the jobs lock FIRST, so no jobs process can run them beside it,
    then or later; writes the marker every process reads; then starts each registered task. False, and nothing
    started, while a jobs process still holds the lock."""
    global took_over
    if not take_lock():
        return False
    _touch(handback_path(), f"{time.time():.0f} pid={os.getpid()} {reason}\n")
    took_over = True
    _log.warning("[jobs-split] the leader takes back %s: %s", moved(), reason)
    with _handback_lock:
        starts = [(n, _handbacks[n]) for n in moved() if n in _handbacks]
    for name, start in starts:
        try:
            start()
        except Exception as e:  # noqa: BLE001 - one task's failure never stops the others
            _log.warning("[jobs-split] %s failed to start on the leader: %s: %s", name, type(e).__name__, e)
    return True


def watch_once(state: dict, now: Optional[float] = None) -> bool:
    """One look by the leader's watch (every HANDBACK_POLL_S). True once the tasks were taken back."""
    now = time.monotonic() if now is None else now
    if not moved() or took_over:
        return took_over
    if os.path.exists(gaveup_path()):
        return take_over("the supervisor gave up")
    if not lock_free():
        state["free_since"] = None
        return False
    if state.get("free_since") is None:
        state["free_since"] = now
    if now - state["free_since"] >= HANDBACK_FREE_S:
        return take_over(f"no jobs process held the lock for {HANDBACK_FREE_S:.0f} s")
    return False


def start_handback_watch() -> bool:
    """The LEADER only (api/main.py, beside the scheduler): watch for a jobs process that is gone. Nothing when no
    task is moved."""
    global _watch_started
    if not moved() or _watch_started:
        return False
    _watch_started = True

    def _loop():
        state: dict = {}
        while True:
            time.sleep(HANDBACK_POLL_S)
            try:
                if watch_once(state):
                    return
            except Exception as e:  # noqa: BLE001 - the watch never dies on one bad look
                _log.warning("[jobs-split] hand-back watch: %s: %s", type(e).__name__, e)

    # bars-api reaches this module (the audit move, #3620): its spawns leave the serving CPU (bars_spawn_census)
    from api.services import bars_cpu_pin as _cpu_pin
    threading.Thread(target=_cpu_pin.bg(_loop), name="web-jobs-handback", daemon=True).start()
    return True


def _release_for_tests() -> None:
    global _lock_fh, took_over, _watch_started
    took_over = False
    _watch_started = False
    _handbacks.clear()
    if _lock_fh is not None:
        try:
            _lock_fh.close()
        except OSError:
            pass
    _lock_fh = None
    _warned.clear()

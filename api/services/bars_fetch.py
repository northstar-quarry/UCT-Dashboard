"""OHLCV bar fetch/cache helpers — shared by the bars router and the worker service.

All actual fetch/cache/dedup logic lives here so the upcoming worker service
(api/worker_main.py) can import it without dragging in FastAPI router decorators.

8 timeframes: 1min, 5min, 15min, 30min, 60min, Daily, Weekly, Monthly
Intraday: Massive API primary → FMP fallback → yfinance fallback
Daily/Weekly: Massive API via get_agg_bars()
Monthly: Massive daily bars resampled to monthly

Cache hierarchy:
  1. In-memory TTLCache     (<1 ms  — hot path)
  2. SQLite bar store       (<5 ms  — persistent across redeploys, delta-updated)
  3. Disk cache             (<20 ms — legacy fallback during SQLite cold-start)
  4. Massive API delta      (<1 s   — only new bars since last stored ts)
  5. Massive API full       (4-8 s  — first-ever fetch for a ticker)

Request deduplication: if N concurrent requests arrive for the same
(ticker, tf, bars) while a Massive call is in-flight, all waiters
share the result of a single API call instead of stampeding.
"""
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)
import bisect
import json as _json
import math
import os as _os
import threading as _threading
import time as _time
from time import monotonic as _monotonic  # (the derive peer stamp's age: never a pinned `_time`)
from datetime import datetime, timedelta, timezone
from operator import itemgetter as _itemgetter, sub as _op_sub
from zoneinfo import ZoneInfo as _ZI
from fastapi import HTTPException, Request
# ORJSONResponse serializes ~7-8x faster than the stdlib JSONResponse (measured:
# 4.9ms->0.6ms at 5000 bars, 18.9ms->2.6ms at 20000) on the SINGLE shared web
# event loop, and produces ~14% smaller bytes. It also emits `null` for any
# NaN/Inf, whereas stdlib json emits the INVALID `NaN`/`Infinity` tokens that
# crash the browser's JSON.parse and blank the whole chart — so a non-finite
# OHLC degrades to a droppable null bar instead of a fatal parse error (a
# correctness bonus on top of the speed). Aliased as JSONResponse so every
# existing bars-serving call site upgrades with no other change; the constructor
# signature (content/status_code/headers) is identical.
# ⭐ (2026-11-27) ...and LAZY: `PayloadResponse` IS an ORJSONResponse that keeps its payload
# dict and renders on first read of `.body`. The /api/bars router reads the dict
# (`bars_payload.payload_of`) and serializes the finished answer ONCE; an in-process caller
# that reads `.body` gets exactly the bytes it got before. See api/services/bars_payload.py.
from api.services.bars_payload import PayloadResponse as JSONResponse
from api.services.nyse_calendar import (
    NYSE_HOLIDAYS_YYYYMMDD as _NYSE_HOLIDAYS_YYYYMMDD_LEAF,
)
from api.services.cache import TTLCache as _TTLCache, cache
from api.services import bars_disk_cache as disk_cache
from api.services import bars_sqlite as _sqlite
# ⛔⛔ SEVERAL bars-api PROCESSES (BARS_API_WORKERS > 1, review of #2962 H1 + M1): every cap and single-flight map
# below is a per-process object, so with N processes each "global" limit would be N times larger and the
# followers would write the store the leader swaps. In a FOLLOWER they are leader-only (`bars_api_roles`): the
# first claim raises `LeaderOnly` and the route hands the whole request to the leader, where the caps exist ONCE.
# One process: plain semaphores / dicts / sets, exactly as before.
from api.services import bars_api_roles as _roles
from api.services.massive import _get_client, _REST_BASE, to_polygon_symbol
# ⛔ SECURITY (2026-11-10): every service that imports this module (bars-api,
# worker, flow-worker, web) talks to Massive with `apiKey=` in the query string;
# httpx logs request URLs at INFO and HTTPStatusError text carries the URL. Install
# the process-wide record redactor on import (idempotent) so no importer can leak
# the key by forgetting to; the explicit `_redact_log` calls cover print()/text.
from api.services.log_redaction import install as _install_log_redaction, redact as _redact_log
_install_log_redaction()

# ── Serve-layer diagnostics (Server-Timing) ──────────────────────────────────
# Which cache tier served the request, so a slow bars response is diagnosable in
# prod (cold upstream fetch vs inflight-wait vs a warm hit that got unlucky) — the
# cold path was previously UNMEASURED (all prod latency samples were warm
# megacaps). The router reads this per-request and emits it on a Server-Timing
# header. Thread-local: each request runs on one anyio thread; reset at entry.
_serve_diag = _threading.local()


def _mark_serve(layer: str) -> None:
    _serve_diag.layer = layer


def get_serve_layer() -> str:
    return getattr(_serve_diag, "layer", "unknown")


# ── Fine-grained serve-phase timing (Server-Timing sub-metrics) ───────────────
# BEHAVIOR-NEUTRAL diagnostic: records elapsed-ms checkpoints inside the serve
# path so a slow first-view (the "obscure long tail takes 2-5s" report) can be
# localised to the exact phase — SQLite read vs synchronous provider fetch vs
# format vs bg-spawn — instead of guessed at. Thread-local, reset at inner entry,
# emitted by the router on the Server-Timing header. No control-flow effect.
def _time_reset() -> None:
    _serve_diag.t0 = _time.perf_counter()
    _serve_diag.marks = []


def _time_ck(label: str) -> None:
    t0 = getattr(_serve_diag, "t0", None)
    if t0 is None:
        return
    try:
        _serve_diag.marks.append((label, (_time.perf_counter() - t0) * 1000.0))
    except Exception:
        pass


def get_serve_marks() -> list:
    return list(getattr(_serve_diag, "marks", []))


# ── Stored price precision ────────────────────────────────────────────────────
# 🔴 EVERY STORED PRICE WAS ROUNDED TO 2 DECIMALS, AT SEVEN PROVIDER BOUNDARIES,
# AND ON A SUB-DOLLAR NAME THAT IS THE DOMINANT ERROR. Confirmed in the artifact
# 2026-08-09: 0 of 17,144,361 daily bars carried more than 2 places. Against
# Yahoo on the same sessions:
#     CAN  2026-06-16   ours 0.34  vendor 0.345   1.449%
#     DEFT 2026-06-26   ours 0.49  vendor 0.485   1.031%
#     GETY 2026-06-18   ours 0.61  vendor 0.605   0.826%
# A half-cent is ~1.7% of a $0.29 stock, and it propagates into `chg_pct_1d`,
# `gap_pct`, `adr_pct` and every MA-distance column — including the screener's
# `adr_pct < 4% ⇒ LOW_ADR` HARD GATE, which is applied to exactly these names. So
# the rounding was not cosmetic: it changed which stocks a member is shown.
#
# ⭐ WHY 4 AND NOT "NONE", AND WHY IT IS A CONSTANT. Rounding at all exists so a
# refetch of the same bar is byte-stable — providers round-trip through float32
# (~4e-8 relative), and without a fixed precision every delta would rewrite rows
# that did not change. 4 is not a new taste: `bars_sanitize.scale_bar` has always
# written split-adjusted prices at 4 places, so a HEALED bar and a FETCHED bar now
# land on the same digits instead of differing by a rounding step — which is the
# same split-brain, one decimal down. US equities quote sub-dollar names in
# $0.0001 increments, so 4 is the tape's own grain.
#
# ⛔ ONE NAME, SEVEN SITES, AND THE RAIL COUNTS THEM. A precision applied at six
# of seven boundaries is worse than 2dp everywhere: it makes the store's grain
# depend on WHICH provider answered. `tests/test_bar_price_precision.py` derives
# the site list from this module's AST and fails on a literal `round(x, 2)`
# reappearing anywhere in it.
from api.services.price_grain import PRICE_DP  # noqa: E402 - the ONE value (price_grain.py: stream-ingest reads it there)


def _px(value) -> float:
    """One price, at the store's declared precision."""
    return round(float(value), PRICE_DP)


def same_price(a, b) -> bool:
    """Two prices the store's grain cannot tell apart: within half a PRICE_DP tick (a stored 5th decimal beside its
    own rounding, 0.82675 beside 0.8268; a raw 0.270001 beside 0.27). The one definition (`bars_15m_from_5m`,
    `bars_sqlite._restates`)."""
    return abs(float(a) - float(b)) <= 0.5 * 10 ** -PRICE_DP + 1e-9


def _safe_volume(value) -> int:
    """A provider volume as a non-negative int. None / NaN / junk → 0, never a raise.

    ⛔ ONE NULL VOLUME USED TO DROP A WHOLE DELTA. `int(b.get("v", 0))` only defaults
    on a MISSING key; a present `None` raised TypeError (and a NaN ValueError) inside a
    list comprehension, so the whole fetched window — every bar of it — was lost to the
    caller's `except`, and the tail stayed stale until the next poll hit the same bar."""
    try:
        f = float(value)
    except (TypeError, ValueError):
        return 0
    if f != f or f < 0 or f == float("inf"):
        return 0
    return int(f)


def _massive_bar_row(bar) -> dict | None:
    """One raw Massive agg (`t` in ms) → a store row, or None for an unusable bar.

    Per-bar, so a single malformed agg (null price, missing key) is skipped instead of
    raising out of the loop and discarding every other bar in the delta."""
    try:
        return {
            "t": int(bar["t"] / 1000),
            "o": _px(bar["o"]), "h": _px(bar["h"]),
            "l": _px(bar["l"]), "c": _px(bar["c"]),
            "v": _safe_volume(bar.get("v")),
        }
    except (KeyError, TypeError, ValueError, AttributeError):
        return None


# ── In-flight deduplication ───────────────────────────────────────────────────
# Prevents N concurrent requests for the same key from each making a separate
# Massive API call.  The first thread that arrives becomes the "fetcher" and
# sets the result into cache; all others wait on an Event and read from cache.
_inflight: dict[str, _threading.Event] = _roles.LeaderOnlyDict(what="single-flight fetch")
_inflight_lock = _threading.Lock()

# Bounded concurrency for the SWR background delta-fetch threads ("bars-bg").
# Root cause of the 2026-06-10 thread burst: each stale chart request spawned
# an UNBOUNDED daemon thread. The per-key _inflight guard only stops duplicates
# for the SAME (ticker,tf); under market-hours load there are hundreds of
# distinct keys, so threads piled up to 900+ → "can't start new thread" → the
# pod (and the catalyst morning runs) thrashed. This semaphore caps how many
# bars-bg threads run at once; when full, the request just serves the stale
# payload it already returns and the browser's SWR retries on its next poll.
# Lowered 24 -> 6 (2026-07-14): the watchdog stack-capture proved these bg
# threads were the event-loop-stall culprit. Each ends in a put_bars
# (executemany under _WRITE_LOCK) + a get_bars(...).fetchall() of thousands of
# rows; SQLite's C calls hold the GIL, so ~24 running at once saturated the GIL
# and starved the single async loop for seconds (all live streams froze at
# once). 6 keeps background throughput reasonable while leaving the loop GIL
# time. Tune via BARS_BG_DELTA_MAX.
_BG_DELTA_MAX = max(2, int(_os.environ.get("BARS_BG_DELTA_MAX", "6")))
_bg_delta_sem = _roles.LeaderOnlySemaphore(_BG_DELTA_MAX, what="bg delta")

# ── INTERACTIVE TAIL-HEAL RESERVE (2026-09-28) ───────────────────────────────
# ⛔⛔ THE CLICK LOST TO THE LIST. Measured on production 2026-09-28 11:35 ET: a
# member's list pre-warm (886 daily + 516 5m `warm=1` requests in ten minutes)
# and the D/W/M stale-while-revalidate top-ups held every `_bg_delta_sem` slot, so
# the chart the member actually OPENED (AVGO 5m) had its tail repair shed in under
# a millisecond on every request for minutes — Friday's bars served on Monday.
# ⭐ PRIORITY ISOLATION, NOT MORE THROUGHPUT. A small pool only an INTERACTIVE
# intraday tail repair may draw on (a non-`warm` request, marked per request by
# the router via `set_request_interactive`). Background work — warm=1, prewarm,
# D/W/M top-ups, deep fills — can never touch it, so it cannot be starved by them.
# Bounded: the total ceiling rises by exactly this many slots, all of them
# reserved for member demand. Tune via BARS_INTERACTIVE_HEAL_MAX (0 disables).
_INTERACTIVE_HEAL_MAX = max(0, int(_os.environ.get("BARS_INTERACTIVE_HEAL_MAX", "2")))
_interactive_heal_sem = _roles.LeaderOnlySemaphore(_INTERACTIVE_HEAL_MAX, what="interactive heal")
_req_ctx = _threading.local()


def set_request_interactive(flag: bool) -> None:
    """Mark the CURRENT request thread as member-interactive (True) or not. The router
    sets it at entry and clears it on exit; every background thread inherits the
    default False, so a warm/prewarm path can never claim the interactive reserve."""
    _req_ctx.interactive = bool(flag)


def _request_is_interactive() -> bool:
    return bool(getattr(_req_ctx, "interactive", False))


def set_background_caller(flag: bool) -> None:
    """Mark the CURRENT thread as an in-process BACKGROUND bars caller (bars_prewarm
    workers, `warm_bars_async`). Such a caller is not behind the edge (no request
    budget) yet is not member demand either, so the D/W/M delta pool counts it against
    the warm share (`_date_delta_warm_sem`) instead of the interactive/in-process
    branch (review #1034 N1). In-process callers that answer a member (seasonality,
    data_exports, discord...) never set it and keep their blocking semantics."""
    _req_ctx.background = bool(flag)


def _is_background_caller() -> bool:
    return bool(getattr(_req_ctx, "background", False))


# ── REQUEST WAIT BUDGET (2026-11-10) ─────────────────────────────────────────
# ⛔⛔ THE EDGE ABORTS THE TIER AT 8 s (edge/bars-edge-router/worker.js
# BARS_TIMEOUT_MS) AND RE-ASKS WEB_ORIGIN — a different bars.db with a different
# verified_through. Every wait on the request path therefore draws on ONE per-request
# budget, measured from the router's entry, and no single wait may outlive it. The
# individual ceilings (`_REQUEST_DEADLINE_SECONDS`, `_DEEP_DEADLINE_SECONDS`, the
# inflight-waiter ceilings) stay as they were; this caps their SUM, so a request that
# waits on a tail repair AND a deep fetch AND an in-flight peer still answers with
# margin. A wait that runs out serves what the store holds — marked unverified with a
# Retry-After by the router — and the background job still lands for the re-poll.
_REQUEST_BUDGET_SECONDS = float(_os.environ.get("BARS_REQUEST_BUDGET_SECONDS", "6.5"))
_EDGE_ABORT_SECONDS = 8.0
#: The budget can never be configured past the edge abort minus this margin.
_EDGE_MARGIN_SECONDS = 1.0
# ⭐⭐ ON bars-api THE EDGE DOES NOT WAIT 8 s: IT HEDGES AT 2.5 s (2026-12-01, measured on production). Since 2026-11-21
# the Worker asks web after BARS_HISTORY_REV_HEDGE_MS (worker.js) and the shared tail aborts its tier read at
# TAIL_TIER_TIMEOUT_MS (tail.js), both 2.5 s; a web win or a tail abort opens a FAILED breaker window (BARS_BREAKER_MS:
# reads sent to web in that isolate; 5 s since 2026-12-22, 20 s before).
# Cold 15m reads here answered `delta-deadline` at 2,804-2,814 ms (CALM, CCOI ...: ~150 ms live
# derive + the delta wait's own 2.5 s ceiling): always just AFTER web had won. So on bars-api every wait of a request
# also fits under the hedge, minus room for the answer's trip back (`_EDGE_HEDGE_MARGIN_SECONDS`): the stale-but-honest
# answer (unverified + Retry-After; the job still lands for the re-poll) beats the hedge instead of losing to it. web is
# what the edge falls back TO, so its waits keep the 8 s bound. tests/test_bars_edge_hedge_budget.py pins the constant
# to both JS files.
_EDGE_HEDGE_SECONDS = 2.5
_EDGE_HEDGE_MARGIN_SECONDS = float(_os.environ.get("BARS_EDGE_HEDGE_MARGIN_SECONDS", "0.5"))


def _behind_edge_hedge() -> bool:
    """This process is the bars-api tier (the edge's hedged origin), not web."""
    return _os.environ.get("BARS_API_ENABLED", "0") == "1"


#: ⭐ (2026-12-01) a read the EDGE already sent away from the tier (`x-bars-edge-fallback: 1`, worker.js) waits at most
#: this long on web: the member is already past the tier's hedge or failure, so a stale-but-honest answer now (with
#: Retry-After; the client re-polls the tier) beats web's full 6.5 s budget. Measured 2026-12-01 20:44-21:00Z: web's
#: /api/bars p50/p95 10 s during the bars-api swap.
EDGE_FALLBACK_BUDGET_S = 2.0


def start_request_budget(edge_fallback: bool = False) -> None:
    """HTTP entry (behind the edge): start this request thread's wait budget.

    ⚠️ ONLY the HTTP routes start it (`serve_bars(edge_budget=True)`). In-process
    callers (seasonality, cot_prewarm, data_exports, discord...) are not behind the
    edge's 8 s abort, so they keep each wait's own ceiling and the D/W/M deltas stay
    blocking for them (review F3)."""
    # A request a bars-api FOLLOWER handed to its leader (`bars_api_main.serve_for_follower`) starts with what the
    # follower already spent (`_req_ctx.budget_spent`), so the two together still fit the edge's abort.
    _req_ctx.budget_t0 = _time.monotonic() - float(getattr(_req_ctx, "budget_spent", 0.0) or 0.0)
    _req_ctx.edge_fallback = bool(edge_fallback)


def end_request_budget() -> None:
    """Router exit: clear it (the anyio worker thread is reused)."""
    _req_ctx.budget_t0 = None
    _req_ctx.edge_fallback = False


def _budget_cap() -> float:
    cap = min(_REQUEST_BUDGET_SECONDS, _EDGE_ABORT_SECONDS - _EDGE_MARGIN_SECONDS)
    if _behind_edge_hedge():
        cap = min(cap, _EDGE_HEDGE_SECONDS - _EDGE_HEDGE_MARGIN_SECONDS)
    if getattr(_req_ctx, "edge_fallback", False):
        cap = min(cap, EDGE_FALLBACK_BUDGET_S)
    return max(0.0, cap)


def _budget_active() -> bool:
    return getattr(_req_ctx, "budget_t0", None) is not None


def _budget_left() -> float:
    t0 = getattr(_req_ctx, "budget_t0", None)
    cap = _budget_cap()
    if t0 is None:
        return cap
    return max(0.0, cap - (_time.monotonic() - t0))


def _bounded_wait(seconds: float) -> float:
    """The timeout a request-path wait may actually use: its own ceiling, never more
    than what is left of this request's budget. Outside an edge-budgeted HTTP request
    the wait keeps its own ceiling."""
    if not _budget_active():
        return max(0.0, float(seconds))
    return max(0.0, min(float(seconds), _budget_left()))


def _acquire_heal_slot(interactive: bool):
    """Take a tail-heal slot without blocking. Returns the semaphore to release, or
    None when no slot is available. Interactive callers try their RESERVE first so the
    shared pool stays available to background work, then fall back to the shared pool."""
    if interactive and _INTERACTIVE_HEAL_MAX > 0 and _interactive_heal_sem.acquire(blocking=False):
        return _interactive_heal_sem
    if _bg_delta_sem.acquire(blocking=False):
        return _bg_delta_sem
    return None

# On-demand deep gap-fill (2026-07-14). The delta gap-fill (_DELTA_GAPFILL_DAYS)
# only reaches ~2 weeks back; when a user PANS deeper (months) an interior hole
# there won't self-heal. This closes that: any intraday chart view kicks a
# bounded, throttled BACKGROUND job that fetches the viewed depth from Massive,
# diffs against stored, and INSERTs only the MISSING bars — so whatever range you
# look at, at any depth, completes itself. Massive is authoritative → can only
# ADD real bars, never fabricate. Same GIL/write-lock caution as _bg_delta above,
# so kept DELIBERATELY small (2) AND throttled per (ticker,tf,depth-tier) to at
# most once per _DEEPFILL_TTL — it fires rarely (only the FIRST view of a depth
# in a 6h window), unlike the per-poll bg-delta. daemon threads, never the
# request threadpool. Kill-switch: BARS_DEEPFILL_ENABLED=0.
from api.services import rth_write_budget as _rth  # noqa: E402 - stdlib-only module
_DEEPFILL_ENABLED = _os.environ.get("BARS_DEEPFILL_ENABLED", "1") == "1"
_DEEPFILL_TTL = int(_os.environ.get("BARS_DEEPFILL_TTL_SECONDS", str(6 * 3600)))
#: A bars-api FOLLOWER's local deep-fill throttle: a burst guard only; the leader's marker is the real throttle.
_FOLLOWER_DEEPFILL_MARK_S = 30
# Replay Mode cold intraday: cap the pre-cutoff window fetched from the provider. A replay
# chart requests fullBarsFor(tf) (5m=30000 → ~239 days of 5-min = minutes-slow + a huge
# payload — the "5m replay takes minutes + flickers" bug). A replay VIEW needs only a few
# weeks of context; the store keys by ts, so these capped rows still satisfy the full
# bars=30000 request from SQLite on the real chart fetch.
_REPLAY_INTRADAY_COLD_BARS = int(_os.environ.get("REPLAY_INTRADAY_COLD_BARS", "4000"))
# Global cap on CONCURRENT replay cold fetches so warming (5 TFs at once) + other users'
# replays can't saturate the single-process web pod's threadpool → the 524-outage class.
# Warm requests are best-effort (skip when no slot); real chart requests wait for one.
_REPLAY_COLD_CONCURRENCY = int(_os.environ.get("REPLAY_COLD_CONCURRENCY", "2"))
_replay_cold_sem = _roles.LeaderOnlySemaphore(_REPLAY_COLD_CONCURRENCY, what="replay cold fetch")
_DEEPFILL_MAX = max(1, int(_os.environ.get("BARS_DEEPFILL_MAX", "2")))
_deepfill_sem = _roles.LeaderOnlySemaphore(_DEEPFILL_MAX, what="deep fill")

# 🔴 Global cap on CONCURRENT truly-cold Layer-4 provider fetches (a first-ever
# ticker/tf with NO stored rows). Obscure/long-tail names take 15-22s to fetch;
# left unbounded, a fresh browser with no local cache hits the server for EVERY
# chart, and a user scanning cold tickers holds a threadpool worker per fetch for
# ~20s → the anyio pool exhausts and every OTHER request (even instant warm charts)
# queues behind them. Measured 2026-08-19 from a real member HAR: 15 cold tickers
# dragged 664 warm charts to 5-20s and a /api/watchlists call to 18s — the exact
# 524-outage class _replay_cold_sem above already guards for replay. When the cap
# is full a cold request SHEDS (serves a fast 503+Retry-After so the client re-polls
# in ~3s) instead of adding another 20s hold; the ticker warms on a retry once a slot
# frees, or via the prewarmer/crawler. Tune via BARS_COLD_FETCH_CONCURRENCY.
_COLD_FETCH_CONCURRENCY = max(1, int(_os.environ.get("BARS_COLD_FETCH_CONCURRENCY", "3")))
_cold_fetch_sem = _roles.LeaderOnlySemaphore(_COLD_FETCH_CONCURRENCY, what="cold fetch")

# 🟡 Global cap on CONCURRENT best-effort WARM serves (background prefetch: opening a
# theme/watchlist warms ~20 holdings at once, across MANY browsers = a lot of concurrent
# warm=1 requests). Each warm serve holds an anyio-pool worker while it reads+formats from
# SQLite; unbounded, they queue AHEAD of the chart the user actually CLICKED (which is NOT
# a warm request) and drag it to seconds — the theme-flood symptom. When the cap is full a
# warm request SHEDS instantly (fast 503 → the client re-warms on its next poll, or the
# real click fetches it), so the shared threadpool stays available for real chart requests.
# The click's own request never sheds. Tune via BARS_WARM_SERVE_MAX.
_WARM_SERVE_MAX = max(1, int(_os.environ.get("BARS_WARM_SERVE_MAX", "6")))
_warm_serve_sem = _threading.Semaphore(_WARM_SERVE_MAX)


def _depth_tier(bars: int) -> int:
    """Coarse depth bucket for the deep-fill throttle marker, so a shallow view
    doesn't throttle a later deep pan (each tier verifies independently)."""
    for cap in (400, 1200, 2500, 5000):
        if bars <= cap:
            return cap
    return 99999


def _deepfill_once(ticker: str, tf: str, bars: int) -> int:
    """Fetch the viewed depth from Massive, diff vs stored, INSERT only the
    MISSING bars; bust the mem cache if any were filled. Returns the count
    filled. Synchronous + testable — the background wrapper adds throttle +
    concurrency bound + the daemon thread. Massive is authoritative, so a bar it
    omits (real no-trade) is never fabricated."""
    ticker_up = ticker.upper()
    _t0 = _time.time()                    # this fetch's provider check instant
    raw = _fetch_intraday(ticker_up, tf, bars)
    if _last_intraday_fetch_was_fallback():
        return 0              # (2026-12-10) another vendor's rows never fill what Massive omits (the docstring's rule)
    fetched = [b for b in (raw or []) if isinstance(b.get("t"), (int, float))]
    if not fetched or _stale_fetch(raw):
        return 0
    oldest = min(int(b["t"]) for b in fetched)
    stored_ts = {int(r[0]) for r in _sqlite.get_bars_since(ticker_up, tf, oldest - 1)}
    missing = [b for b in fetched if int(b["t"]) not in stored_ts]
    if missing:
        # ⭐ THE SESSION'S WRITE BUDGET (2026-11-30: one ARES deepfill wrote 23,942 bars in one transaction at 10:10 ET
        # while members' reads waited behind the store write lock). In session a big fill waits for the close
        # (persisted, `rth_write_budget.defer`); a smaller one is written in short add-only slices with a rest between,
        # so a live push or a member's derive waits at most one slice. Outside the session: one write, as before.
        if _rth.should_defer(len(missing)):
            _rth.defer("deepfill", ticker_up, tf, int(bars))
            return 0
        # (2026-12-17) In MARKET hours, the pre-market's included, slices too (the rows are add-only), and every slice
        # gives way to a live push first (`bulk_writes`): the pre-market's pushes waited behind it. (2026-12-22) At EVERY
        # hour, each slice sized by the last one's own hold (`paced_slices`: a 2,000-row slice held the lock 9.0 s on a
        # starved disk at 05:20 ET), and between two the lock goes to a writer already waiting for it.
        _sliced = _rth.slice_writes() and len(missing) > _rth.SLICE_FIRST_ROWS
        # Slices bump `rev` only; ONE history bump for the whole fill (review of #3461, F2), even when a slice fails.
        _acc = {} if _sliced else None
        if _acc is not None:      # before the first slice: a hard kill mid-fill still owes (and gets) its bump (N1)
            _rth.mark_pending_bump(_acc, ticker_up, tf, min(int(b["t"]) for b in missing))
        if _sliced:               # each slice beside what the store holds: never an island (`_adjacent_first`)
            try:
                missing = _adjacent_first(missing, _sqlite.get_first_ts(ticker_up, tf),
                                          _sqlite.get_last_ts(ticker_up, tf))
            except Exception:  # noqa: BLE001 - an unreadable store: newest first (it grows backward, no island)
                missing = _adjacent_first(missing, None, None)
        try:
            for _part in _rth.paced_slices(missing, _sqlite.between_write_slices):
                with _provider_write(_t0), _rth.bulk_writes("deepfill"):
                    _sqlite.put_bars(ticker_up, tf, _part, date_tf=False, history_acc=_acc)
        finally:
            if _acc:
                with _rth.bulk_writes("deepfill"):
                    _sqlite.bump_history_once(_acc)
        _record_full_cover(ticker_up, tf, fetched, _t0)
        _bust_series_cache(ticker_up, tf)  # bust stale gappy payloads
    else:
        # All of it was already stored: the fetch still PROVES its span (review #2951 L1),
        # and a payload cached while the proof was missing (the startup prewarm runs with
        # none) is a cut answer the proof now lets through whole: bust it as above.
        _note_fetch_span(ticker_up, tf, fetched, _t0)
        _bust_series_cache(ticker_up, tf)
    return len(missing)


def _bust_series_cache(ticker_up: str, tf: str) -> None:
    """Drop every cached answer size of (ticker, tf) (`bars_<T>_<tf>_<n>`): a provider fetch of the series' depth just
    landed (and proved its span), so a cached cut or gappy answer of any size is stale."""
    cache.delete_prefix(f"bars_{ticker_up}_{tf}_")


def _deepfill_marker(ticker_up: str, tf: str, bars: int) -> str:
    """The key `_maybe_kick_deepfill` throttles on: one deep fill per (ticker, tf, depth tier) per `_DEEPFILL_TTL`."""
    return f"deepfill_{ticker_up}_{tf}_{_depth_tier(bars)}"


#: (2026-12-22) While a read's own fetch of the view's depth runs (`_own_depth_fetch`), the deep fill of that depth tier
#: waits this long, so the read's re-polls (mem hits on the short stale payload) do not kick it beside the fetch. A
#: fetch that lands stamps the full `_DEEPFILL_TTL` (`_stands_for_deepfill`); one that fails leaves only this hold.
_OWN_FETCH_DEEPFILL_HOLD_S = int(_os.environ.get("BARS_OWN_FETCH_DEEPFILL_HOLD_S", "60"))


def _stands_for_deepfill(ticker_up: str, tf: str, bars: int, raw) -> None:
    """A request's own provider fetch of `bars` rows of (ticker, tf) just landed and was stored: it did the view's deep
    fill. Every cached size of the key is stale (`_bust_series_cache`), and when the answer passes the deep fill's own
    gates (Massive, not a fallback vendor; not stale) the deep fill of that depth tier is VERIFIED for `_DEEPFILL_TTL`,
    as if it had run: the next read must not ask the provider for the same depth a third time."""
    _bust_series_cache(ticker_up, tf)
    try:
        if (str(tf) in _INTRADAY_TFS_SET and raw and not _stale_fetch(raw)
                and not _last_intraday_fetch_was_fallback()):
            cache.set(_deepfill_marker(ticker_up, tf, bars), 1, ttl=_DEEPFILL_TTL)
    except Exception:                      # noqa: BLE001 - an unstamped marker only costs the deep fill it replaced
        pass


_rth.register("deepfill", lambda _t, _tf, _b: _deepfill_once(_t, _tf, _b))   # a deferred fill, after the session


def _maybe_kick_deepfill(ticker: str, tf: str, bars: int) -> None:
    """Kick a bounded, throttled, background deep gap-fill of the VIEWED range.
    See the _DEEPFILL_* block. No-op for non-intraday, when disabled, verified
    recently (per depth-tier), or at the concurrency cap. Never blocks.

    🔴 AND A NO-OP UNDER PYTEST, WHICH IS NOT TIDINESS — IT IS THE WRITER THAT
    PUT 16,500 FIXTURE BARS INTO THE OWNER'S LIVE STORE. `C:\\data\\bars.db`
    carries 16,500 MSTR tf=5 rows reading `o=10.00 h=10.50 l=9.50 c=10.20 v=100`
    across weekends — 56.8% of MSTR's 5-minute bars, and the NEWEST rows
    `get_bars` returns, against a real price near $97.80. The values come from
    `tests/test_deep_backfill_sync.py`'s mocked `_fetch_intraday`; the WRITER is
    this function's daemon thread, which OUTLIVES the test. `monkeypatch` then
    restores `bars_sqlite._DB_PATH` to its import-time value and the fixture's
    own `bump_db_epoch()` teardown forces the in-flight thread to RECONNECT —
    against the restored path. Teardown actively redirected the write onto the
    real store. The row counts prove the attribution: 4400 = 5000 fetched − 600
    seeded and 700 = 1000 − 300, and `fetched − stored` is computed in exactly
    one function, `_deepfill_once`.
    ⛔ THE REPO-ROOT `conftest.py` REDIRECT IS THE RIGHT CONTROL AND IT IS NOT
    ENOUGH: it is a FILE IN THE TREE, and 50 of 54 worktrees on this box do not
    have it — 40 of them ship the test. A guard that travels with the tests
    cannot protect a checkout that predates the guard; this one travels with the
    CODE. Note also that the tripwire could not have reported it: `_run`'s own
    `except Exception` swallows the `SharedDataRootWrite` as a routine deepfill
    failure, so it never even reaches `threading.excepthook`.
    """
    if _os.environ.get("PYTEST_CURRENT_TEST"):
        return
    if not _DEEPFILL_ENABLED or tf not in ("1", "5", "15", "30", "60"):
        return
    ticker_up = ticker.upper()
    marker = _deepfill_marker(ticker_up, tf, bars)
    if cache.get(marker) is not None:
        return
    if _roles.is_follower():
        # ⛔ (review of #2962, round 2 H1) a best-effort kick NEVER hands the request off: every intraday first
        # paint passes here. The LEADER runs the kick itself (`/internal/kick`), so ITS marker and semaphore decide;
        # the follower's own marker only stops a burst (seconds, never the 6 h TTL: a kick the leader dropped -
        # its slots full, the queue full, the leader restarting - is asked again on the next view).
        cache.set(marker, 1, ttl=_FOLLOWER_DEEPFILL_MARK_S)
        _roles.send_kick("deepfill", ticker_up, tf, int(bars))
        return
    if not _deepfill_sem.acquire(blocking=False):
        return
    # Stamp the marker BEFORE spawning so a burst of concurrent views spawns once
    # (and a failed run still throttles retries for the TTL, not every request).
    cache.set(marker, 1, ttl=_DEEPFILL_TTL)

    def _run(_t=ticker_up, _tf=tf, _b=bars):
        import logging as _log
        _lg = _log.getLogger(__name__)
        try:
            n = _deepfill_once(_t, _tf, _b)
            if n:
                _lg.info("[deepfill] %s tf=%s depth=%d filled %d missing bars", _t, _tf, _b, n)
        except Exception as e:  # noqa: BLE001
            _lg.warning("[deepfill] %s tf=%s failed: %s", _t, _tf, e)
        finally:
            _deepfill_sem.release()

    try:
        _threading.Thread(target=_cpu_pin.bg(_run), daemon=True, name=f"deepfill-{ticker_up}-{tf}").start()
    except Exception:
        # ⛔ (review of #6019) a thread that never started never releases its slot: two of them (`BARS_DEEPFILL_MAX`)
        # turned the deep fill off for the process, silently. Give the slot and the marker back, then re-raise (the
        # caller logs it).
        _deepfill_sem.release()
        cache.invalidate(marker)
        raise

# ── Usage-driven intraday hot-set ─────────────────────────────────────────────
# The prewarmer only refreshes intraday for a static ticker_list[:200].
# Anything outside that 200 was frozen until a user happened to view it
# twice — the universe-freeze bug. We record every ticker whose intraday
# bars are actually requested so the prewarmer can keep THOSE warm on its
# 5-min cadence (the charts the user is actually flipping through), no
# matter where they fall in the universe ordering.
_recent_intraday: dict[str, float] = {}          # TICKER -> last requested epoch
_recent_intraday_lock = _threading.Lock()
_RECENT_INTRADAY_MAX = 800


def _record_intraday_request(ticker: str, tf: str) -> None:
    """Note that (ticker) had an intraday request. O(1) common path;
    prunes oldest entries when over capacity. Never raises."""
    if tf not in ("1", "5", "15", "30", "60"):
        return
    try:
        key = ticker.upper()
        with _recent_intraday_lock:
            # re-inserted, so the dict's order is the order of the last asks (`_newest_first` breaks clock ties on it)
            _recent_intraday.pop(key, None)
            _recent_intraday[key] = _time.time()
            if len(_recent_intraday) > _RECENT_INTRADAY_MAX:
                # Drop the oldest ~20% so this prune is amortized, not per-call.
                cut = sorted(_recent_intraday.items(), key=lambda kv: kv[1])
                for k, _ in cut[: max(1, len(cut) // 5)]:
                    _recent_intraday.pop(k, None)
        if _time.time() - _HOT_PERSIST_AT[0] >= HOT_PERSIST_EVERY_S:
            persist_hot_intraday()
    except Exception:
        pass


# ⭐ THE VIEWED SET ON THE VOLUME (2026-12-01). bars-continuous-audit's hot-set freshness alert reads this set, and the
# audit may run in web's jobs process (jobs_split), which serves no chart and so records nothing. The process that
# records (web's leader) writes the set to <DATA_DIR>/hot_intraday_tickers.json at most every HOT_PERSIST_EVERY_S
# (temp + os.replace, <= _RECENT_INTRADAY_MAX names); `shared_hot_intraday_tickers` reads it. Under pytest only a
# test's own DATA_DIR is used.
HOT_PERSIST_EVERY_S = 30.0
_HOT_PERSIST_AT = [0.0]
_HOT_FILE = "hot_intraday_tickers.json"


def _hot_path():
    base = _os.environ.get("DATA_DIR")
    if not base:
        if _os.environ.get("PYTEST_CURRENT_TEST"):
            return None
        base = "/data"
    return _os.path.join(base, _HOT_FILE) if _os.path.isdir(base) else None


def persist_hot_intraday(force: bool = False) -> bool:
    """Write the viewed intraday set (ticker -> last ask, epoch s) to the volume. Never raises."""
    import json as _json
    if _os.environ.get("BARS_API_ENABLED", "0") == "1":
        return False                    # bars-api's volume is the store's: web's audit never reads it there
    now = _time.time()
    if not force and now - _HOT_PERSIST_AT[0] < HOT_PERSIST_EVERY_S:
        return False
    _HOT_PERSIST_AT[0] = now
    p = _hot_path()
    if not p:
        return False
    try:
        with _recent_intraday_lock:
            snap = dict(_recent_intraday)
        tmp = f"{p}.{_os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            _json.dump(snap, fh, separators=(",", ":"))
        _os.replace(tmp, p)
        return True
    except Exception:  # noqa: BLE001
        return False


def shared_hot_intraday_tickers(max_n: int = 500) -> list[str]:
    """The viewed set another process wrote (newest first); [] when none. Never raises."""
    import json as _json
    p = _hot_path()
    if not p:
        return []
    try:
        with open(p, encoding="utf-8") as fh:
            snap = _json.load(fh)
        return _newest_first([(str(k), float(v)) for k, v in snap.items()], max_n)      # (JSON keeps the ask order)
    except Exception:  # noqa: BLE001
        return []


def _newest_first(items, max_n: int) -> list[str]:
    """Names of `(name, last ask epoch)` pairs, newest ask first. Equal stamps (asks inside one tick of a coarse clock:
    ~15 ms on Windows) rank by their order in `items`, which is ask order, so the later ask still comes first."""
    ranked = sorted(enumerate(items), key=lambda ikv: (ikv[1][1], ikv[0]), reverse=True)
    return [kv[0] for _i, kv in ranked[:max_n]]


def get_hot_intraday_tickers(max_n: int = 500) -> list[str]:
    """Most-recently-requested intraday tickers, newest first. Consumed by
    the prewarmer to keep user-viewed charts fresh regardless of the
    static universe-ordering cap."""
    with _recent_intraday_lock:
        items = list(_recent_intraday.items())
    return _newest_first(items, max_n)


# NYSE full-day closures. WITHOUT this, every market holiday looks like a
# missed trading session to the cold-stale / freshness predicates: cache
# carries Friday's last bar, code expects a "Monday" session, so every
# intraday chart open fires a synchronous Massive delta fetch returning
# nothing — and the prewarmer keeps retrying the same empty fetch every
# cycle, saturating the shared API key. Memorial Day 2026 (this set's
# trigger) reproduced exactly that. Keep this list ahead of `today` by at
# least one calendar year; refresh annually from nyse.com/markets/hours-calendars.
#: ⚰️ THE LITERAL MOVED TO ``api/services/nyse_calendar.py`` (2026-09-09), a
#: dependency-free leaf, and is RE-EXPORTED here so every existing reader that
#: names ``bars_fetch._NYSE_HOLIDAYS_YYYYMMDD`` is untouched. It moved because
#: reaching it used to mean importing this module -- fastapi, the Massive
#: client, the cache and a thread pool -- just to read thirty dates.
#: ⛔ STILL ONE AUTHORITY. This name and the leaf are the same object.
_NYSE_HOLIDAYS_YYYYMMDD = _NYSE_HOLIDAYS_YYYYMMDD_LEAF


def _is_nyse_holiday(yyyymmdd: int) -> bool:
    """True if the given ET calendar date (YYYYMMDD int) is a NYSE full
    closure. Half-day closes (1pm ET early closes) intentionally NOT
    included — those are still trading sessions and produce intraday
    bars normally."""
    return yyyymmdd in _NYSE_HOLIDAYS_YYYYMMDD


def _is_market_open() -> bool:
    now = datetime.now(_ZI("America/New_York"))
    if now.weekday() >= 5:
        return False
    if _is_nyse_holiday(int(now.strftime("%Y%m%d"))):
        return False
    # ⛔ A HALF-DAY CLOSES AT 13:00 ET (nyse_calendar's early closes, read through
    # `_session_close_minutes` — the same authority the completeness rail uses). This
    # said `< 1600` on every weekday, so on Black Friday / Christmas Eve the store
    # treated 13:00-16:00 as live RTH and kept re-fetching a settled session.
    minutes = now.hour * 60 + now.minute
    return 570 <= minutes < _session_close_minutes(int(now.strftime("%Y%m%d")))


def _prior_session_iso(now=None) -> str:
    """ISO date (YYYY-MM-DD) of the trading session BEFORE today's ET date — skips
    weekends and NYSE full closures (half-days are sessions). Pure calendar walk."""
    now = now or datetime.now(_ZI("America/New_York"))
    d = now.date() - timedelta(days=1)
    for _ in range(14):
        if d.weekday() < 5 and not _is_nyse_holiday(int(d.strftime("%Y%m%d"))):
            break
        d -= timedelta(days=1)
    return d.isoformat()


def _week_key_yyyymmdd(ymd: int) -> int:
    """The weekly bar key (the calendar FRIDAY of the ISO week) of a YYYYMMDD date. The same
    key `_resample_weekly_iso` stamps, so a stored weekly bar and this compare exactly."""
    s = str(int(ymd))
    y, w, _ = datetime(int(s[:4]), int(s[4:6]), int(s[6:])).isocalendar()
    return int(datetime.fromisocalendar(y, w, 5).strftime("%Y%m%d"))


def _last_weekday_yyyymmdd() -> int:
    """Return the most recent NYSE trading day as YYYYMMDD (rolls Sat → Fri,
    Sun → Fri, AND walks back past any NYSE-closed holiday). Drives
    `_needs_fresh` for D/W/M: if last_ts equals this date, the bar is
    considered fresh — so on a holiday, Friday's cache no longer triggers
    a useless empty refresh fetch."""
    d = datetime.utcnow()
    wd = d.weekday()  # 0=Mon … 5=Sat, 6=Sun
    if wd == 5:
        d -= timedelta(days=1)
    elif wd == 6:
        d -= timedelta(days=2)
    # Walk back through holidays (and any weekend the holiday rolls onto).
    # Capped at 14 days as a safety belt — NYSE never has a 2-week closure.
    for _ in range(14):
        ymd = int(d.strftime("%Y%m%d"))
        if not _is_nyse_holiday(ymd) and d.weekday() < 5:
            return ymd
        d -= timedelta(days=1)
    return int(d.strftime("%Y%m%d"))


_INTRADAY_FRESHNESS_THRESHOLDS = {"1": 90, "5": 300, "15": 900, "30": 1800, "60": 3600}


# ── Session COMPLETENESS — "does this tail reach the end of its session?" ─────
# ⛔⛔ A DATE MATCH IS NOT FRESHNESS, AND OFF-MARKET THAT FROZE TRUNCATED TAILS.
# `_is_cold_stale_intraday` compares ET DATES, and `_needs_fresh`'s off-market branch
# trusts it completely ("if the cache covers the most-recent trading session, the
# entry is fresh enough off-market regardless of wall-clock age"). So a tail that
# stopped mid-session still bears the right date and is served, unrefreshed, until
# the market reopens.
#
# ⚰️ MEASURED, production, Sunday 2026-09-20, against Friday 2026-09-18 (whose
# post-market ran to 19:55): PLTR 5m ended 15:15 · AEHR 5m 13:20 · CELH 5m 10:10 ·
# BATRK 5m 09:50 and 60m 10:00. Five of nine sampled symbols served a truncated
# session 55 hours later — every one of them reporting `newest_bar_is_forming:
# false`, i.e. the server asserting those cut-short tails were settled.
#
# ⭐ ONE CALENDAR, NOT A SECOND ONE. Early closes and holidays come from
# `nyse_calendar`, the set the router's clock already reads.
#
# ⭐ AND THE RULE IS THE CLIENT'S OWN. `marketSession.isIntradayTailStale` already
# encodes exactly this test (`tailMin < 960 - tfMin`) behind
# `INTRADAY_COMPLETENESS_PCT`, shipped at 0. Restating it here rather than importing
# the idea would put two authorities on "is this session complete"; this is
# deliberately the same comparison so origin and chart cannot disagree.
_RTH_CLOSE_MINUTES = 960          # 16:00 ET
_RTH_EARLY_CLOSE_MINUTES = 780    # 13:00 ET on a half day


def _session_close_minutes(ymd: int) -> int:
    """ET minutes-from-midnight when the REGULAR session for `ymd` closes."""
    try:
        from api.services.nyse_calendar import NYSE_EARLY_CLOSES_YYYYMMDD
        if int(ymd) in NYSE_EARLY_CLOSES_YYYYMMDD:
            return _RTH_EARLY_CLOSE_MINUTES
    except Exception:                      # noqa: BLE001 — unreadable calendar → full day
        pass
    return _RTH_CLOSE_MINUTES


# ── EXTENDED-HOURS TAIL (2026-11-11) ─────────────────────────────────────────
# ⛔⛔ THE SERVED SERIES CARRIES EXTENDED HOURS (04:00-20:00 ET), BUT EVERY
# "IS THIS TAIL DONE?" RULE MEASURED IT AGAINST THE 16:00 CLOSE. Measured on
# production 2026-11-11 01:22Z (20:22 ET): AAPL / TSLA / SOFI tf=1 first answers
# ended at 16:53 ET — three hours of post-market missing — served `sqlite` with
# `tail_status: current` and no Retry-After, because (a) after 20:00 ET
# `_needs_fresh` only asks "does the tail reach the REGULAR close?" (16:53 >= 15:59:
# yes) and (b) `intraday_tail_status` judged it against the final RTH bucket. So the
# store was never re-asked and the client was told it was current.
# The extended session ends four hours after the regular close (20:00, or 17:00 on
# an early-close day) and opens at 04:00.
_EXT_OPEN_MINUTES_SERVER = 4 * 60
_EXT_AFTER_CLOSE_MINUTES = 4 * 60


def _ext_close_minutes(ymd: int) -> int:
    """ET minutes-from-midnight when the EXTENDED session for `ymd` ends."""
    return _session_close_minutes(ymd) + _EXT_AFTER_CLOSE_MINUTES


def _is_trading_day_ymd(d) -> bool:
    return d.weekday() < 5 and not _is_nyse_holiday(int(d.strftime("%Y%m%d")))


# ── THE ONE SESSION CLOCK (P1 bar contract, 2026-11-11) ──────────────────────
# ⛔ FOUR "IS THIS TAIL DONE?" IMPLEMENTATIONS DISAGREED: `intraday_session_complete`
# (RTH close, ZERO tolerance), `intraday_ext_session_complete` (20:00 close, ONE-bucket
# tolerance — while its comment claimed "same tolerance as the RTH rule"), three copies
# of the frontier walk (`expected_completed_bucket` / `_rth_bucket` / `_ext_bucket`)
# and `_ext_session_verified` with its own session-end arithmetic. Every one of them is
# now a reading of THREE primitives over ONE session window:
#   `_session_window(day, session)`        (open, close) of a trading day's session
#   `newest_closed_bucket(tf, session)`    the FRONTIER: newest bucket of the session
#                                          that has closed (the previous session's
#                                          final bucket when none of today's has)
#   `tail_within_one_bucket(tf, tail, b)`  the ONE tolerance rule: a tail reaches bucket
#                                          b when it is at b or at the bucket just
#                                          before it (a thin name that did not print in
#                                          the newest interval) — the rule
#                                          `intraday_tail_status` always used.
# session ∈ {"rth", "eth"}; buckets are the STORED grid (`_ext_bucket_start`: clock
# floors on 1-30m, `SIXTY_MIN_GRID` on 60m). `bar_contract` (complete_through,
# developing) is built on the same primitives.
_SESSIONS = ("rth", "eth")


def _ext_bucket_start(tf: str, t: int) -> int:
    if tf == "60":
        return bucket_60_et_unix_seconds(int(t))
    step = int(tf) * 60
    return int(t) // step * step


def _session_window(day, session: str) -> tuple[int, int]:
    """(open_ts, close_ts) unix seconds of `session` on the ET calendar day of `day` (a
    date/datetime already in ET). Half-day aware. The caller checks it is a trading day."""
    et = _ZI("America/New_York")
    midnight = int(datetime(day.year, day.month, day.day, tzinfo=et).timestamp())
    ymd = day.year * 10000 + day.month * 100 + day.day
    if session == "rth":
        return (midnight + _RTH_OPEN_MINUTES_SERVER * 60,
                midnight + _session_close_minutes(ymd) * 60)
    return midnight + _EXT_OPEN_MINUTES_SERVER * 60, midnight + _ext_close_minutes(ymd) * 60


def newest_closed_bucket(tf: str, session: str = "eth", now: float | None = None,
                         today_only: bool = False):
    """Start (unix s) of the newest `session` bucket that has CLOSED: today's once the
    session's first bucket has closed, else (unless `today_only`) the FINAL bucket of
    the previous trading session. None for a non-intraday tf, `today_only` with no
    closed bucket today, or an unreadable clock (abstain, never guess)."""
    if tf not in ("1", "5", "15", "30", "60") or session not in _SESSIONS:
        return None
    try:
        et = _ZI("America/New_York")
        now_ts = float(now if now is not None else _time.time())
        now_dt = datetime.fromtimestamp(now_ts, et)
        if _is_trading_day_ymd(now_dt):
            open_ts, close_ts = _session_window(now_dt, session)
            if now_ts >= close_ts:
                return _ext_bucket_start(tf, close_ts - 1)
            if now_ts >= open_ts:
                prev = _ext_bucket_start(tf, _ext_bucket_start(tf, int(now_ts)) - 1)
                if prev >= open_ts:
                    return prev
        if today_only:
            return None
        d = now_dt - timedelta(days=1)
        for _ in range(14):
            if _is_trading_day_ymd(d):
                return _ext_bucket_start(tf, _session_window(d, session)[1] - 1)
            d -= timedelta(days=1)
        return None
    except Exception:                      # noqa: BLE001 — abstain, never guess
        return None


def expected_completed_ext_bucket(tf: str, now: float | None = None):
    """The extended-session frontier: `newest_closed_bucket(tf, "eth")`."""
    return newest_closed_bucket(tf, "eth", now)


def tail_within_one_bucket(tf: str, tail, target) -> bool:
    """THE tolerance rule: `tail` reaches bucket `target` (see the block above)."""
    return int(tail) >= _ext_bucket_start(tf, int(target) - 1)


def session_end_ts(last_ts, session: str = "eth") -> int | None:
    """Close instant of `session` on `last_ts`'s ET day (None: unreadable instant)."""
    try:
        et = _ZI("America/New_York")
        return _session_window(datetime.fromtimestamp(int(last_ts), et), session)[1]
    except Exception:                      # noqa: BLE001
        return None


def session_complete(tf: str, last_ts, session: str = "eth") -> bool:
    """True when an intraday tail holds the FINAL bucket of its own day's `session`
    (EXACTLY — review #1098 F5: after the close a missing final bucket, 15:55 5m / 15:59
    1m / the 15:30 hour, is a hole to repair; the one-bucket tolerance is for intraday
    CURRENTNESS against a moving frontier, `tail_within_one_bucket`). A tail past the session close is complete by construction; a
    tail that stops earlier is an artifact of when we last fetched, not of trading —
    the distinction a DATE compare cannot make (PLTR 5m ended 15:15, measured
    2026-09-20). ⚠️ ABSTAINS RATHER THAN GUESSING: a non-intraday tf or an unparseable
    instant answers True, so a shape surprise can never become a universe refetch."""
    if tf not in ("1", "5", "15", "30", "60") or last_ts is None:
        return True
    try:
        end = session_end_ts(last_ts, session)
        if end is None:
            return True
        return int(last_ts) >= _ext_bucket_start(tf, end - 1)
    except Exception:                      # noqa: BLE001
        return True


def session_verified(ticker: str, tf: str, last_ts, session: str = "eth") -> bool:
    """The provider was asked after the tail's `session` ended (nothing newer exists)."""
    vt = tail_verified_through(ticker, tf)
    end = session_end_ts(last_ts, session) if last_ts is not None else None
    return vt is not None and end is not None and vt >= end


# ── TAIL CURRENTNESS: OBSERVED vs VERIFIED (2026-09-28) ──────────────────────
# ⛔⛔ "THE STORE HOLDS ROWS" IS NOT "THE CHART IS CURRENT". On 2026-09-28 the server
# KNEW AVGO 5m was a whole session stale (`_needs_fresh` and
# `_is_cold_stale_intraday` both True), shed the repair for capacity, and answered
# with Friday's rows as an ordinary 200. Nothing on the wire said "I did not check".
#
# Two separate facts, never merged:
#   OBSERVED — the served tail is within ONE bucket of the RTH frontier (the latest
#              bucket that has closed). One bucket absorbs an illiquid name that did
#              not print in the newest interval, and nothing more.
#   VERIFIED — the PROVIDER was asked at instant X, answered, and its rows were
#              persisted. `verified_through = X`. Beyond the one-bucket tolerance,
#              only this may call a tail current ("no newer bar exists as of X").
#
# ⛔ `verified_through` IS NEVER DERIVED FROM THE STORED TAIL. It is written in exactly
# one place (`_mark_tail_verified`), after a provider answer that did not raise AND
# whose rows reached SQLite — so a failed write ("database is locked") verifies
# nothing.
# ⭐ PERSISTED IN THE STORE (P1 bar contract, 2026-11-11 — supersedes "per-process, in
# memory on purpose"). The proof lives beside the rows it proves (`bars_sqlite`
# `series_meta`), so it survives a restart and reads the same from every process on
# that store. It is still never a claim about rows the store does not hold: a DELETE
# of the series' rows voids every proof taken before it (`proof_floor`), and a
# wholesale change (snapshot install, bulk heal) voids them all (`bump_store_floor`).
# `_tail_verified` is only this process's fallback for an unreadable store.
_TAIL_VERIFIED_MAX_KEYS = 50000
_tail_verified: dict = {}
_tail_verified_lock = _threading.Lock()


def _mark_tail_verified(ticker: str, tf: str, through: float, checked_at: float | None = None) -> None:
    """Record "the provider had nothing newer through `through`", asked at `checked_at` (None = at `through`).
    ⛔ PASS THE ASK INSTANT whenever the proof reaches less far than it (a heal capped at what was published): the
    store voids a proof whose ASK predates a delete, and judged by `through` alone a re-ask after a post-close delete
    could never prove the closed session again (`bars_sqlite` `verified_checked_at`)."""
    key = (ticker.upper(), tf)
    with _tail_verified_lock:
        if len(_tail_verified) >= _TAIL_VERIFIED_MAX_KEYS and key not in _tail_verified:
            _tail_verified.clear()          # bounded; a cleared map costs one re-verify
        prev = _tail_verified.get(key)
        if prev is None or through > prev:
            _tail_verified[key] = through
    try:
        if checked_at is None:
            _sqlite.record_verified(ticker, tf, through)
        else:
            _sqlite.record_verified(ticker, tf, through, checked_at)
    except Exception:                      # noqa: BLE001 — the in-process copy still holds
        pass


def _stored_verified_through(ticker: str, tf: str):
    """The store's proof (None = none); falls back to this process's copy only when
    the store has no meta API (a stubbed store in tests)."""
    fn = getattr(_sqlite, "series_meta", None)
    if fn is not None:
        try:
            return fn(ticker, tf)["verified_through"]
        except Exception:                  # noqa: BLE001
            pass
    with _tail_verified_lock:
        return _tail_verified.get((ticker.upper(), tf))


def tail_verified_through(ticker: str, tf: str):
    vt = _stored_verified_through(ticker, tf)
    # ⭐ A 5m series the universe live stream covers is VERIFIED by the stream itself
    # through its newest delivered minute (review #1051 F1): a thin covered name never
    # takes the provider-heal path that writes `_tail_verified`, so without this its
    # off-hours tail would read `unverified` forever. A 1m series the stream covers
    # (BARS_LIVE_1M_ENABLED) is verified the same way, through its written minutes.
    if tf in ("1", "5"):
        try:
            from api.services import bars_live_store as _bls
            lv = _bls.proven_through_s(ticker, tf)
            if lv is not None and (vt is None or lv > vt):
                vt = lv
        except Exception:                  # noqa: BLE001
            pass
    # A 15m/30m/60m series rebuilt up to the live 5m tail carries the 5m's proof.
    elif tf in _LIVE_DERIVED_TFS:
        lv = _live_derived_proof(ticker.upper(), tf)
        if lv is not None and (vt is None or lv > vt):
            vt = lv
    return vt


class _NullCheck:
    """`provider_check` stand-in for a store double without one (tests)."""
    def __init__(self, *_a, **_k):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False


def _provider_write(checked_at: float):
    """`bars_sqlite.provider_check(checked_at)`: the writes inside persist a provider
    answer taken at `checked_at` and cannot overwrite rows a NEWER check sealed. Every
    provider fetch → persist site opens one with the instant taken BEFORE its fetch.
    They are a READ's (`read`): a candle the store holds fuller stays until the answer is the provider's last word on it
    (`bars_sqlite._without_thinner`), and it is that only as far as the provider was known to have published for the market
    when it was ASKED (`_published_when_asked`)."""
    return getattr(_sqlite, "provider_check", _NullCheck)(checked_at, read=True, through=_published_when_asked(checked_at))


def _record_full_cover(ticker_up: str, tf: str, rows, checked_at: float) -> None:
    """A full / deep provider fetch re-supplied the series from its oldest row: deleted
    rows from there are restored (bar contract `record_cover`, review #1098 F4)."""
    try:
        ts = [int(b["t"]) for b in (rows or []) if isinstance(b.get("t"), (int, float))]
        fn = getattr(_sqlite, "record_cover", None)
        if ts and fn is not None:
            fn(ticker_up, tf, min(ts), checked_at)
    except Exception:                      # noqa: BLE001 — a cover only widens what may seal
        pass
    _note_fetch_span(ticker_up, tf, rows, checked_at)   # the gaps inside it are the provider's


#: A provider answer asked at instant A proves "no newer bar" at most through A - TAIL_PROOF_LAG_S (and only as far
#: as it or the market's publication watermark reaches, see below). ⚖️ 3 s (2026-11-25): a minute aggregate is
#: published ~2-5 s after its minute closes (`bar_contract.SEAL_LAG_S` notes), so a proof stamped at the ask instant
#: claims a bucket the provider had not yet published. It may NOT exceed the router's shortest `unverified`
#: Retry-After (3 s; jittered 3-5 s): the retry must be able to heal
#: (chart monitor `check_tail_status`: an `unverified` answer is honest only if it heals on the Retry-After retry,
#: rail `test_P4_the_retry_after_retry_heals_it`). NOT `SEAL_LAG_S` (45 s): that would leave a thin name `unverified`
#: for most of every minute and fast-poll it all session; finality (`complete_through`) keeps its own 45 s seal.
TAIL_PROOF_LAG_S = 3.0

# ── THE MARKET'S PUBLICATION WATERMARK (review #2732, 2026-11-25) ─────────────────────────────────────────────────
# ⛔ "The provider answered ok" proves "nothing newer that it has PUBLISHED", not "nothing newer". At the open the
# provider publishes a closed minute 7-42 s late (live market-open test), so a heal at roll+5 s whose answer lacks the
# bucket that closed at the roll is NOT evidence the name printed nothing. A heal's proof therefore reaches a bucket
# only when (a) its own answer holds a bar that far (a liquid name proves itself), or (b) the provider had already
# published that minute FOR THE MARKET when the heal asked: then the name's absence is real (a thin name, proven
# within the publication lag). (b) is ONE shared reference probe per pod: the end of the reference's newest
# published 1m REST bar, read BEFORE the heal asks (a watermark read after the ask could have moved past a minute the
# answer did not hold yet).
# ⛔ NOT THE LIVE STREAM'S WATERMARK. `bars_live_store`'s whole-market watermark says the STREAM delivered a minute;
# the stream runs 7-42 s AHEAD of REST at the open, so it is no proof that a REST answer would hold it: an uncovered
# liquid name whose REST answer lacks the bucket would read `current` one bar short. Covered names keep their stream
# proof through `tail_verified_through` (their store rows ARE the stream's). Rail:
# `test_P6_the_live_streams_watermark_is_not_a_rest_publication_proof`.
# Cost: one provider call per pod per minute once the frontier minute is out; while it is not (the open), at most one
# re-probe every `_MARKET_PROBE_RETRY_S`, deduped across threads (no thread waits on another's probe). Off hours the
# last session's final minute satisfies the frontier, so one probe holds until the next session.
#: ⭐ SEVERAL references, the watermark is their MAX (review #2732 round 2): early pre-market (04:00-05:00 ET) SPY
#: does not print every minute, and one silent reference would keep every thin name `unverified` for those minutes
#: although the provider has published them. One probe ROUND = one call per reference, run concurrently.
_MARKET_REF_TICKERS = tuple(s.strip().upper() for s in _os.environ.get(
    "BARS_MARKET_REF_TICKERS", "SPY,QQQ,IWM").split(",") if s.strip()) or ("SPY",)
_MARKET_PROBE_RETRY_S = float(_os.environ.get("BARS_MARKET_PROBE_RETRY_S", "5"))
#: A probe that ran but whose watermark trails the frontier by more than this is STALE (review #2732 round 2: if the
#: probe keeps failing while heals succeed, every thin name stays `unverified` and each client poll costs a heal).
_MARKET_STALE_LAG_S = float(_os.environ.get("BARS_MARKET_PROBE_STALE_LAG_S", "120"))
_MARKET_STALE_LOG_EVERY_S = float(_os.environ.get("BARS_MARKET_PROBE_STALE_LOG_EVERY_S", "300"))
#: "marks": ((learned at, through), ...), the newest last: when each step of `through` was known.
_market_pub: dict = {"through": None, "probed_at": None}
_MARKET_MARKS = 16
_market_probe_stats: dict = {"probes": 0, "stale_probes": 0, "last_stale_log": None, "last_lag_s": None}
_market_probe_lock = _threading.Lock()


def _published_when_asked(asked_at: float):
    """`market_published_through`'s answer as it was known at `asked_at`; None = nothing was.
    ⛔ (2027-01-01) Not what is known when the answer is WRITTEN: a cold or a deep read opens its write only when its answer is there. With the
    provider over 45 s late, another request may have learned meanwhile that the minute is out. This answer was asked before, lacks it, and would
    have counted as the last word over a fuller candle."""
    marks = _market_pub.get("marks") or ()
    if not marks or marks[-1][0] <= asked_at:
        return _market_pub.get("through")
    return next((through for at, through in reversed(marks) if at <= asked_at), None)


def _fetch_reference_end(sym: str):
    """End (unix s) of `sym`'s newest PUBLISHED 1m REST bar (one request, newest first), or None."""
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    client = _get_client()
    now_utc = datetime.utcnow()
    url = (f"{_REST_BASE}/v2/aggs/ticker/{to_polygon_symbol(sym)}/range/1/minute"
           f"/{(now_utc - timedelta(days=5)).strftime('%Y-%m-%d')}/{now_utc.strftime('%Y-%m-%d')}"
           f"?adjusted=true&sort=desc&limit=1&apiKey={client._api_key}")
    res = (client._get(url) or {}).get("results") or []
    if not res:
        return None
    return int(res[0]["t"] / 1000) + 60


def _fetch_market_reference_end():
    """One probe ROUND: the MAX over `_MARKET_REF_TICKERS` of each reference's newest published 1m bar end, or None
    when none answered. A failing reference never sinks the round."""
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    from concurrent.futures import ThreadPoolExecutor

    def _one(sym):
        try:
            return _fetch_reference_end(sym)
        except Exception:                  # noqa: BLE001 — the other references still answer
            return None
    refs = _MARKET_REF_TICKERS
    if len(refs) == 1:
        ends = [_one(refs[0])]
    else:
        with ThreadPoolExecutor(max_workers=len(refs), thread_name_prefix="bars-mkt-probe", initializer=_cpu_pin.to_background) as ex:
            ends = list(ex.map(_one, refs))
    ends = [int(e) for e in ends if e is not None]
    return max(ends) if ends else None


def market_probe_status() -> dict:
    """The market probe's state for `/api/stream/status` (`bars_market_probe`)."""
    return {"refs": list(_MARKET_REF_TICKERS), "through": _market_pub.get("through"),
            "probed_at": _market_pub.get("probed_at"), "probes": _market_probe_stats.get("probes", 0),
            "stale_probes": _market_probe_stats.get("stale_probes", 0),
            "last_lag_s": _market_probe_stats.get("last_lag_s")}


def _note_probe(now_ts: float, target, through) -> None:
    """Count the probe; a watermark trailing the frontier by > `_MARKET_STALE_LAG_S` is stale: counted, and logged
    at most once per `_MARKET_STALE_LOG_EVERY_S`."""
    st = _market_probe_stats
    st["probes"] = st.get("probes", 0) + 1
    if target is None:
        return
    lag = float(target) - float(through) if through is not None else None
    st["last_lag_s"] = lag
    if lag is not None and lag <= _MARKET_STALE_LAG_S:
        return
    st["stale_probes"] = st.get("stale_probes", 0) + 1
    last = st.get("last_stale_log")
    if last is None or now_ts - last >= _MARKET_STALE_LOG_EVERY_S:
        st["last_stale_log"] = now_ts
        import logging as _lg
        _lg.getLogger(__name__).warning(
            "[bars] market probe stale %ss: watermark=%s frontier_end=%s refs=%s stale_probes=%d "
            "(thin names stay unverified and each poll costs a heal until it advances)",
            "none" if lag is None else int(lag), through, target, ",".join(_MARKET_REF_TICKERS),
            st["stale_probes"])


def market_published_through(now: float | None = None):
    """Unix seconds through which the provider has published 1m bars FOR THE MARKET (see the block above), or None
    (never probed successfully). Cached: no probe while the cached value already reaches the end of the newest closed
    1m bucket; otherwise at most one probe per `_MARKET_PROBE_RETRY_S`, and never a wait on another thread's probe."""
    now_ts = float(_time.time() if now is None else now)
    through, probed_at = _market_pub.get("through"), _market_pub.get("probed_at")
    frontier = newest_closed_bucket("1", "eth", now_ts)
    target = (int(frontier) + 60) if frontier is not None else None
    if through is not None and target is not None and through >= target:
        return through
    if probed_at is not None and now_ts - probed_at < _MARKET_PROBE_RETRY_S:
        return through
    if not _market_probe_lock.acquire(blocking=False):
        return through
    try:
        _market_pub["probed_at"] = now_ts
        try:
            end = _fetch_market_reference_end()
        except Exception:                  # noqa: BLE001 — no watermark this time; retried after the floor
            end = None
        if end is not None:
            _market_pub["through"] = max(int(end), int(through or 0))
            if _market_pub["through"] != through:      # the clock AFTER the answer: an ask made before it did not know
                _market_pub["marks"] = (*(_market_pub.get("marks") or ())[1 - _MARKET_MARKS:], (_time.time(), _market_pub["through"]))
        try:
            _note_probe(now_ts, target, _market_pub["through"])
        except Exception:                  # noqa: BLE001 — observability never breaks a heal
            pass
        return _market_pub["through"]
    finally:
        _market_probe_lock.release()


def _newest_returned_end(tf: str, rows) -> int | None:
    """End (unix s) of the newest bar in a provider answer, or None (no usable row)."""
    try:
        ts = [int(r["t"]) for r in (rows or []) if isinstance(r, dict) and isinstance(r.get("t"), (int, float))]
    except (TypeError, ValueError):
        return None
    if not ts:
        return None
    t = max(ts)
    step = int(tf) * 60 if tf in ("1", "5", "15", "30") else 3600
    return _bucket_end(tf, t, step)


def _heal_intraday_tail(ticker_up: str, tf: str, last_ts: int, tail_only: bool = False) -> list:
    """`_ask_intraday_tail`, and the note that this tail is being asked for (`_last_session_unasked` reads it)."""
    now = _time.time()
    with _completeness_lock:
        note = _tail_asks.get((ticker_up, tf))
        if note is None or now - note[0] >= _EXT_COMPLETENESS_COOLDOWN:
            if len(_tail_asks) >= _COMPLETENESS_MAX_KEYS:
                _tail_asks.clear()              # bounded; a cleared note costs one more ask
            note = _tail_asks[(ticker_up, tf)] = [now, 0]
        note[1] += 1
    try:
        return _ask_intraday_tail(ticker_up, tf, last_ts, tail_only)
    finally:
        with _completeness_lock:
            note[1] -= 1


def _ask_intraday_tail(ticker_up: str, tf: str, last_ts: int, tail_only: bool = False) -> list:
    """The ONE intraday tail repair: provider delta → persist → record verification.

    ⚠️ The check instant is taken BEFORE the provider call, so a bar that closes while
    the call is in flight is never claimed. A raise anywhere (provider, or the SQLite
    write) propagates to the caller and verifies nothing.

    `tail_only` (request path): fetch ONLY the missing tail window — see
    `_delta_intraday`. The interior gap-fill scan runs afterwards in the background.

    ⭐ LOCAL FIRST for a DERIVED tf (30m / 60m, see `_local_tail_repair`): on the
    request path the missing buckets are rebuilt from the stored finer series and the
    provider is asked only when that series does not reach the frontier."""
    if tail_only and last_ts and _derived_base_tf(ticker_up, tf) is not None:
        _lt = _local_tail_repair(ticker_up, tf, int(last_ts))
        if _lt is not None:
            if _lt[1]:
                return _lt[2]             # the finer store covered the gap: no provider
            last_ts = _lt[0]              # provider fetches only what is still missing
    # ⭐ The market's publication watermark, read BEFORE the ask (see `market_published_through`).
    try:
        market_through = market_published_through()
    except Exception:                      # noqa: BLE001 — no watermark: the answer's own bars alone prove
        market_through = None
    checked_at = _time.time()
    status: dict = {}
    # Every write of this answer (incl. a derived tf's 15m base) carries its check instant:
    # it can never overwrite rows a NEWER check has sealed (`bars_sqlite.provider_check`).
    with _provider_write(checked_at):
        new = _delta_intraday(ticker_up, tf, last_ts, status=status, tail_only=tail_only)
        persisted = not new
        if new and not _is_intraday_stale(new):
            _sqlite.put_bars(ticker_up, tf, new, date_tf=False)
            persisted = True
    if status.get("ok"):
        # ⭐ THE PROOF REACHES ONLY WHAT WAS PUBLISHED (2026-11-25, review #2732). "Asked at `checked_at`, nothing
        # newer" proves nothing about a bucket the provider had not published yet: a heal at roll+1 s used to stamp
        # roll+1 s, and at the open (7-42 s publication lag) a heal at roll+5 s still did, so the router called a
        # one-short tail current. Now: never past `checked_at - TAIL_PROOF_LAG_S`, and only as far as this answer's
        # own newest bar or the market's publication watermark reaches. Neither = no proof.
        _reach = max((x for x in (_newest_returned_end(tf, new), market_through) if x is not None), default=None)
        # ⭐ The ASK instant travels with it: after the close `_reach` is the session's end however late the heal
        # asked, and a delete since the close (a later floor) must not void this re-ask (`verified_checked_at`).
        if _reach is not None:
            _mark_tail_verified(ticker_up, tf, min(checked_at - TAIL_PROOF_LAG_S, float(_reach)), checked_at)
        # ⭐ BAR CONTRACT seal: the provider rewrote the series from `window_start`
        # through `checked_at`, and those rows are in the store — so every bucket that
        # ended by `checked_at - SEAL_LAG_S` is FINAL (`complete_through` rests on this).
        # ⭐ ON THE SAME PUBLICATION PROOF (review #2732 round 2): a sealed ABSENT bucket is proven empty and never
        # re-read, so a seal over a minute the provider had not published yet (an open whose REST lag exceeds the
        # 45 s lag; 42 s was measured) would be a permanent hole. Final only as far as `_reach` (this answer's own
        # newest bar, or the market's watermark) reaches; neither = no seal.
        if persisted and status.get("window_start") is not None and _reach is not None:
            from api.services.bar_contract import SEAL_LAG_S
            _sqlite.record_sealed(ticker_up, tf, min(checked_at - SEAL_LAG_S, float(_reach)),
                                  status["window_start"], checked_at,
                                  covers_from=status.get("fill_from"))
    return new


# ── DERIVED TIMEFRAMES: ONE DERIVATION PATH FROM THE STORED BASE (2026-11-11) ──
# ⛔⛔ ROOT CAUSE. tf=30 (since #1037) and tf=60 are resamples of 15m, but their tail
# repair treated them as provider series of their own: it asked the provider for
# whole ET days of 15m, resampled in memory, stored only the 30m/60m result and
# threw the 15m away. Two consequences, both measured on production 2026-11-11
# 09:42 ET: (1) SPY tf=30 bars=1120 first answer ended at the previous evening's
# 19:30 bar (`delta-deadline`, unverified; a retry 3 s later the same) while SPY
# tf=15 — the very rows the 30m is built from — was current in the same store; the
# provider tail outlived the 2.5 s ceiling at the open. (2) every 30m/60m repair
# re-fetched base rows the store already held.
# ⭐ INVARIANT: a derived tf's stored bucket is ALWAYS `_resample_derived` of the
# STORED base (`_DERIVED_BASE_TF` = 15m) rows in that bucket. Every tail writer goes
# through `_derive_from_stored_base`:
#   * the provider delta (`_delta_intraday` tf 30/60) persists the 15m it fetched to
#     the 15m store FIRST, then derives from the store;
#   * the request-path repair (`_local_tail_repair`, run before any provider slot is
#     taken) derives from the store and asks the provider only when the rebuilt tail
#     is still not current — and then only from that rebuilt tail onward.
# Guards: the base must OVERLAP the target's newest stored bucket (it provably runs
# from where the target stops — a base that only began today cannot fabricate a
# contiguous tail), and a stored bucket is never replaced by a thinner one (lower
# volume = the base is missing rows there; the base's own gap-fill heals it first).
# The ETH-grid 60m (`session=eth`) is served straight from the 15m serve
# (`routers/bars._serve_eth_hourly`): the same base, no store of its own.
# Kill switch for the request-path rebuild only: BARS_LOCAL_DERIVE_TAIL=0.
_DERIVED_BASE_TF = "15"
_DERIVED_TFS = ("30", "60")
_LOCAL_DERIVE_ENABLED = _os.environ.get("BARS_LOCAL_DERIVE_TAIL", "1") == "1"

# ── 15m FROM THE LIVE 5m (2026-11-17) ──────────────────────────────────────────
# ⭐ On the bars tier a covered ticker's 5m series is current BY CONSTRUCTION: the
# universe stream writes every bucket (`bars_live_store`). 15m is the resample of those
# rows, and 30m/60m are resamples of 15m (above). So while the stream PROVES the 5m
# series (`bars_live_store.proven_through_s(ticker, "5")`), 15m takes the live 5m as
# its base and the whole 15m/30m/60m tail is rebuilt locally on the READ path
# (`_live_derive_on_read`): no provider call, no stale-while-revalidate, and no wait at
# a bucket boundary. Measured before this (2026-11-16, production Server-Timing): the
# slow intraday reads were 15m/30m/60m tails fetched from the provider while the 5m
# rows they are built from were already current in the same store.
# Without the proof (web pod, coverage flag off, stream silent, ticker not covered) the
# base is None for 15m and every path below behaves exactly as before.
# Guards, on top of the derived-tf guards above (overlap, complete buckets only, never a
# thinner bucket): the target's newest stored bucket must lie inside the window the live
# tier keeps complete (`bars_live_store.BACKFILL_DAYS` of 5m), and only rows that DIFFER
# from the stored ones are written. Kill switch: BARS_LIVE_DERIVE_15=0.
_LIVE_DERIVE_15_ENABLED = _os.environ.get("BARS_LIVE_DERIVE_15", "1") == "1"
_LIVE_BASE_TF = "5"
_LIVE_DERIVED_TFS = ("15", "30", "60")


def _live_base_proof(ticker_up: str):
    """The universe stream's proof (unix s) for `ticker_up`'s 5m series, or None."""
    if not (_LIVE_DERIVE_15_ENABLED and _LOCAL_DERIVE_ENABLED):
        return None
    try:
        from api.services import bars_live_store as _bls
        return _bls.proven_through_s(ticker_up, _LIVE_BASE_TF)
    except Exception:                      # noqa: BLE001 — no proof, the old paths run
        return None


def _live_window_floor(now: float | None = None) -> int:
    """Oldest instant whose 5m the live tier vouches for: it backfills BACKFILL_DAYS of
    5m for every ticker it covers and keeps the series contiguous from there."""
    try:
        from api.services import bars_live_store as _bls
        days = int(_bls.BACKFILL_DAYS)
    except Exception:                      # noqa: BLE001
        days = 14
    t = float(now if now is not None else _time.time())
    return int(t) - max(1, days - 1) * 86400


def _derived_base_tf(ticker_up: str, tf: str):
    """The stored base a derived `tf` is rebuilt from: 15m for 30m/60m; for 15m the live
    5m while the stream proves it; None = a provider series."""
    if tf in _DERIVED_TFS:
        return _DERIVED_BASE_TF
    if tf == "15" and _live_base_proof(ticker_up) is not None:
        return _LIVE_BASE_TF
    return None


def _derived_bucket_start(tf: str, t: int) -> int:
    if tf == "60":
        return bucket_60_et_unix_seconds(int(t))
    step = int(tf) * 60
    return int(t) // step * step


def _resample_derived(tf: str, base_rows: list[dict]) -> list[dict]:
    """THE derivation of a derived tf from its base rows (60 = TradingView session
    grid `SIXTY_MIN_GRID`; 15 and 30 = the ET clock floor, which is TradingView's grid)."""
    return _session_resample_hourly(base_rows) if tf == "60" else _resample_minutes(base_rows, int(tf))


def _derive_from_stored_base(ticker_up: str, tf: str, from_bucket: int,
                             base: str = _DERIVED_BASE_TF) -> list[dict]:
    """Derived `tf` buckets from `from_bucket` onward, built from the STORED base."""
    rows = [{"t": int(ts), "o": o, "h": h, "l": l, "c": c, "v": v}
            for ts, o, h, l, c, v in _sqlite.get_bars_since(ticker_up, base,
                                                            int(from_bucket) - 1)
            if o is not None and h is not None and l is not None and c is not None]
    return [b for b in _resample_derived(tf, rows) if b["t"] >= int(from_bucket)]


def _same_row(b: dict, r) -> bool:
    """A derived bucket equals the stored row `r` (ts, o, h, l, c, v)."""
    if r is None:
        return False
    try:
        return (int(b.get("v") or 0) == int(r[5] or 0)
                and all(abs(float(b[k]) - float(x)) <= 1e-9
                        for k, x in (("o", r[1]), ("h", r[2]), ("l", r[3]), ("c", r[4]))))
    except Exception:                      # noqa: BLE001 — unreadable: rewrite it
        return False


# ── ONE RULE FOR A DERIVED BAR, ON BOTH STORES (2026-12-14). ONE SWITCH: BARS_DERIVE_FROM_BASE ────────────────────────
# WHY. The device packs are built from the WORKER's store and /api/bars answers from BARS-API's, and the two derived their
# 15m / 30m / 60m by different rules. pack_reconcile's run of 2026-12-14 (~03:40Z, production b3380a9f91) flagged
# 231,925 ext-universe 30m bars (196,832 of them on high / low) and 135,282 60m, about 20 times their own 5m / 15m:
#   * the worker stores the vendor's NATIVE 5m and 15m (`ffseed_intraday.complete_session`) and derives 30m / 60m from
#     its stored 15m (`ffseed_intraday._derive` -> `_derive_from_stored_base`);
#   * bars-api derives 30m / 60m from 15m too, but out of step with its own stored 15m: the full-history fetch
#     (`_fetch_intraday` tf 30 / 60) derives them from a 15m read it never saves; `_delta_intraday` rewrites them only
#     inside the heal floor (`_delta_keep_bar`); the settle (`bars_live_store._settle_rederive`) only `_material`ly.
# The project's rule of truth is the family made of the 5m: pack_reconcile arbitrates high / low against the vendor's
# 15m MADE OF ITS OWN 5m, because a native 15m can carry a late print its own 5m never had (`bars_own_wicks` WHY).
# THE RULE, with the switch on, on both services (this code, one definition): a stored 15m bucket IS the resample of the
# stored 5m rows under it, and a stored 30m / 60m bucket IS the resample of the stored 15m rows under it
# (`_resample_derived`). Whenever 5m or 15m rows are written (`bars_sqlite.put_bars`, which calls `rederive_above`
# after its own commit; `put_bars_many`, `rederive_above_many`: one read for the batch), the 15m buckets above them
# are rebuilt from the stored 5m and the 30m / 60m buckets above those from the stored 15m, in the same call,
# batched: ONE statement that returns ONE row (`_derive_read`), reading exactly the rows under the touched buckets
# (indexed range reads, the series' edges by a seek NEXT to them, never its head).
# ⛔ WHY ONE ROW (2026-12-14, bars-api dry log: up to 998 ms a call, ~164 ms on average): Python's sqlite3 gives
# up the GIL around every sqlite3_step, once per statement and once per ROW, and on a serving process with busy threads
# each give-up costs up to a switch interval (5 ms) to get it back; the row-by-row planner made ~30 of them for a
# 1-row write. `tests/test_bars_derive_from_base.py` counts them and times the hook beside a busy thread. The plan runs
# after the write's commit, outside the write lock; "on" writes it compare-and-set on the base series' `rev`
# (`bars_sqlite.put_bars(expect_revs=)`): a base written in between is planned again, never overwritten from a stale
# plan. The callers that used to gate it
# call `rederive_span` over the range they read: `_delta_intraday`, the full-history fetch (which now SAVES its 15m
# first), `bars_live_store._settle_rederive`, `settle_share.apply_day`; `ffseed_intraday._store` goes through the hook,
# and the worker's pass builds its 15m from its 5m (`ffseed_intraday.tf_roles`).
# LEFT AS IT IS, counted per timeframe: a bucket with NO base rows under it (nothing is ever deleted: a deep 15m with no
# 5m behind it stays the vendor's); a bucket still forming (its end after now: the live tier's read path owns it,
# `_local_tail_repair`); a bucket the base series starts INSIDE (`head`: its first rows may not be stored); a stored row
# on another basis than its base (open or close beyond `spike_share.BASIS_TOL`: `basis`, the split repair's to settle);
# a 15m the spike repair changed itself (`spike`: its 5m may still hold the print); a missing bucket outside the stored
# span of its series (`outside`: never extends a series' head or tail, whose proofs belong to the tail paths). A row the
# same price at the grain (`same_price`) and the same whole shares is `same`; a changed row keeps every stored price
# that is the same price.
# THE SWITCH, read per call: BARS_DERIVE_FROM_BASE = "0" (default: off, every path byte-identical to before) | "dry"
# (computes and logs only: `[derive-from-base] (dry)` every BARS_DERIVE_FROM_BASE_LOG_S (300) with the planned changes
# per timeframe and the 20 largest; writes nothing) | "1". The one-off sweep of what is already stored:
# `bars_derive_backfill` (the same switch).
DERIVE_ENV = "BARS_DERIVE_FROM_BASE"
DERIVE_TOP = 20
#: the planned keys a dry tally keeps (each counted once however many writes plan it); past it, counted only
DERIVE_TALLY_KEYS = 50_000
_DERIVE_COUNTS = ("checked", "same", "changes", "written", "basis", "spike", "head", "forming", "outside", "invalid",
                  "spike_base", "thin_widen", "thin_narrow", "base_short", "vol_floor", "thin_rth", "halfday")
_DERIVE_TFS = ("15", "30", "60")
_DERIVE_HOOK_TFS = ("5", "15")
_PX_FIELDS = (("o", 1), ("h", 2), ("l", 3), ("c", 4))


def derive_own_mode() -> str:
    """"off" (the default) | "dry" | "on": THIS service's BARS_DERIVE_FROM_BASE, read per call. ⛔ Only the clamp
    (`derive_mode`) and the stamp (`derive_peer_step`) use it: every other reader goes through `derive_mode`
    (tests/test_bars_derive_peer.py rails the env read to this function and the backfill's "undo")."""
    v = _os.environ.get("BARS_DERIVE_FROM_BASE", "0").strip().lower()
    return {"1": "on", "on": "on", "true": "on", "dry": "dry"}.get(v, "off")


# ── THE TWO SERVICES SWITCH TOGETHER (2026-12-18) ───────────────────────────────────────────────────────────────────
# WHY. The rule runs on two stores: bars-api's (it answers /api/bars) and the worker's (it builds the device packs:
# `ffseed_intraday.tf_roles`, the seed's `_store` through the hook). Each read BARS_DERIVE_FROM_BASE from its OWN env,
# so one could be "1" while the other was "dry" (a var set on one service, a deploy that restarted one first), and the
# server's 15m / 30m / 60m and the packs' were then built by different rules: the very disagreement the rule exists
# to end. NOW each service stamps its own switch in R2 (`bars-derive/mode-<role>.json` = {mode, at}: `derive_peer_step`,
# every BARS_DERIVE_PEER_STEP_S (60) on its own thread, `derive_peer_start`) and reads the other's, and `derive_mode`
# is the LOWER of the two (off < dry < on). ⛔ FAIL CLOSED: a peer stamp that is absent, unreadable, or older than
# BARS_DERIVE_PEER_TTL_S (900) is not on: an "on" service then runs "dry" (counted: `peer_not_on`). "off" is off
# whatever the peer says. `derive_mode` reads only this dict and the clock: no network call on the hot path.
# THE AGE is judged ONCE, on the wall clock, when the stamp is read (`_derive_peer_take`: now minus the stamp's `at`);
# what is left of its TTL then runs down on THIS process's monotonic clock (`until`), which no wall-clock jump (and no
# test's pinned `_time`) can stretch or shrink.
DERIVE_PEER_ROLES = ("bars-api", "worker")
DERIVE_PEER_KEY = "bars-derive/mode-{role}.json"
_DERIVE_ORDER = ("off", "dry", "on")
#: the OTHER service's last stamp as read (mode None = unread / unreadable), and this service's own bookkeeping
_DERIVE_PEER: dict = {"role": None, "mode": None, "at": 0.0, "until": 0.0, "read_at": 0.0, "stamped_at": 0.0,
                      "peer_not_on": 0, "steps": 0, "errors": 0, "last": None}
_derive_peer_lock = _threading.Lock()


def derive_peer_ttl_s() -> float:
    try:
        return max(1.0, float(_os.environ.get("BARS_DERIVE_PEER_TTL_S") or 900))
    except ValueError:
        return 900.0


def derive_peer_step_s() -> float:
    try:
        return max(1.0, float(_os.environ.get("BARS_DERIVE_PEER_STEP_S") or 60))
    except ValueError:
        return 60.0


def _derive_peer_take(mode, at: float, now: float) -> None:
    """Keep the peer's stamp as read at wall time `now`: trusted for what is left of its TTL (a stamp older than the
    TTL, or further than it in the future, for none), counted from here on the monotonic clock."""
    left = derive_peer_ttl_s() - abs(now - at) if mode in _DERIVE_ORDER else -1.0
    _DERIVE_PEER.update(mode=mode, at=at, until=_monotonic() + left if left > 0 else 0.0)


def _derive_peer_fresh() -> bool:
    return _DERIVE_PEER["mode"] in _DERIVE_ORDER and _monotonic() <= _DERIVE_PEER["until"]


def _derive_peer_mode() -> str:
    """The peer's switch as this service may trust it: its stamp's mode while fresh, else "dry" (not on)."""
    return _DERIVE_PEER["mode"] if _derive_peer_fresh() else "dry"


def derive_mode() -> str:
    """"off" (the default) | "dry" | "on": the LOWER of this service's BARS_DERIVE_FROM_BASE (`derive_own_mode`) and the
    other service's fresh stamp (`derive_peer_step`), so bars-api and the worker switch together. Read per call on
    every service; never the network. Inside `derive_mode_pinned` (a worker build): the mode read at its start."""
    pinned = _DERIVE_PIN["mode"]
    if pinned is not None:
        return pinned
    return _derive_mode_live()


# ── ONE MODE PER BUILD (2026-12-18) ───────────────────────────────────────────────────────────────────────────────
# WHY. The worker reads the mode many times in one build: `ffseed_intraday.tf_roles` (the pass, the gated retry's
# proof count, the build), the backfill before it, the put_bars hook on every write of the pass. With the peer clamp
# the mode can now change WHILE a build runs (bars-api's stamp goes stale during a long restart: "on" drops to "dry"),
# and one build would then fetch its 15m natively for some symbols and derive it from the 5m for others. So the
# builder pins the mode it read at the START of each build (`ffseed.nightly`, each unit of `ffseed._loop`) for the
# whole of it, process-wide (the build fans out to pools): every reader in the worker sees that one mode until the
# build ends; the next build reads it afresh. Reentrant: an inner pin keeps the outer build's mode.
_DERIVE_PIN: dict = {"mode": None, "depth": 0}
_derive_pin_lock = _threading.Lock()


class derive_mode_pinned:
    """`with derive_mode_pinned() as mode:` `derive_mode()` answers `mode` (read once, here) in every thread of this
    process until the outermost pin exits."""

    def __enter__(self) -> str:
        with _derive_pin_lock:
            if _DERIVE_PIN["depth"] == 0:
                _DERIVE_PIN["mode"] = _derive_mode_live()
            _DERIVE_PIN["depth"] += 1
            return _DERIVE_PIN["mode"]

    def __exit__(self, *exc) -> bool:
        with _derive_pin_lock:
            _DERIVE_PIN["depth"] = max(0, _DERIVE_PIN["depth"] - 1)
            if _DERIVE_PIN["depth"] == 0:
                _DERIVE_PIN["mode"] = None
        return False


def _derive_mode_live() -> str:
    """`derive_mode` as of now, whatever is pinned."""
    own = derive_own_mode()
    if own == "off":
        return "off"
    peer = _derive_peer_mode()
    out = own if _DERIVE_ORDER.index(own) <= _DERIVE_ORDER.index(peer) else peer
    if own == "on" and out != "on":
        _DERIVE_PEER["peer_not_on"] += 1
    return out


def derive_peer_state() -> dict:
    """For status lines and probes: this service's switch, the peer's stamp as read, and the mode in force."""
    p = dict(_DERIVE_PEER)
    return {"role": p["role"], "own": derive_own_mode(), "peer": p["mode"], "peer_at": p["at"],
            "peer_fresh": _derive_peer_fresh(),
            "mode": derive_mode(), "pinned": _DERIVE_PIN["mode"] is not None, "read_at": p["read_at"], "stamped_at": p["stamped_at"],
            "peer_not_on": p["peer_not_on"], "steps": p["steps"], "errors": p["errors"], "ttl_s": derive_peer_ttl_s()}


def _derive_peer_parse(blob) -> tuple:
    """(mode, at) of a stamp's bytes, or (None, 0.0) for anything that is not a well-formed stamp."""
    try:
        d = _json.loads(blob)
        mode, at = d.get("mode"), float(d.get("at"))
        if mode in _DERIVE_ORDER and at == at and at > 0:          # (at == at: not NaN)
            return mode, at
    except Exception:  # noqa: BLE001 — None, bytes that are not JSON, a JSON that is not a stamp
        pass
    return None, 0.0


def derive_peer_step(role: str, get=None, put=None, now=None) -> dict:
    """One step for `role` ("bars-api" | "worker"): write this service's switch (`derive_own_mode`) as its stamp, then
    read the other role's stamp into `_DERIVE_PEER`. `get(key) -> bytes | None` and `put(key, bytes, content_type) ->
    bool` default to R2 (`data_sync`). Without R2 credentials nothing is read or written and the peer stays as last
    read (it goes stale by its age: not on). An unreadable peer is not on at once. Never raises."""
    try:
        if role not in DERIVE_PEER_ROLES:
            raise ValueError(f"unknown role {role!r}")
        if get is None or put is None:
            from api.services import data_sync
            if not data_sync.credentials_ok():
                return derive_peer_state()
            get = get or data_sync.get_bytes
            put = put or data_sync.put_bytes
        at = _time.time() if now is None else float(now)
        own = derive_own_mode()
        try:
            stamped = bool(put(DERIVE_PEER_KEY.format(role=role),
                               _json.dumps({"mode": own, "at": at}, sort_keys=True).encode(), "application/json"))
        except Exception:  # noqa: BLE001 — the peer sees this stamp age: not on there
            stamped = False
        other = next(r for r in DERIVE_PEER_ROLES if r != role)
        try:
            mode, peer_at = _derive_peer_parse(get(DERIVE_PEER_KEY.format(role=other)))
        except Exception:  # noqa: BLE001 — an unreadable peer is not on
            mode, peer_at = None, 0.0
        with _derive_peer_lock:
            _derive_peer_take(mode, peer_at, at)
            _DERIVE_PEER.update(role=role, read_at=at, steps=_DERIVE_PEER["steps"] + 1)
            if stamped:
                _DERIVE_PEER["stamped_at"] = at
            else:
                _DERIVE_PEER["errors"] += 1
        state = derive_peer_state()
        seen = (own, mode, state["peer_fresh"], state["mode"], stamped)
        if seen != _DERIVE_PEER["last"]:          # one line when anything in it changes, never one a minute
            _DERIVE_PEER["last"] = seen
            import logging as _lg
            _lg.getLogger(__name__).warning(
                "[derive-peer] %s: own %s, %s %s%s, in force %s%s", role, own, other, mode or "unread",
                "" if mode is None else f" ({round(at - peer_at)} s old)", state["mode"],
                "" if stamped else " (own stamp NOT written)")
        return state
    except Exception as e:  # noqa: BLE001 — fail closed: the peer is not on
        with _derive_peer_lock:
            _DERIVE_PEER.update(mode=None, at=0.0, until=0.0, errors=_DERIVE_PEER["errors"] + 1)
        import logging as _lg
        _lg.getLogger(__name__).warning("[derive-peer] step failed (peer treated as not on): %s", type(e).__name__)
        return {"mode": derive_mode(), "error": type(e).__name__}


_derive_peer_thread: dict = {"role": None}


def derive_peer_start(role: str) -> bool:
    """Start `role`'s stamp thread, once per process: bars-api beside its settle loop (`bars_live_store.start`), the
    worker beside its seed loop (`ffseed.start_ffseed_builder`). Its own thread, because those loops block for hours
    (a settle pass, a build) and the seed loop sleeps 30 min between turns: the stamp's cadence
    (BARS_DERIVE_PEER_STEP_S, 60) must stay well under the TTL (900). The first step runs at once. True when started."""
    with _derive_peer_lock:
        if _derive_peer_thread["role"] is not None or role not in DERIVE_PEER_ROLES:
            return False
        _derive_peer_thread["role"] = role
    tick = _threading.Event()                 # an Event's wait, never time.sleep: a test that stubs sleep stays apart

    def run():
        while True:
            derive_peer_step(role)
            tick.wait(derive_peer_step_s())
    _threading.Thread(target=_cpu_pin.bg(run), daemon=True, name="derive-peer").start()
    return True


def derive_log_every_s() -> float:
    try:
        return max(1.0, float(_os.environ.get("BARS_DERIVE_FROM_BASE_LOG_S") or 300))
    except ValueError:
        return 300.0


def derive_base_of(tf: str) -> str:
    """The stored base a derived `tf` is built from under the rule: 15m from the 5m, 30m / 60m from the 15m."""
    return _LIVE_BASE_TF if str(tf) == _DERIVED_BASE_TF else _DERIVED_BASE_TF


_derive_ctx = _threading.local()


class derive_deferred:
    """`with derive_deferred():` the put_bars hook (`rederive_above`) stays quiet on this thread. For a caller that
    rebuilds the buckets above its own writes itself, once, right after them (`rederive_span`); also the rule's own
    writes, so a derived write never triggers another."""

    def __enter__(self):
        _derive_ctx.busy = getattr(_derive_ctx, "busy", 0) + 1
        return self

    def __exit__(self, *exc):
        _derive_ctx.busy = max(0, getattr(_derive_ctx, "busy", 1) - 1)
        return False


class _no_provider_check:
    """The rule's writes carry no provider check of their own (a derivation, like a split repair's rewrite): a
    `provider_check` the caller opened (a fetch's write) must not judge them as a READ (`bars_sqlite._without_late_wicks`
    would keep the vendor's long wick over its own 5m's)."""

    def __enter__(self):
        self._prev = getattr(_sqlite._check_ctx, "at", None)
        _sqlite._check_ctx.at = None
        return self

    def __exit__(self, *exc):
        _sqlite._check_ctx.at = self._prev
        return False


def _raw_rows(c, sym: str, tf: str, lo: int, hi: int) -> dict:
    """{ts: (ts, o, h, l, c, v)} AS STORED in [lo, hi): SQL of its own, never the read door (what it writes is what it
    compared; a correction is never written into a row)."""
    return {int(r[0]): r for r in c.execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? AND ts>=? AND ts<? ORDER BY ts",
        (sym, str(tf), int(lo), int(hi))).fetchall()}


def _merge_spans(spans) -> list:
    """[[lo, hi), ...] ascending, the overlapping or touching ones joined."""
    out: list = []
    for lo, hi in sorted((int(a), int(b)) for a, b in spans):
        if hi <= lo:
            continue
        if out and lo <= out[-1][1]:
            out[-1][1] = max(out[-1][1], hi)
        else:
            out.append([lo, hi])
    return out


class _NotPlain(Exception):
    """A value the one-row read cannot carry exactly (a TEXT or BLOB in a price column): the row-by-row read."""


def _sql_num(x: str):
    """A value as `quote()` renders it: NULL, an INTEGER, or a REAL (always with a point or an exponent)."""
    if x == "NULL":
        return None
    if "." in x or "e" in x or "E" in x:
        return float(x)
    return int(x)


def _sql_rows(s) -> dict:
    """{ts: (ts, o, h, l, c, v)} ascending, from a `_DERIVE_ROWS` block."""
    if not s:
        return {}
    if "'" in s:
        raise _NotPlain
    out = {}
    for rec in s.split(";"):
        f = rec.split(",")
        t = int(f[0])
        out[t] = (t, *(_sql_num(x) for x in f[1:6]))
    return dict(sorted(out.items()))


#: the rows of one timeframe over the JSON list of [lo, hi) spans in :i<tf>: one primary-key range read per span
#: (CROSS JOIN keeps json_each outside), the values by `quote()` (a REAL as the text it round-trips through)
_DERIVE_ROWS = ("(SELECT group_concat(o.ts||','||quote(o.o)||','||quote(o.h)||','||quote(o.l)||','||quote(o.c)||','||"
                "quote(o.v), ';') FROM json_each(:i{tf}) j CROSS JOIN ohlcv o WHERE o.ticker=:s AND o.tf='{tf}' "
                "AND o.ts>=json_extract(j.value, '$[0]') AND o.ts<json_extract(j.value, '$[1]'))")
#: a series' first key as far as [lo, ...) needs it: the key BEFORE lo if there is one (the series starts earlier),
#: else its first key from lo on. A seek next to the rows read, never to the series' head (a cold page).
_DERIVE_FIRST = ("COALESCE((SELECT MAX(ts) FROM ohlcv WHERE ticker=:s AND tf='{tf}' AND ts<:lo{tf}), "
                 "(SELECT MIN(ts) FROM ohlcv WHERE ticker=:s AND tf='{tf}' AND ts>=:lo{tf}))")
#: ... and its last key as far as [..., hi) needs it
_DERIVE_LAST = ("COALESCE((SELECT MIN(ts) FROM ohlcv WHERE ticker=:s AND tf='{tf}' AND ts>=:hi{tf}), "
                "(SELECT MAX(ts) FROM ohlcv WHERE ticker=:s AND tf='{tf}' AND ts<:hi{tf}))")
#: the 15m keys the spike repair replaced (`spike_repair.repaired_keys`, its table) under the 5m spans
_DERIVE_SPIKE = ("(SELECT group_concat(k.ts) FROM json_each(:i5) j CROSS JOIN spike_repaired_keys k WHERE "
                 "k.ticker=:s AND k.tf='15' AND k.ts>=json_extract(j.value, '$[0]') "
                 "AND k.ts<json_extract(j.value, '$[1]'))")
_DERIVE_HAS_SPIKE = "(SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='spike_repaired_keys')"


def _derive_sql(spike: bool) -> str:
    cols = [_DERIVE_ROWS.format(tf=tf) for tf in ("5", "15", "30", "60")]
    cols.append(_DERIVE_FIRST.format(tf="5"))
    for tf in ("15", "30", "60"):
        cols += [_DERIVE_FIRST.format(tf=tf), _DERIVE_LAST.format(tf=tf)]
    cols += [f"(SELECT rev FROM series_meta WHERE ticker=:s AND tf='{tf}')" for tf in ("5", "15")]
    cols.append(_DERIVE_SPIKE if spike else f"NULL, {_DERIVE_HAS_SPIKE}")
    return "SELECT " + ", ".join(cols)


_DERIVE_SQL = {True: _derive_sql(True), False: _derive_sql(False)}
#: "auto": the one-row read where this SQLite carries every value exactly (`_derive_batched_ok`); "rows": the
#: row-by-row read (the fallback, and the equivalence tests)
_DERIVE_READ = "auto"
_derive_read_state: dict = {"exact": None, "spike": None}
#: the values the one-row read must give back exactly before it is used (one probe a process)
_DERIVE_PROBE = (78.10000000000001, 0.30000000000000004, 1 / 3, 123456.78901234567, 2.675, 3e-07, 99999.99999999999,
                 5.0, 1e16, 0.1, 7, -12, 4503599627370497.0)


def _derive_batched_ok(c) -> bool:
    ok = _derive_read_state["exact"]
    if ok is None:
        try:
            got = c.execute("SELECT " + ", ".join("quote(?)" for _ in _DERIVE_PROBE) +
                            ", (SELECT COUNT(*) FROM json_each('[[1, 2]]'))", _DERIVE_PROBE).fetchone()
            ok = got[-1] == 1 and all(type(_sql_num(g)) is type(p) and _sql_num(g) == p
                                      for g, p in zip(got, _DERIVE_PROBE))
        except Exception:                  # noqa: BLE001 — no JSON1, an old SQLite: the row-by-row read
            ok = False
        _derive_read_state["exact"] = ok
    return ok


def _derive_read_one(c, sym: str, spans: dict) -> dict:
    """The one-row read (`_DERIVE_SQL`): one statement, one row, whatever the write."""
    args = _derive_args(sym, spans)
    got, used = _derive_exec(lambda sp: [c.execute(_DERIVE_SQL[sp], args).fetchone()])
    return _derive_got(got[0], used)


def _derive_args(sym: str, spans: dict) -> dict:
    """`_DERIVE_SQL`'s parameters for one ticker's spans."""
    args = {"s": sym, **{f"i{tf}": _json.dumps(spans[tf]) for tf in ("5", "15", "30", "60")},
            "lo5": spans["5"][0][0]}
    for tf in ("15", "30", "60"):
        args[f"lo{tf}"], args[f"hi{tf}"] = spans[tf][0][0], spans[tf][-1][1]
    return args


def _derive_exec(run) -> tuple:
    """(rows, whether the spike column was read) of `run(spike)`: one `_DERIVE_SQL` row a ticker, read with or without
    the spike repair's table as this store has it (learnt once a process, followed if the table is made later)."""
    spike = _derive_read_state["spike"] is not False
    for _ in range(3):
        used = spike
        try:
            rows = run(used)
        except _sqlite.sqlite3.OperationalError as e:
            if not used or "spike_repaired_keys" not in str(e):
                raise
            _derive_read_state["spike"] = spike = False       # no spike repair here yet
            continue
        if not used and any(r[-1] for r in rows):
            _derive_read_state["spike"] = spike = True        # the table was made since
            continue
        return rows, used
    raise _NotPlain                                           # the table came and went meanwhile: row by row


def _derive_got(row, used: bool) -> dict:
    """One ticker's `_DERIVE_SQL` row as `_derive_read` answers it."""
    rows = {tf: _sql_rows(row[i]) for i, tf in enumerate(("5", "15", "30", "60"))}
    first5, f15, l15, f30, l30, f60, l60, rev5, rev15 = row[4:13]
    sp = row[13] if used else None
    return {"rows": rows, "first5": first5,
            "span": {tf: (f, l) if f is not None else None
                     for tf, f, l in (("15", f15, l15), ("30", f30, l30), ("60", f60, l60))},
            "spiked": {int(x) for x in str(sp).split(",")} if sp else set(),
            "revs": {"5": rev5, "15": rev15}}


def _derive_read_rows(c, sym: str, spans: dict) -> dict:
    """The same answer row by row (statement by statement): the fallback."""
    from api.services import spike_repair
    rows = {}
    for tf in ("5", "15", "30", "60"):
        got: dict = {}
        for lo, hi in spans[tf]:
            got.update(_raw_rows(c, sym, tf, lo, hi))
        rows[tf] = dict(sorted(got.items()))

    def one(sql, **kw):
        return c.execute("SELECT " + sql, {"s": sym, **kw}).fetchone()[0]
    span = {}
    for tf in ("15", "30", "60"):
        lo, hi = spans[tf][0][0], spans[tf][-1][1]
        f = one(_DERIVE_FIRST.format(tf=tf), **{f"lo{tf}": lo})
        span[tf] = (f, one(_DERIVE_LAST.format(tf=tf), **{f"hi{tf}": hi})) if f is not None else None
    spiked: set = set()
    for lo, hi in spans["5"]:
        spiked |= spike_repair.repaired_keys(sym, _DERIVED_BASE_TF, lo, hi)
    try:
        revs = _sqlite._series_revs(c, sym, ("5", "15"))
    except Exception:                      # noqa: BLE001 — no meta table: written without the compare-and-set
        revs = {}
    return {"rows": rows, "first5": one(_DERIVE_FIRST.format(tf="5"), lo5=spans["5"][0][0]), "span": span,
            "spiked": spiked, "revs": revs}


def _derive_read(c, sym: str, spans: dict) -> dict:
    """What a plan reads, for the spans {tf: [[lo, hi), ...]} (each non-empty): the rows of each timeframe there, the
    5m series' first key and the 15m / 30m / 60m series' (first, last) keys as far as those spans need them (None: no
    row), the spike repair's 15m keys under the 5m spans, and the 5m / 15m series' revs."""
    if _DERIVE_READ != "rows" and _derive_batched_ok(c):
        try:
            return _derive_read_one(c, sym, spans)
        except _NotPlain:
            pass
    return _derive_read_rows(c, sym, spans)


# ── A BATCH WRITE'S READ (2026-12-15): `_DERIVE_SQL` for MANY tickers in ONE statement returning ONE row ─────────────
# `bars_sqlite.put_bars_many` (the live tier's batch of up to the whole universe) runs the same hook as `put_bars`
# (`rederive_above_many`). One `_derive_read` a ticker would be one statement a ticker, each a GIL hand-off on the
# serving process (the block above `_derive_read`'s WHY); instead each ticker's `_derive_args` go in as one JSON array
# (:b) and every ticker's `_DERIVE_SQL` row comes back as one element of ONE `json_group_array` (the same column
# expressions, their parameters read from the ticker's element: `p.s` for `:s`). The values ride as `quote()` text
# inside the JSON, so they are read exactly as the one-ticker read reads them. DERIVE_MANY_CHUNK tickers a statement
# at most (the one row holds them all). A ticker the one row cannot carry exactly (`_NotPlain`) is read on its own.
DERIVE_MANY_CHUNK = 1000
_DERIVE_MANY_PARAMS = ("s", "i5", "i15", "i30", "i60", "lo5", "lo15", "hi15", "lo30", "hi30", "lo60", "hi60")


def _derive_many_sql(spike: bool) -> str:
    import re as _re
    cols = _re.sub(r":(" + "|".join(_DERIVE_MANY_PARAMS) + r")\b", r"p.\1", _derive_sql(spike)[len("SELECT "):])
    inner = ", ".join(f"json_extract(b.value, '$.{n}') AS {n}" for n in _DERIVE_MANY_PARAMS)
    return f"SELECT json_group_array(json_array(p.s, {cols})) FROM (SELECT {inner} FROM json_each(:b) b) p"


_DERIVE_MANY_SQL = {True: _derive_many_sql(True), False: _derive_many_sql(False)}


def _derive_read_many(c, spans_by_sym: dict) -> dict:
    """{sym: what `_derive_read(c, sym, spans)` answers} for every ticker of {sym: spans}, in ONE statement per
    DERIVE_MANY_CHUNK tickers (block above). The row-by-row read (`_DERIVE_READ` "rows", or no exact one-row read
    here) and a ticker the one row cannot carry go through `_derive_read`, a ticker at a time."""
    out: dict = {}
    syms = list(spans_by_sym)
    if _DERIVE_READ != "rows" and _derive_batched_ok(c):
        for i in range(0, len(syms), DERIVE_MANY_CHUNK):
            part = syms[i:i + DERIVE_MANY_CHUNK]
            arg = {"b": _json.dumps([_derive_args(s, spans_by_sym[s]) for s in part])}
            try:
                els, used = _derive_exec(lambda sp: _json.loads(c.execute(_DERIVE_MANY_SQL[sp], arg).fetchone()[0]
                                                                or "[]"))
            except _NotPlain:
                continue
            for el in els:
                try:
                    out[el[0]] = _derive_got(el[1:], used)
                except _NotPlain:
                    pass
    for s in syms:
        if s not in out:
            out[s] = _derive_read(c, s, spans_by_sym[s])
    return out


def _valid_row(r) -> bool:
    return r is not None and None not in tuple(r[1:6])


def _row_bar(r) -> dict:
    return {"t": int(r[0]), "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}


def _derived_differs(b: dict, r) -> bool:
    """The resample `b` is not the stored row `r`: a price past half a PRICE_DP tick (`same_price`), or any whole
    share of volume."""
    try:
        return (any(not same_price(b[k], r[i]) for k, i in _PX_FIELDS)
                or int(float(b.get("v") or 0)) != int(float(r[5] or 0)))
    except (TypeError, ValueError):
        return True


def _keep_digits(b: dict, r) -> dict:
    """The rebuilt bar keeps every stored price that is the same price (only what differs moves)."""
    out = {"t": int(b["t"]), "o": b["o"], "h": b["h"], "l": b["l"], "c": b["c"], "v": int(float(b.get("v") or 0))}
    if r is not None:
        for k, i in _PX_FIELDS:
            if same_price(out[k], r[i]):
                out[k] = r[i]
    return out


def _judge(sym: str, tf: str, b0: int, made: dict, r, span, counts: dict, *, insert: bool) -> bool:
    """Is the rebuilt bucket `made` at `b0` to be written over the stored row `r`? Counts why not (block above)."""
    from api.services.spike_share import _near
    if r is None:
        if not insert or span is None or not (span[0] <= b0 <= span[1]):
            counts["outside"] += 1
            return False
        return True
    if not _valid_row(r):
        counts["invalid"] += 1
        return False
    if not _derived_differs(made, r):
        counts["same"] += 1
        return False
    if not (_near(made["o"], r[1]) and _near(made["c"], r[4])):
        counts["basis"] += 1
        return False
    return True


# ── A DERIVE NEVER LOSES PRINTS (2026-12-17): the stored bar stays where its base cannot explain it ────────────────────
# WHY. bars-api's `[derive-from-base] (dry)` lines of 12-16 / 12-17 (79 lines): of the sampled modifications 623 GAIN
# (the base more complete than the stored bar, mostly the forming bar), 40 fill a missing bar, but 28 extended-hours ones
# LOSE real data: LAES 15m 12-02 09:00Z volume 881,325 -> 262,524 and high 2.42 -> 2.33, TENB 15m 12-03 09:00Z 18,104 ->
# 4,001 and low 50.8 -> 51.46, XNDU / INFQ / CRCL / USO 15m 12-03..04 09:00Z (the 04:00 ET bucket): the stored 5m base
# lacks prints the vendor's native bar has. A rebuilt bar replaces a stored one only where the base holds the stored
# bar's SHARES; else `base_short` (counted beside the other reasons; the stored row stays whole, and the 30m / 60m above
# are built from it): its volume is under the stored bar's by more than the store's volume rounding,
# DERIVE_VOL_TOL_PER_MIN shares a MINUTE of the bucket. Every stored volume is truncated to whole shares at the door
# (`bars_sqlite._row_values`, `int(v)`) and the live tier's 5m is the sum of its minutes, each truncated so
# (`bars_live_store.ingest`), so a bucket its base fully explains may come up to one share a minute short: the same
# lines' regular-hours "losses" are exactly that (GOOGL 15m 12-16 -9 / -8 shares, CRWV 15m -8, ANT 60m 11-19
# 131,605,371 -> 131,605,364, VOT 60m 42,386 -> 42,380), and are rebuilt. The volume alone catches every losing case
# of those lines (LAES, TENB, XNDU, INFQ, CRCL, USO, SOXL, PURR, RBRK, WDC).
# ⛔ (owner's ruling, 2026-12-17) VOLUME ONLY, NEVER THE RANGE: a stored high / low no base row reaches, with the base's
# shares, is the bad print the rule exists to remove (ABM 60m 46.07, AAOZ 15m 39.735, AAOG 15m 0.36, the native 15m's
# late print: the base guard's REMOVALS) and is rebuilt. #5306 first skipped a narrower range too; that blocked them.
# Every mode, every path of the rule (the hook, `rederive_span`, the backfill: `_plan_from` is the one planner).
DERIVE_VOL_TOL_PER_MIN = 1


# ⛔ A DERIVE NEVER LOWERS A STORED VOLUME (2026-12-17, the second ruling). The dry lines after #5311 (23 lines): 168
# sampled modifications LOWER the stored volume, each by 1-5 shares, inside the rounding above. 144 change nothing else
# (CGC, HAWK, LPLA, ZETA, GERN, MVST...): a write that only takes shares away repairs nothing. 24 also fix a price, the
# rule's point (IWO low 338.4346 -> 340.63, OBX 16.5466, MEI 5.4578, FRVO, VGNT high 45.3281, ONL): those are wanted.
# THE RULE: a rebuild may fix prices and ADD volume, never lower the stored volume. Inside the rounding the rebuilt bar
# carries max(stored, rebuilt) shares, so a row whose only change was fewer shares is `same` (not written) and a price
# fix keeps the stored shares; past the rounding the stored row stays whole (`base_short`, above). ONE AUTHORITY over a
# derived bar's volume, `_derive_volume` (it absorbed #5311's `_base_short`), on every path of the rule (`_plan_from`:
# the hook, `rederive_span`, the backfill). Counted per timeframe as `vol_floor`: a rebuild the stored shares raised.
# ⛔ EXCEPT 30m / 60m (2026-12-23, the third ruling; supersedes the second for these two): their volume IS the sum of
# the stored 15m's whole shares, exactly, inside the rounding too. WHY: the history lake and every device pack build a
# 30m / 60m that way (`tools/history_lake/server_volume.py`, rule 1: the 15m bars' whole shares), so a stored 30m / 60m
# the floor held up by a share or two of an older writer's rounding (the full-history fetch's trunc of the exact sum)
# made the chart's lake / pack candle disagree with /api/bars on volume alone, prices identical: CLEAN1222's "volume
# grain" wrong-candle switches (VOX 60m 2026-07-14 13:30 CT: stored 11,647, its own four 15m 4,813 + 2,069 + 2,355 +
# 2,408 = 11,645 = the lake's). A public-REST sample of 2026-12-23 (15 tickers, 2026-05..07): 1,690 of 11,338 30m and
# 395 of 6,272 60m buckets stored 1-2 shares over their own 15m, each equal to the lake. So the floor stays for the 15m
# (the lake's 15m is the exact sum of its minutes: a stored native 15m, truncated, is that already, and the 5m's sum of
# truncated parts is under it) and is gone for DERIVE_VOL_EXACT_TFS. Past the rounding it is `base_short` as before.
# Pinned equal to the lake's rolled series by tests/test_bars_derive_rolled_volume.py (bars-api never imports tools/).
# ⛔ ONLY A WHOLE GROUP (review of #6297): the exact volume is written only when the stored 15m hold EVERY 15m slot of the
# bucket (`whole`: 4 for a 60m, 2 for a 30m and for the 60m grid's 30-minute 09:00 stub / 15:30 half bar). A bucket
# missing a 15m part would sum fewer prints than the stored bar holds: it keeps the floor, as before.
DERIVE_VOL_EXACT_TFS = ("30", "60")


def _derive_volume(tf: str, made: dict, r, whole: bool = False) -> tuple:
    """(the rebuilt bar `made` as the rule may write it over the stored row `r` (ts, o, h, l, c, v), short). `short`:
    it would LOSE shares (prints) the stored row holds past the rounding (`base_short`: the stored row stays whole);
    otherwise its volume is never under the stored one (blocks above), except a 30m / 60m whose group is `whole`
    (DERIVE_VOL_EXACT_TFS: the 15m's exact whole shares). `r` None (a bucket the store lacks): `made`."""
    if r is None:
        return made, False
    try:
        new_v, old_v = int(float(made.get("v") or 0)), int(float(r[5] or 0))
    except (TypeError, ValueError):
        return made, True                        # a value that cannot be compared: the stored row stays
    if new_v < old_v - DERIVE_VOL_TOL_PER_MIN * int(tf):
        return made, True
    if new_v < old_v and not (whole and tf in DERIVE_VOL_EXACT_TFS):
        return {**made, "v": old_v}, False
    return made, False


# ── THE BASE MUST BE TRUSTWORTHY FOR ITS BUCKET (2026-12-15): the rule never imports a bad print ──────────────────────────
# WHY. bars-api's first `[derive-backfill] (dry)` (2026-12-15 06:19Z, tickers A..ABNB, 400 days): 208,507 rows would
# change, and its largest changes CUT BOTH WAYS. REMOVALS, the rule's point (a native bar's print its own base never
# had): ABM 60m 2026-06-05 06:00 ET high 46.07 -> 40.52, AAOZ 15m 11-06 10:00 high 39.735 -> 35.17, AAOG 15m 11-09 07:45
# low 0.36 -> 0.3914. IMPORTS, the opposite: AAON 15m 2026-05-07 07:15 [110, 120, 110, 120, 3718] -> [110, 143, 110,
# 120, 109474], AAON 60m 09-22 08:00 high 78.034 -> 93.81, ABG 15m / 30m / 60m 07-29 16:00 low 248.26 -> 213.33, AAOI
# 60m 02-20 06:00 high 46.9 -> 53.12: thin EXTENDED-HOURS buckets where a stored 5m (or 15m) carries a stray print the
# native bar did not. Nothing judged the base: the spike repair reaches HISTORY_DAYS back and flags a wick beyond a
# bar's own BODY, so a one-print 5m (o = h = l = c = the print) passes it.
# THE GUARD (`_derive_guard`), on an EXTENDED-HOURS bucket only (`_derive_eth`: it starts before the regular open or
# from the regular close, or on a day that does not trade; no 15m / 30m / 60m bucket straddles the open or the close).
# A regular-session bucket follows the rule as before.
#   (a) `spike_base`: the rebuilt high (low) reaches past the stored bar's and comes from ONE base row that is an
#       isolated outlier (`_derive_isolated`): past the stored bar's high (low) and every other base row within
#       DERIVE_NEAR_S of the bucket (its own rows included) by more than the spike repair's flag threshold
#       (`spike_repair.flag_threshold`: FLAG_RANGE_MULT x those rows' median range, or FLAG_PRICE_PCT of the price).
#       The base is not trustworthy for that bucket: the stored row stays WHOLE (its volume too: the print's shares
#       came with it), and a bucket the store does not hold is not inserted from it.
#   (b) THIN: the stored bar's volume or the rebuilt one's under BARS_DERIVE_THIN_VOL shares (DERIVE_THIN_VOL; 0 = no
#       bucket is thin). The base never WIDENS the stored range (`thin_widen`: the stored high / low stays), and
#       narrows it only where the stored extreme is itself an isolated outlier by the same test against the base rows
#       (`thin_narrow` where it is not: it stays). Open, close and volume follow the rule; a row whose open or close
#       would then fall outside the range it keeps stays whole.
# Counted per timeframe beside the rule's other guards (the dry lines' `skipped`, the backfill's); `refused_out` gets
# each refused row (the backfill's dry line names the largest). `bars_15m_from_5m` (the same 5m -> 15m rule over the
# last sessions) runs (a) and (b)'s no-widening too; its narrowing (the AZO late close print) stays its own.
# (2026-12-17) `_derive_volume` runs before this guard: a rebuilt bar SHORT of the stored bar's shares is never written,
# and one inside the rounding carries the stored bar's shares (never fewer).
# ── (c) A THIN REGULAR-HOURS BUCKET KEEPS ITS STORED BAR (2026-12-18) ──────────────────────────────────────────────────
# WHY. BARS_DERIVE_FROM_BASE=1 ran 2026-12-17 22:51Z to 12-18 06:02Z; graded against Massive, about 3% of its writes got
# worse (`bars_derive_regrade`'s module doc). The regular-hours ones were stray prints in THIN buckets the guard above
# never judged (it returned at once for every regular-hours bucket): SLGL 2026-09-14 / 09-15, ABLG 2026-06-22 09:30. In
# a bucket of a few thousand shares one odd print of the base sets the range, and a 5m missing under it (a name that
# does not trade every five minutes) leaves the rebuild a part of the bucket only.
# THE GUARD, regular hours: a bucket is THIN when min(the stored bar's shares, the rebuilt bar's) is under
# BARS_DERIVE_RTH_THIN_VOL (default DERIVE_RTH_THIN_VOL), or the base holds fewer rows inside [start, end) than the
# bucket has base slots (a 15m: three 5m; a 30m: two 15m; a 60m: four, the 15:30 bar two). A thin bucket is NOT
# written (`thin_rth`, counted beside the guards above): the stored row stays whole, and one the store lacks is not
# inserted from it. THE DEFAULT (100,000 shares, twice the extended hours' DERIVE_THIN_VOL) is chosen to err toward
# keeping: a kept bucket is the vendor's bar, exactly what the store holds with the switch off, so a number too high
# costs only fixes not made (the vendor check still mends those against Massive), never a worse bar; a number too low
# writes the SLGL / ABLG kind. "0": no regular-hours bucket is thin (the guard is off).
DERIVE_NEAR_S = 3600
DERIVE_THIN_VOL = 50_000
DERIVE_RTH_THIN_VOL = 100_000
DERIVE_GUARD_COUNTS = ("spike_base", "thin_widen", "thin_narrow", "thin_rth")
_DERIVE_ET = _ZI("America/New_York")


def derive_thin_vol() -> int:
    """BARS_DERIVE_THIN_VOL (shares, default DERIVE_THIN_VOL): an extended-hours bucket under it is thin."""
    try:
        return max(0, int(float(_os.environ.get("BARS_DERIVE_THIN_VOL") or DERIVE_THIN_VOL)))
    except ValueError:
        return DERIVE_THIN_VOL


def derive_rth_thin_vol() -> int:
    """BARS_DERIVE_RTH_THIN_VOL (shares, default DERIVE_RTH_THIN_VOL): a regular-hours bucket under it is thin; 0: the
    regular-hours guard is off (block above)."""
    try:
        return max(0, int(float(_os.environ.get("BARS_DERIVE_RTH_THIN_VOL") or DERIVE_RTH_THIN_VOL)))
    except ValueError:
        return DERIVE_RTH_THIN_VOL


def _derive_rth_thin(tf: str, b0: int, end: int, made: dict, r, near: list) -> bool:
    """The regular-hours bucket [b0, end) is thin (block above): its stored or rebuilt shares under
    BARS_DERIVE_RTH_THIN_VOL, or fewer base rows of `near` inside it than it has base slots."""
    floor = derive_rth_thin_vol()
    if floor <= 0:
        return False
    try:
        vols = [float(made.get("v") or 0)] + ([float(r[5] or 0)] if r is not None else [])
    except (TypeError, ValueError):
        return True                              # a volume that cannot be read: the stored row stays
    if min(vols) < floor:
        return True
    step = 300 if str(tf) == _DERIVED_BASE_TF else 900
    slots = max(1, (int(end) - int(b0)) // step)
    return sum(1 for b in near if int(b0) <= int(b["t"]) < int(end)) < slots


def _derive_eth(b0: int) -> bool:
    """The bucket starting at `b0` is of the extended hours (before the regular open, from its close, or a day that
    does not trade)."""
    from api.services import rth_calendar as cal
    d = datetime.fromtimestamp(int(b0), _DERIVE_ET)
    m = d.hour * 60 + d.minute
    return not cal.is_trading_day(d.date()) or m < cal.RTH_OPEN_MIN or m >= cal.rth_close_min(
        int(d.strftime("%Y%m%d")))


# ── (d) A HALF DAY'S AFTERNOON IS NEVER REBUILT (2026-12-18) ────────────────────────────────────────────────────────────
# On a half day (`rth_calendar.rth_close_min` = RTH_EARLY_CLOSE_MIN, 13:00 ET) Massive's bars from 13:00 to 16:00 ET are
# rebuilt from trades its own bars do not hold (`bars_vendor_check._gaps`, `halfday_gap`), so a base there cannot say
# what the bar above it is. `_plan_from` plans no bucket that meets [13:00, 16:00) ET of a half day (`halfday`,
# counted); the 12:45 15m and the 12:30 60m (which ends at the 13:00 close) are planned as before.
def _derive_halfday(b0: int, end: int) -> bool:
    """[b0, end) meets 13:00-16:00 ET of a half day (block above)."""
    from api.services import rth_calendar as cal
    d = datetime.fromtimestamp(int(b0), _DERIVE_ET)
    if cal.rth_close_min(int(d.strftime("%Y%m%d"))) != cal.RTH_EARLY_CLOSE_MIN:
        return False
    lo = int(datetime(d.year, d.month, d.day, cal.RTH_EARLY_CLOSE_MIN // 60, cal.RTH_EARLY_CLOSE_MIN % 60,
                      tzinfo=_DERIVE_ET).timestamp())
    hi = int(datetime(d.year, d.month, d.day, cal.RTH_CLOSE_MIN // 60, cal.RTH_CLOSE_MIN % 60,
                      tzinfo=_DERIVE_ET).timestamp())
    return int(b0) < hi and int(end) > lo


def _derive_near(keys: list, rows: dict, b0: int, end: int) -> list:
    """The base rows (dicts) within DERIVE_NEAR_S of the bucket [b0, end), its own included. `keys`: `rows`' keys,
    ascending."""
    import bisect
    i, j = bisect.bisect_left(keys, int(b0) - DERIVE_NEAR_S), bisect.bisect_left(keys, int(end) + DERIVE_NEAR_S)
    return [rows[k] for k in keys[i:j]]


def _derive_isolated(x, side: str, rows: list, stored, o, c, *, suspect: bool) -> bool:
    """`x` (a high: side "h"; a low: "l") is past every row of `rows` and `stored` (a price, or None) by more than the
    spike repair's flag threshold over those rows' median range. `suspect`: `x` is one of `rows`' own, and that one row
    is not judged against itself (a second row reaching it: not isolated)."""
    import statistics
    from api.services.spike_repair import flag_threshold
    others = list(rows)
    if suspect:
        for i, b in enumerate(others):
            if same_price(b[side], x):
                del others[i]
                break
    ref = [float(b[side]) for b in others] + ([float(stored)] if stored is not None else [])
    if not ref:
        return False
    med = statistics.median(float(b["h"]) - float(b["l"]) for b in others) if others else 0.0
    thr = flag_threshold(med, o, c)
    return float(x) - max(ref) > thr if side == "h" else min(ref) - float(x) > thr


def _derive_guard(tf: str, b0: int, made: dict, r, near: list, counts: dict, refused: list | None = None, *,
                  narrow: bool = True, end: int | None = None) -> dict | None:
    """The rebuilt bucket `made` as it may be written over the stored row `r` (or None: not written), by the guard
    above; `near`: the base rows within DERIVE_NEAR_S of the bucket (`_derive_near`). Counts why into `counts`,
    and each refused row into `refused` as (tf, start, the stored (o, h, l, c, v) or None, the rebuilt bar, why).
    `narrow=False`: (b) never keeps a stored extreme the base narrows (`bars_15m_from_5m`'s own). `end`: the bucket's
    end (`_bucket_end`; the regular-hours guard counts its base rows in [b0, end))."""
    old = tuple(r[1:6]) if r is not None else None

    def note(why: str) -> None:
        counts[why] = counts.get(why, 0) + 1
        if refused is not None:
            refused.append((str(tf), int(b0), old, dict(made), why))
    if not _derive_eth(b0):
        end = int(end) if end is not None else _bucket_end(str(tf), int(b0), int(tf) * 60)
        if _derive_rth_thin(tf, b0, end, made, r, near):
            return note("thin_rth")              # (c): the stored row stays whole (block above DERIVE_NEAR_S)
        return made
    if r is None:
        o, c = made["o"], made["c"]
        if (_derive_isolated(made["h"], "h", near, None, o, c, suspect=True)
                or _derive_isolated(made["l"], "l", near, None, o, c, suspect=True)):
            return note("spike_base")
        return made
    so, sh, sl, sc, sv = (float(x) for x in r[1:6])
    h, l = float(made["h"]), float(made["l"])
    wide_h = h > sh and not same_price(h, sh)
    wide_l = l < sl and not same_price(l, sl)
    if ((wide_h and _derive_isolated(h, "h", near, sh, so, sc, suspect=True))
            or (wide_l and _derive_isolated(l, "l", near, sl, so, sc, suspect=True))):
        return note("spike_base")
    if min(sv, float(made.get("v") or 0)) >= derive_thin_vol():
        return made
    keep_h = wide_h or (narrow and h < sh and not same_price(h, sh)
                        and not _derive_isolated(sh, "h", near, None, so, sc, suspect=False))
    keep_l = wide_l or (narrow and l > sl and not same_price(l, sl)
                        and not _derive_isolated(sl, "l", near, None, so, sc, suspect=False))
    if not (keep_h or keep_l):
        return made
    why = "thin_widen" if wide_h or wide_l else "thin_narrow"
    out = dict(made)
    if keep_h:
        out["h"] = r[2]
    if keep_l:
        out["l"] = r[3]
    top, bottom = max(float(out["o"]), float(out["c"])), min(float(out["o"]), float(out["c"]))
    if (top > float(out["h"]) and not same_price(top, out["h"])) or (
            bottom < float(out["l"]) and not same_price(bottom, out["l"])) or not _derived_differs(out, r):
        return note(why)                         # the stored row stays whole
    note(why)
    return out


def plan_rederive(ticker: str, *, fifteen=None, lo: int | None = None, hi: int | None = None, insert: bool = True,
                  whole_hi: int | None = None, now: float | None = None, conn=None, revs_out: dict | None = None,
                  refused_out: list | None = None):
    """READ ONLY. ({tf: [(start, the stored (o, h, l, c, v) or None, the rebuilt bar)]}, {tf: counts}) for "15" / "30" /
    "60": the 15m buckets `fifteen` (keys; a 5m key names its 15m bucket) or every 15m slot in [lo, hi), rebuilt from
    the stored 5m, then the 30m / 60m buckets above them (keys mode) or above every stored 15m in [lo, hi) (span mode),
    rebuilt from the 15m AS THEY WILL STAND. `insert`: a bucket its series lacks inside its stored span is planned too.
    `whole_hi`: only buckets ending by it. ONE read (`_derive_read`) of exactly the rows under the touched buckets
    (keys mode: those buckets' 5m, their 30m / 60m parents' 15m, the parents themselves; an extended-hours bucket's
    with the base rows within DERIVE_NEAR_S of it, which its guard judges it against), whatever the size (block
    above). `revs_out`: the 5m / 15m series' revs the plan was read at (the compare-and-set of `_apply_rederive`).
    `refused_out`: each row the base guard refused (`_derive_guard`)."""
    sym = str(ticker).upper()
    c = conn if conn is not None else _sqlite._conn()
    now = int(now if now is not None else _time.time())
    sp = _plan_spans(fifteen, lo, hi)
    if sp is None:
        return _plan_empty()
    got = _derive_read(c, sym, sp[3])
    if revs_out is not None:
        revs_out.update(got["revs"])
    return _plan_from(sym, got, sp, insert=insert, whole_hi=whole_hi, now=now, refused_out=refused_out)


def _plan_empty() -> tuple:
    return {tf: [] for tf in _DERIVE_TFS}, {tf: dict.fromkeys(_DERIVE_COUNTS, 0) for tf in _DERIVE_TFS}


def _plan_spans(fifteen=None, lo: int | None = None, hi: int | None = None):
    """What `plan_rederive` reads: (cand, q_lo, q_hi, spans {tf: [[lo, hi), ...]}), or None (nothing to plan)."""
    if fifteen is not None:
        cand = {int(k) // 900 * 900 for k in fifteen}
        if not cand:
            return None
        q_lo, q_hi = min(cand), max(cand) + 900
        p30 = {_derived_bucket_start("30", q) for q in cand}
        p60 = {_derived_bucket_start("60", q) for q in cand}

        def pad(a: int, b: int) -> tuple:         # an extended-hours bucket's guard reads its neighbours too
            return (a - DERIVE_NEAR_S, b + DERIVE_NEAR_S) if _derive_eth(a) else (a, b)
        spans = {"5": _merge_spans(pad(b, b + 900) for b in cand),
                 "15": _merge_spans([pad(p, p + 1800) for p in p30] + [pad(p, _bucket_end("60", p, 3600)) for p in p60]),
                 "30": _merge_spans((p, p + 1) for p in p30), "60": _merge_spans((p, p + 1) for p in p60)}
    else:
        cand = None
        q_lo, q_hi = int(lo) // 900 * 900, int(hi)
        if q_hi <= q_lo:
            return None
        last = q_hi - 1
        p_lo = min(_derived_bucket_start("30", q_lo), _derived_bucket_start("60", q_lo))
        p_hi = max(_derived_bucket_start("30", last) + 1800,
                   _bucket_end("60", _derived_bucket_start("60", last), 3600)) + 1
        # the 5m of WHOLE 15m buckets: a span that ends inside one (`hi` = now, a key + an hour) reads that bucket's 5m
        # to its end, or the bucket would be rebuilt from its first rows only
        # (and the base rows within DERIVE_NEAR_S around them: what an extended-hours bucket's guard reads)
        spans = {"5": [[q_lo - DERIVE_NEAR_S, -(-q_hi // 900) * 900 + DERIVE_NEAR_S]],
                 "15": [[p_lo - DERIVE_NEAR_S, p_hi + DERIVE_NEAR_S]],
                 **{tf: [[_derived_bucket_start(tf, q_lo), _derived_bucket_start(tf, last) + 1]] for tf in ("30", "60")}}
    return cand, q_lo, q_hi, spans


def _plan_from(sym: str, got: dict, sp: tuple, *, insert: bool, whole_hi: int | None, now: int,
               refused_out: list | None):
    """`plan_rederive` over what the read (`_derive_read`, or `_derive_read_many` for a batch) gave for the spans of
    `_plan_spans` (`sp`). READ NOTHING: the one definition of the plan, whichever read fed it."""
    cand, q_lo, q_hi, _spans = sp
    changes, counts = _plan_empty()
    five, held15 = got["rows"]["5"], got["rows"]["15"]
    near5 = {t: _row_bar(r) for t, r in five.items() if _valid_row(r)}
    keys5 = sorted(near5)
    end5 = -(-q_hi // 900) * 900
    base5 = [b for t, b in near5.items() if (q_lo <= t < end5 if cand is None else t // 900 * 900 in cand)]
    made15 = {int(b["t"]): b for b in _resample_derived(_DERIVED_BASE_TF, base5)} if base5 else {}
    first5 = got["first5"] if made15 else None
    span15 = got["span"]["15"]
    spiked = got["spiked"] if made15 else set()
    new15: dict = {}
    k15 = counts["15"]
    for b0 in sorted(made15):
        k15["checked"] += 1
        if b0 + 900 > now or (whole_hi is not None and b0 + 900 > int(whole_hi)):
            k15["forming"] += 1
            continue
        if first5 is not None and first5 > b0:
            k15["head"] += 1                     # the 5m series starts inside this bucket
            continue
        if _derive_halfday(b0, b0 + 900):
            k15["halfday"] += 1                  # (d) a half day's 13:00-16:00 ET (block above `_derive_halfday`)
            continue
        r = held15.get(b0)
        made, short = _derive_volume("15", made15[b0], r)   # never under the stored shares (block above it)
        if made is not made15[b0]:
            k15["vol_floor"] += 1
        if not _judge(sym, "15", b0, made, r, span15, k15, insert=insert):
            continue
        if b0 in spiked:
            k15["spike"] += 1                    # the spike repair's own 15m stays
            continue
        if short:
            k15["base_short"] += 1               # the stored 15m holds prints its 5m lacks (`_derive_volume`)
            continue
        new = _derive_guard("15", b0, _keep_digits(made, r), r, _derive_near(keys5, near5, b0, b0 + 900), k15,
                            refused_out, end=b0 + 900)
        if new is None:
            continue                             # the base is not trustworthy for this bucket (block above)
        new15[b0] = new
        changes["15"].append((b0, tuple(r[1:6]) if r is not None else None, new))
        k15["changes"] += 1
    after15 = {t: _row_bar(r) for t, r in held15.items() if _valid_row(r)}
    after15.update(new15)
    keys15 = sorted(after15)
    src = sorted(cand) if cand is not None else [k for k in after15 if q_lo <= k < q_hi]
    for tf in ("30", "60"):
        k = counts[tf]
        parents = {_derived_bucket_start(tf, q) for q in src}
        if not parents:
            continue
        groups: dict = {}
        for q in sorted(after15):
            g = _derived_bucket_start(tf, q)
            if g in parents:
                groups.setdefault(g, []).append(after15[q])
        if not groups:
            continue                             # no 15m under any of them: left as they are
        held, span = got["rows"][tf], got["span"][tf]
        step = int(tf) * 60
        for b0 in sorted(groups):
            k["checked"] += 1
            end = _bucket_end(tf, b0, step)
            if end > now or (whole_hi is not None and end > int(whole_hi)):
                k["forming"] += 1
                continue
            if span15 is not None and span15[0] > b0:
                k["head"] += 1
                continue
            if _derive_halfday(b0, end):
                k["halfday"] += 1
                continue
            made = [b for b in _resample_derived(tf, groups[b0]) if int(b["t"]) == b0]
            if len(made) != 1:
                k["invalid"] += 1
                continue
            r = held.get(b0)
            whole = {int(b["t"]) for b in groups[b0]} == set(range(b0, end, 900))   # every 15m slot of the bucket
            bar, short = _derive_volume(tf, made[0], r, whole)
            if bar is not made[0]:
                k["vol_floor"] += 1
            if not _judge(sym, tf, b0, bar, r, span, k, insert=insert):
                continue
            if short:
                k["base_short"] += 1
                continue
            new = _derive_guard(tf, b0, _keep_digits(bar, r), r, _derive_near(keys15, after15, b0, end), k,
                                refused_out, end=end)
            if new is None:
                continue
            changes[tf].append((b0, tuple(r[1:6]) if r is not None else None, new))
            k["changes"] += 1
    return changes, counts


# ── (e) EVERY WRITE OF THE RULE IS UNDO-LOGGED (2026-12-18) ────────────────────────────────────────────────────────────
# WHY. The hook's writes of 2026-12-17 22:51Z..12-18 06:02Z logged nothing: only the backfill's did
# (bars_derive_backfill_log.jsonl), so the regrade could not judge them and the vendor check guessed their tickers from
# the series' revs. NOW: `_apply_rederive` (the hook, `rederive_span`, every write of the rule but the backfill's own
# `_swap`) appends one line per planned row, [TICKER, tf, start, old (o, h, l, c, v) or None for an insert, new as
# stored (`bars_sqlite.stored_image`)], the backfill log's shape, to <DATA_DIR>/DERIVE_HOOK_LOG BEFORE any write.
# FAIL CLOSED: a log past BARS_DERIVE_HOOK_LOG_MAX_MB (default DERIVE_HOOK_LOG_MAX_MB; "0": every write refused) raises
# DeriveLogFull, `_rederive` writes nothing (counted `log_full` in the line). Read by `bars_derive_backfill.undo(path)`,
# `bars_derive_regrade` (its second source) and the vendor check's targeted pass. Off / dry never write it.
DERIVE_HOOK_LOG = "bars_derive_hook_log.jsonl"
DERIVE_HOOK_LOG_MAX_MB = 256
_derive_log_lock = _threading.Lock()


class DeriveLogFull(Exception):
    """The rule's undo log is at its cap: nothing is written (block above)."""


def derive_hook_log_path() -> str:
    return _os.path.join(_os.environ.get("DATA_DIR", "/data"), DERIVE_HOOK_LOG)


def derive_hook_log_max_bytes() -> int:
    try:
        mb = float(_os.environ.get("BARS_DERIVE_HOOK_LOG_MAX_MB") or DERIVE_HOOK_LOG_MAX_MB)
    except ValueError:
        mb = float(DERIVE_HOOK_LOG_MAX_MB)
    return max(0, int(mb * 1024 * 1024))


def _derive_log(sym: str, changes: dict, path: str | None = None, max_bytes: int | None = None) -> int:
    """Append every planned row of `changes` to the rule's undo log (block above; `path`: another log of the same shape,
    `bars_settled_intraday`'s, under its own cap `max_bytes`); raises DeriveLogFull past its cap. The lines appended."""
    lines = [_json.dumps([sym.upper(), tf, int(t), list(old) if old is not None else None,
                          list(_sqlite.stored_image(n))])
             for tf in _DERIVE_TFS for t, old, n in changes.get(tf) or ()]
    if not lines:
        return 0
    data = ("\n".join(lines) + "\n").encode("utf-8")
    path = path or derive_hook_log_path()
    with _derive_log_lock:
        try:
            size = _os.path.getsize(path)
        except OSError:
            size = 0
        cap = derive_hook_log_max_bytes() if max_bytes is None else max(0, int(max_bytes))
        if size + len(data) > cap:
            raise DeriveLogFull(f"{_os.path.basename(path)} {size} + {len(data)} bytes > {cap}")
        with open(path, "ab") as f:
            f.write(data)
    return len(lines)


def _apply_rederive(sym: str, changes: dict, *, checked_at: float | None = None,
                    log_reason: str | None = None, expect: dict | None = None, written: dict | None = None,
                    paced: bool = False, undo_path: str | None = None, undo_max_bytes: int | None = None) -> dict:
    """Write a plan, the 15m first, DERIVE_WRITE_ROWS rows a transaction (each a short hold of the store write lock;
    the timeframe's history bumped ONCE, `bump_history_once`); `log_reason`: each row undo-logged first
    (reseal_backfill's log, as the settle's re-heal does). {tf: rows written} (into `written` as it goes).
    (2026-12-18) Every planned row is first appended to the rule's undo log (`_derive_log`); a full log raises
    `DeriveLogFull` before anything is written.
    `expect` ({"5": rev, "15": rev}, the plan's `revs_out`): each write is a compare-and-set on the base series the
    plan read (`bars_sqlite.put_bars(expect_revs=)`; each 15m slice moves the 15m rev the next ones expect);
    `RevConflict`: a base moved since the plan, nothing more is written (what was written is re-planned).
    `undo_path` / `undo_max_bytes`: the undo log to append to and its cap (default the rule's own, DERIVE_HOOK_LOG).
    `paced` (the hook queue's thread): before each slice the write gives way to a live push in flight
    (`_derive_yield`) and waits for the write rate (BARS_DERIVE_WRITE_RATE, block above `DERIVE_WRITE_ROWS`).
    (2026-12-18) On the queue's thread inside a pass (`_derive_ctx.drain`, block above `_derive_flush`): every slice
    folds its history step into the pass's ONE accumulator and nothing is bumped here; the pass bumps each series once
    at its end (`_derive_flush`), each series marked as owing it before its first write of the pass."""
    written = {} if written is None else written
    _derive_log(sym, changes, undo_path, undo_max_bytes)   # (e) every row logged BEFORE any write; full: raises, nothing written
    exp = {str(k): v for k, v in expect.items()} if expect else None
    drain = getattr(_derive_ctx, "drain", None) if paced else None
    if drain is not None:
        owed = [(sym.upper(), tf, min(int(n["t"]) for _t, _o, n in changes[tf])) for tf in _DERIVE_TFS
                if changes.get(tf) and (sym.upper(), tf) not in drain.setdefault("marked", set())]
        if owed:                                  # owed if killed before the pass's bump (one marker write)
            _rth.mark_pending_bumps(owed)
            drain["marked"].update((t, tf) for t, tf, _k in owed)
    with derive_deferred(), _no_provider_check():
        for tf in _DERIVE_TFS:
            got = changes.get(tf) or []
            if not got:
                continue
            if log_reason:
                from api.services import reseal_backfill as _rb
                held = {int(t): (int(t), *old) for t, old, _n in got if old is not None}
                _rb._log_changes(sym, tf, held, [int(t) for t, _o, _n in got], log_reason)
            rows = sorted((dict(n) for _t, _o, n in got), key=lambda b: int(b["t"]))
            acc: dict = {}
            if drain is None and len(rows) > DERIVE_WRITE_ROWS:   # slices: one history bump for all (owed if killed)
                _rth.mark_pending_bump(acc, sym.upper(), tf, int(rows[0]["t"]))
            done = False
            try:
                for i in range(0, len(rows), DERIVE_WRITE_ROWS):
                    part = rows[i:i + DERIVE_WRITE_ROWS]
                    if paced:
                        _derive_yield(len(part))
                    # the pass's accumulator; else one slice: put_bars' own history bump, as before
                    hk = {"history_acc": drain} if drain is not None else {"history_acc": acc} if acc else {}
                    if exp is None:
                        n = _sqlite.put_bars(sym, tf, part, checked_at=checked_at, **hk)
                    else:
                        out: dict = {}
                        n = _sqlite.put_bars(sym, tf, part, checked_at=checked_at, expect_revs=exp, revs_out=out, **hk)
                        if tf in exp and tf in out:
                            exp[tf] = out[tf]
                    written[tf] = written.get(tf, 0) + int(n or 0)
                done = True
            finally:
                if acc:
                    bumped: dict = {}
                    _sqlite.bump_history_once(acc, revs_out=bumped)
                    # the bump moves the series' rev: the next timeframe's compare-and-set expects it, unless another
                    # writer moved the base between the last slice and the bump (then the plan is stale: re-planned)
                    ba = bumped.get((sym.upper(), tf))
                    if done and exp is not None and tf in exp and ba is not None:
                        if ba[0] != exp[tf]:
                            raise _sqlite.RevConflict(f"{sym} tf={tf}: moved between the rule's slices and its bump")
                        exp[tf] = ba[1]
    return written


# ── ON MODE NEVER CROWDS THE STORE (2026-12-17, after "on" degraded bars-api ~09:35-09:50Z) ────────────────────────────
# WHY. bars-api's first three windows with BARS_DERIVE_FROM_BASE=1 wrote 70-90k rows each (dry had planned tens) and
# queued 1.6-2.4 M 15m buckets (4.3 M dropped); a live push waited 5,331 ms on the store write lock ("[bars-live] slow
# push: 10836ms (write-lock wait 9551ms)"). NOT a loop of the rule's own writes (they are written under
# `derive_deferred` on the queue's thread, so their hook queues nothing: tests/test_bars_derive_on_safe.py) and NOT
# the backfill (no `[derive-backfill]` line). The on-only `_saved_base_derivation`: every full-history 30m / 60m fetch
# wrote the vendor's WHOLE 15m answer over the stored 15m in ONE put_bars (the write lock held 2.4-3.3 s, 44 holds and
# 62 s in 17 minutes; the push, `_apply_rederive`, `_put_bars_bounded`, `_deepfill_once` waited behind it), undoing the
# rule's 15m, and queued EVERY 15m slot from the answer's first bar to now (~100 k a fetch); the rule then rewrote
# months of 15m / 30m / 60m (6,480 deep history bumps, a median 133 days deep), and the next fetch of the same ticker
# undid it again (ABBV 09:35 and 09:47, RKLB 09:38 and 09:50: 12 of 185 tickers twice in 17 minutes).
# NOW: `_saved_base_derivation` writes only the 15m the store LACKS (sliced, `_put_bars_bounded`), and its own hook
# queues exactly those; the rule writes DERIVE_WRITE_ROWS rows a transaction, gives way to a live push in flight before
# each (`bars_live_store.push_in_flight`, up to DERIVE_YIELD_MAX_S), and the hook queue's thread keeps two rates:
# BARS_DERIVE_PLAN_RATE 15m buckets planned a minute (default DERIVE_PLAN_RATE) and BARS_DERIVE_WRITE_RATE rows written
# a minute (default DERIVE_WRITE_RATE); 0 = no cap. Past them the thread waits (`queue.throttled_ms`), the queue fills
# to DERIVE_QUEUE_MAX and drops (counted). The whole history's first convergence is the backfill's (quiet hours).
DERIVE_WRITE_ROWS = 500
DERIVE_YIELD_MAX_S = 2.0
DERIVE_PLAN_RATE = 30_000
DERIVE_WRITE_RATE = 3_000


class _Rate:
    """A token bucket over a per-minute rate read from `env` per call (0: no cap); a burst of 10 s of it. `take(n)`
    waits until n units fit (a debt below zero is slept off) and returns the seconds waited."""

    def __init__(self, env: str, default: int, clock=None, sleep=None):
        self._env, self._default = env, default
        self._clock, self._sleep = clock or _time.monotonic, sleep or _time.sleep
        self._lock = _threading.Lock()
        self._tokens: float | None = None
        self._at = 0.0

    def per_min(self) -> float:
        try:
            return max(0.0, float(_os.environ.get(self._env) or self._default))
        except ValueError:
            return float(self._default)

    def take(self, n: int) -> float:
        rate = self.per_min() / 60.0
        if rate <= 0 or n <= 0:
            return 0.0
        burst = rate * 10.0
        with self._lock:
            now = self._clock()
            self._tokens = burst if self._tokens is None else min(burst, self._tokens + (now - self._at) * rate)
            self._at = now
            self._tokens -= n
            wait = -self._tokens / rate if self._tokens < 0 else 0.0
        if wait > 0:
            self._sleep(wait)
        return wait


_plan_rate = _Rate("BARS_DERIVE_PLAN_RATE", DERIVE_PLAN_RATE)
_write_rate = _Rate("BARS_DERIVE_WRITE_RATE", DERIVE_WRITE_RATE)


def _derive_yield(rows: int) -> None:
    """Before a derive write of `rows` rows on the hook queue's thread: give way to a live push in flight (up to
    DERIVE_YIELD_MAX_S; THE one give-way of every bulk writer, `rth_write_budget.give_way_to_push`), then wait for the
    write rate. Counted in the queue's line (`yielded_ms`, `throttled_ms`)."""
    yielded = _rth.give_way_to_push("derive", DERIVE_YIELD_MAX_S)
    waited = _write_rate.take(rows)
    with _dq_lock:
        _dq_state["yielded_ms"] = _dq_state.get("yielded_ms", 0.0) + yielded * 1000.0
        _dq_state["throttled_ms"] = _dq_state.get("throttled_ms", 0.0) + waited * 1000.0


_derive_tally_lock = _threading.Lock()
_derive_tally: dict = {}


def _derive_tally_reset(now: float) -> None:
    _derive_tally.clear()
    _derive_tally.update({"since": now, "calls": 0, "ms": 0.0, "max_ms": 0.0, "keys": {}, "beyond": 0,
                          "plan_ms": 0.0, "plan_max_ms": 0.0, "conflicts": 0, "log_full": 0,
                          "by": {k: {"calls": 0, "ms": 0.0, "max_ms": 0.0} for k in ("hook", "span")},
                          "written": dict.fromkeys(_DERIVE_TFS, 0),
                          "skipped": {tf: dict.fromkeys(("basis", "spike", "head", "outside", "invalid", "base_short",
                                                         "halfday", *DERIVE_GUARD_COUNTS), 0)
                                      for tf in _DERIVE_TFS},
                          "vol_floor": dict.fromkeys(_DERIVE_TFS, 0),
                          "provider": dict.fromkeys(_PROVIDER_COUNTS, 0), "provider_ms": 0.0,
                          "history": dict.fromkeys(("passes", "series", "deep", "deep_max"), 0)})


def _derive_pct(old, new) -> float:
    try:
        return abs(float(new) / float(old) - 1.0) * 100.0 if float(old) else 0.0
    except (TypeError, ValueError):
        return 0.0


def _derive_top(keys: dict) -> list:
    out = []
    for (sym, tf, t), (old, new) in keys.items():
        pct = max(_derive_pct(a, new[k]) for k, a in zip("ohlc", old[:4])) if old is not None else 100.0
        dv = abs(int(float(new["v"])) - int(float(old[4] or 0))) if old is not None else int(float(new["v"]))
        out.append({"sym": sym, "tf": tf, "t": int(t), "old": list(old) if old is not None else None,
                    "new": [new["o"], new["h"], new["l"], new["c"], new["v"]], "pct": round(pct, 4), "dv": dv})
    out.sort(key=lambda x: (-x["pct"], -x["dv"], x["sym"], x["tf"], x["t"]))
    return out[:DERIVE_TOP]


def derive_tally(log: bool = False) -> dict:
    """The rule's counts since the last line: calls, ms, the planned changes per timeframe (each key once), the rows
    written, what was left and why, the DERIVE_TOP largest. `log`: logs it and starts a new window."""
    import logging as _lg
    with _derive_tally_lock:
        if not _derive_tally:
            _derive_tally_reset(_time.time())
        t = dict(_derive_tally)
        if log:
            t["queue"] = derive_queue_state()    # this window's; the next window's counts start at 0
            with _dq_lock:
                _dq_state.update(deferred=0, dropped=0, wait_max_ms=0.0, throttled_ms=0.0, yielded_ms=0.0)
            _derive_tally_reset(_time.time())   # a new window: the line below is built from the old one, unlocked
        else:
            t["keys"] = dict(t["keys"])
    planned = dict.fromkeys(_DERIVE_TFS, 0)
    for (_s, tf, _t) in t["keys"]:
        planned[tf] += 1
    out = {"mode": derive_mode(), "since": t["since"], "calls": t["calls"], "ms": round(t["ms"], 1),
           "max_ms": round(t["max_ms"], 1), "plan_ms": round(t["plan_ms"], 1),
           "plan_max_ms": round(t["plan_max_ms"], 1), "conflicts": t["conflicts"], "log_full": t.get("log_full", 0),
           "by": {k: {"calls": v["calls"], "ms": round(v["ms"], 1), "max_ms": round(v["max_ms"], 1)}
                  for k, v in t["by"].items()},
           "planned": planned, "planned_beyond": t["beyond"],
           "written": dict(t["written"]), "skipped": {k: dict(v) for k, v in t["skipped"].items()},
           "vol_floor": dict(t.get("vol_floor") or {}), "queue": t.get("queue") or derive_queue_state(),
           "provider": {**dict(t.get("provider") or {}), "ms": round(float(t.get("provider_ms") or 0.0), 1)},
           "history": dict(t.get("history") or {}),
           "top": _derive_top(t["keys"])}
    if log:
        _lg.getLogger(__name__).warning("[derive-from-base]%s %s", "" if out["mode"] == "on" else f" ({out['mode']})",
                                        _json.dumps(out, sort_keys=True))
    return out


def _note_derive(sym: str, changes: dict, counts: dict, written: dict, ms: float, *, kind: str = "span",
                 plan_ms: float | None = None, conflicts: int = 0) -> None:
    due = False
    with _derive_tally_lock:
        now = _time.time()
        if not _derive_tally:
            _derive_tally_reset(now)
        t = _derive_tally
        t["calls"] += 1
        t["ms"] += ms
        t["max_ms"] = max(t["max_ms"], ms)
        pm = ms if plan_ms is None else plan_ms
        t["plan_ms"] += pm
        t["plan_max_ms"] = max(t["plan_max_ms"], pm)
        t["conflicts"] += int(conflicts)
        by = t["by"]["hook" if kind == "hook" else "span"]
        by["calls"] += 1
        by["ms"] += ms
        by["max_ms"] = max(by["max_ms"], ms)
        for tf in _DERIVE_TFS:
            t["written"][tf] += int(written.get(tf) or 0)
            for why in t["skipped"][tf]:
                t["skipped"][tf][why] += int(counts[tf].get(why) or 0)
            t["vol_floor"][tf] += int(counts[tf].get("vol_floor") or 0)
            for b0, old, new in changes.get(tf) or ():
                key = (sym, tf, int(b0))
                if key in t["keys"] or len(t["keys"]) < DERIVE_TALLY_KEYS:
                    t["keys"][key] = (old, new)
                else:
                    t["beyond"] += 1
        due = now - float(t["since"]) >= derive_log_every_s()
    if due:
        derive_tally(log=True)


def _note_log_full() -> None:
    """A call of the rule refused whole: its undo log is full (`DeriveLogFull`, block above `DERIVE_HOOK_LOG`)."""
    with _derive_tally_lock:
        if not _derive_tally:
            _derive_tally_reset(_time.time())
        _derive_tally["log_full"] = int(_derive_tally.get("log_full") or 0) + 1


#: plans a call makes at most when the base moves under its writes (compare-and-set); past them the write that moved
#: it owns the buckets (its own hook, or the `rederive_span` its caller runs after it)
DERIVE_CAS_TRIES = 3


def _rederive(ticker: str, how: str, **kw) -> dict | None:
    """Plan (and with "on" write) one call of the rule; never raises (a failure leaves the bars as they are). The plan
    is read outside the write lock; "on" writes it compare-and-set (`_apply_rederive`), planning again if a base moved."""
    sym = str(ticker).upper()
    checked_at, log_reason = kw.pop("checked_at", None), kw.pop("log_reason", None)
    kind = kw.pop("_kind", "span")
    # (`rederive_above_many`) the first plan from a read made already, for the whole batch, and this ticker's share
    # of that read's time; a plan again (a base moved) reads on its own
    first, read_ms = kw.pop("_first_plan", None), float(kw.pop("_read_ms", 0.0))
    t0 = _time.perf_counter()
    plan_ms, conflicts, written = read_ms, 0, {}
    try:
        with derive_deferred():
            for _try in range(DERIVE_CAS_TRIES):
                revs: dict = {}
                p0 = _time.perf_counter()
                if first is not None:
                    changes, counts = first(revs)
                    first = None
                else:
                    changes, counts = plan_rederive(sym, revs_out=revs, **kw)
                plan_ms += (_time.perf_counter() - p0) * 1000.0
                if how != "on" or not any(changes.values()):
                    break
                try:
                    _apply_rederive(sym, changes, checked_at=checked_at, log_reason=log_reason,
                                    expect=revs or None, written=written,
                                    paced=bool(getattr(_derive_ctx, "queue", False)))   # the queue's thread only
                    break
                except _sqlite.RevConflict:
                    conflicts += 1                 # planned from a base that moved: plan again from the store as it is
    except DeriveLogFull as e:             # (e) fail closed: the undo log is full, nothing of this call was written
        import logging as _lg
        _note_log_full()
        _lg.getLogger(__name__).warning("[derive-from-base] %s: nothing written, %s", sym, e)
        return None
    except Exception as e:                 # noqa: BLE001 — the write that called it stands as written
        import logging as _lg
        _lg.getLogger(__name__).warning("[derive-from-base] %s: %s", sym, type(e).__name__)
        return None
    for tf in _DERIVE_TFS:
        counts[tf]["written"] = int(written.get(tf) or 0)
    _note_derive(sym, changes, counts, written, (_time.perf_counter() - t0) * 1000.0 + read_ms, kind=kind,
                 plan_ms=plan_ms, conflicts=conflicts)
    return {"mode": how, "changes": changes, "counts": counts, "written": written,
            "n": sum(int(v or 0) for v in written.values())}


# ── THE HOOK NEVER RUNS ON THE WRITER'S THREAD (2026-12-17): a bounded background queue, planned in chunks ─────────────
# WHY. bars-api's `[derive-from-base] (dry)` window of 2026-12-17 ~07:16Z: 599 hook calls, 40.2 s, one call 5,385.7 ms
# (plan 5,378.8 ms); the next (~07:30Z): 647 calls, 26.4 s, max 4,131.5 ms. Dry still PLANS, and the hook ran INSIDE
# `put_bars`, after its commit, on the writer's own thread: a member's request waited on it wherever it waits on a write.
# `_start_bounded_delta` (the tail repair a chart's first paint waits up to _REQUEST_DEADLINE_SECONDS for) sets its
# done-event only after `_heal_intraday_tail` -> put_bars -> the hook returned; the deep pan's job
# (`_kick_deep_depth`) answers `filling` until its put_bars -> hook returned; the live push (`bars_live_store.ingest`,
# put_bars_many) acknowledged the web pod only after `rederive_above_many` returned, on the same anyio thread pool as
# the requests. THE CAUSE OF THE 5.4 s: the size of the write, not a cold read. Those windows wrote whole histories of
# 15m in ONE put_bars (`_put_bars_bounded` slices in market hours only; ICU/15 1,234 days, FMST/15 1,211 days, GPATW/15
# up to 727 days at 07:16Z), and the plan is linear in the rows written, ~40-80 us each, mostly ET bucket arithmetic
# (`_derived_bucket_start` per 15m key per parent, `_plan_spans`' padding, the resample): a synthetic 850-session ICU
# (54,400 15m keys) planned in 2.0 s on an idle box, its read 0.48 s of a 4.35 s profiled call; 120,047 30m buckets
# were checked `outside` in that window, all of them deep history the 30m series does not reach.
# THE RULE NOW. The hooks (`rederive_above`, `rederive_above_many`) only ENQUEUE: {TICKER: the 15m buckets touched}
# (a 5m key names its 15m bucket), coalesced, at most DERIVE_QUEUE_MAX buckets pending (past it a write's buckets are
# DROPPED and counted: `queue.dropped` in the line; the backfill sweep, `bars_derive_backfill`, rebuilds what a drop
# left). ONE daemon thread a process (`bars-derive-<n>`, started on demand, ending when the queue is empty) plans them
# with the same planner, the same guards and the same compare-and-set writes (`_rederive`, `_plan_from`), at most
# DERIVE_HOOK_CHUNK 15m buckets a plan, cut on whole ET days (no 30m / 60m parent is ever split between two plans),
# resting DERIVE_QUEUE_REST_S between two plans so the serving threads get the GIL back. Tickers whose buckets fit one
# chunk share one read (`_rederive_many_now`, as the batch hook did), DERIVE_BATCH_KEYS buckets a batch at most. A bucket still forming when its plan runs is dropped
# there, as the batch hook did: nothing is derived from a still-forming bucket. The writer returns as soon as its own
# commit does, so no member request waits on derive work. `_delta_intraday` (on a request's path) enqueues its window
# the same way (`rederive_span(defer=True)`); `_saved_base_derivation` writes only the 15m the store lacks and its own
# hook queues those (block above `DERIVE_WRITE_ROWS`: it used to queue the whole history).
# BARS_DERIVE_HOOK_INLINE=1: the hook runs inline again, as before this change (a kill switch; tests pin it per
# fixture). `derive_drain()` waits for the queue (a worker pass that reads the store right after its writes).
DERIVE_HOOK_CHUNK = 960
DERIVE_BATCH_KEYS = 4_000
DERIVE_QUEUE_MAX = 200_000
DERIVE_QUEUE_REST_S = 0.002
_dq_lock = _threading.Lock()
_dq: dict = {}                                   # {TICKER: set of 15m bucket starts}
_dq_state: dict = {"running": False, "thread": None, "gen": 0, "pending": 0, "deferred": 0, "dropped": 0,
                   "wait_max_ms": 0.0, "since": None}


def derive_hook_inline() -> bool:
    """BARS_DERIVE_HOOK_INLINE=1: the hooks plan on the writer's thread, as before the queue (block above)."""
    return _os.environ.get("BARS_DERIVE_HOOK_INLINE", "0").strip() == "1"


def derive_queue_state() -> dict:
    """The hook queue's counts this window: buckets pending now, deferred and dropped since the last line, and the
    longest a batch waited before its plan (ms)."""
    with _dq_lock:
        return {"pending": _dq_state["pending"], "deferred": _dq_state["deferred"], "dropped": _dq_state["dropped"],
                "wait_max_ms": round(_dq_state["wait_max_ms"], 1), "running": bool(_dq_state["running"]),
                "throttled_ms": round(_dq_state.get("throttled_ms", 0.0), 1),
                "yielded_ms": round(_dq_state.get("yielded_ms", 0.0), 1)}


def _derive_enqueue(buckets_by_ticker: dict) -> int:
    """Queue {TICKER: 15m bucket starts} for the worker; never waits. Returns the buckets queued (dropped: 0)."""
    added = 0
    start = None
    with _dq_lock:
        for sym, bs in buckets_by_ticker.items():
            have = _dq.get(sym)
            new = set(bs) - have if have else set(bs)
            if not new:
                continue
            if _dq_state["pending"] + len(new) > DERIVE_QUEUE_MAX:
                _dq_state["dropped"] += len(new)  # bounded: this write's buckets are left (the backfill's to sweep)
                continue
            if have is None:
                _dq[sym] = new
            else:
                have |= new
            _dq_state["pending"] += len(new)
            added += len(new)
        _dq_state["deferred"] += added
        if _dq and not _dq_state["running"]:
            if _dq_state["since"] is None:
                _dq_state["since"] = _time.monotonic()
            gen = _dq_state["gen"]
            start = _threading.Thread(target=_cpu_pin.bg(_derive_worker), args=(gen,), daemon=True,
                                      name=f"bars-derive-{gen}")
            _dq_state.update(running=True, thread=start)
    if start is not None:
        try:
            start.start()
        except Exception:                 # noqa: BLE001 — no thread: the queue waits for the next write to start one
            with _dq_lock:
                _dq_state["running"] = False
                _dq_state["thread"] = None
    return added


def _derive_worker(gen: int) -> None:
    """The queue's one thread: takes everything pending, plans it (`_derive_run`), until the queue is empty. Its writes
    are paced (`_apply_rederive(paced=)`); a writer's own thread never is. Every store write of this thread gives way
    to a live push first (`rth_write_budget.bulk_writes`: its undo log and history bumps too)."""
    _derive_ctx.queue = True
    with _rth.bulk_writes("derive"):
        _derive_loop(gen)


def _derive_loop(gen: int) -> None:
    while True:
        with _dq_lock:
            if gen != _dq_state["gen"] or not _dq:
                if gen == _dq_state["gen"]:
                    _dq_state["running"] = False
                    _dq_state["since"] = None
                return
            work = dict(_dq)
            _dq.clear()
            _dq_state["pending"] = 0
            since, _dq_state["since"] = _dq_state["since"], _time.monotonic()
            if since is not None:
                _dq_state["wait_max_ms"] = max(_dq_state["wait_max_ms"], (_time.monotonic() - since) * 1000.0)
        drain: dict = {}
        _derive_ctx.drain = drain                 # every write of this pass folds its history step here
        try:
            _derive_run(work)
        except Exception as e:            # noqa: BLE001 — the store stands as written; the next write queues again
            import logging as _lg
            _lg.getLogger(__name__).warning("[derive-from-base] the hook queue: %s", type(e).__name__)
        finally:
            _derive_ctx.drain = None
            _derive_flush(drain)                  # what the pass wrote is told, whatever ended it
        try:
            _derive_log_if_due()
        except Exception as e:            # noqa: BLE001
            import logging as _lg
            _lg.getLogger(__name__).warning("[derive-from-base] the line: %s", type(e).__name__)


# ── ONE HISTORY STEP PER SERIES PER QUEUE PASS (2026-12-18) ────────────────────────────────────────────────────────────
# WHY. bars-api's `[bars-history-bump]` lines with BARS_DERIVE_FROM_BASE=1 (2026-12-17 23:00Z .. 12-18 03:50Z): the
# queue's writes made 162 deep history bumps, one per plan: a deep backlog is planned DERIVE_HOOK_CHUNK 15m buckets at a
# time and `_apply_rederive` bumped `history_rev` once per call, so WMT/30 took 21 bumps in 18 minutes (changed_from
# stepping 2,575 -> 1,933 days back), PRCH/30 37, TAK/60 24, SAIC/60 19. The writes themselves were mostly HOLES the
# rule filled inside the stored span (the lines' top rows: `None -> ...`), which `bars_sqlite._history_keys` already
# marks "additive", mixed with rewrites (a price the rule fixes: "rewrite"). That kind did not save a holder: the
# server describes only its NEWEST history step (`history_changed_since` = the history_rev before it), so a copy that
# missed one of 21 steps cannot use the claim and drops everything from `history_changed_from` (years) to re-read it;
# and even a copy that saw every step took 21 merges.
# NOW: a queue pass (`_derive_loop`: everything pending when it starts) folds every write's history step into ONE
# accumulator (`_derive_ctx.drain`; each slice is still its own short transaction and moves `rev`, as a sliced write's
# slices always have) and `_derive_flush` bumps each series it changed ONCE at the pass's end: `history_changed_from`
# the oldest key over the pass, the kind "rewrite" if any write rewrote held history, else "additive". A member never
# misses a change: rows a pass wrote are read as stored by any read meanwhile, and the bump after them names the oldest
# one (a copy read in between is at the old history_rev, which is the bump's `history_changed_since`). A kill before the
# bump: each series was marked as owing it before its first write of the pass (`rth_write_budget.mark_pending_bumps`),
# and the leader applies the markers at boot. Counted in the `[derive-from-base]` line as `history`: passes, series
# bumped, deep bumps (changed_from more than DEEP_HISTORY_LOG_S behind now) and the most deep bumps of one pass.
def _derive_flush(drain: dict) -> None:
    """The pass's history bump: every series it changed held history of, once (block above); then the pass's markers
    go. A failed bump keeps the markers (the leader's boot applies them). Never raises."""
    hist = dict(drain.get("hist") or {})
    marked = sorted(drain.get("marked") or ())
    deep = 0
    try:
        if hist:
            _sqlite.bump_history_once(drain)
            cut = _time.time() - _sqlite.DEEP_HISTORY_LOG_S
            deep = sum(1 for (_t, tf), frm in hist.items() if frm is not None and _sqlite._key_seconds(tf, frm) < cut)
        if marked:
            _rth.clear_pending_bumps(marked)
    except Exception as e:                 # noqa: BLE001 — the markers stay: the bump is owed, not lost
        import logging as _lg
        _lg.getLogger(__name__).warning("[derive-from-base] the pass's history bump (%d series): %s", len(hist),
                                        type(e).__name__)
        return
    with _derive_tally_lock:
        if not _derive_tally:
            _derive_tally_reset(_time.time())
        h = _derive_tally["history"]
        h["passes"] += 1
        h["series"] += len(hist)
        h["deep"] += deep
        h["deep_max"] = max(h["deep_max"], deep)


def _derive_log_if_due() -> None:
    """The `[derive-from-base]` line on its cadence (derive_log_every_s), checked after EVERY queue pass, whether or not
    the pass planned anything. (2026-12-17) Only `_note_derive` wrote it, i.e. only when a pass planned a FINISHED 15m
    bucket. A live push names the 15m bucket still forming, and `_derive_run` drops that before any plan, so in a quiet
    pre-market the plans came only at the quarter hours. bars-api's first line with the switch on came at 13:00:03Z:
    17 minutes after the boot, 15 after its window opened (12:45:03Z). That silence read as a queue that never ran."""
    with _derive_tally_lock:
        if not _derive_tally:
            _derive_tally_reset(_time.time())
            return
        due = _time.time() - float(_derive_tally["since"]) >= derive_log_every_s()
    if due:
        derive_tally(log=True)


def _derive_chunks(buckets: list) -> list:
    """`buckets` (15m starts, ascending) in runs of at most DERIVE_HOOK_CHUNK, each cut on a whole ET day."""
    days: list = []
    day_of: dict = {}
    for k in buckets:
        h = int(k) // 3600                        # ET days turn on the hour: one zone lookup an hour, not a key
        d = day_of.get(h)
        if d is None:
            d = day_of[h] = datetime.fromtimestamp(h * 3600, _DERIVE_ET).date()
        if days and days[-1][0] == d:
            days[-1][1].append(k)
        else:
            days.append((d, [k]))
    out: list = []
    for _d, day in days:
        if out and len(out[-1]) + len(day) <= DERIVE_HOOK_CHUNK:
            out[-1].extend(day)
        else:
            out.append(list(day))
    return out


def _derive_run(work: dict) -> None:
    """Plan (and with "on" write) {TICKER: 15m buckets} by the rule, off every writer's thread (block above)."""
    how = derive_mode()
    if how == "off":
        return
    now = int(_time.time())
    small: dict = {}
    big: list = []
    for sym, bs in work.items():
        ks = sorted(k for k in bs if k + 900 <= now)   # a bucket still forming plans nothing (the plan's `forming`)
        if not ks:
            continue
        if len(ks) <= DERIVE_HOOK_CHUNK:
            small[sym] = ks
        else:
            big.extend((sym, part) for part in _derive_chunks(ks))
    batch: dict = {}
    n = 0
    for sym, ks in list(small.items()) + [(None, ())]:
        if batch and (sym is None or n + len(ks) > DERIVE_BATCH_KEYS or len(batch) >= DERIVE_MANY_CHUNK):
            _derive_plan_wait(n)
            _rederive_many_now(_DERIVED_BASE_TF, batch, how, now)   # one read for the batch, as the hook's was
            _time.sleep(DERIVE_QUEUE_REST_S)
            batch, n = {}, 0
        if sym is not None:
            batch[sym] = ks
            n += len(ks)
    for sym, part in big:
        if derive_mode() == "off":
            return                                # switched off meanwhile: the rest is left
        _derive_plan_wait(len(part))
        _rederive(sym, how, fifteen=part, _kind="hook")
        _time.sleep(DERIVE_QUEUE_REST_S)


def _derive_plan_wait(n: int) -> None:
    """The plan rate (BARS_DERIVE_PLAN_RATE): wait before planning `n` 15m buckets; counted as `throttled_ms`."""
    waited = _plan_rate.take(n)
    if waited:
        with _dq_lock:
            _dq_state["throttled_ms"] = _dq_state.get("throttled_ms", 0.0) + waited * 1000.0


def derive_drain(timeout: float = 60.0) -> bool:
    """Wait until the hook queue is empty and its thread has ended (`timeout` s in all). True: drained."""
    deadline = _time.monotonic() + timeout
    while True:
        with _dq_lock:
            t = _dq_state["thread"] if _dq_state["running"] else None
            empty = not _dq
        if t is None:
            return empty
        try:
            t.join(max(0.0, deadline - _time.monotonic()))
        except RuntimeError:                      # created, not started yet
            _time.sleep(0.001)
        if _time.monotonic() >= deadline:
            with _dq_lock:
                return not _dq_state["running"] and not _dq


def _derive_queue_reset() -> None:
    """Tests: drop everything pending; a running thread ends at its next look."""
    with _dq_lock:
        _dq.clear()
        _dq_state.update(running=False, thread=None, gen=_dq_state["gen"] + 1, pending=0, deferred=0, dropped=0,
                         wait_max_ms=0.0, since=None)


# ── ONE AUTHORITY OVER A REBUILT 15m (2026-12-18): a provider's 15m is written as the rule would leave it ───────────────
# WHY. With BARS_DERIVE_FROM_BASE=1 two writers held one 15m row: every provider answer (the tail repair, the SWR and
# cold fetches, the deep fill, `_put_fetched_intraday`: all inside `bars_sqlite.provider_check`) wrote the vendor's
# native 15m, and the write's own hook rebuilt the same row from the stored 5m right after. Where the two disagree the
# row flipped on EVERY fetch: two writes, two revisions, and a member holding the chart redrew it twice. Measured
# 2026-12-18, production's served 15m / 5m against the vendor's own 15m (32 tickers, 2026-12-10..17, 11,322 rows of the
# regular and extended hours): the vendor's answer rewrites 178 rows; the rule rewrites 57 of them again, all 57 back
# to the very value the row held (a ping-pong, not a correction). 55 of the 57 are SUB-DOLLAR names one PRICE_DP tick
# apart (URG 21, NMRA 13, SIDU 13, AIRS 8: the stored 5m 0.3922 where the vendor's 1m, 5m and 15m all say 0.3923); 2 are
# a few shares (AAPL 12-15 16:45 ET 6,790 vs 6,799; MU 12-14 07:30 ET). The bad-print class (12-14 10:09 / 10:11 ET:
# TSLA 349.03, MU 756.45, SPY 705.01 in the vendor's 15m and 1m, gone from the stored 5m) flips as well wherever the
# vendor's open or close also differs: `bars_sqlite._without_late_wicks` holds only rows whose open and close match.
# THE RULE NOW: a provider's replacing 15m write passes the rule BEFORE it is written (`provider_rows_under_rule`,
# called by `bars_sqlite.put_bars`). Each row that differs from the stored one is planned by the hook's own planner
# (`_plan_from`, every guard included) with the vendor's row standing as the stored one, exactly what the hook would
# judge after the write. Where the rule would rebuild it, the rule's bar is written instead; a row the rule would put
# back exactly as stored is not written at all. Where the rule abstains (no 5m under it, `base_short`: the vendor holds
# prints the 5m lacks, another basis, a spike repair, a bucket still forming, the base guard) the vendor's row is
# written as before. One value per row, whichever writer comes first; the hook after the write finds those rows `same`.
# Counted in the `[derive-from-base]` line as `provider`: the writes judged, the rows planned, the rows written as the
# rule's (`ruled`), the rows left as stored (`kept`).
# (2026-12-18) THE RULE'S ROWS ARE UNDO-LOGGED HERE TOO: every row written as the rule's bar gets its line in
# DERIVE_HOOK_LOG ([TICKER, "15", start, the stored row or None, the rule's bar as stored]) before `put_bars` writes it,
# the same line and the same cap as `_apply_rederive`'s. A FULL log (`DeriveLogFull`, counted `log_full`): those rows are
# written as the PROVIDER answered them, exactly as with the switch off: the provider's answer is the fetch's own
# write (a tail repair, a cold or deep fill: a row it inserts must land), never the rule's to withhold, and it needs no
# line of the rule's. Rows the rule would put back as stored (`kept`) are still left out: not writing is no write. Only "on" (off and dry: every write as before); only a provider's
# replacing 15m write (`bars_sqlite.put_bars` decides that); at most DERIVE_PROVIDER_MAX rows planned a write (the
# newest; older ones are written as before and the hook converges them, as it did).
DERIVE_PROVIDER_MAX = 4_000
_PROVIDER_COUNTS = ("writes", "planned", "ruled", "kept")


def provider_rows_under_rule(ticker: str, bars: list, now: float | None = None) -> tuple:
    """(the rows to write, how many were left out, the keys written as the rule's bar) of a provider's replacing 15m
    write `bars` (block above): a row the rule would rebuild is written as its rebuilt bar; a row the rule would put
    back exactly as stored is left out (the stored row is already the rule's answer). Reads the store, never writes it.
    Off / dry, the rule's own writes (`derive_deferred`), nothing to judge, or any doubt: (bars, 0, set()), the write
    as before."""
    if derive_mode() != "on" or not bars or getattr(_derive_ctx, "busy", 0):
        return bars, 0, set()
    t0 = _time.perf_counter()
    sym = str(ticker).upper()
    try:
        keyed = {}
        for b in bars:
            t = int(b["t"])
            if t % 900 == 0 and None not in (b.get("o"), b.get("h"), b.get("l"), b.get("c"), b.get("v")):
                keyed[t] = b
        if not keyed:
            return bars, 0, set()
        c = _sqlite._conn()
        held = _raw_rows(c, sym, _DERIVED_BASE_TF, min(keyed), max(keyed) + 1)
        cand = sorted(t for t, b in keyed.items() if t not in held or _derived_differs(b, held[t]))
        cand = cand[-DERIVE_PROVIDER_MAX:]
        ruled: dict = {}
        if cand:
            sp = _plan_spans(cand)
            got = _derive_read(c, sym, sp[3])
            rows15 = got["rows"][_DERIVED_BASE_TF]
            for t in cand:                       # the vendor's row as the stored one: what the hook would judge
                b = keyed[t]
                rows15[t] = (t, b["o"], b["h"], b["l"], b["c"], int(float(b["v"])))
            changes, _counts = _plan_from(sym, got, sp, insert=True, whole_hi=None,
                                          now=int(now if now is not None else _time.time()), refused_out=None)
            ruled = {int(b0): new for b0, _old, new in changes[_DERIVED_BASE_TF] if int(b0) in keyed}
        out, kept, own, vendor = [], 0, set(), {}
        for b in bars:
            t = int(b["t"])
            new = ruled.get(t)
            if new is None:
                out.append(b)
            elif t in held and not _derived_differs(new, held[t]):
                kept += 1                        # the stored row IS the rule's answer: not written
            else:
                out.append({**b, **{k: new[k] for k in ("o", "h", "l", "c", "v")}})
                own.add(t)
                vendor[t] = b
        if own:
            try:                                 # the rule's rows logged BEFORE the write (block above)
                _derive_log(sym, {_DERIVED_BASE_TF: [(int(r["t"]), tuple(held[int(r["t"])][1:6])
                                                      if int(r["t"]) in held else None, r)
                                                     for r in out if int(r["t"]) in own]})
            except DeriveLogFull as e:           # no line, no rule row: those keys are the provider's, as before
                import logging as _lg
                _note_log_full()
                _lg.getLogger(__name__).warning("[derive-from-base] %s: the provider's 15m as answered, %s", sym, e)
                out, own = [vendor.get(int(r["t"]), r) for r in out], set()
    except Exception as e:                 # noqa: BLE001 — the write goes ahead as the provider answered
        import logging as _lg
        _lg.getLogger(__name__).warning("[derive-from-base] %s: a provider's 15m not judged: %s", sym, type(e).__name__)
        return bars, 0, set()
    _note_provider(len(cand), len(own), kept, (_time.perf_counter() - t0) * 1000.0)
    return out, kept, own


def _note_provider(planned: int, ruled: int, kept: int, ms: float) -> None:
    with _derive_tally_lock:
        if not _derive_tally:
            _derive_tally_reset(_time.time())
        p = _derive_tally["provider"]
        for k, n in (("writes", 1), ("planned", planned), ("ruled", ruled), ("kept", kept)):
            p[k] += int(n)
        _derive_tally["provider_ms"] += ms


def _hook_buckets(tf: str, keys) -> list:
    """The 15m buckets above `keys` of a `tf` (5m / 15m) write; a 15m key off the grid names nothing."""
    ks = [int(k) for k in keys or ()]
    if str(tf) == _DERIVED_BASE_TF:
        return [k for k in ks if k % 900 == 0]
    return [k // 900 * 900 for k in ks]


def rederive_above(ticker: str, tf: str, keys) -> dict | None:
    """THE WRITE'S OWN HOOK (`bars_sqlite.put_bars`, after its commit): `keys` of 5m or 15m rows just written; the 15m
    buckets above them rebuilt from the stored 5m, and the 30m / 60m above those from the stored 15m, by the hook
    queue's thread (block above): {"mode", "deferred": buckets queued}. BARS_DERIVE_HOOK_INLINE=1: planned here, as
    before (`_rederive`'s answer). None: the switch is off, another timeframe, or a write of the rule's own (or a
    caller's that rebuilds after it, `derive_deferred`)."""
    how = derive_mode()
    if how == "off" or str(tf) not in _DERIVE_HOOK_TFS or getattr(_derive_ctx, "busy", 0):
        return None
    ks = _hook_buckets(tf, keys)
    if not ks:
        return None
    if derive_hook_inline():
        return _rederive(ticker, how, fifteen=ks, _kind="hook")
    return {"mode": how, "deferred": _derive_enqueue({str(ticker).upper(): ks})}


def rederive_above_many(tf: str, keys_by_ticker: dict, *, now: float | None = None) -> dict | None:
    """THE BATCH WRITE'S HOOK (`bars_sqlite.put_bars_many`, after its commit): `rederive_above` for every ticker of the
    batch, {ticker: keys of the 5m or 15m rows just written}, queued for the hook queue's thread (block above), which
    plans them by `_rederive_many_now`: {"mode", "deferred": buckets queued}. BARS_DERIVE_HOOK_INLINE=1: planned here,
    as before ({ticker: `_rederive`'s answer}). None: the switch is off, another timeframe, or a write of the rule's
    own (`derive_deferred`)."""
    how = derive_mode()
    if how == "off" or str(tf) not in _DERIVE_HOOK_TFS or getattr(_derive_ctx, "busy", 0):
        return None
    if derive_hook_inline():
        return _rederive_many_now(tf, keys_by_ticker, how, now)
    want = {str(s).upper(): ks for s, ks in ((s, _hook_buckets(tf, k)) for s, k in (keys_by_ticker or {}).items())
            if ks}
    return {"mode": how, "deferred": _derive_enqueue(want) if want else 0}


def _rederive_many_now(tf: str, keys_by_ticker: dict, how: str, now: float | None = None) -> dict | None:
    """The batch plan itself: every ticker of {ticker: 5m / 15m keys}. The same rule, the same guards (`_plan_from`,
    the base guard included), the same writes (`_rederive`: compare-and-set, a ticker whose base moved is planned again
    on its own, the same tally); only the READ is shared: ONE statement for the whole batch (`_derive_read_many`, per
    DERIVE_MANY_CHUNK tickers), never one a ticker.
    A key whose 15m bucket is still forming at `now` plans nothing (the plan's own `forming`; every 30m / 60m bucket
    above it ends later still) and is dropped before anything is read: the live tier's newest buckets cost no statement.
    {ticker: `_rederive`'s answer} for the tickers planned, {} for none, None on a failed read."""
    now = int(now if now is not None else _time.time())
    want: dict = {}
    for sym, keys in (keys_by_ticker or {}).items():
        ks = {int(k) for k in keys or ()}
        if str(tf) == _DERIVED_BASE_TF:
            ks = {k for k in ks if k % 900 == 0}
        ks = sorted(k for k in ks if k // 900 * 900 + 900 <= now)
        if ks:
            want[str(sym).upper()] = ks
    if not want:
        return {}
    t0 = _time.perf_counter()
    try:
        sps = {s: sp for s, sp in ((s, _plan_spans(ks)) for s, ks in want.items()) if sp is not None}
        gots = _derive_read_many(_sqlite._conn(), {s: sp[3] for s, sp in sps.items()}) if sps else {}
    except Exception as e:                 # noqa: BLE001 — the batch stands as written
        import logging as _lg
        _lg.getLogger(__name__).warning("[derive-from-base] a batch of %d: %s", len(want), type(e).__name__)
        return None
    share = (_time.perf_counter() - t0) * 1000.0 / max(1, len(sps))

    def first(s: str):
        def plan(revs_out: dict):
            got = gots[s]
            revs_out.update(got["revs"])
            return _plan_from(s, got, sps[s], insert=True, whole_hi=None, now=now, refused_out=None)
        return plan
    return {s: _rederive(s, how, fifteen=want[s], _kind="hook", _first_plan=first(s), _read_ms=share) for s in sps}


def rederive_span(ticker: str, lo: int, hi: int, *, checked_at: float | None = None, whole_only: bool = False,
                  log_reason: str | None = None, insert: bool = True, how: str | None = None,
                  defer: bool = False) -> dict | None:
    """The rule over [lo, hi) of one ticker: every 15m slot there rebuilt from the stored 5m, every 30m / 60m above a
    stored 15m there from the stored 15m (no heal floor, no `_material` gate). `checked_at`: the instant its writes
    carry (the settle's); `whole_only`: only buckets ending by `hi`. None: the switch is off (or the call failed).
    `defer` (a caller on a member request's path): every 15m slot of the window goes to the hook queue instead (the
    same plan, keys mode, block above `DERIVE_HOOK_CHUNK`): {"mode", "deferred"}. Only with the plain arguments
    (`checked_at` / `whole_only` / `log_reason` / `insert=False` plan here) and never with BARS_DERIVE_HOOK_INLINE=1."""
    how = how or derive_mode()
    if how == "off":
        return None
    if (defer and how == derive_mode() and not derive_hook_inline() and checked_at is None and not whole_only
            and log_reason is None and insert):
        q_lo, q_hi = int(lo) // 900 * 900, int(hi)
        if q_hi <= q_lo:
            return None
        return {"mode": how, "deferred": _derive_enqueue({str(ticker).upper(): range(q_lo, q_hi, 900)})}
    return _rederive(ticker, how, lo=int(lo), hi=int(hi), insert=insert,
                     whole_hi=int(hi) if whole_only else None, checked_at=checked_at, log_reason=log_reason)


def _local_derived_tail(ticker_up: str, tf: str, last_ts: int, base: str | None = None):
    """READ-ONLY: the target `tf` buckets from `last_ts`'s bucket onward, derived from
    the stored base. Returns {"rows", "src"} or None when the base cannot extend the
    target (see the block above).

    Live chain (15m from the stream's 5m, and 30m/60m from such a 15m): the target's
    newest bucket is re-derived too while it is still forming (the base moves inside
    it), and only changed rows are returned — None when the stored tail already equals
    the derivation."""
    if not last_ts or not _LOCAL_DERIVE_ENABLED:
        return None
    if base is None:
        base = _derived_base_tf(ticker_up, tf)
    if base is None:
        return None
    live = base == _LIVE_BASE_TF or _derived_base_tf(ticker_up, base) == _LIVE_BASE_TF
    base_last = _sqlite.get_last_ts(ticker_up, base)
    if base_last is None or int(base_last) < int(last_ts) or (
            not live and int(base_last) == int(last_ts)):
        return None                       # the base holds nothing newer than the target
    b0 = _derived_bucket_start(tf, last_ts)
    if base == _LIVE_BASE_TF and b0 < _live_window_floor():
        return None                       # older than the 5m the live tier vouches for
    derived = _derive_from_stored_base(ticker_up, tf, b0, base)
    if not derived or derived[0]["t"] != b0:
        return None                       # no overlap with the target's newest bucket
    # ⛔ COMPLETE BUCKETS ONLY (review #1090 F4). A derived bucket is built only when
    # EVERY base slot it spans (in the extended session, early-close aware, up to now)
    # is stored; derivation stops at the first missing base slot and the provider is
    # asked from there. A hole in the base can never become a "current" derived bar.
    missing = _first_missing_base_slot(
        ticker_up, b0, int(_time.time()), base)
    if missing is not None:
        step = int(tf) * 60 if tf != "60" else 3600
        derived = [b for b in derived if _bucket_end(tf, b["t"], step) <= missing]
    stored = {int(r[0]): r for r in _sqlite.get_bars_since(ticker_up, tf, b0 - 1)}
    keep = [b for b in derived
            if b["t"] > int(last_ts)
            or (b["t"] in stored and int(b.get("v") or 0) >= int(stored[b["t"]][5] or 0))]
    if live:
        keep = [b for b in keep if not _same_row(b, stored.get(b["t"]))]
        if not keep:
            return None                   # the stored tail already is the derivation
        return {"rows": keep, "src": base, "complete": missing is None}
    if not keep or keep[-1]["t"] <= int(last_ts):
        return None                       # nothing newer: leave it to the provider
    return {"rows": keep, "src": base, "complete": missing is None}


def _base_contiguous_window(ticker_up: str, from_date: str) -> tuple[str, bool]:
    """(from_date, persist_base) for a derived tf's provider fetch of its base (F3):
    start no later than the stored base's tail session so the write is contiguous;
    when that is beyond the 15m gap-fill reach, do not write the base at all."""
    try:
        base_last = _sqlite.get_last_ts(ticker_up, _DERIVED_BASE_TF)
    except Exception:                      # noqa: BLE001 — unreadable: do not write it
        return from_date, False
    if base_last is None:
        return from_date, True            # no base yet: this fetch STARTS it (no hole)
    base_day = datetime.fromtimestamp(int(base_last), _ZI("America/New_York")).strftime("%Y-%m-%d")
    if base_day >= from_date:
        return from_date, True
    span = (datetime.strptime(from_date, "%Y-%m-%d") - datetime.strptime(base_day, "%Y-%m-%d")).days
    if span <= _GAPFILL_CAP_BY_TF.get(_DERIVED_BASE_TF, 14):
        return base_day, True
    return from_date, False


def _base_slot_in_session(s: int) -> bool:
    """A 15m base slot starting at `s` lies inside its day's extended session."""
    try:
        d = datetime.fromtimestamp(int(s), _ZI("America/New_York"))
        if not _is_trading_day_ymd(d):
            return False
        m = d.hour * 60 + d.minute
        return _EXT_OPEN_MINUTES_SERVER <= m < _ext_close_minutes(int(d.strftime("%Y%m%d")))
    except Exception:                      # noqa: BLE001 — unknown = expected (strict)
        return True


def _first_missing_base_slot(ticker_up: str, lo: int, now: int, base: str = _DERIVED_BASE_TF):
    """First CLOSED in-session `base` slot at/after `lo` with no stored base row, else None.

    * Only CLOSED slots are required (slot end <= now): the still-forming slot may not
      have printed or landed yet — requiring it would block every rebuild at the open
      and at each 15m boundary (review #1090 N3).
    * A slot the provider has already ANSWERED for (`tail_verified_through` of the base
      at/after the slot's end) and that is still absent is a legitimate no-trade slot,
      not a hole — so thin names rebuild locally too. (A live 5m base's proof is the
      stream's: it delivered every minute up to it, so an absent slot printed nothing.)"""
    step = int(base) * 60
    have = {int(r[0]) for r in _sqlite.get_bars_since(ticker_up, base, int(lo) - 1)}
    vt = tail_verified_through(ticker_up, base)
    s = int(lo) // step * step
    while s + step <= int(now):
        if (s not in have and _base_slot_in_session(s)
                and not (vt is not None and float(vt) >= s + step)):
            return s
        s += step
    return None


def _local_tail_repair(ticker_up: str, tf: str, last_ts: int):
    """Rebuild + PERSIST a derived tf's tail from its stored base (no provider).

    Returns None when nothing could be rebuilt, else (new_last_ts, current, rows):
    `current` = the rebuilt tail needs no provider top-up (`_needs_fresh` False and not
    `unverified`). The target inherits the source's `verified_through` — derived rows
    are exactly as proven as the rows they were built from — and only after the write
    reached SQLite (a failed write verifies nothing).

    30m/60m while 15m is live-derivable: 15m is brought up to the live 5m FIRST, so the
    30m/60m are built from a current 15m (one hop, never recursive beyond it)."""
    try:
        base = _derived_base_tf(ticker_up, tf)
        if base is None:
            return None
        if tf in _DERIVED_TFS and _derived_base_tf(ticker_up, _DERIVED_BASE_TF) == _LIVE_BASE_TF:
            _l15 = _sqlite.get_last_ts(ticker_up, _DERIVED_BASE_TF)
            if _l15:
                _local_tail_repair(ticker_up, _DERIVED_BASE_TF, int(_l15))
        # Bar contract (review #1098 F4): the base's seal is read BEFORE the derived rows
        # are built from the base, so the rows can only be as final as (or more than) it.
        try:
            _bm = _sqlite.series_meta(ticker_up, base)
        except Exception:                 # noqa: BLE001
            _bm = {}
        d = _local_derived_tail(ticker_up, tf, last_ts, base)
        if not d:
            return None
        if not _put_bars_bounded(ticker_up, tf, d["rows"], date_tf=False):   # sliced in market hours
            return None
        # Inherit the base's proof only when the derivation ran to the base tail with no
        # missing slot — a truncated derivation proves nothing about what lies beyond.
        vt = tail_verified_through(ticker_up, d["src"]) if d.get("complete") else None
        if vt is not None:
            _mark_tail_verified(ticker_up, tf, vt)
        if d.get("complete"):
            # Bar contract seal, inherited the same way: a derived bucket that ended by
            # the base's seal is built only from final base buckets. The derived window
            # starts where the derivation started reading the base — the bucket of the
            # target's stored tail — not at the first row it kept; its check instant is
            # the base seal's own (`record_sealed` contiguity + check-instant rules).
            _base_seal = _bm.get("sealed_through")
            if _base_seal is not None and d.get("src") == base:
                _sqlite.record_sealed(ticker_up, tf, _base_seal,
                                      _derived_bucket_start(tf, int(last_ts)),
                                      _bm.get("sealed_checked_at") or _time.time())
        new_last = max(int(b["t"]) for b in d["rows"])
        current = (not _needs_fresh(new_last, tf)
                   and intraday_tail_status(ticker_up, tf, new_last)["tail_status"] in TAIL_STATUSES_PROVEN)
        return new_last, current, d["rows"]
    except Exception as _e:               # noqa: BLE001 — fall back to the provider path
        import logging as _log_ld
        _log_ld.getLogger(__name__).warning(
            "[bars] local derive %s tf=%s: %s", ticker_up, tf, type(_e).__name__)
        return None


# ── W/M FROM THE LIVE DAILY (2026-11-25 wide sweep) ────────────────────────────────────────────────────────────────────
# ⛔ On 23 of 30 W/M presses the answer came from the stored W/M table, DAYS behind (`bars(stale-swr)`, an old close
# -6..-10%): its stale-while-revalidate refresh re-asks the provider for recent dailies in the background, and under load
# that did not land. The daily is kept current by the live store's whole-market snapshot (`bars_live_store.covered(t,
# "D")`: alive, seen, CONTIGUOUS), so W/M are derived from the STORED daily instead: the periods from the one holding the
# stored W/M tail are rebuilt from the daily rows on read and laid over the answer (`_wm_overlay`), whatever happens to
# their write, which runs in the background, deduped, never awaited (review of #2742); `_needs_fresh` reads a stored tail
# that holds exactly that derivation as fresh. No provider call. Rails: tests/test_bars_wm_from_live_daily.py.
#: ⛔ (review of #2742, round 2) AT MOST THIS MANY BACKGROUND W/M WRITES AT ONCE. Uncapped, a W/M warm over 500 names
#: started a write thread per name, all fighting for the SQLite write lock the live store's 1m/5m/D pushes use. A write
#: that finds no slot is SKIPPED, never queued: the answer carries the derived bars anyway, and a later read writes.
WM_WRITE_SLOTS = 2
_WM_WRITE_SEM = _roles.LeaderOnlyBoundedSemaphore(WM_WRITE_SLOTS, what="W/M write")


_D_UNREAD = object()   # `d_last` not read yet: the helper reads the stored daily tail itself


def _wm_live_daily(ticker_up: str, d_last=_D_UNREAD) -> bool:
    """May W/M be derived from the STORED daily on read? When the live store covers the daily (in session: alive, seen,
    contiguous), OR when the stored daily itself runs into the present (`_wm_stored_daily_current`).
    ⛔⛔ (2026-11-28, the cold-coverage sweep; reproduced on production for 16 of 19 rarely viewed names) `covered(t, "D")`
    needs the live daily snapshot FLOWING, so after the close, on a weekend, and in session for a name outside the
    snapshot it read False, the derive never ran, and the FIRST W/M answer was the stored W/M table: a developing month
    whose close was two weeks old (ACIW 61.26 against its 52.24 daily, NHC 210.78 against 193.37) until the background
    revalidation fixed the next ask. The answer the member sees first must never carry a W/M close older than the daily's.
    `d_last`: the stored daily's newest bar when the caller already read it (one read per request)."""
    return _wm_daily_source(ticker_up, d_last) is not None


def _wm_daily_source(ticker_up: str, d_last=_D_UNREAD):
    """The daily W/M may be derived from: "live" (the live store covers it), "stored" (`_wm_stored_daily_current`), or
    None (no derive)."""
    try:
        from api.services import bars_live_store as _bls
        if _bls.covered(ticker_up, "D"):
            return "live"
    except Exception:                      # noqa: BLE001
        pass
    return "stored" if _wm_stored_daily_current(ticker_up, d_last) else None


def _wm_now_et() -> datetime:
    return datetime.now(_ZI("America/New_York"))


def _wm_required_daily_ymd(now_et=None) -> int:
    """The newest daily bar a stored daily must hold to run into the present: TODAY's (ET) once today is an NYSE session
    and its 09:30 open has passed (half days included: they open at 09:30 too), the previous session's otherwise
    (pre-market, overnight, weekend, holiday). ⛔ (review of #3001, F1) ET, never `_last_weekday_yyyymmdd`: its utcnow
    runs a day ahead after 19:00/20:00 ET."""
    now = now_et if now_et is not None else _wm_now_et()
    if _is_trading_day_ymd(now) and now.hour * 60 + now.minute >= _RTH_OPEN_MINUTES_SERVER:
        return int(now.strftime("%Y%m%d"))
    from api.services import bars_live_store as _bls
    return int(_bls._prev_session_ymd(now))


def _wm_stored_daily_current(ticker_up: str, d_last=_D_UNREAD) -> bool:
    """The stored daily's newest bar reaches `_wm_required_daily_ymd`: it runs into the present, so W/M derived from it
    are as current as the daily the same store answers. A daily that ends before that is stale itself: no derive (the
    old stale-while-revalidate path runs, as before, and the daily's own revalidation feeds the next read).
    ⛔⛔ (review of #3001, F1) On a session day from the open on, a daily ending YESTERDAY is NOT current: deriving from it
    served W/M without today, turned revalidation off, and wrote that older close over a W/M row `_delta_weekly`/
    `_delta_monthly` had already brought through today (they write W/M, never D)."""
    try:
        now = _wm_now_et()
        if _wm_in_live_window(now):
            return False
        if not _wm_daily_poll_settled(now):
            return False
        if d_last is _D_UNREAD:
            d_last = _sqlite.get_last_ts(ticker_up, "D")
        if not d_last:
            return False
        return int(d_last) >= _wm_required_daily_ymd(now)
    except Exception:                      # noqa: BLE001 — unknown: the store as it is, as before
        return False


def _wm_daily_poll_settled(now) -> bool:
    """The live daily poll succeeded AFTER the close of the latest session (`_wm_required_daily_ymd`), on the wall
    clock: the stored daily then holds that session's settled bar. Unknown (no success in this process, none of the
    leader's, none saved in this bars.db: `bars_live_store.daily_last_ok_wall`) = not settled.
    ⛔⛔ (review of #3001, residual) a poll that died mid-session while the pod stayed up left TODAY's 11:00 partial
    row as the stored daily's tail; from 20:00 and all weekend the stored path derived W/M from it with no
    revalidation (`_fresh_needed = False`)."""
    from api.services import bars_live_store as _bls
    wall = _bls.daily_last_ok_wall()
    if wall is None:
        return False
    ymd = str(_wm_required_daily_ymd(now))
    day = datetime(int(ymd[:4]), int(ymd[4:6]), int(ymd[6:]))
    return float(wall) >= float(_session_window(day, "rth")[1])


def _wm_in_live_window(now) -> bool:
    """A session day from the 09:30 open until the live daily poll's window closes (`bars_live_store._in_daily_window`,
    20:00 ET): the stored daily is still MOVING, so only a live-covered daily may derive W/M then.
    ⛔⛔ (delta review of #3001, (d)) A stored daily can hold TODAY's bar in session while `covered(t, "D")` is False: a
    snapshot name whose D has a hole (the poll writes today's row for every snapshot ticker, `covered` also needs
    `_daily_contiguous`), a dead daily poll (D frozen), a name outside the snapshot whose D a D read refreshed. Deriving
    from it then set `_fresh_needed = False` and pinned W/M for the 900 s TTL with no revalidation. In the window the old
    stale-while-revalidate path runs instead."""
    from api.services import bars_live_store as _bls
    return (_is_trading_day_ymd(now) and now.hour * 60 + now.minute >= _RTH_OPEN_MINUTES_SERVER
            and _bls._in_daily_window(now))


def _wm_daily_contiguous(rows, start: int) -> bool:
    """The stored daily rows from `start` (YYYYMMDD) through their newest are exactly the NYSE sessions of that span:
    no hole, no row on a non-session day. A W/M period derived from a daily with a hole is WRONG (it lacks a session)."""
    days = [int(r[0]) for r in rows if int(r[0]) >= int(start)]
    if not days:
        return False
    s, e = str(int(start)), str(max(days))
    d, end = datetime(int(s[:4]), int(s[4:6]), int(s[6:])), datetime(int(e[:4]), int(e[4:6]), int(e[6:]))
    want = []
    while d <= end:
        if _is_trading_day_ymd(d):
            want.append(int(d.strftime("%Y%m%d")))
        d += timedelta(days=1)
    return sorted(set(days)) == want and len(days) == len(want)


def _wm_key_of(tf: str, ymd: int) -> int:
    """The stored W (the week's Friday) or M (the month's first day) key of a YYYYMMDD day."""
    return _week_key_yyyymmdd(int(ymd)) if tf == "W" else int(str(int(ymd))[:6] + "01")


def _wm_period_start(tf: str, key: int) -> int:
    s = str(int(key))
    if tf == "W":
        return int((datetime(int(s[:4]), int(s[4:6]), int(s[6:])) - timedelta(days=4)).strftime("%Y%m%d"))
    return int(s[:6] + "01")


def _wm_note(note, reason: str) -> None:
    """Tell `note` (the seed builder's counter, ffseed.py `OVERLAY_REASONS`) why nothing was derived. Never raises."""
    if note is not None:
        try:
            note(reason)
        except Exception:                  # noqa: BLE001 - a counter never changes an answer
            pass


def _wm_derived_periods(ticker_up: str, tf: str, wm_last: int, note=None):
    """The W/M periods the stored daily derives from the period holding `wm_last` onward (iso bars), or None
    (`note`, when given, is told why: `_wm_note`)."""
    start = _wm_period_start(tf, wm_last)
    rows = _sqlite.get_bars_since(ticker_up, "D", start - 1)
    if not rows:
        _wm_note(note, "daily-empty")
        return None
    # ⛔⛔ (delta review of #3001) a daily with a hole in the span derives NOTHING: deriving rewrote an EARLIER, completed
    # week/month from the holed daily over a correct stored row (`_wm_ahead_of_daily` checks only the last period)
    if not _wm_daily_contiguous(rows, start):
        _ls = _wm_listing_start(ticker_up, tf)
        if not (_ls and _ls > start and _wm_daily_contiguous(rows, _ls)):
            _wm_note(note, "daily-hole")
            return None
    daily = _fmt_sqlite_bars(rows, "D", ticker_up)
    periods = _resample_weekly_iso(daily, ticker_up) if tf == "W" else _resample_monthly_iso(daily, ticker_up)
    out = [p for p in periods if int(p["t"].replace("-", "")) >= int(wm_last)] or None
    if out is None:
        _wm_note(note, "no-period")
    return out


#: ⛔ A DERIVED PERIOD IS COMPARED AND WRITTEN AT THE STORE'S GRAIN (2026-12-22). `_wm_write`'s back periods are a raw
#: compare-and-set UPDATE, not a door: it bound the resample as it came (bars-api's W rows 2026-12-04..19: ALLY W 12-11
#: high 37.560326, KLIC W 12-04 66.066258, HLNE W 11-20 93.638637, IQ W 11-27 open 0.52875), and the nightly W / M
#: device export refuses a series past the grain (`[wm-served] X W: OffGrainError`). And `_wm_differs` compared the
#: unrounded resample with the stored row exactly, so a row the doors had stored at the grain (0.5288) "differed" from
#: its own derivation (0.52875) for ever: IQ's week was rewritten 7 times between the two. ONE image of a derived
#: period, `_wm_image` (`bars_sqlite.stored_image`: the doors' own rounding, whole shares): what is written, what is
#: served beside the store, and what a held row is compared with. Rails: tests/test_wm_write_at_the_grain.py.
def _wm_image(p) -> tuple:
    """(o, h, l, c, v) of the derived period `p` exactly as the store holds it (`bars_sqlite.stored_image`)."""
    return tuple(_sqlite.stored_image(p))


def _wm_held_image(held) -> tuple:
    """(o, h, l, c, v) of the stored row `held` (ts, o, h, l, c, v) at the store's grain: a row stored past it before
    the doors rounded (or by this module's old raw write) compares as the row the grain makes of it."""
    return _wm_image(dict(zip("ohlcv", held[1:6])))


def _wm_differs(held, p) -> bool:
    """The stored row `held` is not the derived period `p` AS STORED (`_wm_image`): a write of `p` would change it. An
    off-grain held row differs from its on-grain derivation once (the write puts it at the grain), then never again."""
    return held is None or (float(held[1]), float(held[2]), float(held[3]), float(held[4]), int(held[5] or 0)) != (
        _wm_image(p))


def _wm_derived_tail(ticker_up: str, tf: str, wm_last: int):
    """The derived periods the STORE does not hold exactly (bars to write): [] when it holds them all, None when
    nothing can be derived."""
    periods = _wm_derived_periods(ticker_up, tf, wm_last)
    if not periods:
        return None
    held = {int(r[0]): r for r in _sqlite.get_bars_since(ticker_up, tf, int(wm_last) - 1)}
    return [p for p in periods if _wm_differs(held.get(int(p["t"].replace("-", ""))), p)]


def _wm_ahead_of_daily(held, p) -> bool:
    """The stored W/M row of the derived period `p` holds trading the stored daily does not: more volume, a higher high
    or a lower low than the daily derives (`_delta_weekly`/`_delta_monthly` brought it further: they write W/M, never D).
    Both at the store's grain (`_wm_image`, 2026-12-22): a stored high of 37.560326 is not trading a daily of 37.5603
    lacks (that row was this module's own unrounded write), and judged raw it kept the period from ever being put back
    at the grain."""
    if held is None:
        return False
    h, g = _wm_held_image(held), _wm_image(p)
    return h[4] > g[4] or h[1] > g[1] or h[2] < g[2]


def _wm_same_prices(held, p) -> bool:
    """The stored W/M row `held` has exactly the open, high, low and close the daily derives (`p`), at the grain."""
    return _wm_held_image(held)[:4] == _wm_image(p)[:4]


def _wm_overlay(ticker_up: str, tf: str, stored_rows: list, bars: int, d_last=_D_UNREAD, *,
                daily_current: bool = False, write: bool = True, note=None, keep_volume: bool = False):
    """READ PATH (review of #2742): (rows, last_ts) with the periods the stored LIVE daily derives laid over the stored
    W/M rows, from the period holding the stored tail onward, when that reaches the daily tail's period; None otherwise.
    The answer carries them whatever happens to their write: the differing periods are written on a deduped background
    job that no read ever waits for (in session the developing daily moves every few seconds, so nearly every cache-miss
    read has one to write, and a read that waited for it fell back to the days-old table when the write was late).
    ⛔⛔ (review of #3001, F1) NEVER OVER A NEWER ROW: a stored W/M tail in a later period than the daily's tail, or (on
    the stored-daily path) one holding trading the daily lacks (`_wm_ahead_of_daily`), is neither served over nor
    written over: None, and the old path serves and revalidates it. `d_last`: the stored daily tail, if already read.
    `daily_current` / `write` (the seed builder, api/services/ffseed.py `wm_full_window`): the caller itself vouches
    that the stored daily runs through the session it builds for (so this process's live-daily state is not asked:
    the worker runs no daily poll), and asks for the answer ONLY: no background write is started. `note` (the seed
    builder's counter): told the ONE reason this answers None (`_wm_note`); it changes no answer.
    `keep_volume` (2026-12-10, the seed builder only; every read leaves it off): a stored row of the period in progress
    with EXACTLY the daily's open, high, low and close and only more volume is the same trading, counted later (the
    after-hours prints); it is derived, keeping the stored row's volume, instead of refused. (The daily is already
    proved contiguous here, so no session is missing from it.)"""
    try:
        if d_last is _D_UNREAD:
            d_last = _sqlite.get_last_ts(ticker_up, "D")
        source = "stored" if daily_current else _wm_daily_source(ticker_up, d_last)
        if source is None or not d_last:
            _wm_note(note, "no-source")
            return None
        wm_last = int(stored_rows[-1][0])
        periods = _wm_derived_periods(ticker_up, tf, wm_last, note)
        if not periods:
            return None
        if int(periods[-1]["t"].replace("-", "")) != _wm_key_of(tf, int(d_last)):
            _wm_note(note, "tail-period")
            return None
        by = {int(r[0]): tuple(r) for r in stored_rows}
        # (review of #3023) on BOTH sources: a stored row holding trading the daily lacks is never served over or
        # written over with the daily's partial bar
        _held1 = by.get(int(periods[-1]["t"].replace("-", "")))
        if _wm_ahead_of_daily(_held1, periods[-1]) and keep_volume and _wm_same_prices(_held1, periods[-1]):
            periods[-1] = {**periods[-1], "v": int(_held1[5] or 0)}
        elif _wm_ahead_of_daily(_held1, periods[-1]):
            # which half of the rule: a range the daily does not reach, or only more volume inside the daily's range
            _wm_note(note, "ahead-range" if (float(_held1[2]) > float(periods[-1]["h"])
                                             or float(_held1[3]) < float(periods[-1]["l"])) else "ahead-volume")
            return None
        _held0 = by.get(int(periods[0]["t"].replace("-", "")))
        if _held0 is not None and not _wm_same_basis(
                periods[0]["o"], _held0[1], ticker_up, _wm_period_start(tf, int(periods[0]["t"].replace("-", "")))):
            _wm_note(note, "basis")
            return None                    # (follow-up to #3001) the daily is on another price basis than the W/M table
        todo = [p for p in periods if _wm_differs(by.get(int(p["t"].replace("-", ""))), p)]
        for p in periods:
            k = int(p["t"].replace("-", ""))
            by[k] = (k, *_wm_image(p))        # as the write below stores it (the grain)
        # ⭐ (2026-11-30, stale completed weeks) the COMPLETED periods behind the tail are served from the daily too, and
        # (review F1 of #3425) WRITTEN on the same deduped background job as the tail (history_rev moves, so held
        # clients re-read), each overwritten row's pre-image logged first (`wm_rewrite_undo`): a period's first-arriving
        # partial row stuck on bars-api (the R2 merge never corrects an existing W/M row; this overlay used to start
        # at the tail).
        back_pre = []
        for k, (row, p) in _wm_back_periods(ticker_up, tf, int(d_last), wm_last, by).items():
            if _wm_differs(by.get(k), p):
                back_pre.append(by[k])
                todo.append(p)
            by[k] = row
    except Exception:                      # noqa: BLE001 — the read serves the store as it is
        _wm_note(note, "error")
        return None
    if write and todo and not _roles.defer_to_leader("wm-write", f"{ticker_up}_{tf}"):
        _bounded_job(f"wmderive_{ticker_up}_{tf}",
                     lambda: _wm_write(ticker_up, tf, todo, back_pre), 0.0, sem=_WM_WRITE_SEM)
    rows = [by[k] for k in sorted(by)]
    if bars and len(rows) > max(int(bars), len(stored_rows)):
        rows = rows[-max(int(bars), len(stored_rows)):]
    return rows, rows[-1][0]


#: how far behind the tail the overlay re-derives completed periods from the daily
_WM_BACK_PERIODS = {"W": 8, "M": 3}


def _wm_back_start(tf: str, d_last: int) -> int:
    """The key of the oldest of the last `_WM_BACK_PERIODS[tf]` periods before `d_last`'s period."""
    key = _wm_key_of(tf, int(d_last))
    s = str(key)
    if tf == "W":
        return int((datetime(int(s[:4]), int(s[4:6]), int(s[6:])) - timedelta(weeks=_WM_BACK_PERIODS["W"]))
                   .strftime("%Y%m%d"))
    y, m = int(s[:4]), int(s[4:6]) - _WM_BACK_PERIODS["M"]
    while m < 1:
        y, m = y - 1, m + 12
    return int(f"{y:04d}{m:02d}01")


def _wm_back_periods(ticker_up: str, tf: str, d_last: int, wm_last: int, held: dict) -> dict:
    """{key: row} the HELD completed periods from `_wm_back_start` up to (not including) the tail's period, each as the
    stored daily resamples it, only where the daily holds EVERY session of the period (`_wm_period_rows_complete`), the
    held row is not ahead of the daily (`_wm_ahead_of_daily`) and both are on one price basis. READ-ONLY."""
    tail_start = _wm_period_start(tf, int(wm_last))
    start_key = _wm_back_start(tf, d_last)
    lo = _wm_period_start(tf, start_key)
    if lo >= tail_start:
        return {}
    rows = [r for r in (_sqlite.get_bars_since(ticker_up, "D", lo - 1) or []) if int(r[0]) < tail_start]
    by_period: dict = {}
    for r in rows:
        by_period.setdefault(_wm_key_of(tf, int(r[0])), []).append(r)
    out = {}
    reverted = _wm_reverted_keys(ticker_up, tf)
    for k, prows in by_period.items():
        h = held.get(k)
        if k in reverted or h is None or not _wm_period_rows_complete(tf, k, prows, d_last):
            continue
        daily = _fmt_sqlite_bars(prows, "D", ticker_up)
        periods = _resample_weekly_iso(daily, ticker_up) if tf == "W" else _resample_monthly_iso(daily, ticker_up)
        p = next((x for x in periods if int(x["t"].replace("-", "")) == k), None)
        if p is None or _wm_ahead_of_daily(h, p):
            continue
        if not _wm_same_basis(p["o"], h[1], ticker_up, _wm_period_start(tf, k)):
            continue
        out[k] = ((k, *_wm_image(p)), p)    # as `_wm_write` stores it (the grain)
    return out


def _wm_completed_only(ticker_up: str, tf: str, stored_rows: list, d_last, *, write: bool = True):
    """READ PATH (2026-12-10), where `_wm_overlay` answered None: the stored rows with the COMPLETED periods behind the
    stored tail's corrected from the daily, or None (nothing to correct, or no daily to correct from).
    `write` False (2026-12-15, bars-api's W / M export of a series that ENDED, api/services/wm_served.py): the same answer
    and no background write (that reader only asks whether this read would correct anything).
    WHY. The overlay is refused WHOLE when the period IN PROGRESS holds trading the daily lacks, and that is often a few
    shares of volume bought later than the day's own bar (production: METC's week by 6 shares; about 1 in 6 months).
    The completed weeks and months behind it were then served as stored, some of them frozen as their first day's bar,
    and redrawn a moment later by the revalidation (a sweep: 2026-11 closing 63.94 against 66.20).
    The same periods, the same guards and the same logged background write as the overlay's own (`_wm_back_periods`,
    `_wm_write`). The tail is not touched and the answer is still not fresh: it revalidates as before.
    ⛔⛔ (2026-12-11, RVTY/AZO W 2026-11-27, DIVA M 2026-11) NO LIVE-DAILY GATE HERE: `_wm_daily_source` (the daily is
    live-covered, or stored through the last session with the poll settled) guards the period IN PROGRESS, whose daily
    still moves. A COMPLETED period's daily does not: it needs only every session of it in the daily
    (`_wm_period_rows_complete`), a held row not ahead of it and one price basis (`_wm_back_periods`). Gated, every W/M
    read of a name the live store did not cover (in session outside the snapshot, after the close until the poll
    settled, a name whose daily is a session behind) served the frozen first-day row and redrew it on revalidation.
    In its place: only a period that ENDED before the daily's own tail's period (the daily ran past it), so a daily that
    stopped mid-period never stands in for a period it only partly holds.
    ⛔ (2026-12-29, the month turn) AND THE STORED TAIL'S OWN PERIOD ONCE THE DAILY HAS RUN PAST IT: a December nobody asked
    for since 12-24 is behind the daily's January like any other completed month. It was left to
    `_reconcile_developing_period`, whose 26 newest daily rows no longer hold a whole December from January's 5th session on."""
    try:
        if not d_last:
            return None
        before = _wm_key_of(tf, int(d_last))
        by = {int(r[0]): tuple(r) for r in stored_rows}
        todo, pre = [], []
        upto = int(stored_rows[-1][0])
        if upto < before and _wm_turn_enabled():
            upto = _wm_next_key(tf, upto)      # `_wm_back_periods` stops before this key's period
        for k, (row, p) in _wm_back_periods(ticker_up, tf, int(d_last), upto, by).items():
            if k < before and _wm_differs(by.get(k), p):
                pre.append(by[k])
                todo.append(p)
                by[k] = row
    except Exception:                      # noqa: BLE001 - the read serves the store as it is
        return None
    if not todo:
        return None
    if write and not _roles.defer_to_leader("wm-write", f"{ticker_up}_{tf}"):
        _bounded_job(f"wmderive_{ticker_up}_{tf}", lambda: _wm_write(ticker_up, tf, todo, pre), 0.0, sem=_WM_WRITE_SEM)
    return [by[k] for k in sorted(by)]


_WM_UNDO_DDL = ("CREATE TABLE IF NOT EXISTS wm_rewrite_undo (ticker TEXT NOT NULL, tf TEXT NOT NULL, at_ms INTEGER NOT NULL,"
                " ts INTEGER NOT NULL, o REAL, h REAL, l REAL, c REAL, v INTEGER, o2 REAL, h2 REAL, l2 REAL, c2 REAL,"
                " v2 INTEGER, reverted INTEGER, PRIMARY KEY (ticker, tf, at_ms, ts)) WITHOUT ROWID")


def _wm_back_write_enabled() -> bool:
    """(review B1 of #3425) The OFF switch for WRITING completed periods behind the tail (read per call; serving the
    daily resample continues): BARS_WM_BACK_WRITE=0."""
    return _os.environ.get("BARS_WM_BACK_WRITE", "1") != "0"


def _wm_reverted_keys(ticker_up: str, tf: str) -> set:
    """(review B1) The keys an undo restored: never rewritten (nor served over) again. Empty without the table."""
    try:
        return {int(r[0]) for r in _sqlite._conn().execute(
            "SELECT DISTINCT ts FROM wm_rewrite_undo WHERE ticker=? AND tf=? AND reverted=1", (ticker_up, tf))}
    except Exception:                      # noqa: BLE001 - no table: nothing was ever undone
        return set()


def _wm_write(ticker_up: str, tf: str, todo: list, back_pre: list, at_ms=None) -> int:
    """The overlay's background W/M write. The tail's periods go through put_bars as before. The COMPLETED periods
    behind the tail (`back_pre`: their held rows as the overlay read them) are written in ONE transaction, each only
    while the stored row still equals that pre-image (compare-and-set, review N1), with the pre/post-image logged in
    `wm_rewrite_undo` in the SAME transaction and only for rows actually written (N2); off with BARS_WM_BACK_WRITE=0.
    A key an undo restored never reaches here: `_wm_back_periods` (the one source of back periods) skips it (B1). `wm_undo` restores them by compare-and-set."""
    pre = {int(r[0]): tuple(r) for r in back_pre}
    tail = [p for p in todo if int(p["t"].replace("-", "")) not in pre]
    back = [p for p in todo if int(p["t"].replace("-", "")) in pre]
    n = _sqlite.put_bars(ticker_up, tf, tail, date_tf=True) if tail else 0
    if not back or not _wm_back_write_enabled():
        return n
    at_ms = int(_time.time() * 1000) if at_ms is None else int(at_ms)
    with _sqlite._WRITE_LOCK:
        c = _sqlite._conn()
        if c.in_transaction:
            c.commit()
            _sqlite._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            c.execute(_WM_UNDO_DDL)
            done = []
            for p in back:
                k = int(p["t"].replace("-", ""))
                r = pre[k]
                post = _wm_image(p)           # the doors' grain: what is bound is what is logged
                cur = c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND o IS ? "
                                "AND h IS ? AND l IS ? AND c IS ? AND v IS ?", (*post, ticker_up, tf, k, *r[1:6]))
                if cur.rowcount:
                    c.execute("INSERT OR REPLACE INTO wm_rewrite_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                              (ticker_up, tf, at_ms, k, *r[1:6], *post))
                    done.append(k)
            if done:
                _sqlite.bump_series_revs(c, [(ticker_up, tf)], history=True, changed_from=min(done))
                _sqlite._stamp_txn(c, [(ticker_up, tf)])
            c.commit()
            _sqlite._committed(c)
        except BaseException:
            c.rollback()
            _sqlite._rolled_back(c)
            raise
    return n + len(done)


def wm_undo(ticker: str, tf: str, at_ms=None, *, pin: bool = True) -> dict:
    """Restore one background rewrite of completed W/M periods (default: the newest not reverted) where each row still
    holds what the rewrite wrote. `pin=False` (a whole pass taken back) leaves its periods free to be rewritten later. `python -c "from api.services import bars_fetch as b; print(b.wm_undo('T', 'W'))"`."""
    t = ticker.upper()
    with _sqlite._WRITE_LOCK:
        c = _sqlite._conn()
        if c.in_transaction:
            c.commit()
            _sqlite._committed(c)
        c.execute("BEGIN IMMEDIATE")
        try:
            c.execute(_WM_UNDO_DDL)
            if at_ms is None:
                at_ms = c.execute("SELECT MAX(at_ms) FROM wm_rewrite_undo WHERE ticker=? AND tf=? AND reverted IS NULL",
                                  (t, tf)).fetchone()[0]
            if at_ms is None:
                c.rollback()
                _sqlite._rolled_back(c)
                return {"status": "nothing", "restored": 0}
            rows = c.execute("SELECT ts, o, h, l, c, v, o2, h2, l2, c2, v2 FROM wm_rewrite_undo WHERE ticker=? AND tf=? "
                             "AND at_ms=?", (t, tf, int(at_ms))).fetchall()
            n = 0
            for r in rows:
                n += c.execute("UPDATE ohlcv SET o=?, h=?, l=?, c=?, v=? WHERE ticker=? AND tf=? AND ts=? AND o IS ? "
                               "AND h IS ? AND l IS ? AND c IS ? AND v IS ?", (*r[1:6], t, tf, r[0], *r[6:11])).rowcount or 0
            c.execute("UPDATE wm_rewrite_undo SET reverted=? WHERE ticker=? AND tf=? AND at_ms=?",
                      (1 if pin else 2, t, tf, int(at_ms)))     # (2: undone, and no key of it is pinned)
            if n:
                _sqlite.bump_series_revs(c, [(t, tf)], history=True, changed_from=min(int(r[0]) for r in rows))
                _sqlite._stamp_txn(c, [(t, tf)])
            c.commit()
            _sqlite._committed(c)
        except BaseException:
            c.rollback()
            _sqlite._rolled_back(c)
            raise
    return {"status": "reverted", "at_ms": int(at_ms), "restored": n, "skipped": len(rows) - n}


#: one repair of a (ticker, hole) per this many seconds: the provider's answer for a past session does not change
_DAILY_HOLE_REPAIR_TTL = 6 * 3600


def _kick_daily_hole_repair(ticker_up: str, missing: list) -> bool:
    """Fetch the stored daily's MISSING sessions (`missing`, YYYYMMDD) once, in the background, deduped, so the next
    read derives W/M from a complete daily.
    ⛔⛔ (follow-up to #3001) `_delta_daily` only fetches AFTER the daily's last bar, so nothing healed an INTERIOR hole:
    after one whole-market poll-outage day every uncovered name's M first-miss paid the bounded synchronous provider
    delta (`_wm_cold_behind`) for the rest of the month. Returns whether a repair was asked for."""
    if not missing:
        return False
    lo, hi = min(missing), max(missing)
    marker = f"dhole_{ticker_up}_{lo}_{hi}"
    if cache.get(marker) is not None:
        return False

    def _repair(_t=ticker_up, _lo=lo, _hi=hi, _want=set(missing), _m=marker):
        from api.services import massive, provider_fault_scope
        f = f"{str(_lo)[:4]}-{str(_lo)[4:6]}-{str(_lo)[6:]}"
        t = f"{str(_hi)[:4]}-{str(_hi)[4:6]}-{str(_hi)[6:]}"
        with provider_fault_scope.scope() as sc:
            raw = massive.get_agg_bars(_t, f, t)
        got = [b for b in _massive_raw_to_iso(raw, _t) if int(b["t"].replace("-", "")) in _want]
        if got:
            _sqlite.put_bars(_t, "D", got, date_tf=True)
        if got or sc.clean:                # answered (a fault is retried by a later read)
            cache.set(_m, 1, ttl=_DAILY_HOLE_REPAIR_TTL)
    try:
        # never waited on (deadline 0); no free slot = nothing starts, a later read asks again
        # ⛔ (review) the WARM share: the interactive `_date_delta_sem` is what this same request's synchronous delta
        # (`_bounded_date_delta`) waits on
        _bounded_job(f"dhole::{ticker_up}::{lo}::{hi}", _repair, 0.0, sem=_date_delta_warm_sem, slot_wait=0.0)
    except Exception:                      # noqa: BLE001 — a repair never breaks a read
        return False
    return True


def _wm_turn_enabled() -> bool:
    """The OFF switch (read per call) of the rule for W/M periods that have ENDED (`_wm_short_since`, and the stored
    tail's own period in `_wm_completed_only`): BARS_WM_TURN=0 answers as before 2026-12-29."""
    return _os.environ.get("BARS_WM_TURN", "1") != "0"


#: how long the provider's answer for a W/M period that had ended keeps a first answer from waiting for it again, and
#: how long a request that brought nothing does (an outage, a name it does not know: answered as before meanwhile)
_WM_ENDED_ASKED_TTL = 6 * 3600
_WM_ENDED_SILENT_TTL = 600
#: "TICKER_tf_period" -> 1 (it answered) or 0. ⛔ Never in the shared `cache` (1,000 entries: the app's hot answers).
_wm_asked = _TTLCache(max_size=20000)


def _wm_has_ended(tf: str, key: int) -> bool:
    """The last NYSE session of the W/M period `key` has closed (16:00 ET)."""
    days = _wm_period_sessions(tf, int(key), _wm_period_end_ymd(tf, int(key)))
    return bool(days) and days[-1] <= _last_closed_session_yyyymmdd()


def _wm_note_asked(ticker_up: str, tf: str, key, answered: bool) -> None:
    """The provider was asked for the W/M series from the period `key` on (`_bounded_date_delta`) and `answered` with it
    or not. Remembered (1 or 0) for the periods that had ended by then: an answer from before a period's last close
    proves nothing about that session."""
    if tf not in ("W", "M"):
        return
    try:
        k = int(key)
        for _ in range(_WM_BACK_PERIODS[tf] + 2):      # (more periods than `_wm_short_since` looks at)
            if not _wm_has_ended(tf, k):
                break
            _wm_asked.set(f"{ticker_up}_{tf}_{k}", int(answered),
                          ttl=_WM_ENDED_ASKED_TTL if answered else _WM_ENDED_SILENT_TTL)
            k = _wm_next_key(tf, k)
    except Exception:                      # noqa: BLE001 - not remembered: a later read asks again
        pass


def _wm_short_since(ticker_up: str, tf: str, rows: list, d_last):
    """The oldest W/M period of the answer `rows` that has ENDED and whose candle lacks trading the stored daily holds of
    it, where the daily may not stand in for the candle (a session missing from it, or another price basis): the first
    answer waits for the provider's series from that period on. None: nothing is short. Looked at: the overlay's own span
    (`_WM_BACK_PERIODS` before the daily's newest period).
    ⛔⛔ (2026-12-29, the month turn) A HALF MONTH WAS SERVED AS A COMPLETED ONE. A name with a day without a trade has a
    "hole" in its daily, so neither the overlay nor the reconcile may rebuild that week or month: 14 of 22 thin names held
    December as it stood on the day somebody last asked for it. While December ran, the first answer waited for the
    provider (`_wm_cold_behind`: the closes differ). From the first trade of January on, the daily's newest period was
    January, whole, and the answer was served at once: half a December with January appended. A period BEHIND the stored
    newest one was never asked for again (2 of 16 thin names: the week before the running one).
    Lacks = another close than the daily's last one of the period, less volume, a lower high or a higher low. A daily that
    holds every session of the period, on one price basis, needs no wait: where it is further along it has replaced the
    candle on this very answer (`_wm_overlay`, `_wm_completed_only`, `_reconcile_developing_period`), and where it is not
    the candle is the fresher one. ONE WAIT per name and period: once the provider was asked (`_wm_note_asked`) what is
    stored is its word, or it has none. A key an undo restored is never asked for."""
    if not d_last or not rows or not _wm_turn_enabled():
        return None
    try:
        held = {int(r[0]): r for r in rows}
        days: dict = {}
        for r in _sqlite.get_bars_since(ticker_up, "D", _wm_period_start(tf, _wm_back_start(tf, int(d_last))) - 1) or []:
            days.setdefault(_wm_key_of(tf, int(r[0])), []).append(r)
        for k in sorted(held.keys() & days.keys()):
            h, own = held[k], days[k]
            if (h[4] == own[-1][4] and h[5] >= sum(r[5] for r in own) and h[2] >= max(r[2] for r in own)
                    and h[3] <= min(r[3] for r in own)):
                continue                   # the usual case: nothing to resample (the answer below, sooner)
            if not _wm_has_ended(tf, k) or _wm_asked.get(f"{ticker_up}_{tf}_{k}") is not None:
                continue
            daily = _fmt_sqlite_bars(own, "D", ticker_up)
            p = (_resample_weekly_iso(daily, ticker_up) if tf == "W" else _resample_monthly_iso(daily, ticker_up))[-1]
            if (_wm_period_rows_complete(tf, k, own, int(d_last))
                    and _wm_same_basis(p["o"], h[1], ticker_up, _wm_period_start(tf, k))):
                continue                   # the daily stands in for it
            a, b = _wm_held_image(h), _wm_image(p)
            if a[3] == b[3] and a[4] >= b[4] and a[1] >= b[1] and a[2] <= b[2]:
                continue
            if k not in _wm_reverted_keys(ticker_up, tf):
                return k
    except Exception:                      # noqa: BLE001 - unknown: answered as before
        pass
    return None


def _wm_cold_behind(ticker_up: str, tf: str, tail, d_last) -> bool:
    """The stored W/M tail is behind the stored daily AND the serve-time reconcile cannot make it current, because
    the daily lacks a session of the period: the answer must come from the provider first (Layer 4's bounded,
    deduped `_bounded_date_delta`, serving the store at its deadline), never stale-while-revalidate.
    Behind = the daily's tail is in a LATER period, or in the same period with another close."""
    try:
        if not d_last:
            return False
        key_d, k = _wm_key_of(tf, int(d_last)), int(tail[0])
        if k > key_d:
            return False                   # the W/M row is ahead of the daily: nothing to bring forward
        drows = _sqlite.get_bars(ticker_up, "D", _RECONCILE_DAILY_ROWS[tf])
        if not drows:
            return False
        in_p = [r for r in drows if _wm_key_of(tf, int(r[0])) == key_d]
        complete = _wm_period_rows_complete(tf, key_d, in_p, int(d_last))
        listing = None
        if not complete:
            # (review) a listing inside the period: its pre-listing sessions are not missing
            listing = _wm_listing_start(ticker_up, tf)
            if listing:
                complete = _wm_period_rows_complete(tf, key_d, in_p, int(d_last), listing)
        if not complete:
            _have = {int(r[0]) for r in in_p}
            _kick_daily_hole_repair(ticker_up, [d for d in _wm_period_sessions(tf, key_d, int(d_last), listing)
                                                if d not in _have])
        if k == key_d:
            return (not complete) and float(tail[4]) != float(drows[-1][4])
        return not (complete and key_d == _wm_next_key(tf, k))
    except Exception:                      # noqa: BLE001 — unknown: stale-while-revalidate, as before
        return False


def _wm_live_fresh(ticker_up: str, tf: str, last_ts) -> bool:
    """`_needs_fresh`'s W/M rule on a live daily: the stored tail is the period of the daily's tail and holds exactly
    what the stored daily derives."""
    if last_ts is None:
        return False
    try:
        d_last = _sqlite.get_last_ts(ticker_up, "D")
        if not _wm_live_daily(ticker_up, d_last):
            return False
        if not d_last or int(last_ts) != _wm_key_of(tf, int(d_last)):
            return False
        return _wm_derived_tail(ticker_up, tf, int(last_ts)) == []
    except Exception:                      # noqa: BLE001
        return False


#: Derived tails written behind their answers at once (`_write_tail_behind`). One that finds no slot is SKIPPED, never
#: queued: the answer carried those rows anyway, and the next read of the series asks again (as `WM_WRITE_SLOTS`).
TAIL_WRITE_SLOTS = 4
_TAIL_WRITE_SEM = _roles.LeaderOnlyBoundedSemaphore(TAIL_WRITE_SLOTS, what="derived tail write")


def _own_derived_tail(ticker_up: str, tf: str, last: int):
    """What `_local_tail_repair(ticker_up, tf, last)` would write, laid over this thread's reads (`bars_sqlite.lay_tail`)
    in the same order: the 15m from the live 5m, then the 30m / 60m from that 15m. Reads only. True = laid; False = the
    stored tail already is the derivation; None = what a reader sees after that write only the write can say (below)."""
    last15 = last if tf == _DERIVED_BASE_TF else _sqlite.get_last_ts(ticker_up, _DERIVED_BASE_TF)
    if not last15:
        return None
    as_of = _sqlite.newest_rev(ticker_up, (_LIVE_BASE_TF, _DERIVED_BASE_TF, tf))      # before a row of them is read
    laid = {}
    for step, step_last in {_DERIVED_BASE_TF: int(last15), tf: int(last)}.items():
        d = _local_derived_tail(ticker_up, step, step_last)
        rows = _sqlite.tail_as_stored(ticker_up, step, d["rows"]) if d else []
        if rows is None:
            return None                   # a bar the store refuses or moves, or held history: not a tail's write
        if rows:
            _sqlite.lay_tail(ticker_up, step, rows)
            laid[step] = {r[0] for r in rows}
    if tf != _DERIVED_BASE_TF and _DERIVED_BASE_TF in laid:
        # The write of the 15m has the derived-bar rule judge every CLOSED bucket above it that the store holds
        # (`bars_sqlite._rederive_above`). Here only the asked tail and what follows it was rebuilt, and a tail counting
        # more shares than its 15m rows was left as it is. Either one differs from what the write leaves: ask the write.
        b0 = _derived_bucket_start(tf, last)
        if _derived_bucket_start(tf, min(laid[_DERIVED_BASE_TF])) < b0:
            return None
        if b0 not in laid.get(tf, ()) and _bucket_end(tf, b0, int(tf) * 60) <= _time.time():
            built = _derive_from_stored_base(ticker_up, tf, b0)
            held = _sqlite.get_bars_since(ticker_up, tf, b0 - 1)
            if not (built and held and _same_row(built[0], held[0])):
                return None
    if laid:
        _sqlite.rows_as_of(ticker_up, tf, as_of)
    return bool(laid)


def _write_tail_behind(ticker_up: str, tf: str, last: int) -> None:
    """The write of a tail an answer already carries: a background job of the leader's that nobody waits for."""
    if _roles.is_follower():
        _roles.send_kick("derive", ticker_up, tf)
        return
    _bounded_job(f"lderive_live_{ticker_up}_{tf}", lambda: _local_tail_repair(ticker_up, tf, last), 0.0,
                 sem=_TAIL_WRITE_SEM)


def write_live_tail(ticker: str, tf: str) -> None:
    """A follower's `derive` kick, in the leader (`bars_api_roles._KICKS`)."""
    t, tf = str(ticker).upper(), str(tf)
    if tf in _LIVE_DERIVED_TFS and _live_base_proof(t) is not None:
        last = _sqlite.get_last_ts(t, tf)
        if last:
            _write_tail_behind(t, tf, int(last))


def _live_derive_on_read(ticker_up: str, tf: str) -> bool:
    """READ PATH, before the store is read: bring a live-derivable 15m/30m/60m tail up to
    the live 5m (`_local_tail_repair`, which for 30m/60m refreshes 15m first). Its own
    small deduped thread, waited on at most `_LOCAL_DERIVE_DEADLINE_SECONDS` (the write
    never runs on the request thread; a held write lock costs the read that ceiling, and
    the read then serves what the store holds). A no-op without the stream's proof.

    ⭐ (2026-12-30) A request on bars-api (`bars_sqlite.own_tails`, where the why is) waits for no write: it derives the
    tail on its own thread and reads as if it were stored, in a follower too, and the write follows behind the answer.
    True = this read holds such a tail: rows the store does not hold yet."""
    if tf not in _LIVE_DERIVED_TFS or _live_base_proof(ticker_up) is None:
        return False
    try:
        last = _sqlite.get_last_ts(ticker_up, tf)
    except Exception:                      # noqa: BLE001
        return False
    if not last:
        return False                      # nothing stored: the cold path fetches depth
    if _sqlite.own_tails_open():
        try:
            own = _own_derived_tail(ticker_up, tf, int(last))
        except Exception:                  # noqa: BLE001 - unreadable: the write's way, below, decides
            own = None
        if own:
            _write_tail_behind(ticker_up, tf, int(last))
        if own is not None:
            return own
        _sqlite.no_own_tails()
    # Steady state (between stream pushes, or a tail already rebuilt by another read):
    # the stored tail IS the derivation, which two read-only checks show on this thread
    # — no writer thread is started for a read that has nothing to write.
    try:
        l15 = last if tf == _DERIVED_BASE_TF else _sqlite.get_last_ts(ticker_up, _DERIVED_BASE_TF)
        if (l15 and _local_derived_tail(ticker_up, _DERIVED_BASE_TF, int(l15)) is None
                and (tf == _DERIVED_BASE_TF or _local_derived_tail(ticker_up, tf, int(last)) is None)):
            return False
    except Exception:                      # noqa: BLE001 — unknown: let the job decide
        pass
    _bounded_job(f"lderive_live_{ticker_up}_{tf}",
                 lambda: _local_tail_repair(ticker_up, tf, int(last)),
                 _LOCAL_DERIVE_DEADLINE_SECONDS)
    _sqlite.rows_as_of(ticker_up, tf)      # bars-api: labelled as the store is after that write, whatever came of it
    return False


def _live_derived_reached(ticker_up: str, tf: str, last_ts) -> bool:
    """The stored `tf` tail reaches the bucket of the live 5m tail (for 30m/60m: through
    a 15m tail that reaches it too) — i.e. the derivation has caught up with the base."""
    if last_ts is None:
        return False
    b5 = _sqlite.get_last_ts(ticker_up, _LIVE_BASE_TF)
    if b5 is None:
        return False
    if tf == _DERIVED_BASE_TF:
        return int(last_ts) >= _derived_bucket_start(_DERIVED_BASE_TF, int(b5))
    l15 = _sqlite.get_last_ts(ticker_up, _DERIVED_BASE_TF)
    if l15 is None or int(l15) < _derived_bucket_start(_DERIVED_BASE_TF, int(b5)):
        return False
    return int(last_ts) >= _derived_bucket_start(tf, int(l15))


def _live_derived_proof(ticker_up: str, tf: str):
    """The stream's 5m proof, carried by a 15m/30m/60m series derived up to the live 5m
    tail; None when the base is not live or the derivation has not caught up."""
    if tf not in _LIVE_DERIVED_TFS:
        return None
    proof = _live_base_proof(ticker_up)
    if proof is None:
        return None
    try:
        return proof if _live_derived_reached(ticker_up, tf, _sqlite.get_last_ts(ticker_up, tf)) else None
    except Exception:                      # noqa: BLE001
        return None


def _live_derived_fresh(ticker_up: str, tf: str, last_ts) -> bool:
    """`_needs_fresh`'s covered rule for 15m/30m/60m: fresh when the series has caught up
    with the live 5m and the 5m itself is fresh by ITS covered rule (stream proof, incl.
    the boundary grace). At a bucket boundary this is what spares the read a provider
    wait for a bucket that has not printed yet."""
    if _live_base_proof(ticker_up) is None:
        return False
    try:
        if not _live_derived_reached(ticker_up, tf, last_ts):
            return False
        b5 = _sqlite.get_last_ts(ticker_up, _LIVE_BASE_TF)
        return b5 is not None and not _needs_fresh(int(b5), _LIVE_BASE_TF, ticker_up)
    except Exception:                      # noqa: BLE001 — abstain: the normal rules run
        return False


def expected_completed_bucket(tf: str, now: float | None = None):
    """Start (unix seconds) of the latest REGULAR-session bucket that has CLOSED, or
    None when no bucket of today's session is expected (weekend, holiday, before the
    first bucket closes). The server twin of the client's
    `marketSession.expectedLatestCompletedBar(tf, now, {session:'rth'})`; one reading
    of `newest_closed_bucket` (the session clock above)."""
    return newest_closed_bucket(tf, "rth", now, today_only=True)


def expected_completed_rth_bucket(tf: str, now: float | None = None):
    """The REGULAR-session frontier: today's newest closed RTH bucket, else the previous
    session's final one — what an RTH-only chart (`session=rth`) is judged against
    (review #1051 F2). `newest_closed_bucket(tf, "rth")`."""
    return newest_closed_bucket(tf, "rth", now)


def normalize_session(session) -> str | None:
    """The `/api/bars` `session` param: 'rth' | 'eth', else None (= the pre-param
    behaviour: RTH 60m grid, tails judged against the extended frontier)."""
    s = str(session or "").strip().lower()
    if s in ("rth", "regular"):
        return "rth"
    if s in ("eth", "ext", "extended"):
        return "eth"
    return None


_VT_UNSET = object()

#: ⭐ THE TAIL JUDGEMENTS (2026-12-09), the ONE definition: every `tail_status` an intraday answer carries
#: (`intraday_tail_status`, then the router's downgrade, routers/bars.py `_apply_tail_status`), and the ones that say the
#: served tail is PROVEN through the frontier it was judged against:
#:   current    AT the frontier, or ONE bucket short with `verified_through` reaching that bucket's end (any other
#:              one-short tail, and a pending one, the router answers `unverified`);
#:   verified   further behind, the provider asked after the frontier closed and had nothing newer.
#: The client reads THESE lines (app marketSession `tailStatusProven`; its rail, marketSession.tailStatus.test.js).
TAIL_STATUS_UNPROVEN = "unverified"
TAIL_STATUSES_PROVEN = ("current", "verified")
TAIL_STATUSES = TAIL_STATUSES_PROVEN + (TAIL_STATUS_UNPROVEN,)


def intraday_tail_status(ticker: str, tf: str, tail_ts, now: float | None = None,
                         session: str | None = None, verified_through=_VT_UNSET) -> dict:
    """Machine-readable currentness for an intraday response.

    Returns {"tail_status": "current" | "verified" | "unverified",
             "verified_through": <unix seconds> | None}
      current    — the served tail is within one bucket of the RTH frontier (or, with no
                   frontier today, it carries the last session through its close).
      verified   — outside that tolerance, but the provider was asked AFTER the expected
                   bucket closed and had nothing newer (`verified_through` says when).
      unverified — outside the tolerance and nobody has proven there is nothing newer:
                   the repair was shed, failed, or is still running. NOT current."""
    # `verified_through` given = judge THAT proof (the bar contract passes the one it
    # attached to the payload, read before the payload's rows — never a newer one).
    vt = tail_verified_through(ticker, tf) if verified_through is _VT_UNSET else verified_through
    out = {"tail_status": TAIL_STATUS_UNPROVEN, "verified_through": vt}
    try:
        tail = int(tail_ts) if tail_ts is not None else None
    except (TypeError, ValueError):
        tail = None
    step = int(tf) * 60 if tf in ("1", "5", "15", "30") else 3600
    # ⭐ EXTENDED FRONTIER FIRST (2026-11-11): the served series carries 04:00-20:00
    # ET, so its tail is judged against the latest closed EXTENDED bucket — during
    # RTH that is the same bucket as before; pre-market, post-market and after 20:00
    # it is the bucket the RTH-only rule could not see (a 16:53 tail at 20:22 was
    # `current`). Same one-bucket tolerance; beyond it only provider proof counts.
    # ⭐ THE CHART'S OWN SESSION (2026-11-10, review #1051 F2): an RTH-only chart
    # (`session=rth`) never shows post/pre-market, so its tail is judged against the
    # REGULAR frontier — a thin name with no after-hours prints is current at its
    # close, not `unverified` + fast polls all evening. Absent/eth = extended frontier.
    ext_frontier = newest_closed_bucket(
        tf, "rth" if normalize_session(session) == "rth" else "eth", now)
    if ext_frontier is not None:
        if tail is not None and tail_within_one_bucket(tf, tail, ext_frontier):
            out["tail_status"] = "current"
            # ⭐ ONE BUCKET SHORT IS A CLAIM ABOUT A BUCKET NOBODY SAW (2026-11-25). The tolerance
            # exists for a name that printed nothing in the newest closed bucket, but a tail one
            # bucket short reads the same when the store simply has not landed that bucket yet
            # (live market-open test: the REST store trailed the stream by 7-42 s, the client
            # painted 1m charts one closed bar short). Flagged here, beside the frontier it was
            # judged against; the router (`_apply_tail_status`) answers it `unverified` unless a
            # proof reaches the end of that bucket. `tail_status` itself is unchanged for every
            # other reader (`_needs_fresh`, the derived-local repair).
            if tail < int(ext_frontier) and not (
                    vt is not None and vt >= _bucket_end(tf, ext_frontier, step)):
                out["tolerance_unproven"] = True
        elif vt is not None and tail is not None and vt >= _bucket_end(tf, ext_frontier, step):
            out["tail_status"] = "verified"
        return out
    # The extended frontier exists for every intraday tf at every instant (it falls
    # back to the previous session's final bucket), so the old RTH-frontier and
    # "no bucket of today is expected" branches are unreachable and were removed
    # (review #1051 F4). Reaching here means the clock or calendar was unreadable:
    # abstain as `unverified` — never claim currentness we could not compute.
    return out


_RTH_OPEN_MINUTES_SERVER = 9 * 60 + 30


def _bucket_end(tf: str, start: int, step: int) -> int:
    """End instant of the bucket starting at `start`. ⚠️ On 1h the grid is not
    uniform (TradingView: the 09:00 pre-market stub and the 15:30 half bar are
    THIRTY minutes), so `start + 3600` would demand a provider check that cannot
    happen until the NEXT bucket has closed. Read off the shared bucket helper."""
    if tf == "60":
        try:
            from api.services.bar_rollup import tv_bucket_bounds
            session = _GRID_TO_SESSION.get(SIXTY_MIN_GRID, "rth")
            return tv_bucket_bounds(int(start) * 1000, "60", session)[1] // 1000
        except Exception:                  # noqa: BLE001
            pass
    return int(start) + step


# One heal attempt per truncated tail per cooldown. ⛔ WITHOUT THIS THE PREDICATE
# ABOVE IS A SATURATION BUG: a genuinely thin symbol that simply stopped trading at
# 13:20 is indistinguishable from a truncated fetch, so it would report "needs
# fresh" on every prewarm cycle forever and re-fire a delta that returns nothing.
# That is the Memorial-Day-2026 pattern the off-market shortcut was written to stop
# (14k+ refresh calls per cycle against the shared Massive key). Keyed on the tail
# INSTANT, so a tail that actually advances is a new key and heals immediately,
# while one the provider cannot extend is asked again at most once per window.
_COMPLETENESS_COOLDOWN = int(
    _os.environ.get("BARS_COMPLETENESS_COOLDOWN_SECONDS", str(6 * 3600)))
_COMPLETENESS_MAX_KEYS = 20000
_completeness_attempt: dict[str, float] = {}
_completeness_lock = _threading.Lock()


def _completeness_heal_allowed(ticker: str, tf: str, last_ts: int) -> bool:
    """True at most once per (ticker, tf, tail instant) per cooldown."""
    key = f"{ticker}_{tf}_{int(last_ts)}"
    now = _time.time()
    with _completeness_lock:
        prev = _completeness_attempt.get(key)
        if prev is not None and (now - prev) < _COMPLETENESS_COOLDOWN:
            return False
        if len(_completeness_attempt) >= _COMPLETENESS_MAX_KEYS:
            _completeness_attempt.clear()   # bounded; a cleared window costs one retry
        _completeness_attempt[key] = now
    return True


_EXT_COMPLETENESS_COOLDOWN = float(
    _os.environ.get("BARS_EXT_COMPLETENESS_COOLDOWN_SECONDS", "120"))
_ext_completeness_attempt: dict[str, float] = {}


def _ext_completeness_heal_allowed(ticker: str, tf: str, last_ts: int) -> bool:
    """At most once per (ticker, tf, tail instant) per `_EXT_COMPLETENESS_COOLDOWN`."""
    key = f"{ticker}_{tf}_{int(last_ts)}"
    now = _time.time()
    with _completeness_lock:
        prev = _ext_completeness_attempt.get(key)
        if prev is not None and (now - prev) < _EXT_COMPLETENESS_COOLDOWN:
            return False
        if len(_ext_completeness_attempt) >= _COMPLETENESS_MAX_KEYS:
            _ext_completeness_attempt.clear()
        _ext_completeness_attempt[key] = now
    return True


#: (ticker, tf) -> [when its tail was asked for, how many of those asks still run] (`_heal_intraday_tail`).
_tail_asks: dict[tuple, list] = {}


def _last_session_unasked(ticker: str, tf: str, last_ts: int) -> bool:
    """`_needs_fresh` off-hours, for a copy without the whole last session: has the provider still to be asked?
    No, once it was asked after that session ended: the tail is `verified`, the name did not trade.
    No, for `_EXT_COMPLETENESS_COOLDOWN` seconds after an ask that proved nothing (the provider failed).
    ⭐ The pause is never for those who come WHILE the ask runs: they go on, and wait for that very ask (`_inflight`) instead of
    being handed the old copy. One that outlives a request's wait is joined by nobody, and not repeated either."""
    if intraday_tail_status(ticker, tf, last_ts)["tail_status"] != TAIL_STATUS_UNPROVEN:
        return False
    asked, running = _tail_asks.get((ticker.upper(), tf)) or (None, 0)
    since = None if asked is None else _time.time() - asked
    if since is None or since >= _EXT_COMPLETENESS_COOLDOWN:
        return True
    return running > 0 and since < min(_REQUEST_DEADLINE_SECONDS, _budget_cap())


#: Seconds after a 5m boundary during which the live stream's proof may trail the new
#: frontier by its final minute without a request-path provider heal (#1051 note).
_LIVE_PROOF_BOUNDARY_GRACE_S = 60
#: The same grace for a covered 1m series, whose bucket IS the minute: every minute
#: boundary the proof trails by that minute for the AM delivery + flush (~2-8 s). A
#: minute's grace would excuse a stalled feed for the whole minute; half of it does not.
_LIVE_PROOF_BOUNDARY_GRACE_1M_S = 30


def _live_proof_in_boundary_grace(ticker: str, tf: str, now: float | None = None) -> bool:
    """True when a covered 5m series' stream proof trails the newest closed bucket ONLY
    by that bucket's final minute, and that minute closed less than
    `_LIVE_PROOF_BOUNDARY_GRACE_S` ago.

    ⭐ WHY THIS IS SAFE. `proven_through_s` is the end of the newest minute the alive
    stream has delivered for the WHOLE market. Its minute aggregates land 2-5 s after
    the minute closes, so for those seconds after every 5m boundary the proof reads one
    minute short of the new bucket's end and a thin covered name fell through to a
    provider heal on the request path — hundreds of them at once, every 5 minutes.
    In that window everything up to the final minute IS proven, and the final minute is
    the one the stream is delivering right now (the provider, asked at the same instant,
    has no newer data for it). After the grace, a proof that still trails means the
    stream really is lagging, and the fall-through repairs as before. This only skips
    the heal: the wire still reports `unverified` (no currentness is claimed), so the
    client's catch-up poll re-asks and reads the minute the stream has by then written.

    tf="1" (a 1m-covered series): the bucket is the minute, so the proof may trail the
    newest closed minute by that minute, for `_LIVE_PROOF_BOUNDARY_GRACE_1M_S`."""
    if tf not in ("1", "5"):
        return False
    try:
        from api.services import bars_live_store as _bls
        proven = _bls.proven_through_s(ticker, tf)
        if proven is None:
            return False
        now_ts = float(now if now is not None else _time.time())
        frontier = expected_completed_ext_bucket(tf, now_ts)
        if frontier is None:
            return False
        step, grace = ((60, _LIVE_PROOF_BOUNDARY_GRACE_1M_S) if tf == "1"
                       else (300, _LIVE_PROOF_BOUNDARY_GRACE_S))
        end = int(frontier) + step
        return proven >= end - 60 and now_ts < end + grace
    except Exception:                      # noqa: BLE001 — abstain: the normal rules run
        return False


def _needs_fresh(last_ts: int | None, tf: str, ticker: str | None = None) -> bool:
    """True if SQLite data is stale enough to warrant a delta fetch.

    `ticker` is OPTIONAL and enables the off-market session-completeness
    escalation below. Callers that omit it keep byte-identical behaviour, so the
    freshness alerting and any other reader is untouched by this change.
    """
    if last_ts is None:
        return True
    # A series the universe live feed keeps current (bars_live_store, bars-api only,
    # BARS_LIVE_COVERAGE_ENABLED) is fresh by construction: the stream or the
    # whole-market snapshot has already written its newest bar. False everywhere the
    # flag is off or the feed is not alive, so this is a no-op until armed. tf=1 is the
    # same rule for a ticker the stream covers on demand (BARS_LIVE_1M_ENABLED).
    if ticker and tf in ("1", "5", "D"):
        try:
            from api.services import bars_live_store as _bls
            if _bls.covered(ticker, tf):
                # ⛔ 1m/5m: "covered" is not proof by itself (review #1051 F1). Fresh only
                # while the stream's proof makes the tail current/verified; otherwise
                # fall through so the normal rules (incl. the extended re-ask, which
                # marks verified) can repair it — e.g. a new epoch with no minute yet.
                # ⛔ ONE BUCKET SHORT WITH NO PROOF IS NOT PROVEN HERE EITHER (2026-12-12). The tolerance reads such a
                # tail `current` + `tolerance_unproven`, which the router answers `unverified`; taken as fresh here it
                # stopped the very re-ask that could prove it. Measured on production Saturday 2026-12-12: the web
                # pod's socket reconnected at 02:31 ET (a new epoch: no minute, so no stream proof), and AEHR 5m
                # (Friday tail 19:50, the 19:55 final bucket did not print) read `unverified` with no provider ask, on
                # every member request, all weekend. During a session the boundary grace below still spares the
                # thin names the request-path heal at every roll; only a proof the stream cannot give falls through.
                if tf == "D":
                    return False
                _st = intraday_tail_status(ticker, tf, last_ts)
                if _st["tail_status"] in TAIL_STATUSES_PROVEN and not _st.get("tolerance_unproven"):
                    return False
                if _live_proof_in_boundary_grace(ticker, tf):
                    return False
        except Exception:
            pass
    # 15m/30m/60m rebuilt from the live 5m (see `_live_derive_on_read`): fresh exactly
    # when the 5m they are built from is, once the derivation has caught up with it.
    if ticker and tf in _LIVE_DERIVED_TFS and _live_derived_fresh(ticker.upper(), tf, last_ts):
        return False
    # W/M on a live daily (see `_wm_overlay`): fresh when the stored tail is the daily tail's period and holds
    # exactly what the stored daily derives.
    if ticker and tf in ("W", "M") and _wm_live_fresh(ticker.upper(), tf, last_ts):
        return False
    if tf == "W":
        # ⛔⛔ A WEEKLY BAR IS KEYED BY ITS WEEK'S FRIDAY, WHICH IS AHEAD OF THE LATEST SESSION
        # FROM MONDAY TO THURSDAY. The D/W/M rule below (`last_ts <= latest session`) therefore
        # read the developing week's bar as FRESH all week and never refreshed it: it froze at
        # whatever was stored first. Measured 2026-09-25 (Friday night) on production: AMD's
        # week bar closed 615.52 with a high of 616.69 while its daily bars closed 630.63 and
        # peaked at 639.00; MSFT/TSLA/AAPL likewise held one early-week session. Compare against
        # the KEY of the latest session's week instead, which is the daily rule said correctly:
        # refresh if the stored bar is from an earlier period OR it IS the current one.
        return last_ts <= _week_key_yyyymmdd(_last_weekday_yyyymmdd())
    if tf in ("D", "W", "M"):
        # Refresh if cached bar is from before today's session, OR if it IS
        # today's bar (which keeps evolving — open is fixed at 9:30 ET but
        # high/low/close drift throughout the session and into extended
        # hours). Strict `<` would freeze today's daily/weekly/monthly bar
        # at whatever values were first cached (typically just-after-open
        # values when the first request hit). Combined with the in-memory
        # cache's 5-minute TTL, this triggers at most one fetch per 5min
        # per ticker per tf — fine for Polygon rate limits, and ensures
        # today's evolving close updates instead of freezing.
        return last_ts <= _last_weekday_yyyymmdd()

    threshold = _INTRADAY_FRESHNESS_THRESHOLDS.get(tf, 300)
    age = _time.time() - last_ts

    # A new bar bucket has begun since last_ts (the clock rolled into a new bar
    # interval), so the stored newest bar is the PREVIOUS bucket and the current
    # in-progress bucket is absent. Force a fetch so the first paint carries the
    # current PARTIAL bar (its true open + the range elapsed so far) instead of
    # letting the frontend seed a flat bar at the current price ("current hour
    # candle starts flat"). Uses the exact bucketing the resample/WS-rollup use
    # (tf=60 anchors at the 9:30 ET session open, not the clock hour).
    new_bucket = False
    try:
        from api.services.bar_rollup import bucket_start
        new_bucket = last_ts < (bucket_start(int(_time.time() * 1000), tf) // 1000)
    except Exception:
        new_bucket = False

    if _is_market_open():
        return age > threshold or new_bucket

    # Off-market refinements (the bug being fixed here):
    # The prior code returned `age > 30h` for ALL off-market times, which
    # meant a chart opened at 17:00 ET on a trading day where the cache
    # only had data through 12:00 ET would NOT trigger a top-up — the 5h
    # diff is well under 30h, so the user saw a chart pinned at noon even
    # though Polygon had the full RTH session available. New rule:
    #
    # - Weekday extended-hours window (4 AM – 8 PM ET): use the standard
    #   tf threshold so post-market and pre-market top-ups happen normally.
    #   Polygon delivers RTH-close prints + after-hours moves + early-bird
    #   pre-market in that window; we should pick them up.
    # - Overnight (8 PM – 4 AM ET) and weekends: nothing new arrives, so
    #   the conservative 30h "is the data ancient?" gate still applies.
    try:
        et = _ZI("America/New_York")
        now_dt = datetime.now(et)
        hour_min = now_dt.hour * 60 + now_dt.minute
        # 4:00 AM ET (240) through 8:00 PM ET (1200) on a TRADING weekday
        # is the window where extended-hours and RTH coexist. NYSE holidays
        # produce no bars at any hour, so the aggressive 'needs fresh'
        # threshold must NOT apply — otherwise prewarmer + on-demand both
        # refetch empty all day and saturate the shared Massive API key
        # (the Memorial-Day-2026 incident).
        is_holiday = _is_nyse_holiday(int(now_dt.strftime("%Y%m%d")))
        in_extended_today = (
            now_dt.weekday() < 5 and not is_holiday and 240 <= hour_min < 1200
        )
    except Exception:
        # If zoneinfo fails for any reason, fall back to the old conservative
        # behavior — better to under-fetch than over-fetch on an edge case.
        in_extended_today = False

    if in_extended_today:
        return age > threshold or new_bucket
    # Off-market (overnight/weekend/holiday). The original 30h gate was a
    # blunt "is the data ancient?" guard, but on weekends and especially
    # 3-day holiday weekends it false-positives: Friday-close data is ~64h
    # old by Sunday and ~88h by Tuesday-after-Memorial-Day, both > 30h, so
    # the prewarmer would fire 14k+ refresh calls per cycle that return
    # nothing — contending for the shared Massive API key against any
    # cold user fetch happening at the same time (the 12s AEHR symptom).
    # Cold-stale is the authoritative "are we missing a trading session?"
    # predicate, and it's already holiday-aware. Reuse it: if the cache
    # covers the most-recent trading session, the entry is fresh enough
    # off-market regardless of wall-clock age. If a session IS missing,
    # the 30h gate still kicks in to make sure we don't sit on truly
    # ancient data.
    if tf in ("1", "5", "15", "30", "60") and not _is_cold_stale_intraday(tf, last_ts):
        # The date matches the latest session — but a date is not a session. A tail
        # that stops before its own close is TRUNCATED, and off-market nothing else
        # will ever notice (see `session_complete`). Escalate once per
        # truncated tail per cooldown, and only when the caller named the symbol.
        if (ticker
                and _os.environ.get("BARS_SESSION_COMPLETENESS", "1") == "1"
                and not session_complete(tf, last_ts, "rth")
                and _completeness_heal_allowed(ticker, tf, last_ts)):
            return True
        # ⭐ EXTENDED completeness (2026-11-11): a tail that reaches the 16:00 close but
        # not the 20:00 extended close is missing the post-market the series carries
        # (AAPL 1m at 20:22 ET ended 16:53). Re-ask for it — but only for a member's
        # INTERACTIVE request (never the prewarm/crawler universe sweep: thousands of
        # names print nothing after 16:00 and would each cost a provider call), only
        # while nobody has verified the session through its extended close, and at
        # most once per tail instant per `_EXT_COMPLETENESS_COOLDOWN` (short, so a
        # failed attempt is retried on the client's catch-up poll, not hours later).
        if (ticker and _request_is_interactive()
                and not session_complete(tf, last_ts, "eth")
                and not session_verified(ticker, tf, last_ts, "eth")
                and _ext_completeness_heal_allowed(ticker, tf, last_ts)):
            return True
        return False
    # ⛔ THE WHOLE LAST SESSION IS MISSING, and the 30 h gate calls that fresh while the last candle is younger than 30 h: from
    # 20:00 ET until at most 02:00 ET a chart's FIRST answer could end the evening before (2026-12-31, 21:15 ET: 5 of 30 thin
    # names). By day, and from 04:00 ET on, such a copy is repaired before the answer. So it is here for a page's ask, opened or
    # prepared ahead (`_budget_active`: an HTTP request), once per name (`_last_session_unasked`). In-process sweeps keep the gate.
    if (ticker and _budget_active() and _os.environ.get("BARS_SESSION_COMPLETENESS", "1") == "1"
            and _last_session_unasked(ticker, tf, last_ts)):
        return True
    return age > 30 * 3600


# ── Deep-history request handling ────────────────────────────────────────────
# The frontend paints a shallow window first (FIRST_PAINT_BARS = 600) for an
# instant chart, then — when the user pans toward the oldest loaded bar —
# re-requests the full depth (fullBarsFor, thousands of bars). We treat any
# request above this threshold as a "give me everything available" backfill:
#   • D/W/M → pull the yfinance pre-2003 IPO tail (Massive/Polygon's daily floor
#     is 2003-09-10), merged under Massive's recent history (deep=True path).
#   • intraday → the per-TF lookback ceiling already widens with max_bars.
# 600 first-paint < 1200 < any backfill target, so this cleanly separates the
# two request classes.
_DEEP_REQUEST_THRESHOLD = 1200


def _is_deep_request(bars: int) -> bool:
    return bars >= _DEEP_REQUEST_THRESHOLD


# ~252 sessions in a 365-day year — the conversion from "calendar days back to
# my floor date" to "daily bars I must ask for". Sized here, ONCE, because two
# callers need the same answer and a restated constant is how the two drift.
_SESSIONS_PER_CALENDAR_DAY = 252 / 365
# Holidays, a stale last bar over a long weekend, and the fact that a fetch
# returns the most recent N — a floor date must land comfortably INSIDE the
# window, not on its edge.
_DEPTH_MARGIN_BARS = 20


def daily_bars_needed_since(lo_iso: str, *, today=None) -> int:
    """Daily-bar count that reaches back to `lo_iso`, always UNDER the deep
    threshold.

    A caller that wants "this year's bars" was asking for 5000 — ~20 years — to
    keep ~160 of them. 5000 is above `_DEEP_REQUEST_THRESHOLD`, so it took the
    synchronous full-history backfill path: measured 4-31s per symbol against
    production (and one HTTP 502), versus 0.4-1.0s for the same symbols under
    the threshold. Callers that only need a recent window must size the ask to
    the window.

    Clamped below the threshold on purpose: a far-past floor is answered with
    the deepest NON-deep window rather than silently re-entering that path. A
    caller that genuinely wants full history should say so by passing a large
    count to `_get_bars_inner` directly.
    """
    from datetime import date as _date
    today = today or _date.today()
    try:
        y, m, d = (int(p) for p in str(lo_iso)[:10].split("-"))
        lo = _date(y, m, d)
    except Exception:
        # Unparseable floor → a full calendar year, the common intent.
        lo = _date(today.year, 1, 1)
    elapsed = max((today - lo).days, 0)
    need = int(elapsed * _SESSIONS_PER_CALENDAR_DAY) + _DEPTH_MARGIN_BARS
    return max(30, min(need, _DEEP_REQUEST_THRESHOLD - 1))


def _mark_history_complete(ticker: str, tf: str, bars: int | None = None) -> None:
    """Record that a full-history (deep) fetch has populated SQLite for this
    (ticker, tf). Without this, a deep backfill whose requested count exceeds
    the stock's actual available bar count (e.g. asking 20000 daily bars for a
    name with only 6800 to its IPO) would fail the ``len >= bars*0.9`` cache
    gate on EVERY poll and re-trigger a full yfinance/Massive fetch forever.
    The marker says "this is all there is — serve it, only delta from here."
    6h TTL so a long-open chart refreshes the full pull at most once per 6h.

    ⛔ NEVER ON A FALLBACK INTRADAY ANSWER. yfinance serves 7 days of 1m and FMP a
    shallow RTH-only window; marking either "complete" told the cache gate "this is
    all there is" and locked the truncated depth in for 6h, so the deep Massive pull
    never re-ran even after Massive recovered.

    ⛔⛔ THE MARKER RECORDS HOW DEEP THE FETCH WAS (2026-11-11). It used to be a bare
    True: the chart's 3000-bar off-critical-path deep pull (≈75 days of 15m) marked the
    key "complete", and for the next 6 h every scroll-back ask (`bars=30000`, ≈2 years)
    was answered from SQLite as if 75 days were the whole history — no fetch ever ran.
    The value is now the deepest `bars` a successful full fetch was asked for, and
    `_history_complete(ticker, tf, bars)` only vouches for requests at or under it."""
    if tf in ("1", "5", "15", "30", "60") and _last_intraday_fetch_was_fallback():
        import logging as _log_hc
        _log_hc.getLogger(__name__).info(
            "[bars] %s tf=%s: fallback (%s) answer NOT marked history-complete",
            ticker, tf, last_intraday_source())
        return
    try:
        key = f"histfull_{ticker}_{tf}"
        depth = int(bars) if bars else _HISTFULL_ANY
        prev = cache.get(key)
        if isinstance(prev, int) and not isinstance(prev, bool) and prev > depth:
            depth = prev
        cache.set(key, depth, ttl=21600)
    except Exception:
        return
    # ⭐ (2026-12-01) AND IN bars.db, so a restart and every other process of the pod see it (histfull_marker: 14
    # bars-api processes each re-ran the full deep vendor fetch after every deploy).
    try:
        from api.services import histfull_marker as _hfm
        _hfm.record(ticker, tf, depth)
    except Exception:
        pass


# A marker set without a depth (a legacy caller) vouches for any request size.
_HISTFULL_ANY = 1 << 30


#: 15m bars per extended-hours 60m bucket (the ETH 60m is derived on read from 15m: routers/bars `_serve_eth_hourly`)
ETH_SRC_PER_HOUR = 4
#: ⛔ DEEP CAP (#1061 review F2): an ETH 60m read takes no more 15m rows than the 15m chart's own deep target
#: (`fullBarsFor('15')` = 30000), so the deep read shares the 15m deep cache entry instead of adding a 4x-larger one.
ETH_SRC_MAX = 30000


def eth_src_count(bars: int) -> int:
    """15m rows to read for `bars` ETH hours, and the depth `series_from` is asked of the stored 15m series for them. THE
    ONE RULE (moved here 2026-12-13 from routers/bars `_eth_src_count`, which calls it): the /api/bars ETH 60m answer
    states its `series_from` through it, and the extended-hours device packs' 60m (ffseed_eth) the same.
    ⛔ A first paint (under the deep threshold) stays under it on the 15m side too, so a 60m first paint can never take the
    heavy synchronous deep branch it would not have taken as tf=60."""
    n = max(1, int(bars)) * ETH_SRC_PER_HOUR
    thr = _DEEP_REQUEST_THRESHOLD
    if int(bars) < thr:
        n = min(n, thr - 1)
    return min(n, ETH_SRC_MAX)


def series_from(ticker: str, src: str, asked: int) -> int | None:
    """⭐ THE ONE AUTHORITY FOR `series_from` (2026-12-09; the stamp of review of #4378, moved here from routers/bars.py
    `_stamp_series_from` so the device packs state the SAME fact through the SAME code, never a second computation): the
    oldest row the server holds or would fetch for the STORED series `src` (bar_contract.source_series), for an ask
    `asked` rows deep. Stated only where a full fetch at least that deep is recorded (`_history_complete`, the cache
    gate's own marker) AND the store still starts at the first row that fetch recorded (histfull_marker.recorded_first:
    an admin wipe elsewhere and a shallow refill never read as the whole series). None = no claim. Never raises.
    (2026-12-30) OR, asked first, where the vendor answered that it holds no bar before the store's first row and the
    store still starts there (`first_row_proof`, off unless BARS_FIRST_ROW_PROOF=1; never in a seed build). Of a reused
    symbol that is its current company's first row, where the marker's is the earlier company's."""
    try:
        tk = str(ticker).upper()
        if _frozen_state() is None:
            from api.services import first_row_proof
            proved = first_row_proof.proved_first(tk, src)
            if proved is not None:
                return proved
        if not _history_complete(tk, src, int(asked)):
            return None
        from api.services import bars_sqlite as _bs
        from api.services import histfull_marker as _hfm
        first = _bs.get_first_ts(tk, src)
        if first is not None and _hfm.recorded_first(tk, src) == int(first):
            # (2026-12-22) the proof is on the store's first row AS STORED; the key STATED is the first row the door
            # serves (the lake's series start where it stitches a predecessor): `bars_series_start`
            from api.services import bars_series_start as _start
            served = _start.stated_first(tk, src, _bs.get_first_served_ts(tk, src))
            return int(served) if served is not None else None
    except Exception:  # noqa: BLE001 - no claim
        return None
    return None


def _frozen_state():
    """The state a nightly seed build reads with (`bars_sanitize.frozen`), or None: every other caller."""
    from api.services import bars_sanitize
    return bars_sanitize.frozen.get()


def _history_complete(ticker: str, tf: str, bars: int | None = None) -> bool:
    """True when a full fetch at least `bars` deep is recorded (any depth when `bars`
    is None — the daily seasonality caller)."""
    held = _frozen_state()
    if held is not None:                   # (a seed build) the persisted marker alone, as it stood when the build began
        try:
            from api.services import histfull_marker as _hfm
            h = _hfm.held(ticker, tf, now=held["at"])
            return h is not None and (bars is None or int(h[0]) >= int(bars))
        except Exception:                  # noqa: BLE001 - no claim
            return False
    try:
        v = cache.get(f"histfull_{ticker}_{tf}")
    except Exception:
        return False
    if v is None:
        # (2026-12-01) not in this process' memory: the persisted marker (histfull_marker), adopted for its time left
        try:
            from api.services import histfull_marker as _hfm
            h = _hfm.held(ticker, tf)
            if h is not None:
                v = h[0]
                cache.set(f"histfull_{ticker}_{tf}", v, ttl=max(1, int(h[1])))
        except Exception:
            v = None
    if v is True:                          # pre-depth marker still in a live cache
        return bars is None
    if not isinstance(v, int) or isinstance(v, bool):
        return False
    return bars is None or v >= int(bars)


def _expected_latest_session_yyyymmdd(now=None) -> int:
    """ET date (YYYYMMDD int) of the most recent trading session that
    should have intraday bars available.

    Weekends roll to Friday; weekday pre-open (before ~09:35 ET) rolls to
    the prior trading day; NYSE-closed holidays also roll back (added
    2026-05-25 after Memorial-Day saturation: previously ALL intraday
    cache entries fired cold-stale on holidays because the prior weekday's
    cache looked "older than today's expected session," sending every chart
    open down the synchronous Massive-fetch path while the prewarmer
    hammered the same empty-result loop).

    False positives still cost only ~1s of latency once; false negatives
    are the universe-freeze bug, so we keep biasing toward fetching for
    everything OTHER than the well-known holiday set.
    """
    et = _ZI("America/New_York")
    now = now or datetime.now(et)
    wd = now.weekday()  # 0=Mon … 5=Sat, 6=Sun
    if wd == 5:
        d = now - timedelta(days=1)
    elif wd == 6:
        d = now - timedelta(days=2)
    else:
        if now.hour * 100 + now.minute < 935:
            d = now - timedelta(days=1)
            if d.weekday() == 5:
                d -= timedelta(days=1)
            elif d.weekday() == 6:
                d -= timedelta(days=2)
        else:
            d = now
    # Walk back past any NYSE holiday (and any weekend the holiday rolls
    # onto) so a closed Monday correctly resolves to Friday's session, not
    # to itself. 14-day cap is a safety belt — NYSE never has a 2-week run.
    for _ in range(14):
        ymd = int(d.strftime("%Y%m%d"))
        if d.weekday() < 5 and not _is_nyse_holiday(ymd):
            return ymd
        d -= timedelta(days=1)
    return int(d.strftime("%Y%m%d"))


def _is_cold_stale_intraday(tf: str, last_ts: int | None, now=None) -> bool:
    """True when the newest cached intraday bar predates the most recent
    session that should have data — i.e. the cache is missing >=1 whole
    trading session, not merely a same-session top-up.

    Cold-stale entries MUST be fetched synchronously so the FIRST chart
    paint is correct, instead of being served stale-while-revalidate (the
    root cause of the universe-wide May-8 freeze: charts fetch once per
    mount, so they never picked up the background heal). Same-session
    staleness still uses the fast SWR path — that's a legit "serve
    instantly, top up the developing bar in the background" case.
    """
    if tf not in ("1", "5", "15", "30", "60") or last_ts is None:
        return False
    try:
        et = _ZI("America/New_York")
        last_date = int(datetime.fromtimestamp(last_ts, et).strftime("%Y%m%d"))
    except Exception:
        return False
    return last_date < _expected_latest_session_yyyymmdd(now)


def _is_cold_stale_daily(tf: str, last_ts: int | None, now=None) -> bool:
    """Daily twin of `_is_cold_stale_intraday`: True when the newest stored
    DAILY bar predates the most recent session that should have data — i.e.
    the cache is missing >=1 whole completed trading session.

    Cold-stale daily entries MUST be fetched SYNCHRONOUSLY so the FIRST chart
    paint already carries today's bar, instead of being served stale-while-
    revalidate. SWR pins the prior-session bar on the first mount (charts
    fetch once per mount), and the live-price overlay then fuses today's
    price onto that frozen bar — the "Frankenstein last candle" /
    "daily not recognizing today" symptom (reproduced 2026-06-15: PAYO
    daily stuck on Fri 6/12 with the 7.03 live price painted onto it while
    the real 6/15 session was already complete). Massive's daily AGGREGATE
    endpoint lags the long tail by several sessions, so without a synchronous
    path the user keeps seeing yesterday until the background heal lands.

    Daily `last_ts` is a YYYYMMDD int (NOT unix seconds like intraday — see
    `_needs_fresh`/`_last_weekday_yyyymmdd`), so this is a direct date compare
    against the holiday/weekend/pre-open-aware expected session.

    Scoped to tf == "D" only. Weekly/monthly bars key on a representative
    period date that legitimately trails today WITHIN the current period, so
    the same `<` compare would false-positive on every mid-week / mid-month
    load; W/M evolve slowly and keep the fast SWR path (their yfinance
    tail-fill still heals in the background via `_delta_weekly`/`_delta_monthly`).
    """
    if tf != "D" or last_ts is None:
        return False
    try:
        return int(last_ts) < _expected_latest_session_yyyymmdd(now)
    except (TypeError, ValueError):
        return False


def _is_cold_stale_weekly(tf: str, last_ts, now=None) -> bool:
    """Weekly twin of `_is_cold_stale_daily`: True when the newest stored WEEKLY bar is
    from an EARLIER week than the one the latest expected session belongs to — i.e. the
    whole current week is missing, not merely its week-to-date values.

    ⛔ MEASURED 2026-09-28 (Monday 11:37 ET): AVGO/AAPL/NVDA/MSFT `tf=W` served LAST
    week's bar (key 2026-09-25) via stale-while-revalidate as the newest weekly candle.
    UCT's weekly contract is a forming week-to-date candle (`_delta_weekly`: "the
    in-progress weekly bar keeps updating"; `_needs_fresh`'s W rule, 2026-09-25), and
    SWR pins the first mount's answer — the same "fetch once per mount" trap the daily
    rule exists for. Weekly keys are the ISO week's FRIDAY, so compare week KEYS; before
    Monday's first session is expected (weekend, pre-09:35) the latest session is still
    last week and this is False."""
    if tf != "W" or last_ts is None:
        return False
    try:
        return int(last_ts) < _week_key_yyyymmdd(_expected_latest_session_yyyymmdd(now))
    except (TypeError, ValueError):
        return False


def _last_closed_session_yyyymmdd(now=None) -> int:
    """ET date (YYYYMMDD int) of the most recent CLOSED daily session: today only
    once today's regular session has closed (>= 16:00 ET on a trading weekday),
    else the prior trading day. Weekend/holiday aware. Mirrors the CLIENT's
    marketSession close-threshold, so origin and chart agree on 'is a daily ending
    here missing only today's still-forming bar?' (vs an earlier closed session)."""
    et = _ZI("America/New_York")
    now = now or datetime.now(et)
    wd = now.weekday()
    if wd == 5:
        d = now - timedelta(days=1)
    elif wd == 6:
        d = now - timedelta(days=2)
    else:
        if now.hour * 100 + now.minute < 1600:   # before 4pm ET → today's session not closed yet
            d = now - timedelta(days=1)
            if d.weekday() == 5:
                d -= timedelta(days=1)
            elif d.weekday() == 6:
                d -= timedelta(days=2)
        else:
            d = now
    for _ in range(14):
        ymd = int(d.strftime("%Y%m%d"))
        if d.weekday() < 5 and not _is_nyse_holiday(ymd):
            return ymd
        d -= timedelta(days=1)
    return int(d.strftime("%Y%m%d"))


def _daily_deblockable(tf, last_ts) -> bool:
    """PHASE 1 (flag: BARS_DAILY_ASYNC_HEAL): a cold-stale DAILY is safe to serve
    stale-then-heal (non-blocking) — instead of a synchronous provider fetch — ONLY
    when it already carries the last CLOSED session and is 'stale' merely because
    today's still-forming bar is absent. The client paints that instantly (2026-08-18
    close-threshold gate + Writer-E new-session guard), the live feed adds today's
    candle, and the bg _delta_daily heal lands on the next poll. A daily missing an
    EARLIER closed session is NOT deblockable — serving it would pin stale data for
    the 300s daily SWR window (the 'fetch once per mount' trap), so it stays
    synchronous. Default OFF; flip the env to roll out, unset to roll back."""
    if tf != "D" or last_ts is None:
        return False
    if _os.environ.get("BARS_DAILY_ASYNC_HEAL", "0") != "1":
        return False
    try:
        return int(last_ts) >= _last_closed_session_yyyymmdd()
    except (TypeError, ValueError):
        return False


def _intraday_deblockable(tf, last_ts) -> bool:
    """PHASE 1 (flag: BARS_INTRADAY_ASYNC_HEAL): the intraday twin of
    `_daily_deblockable`. A cold-stale INTRADAY tail is safe to serve stale-then-heal
    (non-blocking) — instead of a synchronous provider fetch — ONLY when it already
    carries the last CLOSED session and is 'cold-stale' merely because today's forming
    intraday bars are absent. The client paints that prior-session tail INSTANTLY
    (`marketSession.isIntradayTailStale` treats a tail == the last closed session as
    fresh) and the `since=` delta fills today's bars on top (the exact model the
    intraday pack already relies on); the bg `_delta_intraday` heal lands on the next
    poll. An intraday tail missing an EARLIER full session is NOT deblockable — serving
    it would pin a GAPPED first paint that the once-per-mount fetch never re-heals (the
    May-8 universe-freeze class), so it stays synchronous. `last_ts` here is UNIX
    SECONDS (intraday), so map it to its ET session date before the closed-session
    compare. Default OFF; flip the env to roll out, unset to roll back.

    ⛔⛔ "CARRIES THE LAST CLOSED SESSION" MEANS IT REACHES THAT SESSION'S FINAL BAR, NOT ITS DATE (2026-11-20,
    production). This compared only the date, so a tail that stopped at 13:50 ET of the last closed session passed.
    Web runs this flag, and its fallback (tier unreachable during a deploy swap) answered RDDT 5m with that tail,
    22 hours old, as an instant stale-while-revalidate 200. The tail must reach the final bar of that session's
    REGULAR hours (`_session_window(.., "rth")`, half-day aware) by THE ONE tolerance rule
    (`tail_within_one_bucket`: at it, or one bucket short, for a thin name that did not print in the last interval).
    Rails: tests/test_intraday_async_heal.py test_A0_*."""
    if tf not in ("1", "5", "15", "30", "60") or last_ts is None:
        return False
    if _os.environ.get("BARS_INTRADAY_ASYNC_HEAL", "0") != "1":
        return False
    try:
        et = _ZI("America/New_York")
        last_date = int(datetime.fromtimestamp(int(last_ts), et).strftime("%Y%m%d"))
        closed = _last_closed_session_yyyymmdd()
        if last_date != closed:
            return last_date > closed
        day = datetime(closed // 10000, closed // 100 % 100, closed % 100, tzinfo=et)
        final_bar = _ext_bucket_start(tf, _session_window(day, "rth")[1] - 1)
        return tail_within_one_bucket(tf, int(last_ts), final_bar)
    except Exception:
        return False


def _since_async_heal() -> bool:
    """PHASE 1.4 (flag: BARS_SINCE_ASYNC_HEAL): the browser's 30s `since=` SWR poll
    is the HIGHEST-QPS bars entrypoint. On a stale tail it does a SYNCHRONOUS provider
    delta, tying up a shared anyio-pool thread on every stale-tail poll across every
    open chart × every user — the congestion that drags WARM charts to multi-second
    loads under load. Unlike first paint, this poll only RECONCILES closed bars: the
    live developing candle is owned by the WS push / Finnhub feed, NOT this response,
    and the chart is ALREADY painted. So serving the local delta immediately and
    healing the tail in the background (bounded, deduped — the same `_bg_delta_sem` +
    `_inflight` machinery the first-paint stale-serve uses) is invisible to the user
    and removes the last high-frequency provider-blocking site. NO cold-stale predicate
    is needed here (a one-cycle reconcile lag can't blank an already-painted chart or
    pin a first paint). Default OFF; flip the env to roll out, unset to roll back."""
    return _os.environ.get("BARS_SINCE_ASYNC_HEAL", "0") == "1"


def _enqueue_since_bg_heal(cache_key: str, ticker: str, tf: str, last_ts: int, date_tf: bool) -> None:
    """Bounded, deduped background delta heal for the `since=` path (Phase 1.4).
    Mirrors the first-paint `_bg_delta` spawn: acquire a bars-bg slot non-blocking
    (skip if the pool is full — the stale local delta was already served and the next
    poll retries), dedup on `cache_key` so it never races the first-paint heal, run a
    delta-only fetch, persist, and invalidate the full cache. Intraday-stale results
    are NOT persisted (same guard as `_bg_delta` — a yfinance hours-old fallback must
    not be stored as fresh)."""
    if _roles.defer_to_leader("since-heal", cache_key):   # a follower: the leader heals, this tail answers now
        return
    with _inflight_lock:
        if cache_key in _inflight or not _bg_delta_sem.acquire(blocking=False):
            return
        _ev = _threading.Event()
        _inflight[cache_key] = _ev

    def _run():
        try:
            if not date_tf:
                if _heal_intraday_tail(ticker, tf, last_ts):   # persists + verifies
                    cache.invalidate(cache_key)
            else:
                if tf == "D":
                    new = _delta_daily(ticker, last_ts)
                elif tf == "W":
                    new = _delta_weekly(ticker, last_ts)
                else:
                    new = _delta_monthly(ticker, last_ts)
                if new:
                    _sqlite.put_bars(ticker, tf, new, date_tf=date_tf)
                    cache.invalidate(cache_key)  # next non-delta request rebuilds fresh
        except Exception as _e:
            import logging as _log_sh
            _log_sh.getLogger(__name__).error(
                f"[bars] since bg heal {ticker} tf={tf}: {type(_e).__name__}: {_e}"
            )
        finally:
            with _inflight_lock:
                _inflight.pop(cache_key, None)
            _ev.set()
            _bg_delta_sem.release()

    try:
        _threading.Thread(target=_cpu_pin.bg(_run), daemon=True, name=f"bars-sincebg-{ticker}-{tf}").start()
    except Exception:
        with _inflight_lock:
            _inflight.pop(cache_key, None)
        _bg_delta_sem.release()


def _reconcile_developing_week(ticker: str, weekly: list[dict]) -> list[dict]:
    """The developing week's candle, rebuilt from the STORED DAILY bars when they are further
    along than the stored weekly bar. Read-only (no write on the serve path), no provider call.

    ⭐ WHY. A chart is ONE fetch: the Discord renderer screenshots the first paint, and a member's
    weekly chart paints once per mount. The weekly bar is refreshed stale-while-revalidate, so
    the first paint after it went stale showed the stale week (NVDA's W chart read $224.58 at
    21:21 ET on 9/25 while its own daily read $225.07). The daily store is refreshed far more
    often (every daily chart, the universe prewarm), and the developing week IS the sum of those
    daily bars, so deriving it here makes W agree with D on the first paint.

    ⛔ ONLY WHEN THE DAILY SIDE IS FURTHER ALONG. A weekly delta pulls fresh dailies from the
    provider and writes only the W row, so the W bar can be AHEAD of the D store. Cumulative
    volume only grows inside a period, so the side with more volume is the fresher one; equal or
    less volume keeps the stored bar (newest wins, never regress). Sealed weeks are never touched.
    A daily week NEWER than the last weekly key (a Monday before the W store has this week) is
    appended under its Friday key, the key `_resample_weekly_iso` would stamp.
    ⛔ (review of #3001) only from a daily that holds EVERY session of the period (`_reconcile_developing_period`):
    a week rebuilt from a daily with a hole lacks a session."""
    return _reconcile_developing_period(ticker, "W", weekly)


def _reconcile_developing_month(ticker: str, monthly: list[dict]) -> list[dict]:
    """The developing MONTH from the stored daily, the monthly twin of `_reconcile_developing_week`.
    ⛔⛔ (review of #3001, (b)) in RTH an uncovered name's first M answer was the stored M row, which can be WEEKS old
    (ACIW M 61.26 against its 52.24 daily): uncovered = outside the snapshot, any name that did not print the previous
    session (thin ETFs, preferreds, halts), every name after a day the poll was down."""
    return _reconcile_developing_period(ticker, "M", monthly)


#: newest stored daily rows the serve-time reconcile reads: a week, or a month (<= 23 sessions), plus margin
_RECONCILE_DAILY_ROWS = {"W": 8, "M": 26}


def _wm_period_end_ymd(tf: str, key: int) -> int:
    if tf == "W":
        return int(key)
    s = str(int(key))
    y, m = int(s[:4]), int(s[4:6])
    nxt = datetime(y + (m == 12), 1 if m == 12 else m + 1, 1)
    return int((nxt - timedelta(days=1)).strftime("%Y%m%d"))


def _wm_period_sessions(tf: str, key: int, d_last: int, first=None) -> list:
    """The NYSE sessions (YYYYMMDD) of the period `key` from its start (or the series' first session `first`, when it
    is inside the period) through its end or `d_last`, whichever is first."""
    start = _wm_period_start(tf, key)
    if first and start < int(first) <= _wm_period_end_ymd(tf, key):
        start = int(first)
    end = min(_wm_period_end_ymd(tf, key), int(d_last))
    want = []
    s, e = str(start), str(end)
    d, last = datetime(int(s[:4]), int(s[4:6]), int(s[6:])), datetime(int(e[:4]), int(e[4:6]), int(e[6:]))
    while d <= last:
        if _is_trading_day_ymd(d):
            want.append(int(d.strftime("%Y%m%d")))
        d += timedelta(days=1)
    return want


def _wm_period_rows_complete(tf: str, key: int, rows, d_last: int, first=None) -> bool:
    """`rows` (the stored daily rows of the period `key`) are exactly the NYSE sessions from the period's start (the
    listing, `first`, when inside it) through its end or the daily's tail, whichever is first: no hole at its start,
    inside, or at its end."""
    want = _wm_period_sessions(tf, key, d_last, first)
    return bool(want) and sorted(int(r[0]) for r in rows) == want


#: (follow-up to #3001) two prices on the SAME basis are within this SPLIT-SIZED band of each other: a split or
#: reverse split moves one side by its ratio (2x, 3x, 10x ...), while two opens of one period can differ by an ordinary
#: move when one of them is a later session's (⛔ review: 41 of 2,408 stored W rows in a local store open >2% off the
#: week's first daily open, the "held one early-week session" class; TSLA W 2026-09-18 = Friday's bar alone). A 2%
#: tolerance kept those corrupt rows; this band only refuses what a split could have made.
_WM_BASIS_MIN_RATIO = 0.6
_WM_BASIS_MAX_RATIO = 1.6


#: a price ratio this close to a declared split's ratio (or its inverse) is that split, not a move
_WM_SPLIT_MATCH_TOL = 0.05


def _wm_same_basis(a_price, b_price, ticker: str = None, since_ymd=None) -> bool:
    """`a_price` and `b_price` are on the same price basis: their ratio is inside the split-sized band, and (with a
    `ticker` and the compared period's first day `since_ymd`) not within `_WM_SPLIT_MATCH_TOL` of a split DECLARED in
    that span: dated after `since_ymd` and on or before today (`bars_sanitize`'s cached corporate-action metadata, dated
    the way `bars_sanitize._declared_after` dates it; never fetched on the serve path: a cold miss schedules its warm and
    reads as "no split declared").
    ⛔ (review of #3023) a 3:2 split is 1.5x, inside the band. ⛔⛔ (review of #3070) ONLY A SPLIT IN THE SPAN: the
    metadata holds up to 40 HISTORICAL splits, and an old 3:2 (or 4:3, 5:4, a ~1.1 stock dividend) read as "another
    basis" kept a partial-period tail that had merely moved by that ratio. Unknown (a zero or missing price) reads as the
    same basis."""
    try:
        a, b = float(a_price), float(b_price)
    except (TypeError, ValueError):
        return True
    if a <= 0 or b <= 0:
        return True
    ratio = a / b
    if not (_WM_BASIS_MIN_RATIO <= ratio <= _WM_BASIS_MAX_RATIO):
        return False
    if ticker and since_ymd:
        try:
            from api.services import bars_sanitize
            meta = bars_sanitize._meta_cached(ticker) or {}
            s0 = str(int(since_ymd))
            today = _wm_now_et().date().isoformat()
            in_span = [(d, r) for d, r in bars_sanitize._declared_after(meta.get("splits") or (),
                                                                        f"{s0[:4]}-{s0[4:6]}-{s0[6:]}")
                       if str(d)[:10] <= today]
            for _d, r in in_span:
                r = float(r)
                if r > 0 and abs(r - 1.0) > _WM_SPLIT_MATCH_TOL and (
                        abs(ratio / r - 1.0) <= _WM_SPLIT_MATCH_TOL or abs(ratio * r - 1.0) <= _WM_SPLIT_MATCH_TOL):
                    return False
        except Exception:                  # noqa: BLE001 — the metadata unreadable: the band alone, as before
            pass
    return True


def _wm_same_ohlc(a: dict, b: dict) -> bool:
    try:
        return all(abs(float(a[k]) - float(b[k])) <= 1e-9 for k in ("o", "h", "l", "c"))
    except (KeyError, TypeError, ValueError):
        return False


#: how long the provider's answer "nothing traded before the stored daily's first bar" (or "it did") is held
_WM_LISTING_PROOF_TTL = 24 * 3600


def _wm_listing_start(ticker_up: str, tf: str = None):
    """The series' first session (YYYYMMDD) when the PROVIDER'S daily proves nothing traded before the stored daily's
    first bar (`_daily_traded_through`, #3011's fact): a listing, so the sessions before it are not expected in its
    first period. None when it traded before (a shallow daily store), when the provider faulted, or while the proof
    is not in yet: the answer is cached per (ticker, first bar) for `_WM_LISTING_PROOF_TTL`, and a miss starts ONE
    background proof (deduped, the warm share) and reads as None now, so the serve chokepoint never waits on a provider.
    ⛔ (review of #3023) the two stores' start dates were the earlier proof: a shallow daily beside an equally shallow
    W/M table read as a listing."""
    try:
        first_d = _sqlite.get_first_ts(ticker_up, "D")
    except Exception:                      # noqa: BLE001
        return None
    if not first_d:
        return None
    first_d = int(first_d)
    key = f"wmlisting_{ticker_up}_{first_d}"
    held = _frozen_state()
    hit = cache.get(key) if held is None else held["proofs"].get(key)
    if hit is not None:
        return first_d if hit else None
    try:
        from api.services import bars_sanitize as _bs
        if _bs._suppress_warm.get():       # a universe sweep (the pack / seed builders): the cached proof only,
            return None                    # never a provider call started from the build
    except Exception:                      # noqa: BLE001
        pass

    def _prove(_t=ticker_up, _first=first_d, _key=key):
        s0 = str(_first)
        through = (datetime(int(s0[:4]), int(s0[4:6]), int(s0[6:])) - timedelta(days=1)).strftime("%Y-%m-%d")
        traded = _daily_traded_through(_t, through)
        if traded is not None:             # a fault proves nothing: no cache, a later read asks again
            cache.set(_key, not traded, ttl=_WM_LISTING_PROOF_TTL)
    try:
        _bounded_job(f"wmlisting::{ticker_up}::{first_d}", _prove, 0.0, sem=_date_delta_warm_sem, slot_wait=0.0)
    except Exception:                      # noqa: BLE001
        pass
    return None


def _wm_next_key(tf: str, key: int) -> int:
    s = str(int(key))
    d = datetime(int(s[:4]), int(s[4:6]), int(s[6:]))
    if tf == "W":
        return int((d + timedelta(days=7)).strftime("%Y%m%d"))
    return int(datetime(d.year + (d.month == 12), 1 if d.month == 12 else d.month + 1, 1).strftime("%Y%m%d"))


def _reconcile_developing_period(ticker: str, tf: str, out_rows: list[dict]) -> list[dict]:
    """The developing W/M period(s) rebuilt from the stored daily at the serve chokepoint (read-only, no provider
    call): the stored tail is replaced when the daily derives MORE volume for it (newest wins, never regress), and the
    NEXT period is appended when the daily already runs into it. Each one only from a daily holding every session of
    that period so far (`_wm_period_rows_complete`); the first period that fails ends the walk (never a gap)."""
    try:
        drows = _sqlite.get_bars(ticker, "D", _RECONCILE_DAILY_ROWS[tf])
    except Exception:
        return out_rows
    if not drows:
        return out_rows
    daily, kept = [], []
    for ts, o, h, l, c, v in drows:
        if None in (o, h, l, c) or min(o, h, l, c) <= 0:
            continue
        sd = str(ts)
        kept.append((ts, o, h, l, c, v))
        daily.append({"t": f"{sd[:4]}-{sd[4:6]}-{sd[6:]}", "o": o, "h": h, "l": l, "c": c, "v": v or 0})
    if not daily:
        return out_rows
    derived = _resample_weekly_iso(daily) if tf == "W" else _resample_monthly_iso(daily)
    if not derived:
        return out_rows
    try:
        d_last = int(kept[-1][0])
        out = list(out_rows)
        listing = None                     # read only when a period is incomplete (`_wm_listing_start`)
        for p in derived:
            k = int(p["t"].replace("-", ""))
            tail = int(out[-1]["t"].replace("-", ""))
            if k < tail:
                continue
            in_p = [r for r in kept if _wm_key_of(tf, int(r[0])) == k]
            complete = _wm_period_rows_complete(tf, k, in_p, d_last)
            if not complete and listing is None:
                listing = _wm_listing_start(ticker, tf) or 0
            if not complete and listing:
                complete = _wm_period_rows_complete(tf, k, in_p, d_last, listing)
            if k == tail:
                # ⛔ (follow-up to #3001) MORE VOLUME IS NEWER, with two exceptions. (a) The stored bar IS the
                # daily-derived bar but for volume: a vendor correction with LESS volume; it is kept. (b) Another price
                # basis (outside the split-sized band): a reverse split adjusts the W/M side and leaves the unadjusted
                # daily with more volume; replacing it is a scale jump. ⛔⛔ (review) NOT "the same close": a tail
                # written from a PARTIAL period ends on the same last session, and it must be replaced.
                if (complete and (p.get("v") or 0) > (out[-1].get("v") or 0)
                        and not _wm_same_ohlc(p, out[-1])
                        and _wm_same_basis(p.get("o"), out[-1].get("o"), ticker, _wm_period_start(tf, k))):
                    out[-1] = p
                continue
            if k != _wm_next_key(tf, tail) or not complete:
                break
            # ⛔ (review of #3023) the series' last close against the DAILY's own close before the new period, not
            # the new period's open: a genuine >60% gap on a new month's first session (a buyout, a biotech) is the
            # same basis by construction and appends; a daily on another basis than the table (a split) does not
            _prev = [r for r in kept if int(r[0]) < _wm_period_start(tf, k)]
            _ref = _prev[-1][4] if _prev else p.get("o")
            if not _wm_same_basis(_ref, out[-1].get("c"), ticker, _wm_period_start(tf, tail)):
                break                      # the daily on another price basis than the series: never appended
            out.append(p)
        return out
    except Exception:                      # noqa: BLE001 — the store as it is
        return out_rows


# ⭐ THE ONE EXTENDED-SESSION RULE lives in `api/services/extended_session.py` (a light module, so the live gate and the
# store can read it without this one); these two names are its readers' spelling here.
def session_clamp_applies(ticker: str | None) -> bool:
    from api.services import extended_session
    return extended_session.applies(ticker)


def in_extended_session(ts) -> bool:
    from api.services import extended_session
    return extended_session.inside(ts)


def _clamp_exempt(ticker: str) -> bool:
    return not session_clamp_applies(ticker)


def _clamp_to_extended_session(bars: list[dict]) -> list[dict]:
    """The intraday rows whose start lies inside its ET trading day's extended session [04:00, close + 4 h)."""
    out = []
    for b in bars:
        try:
            t = int(b["t"])
        except Exception:                  # noqa: BLE001 - an unreadable stamp is left to the other guards
            out.append(b)
            continue
        if in_extended_session(t):
            out.append(b)
    return out


def _fmt_sqlite_bars(rows: list[tuple], tf: str, ticker: str | None = None) -> list[dict]:
    """Convert SQLite (ts, o, h, l, c, v) tuples to LightweightCharts format.

    When `ticker` is supplied and tf is D/W/M, the assembled bars are passed
    through `bars_sanitize.sanitize_daily_bars` — a serve-time, source-agnostic
    normalization that drops recycled-ticker pre-listing history, self-heals
    provider split-adjustment gaps, and clamps lone bad-print wicks. It is
    best-effort (never raises) and reads corporate-action metadata from cache
    only (no blocking network on the serve path). Callers that don't pass a
    ticker (e.g. the bg warm loop / tests) get the raw formatted bars.

    Serve-time defense-in-depth (2026-06-13): drop garbage bars — any with a
    null OHLC field or a non-positive price — so a chart NEVER receives one no
    matter how it entered SQLite. The universe sweep found ~1 stray null-OHLC
    placeholder bar per ticker on 30m/60m (overnight UTC buckets, v=0); this is
    the single chokepoint every cached response flows through. Zero volume is
    legitimate (illiquid / extended-hours) and is kept. Filtering here does not
    perturb delta/partial-cache logic — those read raw SQLite rows, not this.

    Weekly guard (2026-07-02): drop weekly rows whose date is not the Friday
    of its ISO week. Valid weekly keys are ALWAYS calendar Fridays
    (_resample_weekly_iso); a non-Friday key is a stale Monday-keyed leftover
    that duplicates the week's candle. bars_sqlite.purge_mis_keyed_weekly_rows
    cleans the store at boot; this keeps charts clean even against a
    just-restored stale snapshot between purges."""
    date_tf = tf in ("D", "W", "M")
    weekly = tf == "W"
    # Key guard (W: 2026-07-02, D: 2026-11-11): a stored row whose date key breaks the
    # `date_bar_keys` rule (a W not on its Friday; a D on a non-trading day — prod's
    # Saturday 2026-11-07 bar) never renders, even before the background purge lands.
    key_guard = None
    if tf in ("D", "W"):
        from api.services import date_bar_keys as _dk
        if tf == "W" or _dk.calendar_applies(ticker):
            key_guard = _dk.key_ok
    out = []
    for ts, o, h, l, c, v in rows:
        if o is None or h is None or l is None or c is None:
            continue
        if o <= 0 or h <= 0 or l <= 0 or c <= 0:
            continue
        if date_tf:
            s = str(ts)
            if key_guard is not None and not key_guard(tf, ts):
                continue
            t_val = f"{s[:4]}-{s[4:6]}-{s[6:]}"
        else:
            t_val = ts
        out.append({"t": t_val, "o": o, "h": h, "l": l, "c": c, "v": v})
    if not date_tf and out and not (ticker and _clamp_exempt(ticker)):
        # ⛔ SESSION CLAMP (2026-11-25, the TradingView 4h diff of #2753): an intraday row exists only inside its ET
        # day's extended session, 04:00 to 20:00 (17:00 on a half day), the session TradingView's extended-hours bars
        # cover. The store held 60m eth rows stamped 20:00 ET (SPY 2025-09-10, 09-29, 10-07, 11-04, 11-07: a few
        # hundred shares of prints at or after the session's end), which drew an extra hour and an extra 20:00 4h bar.
        # Served here, so every reader (the chart, the 4h resample, scans) sees the same session.
        out = _clamp_to_extended_session(out)
    if not date_tf and out:
        # ⛔ Grid guard (2026-11-10): an intraday row is keyed on its bucket START. A
        # stored off-grid row (the yfinance live row stamped at a trade time, e.g. SPY
        # 5m 16:35:50 beside 16:35:00) drew as an extra candle. Drop it beside its
        # bucket row (or snap it when the bucket has no row) and queue a repair of the
        # stored pair — `intraday_grid` module doc. No-op (no copy) on a clean series.
        try:
            from api.services import intraday_grid as _grid
            out = _grid.fold_for_serve(tf, out, ticker)
        except Exception:
            pass  # best-effort: never let the guard blank a chart
    if ticker and weekly and out:
        out = _reconcile_developing_week(ticker, out)
    elif ticker and tf == "M" and out:
        out = _reconcile_developing_month(ticker, out)
    if ticker and date_tf and out:
        try:
            from api.services.bars_sanitize import sanitize_daily_bars
            out = sanitize_daily_bars(ticker, out, tf)
        except Exception:
            pass  # best-effort: never let normalization blank a chart
    if ticker and not date_tf and len(out) > 1:
        # Intraday split cliff → bounded background DETECT + LOG, no writes (cache reads only here).
        try:
            from api.services import intraday_split_heal as _ish
            _ish.note_served(ticker, tf, out)
        except Exception:
            pass
    return out


# yfinance period/interval config — Yahoo limits: 1m=7d, 5m=60d, 15m=60d, 30m=60d, 60m=730d
_YF_CONFIG = {
    '1':  {'period': '7d',   'interval': '1m'},
    '5':  {'period': '60d',  'interval': '5m'},
    '15': {'period': '60d',  'interval': '15m'},
    '30': {'period': '60d',  'interval': '30m'},
    '60': {'period': '730d', 'interval': '60m'},
}

# Ticker overrides for yfinance
_YF_TICKERS = {'VIX': '^VIX', 'BTC': 'BTC-USD'}

# Symbols that don't exist in Massive's equities API and must come from
# yfinance — true market indices (Nasdaq Composite, S&P 500, Dow, Russell).
# Used by the Model Book index-comparison pane (^IXIC). Daily/weekly/monthly
# come from yfinance period='max'; intraday reuses _fetch_intraday_yfinance.
# Any caret-prefixed ticker is treated as a yf-only index as well.
_YF_ONLY = {'^IXIC': '^IXIC', 'IXIC': '^IXIC', '^GSPC': '^GSPC', '^DJI': '^DJI', '^RUT': '^RUT'}


def _is_yf_only_symbol(ticker_up: str) -> bool:
    """True for market-index symbols that bypass Massive and use yfinance."""
    return ticker_up in _YF_ONLY or ticker_up.startswith('^')

# In-memory cache TTLs by timeframe (seconds)
# Intraday kept very short so charts stay current during market hours
_CACHE_TTL = {'1': 5, '5': 10, '15': 10, '30': 10, '60': 10, 'D': 300, 'W': 900, 'M': 900}


#: Seconds between the boundaries a cached intraday answer may not outlive. 60m: every :00 and :30, because every
#: boundary of BOTH 60m grids lies on one (the TradingView RTH grid rolls at :30 - 10:30, 11:30 ... and its 15:30 half
#: bar ends 16:00 - the 09:00 pre-market stub ends 09:30, the ETH clock-hour grid rolls at :00), so a copy never
#: outlives a bucket of either grid; it costs at most one extra cache miss per half hour.
_CAP_STEP_S = {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 1800}


def _bucket_capped_ttl(tf: str, ttl: float, now: float | None = None) -> float:
    """`ttl`, cut at the next bucket boundary of `tf` (`min(ttl, bucket_end - now)`); D/W/M unchanged.

    ⛔ (2026-11-25) A 1m answer cached at :58 with the 5 s TTL was still served at :02, after the minute rolled: the
    chart got a copy missing the bar that had just closed. Every intraday tf has the same roll (review #2732: a 5m
    answer cached at 9:34:58 with the 10 s TTL served at 9:35:05). A cached intraday answer never outlives its bucket.
    ET is a whole-hour offset from UTC, so the clock floors below are the ET grid."""
    step = _CAP_STEP_S.get(tf)
    if step is None:
        return ttl
    now_ts = float(_time.time() if now is None else now)
    left = (int(now_ts) // step + 1) * step - now_ts
    return max(0.0, min(float(ttl), left))


def _bucket_capped_max_age(tf: str, ttl: float) -> int:
    """`Cache-Control: max-age` for `ttl` (whole seconds, rounded DOWN so it never reaches past the boundary)."""
    return int(_bucket_capped_ttl(tf, ttl))


def _resample_weekly(daily_bars: list[dict]) -> list[dict]:
    """Resample daily bars to weekly (ISO week grouping)."""
    if not daily_bars:
        return []
    weeks = {}
    for bar in daily_bars:
        # bar["t"] is unix ms from Massive
        dt = datetime.utcfromtimestamp(bar["t"] / 1000)
        key = dt.isocalendar()[:2]  # (year, week)
        if key not in weeks:
            # Date by the week's CLOSE (Friday of the ISO week) — see
            # _resample_weekly_iso for the stable-key rationale.
            friday = datetime.fromisocalendar(key[0], key[1], 5)
            weeks[key] = {
                "dt": friday, "o": bar["o"], "h": bar["h"],
                "l": bar["l"], "c": bar["c"], "v": _bar_volume(bar),
            }
        else:
            w = weeks[key]
            w["h"] = max(w["h"], bar["h"])
            w["l"] = min(w["l"], bar["l"])
            w["c"] = bar["c"]
            w["v"] = w["v"] + _bar_volume(bar)
    result = []
    for w in sorted(weeks.values(), key=lambda x: x["dt"]):
        result.append({
            "t": w["dt"].strftime("%Y-%m-%d"),
            "o": w["o"], "h": w["h"], "l": w["l"], "c": w["c"], "v": w["v"],
        })
    return result


def _fetch_intraday_massive(ticker: str, tf: str, max_bars: int) -> list[dict]:
    """Fetch intraday bars from Massive API agg endpoint with pagination.

    Massive (Polygon) silently truncates large single-page responses — verified
    empirically that asking for >1000 bars in one call returns data that ends
    weeks or months before today (e.g. src=5000 → last bar 5 months stale).
    The endpoint paginates via a `next_url` field; we follow it until either
    the response stops returning a next_url or we hit the safety page cap.
    """
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    multiplier = int(tf)  # 1, 5, 15, 30, 60
    # Lookback scales with max_bars. 16hr/day to account for extended hours.
    # Massive/Polygon retains deep intraday (verified: 1-min back to >=2010,
    # all TFs back as far as we ask). These are SAFETY CEILINGS only — the real
    # depth knob is the requested `max_bars` (frontend fullBarsFor), bounded
    # here so a runaway request can't pull a decade of 1-min in one shot.
    # Per-TF ceilings (calendar days): 1m ~2mo, 5m ~1yr, 15m ~2.7yr,
    # 30m/60m ~8.7yr (60m resamples from the 30m fetch, so 30's ceiling feeds it).
    # Raised 30/60 to 3200d so the frontend's deeper hourly target (fullBarsFor 60
    # → ~8yr) isn't clipped — the provider has the history; these are only ceilings.
    # 15m is the SOURCE of the 30m and 60m resamples (src = 2x / 4x bars), so its
    # ceiling must reach their depth; a plain 15m chart (fullBarsFor 15 ≈ 700 days)
    # never asks for that much, so the raise only changes the resample paths.
    max_lookback = {1: 60, 5: 365, 15: 3200, 30: 3200, 60: 3200}.get(multiplier, 2200)
    # ⛔ (2026-11-30, STLD 15m eth) ADAPTIVE. The first read keeps the dense assumption (every extended-hours slot
    # prints: `16*60/tf` a day), so a liquid name costs exactly what it did. Only when that answer holds FEWER rows than
    # asked is the window extended, ONCE, at the density the answer itself shows over FULL sessions (today, and days
    # under half the median day, are dropped), and never past 3x the first window or the per-TF ceiling. STLD prints
    # ~34.5 of 64 15m slots: bars=30000 covered 708 days (~19k rows), and the client dropped the older lake rows as
    # unproven.
    dense_per_day = (16 * 60) // multiplier
    lookback_days = min(max_lookback, max(10, int(max_bars / max(dense_per_day, 1) * 1.5) + 5))
    now = datetime.utcnow()
    to_date = now.strftime("%Y-%m-%d")
    from_date = (now - timedelta(days=lookback_days)).strftime("%Y-%m-%d")

    try:
        client = _get_client()

        def _pages(frm: str, to: str) -> list:
            url = (
                f"{_REST_BASE}/v2/aggs/ticker/{to_polygon_symbol(ticker)}/range/{multiplier}/minute"
                f"/{frm}/{to}"
                f"?adjusted=true&sort=asc&limit=50000&apiKey={client._api_key}"
            )
            got: list[dict] = []
            # Safety cap: 20 pages × 50000 bars = 1M bars — way more than we'd ever
            # use, but bounds the worst case if Polygon changes pagination behavior.
            for _page in range(20):
                data = client._get(url)
                got.extend(data.get("results") or [])
                next_url = data.get("next_url")
                if not next_url:
                    break
                # next_url comes back without the apiKey — append it.
                sep = "&" if "?" in next_url else "?"
                url = f"{next_url}{sep}apiKey={client._api_key}"
            return got

        all_results: list[dict] = _pages(from_date, to_date)
        # A young listing (its whole history starts INSIDE the first window: the oldest bar lands more than ~a week
        # after `from_date`) has nothing older to read: no second, empty read on every cold fetch.
        starts_inside = bool(all_results) and (
            min(int(b["t"]) for b in all_results) / 1000
            > (now - timedelta(days=lookback_days - 7)).replace(tzinfo=timezone.utc).timestamp())
        if 0 < len(all_results) < int(max_bars) and lookback_days < max_lookback and not starts_inside:
            density = _full_session_density(all_results)
            if density:
                wider = min(max_lookback, 3 * lookback_days, max(10, int(max_bars / density * 1.5) + 5))
                if wider > lookback_days:
                    older_to = (now - timedelta(days=lookback_days + 1)).strftime("%Y-%m-%d")
                    older_from = (now - timedelta(days=wider)).strftime("%Y-%m-%d")
                    first_t = min(int(b["t"]) for b in all_results)
                    older = [b for b in _pages(older_from, older_to) if int(b["t"]) < first_t]
                    all_results = older + all_results

        if not all_results:
            return []
        bars = []
        for bar in all_results:
            bars.append({
                "t": int(bar["t"] / 1000),  # ms → unix seconds for LW Charts UTCTimestamp
                "o": _px(bar["o"]),
                "h": _px(bar["h"]),
                "l": _px(bar["l"]),
                "c": _px(bar["c"]),
                "v": int(_bar_volume(bar)),
            })
        # Return ALL paginated bars (the entire lookback window), not just
        # max_bars. The caller stores them in SQLite — limiting here means a
        # small `bars=10` call would store 10 rows, then a later `bars=200`
        # request reads those 10 rows from SQLite and never fetches more
        # history. The caller is responsible for slicing the response.
        return bars
    except Exception as _e:
        _note_provider_fault(_e)
        import logging as _log
        _log.getLogger(__name__).error(
            f"[bars] _fetch_intraday_massive {ticker} tf={tf} failed: {type(_e).__name__}: {_redact_log(str(_e))}"
        )
        return []


def _full_session_density(results) -> float | None:
    """Rows per FULL ET session of a vendor answer (`t` in ms): today's session and any day holding fewer than half
    the median day's rows are dropped (a partial day must not make a dense name read as thin). None under two days."""
    tz = _ZI("America/New_York")
    today = datetime.now(tz).date()
    per: dict = {}
    for b in results:
        try:
            d = datetime.fromtimestamp(int(b["t"]) / 1000, tz).date()
        except Exception:  # noqa: BLE001
            continue
        if d != today:
            per[d] = per.get(d, 0) + 1
    if len(per) < 2:
        return None
    counts = sorted(per.values())
    med = counts[len(counts) // 2]
    full = [n for n in counts if n * 2 >= med]
    return (sum(full) / len(full)) if len(full) >= 2 else None


def _grid_from(frm: str, multiplier: int) -> str:
    """A ms-timestamp `from` floored to the start of its `multiplier`-minute bucket (see `_fetch_intraday_range`)."""
    if not frm.isdigit():
        return frm
    step = max(1, int(multiplier)) * 60_000
    v = int(frm)
    return str(v - v % step)


def _fetch_intraday_range(ticker: str, tf: str, from_ymd: str, to_ymd: str,
                          raise_errors: bool = False, facts: "dict | None" = None) -> list[dict]:
    """Deep intraday OHLCV for an EXPLICIT date range [from_ymd, to_ymd] (YYYY-MM-DD),
    split-ADJUSTED, next_url-paginated. Unlike `_fetch_intraday_massive` there is NO per-TF
    lookback ceiling — the date range IS the bound — so Replay Mode can reach the provider's
    intraday floor (~2003-09-10). `adjusted=true` means 2008 AAPL comes back at its ~$7
    split-adjusted level (matching the daily charts). tf='60' is resampled from 15-min via the
    canonical session-anchored bucketer (TradingView 9:30, 10:30 … grid), exactly like the live path —
    a direct /range/60/minute call would clock-hour-align and mismatch the rest of the app.
    Returns [] on error; the caller persists to SQLite + serves. Note: bars are adjusted AS OF
    FETCH TIME — a future split on the ticker would make cached pre-split intraday stale until
    re-fetched (same class the daily reconciliation worker handles for D/W/M)."""
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    # ⚠ (review of #3277, LOW, left on purpose) a ms `from` inside a 30m/60m bucket reads the 15m base from that
    # point, so the FIRST derived bucket can be partial (missing its earlier 15m); callers read from a session start
    # or a seal they then re-derive past, never one they serve as complete.
    # `facts` goes down to the 15m base read (2026-12-19): dropped here, a 30 / 60 caller could never tell a clean empty
    # answer from a failed one (`bars_hole_fill` proves a gap only on a complete answer).
    if tf == "60":
        src = _fetch_intraday_range(ticker, "15", from_ymd, to_ymd, raise_errors, facts)   # 15m base, session-anchored
        return _resample_derived("60", src) if src else []
    if tf == "30":
        src = _fetch_intraday_range(ticker, "15", from_ymd, to_ymd, raise_errors, facts)   # 15m base (native 30m is sparse)
        return _resample_derived("30", src) if src else []
    multiplier = int(tf)
    # ⛔ AN N-MINUTE RANGE IS ANCHORED AT ITS `from` (2026-11-29, the reseal canary): a ms `from` that is not on the
    # tf's grid (a seal at 15:39:39) comes back as 15:39, 15:44, ... buckets, none on the store's grid. Floor it to the
    # bucket that holds it; a date `from` (YYYY-MM-DD) starts at midnight, on every grid.
    from_ymd = _grid_from(str(from_ymd), multiplier)
    try:
        client = _get_client()
        url = (
            f"{_REST_BASE}/v2/aggs/ticker/{to_polygon_symbol(ticker)}/range/{multiplier}/minute"
            f"/{from_ymd}/{to_ymd}"
            f"?adjusted=true&sort=asc&limit=50000&apiKey={client._api_key}"
        )
        all_results: list[dict] = []
        pages_ok = True                    # every page said status OK (`facts["complete"]`)
        # 60 pages × 50000 = 3M bars — a decade of 1-min (~1M) fits with headroom; the
        # caller's date range + `bars` bound keep real requests far below this.
        for _page in range(60):
            data = client._get(url)
            pages_ok = pages_ok and isinstance(data, dict) and data.get("status") == "OK"
            all_results.extend(data.get("results") or [])
            next_url = data.get("next_url")
            if not next_url:
                break
            sep = "&" if "?" in next_url else "?"
            url = f"{next_url}{sep}apiKey={client._api_key}"
        if facts is not None:
            # (2026-12-23) THE ANSWER WAS READ TO ITS END: the last page named no next page (never the page cap) and every
            # page said status OK. Only such an answer says the provider has nothing else in the range asked
            # (ffseed_intraday SPANS); anything else says nothing either way.
            facts["complete"] = bool(pages_ok and not next_url)
        if not all_results:
            if facts is not None:
                # (2026-12-06) AN EMPTY LIST IS NOT ALWAYS AN EMPTY ANSWER. `data.get("results") or []` above reads a
                # 200 body with no `results` as no rows whatever else it says (an error or delayed status, a message, a
                # page cap reached). A caller that RECORDS emptiness (ffseed_intraday's absent ledger) is told here
                # whether the provider answered cleanly and completely that it holds nothing: one page, status OK, a
                # result count of zero, nothing more to read.
                facts["clean_empty"] = bool(_page == 0 and not next_url and data.get("status") == "OK"
                                            and data.get("resultsCount") == 0 and data.get("results") in (None, []))
            return []
        return [
            {"t": int(bar["t"] / 1000), "o": _px(bar["o"]), "h": _px(bar["h"]),
             "l": _px(bar["l"]), "c": _px(bar["c"]), "v": int(_bar_volume(bar))}
            for bar in all_results
        ]
    except Exception as _e:
        if facts is not None:
            facts["complete"] = False      # a read that failed anywhere says nothing
        if raise_errors:
            raise
        import logging as _log
        from api.services.log_redaction import redact as _redact
        _log.getLogger(__name__).error(
            f"[bars] _fetch_intraday_range {ticker} tf={tf} {from_ymd}..{to_ymd} "
            f"failed: {type(_e).__name__}: {_redact(str(_e))}"
        )
        return []


def fetch_trades_between(ticker: str, from_ms: int, to_ms: int, timeout: float = 5.0,
                         page_cap: int = 10) -> list:
    """The vendor's trades with SIP timestamp in [from_ms, to_ms) (ms), oldest first, as
    [(t ms, price, size, conditions)] — the fields the live T feed carries, so the stream's
    coverage seed (bar_broadcaster) classifies and folds them exactly as it does the feed's.
    At most two minutes are asked for (M-1 and M up to the first live trade). RAISES on any
    vendor error or a truncated answer: a partial list would make a wrong candle look whole."""
    client = _get_client()
    lo, hi = int(from_ms) * 1_000_000, int(to_ms) * 1_000_000
    url = (f"{_REST_BASE}/v3/trades/{to_polygon_symbol(ticker)}"
           f"?timestamp.gte={lo}&timestamp.lt={hi}&order=asc&sort=timestamp&limit=50000"
           f"&apiKey={client._api_key}")
    out = []
    for _ in range(page_cap):
        data = client._get(url, timeout=timeout)
        for r in data.get("results") or []:
            ts = r.get("sip_timestamp")      # the feed's clock; never the participant's
            if ts is None or r.get("price") is None:
                continue
            out.append((int(ts) // 1_000_000, float(r["price"]), r.get("size") or 0,
                        r.get("conditions") or []))
        nxt = data.get("next_url")
        if not nxt:
            return out
        url = f"{nxt}{'&' if '?' in nxt else '?'}apiKey={client._api_key}"
    raise RuntimeError("trades answer truncated")


def tape_reaches(ticker: str, at_ms: int, timeout: float = 3.0) -> bool:
    """True when the vendor's trades tape already holds a print stamped at or after `at_ms`
    (one-row probe): proof a tape fetched up to `at_ms` is not behind. Raises on error."""
    client = _get_client()
    url = (f"{_REST_BASE}/v3/trades/{to_polygon_symbol(ticker)}"
           f"?timestamp.gte={int(at_ms) * 1_000_000}&order=asc&sort=timestamp&limit=1"
           f"&apiKey={client._api_key}")
    return bool(client._get(url, timeout=timeout).get("results"))


def _paginate_massive_aggs(client, url: str) -> list[dict]:
    """Follow Massive/Polygon ``next_url`` pagination, returning ALL raw
    result dicts across pages.

    Single-page responses silently truncate large windows (documented in
    _fetch_intraday_massive). The delta path needs the SAME loop or
    multi-day / multi-month gaps never fully backfill — the asymmetry
    that let cold-stale intraday entries appear "stuck" weeks back.
    """
    out: list[dict] = []
    for _page in range(20):  # 20 × 50000 safety cap, same as full-fetch
        data = client._get(url)
        out.extend(data.get("results") or [])
        nxt = data.get("next_url")
        if not nxt:
            break
        sep = "&" if "?" in nxt else "?"
        url = f"{nxt}{sep}apiKey={client._api_key}"
    return out


def _fetch_intraday_fmp(ticker: str, tf: str, max_bars: int) -> list[dict]:
    """Fetch intraday bars from FMP (paid tier). Reliable, no rate limits."""
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    import os, urllib.request
    fmp_key = os.environ.get("FMP_API_KEY", "")
    if not fmp_key:
        return []
    interval_map = {'1': '1min', '5': '5min', '15': '15min', '30': '30min', '60': '1hour'}
    interval = interval_map.get(tf)
    if not interval:
        return []
    try:
        url = f"https://financialmodelingprep.com/stable/historical-chart/{interval}?symbol={ticker.upper()}&apikey={fmp_key}"
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            import json as _json
            data = _json.loads(resp.read().decode("utf-8"))
        if not isinstance(data, list) or not data:
            return []
        # CRITICAL: FMP's `date` field is Eastern Time text ("2026-05-22 15:30:00"
        # = 3:30 PM ET), NOT UTC. The prior code did a naive strptime + .timestamp(),
        # which on a UTC-clock container (Railway default) interprets the wall-clock
        # as UTC and shifts every bar by the full ET-UTC offset (4h EDT / 5h EST).
        # Net effect when FMP fired as a fallback: the entire RTH session landed
        # in the wrong hourly buckets, the afternoon (13-16 ET) ended up labelled
        # as morning (09-12 ET), and the real afternoon timestamps held either
        # nothing or stale data — chart visibly "cut off at noon" on most stocks.
        # Anchor to ET explicitly so `.timestamp()` produces the correct UTC unix.
        _ET_FMP = _ZI("America/New_York")
        bars = []
        for bar in reversed(data):  # FMP returns newest first
            try:
                dt = datetime.strptime(bar["date"], "%Y-%m-%d %H:%M:%S").replace(tzinfo=_ET_FMP)
                bars.append({
                    "t": int(dt.timestamp()),
                    "o": _px(bar["open"]),
                    "h": _px(bar["high"]),
                    "l": _px(bar["low"]),
                    "c": _px(bar["close"]),
                    # ⛔ `int(bar.get("volume", 0))` raised TypeError on a present-but-null
                    # volume — not caught below, so ONE null bar emptied the whole payload.
                    "v": _safe_volume(bar.get("volume")),
                })
            except (KeyError, ValueError, TypeError):
                continue
        from api.services import intraday_grid as _grid
        return _grid.normalize(tf, bars)[-max_bars:]
    except Exception as _e:
        _note_provider_fault(_e)
        import logging as _log
        _log.getLogger(__name__).warning(
            f"[bars] _fetch_intraday_fmp {ticker} tf={tf} failed: {type(_e).__name__}: {_e}"
        )
        return []


def _fetch_intraday_yfinance(ticker: str, tf: str, max_bars: int) -> list[dict]:
    """Fetch intraday bars from yfinance (fallback). Includes premarket + after-hours."""
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    from api.services.yfinance_pool import fetch_history as _yf_fetch
    from concurrent.futures import TimeoutError as _YfTimeout
    config = _YF_CONFIG.get(tf)
    if not config:
        return []
    yf_sym = _YF_TICKERS.get(ticker.upper(), ticker.upper())
    try:
        # Bounded pool + hard timeout. A hung yfinance call would otherwise
        # hold the calling thread for minutes; the pool caps damage at
        # YFINANCE_POOL_WORKERS leaked threads max, and the timeout makes
        # this fetch_intraday_yfinance call return promptly so the caller's
        # fallback chain (Massive → FMP → yfinance) stays responsive.
        df = _yf_fetch(
            yf_sym,
            period=config["period"], interval=config["interval"],
            prepost=True,  # Include premarket (4-9:30 AM) + after-hours (4-8 PM)
            # ⛔ SAME BASIS AS MASSIVE (`adjusted=true` = SPLIT-only). yfinance's
            # default `auto_adjust=True` also back-adjusts DIVIDENDS, so a fallback
            # answer landed on a different price scale than the Massive rows around
            # it — a small cliff at every seam. Yahoo's raw OHLC is split-adjusted.
            auto_adjust=False,
        )
        if df is None or df.empty:
            return []
        # Do NOT strip the timezone — it's the same trap that bit FMP.
        # A naive Timestamp.timestamp() interprets wall-clock in the host's
        # local TZ; on Railway (UTC) that shifts every bar by the full ET
        # offset. For tz-aware Timestamps, .timestamp() returns the proper
        # UTC unix-seconds regardless of host TZ. If yfinance ever returns
        # naive data (some edge tickers), assume ET — that matches Yahoo's
        # documented intraday convention for US equities.
        _ET_YF = _ZI("America/New_York")
        bars = []
        # ⛔ (review of #3342, F1) THE PADDING DROP IS FOR TRADED SYMBOLS ONLY. For an index / crypto Yahoo is the primary
        # source and reports Volume 0 on EVERY row, so a quiet real bar there is flat at v=0: never dropped for a
        # yfinance-only or remapped symbol, a '^' index, or a payload with no nonzero volume at all.
        _vol_any = False
        try:
            _vol_any = bool((df["Volume"].fillna(0) > 0).any())
        except Exception:  # noqa: BLE001 - no volume column: a zero-volume instrument
            _vol_any = False
        _tu = ticker.upper()
        # ...and never for a symbol whose session is not the equity session (crypto '-USD', futures '=F', FX '=X',
        # any other non-equity yfinance form): their "outside hours" is not ours (review of #3342, H1)
        # ('-' alone is an equity share class in Yahoo's form, BRK-B: kept in scope)
        _foreign = "=" in yf_sym or yf_sym.upper().endswith(("-USD", "-USDT", "-EUR", "-GBP", "-BTC"))
        _drop_pads = (_vol_any and not _tu.startswith("^") and _tu not in _YF_TICKERS and not _foreign
                      and not yf_sym.startswith("^") and not _is_yf_only_symbol(_tu))
        _prev_c = None
        for ts, row in df.iterrows():
            if getattr(ts, "tzinfo", None) is None:
                # pandas Timestamp lacks `.replace`; use tz_localize on the value
                ts = ts.tz_localize(_ET_YF)
            try:
                o, h, l, c = (float(row["Open"]), float(row["High"]),
                              float(row["Low"]), float(row["Close"]))
            except (KeyError, TypeError, ValueError):
                continue
            if any(x != x for x in (o, h, l, c)):   # NaN row (Yahoo pads gaps): skip, never crash
                continue
            # ⛔ (2026-11-29) YAHOO PADS AN EXTENDED-HOURS INTERVAL THAT HAD NO TRADE with a flat bar AT THE PREVIOUS
            # CLOSE and Volume 0. It carries no information, and written add-only it filled every bucket Massive leaves
            # empty (5,660 such 15m/30m/60m rows on 15 sampled series, 2026-08..11, all pre/post-market): fake bars on a
            # member's chart. Dropped at every tf, OUTSIDE 09:30-16:00 ET only (F1), and only when flat at the previous
            # raw row's close (F2). A flat bar with volume, or at another price, stays.
            prev_c, _prev_c = _prev_c, c
            if (_drop_pads and prev_c is not None and o == h == l == c == prev_c
                    and _safe_volume(row.get("Volume")) == 0):
                _m = ts.astimezone(_ET_YF)
                # the REGULAR session by the calendar (H1): 13:00 on an early close, where 13:00-15:59 is the half-day
                # gap halfday_gap fills from trades add-only, so a pad there would block the real bar
                _close = _session_close_minutes(int(_m.strftime("%Y%m%d")))
                if not (570 <= _m.hour * 60 + _m.minute < _close):
                    continue
            bars.append({
                "t": int(ts.timestamp()),  # unix seconds (UTC), tz-correct
                "o": _px(o),
                "h": _px(h),
                "l": _px(l),
                "c": _px(c),
                # ⛔ `int(row.get("Volume", 0))` raised ValueError on a NaN volume and the
                # outer except emptied the WHOLE payload over one padded row.
                "v": _safe_volume(row.get("Volume")),
            })
        # ⛔ YAHOO'S LIVE ROW IS STAMPED AT THE LAST TRADE, NOT THE BUCKET START. While an
        # interval is forming Yahoo returns it as a separate last row (e.g. 16:35:50 on 5m);
        # yfinance folds it in only when the bucket already has a row, which thin
        # post-market buckets often lack. Persisted add-only, it sat next to the Massive
        # 16:35:00 row as an extra candle (prod 2026-11-10). Fold it onto the grid here.
        from api.services import intraday_grid as _grid
        bars = _grid.normalize(tf, bars)
        return bars[-max_bars:]
    except Exception as _e:
        _note_provider_fault(_e)
        import logging as _log
        _log.getLogger(__name__).warning(
            f"[bars] _fetch_intraday_yfinance {ticker} tf={tf} failed: {type(_e).__name__}: {_e}"
        )
        return []


def _is_intraday_stale(bars: list[dict], max_age_days: int = 5) -> bool:
    """Check if intraday bars are stale (last bar older than max_age_days).

    A FRESHNESS FLOOR, not a split detector: it catches a series that STOPPED
    (e.g. a renamed/relisted symbol whose Massive history ends months ago). A
    split inside a fresh payload never trips it, adjusted or not -- measured in
    tests/test_intraday_split_is_not_staleness.py (TERM-055). Split detection is
    `bars_sanitize.unadjusted_splits` (D/W/M), asked of an intraday series' per-session
    closes by `bars_sanitize.intraday_unadjusted_splits` (TERM-055) -- which DETECTS an
    intraday cliff for the adjustment-basis label; nothing heals one on the serve path.
    5-day window handles 3-day holiday weekends (Thu close → Mon = ~4 days).

    ⭐ THE MODULE'S CLOCK, `_time.time()` — the one every other decision here reads and
    every rail pins. ⚰️ It read `datetime.utcnow().timestamp()`: the wall clock, behind the
    seam, so `tests/test_bar_contract.py` (fixture day 2026-11-11) went red on its own at
    2026-11-16 15:05 UTC, when its rows turned 5 days old by the WALL clock while the pinned
    clock said minutes. The heal then persisted nothing, sealed nothing, and every
    `complete_through` read None — red on a date, not a commit. `utcnow()` is naive, and
    `.timestamp()` reads a naive datetime as LOCAL time, so off a UTC host it was also wrong
    by the UTC offset (6 h on a Central-time box); on a UTC host the two are the same instant.
    """
    if not bars:
        return True
    last_ts = bars[-1]["t"]  # unix seconds
    age_days = (_time.time() - last_ts) / 86400
    return age_days > max_age_days


# ── Which provider answered the last intraday fetch ON THIS THREAD ────────────
# `fetch_with_validation` returns a bare bar list, and every persist site runs on the
# same thread right after the fetch — so a thread-local is the narrowest way to let
# the store tell a Massive answer from a fallback one without changing the return
# shape every caller (and test double) relies on.
_intraday_src = _threading.local()

#: Sources whose intraday answer is a FALLBACK: shallower (yfinance 1m = 7 days) and/or
#: a different session coverage (FMP RTH-only). Never "the whole history".
_FALLBACK_INTRADAY_SOURCES = frozenset({"fmp", "yfinance"})


def _set_intraday_source(source, record: bool = False) -> None:
    _intraday_src.name = source
    _intraday_src.record = record


def _stale_fetch(bars) -> bool:
    """Is the latest `fetch_with_validation` answer on this thread too old to store (`_is_intraday_stale`)? ⛔ Never when
    it carries MASSIVE's valid rows (`record`; review of #4511): a thin name's real bars are its chart however old they
    are, and refusing them left a cold ticker blank and negative-cached, where Yahoo's rows used to stand in for them.
    Nothing is claimed about what came after. The age rule stays on another vendor's answer, and on an old Massive one
    that holds a bar the validity gate refuses (that gate passes a payload half of whose bars are bad)."""
    return not bars or (_is_intraday_stale(bars) and not getattr(_intraday_src, "record", False))


def _every_bar_valid(bars) -> bool:
    pc = None
    for b in bars:
        if not _bar_validation.validate_bar(b, prior_close=pc)[0]:
            return False
        pc = b.get("c", pc)
    return True


def last_intraday_source():
    """'massive' | 'fmp' | 'yfinance' | None for the latest `fetch_with_validation`
    on the CALLING thread (None = nothing chosen / no fetch yet)."""
    return getattr(_intraday_src, "name", None)


def _last_intraday_fetch_was_fallback() -> bool:
    return last_intraday_source() in _FALLBACK_INTRADAY_SOURCES


def _payload_has_extended_hours(payload) -> bool:
    """True when ANY bar starts outside 09:30-16:00 ET (pre- or post-market).

    A multi-session Massive / yfinance(prepost) answer for any traded name carries
    04:00-20:00 bars; an FMP answer with none is the RTH-only series."""
    et = _ZI("America/New_York")
    if isinstance(payload, dict):
        payload = payload.get("bars")
    if not isinstance(payload, (list, tuple)):
        return True               # unknown shape: abstain (never demote on a guess)
    for b in payload:
        try:
            dt = datetime.fromtimestamp(int(b["t"]), et)
        except (KeyError, TypeError, ValueError, OverflowError, OSError):
            return True           # unreadable bar: abstain
        m = dt.hour * 60 + dt.minute
        if m < 570 or m >= 960:
            return True
    return False


def _put_fetched_intraday(ticker: str, tf: str, bars: list) -> int:
    """Persist a FULL intraday fetch. A fallback answer is ADD-ONLY: it may fill rows
    the store lacks but never overwrites a Massive row (different volume basis, and an
    RTH-only FMP series would otherwise replace good bars with its own)."""
    if _last_intraday_fetch_was_fallback():
        return _put_bars_bounded(ticker, tf, bars, date_tf=False, on_conflict="ignore")
    return _put_bars_bounded(ticker, tf, bars, date_tf=False)


def _row_key(b: dict, date_tf: bool) -> int:
    """The stored integer key of a bar handed to put_bars: unix seconds intraday, YYYYMMDD for D / W / M."""
    return int(str(b["t"]).replace("-", "")) if date_tf else int(b["t"])


def _stored_same(held: tuple, image: tuple) -> bool:
    """Is `image` (put_bars' stored image of a bar, `bars_sqlite.stored_image`) the stored row `held` (o, h, l, c, v)
    again: the very values, or the same bar told apart only below the grain (`bars_sqlite._restates`, which put_bars
    keeps as it is)? Either way, writing it changes nothing."""
    try:
        if all(a == b for a, b in zip(held[:4], image[:4])) and int(held[4] or 0) == int(image[4] or 0):
            return True
    except (TypeError, ValueError):
        return False
    return _sqlite._restates(held, image)


def _split_inside(ticker_up: str, tf: str, rows: list, *, date_tf: bool, add_only: bool):
    """(no-ops, fills, rewrites) of `rows`, all keyed INSIDE the stored span, from ONE read of the stored rows from the
    oldest of them, made OUTSIDE the write lock (which also brings in the pages the write then touches):
      * a no-op: a key the store holds that the write leaves as it is. That is any held key of an add-only write
        (`on_conflict="ignore"`, an `AddOnlyBar`), the very values (a twin), or the same bar below the grain (put_bars'
        own restatement rule). Counted, never written;
      * a fill: a key the store does not hold (a hole inside the span; no row anyone holds is replaced);
      * a rewrite: a stored row that changes (a correction).
    D / W / M rows are read EXACTLY AS STORED (`bars_corrections.raw_reads`): the read door's corrected values are not
    what the row holds. Any doubt (an unreadable row or store): (0, [], every row as a rewrite), which is the one
    transaction, as before."""
    try:
        lo = min(_row_key(b, date_tf) for b in rows)
        if date_tf:
            from api.services import bars_corrections as _cor
            with _cor.raw_reads():
                stored = _sqlite.get_bars_since(ticker_up, tf, lo - 1)
        else:
            stored = _sqlite.get_bars_since(ticker_up, tf, lo - 1)
        held = {int(r[0]): tuple(r[1:6]) for r in stored}
        noop, fills, rewrites = 0, [], []
        for b in rows:
            h = held.get(_row_key(b, date_tf))
            if h is None:
                fills.append(b)
            elif add_only or isinstance(b, _sqlite.AddOnlyBar) or _stored_same(h, _sqlite.stored_image(b)):
                noop += 1
            else:
                rewrites.append(b)
        return noop, fills, rewrites
    except Exception:  # noqa: BLE001 - unknown: every row, in one transaction
        return 0, [], list(rows)


def _adjacent_first(rows: list, first, last, date_tf: bool = False) -> list:
    """⭐ A SLICED WRITE OF ONE SERIES NEVER SHOWS A READER A HOLE OR AN ISLAND (2026-12-22, review of #6038 Q1). `rows`
    in the order its slices go in, given the stored series' first and last key: the rows NEWER than the stored tail,
    oldest first (the series grows forward); then the rows INSIDE the stored span (hole fills, repairs), newest first
    (the contiguous tail a reader serves, `read_newest`, grows into them); then the rows OLDER than the stored head,
    newest first (it grows backward). An empty store (`first`/`last` None): newest first. So between two slices the
    store holds what it held plus a contiguous run beside it: never an island below a gap that a reader's depth count
    (`_stored_n`) takes for history it cannot serve, and never a fresh hole. Ascending order (the deep fill's, until
    now) wrote its OLDEST rows first: an island below the stored head until the last slice."""
    keyed = [(_row_key(b, date_tf), b) for b in rows]
    if first is None or last is None:
        return [b for _k, b in sorted(keyed, key=lambda kb: -kb[0])]
    newer = sorted((kb for kb in keyed if kb[0] > last), key=lambda kb: kb[0])
    inside = sorted((kb for kb in keyed if first <= kb[0] <= last), key=lambda kb: -kb[0])
    older = sorted((kb for kb in keyed if kb[0] < first), key=lambda kb: -kb[0])
    return [b for _k, b in newer + inside + older]


def _put_bars_bounded(ticker: str, tf: str, rows: list, *, date_tf: bool = False,
                      on_conflict: str = "replace") -> int:
    """⭐ A BACKGROUND WRITE THAT NEVER HOLDS THE STORE WRITE LOCK LONG IN MARKET HOURS (2026-12-14; rth_write_budget
    `in_market_hours`, its WHY: `_bg_delta` held it 4.9-9.4 s, `_local_tail_repair` 5.3 s, `_put_fetched_intraday`
    0.6-1.9 s, each in ONE transaction while live pushes and member reads waited). (2026-12-22) AT EVERY HOUR
    (`rth_write_budget.slice_writes`: a members' cold-ticker run at 01:00 ET saw this write hold the lock 7.3 s in one
    transaction, outside market hours). Not slicing (BARS_WRITE_SLICE_ALL_HOURS=0 outside market hours), or a write of
    at most SLICE_FIRST_ROWS rows: ONE put_bars, exactly as before. Otherwise the rows go by where they land against the
    stored series (its first and last key):
      * rows INSIDE the stored span, split by ONE read outside the lock (`_split_inside`; D / W / M read as stored):
          - a row the write leaves as it is (a twin, the same bar below the grain, a held key of an add-only write):
            a no-op, not written (counted as accepted, as put_bars counts it);
          - the REWRITES, with any fills beside them: ONE transaction, so a correction (a split re-basis, a restated
            bar) is never seen half applied;
          - FILLS with no rewrite beside them (keys the store lacks; nothing anyone holds is replaced): slices, NEWEST
            first (2026-12-22, review of #6038 Q1: the contiguous tail a reader serves grows into them; oldest first
            left the newest hole open until the last slice);
      * rows NEWER than the stored tail: slices, oldest first (the series grows forward, contiguous), BEFORE the fills;
      * rows OLDER than the stored head (every row, on an empty store): slices, newest first (it grows backward, never
        an island).
    (2026-12-17) WHY THE SPLIT. bars-api with BARS_DERIVE_FROM_BASE=1, 12:45Z (07:45 ET): five holds of 0.9-6.9 s, all
    `_put_bars_bounded_now`'s inside-span transaction, beside a 5,399-row QQQ D re-fetch. D / W / M compared nothing
    (their reads pass the read door), so a re-fetch of a whole daily history rewrote every row of it in one transaction,
    unchanged rows too. An add-only write (`_saved_base_derivation`'s 15m the store lacks, a fallback answer) inside the
    span went in one transaction as well, though it replaces nothing.
    Each slice is sized from the last one's measured hold toward SLICE_TARGET_S (`next_slice_rows`), with
    `bars_sqlite.between_write_slices()` between two (the market-hours rest, and the lock to a writer already
    waiting). Slices bump `rev` only; the write makes ONE history bump (`bump_history_once`), marked
    before the first slice so a hard kill still owes it (rth_write_budget, N1). Returns the rows accepted, as put_bars.
    (2026-12-17) A BACKGROUND caller's write (the warm loops and the pre-warm: `set_background_caller`) gives way to a
    live push before each of its transactions (`rth_write_budget.bulk_writes`); a member's request never does."""
    if _is_background_caller() and _rth.bulk_writer() is None:
        with _rth.bulk_writes("put_bars_bounded"):
            return _put_bars_bounded_now(ticker, tf, rows, date_tf=date_tf, on_conflict=on_conflict)
    return _put_bars_bounded_now(ticker, tf, rows, date_tf=date_tf, on_conflict=on_conflict)


def _put_bars_bounded_now(ticker: str, tf: str, rows: list, *, date_tf: bool, on_conflict: str) -> int:
    kw = {"date_tf": date_tf}
    if on_conflict != "replace":
        kw["on_conflict"] = on_conflict
    if not rows or not _rth.slice_writes() or len(rows) <= _rth.SLICE_FIRST_ROWS:
        return _sqlite.put_bars(ticker, tf, rows, **kw) if rows else 0
    tu = ticker.upper()
    try:
        keyed = [(_row_key(b, date_tf), b) for b in rows]
        first, last = _sqlite.get_first_ts(tu, tf), _sqlite.get_last_ts(tu, tf)
    except Exception:  # noqa: BLE001 - an unreadable key or store: the one write, as before
        return _sqlite.put_bars(ticker, tf, rows, **kw)
    if first is None or last is None:
        inside, newer, older = [], [], [b for _k, b in sorted(keyed, key=lambda kb: -kb[0])]
    else:
        inside = [b for _k, b in sorted((kb for kb in keyed if first <= kb[0] <= last), key=lambda kb: kb[0])]
        newer = [b for _k, b in sorted((kb for kb in keyed if kb[0] > last), key=lambda kb: kb[0])]
        older = [b for _k, b in sorted((kb for kb in keyed if kb[0] < first), key=lambda kb: -kb[0])]
    n = 0
    correction, fills = [], []
    if inside:
        noop, fills, rewrites = _split_inside(tu, tf, inside, date_tf=date_tf, add_only=on_conflict == "ignore")
        n += noop
        if rewrites:                                  # a correction: its fills go with it, never seen half applied
            correction = sorted(rewrites + fills, key=lambda b: _row_key(b, date_tf))
            fills = []
        fills = sorted(fills, key=lambda b: -_row_key(b, date_tf))   # newest hole first (Q1)
    if not newer and not older and (not fills or (not correction and len(fills) <= _rth.SLICE_FIRST_ROWS)):
        one = correction or fills                     # one transaction: put_bars' own history bump, as before
        return n + (_sqlite.put_bars(ticker, tf, one, **kw) if one else 0)
    acc: dict = {}
    _rth.mark_pending_bump(acc, tu, tf, min(k for k, _b in keyed))
    size = _rth.SLICE_FIRST_ROWS
    try:
        parts = 0
        for group, one in ((correction, True), (newer, False), (fills, False), (older, False)):
            i = 0
            while i < len(group):
                part = group if one else group[i:i + size]
                if parts:
                    _sqlite.between_write_slices()     # the market-hours rest; a writer already waiting goes first
                mark = _rth.hold_mark()               # what the slice HELD, never its waits (review of #6038, M1)
                n += _sqlite.put_bars(ticker, tf, part, history_acc=acc, **kw)
                if not one:
                    size = _rth.next_slice_rows(len(part), _rth.held_since(mark))
                i += len(part)
                parts += 1
    finally:
        if acc:
            _sqlite.bump_history_once(acc)
    return n


def _payload_last_session_yyyymmdd(payload) -> int:
    """ET date (YYYYMMDD int) of the last bar in an intraday payload, or 0.

    Used to decide whether a validated payload is fresh enough (reaches the
    expected latest session) or merely valid-but-lagging — the signal that
    drives fetch_with_validation's staleness escalation."""
    if not payload:
        return 0
    try:
        dt = datetime.fromtimestamp(payload[-1]["t"], tz=_ZI("America/New_York"))
        return int(dt.strftime("%Y%m%d"))
    except Exception:
        return 0


def _last_known_close(ticker: str, tf: str) -> float | None:
    """Return the most recent close stored in SQLite for (ticker, tf), or None.

    Used as the seeding ``prior_close`` for ``fetch_with_validation`` so the
    very first bar of a fresh fetch can be sanity-checked against history.
    Defensive: any failure (table missing, locked DB, etc.) returns None.
    """
    try:
        rows = _sqlite.get_bars(ticker.upper(), tf, 1)
        if rows:
            # rows = [(ts, o, h, l, c, v)] — index 4 is close.
            return float(rows[0][4])
    except Exception:
        pass
    return None


# A payload that EXTENDS history (starts before the oldest stored row) and disagrees with
# the stored rows it overlaps on at least this share of shared timestamps (>2% close apart)
# is another company (a reused symbol) or another price basis: refused, never stored.
_OVERLAP_MISMATCH_SHARE = 0.5
_OVERLAP_MIN_SHARED = 5
# Only the stored rows of the newest this-many ET sessions are compared (see below).
_OVERLAP_RECENT_SESSIONS = 2


# The newest bars of a payload that must agree with the stored anchor (see `_desc_chain_valid`).
_ANCHOR_AGREE_BARS = 10


def _desc_chain_valid(bars, anchor, step_s=None) -> bool:
    """The chained per-bar check run NEWEST → OLDEST. Each bar's CLOSE is compared to the next-newer bar's OPEN
    (the bar is handed to `validate_bar` with o/c swapped, so the same rules apply mirrored). ≥
    `_PARTIAL_VALIDATION_THRESHOLD` valid passes — the threshold `_payload_passes_validation` uses.

    ⭐ (2026-12-07) THE REFERENCE WALKS BACK ACROSS EVERY BAR, valid or not: each step is judged against its
    NEIGHBOUR. It used to move only across valid bars, so one refused bar (a thin ticker's 300-share bar 6% from its
    neighbour) froze the reference; the price then drifted away from it and every older bar failed against a price
    weeks newer. Production 2026-12-07: the whole intraday history of thin tickers was refused on every fetch with
    the newest bar EQUAL to the stored close (CDLR, GMM, QH, HCAI, EYPT, DOX 15m); on real bars the frozen walk
    passed 38-43% of CDLR/DOX and the neighbour walk 100%.
    "Agrees with today" is asked separately and first: at least half of the newest `_ANCHOR_AGREE_BARS` closes are
    within the deviation limit (50%) of `anchor` (the stored close), so a payload on another price basis is still
    refused whole, and one phantom newest bar is not. The 5% low-volume rule is a NEIGHBOUR rule and is not asked of
    the anchor: the stored close can be days old, and a thin ticker 12% from it is an ordinary gap (production
    2026-12-07: HOOC, MPWC, EHCC, CPU, CRUC refused all session for it).

    ⭐ (2026-12-19) THE LOW-VOLUME RULE IS ASKED ONLY OF AN ADJACENT NEIGHBOUR. With `step_s` (the tf in seconds) a
    bar whose next-newer bar is more than one bucket later is judged without the 5% low-volume rule: hours or days
    without a print are not a neighbour, and a 100-share print 5% from the last one a day earlier is how a thin
    warrant trades. Production 2026-12-18: every ARCLW 15m answer (a $0.07 warrant, 100-share prints days apart, all
    real) was refused, the store held 3 rows of Massive's 80; RFAIR and GTERW 5m the same. The 50% deviation, the
    wide-bar rule and the anchor check still apply to every bar, and adjacent buckets keep the low-volume rule.
    `step_s=None` keeps the old rule on every bar."""
    rows = [b for b in bars if isinstance(b, dict)]
    if not rows:
        return False
    if anchor is not None and anchor > 0:
        head = rows[-_ANCHOR_AGREE_BARS:]
        agree = 0
        for b in head:
            try:
                if abs(float(b.get("c")) - anchor) / anchor <= _bar_validation._DEVIATION_THRESHOLD:
                    agree += 1
            except (TypeError, ValueError):
                pass
        if agree * 2 < len(head):
            return False
    pc = anchor
    valid = 0
    newer_t = None                         # the next-newer bar's time (None: the anchor is the reference)
    for bar in reversed(rows):
        t = bar.get("t") if isinstance(bar.get("t"), (int, float)) else None
        adjacent = step_s is None or (newer_t is not None and t is not None and newer_t - t <= step_s)
        ok, _ = _bar_validation.validate_bar(dict(bar, o=bar.get("c"), c=bar.get("o")), prior_close=pc,
                                             low_volume_threshold=None if adjacent else 0)
        newer_t = t
        if ok:
            valid += 1
        nxt = bar.get("o")
        if isinstance(nxt, (int, float)) and nxt > 0:
            pc = nxt
    return (valid / len(rows)) >= _PARTIAL_VALIDATION_THRESHOLD


def _overlap_disagrees(ticker: str, src_tf: str, bars) -> bool:
    """True when `bars` extends stored history and disagrees WHOLESALE with the stored
    rows of the NEWEST `_OVERLAP_RECENT_SESSIONS` stored sessions (see
    `_OVERLAP_MISMATCH_SHARE`). A payload that only refreshes the stored range (a tail /
    delta fetch) is not judged here — a provider re-adjustment of recent bars must still
    be able to land.

    ⛔ ONLY THE NEWEST STORED SESSIONS ARE THE REFERENCE (review of #1116). Intraday split
    heal detects and logs only, so after a split the OLDER stored rows stay on the pre-split
    basis; comparing a split-adjusted deep payload against them refused exactly the
    history that corrects them. The newest sessions are on today's basis (the same anchor
    the backward chain starts from): a reused symbol or a wrong-basis payload disagrees
    there and is refused; a split-adjusted payload agrees there and overwrites the stale
    pre-split rows."""
    try:
        first_t = int(bars[0]["t"])
        last_t = int(bars[-1]["t"])
        stored_first = _sqlite.get_first_ts(ticker.upper(), src_tf)
        if stored_first is None or first_t >= int(stored_first):
            return False
        per_day = (16 * 60) // max(1, int(src_tf))
        recent = _sqlite.get_bars(ticker.upper(), src_tf, per_day * (_OVERLAP_RECENT_SESSIONS + 1))
        et = _ZI("America/New_York")
        days = sorted({datetime.fromtimestamp(int(r[0]), et).date() for r in recent})[-_OVERLAP_RECENT_SESSIONS:]
        keep = set(days)
        stored = {int(r[0]): float(r[4]) for r in recent
                  if int(r[0]) <= last_t and datetime.fromtimestamp(int(r[0]), et).date() in keep}
        shared = mism = 0
        for b in bars:
            sc = stored.get(int(b.get("t", -1)))
            c = b.get("c")
            if sc is None or not isinstance(c, (int, float)) or sc == 0:
                continue
            shared += 1
            if abs(float(c) - sc) / abs(sc) > 0.02:
                mism += 1
        return shared >= _OVERLAP_MIN_SHARED and mism / shared >= _OVERLAP_MISMATCH_SHARE
    except Exception:
        return False


# ⭐ (2026-12-07) THE ANCHOR MUST BE NEAR THE PAYLOAD'S NEWEST BAR. The chain below takes the stored tail's close as
# "today". A tail weeks old is not today: once the price is 5% away from it every bar under 1,000 shares fails the
# low-volume gate against it (50% away: every bar), the payload is refused, nothing is stored and the tail stays
# stale, so every later fetch meets the same anchor. Production 2026-12-07: seven liquid tickers were served intraday
# bars ending weeks to months ago beside a current daily, with "all sources failed validation" logged on every fetch.
# A stored close this far (or less) before the payload's newest bar may speak for it: a long weekend plus a holiday.
_ANCHOR_NEAR_S = int(float(_os.environ.get("BARS_ANCHOR_NEAR_DAYS", "5")) * 86400)


def _payload_anchor(ticker: str, src_tf: str, anchor_tfs, bars):
    """The stored close the backward chain starts from, or None: the newest stored row of `src_tf` (then of each of
    `anchor_tfs`) when it is within `_ANCHOR_NEAR_S` of the payload's newest bar; else the stored DAILY's newest
    close when its date is; else None (the chain starts at the payload's own newest bar, and `_overlap_disagrees`
    still refuses another basis). Never raises."""
    try:
        newest = int(bars[-1]["t"])
    except Exception:                      # noqa: BLE001
        newest = None
    t_up = str(ticker).upper()
    for tf_ in (src_tf, *anchor_tfs):
        try:
            rows = _sqlite.get_bars(t_up, tf_, 1)
        except Exception:                  # noqa: BLE001
            rows = None
        if not rows:
            continue
        try:
            # (a payload that ends AT or BEFORE the stored tail, a deep scroll-back answer, keeps the tail as its anchor)
            if newest is None or newest - int(rows[0][0]) <= _ANCHOR_NEAR_S:
                return float(rows[0][4])
        except Exception:                  # noqa: BLE001
            return None
        break                              # a stale tail: the daily below, never an older derived series
    else:
        return None                        # nothing stored at all: no anchor, as before
    try:
        day = _sqlite.get_bars(t_up, "D", 1)
        if day:
            ymd = int(day[0][0])
            d_end = datetime(ymd // 10000, ymd // 100 % 100, ymd % 100, tzinfo=timezone.utc).timestamp() + 86400
            if abs(newest - d_end) <= _ANCHOR_NEAR_S:
                return float(day[0][4])
    except Exception:                      # noqa: BLE001
        pass
    return None


def _intraday_payload_valid(ticker: str, src_tf: str, payload, anchor_tfs=()) -> bool:
    """THE validity question for an intraday provider payload (`fetch_with_validation`'s
    `validate_for`).

    ⛔⛔ CHAINED FROM TODAY, WALKING BACKWARD (2026-11-11, review of #1116). The old
    ascending check was seeded with the NEWEST stored close and started at the payload's
    OLDEST bar: a deep (scroll-back) payload starting months back failed the 50% gate on
    every bar until the price came back within 50% of today, so Massive's whole deep answer
    was rejected for any stock that had moved > 50% (production 2026-11-11: `bars=32000`
    added no depth on 60m for 14 of 21 names). Seeding with "the bar before the payload"
    fixed that but left a deep payload with NOTHING to agree with. Walking newest → oldest
    from the stored close keeps the "agrees with today" anchor AND accepts any real long
    move (each step is checked against its neighbour). And a payload that extends history
    but disagrees wholesale with the stored rows it overlaps is refused, so a reused symbol
    or a different price basis can never overwrite good rows."""
    bars = _extract_bars(payload)
    bars = [b for b in (bars or []) if isinstance(b, dict) and isinstance(b.get("t"), (int, float))]
    if not bars:
        return False
    anchor = _payload_anchor(ticker, src_tf, anchor_tfs, bars)
    # (2026-12-07) a payload that HAD bars and is refused says which rule refused it: "all sources failed validation"
    # alone could not tell a refusal from an empty answer (TCBI, KOYN: stale beside a current daily, cause not known)
    if not _desc_chain_valid(bars, anchor, step_s=int(src_tf) * 60 if str(src_tf).isdigit() else None):
        _note_refused(ticker, src_tf, "chain", bars, anchor)
        return False
    if _overlap_disagrees(ticker, src_tf, bars):
        _note_refused(ticker, src_tf, "overlap", bars, anchor)
        return False
    return True


def _note_refused(ticker, src_tf, rule, bars, anchor) -> None:
    """One log line for a refused intraday payload. Never raises."""
    try:
        import logging as _lg
        _lg.getLogger(__name__).warning(
            "[bars-refused] %s tf=%s rule=%s bars=%d newest_t=%s newest_c=%s anchor=%s",
            ticker, src_tf, rule, len(bars), bars[-1].get("t"), bars[-1].get("c"), anchor)
    except Exception:                      # noqa: BLE001 - a log line only
        pass


def _saved_base_derivation(ticker: str, tf: str, bars_src: list, max_bars: int):
    """(BARS_DERIVE_FROM_BASE=1) The full-history 30m / 60m fetch SAVES the 15m it read, then answers the 30m / 60m
    derived from the STORED base (one rule: `rederive_span` over the range read, then `_derive_from_stored_base`), so
    the store never holds a 30m / 60m bucket its own 15m does not explain. None: the switch is not on, the answer came
    from a fallback source (never written over a Massive row: `_put_fetched_intraday`), or the stored 15m ends before
    the answer begins (writing it would leave an interior hole the 15m tail repair can no longer see, review #1090 F3);
    the caller then resamples the answer in memory as before."""
    if derive_mode() != "on" or not bars_src or _last_intraday_fetch_was_fallback():
        return None
    import logging as _log
    try:
        first = int(bars_src[0]["t"])
        base_last = _sqlite.get_last_ts(ticker, _DERIVED_BASE_TF)
        if base_last is not None and int(base_last) < first:
            return None
        # ⛔ ONLY THE 15m THE STORE LACKS (block above `DERIVE_WRITE_ROWS`): the vendor's answer over a stored 15m
        # undid the rule's own and queued the whole history again on every fetch. The write's own hook queues exactly
        # the rows written (the 30m / 60m above them); sliced in market hours like every background write.
        held = {int(r[0]) for r in _sqlite.get_bars_since(ticker, _DERIVED_BASE_TF, first - 1)}
        lacking = [b for b in bars_src if int(b["t"]) not in held]
        if lacking:
            _put_bars_bounded(ticker, _DERIVED_BASE_TF, lacking, date_tf=False, on_conflict="ignore")
        return _derive_from_stored_base(ticker, tf, _derived_bucket_start(tf, first))[-max_bars:]
    except Exception as e:                 # noqa: BLE001 — the in-memory resample, as before
        _log.getLogger(__name__).warning("[bars] %s tf=%s: the 15m was not saved first: %s", ticker, tf,
                                         type(e).__name__)
        return None


def _fetch_intraday(ticker: str, tf: str, max_bars: int) -> list[dict]:
    """Fetch intraday bars — routes the Massive → FMP → yfinance source chain
    through ``fetch_with_validation`` so corrupt primary payloads automatically
    fall through to the next source instead of being persisted.

    tf='60' is special: internally uses 15-min bars resampled to the
    ``SIXTY_MIN_GRID`` (TradingView: 9:30-10:30 ... 15:30-16:00) so the chart
    matches TradingView in RTH mode. tf='30' is likewise resampled from 15-min. We still resample
    here, but the underlying 30-min fetch goes through fetch_with_validation
    (which itself iterates Massive → FMP → yfinance with per-bar validation).
    """
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    import logging as _log
    _logger = _log.getLogger(__name__)
    _set_intraday_source(None)    # never inherit a previous fetch's source on this thread
    prior_close = _last_known_close(ticker, tf)

    def _valid15(payload, _t=ticker, _tf=tf):      # 30m/60m: validated on their 15m source
        return _intraday_payload_valid(_t, "15", payload, anchor_tfs=(_tf,))

    def _valid(payload, _t=ticker, _tf=tf):
        return _intraday_payload_valid(_t, _tf, payload)
    # Latest session that should have bars — drives staleness escalation so a
    # valid-but-lagging Massive payload yields to a fresher FMP/yfinance one.
    expected_session = _expected_latest_session_yyyymmdd()

    if tf == "60":
        # Resample hourly from 15-MINUTE bars, NOT 30-minute. Massive's native
        # 30-min aggregate is intermittently sparse for even the most liquid names
        # — it drops individual half-hour bars that the 5m/15m feeds carry in full
        # (verified 2026-07-14: QQQ 07-08 14:00/15:00, 07-14 12:00/14:00/15:00,
        # etc.). Because the hourly bar is a resample of those, a single dropped
        # 30m half-hour silently deletes the ENTIRE hourly candle. 15m is complete
        # across those windows AND deep enough (1000-day lookback ceiling vs 5m's
        # 365d) so there is no hourly-history regression. The lookback formula in
        # _fetch_intraday scales bars_per_day with the TF, so src=max_bars*4 of
        # 15m spans the identical calendar window that max_bars*2 of 30m did. 60m
        # is reconciliation-EXEMPT (session-anchored ≠ Polygon clock-hour), so
        # rebuilding it from a finer feed never fights the heal worker.
        src = max_bars * 4
        # fetch_with_validation handles the Massive → FMP → yfinance chain for the
        # 15-min source, applying per-bar validation at each hop.
        bars_src = fetch_with_validation(ticker, "15", src, prior_close=prior_close, expected_session=expected_session,
                                         validate_for=_valid15)
        if bars_src and not _stale_fetch(bars_src):
            saved = _saved_base_derivation(ticker, "60", bars_src, max_bars)
            if saved is not None:
                return saved
            out = _resample_derived("60", bars_src)[-max_bars:]
            _logger.warning(
                f"[bars-resample] {ticker} tf=60 src={src} validated_15m={len(bars_src)} resampled_to={len(out)}"
            )
            return out
        # Validation pipeline returned None or stale data. Do NOT fall back
        # to raw Massive — that would re-admit the exact corrupt payload
        # Plan 1's validation gate was built to reject (e.g. QQQ 6.55
        # phantom bars). Staleness checks last-bar age, not OHLC validity,
        # so corrupt-but-recent bars would silently get persisted to SQLite
        # and the in-memory cache. Return empty instead.
        _logger.warning(
            "[bars] %s 15m(for 60m): all sources failed validation, returning empty", ticker
        )
        return []

    if tf == "30":
        # Resampled from 15-MINUTE bars for the same reason as tf=60 above:
        # Massive's native 30-min aggregate is intermittently sparse (it drops
        # half-hour bars the 15m feed carries). 30 divides the 09:30 open, so the
        # clock floor IS TradingView's 30m grid on both session views.
        bars_src = fetch_with_validation(ticker, "15", max_bars * 2, prior_close=prior_close, expected_session=expected_session,
                                         validate_for=_valid15)
        if bars_src and not _stale_fetch(bars_src):
            saved = _saved_base_derivation(ticker, "30", bars_src, max_bars)
            if saved is not None:
                return saved
            return _resample_derived("30", bars_src)[-max_bars:]
        _logger.warning(
            "[bars] %s 15m(for 30m): all sources failed validation, returning empty", ticker
        )
        return []

    # 1/5/15-min: validating fetch chain
    validated = fetch_with_validation(ticker, tf, max_bars, prior_close=prior_close, expected_session=expected_session,
                                      validate_for=_valid)
    if validated and not _stale_fetch(validated):
        return validated

    # All clean sources rejected — do NOT fall back to raw Massive. That
    # would re-admit the exact corrupt payload Plan 1's validation gate was
    # built to reject (e.g. QQQ 6.55 phantom bars). Staleness checks
    # last-bar age, not OHLC validity, so a corrupt-but-recent payload
    # would silently get persisted to SQLite and the in-memory cache.
    # Return empty so the cache is not poisoned.
    _logger.warning(
        "[bars] %s tf=%s: all sources failed validation, returning empty", ticker, tf
    )
    return []


# ── Delta-fetch helpers (tiny payloads — only new bars since last stored ts) ──

def _massive_raw_to_iso(raw, ticker: str | None = None) -> list[dict]:
    """Convert raw Massive aggs (t = unix ms) to our normalized daily
    format (t = ISO date string).

    ⛔ Only NYSE sessions (2026-11-11). The provider's daily aggregate carries its own
    date, and on 2026-11-07 it carried a SATURDAY for a handful of names; copied
    through verbatim it was stored, drawn as an extra candle and summed into the week.
    The key rule has one owner: `date_bar_keys`."""
    from api.services.date_bar_keys import session_daily
    out = []
    for bar in raw:
        dt = datetime.utcfromtimestamp(bar["t"] / 1000)
        out.append({
            "t": dt.strftime("%Y-%m-%d"),
            "o": _px(bar["o"]), "h": _px(bar["h"]),
            "l": _px(bar["l"]), "c": _px(bar["c"]),
            "v": int(_bar_volume(bar)),
        })
    from api.services import bars_identity as _bid
    # another company's days under this ticker are not this ticker's rows, whoever stores them
    return _bid.first_source_own(ticker, session_daily(out, ticker))


# Hard deadline for the REQUEST-path yfinance daily tail-fill. 3.5s bounds a cold
# chart open (Massive-time + this) instead of the 20s a slow Yahoo call could
# take; the tail heals on the next poll / nightly warm. Env-tunable.
_REQUEST_YF_DAILY_TIMEOUT = float(_os.environ.get("BARS_REQUEST_YF_TIMEOUT", "3.5"))


def _no_trade(b: dict) -> bool:
    """Yahoo's row for a day without trades: one price four times, and no volume."""
    return not b.get("v") and b.get("o") == b.get("h") == b.get("l") == b.get("c")


def _fill_daily_tail_with_yf(ticker: str, massive_iso: list[dict]) -> list[dict]:
    """Fill the lagging recent tail of a Massive daily series from yfinance.

    Massive's daily aggregates lag several sessions for thin / long-tail
    names (recent SPACs, small caps — FJET froze 4 sessions back). When the
    newest Massive bar is behind the expected latest trading session, pull
    yfinance and merge: Massive wins any overlapping date (its re-fetched
    evolving bar stays authoritative), yfinance only supplies sessions
    Massive lacks. yfinance is consulted ONLY when stale, so fresh tickers
    pay ZERO latency — this is the single chokepoint that keeps every D/W/M
    path (daily/weekly/monthly · delta + cold full-fetch) accurate.

    ⛔ ONLY SESSIONS AFTER MASSIVE'S NEWEST BAR (2026-12-10). It used to fill every session of the window Massive
    lacked, and on a day a thin name did not trade Yahoo answers with the day before's price and no volume: a flat
    candle that never was. A session inside Massive's answer that Massive has no bar of is a session without trades.
    (Nor is such a flat, empty Yahoo row taken after it: `_no_trade`.)

    ``massive_iso`` is normalized daily bars (t = ISO date). Returns the
    merged, date-sorted list (a tail fill, not a full-history replacement). Callers
    slice/filter as needed.
    """
    massive_max = max((int(b["t"].replace("-", "")) for b in massive_iso), default=0)
    latest = _expected_latest_session_yyyymmdd()
    if massive_iso and massive_max >= latest:
        return massive_iso  # fresh — no fallback, no yfinance call
    # ⛔ (2026-12-20, BARS_YF_TAIL_PROOF, `daily_tail_proof`) a session after Massive's newest bar is filled only where
    # Massive's own GROUPED daily proves a lag (its bar, not Yahoo's); one it proves untraded gets no row; Yahoo only for
    # the newest session while its grouped daily is not known. (No Massive answer at all: the path below, unchanged.)
    from api.services import daily_tail_proof as _tail_proof
    _proof = _tail_proof.mode() if massive_iso else "off"
    if _proof == "on":
        def _yahoo():
            try:
                return _fetch_daily_yf(ticker, timeout=_REQUEST_YF_DAILY_TIMEOUT)
            except Exception:  # noqa: BLE001 - no Yahoo answer: the newest session waits
                return []
        try:
            got, counts = _tail_proof.tail(ticker, massive_max, latest, _yahoo, _no_trade,
                                           is_session=_is_trading_day_ymd)
        except Exception:  # noqa: BLE001 - unproven: nothing laid after Massive's answer
            got, counts = {}, {"failed": 1}
        _tail_proof.note(counts, 0)
        if not got:
            return massive_iso
        by_date = dict(got)
        for b in massive_iso:
            by_date[b["t"]] = b
        return [by_date[k] for k in sorted(by_date)]
    try:
        # REQUEST PATH: cap the Yahoo call hard. A Massive-lagging thin ticker
        # (recent SPAC / illiquid small-cap) otherwise blocked a cold chart open
        # up to 20s on this synchronous tail-fill. With the cap, a slow Yahoo call
        # simply yields Massive-only bars for the first paint (fresh minus the few
        # sessions Massive lags); the missing tail heals on a subsequent poll (the
        # delta path re-runs this) or the nightly deep warm. Live price still
        # overlays the current bar. The nightly warm / index paths keep the 20s
        # default by calling _fetch_daily_yf directly.
        yf_daily = _fetch_daily_yf(ticker, timeout=_REQUEST_YF_DAILY_TIMEOUT)
    except Exception:
        yf_daily = []
    if not yf_daily:
        return massive_iso
    by_date = {
        b["t"]: b for b in yf_daily
        if int(b["t"].replace("-", "")) > massive_max and not _no_trade(b)
    }
    if _proof == "dry":
        try:
            got, counts = _tail_proof.tail(ticker, massive_max, latest, lambda: yf_daily, _no_trade,
                                           is_session=_is_trading_day_ymd)
            _tail_proof.note(counts, sum(1 for k, b in by_date.items() if got.get(k) is not b))
        except Exception:  # noqa: BLE001 - counting only
            pass
    for b in massive_iso:
        by_date[b["t"]] = b
    out = [by_date[k] for k in sorted(by_date)]
    if not massive_iso and out:
        # ⛔ No Massive answer at all: this is yfinance's WHOLE history, unjoined (ruling 2026-11-21). Held
        # history (every session before the newest) may only fill dates the store lacks. The newest session
        # is the mutable tail (bars_sqlite.history_floor: D/W/M history is every row before the tail), so it
        # may still update, as the tail-fill always could.
        out = [_sqlite.AddOnlyBar(b) for b in out[:-1]] + out[-1:]
    return out


def _recent_daily_iso(ticker: str, days: int, far: bool = False) -> list[dict]:
    """Recent daily bars (t = ISO) over the last ``days`` calendar days from
    Massive, with a yfinance tail-fill when Massive lags. Shared by the
    daily/weekly/monthly delta paths.

    ``far`` (the newest bar held is older than the delta's usual window): an EMPTY Massive answer, which is also how an
    error reads (`get_agg_bars`), is no answer. Yahoo alone would fill the months between, the newest bar would then be
    today's, and nothing would ever look back: nothing is written, and the next read asks again."""
    from api.services.massive import get_agg_bars
    from_date = (datetime.utcnow() - timedelta(days=days)).strftime("%Y-%m-%d")
    to_date   = datetime.utcnow().strftime("%Y-%m-%d")
    massive_iso = _massive_raw_to_iso(get_agg_bars(ticker, from_date, to_date), ticker)
    if far and not massive_iso:
        return []
    return _fill_daily_tail_with_yf(ticker, massive_iso)


def _delta_days(last_ts: int, least: int, spare: int = 0) -> int:
    """How many calendar days back a D / W / M delta asks: to the newest stored bar (and `spare` more), `least` anyway.

    ⚰️ 2026-12-10: the daily delta asked for the last TEN days however old the newest stored bar was, and wrote what it
    got. On 08-31 and 09-01 the warm pass was widened to every ETF and stock: names untouched since May (XLP, UUP, XLU)
    or July (EWY, USO) got the bars from 08-21 on, and since their newest bar was then today's, nothing looked back
    again. XLP's daily chart went from 05-04 to 08-21."""
    try:
        s = str(int(last_ts))
        old = (datetime.utcnow() - datetime(int(s[:4]), int(s[4:6]), int(s[6:8]))).days + 1
    except (TypeError, ValueError):
        return least
    return max(least, old + spare)


#: Beyond a delta's usual window it is joined to what is held: the close of the bar before the newest one, this far off
#: the vendor's, is another price basis.
_JOIN_TOL = 0.02
_JOIN_MORE_DAYS = {"D": 10, "W": 14, "M": 62}      # ...and how many more days are read to have that bar


def _joined(ticker: str, tf: str, got: list[dict], new: list[dict], last_ts: int) -> list[dict]:
    """`new` (the rows from the newest bar held on), or the WHOLE series read again where what is held before them is on
    another basis: a split since it was written, older than any heal looks (2026-12-10). [] when that read fails."""
    if not new:
        return new
    theirs = {int(b["t"].replace("-", "")): float(b["c"]) for b in got}
    try:
        # (a W / M ask may begin behind the newest rows held: `_wm_short_since`)
        n = 6 + (_WM_BACK_PERIODS[tf] + 2 if tf in _WM_BACK_PERIODS else 0)
        held = [r for r in _sqlite.get_bars(ticker.upper(), tf, n) if int(r[0]) < int(last_ts)]
    except Exception:  # noqa: BLE001 - nothing to join to
        held = []
    for r in reversed(held):
        c = theirs.get(int(r[0]))
        if not c or not r[4]:
            continue
        if abs(float(r[4]) / c - 1.0) <= _JOIN_TOL:
            return new
        whole = {"D": _fetch_daily, "W": _fetch_weekly, "M": _fetch_monthly}[tf](ticker, 60000, deep=True)
        # (Massive's read can fail the second time, and what comes back is then Yahoo's: `AddOnlyBar`s, or its newest bar
        # alone. Only an answer that holds THIS day again, as Massive's, replaces the series. One of Massive's own that lacks a
        # day of the store's is Massive's all the same: its stored row stays where it holds that one, and the others come in.)
        again = {int(b["t"].replace("-", "")) for b in whole if isinstance(b, _ShortOfDays) or not isinstance(b, _sqlite.AddOnlyBar)}
        return whole if int(r[0]) in again else []
    return new


def _delta_rows(ticker: str, tf: str, last_ts: int, least: int, spare: int = 0, resample=None) -> list[dict]:
    days = _delta_days(last_ts, least, spare)
    far = days > least
    daily = _recent_daily_iso(ticker, days + (_JOIN_MORE_DAYS[tf] if far else 0), far)
    got = resample(daily) if resample else daily
    new = [b for b in got if int(b["t"].replace("-", "")) >= last_ts]
    return _joined(ticker, tf, got, new, last_ts) if far else new


def _delta_daily(ticker: str, last_ts: int) -> list[dict]:
    """Recent daily bars at-or-newer than ``last_ts`` (YYYYMMDD int).

    Uses ``>=`` so today's still-evolving bar (whose close + high/low keep
    updating intraday) gets re-fetched and INSERT OR REPLACE-d on every
    call. (Earlier `>` left today's bar frozen at the OPEN print — wrong
    closes on D/W/M; the 5-min SWR TTL handles flicker, commit 8517729.)
    Massive-stale thin tickers are healed via the yfinance tail-fill inside
    ``_recent_daily_iso`` (FJET fix, 2026-06-12)."""
    return _delta_rows(ticker, "D", last_ts, 10)


def _delta_weekly(ticker: str, last_ts: int) -> list[dict]:
    """Recent daily bars resampled to weekly, at-or-newer than ``last_ts``
    (>=). The in-progress weekly bar (week-to-date OHLC) keeps updating;
    without >= the cached W bar freezes at first-fetch. Massive-stale thin
    tickers are healed via the yfinance tail-fill in ``_recent_daily_iso``."""
    # (a week's key is its Friday: from the Monday before it, so the oldest week written is whole)
    return _delta_rows(ticker, "W", last_ts, 14, 5, _resample_weekly_iso)


def _delta_monthly(ticker: str, last_ts: int) -> list[dict]:
    """Recent daily bars resampled to monthly, at-or-newer than ``last_ts``
    (>=). Current month's bar keeps evolving; without >= it freezes at
    first-fetch. Massive-stale thin tickers are healed via the yfinance
    tail-fill in ``_recent_daily_iso``."""
    return _delta_rows(ticker, "M", last_ts, 60, 0, _resample_monthly_iso)          # (a month's key is its 1st)


#: ⭐ THE 60-MINUTE GRID POLICY — the one server-side switch (client twin:
#: ``app/src/components/chart/barTime.js`` ``SIXTY_MIN_GRID_BY_SESSION``).
#: TradingView builds intraday bars from the SESSION START (vendor captures:
#: ``tests/fixtures/vendor/harness/vw-time-session-spy-60-{rth,ext}-2026-09-28.json``):
#:   "rth" — RTH anchors at the 09:30 open: 09:30, 10:30 … 15:30 (a 30-min last
#:           bar; 12:30 on a 13:00 half-day). Pre-market is clock hours with the
#:           09:00 bar cut at 09:30; post-market is clock hours. RTH-only view ==
#:           TradingView RTH, bar for bar. (Client name: 'session'.)
#:   "eth" — plain ET clock hours 04:00 … 19:00 == TradingView's 04:00-20:00
#:           extended-hours chart (the 09:00 bar spans the open). (Client: 'clock'.)
#: The bucket rule itself lives in ``bar_rollup.tv_bucket_bounds`` — the live
#: stream's helper — so REST and stream are one function. The stored tf=60
#: series is ONE grid (this one); ``_session_resample_hourly(.., grid="eth")``
#: builds the other from the same 15m source on demand.
SIXTY_MIN_GRID = "rth"
_GRID_TO_SESSION = {"rth": "rth", "eth": "eth", "session": "rth", "clock": "eth"}


def bucket_60_et_unix_seconds(t_utc: int, grid: str | None = None) -> int:
    """Canonical ET-anchored 60-min bucket function. Returns the unix-seconds
    timestamp of the hourly bucket that contains ``t_utc``.

    Public + top-level on purpose: the REST resample/delta/heal paths here, the
    WebSocket rollup (``bar_rollup``), the reconciliation companion heal, the
    alert bar-close lane and the gap audit all call it, so none can drift and
    plant duplicate candles at neighbouring ``ts`` (``INSERT OR REPLACE`` can't
    heal that). It DELEGATES to ``bar_rollup.tv_bucket_start`` — the live
    stream's TradingView helper — with ``grid`` (default ``SIXTY_MIN_GRID``):
      rth — 09:30 <= t < close: 09:30 + whole hours (last bar 15:30-16:00, or
            12:30-13:00 on a half-day); before 09:30 the clock hour (09:00-09:29
            ends at the open); from the close, clock hours.
      eth — the ET clock hour.
    DST-safe: the zone is resolved per instant (``ZoneInfo``)."""
    from api.services.bar_rollup import tv_bucket_start
    session = _GRID_TO_SESSION.get(grid or SIXTY_MIN_GRID, "rth")
    return tv_bucket_start(int(t_utc) * 1000, "60", session) // 1000


def _resample_minutes(bars_src: list[dict], minutes: int) -> list[dict]:
    """Aggregate finer bars into ``minutes``-wide buckets floored on the ET clock
    (whole-hour ET offsets make the UTC floor the ET floor; 30 divides the
    09:30 open, so this IS the TradingView 30m grid on every session view)."""
    step = int(minutes) * 60
    return _aggregate_buckets(bars_src, lambda t: int(t) // step * step)


def _aggregate_buckets(bars_src: list[dict], bucket) -> list[dict]:
    groups: dict[int, list[dict]] = {}
    for bar in bars_src:
        groups.setdefault(bucket(bar["t"]), []).append(bar)
    result = []
    for bkt_t in sorted(groups):
        grp = sorted(groups[bkt_t], key=lambda b: b["t"])
        result.append({
            "t": bkt_t,
            "o": grp[0]["o"],
            "h": max(b["h"] for b in grp),
            "l": min(b["l"] for b in grp),
            "c": grp[-1]["c"],
            "v": sum(int(b.get("v") or 0) for b in grp),
        })
    return result


def _session_resample_hourly(bars_src: list[dict], grid: str | None = None) -> list[dict]:
    """Resample sub-hourly bars (5/15/30-min) to 60-min bars on ``grid``
    (default ``SIXTY_MIN_GRID`` — see ``bucket_60_et_unix_seconds``).

    Source-granularity-agnostic: every bar is placed by
    ``bucket_60_et_unix_seconds(bar["t"])``, so feeding 15-min bars yields the
    SAME hourly candles as feeding 30-min bars — but without the gaps Massive's
    native 30-min aggregate intermittently leaves (see the tf=="60" fetch path).
    Bars must be ascending; unordered input still works (each bucket re-sorts).

    "rth" grid, regular day: 04:00 … 08:00, 09:00 (30 min), 09:30, 10:30 …
    15:30 (30 min), 16:00 … 19:00. A null source volume counts as 0.
    """
    return _aggregate_buckets(bars_src, lambda t: bucket_60_et_unix_seconds(t, grid))


def rebuild_sixty_min_grid(ticker: str) -> dict:
    """Re-derive ``ticker``'s stored 60m series on the TradingView grid from its OWN
    stored 15m / 30m rows — in process, NO provider call (2026-11-10 grid move).

    Per ET day that the old 60m series covered, the finer source with more coverage
    wins (15m, else 30m: native 30m is :00/:30-aligned, so pairing it onto the
    09:30/10:30 grid is exact; a half-hour it dropped thins that hour, never deletes
    it). A day neither source covers is dropped from 60m — it is the wrong grid and
    cannot be split — and is refilled by the ordinary partial-depth fetch the next
    time a chart asks for that depth (lazy, per viewed ticker, never a herd).
    Atomic: readers see the old set or the rebuilt one."""
    tkr = ticker.upper()
    et = _ZI("America/New_York")
    # ⛔ (2026-12-22) THE ROWS AS STORED (`raw_reads`): this REPLACES the whole 60m series with what it read, and the
    # read door leaves out another company's rows under a reused symbol (`bars_series_start`). Rebuilt from a read
    # through the door, those rows would be DELETED; a serve rule never deletes a stored row.
    from api.services import bars_corrections as _cor_raw
    with _cor_raw.raw_reads():
        rows60 = _sqlite.get_bars_since(tkr, "60", -(1 << 62))
    if not rows60:
        return {"days": 0, "rebuilt": 0, "dropped_days": 0}

    def _day(ts: int) -> int:
        d = datetime.fromtimestamp(int(ts), et)
        return d.year * 10000 + d.month * 100 + d.day

    days = {_day(r[0]) for r in rows60}
    lo = int(rows60[0][0]) - 86400

    def _by_day(tf: str) -> dict:
        out: dict[int, list[dict]] = {}
        for ts, o, h, l, c, v in _sqlite.get_bars_since(tkr, tf, lo):
            if o is None or h is None or l is None or c is None:
                continue
            dd = _day(ts)
            if dd in days:
                out.setdefault(dd, []).append({"t": int(ts), "o": o, "h": h, "l": l, "c": c, "v": v})
        return out

    with _cor_raw.raw_reads():
        src15, src30 = _by_day("15"), _by_day("30")
    rebuilt: list[dict] = []
    dropped = 0
    for dd in sorted(days):
        a, b = src15.get(dd, []), src30.get(dd, [])
        src = a if len(a) * 15 >= len(b) * 30 and a else b
        if not src:
            dropped += 1
            continue
        rebuilt.extend(_session_resample_hourly(src))
    _sqlite.replace_ticker_tf_rows(tkr, "60", rebuilt)
    _sqlite._invalidate_60m_caches(tkr)
    return {"days": len(days), "rebuilt": len(rebuilt), "dropped_days": dropped}


# Trailing re-aggregation window for intraday delta fetches (seconds). The old
# `>= last_ts` filter only ever corrected the NEWEST bar — an interior bar
# stored mid-formation (partial volume / wrong close) froze forever once a newer
# bar landed on top, because last_ts (= MAX(ts)) advanced past it and it was
# never re-requested. Re-emitting a trailing window instead heals those buried
# partials: put_bars is INSERT OR REPLACE, the full gap_days window is already
# fetched, and closed bars carry authoritative Massive values (WS still owns the
# live-tick display), so re-writing the recent window is always safe. 8h covers
# a full RTH session + buffer; deeper/cross-session poison is handled by the
# reconciliation worker + one-time heal. Env-tunable.
# ⭐ ONE OWNER: `bars_sqlite.MUTABLE_WINDOW_S` (same env var) — the store decides
# `history_rev` against the same window this repair rewrites (bar-contract.md §2).
_DELTA_HEAL_WINDOW_SECONDS = _sqlite.MUTABLE_WINDOW_S

# Gap-fill lookback (days). The trailing heal window above only RE-WRITES recent
# bars; it never restores an interior bar that was NEVER stored (first fetched
# mid-session, or dropped) once that hole ages past the heal window — such holes
# froze permanently (verified 2026-07-14: QQQ 30m 07-08 14:30 present at Massive
# but absent from SQLite; the delta re-fetched it but the `>= heal_floor` filter
# discarded it). Gap-fill diffs the freshly-fetched window against what's stored
# and emits, IN ADDITION to the trailing window, any bar Massive returns that we
# don't have. It CANNOT fabricate: a bar Massive omits (e.g. a no-trade minute)
# is simply never added, so there are no false positives. Surgical — on already-
# complete data nothing extra is written, so it cannot worsen write-lock
# contention. Per-TF caps bound the extra fetch span (1m is heavy + rarely viewed
# deep; coarse TFs are cheap to scan a fortnight of). Env-tunable.
_DELTA_GAPFILL_DAYS = int(_os.environ.get("BARS_DELTA_GAPFILL_DAYS", "14"))
# Per-TF fetch-span cap. The coarse TFs (15/30/60) are where Massive's aggregate
# dropped bars AND are cheap to re-scan a fortnight of (≤~900 bars); the fine TFs
# (1/5) were already ~99% complete and are expensive to re-scan every poll, so
# keep their gap-fill window short (they still heal via the trailing window +
# their own coarse-TF companions). 60m fetches 15m, so it tracks the 15m span.
_GAPFILL_CAP_BY_TF = {"1": 2, "5": 5, "15": 14, "30": 14, "60": 14}


def _delta_keep_bar(ts: int, heal_floor: int, stored_ts: "set | None") -> bool:
    """A re-fetched intraday bar is kept if it's inside the trailing re-aggregation
    window (heal recent partials) OR it is missing from storage (restore a hole).
    `stored_ts is None` disables gap-fill (kill-switch) → exact pre-2026-07-14
    trailing-only behaviour. Pure + module-level so it's unit-testable."""
    # The boundary is the store's (`bars_sqlite.is_held_history`): the row AT the floor is
    # held history — a client polling `since = tail - window` never re-reads it, so the
    # repair must not rewrite it either (it would change it without a history_rev bump).
    if stored_ts is None:
        return not _sqlite.is_held_history(ts, heal_floor)
    return not _sqlite.is_held_history(ts, heal_floor) or ts not in stored_ts


def _delta_intraday(ticker: str, tf: str, last_ts: int, status: "dict | None" = None,
                    tail_only: bool = False) -> list[dict]:
    """Fetch intraday bars within a trailing heal window of last_ts (unix sec),
    PLUS gap-fill any interior bar missing from storage.

    NOT a strict delta: re-aggregates the last _DELTA_HEAL_WINDOW_SECONDS so
    interior partial bars get corrected (INSERT OR REPLACE), not just the newest
    one, AND restores holes anywhere in the (bounded) gap-fill window that were
    never stored. See _DELTA_HEAL_WINDOW_SECONDS / _DELTA_GAPFILL_DAYS."""
    # 🔴 A COLD TICKER MUST NOT ASK FOR EVERYTHING SINCE 1969. `last_ts == 0`
    # means "nothing stored for this (ticker, tf)", and feeding that straight into
    # the subtraction below yields ~20,600 days — a `from_date` of 1969-12-30 that
    # Massive rejects with a flat 400. The caller retries, so it becomes a HOT LOOP:
    # measured 2026-08-10 at 139 rejected requests in a single log window across
    # five semiconductor names a member had open, burning vendor quota and — worse —
    # flooding the log that an operator reads during an incident. That flooding is
    # not cosmetic: it is what made this morning's real outage hard to see.
    # ⛔ The `last_ts` guard exists ONE LINE BELOW for `gapfill_on`, so the cold case
    # was known — it just was not applied to the window that gets FETCHED.
    _COLD_INTRADAY_DAYS = 5
    if not last_ts:
        gap_days = _COLD_INTRADAY_DAYS
    else:
        gap_days = max(2, int((_time.time() - last_ts) / 86400) + 2)
    gapfill_on = _DELTA_GAPFILL_DAYS > 0 and last_ts  # cold (last_ts==0) never gap-fills
    if tail_only and last_ts:
        # ⭐⭐ TAIL-FIRST (2026-11-10): the request path asks for ONLY the missing tail
        # — from the ET session date of the newest stored bar through today — and no
        # interior gap-fill scan. The full window (+2 day buffer, widened to the
        # per-TF gap-fill reach: 2d of 1m, 5d of 5m, 14d of 15/30/60) is what made a
        # first paint wait out the 2.5 s deadline and serve a tail hours or a session
        # behind (`sd-deadline` / `delta-deadline`). The gap-fill still runs, in the
        # background, right after the tail lands (`_kick_tail_gapfill`).
        # `from_date = utcnow - gap_days` lands exactly ON that ET date, so the whole
        # session of the stored tail is re-read (the 60m resample needs it) and
        # nothing between the tail and now can be skipped.
        try:
            _last_et_day = datetime.fromtimestamp(int(last_ts), _ZI("America/New_York")).date()
            gap_days = max(0, (datetime.utcnow().date() - _last_et_day).days)
        except Exception:                 # noqa: BLE001 — fall back to the full window
            pass
        else:
            gapfill_on = False
    if gapfill_on:
        # Widen the fetched window to the gap-fill reach so interior holes older
        # than the trailing heal window still get restored (bounded per-TF).
        gap_days = max(gap_days, min(_DELTA_GAPFILL_DAYS, _GAPFILL_CAP_BY_TF.get(tf, 14)))
    # Floor below which we don't bother re-emitting (already-final history).
    # last_ts==0 (cold) → floor 0 → return everything fetched (full populate).
    # Rows strictly ABOVE it are rewritten (`_delta_keep_bar`); cold (last_ts==0) → -1.
    heal_floor = max(0, _sqlite.history_floor(tf, last_ts)) if last_ts else -1
    from_date = (datetime.utcnow() - timedelta(days=gap_days)).strftime("%Y-%m-%d")
    # ⛔ "2 CALENDAR DAYS" IS NOT "TODAY AND YESTERDAY'S SESSION". On a Monday (or the
    # day after a holiday) the 1m cap of 2 days reached back to Saturday, so a hole in
    # FRIDAY's 1m session was outside every heal window and froze. Always reach the
    # PRIOR TRADING SESSION, whatever the calendar says.
    if gapfill_on:
        from_date = min(from_date, _prior_session_iso())
    to_date   = datetime.utcnow().strftime("%Y-%m-%d")
    if status is not None:
        # The REWRITTEN window starts here: every fetched row at/after it is re-emitted
        # (bar contract seal, `_heal_intraday_tail`). ET midnight of `from_date` is the
        # later (conservative) reading of the provider's date bound.
        try:
            _fd = datetime.strptime(from_date, "%Y-%m-%d")
            _fd_start = int(datetime(_fd.year, _fd.month, _fd.day,
                                     tzinfo=_ZI("America/New_York")).timestamp())
            status["window_start"] = max(heal_floor + 1, _fd_start)
            if gapfill_on:
                # The gap-fill restores every MISSING row from `from_date` on (rows the
                # store lacks are re-emitted below the heal floor too): deleted rows
                # from there are back, so a seal may reach past an old delete point.
                status["fill_from"] = _fd_start
        except Exception:                 # noqa: BLE001 — no window, no seal
            status.pop("window_start", None)

    # Timestamps already stored in (roughly) the fetched window. A re-fetched bar
    # NOT in this set is a genuine hole to restore. One indexed, lock-free read.
    # None = gap-fill disabled (kill-switch or cold) → trailing-only behaviour.
    stored_ts: "set | None" = None
    if gapfill_on:
        _window_start = min(int(_time.time()) - gap_days * 86400 - 86400,
                            int(datetime.strptime(from_date, "%Y-%m-%d").timestamp()) - 86400)
        try:
            stored_ts = {int(r[0]) for r in _sqlite.get_bars_since(ticker, tf, _window_start)}
        except Exception:  # noqa: BLE001 — a read failure just disables gap-fill this cycle
            stored_ts = None

    # 60-min: fetch 15-min delta and resample to session-aligned hourly. 15m (not
    # 30m) because Massive's native 30-min aggregate intermittently drops interior
    # half-hour bars, which silently deletes whole hourly candles on resample; 15m
    # carries them. Mirrors the cold-fetch tf=="60" path above — keep both in sync.
    if tf in ("30", "60"):
        try:
            # ⛔ THE BASE MUST STAY CONTIGUOUS (review #1090 F3). The window above is the
            # TARGET's; writing it into a 15m store whose tail is OLDER than the window
            # start would advance the 15m tail over a never-fetched stretch — an
            # interior hole the 15m tail repair can no longer see. So the fetch starts
            # at the stored base's own tail session when that is older (bounded by the
            # 15m gap-fill reach); a base further behind is not written here (its own
            # repair owns it) and the target is derived from this fetch alone.
            from_date, persist_base = _base_contiguous_window(ticker, from_date)
            client = _get_client()
            url = (
                f"{_REST_BASE}/v2/aggs/ticker/{to_polygon_symbol(ticker)}/range/15/minute"
                f"/{from_date}/{to_date}"
                f"?adjusted=true&sort=asc&limit=50000&apiKey={client._api_key}"
            )
            # ⛔ Per-bar parse: `int(b.get("v", 0))` raised on a null volume and lost
            # the WHOLE 60m delta (see `_safe_volume`).
            bars_src = [r for r in map(_massive_bar_row, _paginate_massive_aggs(client, url))
                        if r is not None]
            # ⭐ ONE DERIVATION PATH (2026-11-11): the fetched 15m IS the base series —
            # persist it to the 15m store, then derive the target from the STORED base
            # with the same function the local-first repair uses
            # (`_derive_from_stored_base`). The derived store can therefore never hold
            # a bucket its own base does not explain, and the next 30m/60m repair finds
            # the base already current instead of re-asking the provider.
            resampled = []
            if bars_src and persist_base and not _is_intraday_stale(bars_src):
                # ⛔ (2026-12-10) THE BASE KEEPS THE RULE EVERY OTHER HEAL KEEPS (`_delta_keep_bar`): only what its own
                # store lacks, or its last 8 hours. The whole window was written: each 30m / 60m heal replaced up to 14
                # days of finished 15m with whatever the vendor says now, bad prints it has added since included.
                _base_last = _sqlite.get_last_ts(ticker, _DERIVED_BASE_TF)
                _base_new = bars_src
                if _base_last:
                    _floor = _sqlite.history_floor(_DERIVED_BASE_TF, _base_last)
                    _held = {int(r[0]) for r in _sqlite.get_bars_since(ticker, _DERIVED_BASE_TF, bars_src[0]["t"] - 1)}
                    _base_new = [b for b in bars_src if _delta_keep_bar(b["t"], _floor, _held)]
                _rule = derive_mode()
                if _base_new and _rule == "off":
                    _sqlite.put_bars(ticker, _DERIVED_BASE_TF, _base_new, date_tf=False)
                elif _base_new:
                    with derive_deferred():          # the rule runs once, over the whole window, right below
                        _sqlite.put_bars(ticker, _DERIVED_BASE_TF, _base_new, date_tf=False)
                if _rule != "off":
                    # ⭐ (BARS_DERIVE_FROM_BASE) ONE RULE FOR A DERIVED BAR: over the WHOLE window read, not the heal
                    # floor's 8 hours: its 15m rebuilt from the stored 5m, its 30m / 60m from the stored 15m
                    rederive_span(ticker, int(bars_src[0]["t"]), int(_time.time()), how=_rule,
                                  defer=True)        # queued: a request's tail repair never waits on the rule
                resampled = _derive_from_stored_base(
                    ticker, tf, _derived_bucket_start(tf, bars_src[0]["t"]))
            elif bars_src:
                resampled = _resample_derived(tf, bars_src)
            # Filter shifted from strict > to >= on 2026-05-23. Original concern
            # was REST stepping on the WS-painted live bar; that's now mooted by
            # Phase 4's bar_broadcaster owning the developing-bar timeline AND
            # the canonical ET-anchored bucket function shared between REST +
            # WS (Step 3 / commit 595edc2). With >=, the boundary hourly bucket
            # gets RE-AGGREGATED and overwritten on every delta — heals the
            # "stored partial in-progress bar" bug where a chart loaded mid-hour
            # froze the bucket at half-bar values that the prior > filter could
            # never update (Step 4).
            out = [b for b in resampled
                   if _delta_keep_bar(b["t"], heal_floor, stored_ts)]
            if status is not None:
                status["ok"] = True   # the provider ANSWERED (an empty answer included)
            return out
        except Exception as _e:
            import logging as _log
            _log.getLogger(__name__).error(
                f"[bars] _delta_intraday({tf}-min from 15m) {ticker} failed: {type(_e).__name__}: {_redact_log(str(_e))}"
            )
            return []

    multiplier = int(tf)
    # Scale lookback to cover the full gap since last stored bar + 2-day buffer.
    # A fixed 2-day window misses bars when a user hasn't opened the app in days.
    try:
        client = _get_client()
        url = (
            f"{_REST_BASE}/v2/aggs/ticker/{to_polygon_symbol(ticker)}/range/{multiplier}/minute"
            f"/{from_date}/{to_date}"
            f"?adjusted=true&sort=asc&limit=50000&apiKey={client._api_key}"
        )
        new = []
        for bar in _paginate_massive_aggs(client, url):
            row = _massive_bar_row(bar)
            if row is None:
                continue          # one malformed agg must not drop the whole delta
            ts = row["t"]
            # `>=` (was strict `>`) so the most recent stored bar gets
            # re-fetched and updated with Massive's authoritative values.
            # This heals the "partial in-progress bar got stored, then
            # strict-> filter prevented updates" bug for 1/5/15/30 min too.
            # WS still wins on display via the per-minute AM broadcaster;
            # REST's update only changes the persisted SQLite row, which
            # bar_broadcaster doesn't compete on for in-progress data.
            # `_delta_keep_bar` also restores interior holes (missing from
            # stored_ts) anywhere in the fetched window, not just the tail.
            if _delta_keep_bar(ts, heal_floor, stored_ts):
                new.append(row)
        if status is not None:
            status["ok"] = True   # the provider ANSWERED (an empty answer included)
        return new
    except Exception as _e:
        import logging as _log
        _log.getLogger(__name__).error(
            f"[bars] _delta_intraday {ticker} tf={tf} failed: {type(_e).__name__}: {_redact_log(str(_e))}"
        )
        return []


# ── yfinance daily negative-lookup cache ────────────────────────────────────
# When Yahoo rate-limits the pod's IP, EVERY _fetch_daily_yf returns empty
# ("possibly delisted; no timezone found") -- including live tickers. The worker's
# full-universe warm re-runs every 5 min with no positive freshness gate to stop
# it, so the same ~3,685 doomed calls fire every cycle and keep the IP throttled.
# Record a per-ticker failure and skip yfinance for an exponentially-growing
# backoff window (genuinely-delisted tickers stretch toward the cap; a throttle
# clears on its own once the window lapses). A later success clears the entry.
_YF_DAILY_FAIL: dict[str, tuple[float, int]] = {}
_YF_DAILY_FAIL_LOCK = _threading.Lock()
_YF_FAIL_BASE_SECS = 1800        # 30 min after the 1st failure
_YF_FAIL_MAX_SECS = 6 * 3600     # capped at 6h


def _yf_daily_in_backoff(ticker_up: str) -> bool:
    with _YF_DAILY_FAIL_LOCK:
        rec = _YF_DAILY_FAIL.get(ticker_up)
        if not rec:
            return False
        last, n = rec
        wait = min(_YF_FAIL_BASE_SECS * (2 ** max(0, n - 1)), _YF_FAIL_MAX_SECS)
        return (_time.monotonic() - last) < wait


def _yf_daily_record_fail(ticker_up: str) -> None:
    with _YF_DAILY_FAIL_LOCK:
        _, n = _YF_DAILY_FAIL.get(ticker_up, (0.0, 0))
        _YF_DAILY_FAIL[ticker_up] = (_time.monotonic(), n + 1)


def _yf_daily_record_ok(ticker_up: str) -> None:
    with _YF_DAILY_FAIL_LOCK:
        _YF_DAILY_FAIL.pop(ticker_up, None)


def _fetch_daily_yf(ticker: str, timeout: float = 20.0) -> list[dict]:
    """Fetch daily bars from yfinance period='max' for deep history.
    Returns bars in our normalized format (t = ISO date string).
    Used during nightly warm to get pre-2006 history that Massive lacks.

    ``timeout`` is the hard caller-side deadline (yfinance_pool enforces it via
    Future.result). Defaults to 20s for the nightly warm / index (yf-only) paths
    where the deeper data is worth the wait; the REQUEST-path tail-fill passes a
    tight cap (see _REQUEST_YF_DAILY_TIMEOUT) so a cold chart open never blocks
    on a slow Yahoo call.
    """
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    ticker_up = ticker.upper()
    # Skip tickers in a recent-failure backoff window (Yahoo IP throttle / delisted).
    if _yf_daily_in_backoff(ticker_up):
        return []
    try:
        from api.services.yfinance_pool import fetch_history as _yf_fetch
        # period='max' on a wide universe is a known yfinance slow-path
        # (multi-second on cold tickers). The caller chooses the deadline.
        df = _yf_fetch(
            ticker_up,
            timeout=timeout,
            period='max', interval='1d',
            auto_adjust=False, raise_errors=False,
        )
        if df is None or df.empty:
            _yf_daily_record_fail(ticker_up)
            return []
        out = []
        for ts, row in df.iterrows():
            try:
                dt_str = ts.strftime("%Y-%m-%d") if hasattr(ts, 'strftime') else str(ts)[:10]
                out.append({
                    "t": dt_str,
                    "o": _px(row["Open"]),
                    "h": _px(row["High"]),
                    "l": _px(row["Low"]),
                    "c": _px(row["Close"]),
                    "v": int(row.get("Volume", 0) or 0),
                })
            except Exception:
                continue
        if out:
            _yf_daily_record_ok(ticker_up)
        else:
            _yf_daily_record_fail(ticker_up)
        return out
    except Exception as e:
        _note_provider_fault(e)
        _yf_daily_record_fail(ticker_up)
        print(f"[bars] yfinance daily fetch failed for {ticker}: {_redact_log(str(e))}")
        return []


def _fetch_yf_only(ticker_up: str, tf: str, max_bars: int) -> list[dict]:
    """Fetch bars for a yf-only index symbol (e.g. ^IXIC) straight from
    yfinance — Massive has no index data. Daily uses period='max'; weekly /
    monthly resample that; intraday reuses the yfinance intraday path.
    """
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    if tf in ("1", "5", "15", "30", "60"):
        return _fetch_intraday_yfinance(ticker_up, tf, max_bars)
    yf_sym = _YF_ONLY.get(ticker_up, ticker_up)
    daily = _fetch_daily_yf(yf_sym)
    if not daily:
        return []
    if tf == "W":
        return _resample_weekly_iso(daily)[-max_bars:]
    if tf == "M":
        return _resample_monthly_iso(daily)[-max_bars:]
    return daily[-max_bars:]


def _yf_only_bars_response(ticker_up: str, tf: str, bars: int):
    """Build the /api/bars JSON response for a yf-only index symbol.

    Bypasses the SQLite/Massive/delta machinery entirely (indices only update
    once per session) and uses a short in-memory TTL cache so repeat chart
    loads don't re-hit yfinance.
    """
    cache_key = f"bars_{ticker_up}_{tf}_{bars}"
    cached = cache.get(cache_key)
    if cached is not None:
        return JSONResponse(
            content=cached,
            headers={"Cache-Control": f"public, max-age={_CACHE_TTL.get(tf, 300)}"},
        )
    out = _fetch_yf_only(ticker_up, tf, bars)
    payload = {"ticker": ticker_up, "tf": tf, "bars": out}
    if out:
        cache.set(cache_key, payload, ttl=_CACHE_TTL.get(tf, 300))
    return JSONResponse(
        content=payload,
        headers={"Cache-Control": f"public, max-age={_CACHE_TTL.get(tf, 300)}"},
    )


#: The join of yfinance's older bars onto Massive's (`_yf_join_factor`): the factor is read from
#: this many sessions both vendors hold, starting at Massive's first bar ...
_MERGE_JOIN_SESSIONS = 20
#: ... and is used only when every one of them is within this of their median (ONE basis) ...
_MERGE_JOIN_TOL = 0.01
#: ... and the median is further than this from 1 (closer is the same basis, left as it is).
_MERGE_JOIN_MIN_GAP = 0.01


def _ratio_of(by_t: dict, massive_bars) -> float | None:
    """The one ratio (Massive close / yfinance close) over the first `_MERGE_JOIN_SESSIONS` sessions both hold, in the
    order given; None when there are too few of them or the ratio wanders (unproven)."""
    ratios = []
    for m in massive_bars:
        y = by_t.get(m.get("t"))
        try:
            mc, yc = float(m["c"]), float(y["c"]) if y else 0.0
        except (KeyError, TypeError, ValueError):
            continue
        if mc > 0 and yc > 0:
            ratios.append(mc / yc)
            if len(ratios) >= _MERGE_JOIN_SESSIONS:
                break
    if len(ratios) < _MERGE_JOIN_SESSIONS:
        return None
    med = sorted(ratios)[len(ratios) // 2]
    if any(abs(r / med - 1.0) > _MERGE_JOIN_TOL for r in ratios):
        return None                       # the ratio wanders: unproven
    return med


def _yf_join_factor(yf_bars: list[dict], massive_bars: list[dict]) -> float | None:
    """The factor that puts yfinance's OLDER bars on Massive's basis, or None to leave them.

    ⚰️ 2026-11-18, production EMBJ (Embraer ADR, 4:1 on 2026-11-16): Massive's EMBJ starts on
    2025-11-03 (the ERJ -> EMBJ ticker change) and is adjusted; yfinance had not adjusted its
    history yet, so every deep fetch wrote 64.48 before 2025-11-03 against Massive's 16.17 after
    it, a x0.25 cliff, and put that back over a repaired store within minutes. The same seam
    is where the 2003-09-10 cliffs sit (Massive's archive starts there; MNST x75, BF-A x12.5).

    The two vendors overlap from Massive's first bar on. When their closes keep ONE ratio over
    the first `_MERGE_JOIN_SESSIONS` shared sessions, they are one security on two bases, and
    that ratio joins them. When the ratio wanders, they are different securities (GEN: Massive's
    per-ticker GenOn against yfinance's Symantec) and nothing is rescaled: that is a lineage
    question (bars_identity), not a basis one.

    ⭐ 2026-11-21: a PROVEN SAME basis returns 1.0, not None. One ratio over the window, within
    `_MERGE_JOIN_MIN_GAP` of 1, proves both vendors are on one basis, so the graft is a join of
    1.0: an ordinary replacing write that can repair a store whose pre-floor rows sit on a third
    basis (web's ADSK / BSX / KIM x2). None now means UNPROVEN only (too short an overlap, a
    wandering ratio), and `_merge_daily_bars` makes that graft add-only."""
    med = _ratio_of({b.get("t"): b for b in yf_bars}, massive_bars)
    if med is None:
        return None
    if abs(med - 1.0) <= _MERGE_JOIN_MIN_GAP:
        return 1.0                        # proven: one basis already
    return med


#: The shortest hole INSIDE Massive's answer that the second source may fill, in sessions the second source traded.
_HOLE_MIN_SESSIONS = 5


def _fill_vendor_holes(yf_bars: list[dict], massive_bars: list[dict]) -> list[dict]:
    """Massive's bars, with each hole inside them filled from yfinance where both sides of it prove one security.

    ⚰️ 2026-12-22, production QQQ: its daily chart started 2006-08-07. It traded as QQQQ from 2004-12-01 to 2011-03-22,
    and Massive's per-ticker answer holds nothing for those days; the serve path rightly starts a series after a hole
    that long (`bars_sanitize._apply_listing_cutoff`), so 1999-2004 was never drawn. yfinance keeps the whole series,
    but `_merge_daily_bars` read it only for days BEFORE Massive's first bar.

    A hole is filled only when the ratio of the two vendors' closes over the `_MERGE_JOIN_SESSIONS` shared sessions
    just before it AND just after it is one ratio (`_ratio_of`), the same on both sides. A symbol another company
    held before the hole fails the first half: yfinance has the current company's bars there, or none. Days without volume are not filled: nothing traded."""
    if not yf_bars or len(massive_bars) < 2:
        return massive_bars
    y_at = {b.get("t"): b for b in yf_bars}
    y_days = sorted(t for t, b in y_at.items() if t and (b.get("v") or 0) > 0)
    out, start = [], 0
    for i in range(1, len(massive_bars)):
        lo, hi = massive_bars[i - 1]["t"], massive_bars[i]["t"]
        a, b = bisect.bisect_right(y_days, lo), bisect.bisect_left(y_days, hi)
        if b - a < _HOLE_MIN_SESSIONS:
            continue
        before = _ratio_of(y_at, reversed(massive_bars[:i]))
        after = _ratio_of(y_at, massive_bars[i:])
        if before is None or after is None or abs(before / after - 1.0) > _MERGE_JOIN_TOL:
            continue
        rows = [dict(y_at[t]) for t in y_days[a:b]]
        if abs(after - 1.0) > _MERGE_JOIN_MIN_GAP:
            from api.services.bars_sanitize import scale_bar
            rows = [scale_bar(r, 1.0 / after) for r in rows]
        out += massive_bars[start:i] + rows
        start = i
    return out + massive_bars[start:] if start else massive_bars


def _merge_daily_bars(yf_bars: list[dict], massive_bars: list[dict]) -> list[dict]:
    """Merge yfinance (deep history) + Massive (recent, more accurate).
    Massive wins for any overlapping date range. yfinance fills the older
    pre-Massive history, on Massive's basis when the two overlap on one
    (`_yf_join_factor`).
    """
    if not yf_bars:
        return massive_bars
    if not massive_bars:
        # ⛔ An EMPTY Massive answer (an outage, a refusal) is an unjoined source too (ruling 2026-11-21):
        # yfinance's whole series may only ADD dates the store lacks, never rewrite held history onto
        # another basis. A brand-new ticker still gets every row (nothing is held), with its provenance
        # recorded (`bars_sqlite.unjoined_writes`); a later proven join rebases them (a plain write).
        return [_sqlite.AddOnlyBar(b) for b in yf_bars]
    cutoff = massive_bars[0]["t"]  # ISO date string sorts lexically
    older_yf = [b for b in yf_bars if b["t"] < cutoff]
    f = _yf_join_factor(yf_bars, massive_bars)
    if f == 1.0 and older_yf:
        older_yf = [dict(b) for b in older_yf]          # a proven same basis: a plain, replacing write
    elif f is not None and older_yf:
        from api.services.bars_sanitize import scale_bar
        older_yf = [scale_bar(dict(b), 1.0 / f) for b in older_yf]
    elif older_yf:
        # ⛔ UNPROVEN JOIN, ADD-ONLY (2026-11-21). Without one proven basis these bars may be on
        # another one (web's CX: Yahoo's, 1.04^4 below the vendor's). They may fill dates the store
        # lacks, never replace rows it holds (`bars_sqlite.AddOnlyBar`).
        older_yf = [_sqlite.AddOnlyBar(b) for b in older_yf]
    return older_yf + _fill_vendor_holes(yf_bars, massive_bars)


#: A step this near (ln) the whole factor of a LATER split of 1-for-4 (4-for-1) or more: that split is missing before it.
#: Not a smaller one: a thin stock really does double or triple in a day (JAGX x2.9 on 2019-03-18, SMX x2.9 on
#: 2025-11-26, IMMP x3.1 on 2015-05-19).
_MISSED_SPLIT_TOL, _MISSED_SPLIT_MIN = 0.1, 4.0


def _miss_a_split(older: list[dict], first: dict, splits) -> int:
    """How many of the `older` bars (oldest first, up to the vendor's `first`) lack a later split of `splits`.

    ⚰️ 2026-12-23, production BTLN (1-for-8 on 2026-09-28): yfinance had applied it back to 2026-01-02 (7.60) and not
    before (0.926 on 2025-12-31). The join is read at the vendor's first bar and held, so every deep fetch, one opened
    chart, wrote those 1,131 days back over the repaired rows. NEXR the same, by its 1-for-14."""
    days = [*older, first]
    for i in range(len(older), 0, -1):
        try:
            day, step = str(days[i]["t"])[:10], math.log(float(days[i]["c"]) / float(days[i - 1]["c"]))
        except (KeyError, TypeError, ValueError, ZeroDivisionError):
            continue
        if any(str(d)[:10] > day and abs(math.log(r)) >= math.log(_MISSED_SPLIT_MIN)
               and abs(step + math.log(r)) <= _MISSED_SPLIT_TOL for d, r in splits):
            return i
    return 0


def _add_only_past_missed_split(ticker: str, merged: list[dict], massive_bars: list[dict]) -> list[dict]:
    """`_merge_daily_bars`' answer, its days before a split the second source misses add-only (`_miss_a_split`): they
    fill dates the store lacks and never replace rows it holds."""
    n = next((i for i, b in enumerate(merged) if massive_bars and b["t"] == massive_bars[0]["t"]), 0)
    if not n:
        return merged
    try:
        from api.services import split_known
        meta = split_known.known(ticker)["meta"] or {}
        cut = _miss_a_split(merged[:n], merged[n], split_known.splits(ticker, meta.get("splits")))
    except Exception as e:  # noqa: BLE001 - without the list the join is what it was
        import logging as _log
        _log.getLogger(__name__).warning("[yf-join] %s: its splits cannot be read (%s)", ticker, type(e).__name__)
        return merged
    return [b if i >= cut else _sqlite.AddOnlyBar(b) for i, b in enumerate(merged)] if cut else merged


def _add_only_periods(daily: list[dict], periods: list[dict], tf: str) -> list[dict]:
    """W/M resampled from a deep daily series: every period that STARTS before its first joined day
    (the first non-`AddOnlyBar`) holds unjoined graft days, so it is add-only too."""
    joined = [b["t"] for b in daily if not isinstance(b, _sqlite.AddOnlyBar)]
    if len(joined) == len(daily):
        return periods
    first = min(joined) if joined else None
    out = []
    for p in periods:
        try:
            d = _iso_day_dt(str(p["t"])[:10])
            start = (d - timedelta(days=d.weekday())) if tf == "W" else d.replace(day=1)
            late = first is not None and start.strftime("%Y-%m-%d") >= first
        except (KeyError, TypeError, ValueError):
            late = False
        out.append(p if late else _sqlite.AddOnlyBar(p))
    return out


def _first_period_partial_add_only(daily: list[dict], periods: list[dict], tf: str) -> list[dict]:
    """⛔ (2026-12-26) THE OLDEST W / M PERIOD OF A FETCH THAT STARTS INSIDE IT IS ADD-ONLY: it fills a key the store
    lacks and never replaces a row the store holds.

    WHY. A fetch resamples the daily IT read, and that daily starts where its source starts: Massive's history begins
    on 2003-09-10 for every older series, and on a ticker's own first day for a later one (SOXX 2010-10-15, GOOGL
    2014-04-03, TRV 2007-02-27, MP 2020-11). Its oldest period then holds only the days from there: a PARTIAL month
    (week) whose open, high, low and volume are not the period's. The shallow fetch (`deep` False: Massive alone) is
    the stale-while-revalidate full fetch of every M / W read under the deep threshold, and it REPLACED the stored row,
    which the deep fetch (yfinance joined, every day of the month) had written whole. So the stored row flipped with
    the depth of the last read (production 2026-12-26, AKAM M 2003-09: bars=2000 -> open 4.13 volume 30,077,338;
    bars=600 -> 4.48 / 20,673,238, one history_rev), and a chart painted the whole month from the device or this
    browser's copy, then restated it to the partial one when the answer landed (the cloud rig 12-26: SOXX M 2010-10
    open 5.29 -> 5.01, volume -40%; HON / DVN / ADP / F / AKAM M 2003-09; 79 staged switches).

    THE RULE: when some NYSE session of the oldest period falls BEFORE the fetch's first daily row, that period is an
    `AddOnlyBar`. A store that holds the period keeps its row (the deep fetch's whole month, or the earlier answer);
    a store that does not gets this one (a listing's first period is partial by nature and is the server's answer, as
    before). Every later period is whole and replaces as before (one that is not: `_short_of_days_add_only`).

    ⛔ THE SHALLOW FETCH ONLY, NEVER THE DEEP ONE. The shallow fetch's window is a truncation (Massive's start, or its
    lookback), so its oldest period is never a better answer than the stored one. The deep fetch's oldest period is the
    ticker's own first period (a listing month) or the deepest the sources hold, and a deep write of it is how a
    restatement reaches it: a split re-adjustment, a first-source-own (`bars_identity`) consolidation. Add-only there
    left the consolidation's jump stored in the first W / M period (tests/test_bars_own_from.py, SKM / UMC, the PR's
    own bars rails)."""
    if not daily or not periods:
        return periods
    try:
        first = min(_iso_day_dt(str(b["t"])[:10]) for b in daily)
        p = _iso_day_dt(str(periods[0]["t"])[:10])
        start = p - timedelta(days=4) if tf == "W" else p.replace(day=1)   # a week is keyed by its Friday
    except (KeyError, TypeError, ValueError):
        return periods
    d = start
    while d < first:
        if _is_trading_day_ymd(d):
            if isinstance(periods[0], _sqlite.AddOnlyBar):
                return periods
            return [_sqlite.AddOnlyBar(periods[0]), *periods[1:]]
        d += timedelta(days=1)
    return periods


def _vendor_days(ticker: str, from_date: str, to_date: str) -> tuple[list[dict], bool]:
    """The vendor's daily bars, and whether it FAILED to answer: an error reads as "nothing" too (`get_agg_bars`)."""
    from api.services.massive import get_agg_bars
    with _provider_fault_scope.scope() as asked:
        raw = get_agg_bars(ticker.upper(), from_date, to_date)
    return _massive_raw_to_iso(raw, ticker), not asked.clean


def _second_source_only_adds(failed: bool, daily: list[dict], periods: list[dict]) -> list[dict]:
    """⛔ (2027-01-01) AFTER A CALL THE VENDOR DID NOT ANSWER, YAHOO'S WEEKS AND MONTHS ONLY FILL WHAT THE STORE LACKS; the newest may move.

    WHY. The daily is then Yahoo's whole history, unjoined, and its days say so (`_fill_daily_tail_with_yf`: `AddOnlyBar`s, all but the
    newest). The resample made ordinary periods of them: one failed call, and Yahoo's weeks and months stood in the place of all the stored
    ones, on Yahoo's scale, until the next read. (The deep fetch: `_add_only_periods`.) ⛔ Only after a FAILED call. Where the vendor says it
    has nothing, Yahoo's are the only ones there are: last week's has to take its Friday, and a split has to reach all of them."""
    if not failed or not daily or not isinstance(daily[0], _sqlite.AddOnlyBar):
        return periods
    return [_sqlite.AddOnlyBar(p) for p in periods[:-1]] + periods[-1:]


class _ShortOfDays(_sqlite.AddOnlyBar):
    """A week or month of the vendor's that lacks days the store has: add-only like Yahoo's unjoined ones, and not one of them (`_joined`)."""


def _short_of_days_add_only(ticker: str, daily: list[dict], periods: list[dict], tf: str) -> list[dict]:
    """⛔ (2027-01-01) A W / M PERIOD OF A FETCH THAT LACKS DAYS THE STORE'S OWN DAILY HAS IS ADD-ONLY, wherever it stands.

    WHY. `_first_period_partial_add_only` holds back the FIRST period of a shallow fetch. Two ways led past it, and each put the last days of
    a month over the whole month, until the next deep read turned it back:
      * the vendor has nothing for the years a stock had another symbol, and everything after them: QQQ's March 2011 stands in the MIDDLE
        of its answer and begins on the 23rd;
      * a deep fetch whose second source refused (`_fetch_daily_yf`: []) is the vendor's answer alone, and no rule looked at it.

    THE RULE. The store's daily, as it is served, has a day WITH TRADES in the period that the fetch has not, older than the fetch's newest
    day (the days after that are late, not missing): the period fills a key the store lacks and replaces nothing. A fetch with every day the
    store knows writes as before: a restatement, a split's new scale, a listing's own first month. No daily in the store: nothing to judge by.
    ⛔ Only a stored row that HOLDS the fetched one is kept: a whole always holds its part. One on another scale (a split since it was written)
    or cut off itself does not, and a day short on the right scale is better than that between right ones for good. Never judged by the close:
    a period that lacks its last day closes elsewhere.
    One that is add-only already is not judged again: every stock older than the vendor's history has such a first month, and the whole daily
    would be put into its served form for it on each fetch."""
    if not daily or not periods:
        return periods
    have = {str(b["t"])[:10].replace("-", "") for b in daily}
    newest, keys = max(have), {str(p["t"])[:10].replace("-", "") for p in periods if not isinstance(p, _sqlite.AddOnlyBar)}

    def short(days) -> set:
        """The periods with one of these (YYYYMMDD, volume) the fetch has not."""
        return {k for d, v in days if v and d < newest and d not in have and (k := str(_wm_key_of(tf, int(d)))) in keys}
    try:
        T = ticker.upper()
        raw = _sqlite.get_bars(T, "D", _SHORT_ROWS)
        if not short((str(int(r[0])), r[5]) for r in raw):
            return periods
        from api.services import bars_sanitize
        with bars_sanitize.suppress_meta_warm():     # (the days as served: never another company's, or one without a session)
            lacking = short((b["t"].replace("-", ""), b.get("v")) for b in _fmt_sqlite_bars(raw, "D", T))
        if lacking:
            from api.services import bars_corrections as _cor
            part = {str(p["t"])[:10].replace("-", ""): p for p in periods}
            with _cor.raw_reads():
                held = {str(int(r[0])): r for r in _sqlite.get_bars(T, tf, _SHORT_ROWS)}
            lacking = {k for k in lacking if k not in held or (held[k][2] >= part[k]["h"] * (1 - _JOIN_TOL)
                                                               and held[k][3] <= part[k]["l"] * (1 + _JOIN_TOL))}
    except Exception as e:  # noqa: BLE001 - a store that cannot be read: the fetch writes as it did
        import logging as _log
        _log.getLogger(__name__).warning("[bars] %s %s: the store's daily cannot be read beside the fetch (%s)", ticker, tf, type(e).__name__)
        return periods
    return [_ShortOfDays(p) if str(p["t"])[:10].replace("-", "") in lacking else p for p in periods]


#: every stored daily row of a ticker
_SHORT_ROWS = 60000


def _fetch_daily(ticker: str, max_bars: int, deep: bool = False) -> list[dict]:
    """Fetch daily bars from Massive API. If deep=True, also pull yfinance
    period='max' and merge for full pre-2006 history. The deep path is only
    invoked by the nightly universe warmer — live user requests never call
    yfinance, ensuring zero latency impact.
    """
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    from api.services.massive import get_agg_bars
    to_date = datetime.utcnow().strftime("%Y-%m-%d")
    # ~1.5 calendar days per trading day, capped at 30 years to avoid strftime crash
    lookback = min(int(max_bars * 1.5) + 30, 10950)
    from_date = (datetime.utcnow() - timedelta(days=lookback)).strftime("%Y-%m-%d")
    raw = get_agg_bars(ticker.upper(), from_date, to_date)
    massive_bars = _massive_raw_to_iso(raw, ticker)

    if deep:
        # Only nightly warmer asks for deep history — pulls yfinance and merges.
        yf_bars = _fetch_daily_yf(ticker)
        merged = _add_only_past_missed_split(ticker, _merge_daily_bars(yf_bars, massive_bars), massive_bars)
        return merged[-max_bars:]

    # Cold full-fetch: heal a lagging Massive tail from yfinance for thin
    # tickers so the FIRST paint is accurate (not just the delta self-heal).
    return _fill_daily_tail_with_yf(ticker, massive_bars)[-max_bars:]


def _fetch_weekly(ticker: str, max_bars: int, deep: bool = False) -> list[dict]:
    """Fetch weekly bars — daily from Massive (+ yfinance if deep), resampled."""
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    if deep:
        # Build deep daily series first, then resample. Need enough daily bars
        # to cover max_bars weeks: ~5 trading days/week + buffer.
        daily = _fetch_daily(ticker, max_bars * 7, deep=True)
        weekly = _add_only_periods(daily, _resample_weekly_iso(daily), "W")
        return _short_of_days_add_only(ticker, daily, weekly, "W")[-max_bars:]
    # Fast path: Massive recent + yfinance tail-fill when stale, resampled.
    to_date = datetime.utcnow().strftime("%Y-%m-%d")
    lookback = min(max_bars * 8, 10950)
    from_date = (datetime.utcnow() - timedelta(days=lookback)).strftime("%Y-%m-%d")
    days, failed = _vendor_days(ticker, from_date, to_date)
    daily = _fill_daily_tail_with_yf(ticker, days)
    weekly = _second_source_only_adds(failed, daily, _resample_weekly_iso(daily))
    return _short_of_days_add_only(ticker, daily, _first_period_partial_add_only(daily, weekly, "W"), "W")[-max_bars:]


def _resample_monthly(daily_bars: list[dict]) -> list[dict]:
    """Resample daily bars to monthly (year-month grouping)."""
    if not daily_bars:
        return []
    months = {}
    for bar in daily_bars:
        dt = datetime.utcfromtimestamp(bar["t"] / 1000)
        key = (dt.year, dt.month)
        if key not in months:
            months[key] = {
                "dt": dt.replace(day=1), "o": bar["o"], "h": bar["h"],
                "l": bar["l"], "c": bar["c"], "v": _bar_volume(bar),
            }
        else:
            m = months[key]
            m["h"] = max(m["h"], bar["h"])
            m["l"] = min(m["l"], bar["l"])
            m["c"] = bar["c"]
            m["v"] = m["v"] + _bar_volume(bar)
    result = []
    for m in sorted(months.values(), key=lambda x: x["dt"]):
        result.append({
            "t": m["dt"].strftime("%Y-%m-%d"),
            "o": m["o"], "h": m["h"], "l": m["l"], "c": m["c"], "v": m["v"],
        })
    return result


def _fetch_monthly(ticker: str, max_bars: int, deep: bool = False) -> list[dict]:
    """Fetch monthly bars — daily from Massive (+ yfinance if deep), resampled."""
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    if deep:
        daily = _fetch_daily(ticker, max_bars * 25, deep=True)  # ~21 trading days/month
        monthly = _add_only_periods(daily, _resample_monthly_iso(daily), "M")
        return _short_of_days_add_only(ticker, daily, monthly, "M")[-max_bars:]
    # Fast path: Massive recent + yfinance tail-fill when stale, resampled.
    to_date = datetime.utcnow().strftime("%Y-%m-%d")
    lookback = min(max_bars * 35, 10950)  # ~35 calendar days per month
    from_date = (datetime.utcnow() - timedelta(days=lookback)).strftime("%Y-%m-%d")
    days, failed = _vendor_days(ticker, from_date, to_date)
    daily = _fill_daily_tail_with_yf(ticker, days)
    monthly = _second_source_only_adds(failed, daily, _resample_monthly_iso(daily))
    return _short_of_days_add_only(ticker, daily, _first_period_partial_add_only(daily, monthly, "M"), "M")[-max_bars:]


def _bar_volume(bar: dict) -> float:
    """A bar's volume as a number, treating a MISSING or NULL volume as zero.

    ⚰⚰ `bar.get("v", 0)` LOOKED LIKE THIS AND WAS NOT. A default fires only when
    the KEY IS ABSENT; the bars store legally holds rows whose `v` is present and
    `None`, and those returned `None` straight into `w["v"] += …`. The result was
    a bare `TypeError` — not a `TableRefusal`, so a `tf(close, 'W')` scan over any
    symbol with one null-volume day crashed the sweep row instead of refusing it,
    intermittently and only on real data.

    ⚠️ ZERO, NOT NaN, AND THE CHOICE IS NARROW. This resampler feeds the CHART
    pipeline as well as the engine, and a NaN volume would blank a whole weekly
    candle over one missing day. A null volume means "no volume recorded for this
    session", which sums as nothing; the PRICE fields are untouched, so a week
    whose prices are known still answers about its prices.
    """
    v = bar.get("v")
    return 0 if v is None else v


def _iso_day_dt(t) -> datetime:
    """`datetime.strptime(t, "%Y-%m-%d")`, ~15x cheaper for the canonical `YYYY-MM-DD` key every stored daily row
    carries (capacity-500, 2026-11-28: a cold W/M serve resamples the whole daily history, ~8k rows, and strptime was
    ~40% of its 170-300 ms of GIL time). Anything else (unpadded, junk, a non-string) goes to strptime itself, so the
    result and the exception types are strptime's for every input."""
    if type(t) is str and len(t) == 10 and t[4] == "-" and t[7] == "-" and t.isascii():
        y, m, d = t[0:4], t[5:7], t[8:10]
        if y.isdigit() and m.isdigit() and d.isdigit():
            return datetime(int(y), int(m), int(d))
    return datetime.strptime(t, "%Y-%m-%d")


def _resample_weekly_iso(daily_bars: list[dict], ticker: str | None = None,
                         sessions_only: bool = True) -> list[dict]:
    """Resample our normalized daily bars (t = ISO date string) to weekly.
    Non-session daily rows are excluded (`date_bar_keys`) — a week is its sessions."""
    if not daily_bars:
        return []
    from api.services.date_bar_keys import session_daily
    weeks = {}
    # ``sessions_only=False``: every row as handed (the Pine interpreter's resample, ``ast_interpret._htf_resampled``,
    # which withholds by name a week holding a day without a session rather than leaving the row out of one lane)
    for bar in (session_daily(daily_bars, ticker) if sessions_only else daily_bars):
        try:
            dt = _iso_day_dt(bar["t"])
        except (ValueError, TypeError):
            continue
        key = dt.isocalendar()[:2]
        if key not in weeks:
            # Date the weekly candle by the week's CLOSE (Friday of the ISO
            # week), not its first trading day. Friday is a STABLE per-week
            # key — an in-progress week keeps one fixed timestamp as Mon..Fri
            # bars land, so daily updates REPLACE the candle instead of
            # minting a new key and duplicating it. (Holiday weeks still key
            # to the calendar Friday; it's a label, not a traded session.)
            friday = datetime.fromisocalendar(key[0], key[1], 5)
            weeks[key] = {
                "dt": friday, "o": bar["o"], "h": bar["h"],
                "l": bar["l"], "c": bar["c"], "v": _bar_volume(bar),
            }
        else:
            w = weeks[key]
            w["h"] = max(w["h"], bar["h"])
            w["l"] = min(w["l"], bar["l"])
            w["c"] = bar["c"]
            w["v"] += _bar_volume(bar)
    return [
        {
            "t": w["dt"].strftime("%Y-%m-%d"),
            "o": w["o"], "h": w["h"], "l": w["l"], "c": w["c"], "v": w["v"],
        }
        for w in sorted(weeks.values(), key=lambda x: x["dt"])
    ]


def _resample_monthly_iso(daily_bars: list[dict], ticker: str | None = None,
                         sessions_only: bool = True) -> list[dict]:
    """Resample our normalized daily bars (t = ISO date string) to monthly.
    Non-session daily rows are excluded (`date_bar_keys`) — a month is its sessions."""
    if not daily_bars:
        return []
    from api.services.date_bar_keys import session_daily
    months = {}
    for bar in (session_daily(daily_bars, ticker) if sessions_only else daily_bars):
        try:
            dt = _iso_day_dt(bar["t"])
        except (ValueError, TypeError):
            continue
        key = (dt.year, dt.month)
        if key not in months:
            months[key] = {
                "dt": dt.replace(day=1), "o": bar["o"], "h": bar["h"],
                "l": bar["l"], "c": bar["c"], "v": _bar_volume(bar),
            }
        else:
            m = months[key]
            m["h"] = max(m["h"], bar["h"])
            m["l"] = min(m["l"], bar["l"])
            m["c"] = bar["c"]
            m["v"] += _bar_volume(bar)
    return [
        {
            "t": m["dt"].strftime("%Y-%m-%d"),
            "o": m["o"], "h": m["h"], "l": m["l"], "c": m["c"], "v": m["v"],
        }
        for m in sorted(months.values(), key=lambda x: x["dt"])
    ]


def _normalize_since_param(since_str: str, date_tf: bool):
    """Parse the `?since=` query value into a comparable threshold.

    Handles three input shapes:
      - ISO date string (`"2024-01-15"`) for daily/weekly/monthly timeframes:
        passed through unchanged for string comparison
      - Unix seconds integer (`"1714579200"`) for intraday: parsed as int
      - Unix MILLISECONDS integer (`"1714579200000"`) for intraday: detected
        by magnitude and downscaled to seconds

    The millisecond case fires from the Phase 4 chart's gap-backfill
    (StockChart.jsx onRealtimeReconnect) which tracks the last live bar
    time in milliseconds (the WebSocket emit shape) and forwards that
    value verbatim as `since=${sinceMs}`. Without the auto-downscale,
    `b["t"] > since_val` is e.g. ``1714579200 > 1714579200000`` — always
    False — so EVERY WebSocket reconnect returns zero bars for the
    disconnect window, leaving a permanent gap on the chart. Across
    multiple reconnects per session this accumulates into the "gaps and
    weird construction" symptom the user reported.

    Returns the parsed threshold. Returns 0 (or "" for date_tf) on parse
    failure to match the historical default-empty behavior.
    """
    try:
        if date_tf:
            return since_str  # ISO date string comparison
        v = int(since_str)
        # Stored bar `t` values are unix seconds (~1.7e9 in 2024-2030).
        # Anything >= 1e11 is unambiguously milliseconds (year 5138+ in
        # seconds). Downscale to bring it back into the seconds domain
        # so the `>` comparison against bar["t"] is meaningful.
        if v >= 100_000_000_000:
            v //= 1000
        return v
    except (ValueError, TypeError):
        return "" if date_tf else 0


# ── A DEAD RECORD NEVER ANSWERS FOR A SYMBOL THAT TRADES AGAIN (2026-12-08) ──────────────────────
# ⛔ MEASURED ON PRODUCTION 2026-12-08: AGII (now the REX AI Growth & Income ETF), NLST (Netlist, back on
# Nasdaq), MAPS and SBDS (both still trading, MAPS 1.8M shares on 12-07) answered every intraday tf with
# `{"bars": [], "no_data": true, "reason": "delisted"}` while tf=D served rows dated 12-07/12-08 -- from
# the SAME frozen branch, which reads whatever the store holds under the bare key. The registry
# (`delisted_tickers_bulk.json`, enumerated once) still keys their dead records by the bare symbol
# (AGII delisted 2018-05-07, NLST 2018-09-27, MAPS 2026-04-27, SBDS 2026-04-06). MAPS and SBDS are not in
# the vendor's active reference list either, so no list-based exclusion catches them.
# ⭐ THE RULE, one for every timeframe: the registry's record answers only while the store shows NO trade
# for the requested symbol after BOTH the record's last date AND the start of the recent window. A recent
# trade after the delisting means the symbol trades again (a reused ticker or the same company relisted):
# the request takes the normal live path. The recent window keeps a record whose date is merely early
# (BK: registry 2026-05-21, last trade 2026-07-17) dead. Verdict cached per symbol per ET day (one index
# seek per symbol per day); a registry correction (another last date) re-asks at once.
# ⛔ A store fault is not evidence: the registry's answer stands and nothing is cached.
_TRADING_AGAIN_DAYS = 14   # calendar days: longer than any market closure and a thin name's quiet week
_trading_again: dict = {}  # SYMBOL -> ((et_day, last_date), verdict); bounded by the registry's size


def delisted_serve_record(ticker: str, now: datetime | None = None) -> dict | None:
    """The delisted record `/api/bars/{ticker}` serves from, or None when the symbol is not a
    registered dead entity OR trades again (the live path answers it then)."""
    from api.services import delisted_registry as _dr
    rec = _dr.resolve(ticker)
    if rec is None:
        return None
    last = str(rec.get("last_date") or rec.get("delisted_date") or "").replace("-", "")
    if not last.isdigit():
        return rec
    t = str(ticker or "").strip().upper()
    today = (now or datetime.now(_ZI("America/New_York"))).date()
    key = (today.isoformat(), last)
    hit = _trading_again.get(t)
    if hit is not None and hit[0] == key:
        return None if hit[1] else rec
    floor = max(int(last), int((today - timedelta(days=_TRADING_AGAIN_DAYS)).strftime("%Y%m%d")))
    try:
        again = bool(_sqlite.has_daily_trade_after(t, floor))
    except Exception:
        return rec
    _trading_again[t] = (key, again)
    return None if again else rec


def delisted_never_traded_after(ticker: str):
    """(2026-12-08) True when `ticker` is a registered dead entity and THIS store holds no daily row with a trade
    (v > 0) after its record's last date, at any time since and in any spelling (stricter than
    `delisted_serve_record`'s recent window); False when it holds one; None on any doubt (no record, no date, a store
    that cannot be read). The device seed lets a delisted claim hold all session only on True."""
    from api.services import delisted_registry as _dr
    try:
        rec = _dr.resolve(ticker)
        if rec is None:
            return None
        last = str(rec.get("last_date") or rec.get("delisted_date") or "").replace("-", "")
        if not (len(last) == 8 and last.isdigit()):
            return None
        t = str(ticker or "").strip().upper()
        spells = {s for s in (t, t.replace(".", "-"), t.replace("-", ".")) if s}
        return not any(_sqlite.has_daily_trade_after(s, int(last)) for s in spells)
    except Exception:  # noqa: BLE001 - doubt
        return None


def _get_delisted_bars_response(record: dict, tf: str, bars: int, serve_as: str | None = None) -> JSONResponse:
    """Serve a DELISTED entity's FROZEN historical bars.

    A dead company's data never changes, so this is a deliberately simple fetch-once /
    store-forever path — no live updates, no freshness, no deltas, no yfinance tail-fill.
    It is fully ISOLATED from the live `_get_bars_inner` path (which assumes a tradeable
    ticker), so it can't regress live charts.

    ⭐ TICKER-REUSE SAFETY (the whole reason this exists): it fetches the PROVIDER symbol
    (record['provider_symbol'], e.g. bare 'BSC') DATE-CLAMPED to [first_date, last_date]
    (this entity's trading life), but caches / stores under the entity KEY
    (record['ticker'], e.g. 'BSC-OLD'). So Bear Stearns is fetched as BSC[2003..2008] and
    lives under 'BSC-OLD', while the live BSC ETN keeps its own separate cache — the two
    eras of a reused symbol can NEVER combine into one chart, because the date clamp means
    the provider physically can't return the other era's bars."""
    key = str(record.get("ticker") or "").upper()
    provider = str(record.get("provider_symbol") or key)
    # `serve_as` = the symbol the CLIENT requested (e.g. bare "BSC" aliased to this entity).
    # We fetch the provider clamped + cache/respond under serve_as so the frontend's cache
    # key stays consistent with what it asked for, while still getting the clean clamped data.
    serve_key = str(serve_as or key).upper()
    last_date = record.get("last_date") or record.get("delisted_date") or datetime.utcnow().strftime("%Y-%m-%d")
    first_date = record.get("first_date") or "1990-01-01"
    date_tf = tf in ("D", "W", "M")
    cache_key = f"delisted_bars_{serve_key}_{tf}_{bars}"

    hit = cache.get(cache_key)
    if hit is not None:
        _mark_serve("delisted-mem")
        return JSONResponse(content=hit, headers={"Cache-Control": "no-store"})

    # A dead company has no intraday feed worth serving from decades-old daily aggs —
    # only D/W/M are meaningful.
    # ⛔ (2026-11-27, CPRX) THE EMPTY ANSWER SAYS SO. This used to return a bare
    # `{"bars": []}`: no `no_data`, no reason, no serve label. The client cannot tell that
    # from a live chart with nothing yet, so a member opening CPRX (acquired 2026-07-15,
    # in the bulk registry) on any intraday tf saw a blank chart, and the response read
    # `Server-Timing: bars;desc="entry"` (the reset label) like an empty cache hit. The
    # shape is the router's `_no_data_response`: 200, an empty list, `no_data`, the reason.
    # Not cached: the registry decides, so a registry correction takes effect at once.
    if not date_tf:
        from api.services.delisted_registry import NO_DATA_REASON
        _mark_serve("delisted-no-intraday")
        return JSONResponse(content={"ticker": serve_key, "tf": tf, "bars": [],
                                     "no_data": True, "reason": NO_DATA_REASON},
                            headers={"Cache-Control": "no-store"})
    _mark_serve("delisted")

    # Frozen store: once SQLite holds this entity's bars (under serve_key), serve them — the
    # data is immutable, so a stored series is authoritative and never re-fetched.
    try:
        stored = _sqlite.get_bars(serve_key, tf, bars)
    except Exception:
        stored = []
    if stored:
        payload = {"ticker": serve_key, "tf": tf, "bars": _fmt_sqlite_bars(stored, tf, serve_key)}
        cache.set(cache_key, payload, ttl=604800)
        return JSONResponse(content=payload, headers={"Cache-Control": "no-store"})

    # Cold: fetch the PROVIDER symbol, date-CLAMPED to this entity's life, then resample.
    try:
        from api.services.massive import get_agg_bars
        raw = get_agg_bars(provider, first_date, last_date)
    except Exception:
        raw = []
    daily = _massive_raw_to_iso(raw)
    if tf == "W":
        series = _resample_weekly_iso(daily)
    elif tf == "M":
        series = _resample_monthly_iso(daily)
    else:
        series = daily
    series = series[-bars:] if (bars and series) else series
    if series:
        try:
            _sqlite.put_bars(serve_key, tf, series, date_tf=True)   # store under serve_key, frozen
        except Exception:
            pass
    payload = {"ticker": serve_key, "tf": tf, "bars": series}
    # Cache a real series long (immutable); cache an empty result briefly (transient miss).
    cache.set(cache_key, payload, ttl=(604800 if series else 300))
    return JSONResponse(content=payload, headers={"Cache-Control": "no-store"})


# Symbol continuity for replay: a few symbols were RENAMED and the provider stores each era's
# history under the symbol of that era. Map (ticker, cutoff-date) → the symbol that actually
# holds the requested era, so a replay to e.g. QQQ in 2010 serves the QQQQ-era history instead
# of stopping dead at the 2004 symbol change. ISO 'YYYY-MM-DD' compares correctly as strings.
# Scoped to the replay pre-cutoff path only (normal/live charts untouched) — the small, targeted
# slice of the broader symbol-continuity work. Extend as more cases surface.
_REPLAY_SYMBOL_ERAS = {
    "QQQ": [("2004-12-01", "2011-03-22", "QQQQ")],   # QQQ → QQQQ (Nasdaq listing) → back to QQQ
}


def _replay_effective_symbol(ticker: str, to_str: str) -> str:
    for lo, hi, alias in _REPLAY_SYMBOL_ERAS.get(ticker, ()):
        if lo <= str(to_str) <= hi:
            return alias
    return ticker


# ── NO SPLICE ACROSS AN UNPROVEN GAP (2026-11-27) ─────────────────────────────────
# ⛔ MEASURED ON PRODUCTION: MSFT 15m `to=2016-06-30` bars=1000 answered 999 rows "spanning"
# 2008-05-13 -> 2016-06-30: 998 dense rows of June 2016 plus ONE row from an older island
# that an earlier replay had stored. AAPL 60m bars=20000 (the newest-N read) stitched
# 2008/2012/2016/2020 islands into one series with four 3-4-year jumps. The store holds
# whatever windows were ever fetched; a read of "the N rows before X" walks straight through
# a hole nobody ever fetched, and both coverage checks (`len >= 0.9 * bars`, newest row within
# 7 days) call the result covered, so the hole is never asked for. The chart draws the two
# eras as adjacent candles, and its scroll-back then asks from the island's date, so the
# skipped years are never requested at all.
# ⭐ THE RULE: an intraday read is cut at the first gap longer than `_SPLICE_GAP_S` (newest
# side kept) UNLESS the provider was asked for a stretch that spans the whole gap: then the
# hole is what the provider has (a halt, a thin name) and the read continues through it.
# Proof is per (ticker, tf), in process, merged, for `_PROVEN_SPAN_TTL`; a lost proof costs
# one re-fetch, never a wrong answer. 7 calendar days: the longest market closure on record
# (Sep 2001) leaves a gap just under 7 days between bars.
_SPLICE_GAP_S = int(float(_os.environ.get("BARS_SPLICE_GAP_DAYS", "7")) * 86400)
_PROVEN_SPAN_TTL = int(_os.environ.get("BARS_PROVEN_SPAN_TTL_SECONDS", str(24 * 3600)))
_PROVEN_SPAN_MAX = 64
_INTRADAY_TFS_SET = frozenset(("1", "5", "15", "30", "60"))
# ⭐ ITS OWN STORE, NOT THE SHARED LRU. The app cache holds 1,000 keys and bars payloads churn
# it; a proof evicted there would cost a thin name a re-fetch on every read. One small list of
# (lo, hi) pairs per (ticker, tf) that was ever fetched.
_proven_cache = _TTLCache(max_size=int(_os.environ.get("BARS_PROVEN_SPAN_KEYS", "50000")))


def _proven_key(ticker_up: str, tf: str) -> str:
    return f"vspan_{ticker_up}_{tf}"


def proven_spans(ticker: str, tf: str) -> list:
    """[(lo, hi), ...] unix-second stretches the provider has answered for (merged, sorted).
    ⭐ (2026-12-19) THIS PROCESS'S PROOFS AND THE STORE'S (`proven_span_store`): bars-api's 13 follower processes never
    ask the provider, so a proof held only in the leader's memory left them cutting every thin chart the leader served
    whole (APAC 60m: 8 rows or 274, by process). A seed build reads only the state it began with (`_frozen_state`)."""
    key, held = _proven_key(str(ticker).upper(), tf), _frozen_state()
    if held is not None:
        got = held["proofs"].get(key)
        return list(got) if got else []
    got = list(_proven_cache.get(key) or ())
    try:
        from api.services import proven_span_store as _pss
        stored = _pss.spans(ticker, tf)
    except Exception:                      # noqa: BLE001 - no stored proof
        stored = []
    if not stored:
        return got
    merged: list = []
    for a, b in sorted(got + stored):
        if merged and a <= merged[-1][1] + 1:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    return merged


def note_provider_span(ticker: str, tf: str, lo: int, hi: int) -> None:
    """Record that the provider answered for [lo, hi] and what it had there is stored."""
    try:
        lo, hi = int(lo), int(hi)
        if tf not in _INTRADAY_TFS_SET or hi <= lo:
            return
        spans = sorted(proven_spans(ticker, tf) + [(lo, hi)])
        merged: list = []
        for a, b in spans:
            if merged and a <= merged[-1][1] + 1:          # touching day bounds join too
                merged[-1] = (merged[-1][0], max(merged[-1][1], b))
            else:
                merged.append((a, b))
        _proven_cache.set(_proven_key(str(ticker).upper(), tf), merged[-_PROVEN_SPAN_MAX:],
                          ttl=_PROVEN_SPAN_TTL)
    except Exception:                      # noqa: BLE001 — a missing proof only costs a re-fetch
        return
    try:
        # (2026-12-19) and in bars.db: every process of this store, and the next boot, read it (`proven_span_store`)
        from api.services import proven_span_store as _pss
        _pss.record(ticker, tf, lo, hi)
    except Exception:                      # noqa: BLE001
        pass


def _note_fetch_span(ticker_up: str, tf: str, rows, checked_at: float) -> None:
    """A full / deep fetch asked at `checked_at` answered `rows` and they are stored: the
    provider has nothing else between its oldest row and `checked_at`. ⛔ Never from a
    FALLBACK answer (FMP RTH-only, yfinance 7 days): its holes are not the provider's."""
    if tf not in _INTRADAY_TFS_SET or _last_intraday_fetch_was_fallback():
        return
    try:
        ts = [int(b["t"]) for b in (rows or []) if isinstance(b.get("t"), (int, float))]
        if ts:
            note_provider_span(ticker_up, tf, min(ts), int(checked_at))
    except Exception:                      # noqa: BLE001
        pass


_itemgetter0 = _itemgetter(0)


def _contiguous_tail(ticker_up: str, tf: str, rows):
    """The run of `rows` (oldest-first, ts first) ending at the newest row that crosses no
    unproven gap. Non-intraday tfs and short reads pass through untouched.
    ⚡ The warm path pays two C-level passes (itemgetter map + max over the deltas, ~1 ms
    on 20,000 rows); the Python walk runs only on a read that HAS a long gap."""
    if tf not in _INTRADAY_TFS_SET or not rows or len(rows) < 2:
        return rows
    gap = _SPLICE_GAP_S
    try:
        if rows[-1][0] - rows[0][0] <= gap:          # the whole read is shorter than one gap
            return rows
        ts = list(map(_itemgetter0, rows))
        if max(map(_op_sub, ts[1:], ts[:-1])) <= gap:
            return rows
    except TypeError:                                 # a non-numeric ts: never guess, pass through
        return rows
    spans = proven_spans(ticker_up, tf)
    newer = ts[-1]
    for i in range(len(ts) - 1, 0, -1):
        older = ts[i - 1]
        if newer - older > gap and not any(lo <= older and newer <= hi for lo, hi in spans):
            return rows[i:]
        newer = older
    return rows


#: `0`: `read_newest` reads the night's rows too and drops them after, as before 2026-12-30 (read once, at import).
_READ_WITHOUT_NIGHT = _os.environ.get("BARS_READ_WITHOUT_NIGHT", "1").strip() != "0"


def read_newest(ticker: str, tf: str, n: int, with_raw: bool = False):
    """THE chart read of a series' newest `n` rows: `bars_sqlite.get_bars` cut at the first
    unproven gap (`_contiguous_tail`). Every path that SERVES (or seeds, or caches for serving)
    a newest-N intraday window reads through this, never `get_bars` directly.

    `with_raw=True` returns `(rows, stored_n)`: `stored_n` is how many rows the store HELD
    for the ask, before the cut. ⛔ DEPTH IS JUDGED ON `stored_n`, NEVER ON THE CUT
    (review #2951 M3): a cut is "do not draw across this hole", not "fetch the newest
    window again". Counted as missing depth, a name the provider has not printed for days
    (whose full fetch comes back stale, persists nothing and so proves nothing) was cut,
    called partial and refetched on every poll. The hole behind a cut is filled by the
    chart's own scroll-back (`to=`, `_fill_to_window`) and the background deepfill."""
    t = str(ticker).upper()
    # ⭐ (2026-12-07) THE NEWEST `n` ROWS THE SERVE PATH KEEPS. `_fmt_sqlite_bars` drops an equity's rows outside its
    # extended session (20:00-04:00 ET, weekends, holidays), and the store holds such rows (overnight prints). Read
    # first and clamped after, a small ask was emptied all night (production 2026-12-07 08:08Z: AAPL tf=5 bars=60 -> 0
    # rows, MSFT -> 1; the chart's ~1,152-row ask lost ~90) while the depth test called the series whole. So the rows
    # the clamp would drop are dropped HERE and the read goes deeper while the store has more (bounded:
    # `_READ_NEWEST_CAP`). `stored_n` counts the kept rows: the depth a chart can draw. No off-session rows: one read.
    clamp = False
    if tf in _INTRADAY_TFS_SET and n > 0:
        try:
            clamp = not _clamp_exempt(t)       # the serve path's own switch (`_fmt_sqlite_bars`): one answer for both
        except Exception:                  # noqa: BLE001 - a clamp that cannot be read: the read as it was
            clamp = False
    read, k, cap = _sqlite.get_bars, n, _READ_NEWEST_CAP(n)
    if clamp and _READ_WITHOUT_NIGHT and read is _sqlite.ROW_READER:
        # (2026-12-30) The night's rows stay in the store, so one read is enough: an eighth more than asked covers the
        # hour a night that only the calendar can judge (one in seventeen). Short all the same (a holiday week): deeper,
        # below. A swapped-in reader (a test, a host) keeps every row it serves on itself.
        read, k = _sqlite.get_bars_without_night, n + n // 8 + 8
    while True:
        raw = read(t, tf, k)
        if not clamp or not raw:
            kept = raw
            break
        try:
            kept = [r for r in raw if in_extended_session(r[0])]
        except Exception:                  # noqa: BLE001 - an unreadable stamp: the rows as read
            kept = raw
            break
        if len(kept) == len(raw):
            kept = raw                     # (the common case: the very list the store returned)
            break
        if len(kept) >= n or len(raw) < k or k >= cap:
            break
        k = min(cap, max(k * 2, k + (n - len(kept)) * 2))
    if kept and len(kept) > n:
        kept = kept[-n:]
    rows = _contiguous_tail(t, tf, kept)
    if rows is not kept and kept and len(rows) < len(kept):
        _note_cut(t, tf, kept, rows, n)
    return (rows, len(kept or ())) if with_raw else rows


def _note_cut(t: str, tf: str, kept, rows, n: int) -> None:
    """The read was cut at an unproven gap: ask `bars_hole_fill` to fill or prove it (queued; never waits, never
    raises). Never from a seed build (its reads are of a frozen state; the worker has no hole fill)."""
    try:
        if _frozen_state() is not None:
            return
        from api.services import bars_hole_fill as _hf
        _hf.note_cut(t, tf, kept[len(kept) - len(rows) - 1][0], rows[0][0], n)
    except Exception:                      # noqa: BLE001 - a missed ask is asked again on the next cut read
        pass


def _READ_NEWEST_CAP(n: int) -> int:
    """How deep `read_newest` may read for an ask of `n` while off-session rows stand in the way."""
    return max(int(n) * 4, int(n) + 2000)


def _et_day_bounds(ymd: str) -> tuple[int, int]:
    d = datetime.strptime(str(ymd), "%Y-%m-%d")
    tz = _ZI("America/New_York")
    return (int(datetime(d.year, d.month, d.day, 0, 0, 0, tzinfo=tz).timestamp()),
            int(datetime(d.year, d.month, d.day, 23, 59, 59, tzinfo=tz).timestamp()))


def _rows_per_session(rows) -> float | None:
    """Observed rows per ET session of a read (None under two sessions: too little to say)."""
    try:
        tz = _ZI("America/New_York")
        days = {datetime.fromtimestamp(int(r[0]), tz).date() for r in rows}
        return (len(rows) / len(days)) if len(days) >= 2 else None
    except Exception:                      # noqa: BLE001
        return None


def _to_window_lookback_days(tf: str, bars: int, run, density_rows=None) -> int:
    """Calendar days to fetch before a `to=` window's oldest row (or before the cutoff when
    nothing is stored) so the window can reach `bars`. Sized from the series' OBSERVED rows
    per session; with no observation, from the REGULAR session (6.5 h), which over-fetches a
    name that prints extended hours rather than under-fetching a thin one. ⛔ Never from
    `16*60/tf`: that assumes every extended-hours slot prints, a stock prints ~31-47 of 64
    15m slots, and the window came back SHORT (MSFT 15m: 998 of 1000)."""
    mult = max(int(tf), 1)
    density = (_rows_per_session(density_rows if density_rows is not None else run)
               or max(1.0, 390.0 / mult))
    need = int(bars) - (len(run) if run else 0)
    need = max(1, min(need, _REPLAY_INTRADAY_COLD_BARS))
    return min(_TO_FILL_ROUND_MAX_DAYS, max(10, int(need / max(density, 1.0) * 1.5) + 5))


#: Rounds a `to=` window job may fetch further back while its contiguous run is short.
_TO_FILL_MAX_ROUNDS = int(_os.environ.get("BARS_TO_FILL_MAX_ROUNDS", "4"))
#: The widest window one fill round may ask for (also `_to_window_lookback_days`'s ceiling).
_TO_FILL_ROUND_MAX_DAYS = 400
#: The provider's intraday floor (Replay Mode, `_fetch_intraday_range`).
_INTRADAY_FLOOR_YMD = "2003-09-01"


#: (review of #3011, F2) the empty stretch before a window that proves a LISTING'S START. Two empty rounds as small as
#: 10/20 days are a vendor gap or a halt, not the start of a series: they end the fill but prove nothing.
_TO_LISTING_EMPTY_DAYS = 400


def _fill_to_window(fetch, ticker_up: str, tf: str, bars: int, to_key: int,
                    from_ymd: str, to_ymd: str) -> tuple:
    """Fetch [from_ymd, to_ymd], persist it, PROVE the span; while the contiguous run ending
    at the cutoff is still short of `bars`, fetch the stretch before (window doubling) until
    the count is reached, the provider's floor, `_TO_FILL_MAX_ROUNDS`, or two EMPTY windows
    in a row (the provider has no more there: a listing's start; one empty window alone
    does not stop it, a halt can outlast one). Raises on a provider or store fault, so the
    caller leaves the window un-marked and the next ask retries. `fetch` is resolved by the
    caller once, so every round asks the same provider.
    Returns `(reason, count)`: `count` = the rows of the run ending at the cutoff; `reason` = "count" (the ask is
    held), "floor" (the provider's floor reached), "listing" (no DAILY bar before the run's oldest row, or the
    symbol's listing day from `bars_series_start`: the series starts there, a FACT), "listing-span" (two empty rounds
    spanning >= `_TO_LISTING_EMPTY_DAYS` while the daily says the series traded before: final for the asking tier only,
    a RULE, never shared with another tier: `_settle_window`), "gap" (two empty rounds and the daily says the series
    traded before, or the provider faulted: proves nothing), "rounds" (rounds used up)."""
    lo_ymd, hi_ymd = str(from_ymd), str(to_ymd)
    # ⭐ (2026-12-22) THE FILL STOPS AT THE SYMBOL'S CURRENT COMPANY (`bars_series_start`: another company's bars sit
    # under a reused symbol, and the store's read door no longer reads them). Asked for the days before, the vendor
    # answers with the earlier holder's bars, the run never grows, and the window would fill for good. The listing day
    # is the floor: nothing before it is asked for, and reaching it ends the fill "listing" (final).
    from api.services import bars_series_start as _series_start
    # ⛔ (review of #5858, D1) ONLY A LISTING FLOOR MOVES THE FIRST ROUND. Clamped for every symbol, a cutoff before the
    # provider's own floor (AAPL 15m `to=2001-01-05`) asked for 2003-09-01..2001-01-05, and the vendor answers an
    # inverted range HTTP 400 ("The parameter 'to' cannot be a time that occurs before 'from'", read 2026-12-22): a
    # raise, the 20 s fail key, a warming 503 for good. A symbol outside the table walks exactly as it always did.
    floor_ymd, floor_why = _INTRADAY_FLOOR_YMD, "floor"
    _listed = _series_start.cut_day(ticker_up, tf)
    if _listed and _listed > floor_ymd:
        floor_ymd, floor_why = _listed, "listing"
        if hi_ymd < floor_ymd:
            return "listing", 0            # the whole window lies before the listing: nothing to ask for
        lo_ymd = max(lo_ymd, floor_ymd)
    empty_rounds = 0
    empty_days = 0
    run = []
    for _round in range(max(1, _TO_FILL_MAX_ROUNDS)):
        _t0 = _time.time()                 # this fetch's provider check instant
        got = [b for b in fetch(ticker_up, tf, lo_ymd, hi_ymd, raise_errors=True)
               if int(b.get("t", 0)) <= to_key]
        if got:
            try:
                with _provider_write(_t0):
                    _put_bars_bounded(ticker_up, tf, got, date_tf=False)   # sliced in market hours
            except Exception as _we:       # noqa: BLE001
                import logging as _log_tw
                _log_tw.getLogger(__name__).warning(
                    "[bars] to= window write failed %s tf=%s to=%s: %s: %s",
                    ticker_up, tf, hi_ymd, type(_we).__name__, _we)
                raise
        _span_days = (datetime.strptime(hi_ymd, "%Y-%m-%d") - datetime.strptime(lo_ymd, "%Y-%m-%d")).days
        empty_rounds = 0 if got else empty_rounds + 1
        empty_days = 0 if got else empty_days + _span_days
        note_provider_span(ticker_up, tf, _et_day_bounds(lo_ymd)[0],
                           min(int(to_key), _et_day_bounds(hi_ymd)[1]))
        run = _contiguous_tail(ticker_up, tf, _sqlite.get_bars_before(ticker_up, tf, bars, to_key))
        if len(run) >= int(bars):
            return "count", len(run)
        if lo_ymd <= floor_ymd:
            return floor_why, len(run)
        if empty_rounds >= 2:
            # ⛔⛔ (review of #6050, F1) the DAILY is asked FIRST: its "no bar before" is a fact about the series, while
            # two empty rounds spanning `_TO_LISTING_EMPTY_DAYS` are only a rule (a halt or a dark stretch of 400+ days
            # with real intraday before it ends the same way). The rule keeps its old meaning for the tier that asked
            # ("listing-span", final there) and is never handed to another tier.
            # ⛔⛔ (review of #3011, F2 round 2) the rounds grow only x2 from density, so a RECENT listing's empty
            # rounds span ~60 days, never 400: without a second fact it was never proven, and its window answered
            # `filling` (or, scrolled back past the start, the warming 503) forever. The DAILY series is that fact:
            # no daily bar in the stored daily or the provider's daily before the run's oldest row (before the
            # cutoff, when the run is empty) = the series starts there.
            try:
                if run:
                    _through = (datetime.fromtimestamp(int(run[0][0]), _ZI("America/New_York")).date()
                                - timedelta(days=1)).isoformat()
                else:
                    _through = datetime.fromtimestamp(int(to_key), _ZI("America/New_York")).date().isoformat()
            except Exception:              # noqa: BLE001
                _through = None
            if _through and _daily_traded_through(ticker_up, _through) is False:
                return "listing", len(run)
            if empty_days >= _TO_LISTING_EMPTY_DAYS:
                return "listing-span", len(run)
            return "gap", len(run)
        # ⛔ EACH ROUND IS SIZED, NEVER BLINDLY DOUBLED (review #2951 L2). Doubling alone took a
        # thin 1m name from a 400-day first window to 3,200 days by the last round. The next
        # window is what the rows still missing need at the run's OBSERVED density
        # (`_to_window_lookback_days`, <= 400 days); only after an EMPTY window (a halt the
        # density says nothing about) does it grow, to twice the last one, still <= 400.
        span = (datetime.strptime(hi_ymd, "%Y-%m-%d") - datetime.strptime(lo_ymd, "%Y-%m-%d")).days
        days = _to_window_lookback_days(tf, bars, run)
        if empty_rounds:
            days = min(_TO_FILL_ROUND_MAX_DAYS, max(days, span * 2))
        hi_ymd = lo_ymd
        lo_ymd = max(floor_ymd, (datetime.strptime(hi_ymd, "%Y-%m-%d")
                                 - timedelta(days=days)).strftime("%Y-%m-%d"))
    return "rounds", len(run)


def _daily_traded_through(ticker_up: str, through_iso: str):
    """Did the series trade on or before `through_iso` (YYYY-MM-DD)? True when the stored daily or the provider's
    daily holds a bar there (the provider over the `_TO_LISTING_EMPTY_DAYS` before it); False when neither does and
    the provider ANSWERED (no fault: `provider_fault_scope`); None when the provider faulted (unknown, proves nothing)."""
    try:
        through_key = int(through_iso.replace("-", ""))
        if _sqlite.get_bars_before(ticker_up, "D", 1, through_key):
            return True
    except Exception:                      # noqa: BLE001 — the store unreadable: ask the provider
        pass
    try:
        from api.services import massive, provider_fault_scope
        d = datetime.strptime(through_iso, "%Y-%m-%d")
        frm = (d - timedelta(days=_TO_LISTING_EMPTY_DAYS)).strftime("%Y-%m-%d")
        with provider_fault_scope.scope() as sc:
            raw = massive.get_agg_bars(ticker_up, frm, through_iso)
        if raw:
            return True
        return False if sc.clean else None
    except Exception:                      # noqa: BLE001
        return None


#: (review of #3011, LOAD) after a window fetch that did not prove the window, re-asks inside this many seconds answer
#: from the store (filling / warming) without a new provider fetch.
_TO_WINDOW_FAIL_TTL = 20


def _to_window_proven(marker, bars) -> bool:
    """The `towin_*` marker proves the store holds all there is for an ask of `bars`: the fill ended FINAL (the
    provider's floor, a listing's start) or it held at least `bars` rows. A marker set for a smaller ask in the same
    depth tier does not prove a larger one; a marker of the old shape (`1`) proves nothing."""
    return isinstance(marker, dict) and (bool(marker.get("final"))
                                         or int(marker.get("n") or 0) >= min(int(bars), _REPLAY_INTRADAY_COLD_BARS))


# ⛔⛔ (2026-11-30, speed rig 46333236633: 23 x 503 on ONE route) A WINDOW THE VENDOR HAS NO INTRADAY FOR SETTLES.
# MAGN is Glatfelter renamed (2024-11-05): its DAILY runs back to 1980 (the predecessor's graft), its intraday starts at
# the rename. A dated read ending before that walked back to two empty rounds, the daily said the series traded, so the
# fill ended "gap" (proves nothing), the 20 s fail key expired, the next ask fetched again: a warming 503 every ~3 s to
# the client and a vendor refetch every ~20 s, forever. Now: two "gap" ends at least _TO_WINDOW_FAIL_TTL apart AND a
# one-bar vendor read (sort desc, limit 1, ending at the cutoff) that holds NO intraday bar at or before the cutoff
# settle the window as "no intraday history before here" (final for _TO_WINDOW_TTL; a 200 no_data answer, reason
# `no_intraday_history`). A gap where the vendor DOES hold earlier bars stays warming (a temporary vendor gap).
# BACKSTOP (review of #3378, B1): a window that has been warming for _TO_WINDOW_WARM_SLOW_S since its FIRST warming
# answer (time, never hits: several charts reach any hit count in seconds) answers a SLOWER warming 503 (Retry-After
# _TO_WINDOW_WARM_SLOW_RETRY, no-store): never terminal, never cached, so a real slow fill still lands. A fill that
# proves the window resets it.
_TO_WINDOW_WARM_SLOW_S = float(_os.environ.get("BARS_TO_WINDOW_WARM_SLOW_S", "60"))
_TO_WINDOW_WARM_SLOW_RETRY = int(_os.environ.get("BARS_TO_WINDOW_WARM_SLOW_RETRY", "30"))


def _vendor_has_intraday_before(ticker_up: str, tf: str, to_key: int) -> bool:
    """Is there ANY `tf` bar at or before `to_key` (unix s)? "No" only on the vendor's AFFIRMATIVE empty (review of
    #3378, B2): status OK / DELAYED with the results present and empty (or resultsCount 0), on TWO reads. Anything
    else (an error status, a missing results key, a provider fault) RAISES: never read as "none"."""
    return _vendor_intraday_before(ticker_up, tf, to_key)[0]


def _vendor_intraday_before(ticker_up: str, tf: str, to_key: int) -> tuple:
    """`(has, last_s)`: `_vendor_has_intraday_before`'s answer (the same one read, the same affirmative-empty rule, the
    same raise) and, when the vendor holds a bar, the unix second of the NEWEST `tf` bar at or before `to_key` (the read
    is `sort=desc&limit=1`), or None when its time cannot be read (2026-12-26: `bars_symbol_since` measures how long
    before a reused symbol's current company its earlier holder stopped trading)."""
    from api.services.massive import _REST_BASE, _get_client, to_polygon_symbol
    client = _get_client()
    url = (f"{_REST_BASE}/v2/aggs/ticker/{to_polygon_symbol(ticker_up)}/range/{int(tf)}/minute/"
           f"{_INTRADAY_FLOOR_YMD}/{int(to_key) * 1000}?adjusted=true&sort=desc&limit=1&apiKey={client._api_key}")
    for _read in range(2):
        data = client._get(url)
        if not isinstance(data, dict) or str(data.get("status") or "").upper() not in ("OK", "DELAYED"):
            raise RuntimeError(f"vendor probe status {data.get('status') if isinstance(data, dict) else type(data)}")
        res = data.get("results")
        if res:
            # the NEWEST readable bar time (ms -> s) over what came back: `limit=1` asks one, and a vendor that ignored
            # `sort=desc` or the limit can never hand the oldest one in as the newest
            last = None
            try:
                ts = [b.get("t") for b in res if isinstance(b, dict)] if isinstance(res, list) else []
                ts = [int(t) for t in ts if isinstance(t, (int, float)) and not isinstance(t, bool) and t > 0]
                if ts:
                    last = max(ts) // 1000
            except Exception:  # noqa: BLE001 - a bar without a readable time is still a bar
                last = None
            return True, last
        if not (isinstance(res, list) and res == []) and data.get("resultsCount") != 0:
            raise RuntimeError("vendor probe: no affirmative empty (no results key, no resultsCount 0)")
    return False, None


def _run_first_t(ticker_up: str, tf: str, bars: int, to_key: int):
    """The oldest stored row of the window's run (`_window_read`), or None when it holds none."""
    try:
        rows, _trimmed = _window_read(ticker_up, tf, bars, to_key)
        return int(rows[0][0]) if rows else None
    except Exception:  # noqa: BLE001 - no run read: the probe stays at the cutoff, which can only refuse
        return None


def _win_history_rev(ticker_up: str, tf: str):
    """The series' served `history_rev` (a window verdict stands only at the rev it was earned at), or None (unreadable:
    no verdict is written or read)."""
    try:
        return int(_sqlite.series_meta(ticker_up, tf).get("history_rev") or 0)
    except Exception:  # noqa: BLE001
        return None


def _win_settled_key(ticker_up: str, tf: str, to_str: str) -> str:
    return f"towin_{ticker_up}_{tf}_{to_str}_settled"      # (no depth tier: every tier reads it)


def _win_none_key(ticker_up: str, tf: str) -> str:
    return f"towin_{ticker_up}_{tf}_nonethrough"


def _settle_window(ticker_up: str, tf: str, to_str: str, to_key: int, n: int, none: bool, defer=None) -> None:
    """⭐ (2026-12-22, production VRME 60m at 2016-02-25: `bars=5000` settled, `bars=300` warming) A WINDOW'S FINAL VERDICT
    IS EVERY TIER'S. "Final" (the fill reached the provider's floor or a listing's start, or the vendor holds nothing
    older: `_note_gap_end`) says the store holds ALL there is before the cutoff, whatever depth asked: a shallower or a
    deeper ask of the same window reads it (`_window_settled`) instead of a fill of its own that may end "gap". Kept in
    memory and in bars.db (`to_window_verdict_store`: a restart, an evicted marker, another process of the store), at
    the series' `history_rev`. A `none` verdict (the vendor's own "nothing at or before") covers every earlier cutoff.
    ⛔ ONLY FACTS ARE SHARED (review of #6050, F1): the floor, a listing (the daily, the listing day), the vendor's none.
    `defer` (a list): the bars.db write is appended to it instead of run here (review of #6050, F3: the fill job runs
    it AFTER releasing the waiting request, so a write-lock wait never costs the request its answer)."""
    hrev = _win_history_rev(ticker_up, tf)
    if hrev is None:
        return
    cache.set(_win_settled_key(ticker_up, tf, to_str),
              {"n": int(n), "final": True, **({"none": True} if none else {}), "hrev": hrev}, ttl=_TO_WINDOW_TTL)
    if none:
        held = cache.get(_win_none_key(ticker_up, tf))
        if not (isinstance(held, dict) and held.get("hrev") == hrev and int(held.get("to_key") or 0) >= int(to_key)):
            cache.set(_win_none_key(ticker_up, tf), {"to_key": int(to_key), "hrev": hrev}, ttl=_TO_WINDOW_TTL)
    def _write(_a=(ticker_up, tf, to_str, to_key, n, none, hrev)):
        try:
            from api.services import to_window_verdict_store as _tws
            _tws.settle(*_a, ttl=_TO_WINDOW_TTL)
        except Exception:  # noqa: BLE001 - a lost verdict costs one re-fill
            pass
    if isinstance(defer, list):
        defer.append(_write)
    else:
        _write()


def _run_deferred(writes) -> None:
    """Run the bars.db writes a fill deferred (`_settle_window(defer=)`, `_note_gap_end(defer=)`). Never raises."""
    for w in writes or ():
        try:
            w()
        except Exception:  # noqa: BLE001
            pass


def _window_settled(ticker_up: str, tf: str, to_str: str, to_key: int, held_rows: bool):
    """The window's settled verdict from ANY depth tier (`_settle_window`), as a `towin_*` marker, or None. A `none`
    verdict (this window's, or a later cutoff's) stands only while the store holds NO row at or before the cutoff
    (`held_rows` False): rows there are this store's answer, never "nothing"."""
    from api.services import to_window_verdict_store as _tws
    mem, nt = cache.get(_win_settled_key(ticker_up, tf, to_str)), cache.get(_win_none_key(ticker_up, tf))
    if mem is None and nt is None and not _tws.enabled():
        return None                        # (nothing to validate: no `series_meta` read)
    hrev = _win_history_rev(ticker_up, tf)
    if hrev is None:
        return None
    v = mem if isinstance(mem, dict) and mem.get("hrev") == hrev else None
    if v is None and isinstance(nt, dict) and nt.get("hrev") == hrev and int(nt.get("to_key") or 0) >= int(to_key):
        v = {"n": 0, "final": True, "none": True}
    if v is None:
        v = _tws.settled(ticker_up, tf, to_str, to_key, hrev, _TO_WINDOW_TTL)
    if not isinstance(v, dict) or (v.get("none") and held_rows):
        return None
    return {k: v[k] for k in ("n", "final", "none") if k in v}


def _note_gap_end(win_key: str, ticker_up: str, tf: str, to_key: int, n: int, first_t=None,
                  to_str=None, tier=None, defer=None) -> bool:
    """A fill of `win_key` ended "gap". True when this settles the window (marked final): the vendor holds no intraday
    bar at or before the cutoff (`none`: the window is empty for good) or, for a window that HOLDS rows, none older
    than its run, on a second gap end at least _TO_WINDOW_FAIL_TTL after the first.
    ⭐ (2026-12-22, production VRME 60m at 2016-02-25) A WINDOW THAT HOLDS NOTHING SETTLES ON ITS FIRST GAP END. Its
    cutoff is before the series' first stored bar (`n` 0), and the probe at the cutoff is the whole proof: the vendor's
    affirmative empty, read twice (`_vendor_has_intraday_before`), for every bar from its floor to the cutoff. The second
    gap end only rationed that probe (d1993b6c41), and it had to land in the same leader lifetime, >= 20 s later: a
    shallow tier (`bars=300`, ~222-day rounds that end "gap") answered warming for good where the deep tier (two
    400-day empty rounds, "listing") had settled the same window. A window that holds rows keeps the two passes (a
    thin name with real holes), its first gap end persisted (`to_window_verdict_store`) when `to_str` / `tier` are
    given, so the passes need not share a leader lifetime.
    (2026-12-06, production: BLZRU 5m `to=` its first session answered `filling` on every ask, for good, with a
    vendor refetch every ~20 s) A SHORT WINDOW THAT HOLDS ROWS asks the vendor for anything OLDER THAN ITS OWN RUN
    (`first_t`: the run's oldest stored row). Asked at the cutoff, the run itself answered yes every time, so a
    listing's first sessions never settled where the rounds stay under _TO_LISTING_EMPTY_DAYS (1m, 5m, 15m) and the
    daily rule does not say "no". Final, never `none`: the window has rows."""
    if n:
        # the two passes (a window that holds rows): the first gap end is noted, here and in bars.db
        gap_key = "towingap_" + win_key[len("towin_"):]
        persist = to_str is not None and tier is not None
        hrev = _win_history_rev(ticker_up, tf) if persist else None
        first = cache.get(gap_key)
        if first is None and hrev is not None:
            try:
                from api.services import to_window_verdict_store as _tws
                first = _tws.gap_at(ticker_up, tf, to_str, tier, hrev, _TO_WINDOW_TTL)
            except Exception:  # noqa: BLE001 - no persisted pass: this one is the first
                first = None
        now = _time.time()
        if first is None:
            cache.set(gap_key, now, ttl=_TO_WINDOW_TTL)
            if hrev is not None:
                def _write(_a=(ticker_up, tf, to_str, tier, now, hrev)):
                    from api.services import to_window_verdict_store as _tws
                    _tws.note_gap(*_a, ttl=_TO_WINDOW_TTL)
                if isinstance(defer, list):
                    defer.append(_write)                       # (after the waiting request is released)
                else:
                    _run_deferred([_write])
            return False
        if now - float(first) < _TO_WINDOW_FAIL_TTL:
            return False
    held = bool(n) and first_t is not None
    # (30m / 60m are built from the 15m series: its bars are the ones that could be older than the run)
    probe_tf = "15" if held and str(tf) in ("30", "60") else tf
    if _vendor_has_intraday_before(ticker_up, probe_tf, int(first_t) - 1 if held else to_key):
        return False                         # the vendor HAS earlier bars: a temporary gap, keep warming
    none = not held and not n
    cache.set(win_key, {"n": int(n), "final": True, **({"none": True} if none else {})}, ttl=_TO_WINDOW_TTL)
    if to_str is not None:
        _settle_window(ticker_up, tf, to_str, to_key, n, none, defer=defer)
    return True


def _no_intraday_response(resp_ticker: str, tf: str, ticker_up: str, bars: int, reason: str,
                          earliest_from: int = 0) -> JSONResponse:
    """The settled 200: nothing intraday exists before the cutoff (or the warming backstop gave up). `earliest_from`
    (unix s, 2026-12-26): the `earliest` rows start there, never before (a reused symbol's current company's first day:
    the earlier holder's rows are never sent beside the answer, `bars_symbol_since`)."""
    _mark_serve("to-no-data")
    content = {"ticker": resp_ticker, "tf": tf, "bars": [], "no_data": True, "reason": reason}
    content.update(_window_signal(ticker_up, tf, True))   # settled: the vendor holds nothing at or before the cutoff
    # (2026-12-22, the client half of #5858) ...and where the series starts, for a reused symbol while the rule is ON
    # (`bars_series_start.contract_fields`: {} otherwise, the answer unchanged). An empty answer carries no bar contract
    # (`_augment_with_contract` skips it), so the device would otherwise learn the start only from another answer; with
    # it, a window before the start is settled on the device by this answer alone (barStore network `_beforeStartRows`).
    try:
        from api.services import bars_series_start as _series_start
        _said = _series_start.contract_fields(ticker_up, tf)
        if _said.get("series_start"):      # (a statement only, with its term: this answer carries no contract to clear on)
            content.update(_said)
    except Exception:  # noqa: BLE001 - the answer stands without it
        pass
    _early = _earliest_held(ticker_up, tf, bars, floor=earliest_from)
    if _early is not None:
        content["earliest"] = _early
    return JSONResponse(content=content, headers={"Cache-Control": "public, max-age=300"})


def _window_warming(resp_ticker: str, tf: str, ticker_up: str, bars: int, win_key: str) -> JSONResponse:
    """The warming 503 for an intraday `to=` window. Warming for _TO_WINDOW_WARM_SLOW_S since its first warming answer:
    the same 503, slower (Retry-After _TO_WINDOW_WARM_SLOW_RETRY, no-store, `slow: true`). Never terminal."""
    k = "towinwarm_" + win_key[len("towin_"):]
    first = cache.get(k)
    now = _time.time()
    if first is None:
        cache.set(k, now, ttl=_TO_WINDOW_TTL)
        first = now
    r = _replay_warming_response(resp_ticker, tf)
    if now - float(first) >= _TO_WINDOW_WARM_SLOW_S:
        r = JSONResponse(status_code=503, content={"ticker": resp_ticker, "tf": tf, "bars": [], "error": "warming",
                                                   "slow": True})
        r.headers["Retry-After"] = str(_TO_WINDOW_WARM_SLOW_RETRY)
        r.headers["X-Bars-Shed"] = "warming"
    r.headers["Cache-Control"] = "no-store"
    return r


def _window_warming_reset(win_key: str) -> None:
    cache.invalidate("towinwarm_" + win_key[len("towin_"):])


def _replay_warming_response(resp_ticker: str, tf: str) -> JSONResponse:
    """The deliberate warming 503 for a replay window still landing (edge passes it)."""
    _mark_serve("replay-warming")
    r = JSONResponse(
        status_code=503,
        content={"ticker": resp_ticker, "tf": tf, "bars": [], "error": "warming"},
    )
    r.headers["Retry-After"] = "3"
    r.headers["X-Bars-Shed"] = "warming"
    return r


def _bounded_job(key: str, fn, deadline: float, sem=None, slot_wait: float = 0.0,
                started: list | None = None) -> bool:
    """Run `fn` once per `key` (deduped via `_inflight`) on a daemon thread and wait for
    it at most `deadline`, capped by the request budget. True when it finished in time.
    The job is never cancelled: a shed job still persists for the re-poll.

    `sem` (review F4): a concurrency cap the job must hold while it runs — taken with
    at most `slot_wait` (budget-capped); no slot → nothing starts, returns False.

    `started` (2026-12-24): a list the caller hands in, told "started" when THIS call started the job's thread (a
    slot was held), "busy" when no slot was free (nothing started), "inflight" when the key was already running
    (nothing new started). The return value cannot say it: with `deadline` 0 a job that started is still running,
    so it reads False exactly like one that never started."""
    with _inflight_lock:
        ev = _inflight.get(key)
        mine = ev is None
        if mine:
            ev = _threading.Event()
            _inflight[key] = ev
    if mine:
        if sem is not None and not (sem.acquire(timeout=_bounded_wait(slot_wait)) if slot_wait > 0
                                    else sem.acquire(blocking=False)):
            with _inflight_lock:
                _inflight.pop(key, None)
            ev.set()
            if started is not None:
                started.append("busy")
            return False

        def _run():
            try:
                fn()
            except Exception:             # noqa: BLE001 — background
                pass
            finally:
                if sem is not None:
                    sem.release()
                with _inflight_lock:
                    _inflight.pop(key, None)
                ev.set()
        try:
            _threading.Thread(target=_cpu_pin.bg(_run), daemon=True, name=f"bars-job-{key[:40]}").start()
        except Exception:                 # noqa: BLE001
            if sem is not None:
                sem.release()
            with _inflight_lock:
                _inflight.pop(key, None)
            ev.set()
            return False
        if started is not None:
            started.append("started")
    elif started is not None:
        started.append("inflight")
    return ev.wait(timeout=_bounded_wait(deadline))


def _to_window_filling_response(resp_ticker: str, tf: str, bars_out: list, ticker_up: str | None = None) -> JSONResponse:
    """A `to=` window answer holding FEWER bars than asked that nothing has proven final: the stored part, flagged
    `filling` (the client re-asks it: `useBarSnapshotBars`) and `short` (not final), with Retry-After, and `no-store`:
    a cached copy would answer the 3 s re-ask from the browser's HTTP cache (review of #3011, F3). Never complete."""
    _mark_serve("to-filling")
    content = {"ticker": resp_ticker, "tf": tf, "bars": bars_out, "filling": True, "short": True}
    content.update(_window_signal(ticker_up or resp_ticker, tf, False))
    r = JSONResponse(content=content, headers={"Cache-Control": "no-store"})
    r.headers["Retry-After"] = "3"
    return r


def _whole_from_listing(ticker_up: str, tf: str) -> bool:
    """A SERIES THAT REACHES ITS PROVEN START IS WHOLE (review of #5858, A5). The read door starts a reused symbol's
    intraday series at its current company (`bars_series_start`), so a deep ask reads fewer rows than asked for good.
    Judged partial, it started a deep vendor fetch on every expiry of the depth marker, re-pulling the earlier
    holder's rows each time. True only while the rule is ON for the symbol AND the provider has answered a stretch
    that begins at or before the listing day and runs past the series' first served row (`proven_spans`: nothing of
    this company is missing between the two). No such proof (a store that holds only recent rows): False, and the
    depth is fetched as for any other series. Never raises."""
    try:
        from api.services import bars_series_start as _series_start
        key = _series_start.cut_key(ticker_up, tf)
        if key is None:
            return False
        first = _sqlite.get_bars_first(ticker_up, tf, 1)
        if not first:
            return False
        first_t = int(first[0][0])
        return any(lo <= key and first_t <= hi for lo, hi in proven_spans(ticker_up, tf))
    except Exception:  # noqa: BLE001 - no proof
        return False


def _window_read(ticker_up: str, tf: str, bars: int, to_key: int):
    """An intraday `to=` window's stored rows (`_contiguous_tail` of the read) and whether that cut older stored rows at
    an unproven gap (`trimmed`: the answer is then never `window_complete`)."""
    raw = _sqlite.get_bars_before(ticker_up, tf, bars, to_key) or []
    rows = _contiguous_tail(ticker_up, tf, raw)
    return rows, len(rows) < len(raw)


def _to_window_final(marker) -> bool:
    """The `towin_*` marker says the fill ended FINAL: the provider's floor or a listing's start (`_note_gap_end`'s
    settled "none" too). A marker proven only by its row count (`n`) is not final: older rows may exist."""
    return isinstance(marker, dict) and bool(marker.get("final"))


def _series_first_t(ticker_up: str, tf: str):
    """The first stored key of the series (unix s), or None (nothing stored, or the store unreadable)."""
    try:
        rows = _sqlite.get_bars_first(ticker_up, tf, 1)
        return int(rows[0][0]) if rows else None
    except Exception:                      # noqa: BLE001
        return None


def _window_signal(ticker_up: str, tf: str, complete: bool) -> dict:
    """⭐ (2026-11-30, client half of the history-replace rule) THE INTRADAY `to=` WINDOW'S EXHAUSTION SIGNAL
    (docs/architecture/bar-contract.md, "to= window"). `window_complete`: the store is PROVEN to hold every row there is
    before the cutoff and this answer carries all of them (a short answer is then the series' start, never a gap or a fill
    still landing). `series_first_t`: the series' first stored key, informational. A client reads a window as exhausted
    ONLY on `window_complete === true`: a short length alone, or the field absent (an older server), proves nothing."""
    return {"window_complete": bool(complete), "series_first_t": _series_first_t(ticker_up, tf)}


def _earliest_held(ticker_up: str, tf: str, bars: int, floor: int = 0):
    """`{bars, proven}` for an INTRADAY window before the series' first bar: the series' first rows HELD (oldest first,
    the window's row shape; at most `min(bars, EARLIEST_MAX_ROWS)`), or None when nothing is held.

    ⛔ `proven` IS ALWAYS FALSE. No intraday proof exists yet: the `history_proof` table (#3053) holds D/W/M series only,
    and a DAILY listing date is not the intraday series' start (the vendor's intraday history can begin later), so it is
    never borrowed. The client labels these "oldest bars loaded: <date>", never "first bar". An intraday proof, when one
    exists, is what may set it."""
    n = max(1, min(int(bars), EARLIEST_MAX_ROWS))
    try:
        # (2026-12-26) `floor`: no row before it (a reused symbol's current company, `bars_symbol_since`)
        rows = _sqlite.get_bars_first(ticker_up, tf, n, floor=int(floor)) if floor else _sqlite.get_bars_first(ticker_up, tf, n)
    except Exception:
        return None
    if not rows:
        return None
    return {"bars": _fmt_sqlite_bars(rows, tf, ticker_up), "proven": False}


#: (review of #3190) the earliest rows a pre-listing window carries beside its empty answer, at most
EARLIEST_MAX_ROWS = 1199


def _get_bars_to_response(ticker: str, tf: str, bars: int, to_str: str, warm: bool = False) -> JSONResponse:
    """Serve up to `bars` bars ENDING AT `to_str` (YYYY-MM-DD) from SQLite — the
    replay-mode PRE-CUTOFF window. This history is static, so there's NO freshness check
    and NO provider call: a fast index-seek read (the fix for replay charts on old tickers
    doing a slow full 'ending today' fetch and painting nothing). Falls through to the
    normal path only when SQLite has nothing for this ticker (cold) so that path can
    populate it — the client filters post-cutoff bars either way."""
    ticker_up = ticker.upper()
    if _is_yf_only_symbol(ticker_up):
        return _get_bars_inner(ticker, tf, bars)
    date_tf = tf in ("D", "W", "M")
    try:
        if date_tf:
            to_key = int(str(to_str).replace("-", ""))
        else:
            _d = datetime.strptime(str(to_str), "%Y-%m-%d")
            to_key = int(datetime(_d.year, _d.month, _d.day, 23, 59, 59,
                                  tzinfo=_ZI("America/New_York")).timestamp())
    except Exception:
        return _get_bars_inner(ticker, tf, bars)
    # Symbol continuity: a replay cutoff in an era when this ticker traded under a DIFFERENT
    # symbol must read/fetch that era's data (QQQ was "QQQQ" 2004-12→2011, so a 2010 QQQ replay
    # would otherwise stop at the Nov-2004 change). Data ops below use `ticker_up` (rebound to the
    # era symbol); the response is still labeled with what the client requested (resp_ticker).
    resp_ticker = ticker_up
    ticker_up = _replay_effective_symbol(ticker_up, to_str)
    if not date_tf:
        # ⭐ (2026-12-22) A CUTOFF BEFORE THE SYMBOL'S CURRENT COMPANY SETTLES AT ONCE (`bars_series_start`: MMA at 2006
        # drew Municipal Mortgage & Equity's bars, and at 2010, in the hole between the two companies, the same bars
        # as "the last before the date"). Nothing of this company exists there: the settled empty answer, with the
        # listing's first rows as `earliest` (the read door starts the series at the listing).
        from api.services import bars_series_start as _series_start
        _start_key = _series_start.cut_key(ticker_up, tf)
        if _start_key is not None and to_key < _start_key:
            return _no_intraday_response(resp_ticker, tf, ticker_up, bars, "no_intraday_history")
        # ⭐ (2026-12-30) THE SERIES' PROVED FIRST ROW (`first_row_proof`; None unless BARS_FIRST_ROW_PROOF=1). Nothing of
        # this company stands before it: a window that ends before it settles empty, and one that reaches back to it is
        # complete (`_from_first` below). Asked of the vendor instead, a young or reused symbol's window at its first day
        # said `filling` (under a reused symbol for good: LEDR 15m, SONN 1m), and the page waited its 4 s out. Never of an
        # era's other symbol (`_replay_effective_symbol`): that symbol's series now can be a later company's.
        from api.services import first_row_proof as _first_row
        _proved_key = _first_row.proved_first(ticker_up, tf) if ticker_up == resp_ticker else None
        if _proved_key is not None and to_key < _proved_key:
            return _no_intraday_response(resp_ticker, tf, ticker_up, bars, "no_intraday_history", earliest_from=_proved_key)
    _trimmed = False        # `_contiguous_tail` cut older stored rows at an unproven gap: the answer is not all there is
    try:
        # ⛔ Never an older island spliced in and counted as coverage (see `_contiguous_tail`).
        rows, _trimmed = _window_read(ticker_up, tf, bars, to_key)
    except Exception:
        rows = []
    _from_first = False     # the window reaches back to the series' proved first row: all there is before the cutoff
    if not date_tf and rows and _proved_key is not None:
        _own = [r for r in rows if int(r[0]) >= _proved_key]        # (a row before it is an earlier company's)
        if _own and int(_own[0][0]) == _proved_key and to_key - int(_own[-1][0]) <= 7 * 86400:
            rows, _trimmed, _from_first = _own, False, True
    _date_done = False      # D/W/M: the deep fetch ANSWERED with rows and they were stored (all there is)
    _date_proof = {"ok": False}
    if not rows and date_tf:
        # SQLite has nothing at/before the cutoff (e.g. a 2008 replay on a name whose deep
        # history never reached this pod — the sort read it from grouped-daily, not bars.db).
        # Falling to _get_bars_inner here would delta-fetch nothing and return recent-only
        # bars → EMPTY after the client's cutoff filter → "Failed to load chart". Instead do
        # the FULL daily history fetch ONCE (deep: Massive + yfinance), persist it, then serve
        # ≤ cutoff from SQLite. Slow the first time, then permanently cached + fast.
        # ⛔ (2026-11-10) Was INLINE and unbounded (a full deep D/W/M pull, yfinance
        # included, can run well past the edge's 8 s abort). Same fetch + persist, now
        # on a deduped daemon job the request waits on for at most its budget; a
        # replay that is still landing answers the deliberate warming 503.
        def _replay_deep_job():
            deep = (_fetch_daily(ticker_up, max(bars, 12500), deep=True) if tf == "D"
                    else _fetch_weekly(ticker_up, bars, deep=True) if tf == "W"
                    else _fetch_monthly(ticker_up, bars, deep=True))
            if deep:
                # ⛔ (review of #3011, F1) the proof is set only when the provider answered with rows AND they were
                # stored. `_bounded_job` swallows a raise and `_done` only says the job ENDED, so "done" read a
                # provider error as a proven-empty window and answered a TERMINAL 200 no_data.
                _sqlite.put_bars(ticker_up, tf, deep, date_tf=True)
                _date_proof["ok"] = True
        _deep_fail_key = f"towinfail_{ticker_up}_{tf}_deep"
        try:
            if cache.get(_deep_fail_key) is not None:      # (review of #3011, LOAD) just failed: no new fetch
                return _replay_warming_response(resp_ticker, tf)
            _done = _bounded_job(f"replayto-deep::{ticker_up}::{tf}", _replay_deep_job,
                                 _DEEP_DEADLINE_SECONDS, sem=_replay_cold_sem,
                                 slot_wait=0.0 if warm else 1.0)
            _date_done = bool(_done) and _date_proof["ok"]
            if _done and not _date_proof["ok"]:
                cache.set(_deep_fail_key, 1, ttl=_TO_WINDOW_FAIL_TTL)
            rows = _sqlite.get_bars_before(ticker_up, tf, bars, to_key)
            if not rows and not _date_done:
                return _replay_warming_response(resp_ticker, tf)
        except Exception:
            rows = rows or []
    if date_tf and rows:
        # ⭐ (2026-12-26) A D / W / M CUTOFF BEFORE A REUSED SYMBOL'S CURRENT COMPANY, WHOSE EARLIER HOLDER STOPPED LONG
        # BEFORE IT, SETTLES EMPTY AT ONCE (`bars_symbol_since.daily_settles`: RKT D at 2017-04-17 read Rock-Tenn's
        # 2015 rows, and the listing cut cannot see a break that is not inside the window). Never the earlier holder's
        # bars as this company's; the same settled empty answer a cutoff before any stored row gets.
        try:
            from api.services import bars_symbol_since as _since
            if _since.daily_settles(ticker_up, tf, str(to_str)):
                _mark_serve("to-no-data")
                return JSONResponse(content={"ticker": resp_ticker, "tf": tf, "bars": [], "no_data": True,
                                             "reason": NO_PROVIDER_DATA_REASON},
                                    headers={"Cache-Control": "public, max-age=300"})
        except Exception:  # noqa: BLE001 - the window is served as before
            pass
    # Cold/PARTIAL INTRADAY replay: fetch the requested window when the store doesn't COVER it —
    # "covered" = the newest stored bar ≤ cutoff is within ~7 days of the cutoff. Otherwise only
    # some OTHER (older) window is stored (e.g. replayed 2012 earlier, now asking for 2015: the
    # 2012 rows are ≤ the 2015 key but are the WRONG window and would serve stale). Empty = fetch.
    _intraday_window_missing = False
    # ⭐⭐ A SHORT WINDOW IS NOT A COVERED ONE (2026-11-11). The chart's scroll-back asks
    # this path for "the `bars` bars before my oldest bar" (`to=` = that bar's ET date).
    # A store holding a few rows just before the cutoff used to count as covering it, so
    # the ask was answered with those few rows and the provider was never asked for the
    # rest. Now a read SHORTER than asked (`len < bars * 0.9`) fetches the stretch BEFORE
    # its oldest row, once per (ticker, tf, to) per `_TO_WINDOW_TTL` — a name whose
    # history genuinely starts there (a recent listing) is asked once, not per scroll.
    _win_tier = _depth_tier(bars)
    _win_key = f"towin_{ticker_up}_{tf}_{to_str}_{_win_tier}"

    def _win_marker():
        # this tier's marker; while it proves nothing FINAL and the window is empty or short, the window's settled
        # verdict from ANY tier (`_window_settled`: a deeper ask's "all there is" answers a shallower one, and back)
        m = cache.get(_win_key)
        if date_tf:
            return m
        if _from_first:
            return {"n": len(rows), "final": True}
        if rows and isinstance(m, dict) and m.get("none"):
            m = None        # (review of #6050, F2) this tier's own "nothing" never answers a window holding rows either
        if _to_window_final(m) or (rows and not _intraday_window_missing and len(rows) >= int(bars)):
            return m
        v = _window_settled(ticker_up, tf, str(to_str), to_key, bool(rows))
        return v if v is not None else m
    _win_m = None
    _intraday_window_short = False
    _fetch_to_str = str(to_str)
    if not date_tf:
        try:
            _intraday_window_missing = (not rows) or (to_key - int(rows[-1][0]) > 7 * 86400)
        except Exception:
            _intraday_window_missing = not rows
        _win_m = _win_marker()
        # ⛔ (2026-11-28) SHORT = FEWER THAN ASKED, not fewer than 0.9 x: 1,086 of 1,152 was served as complete
        # with max-age=3600 (a short chart at a past date, pinned for an hour at the edge too).
        if (not _intraday_window_missing and rows and len(rows) < int(bars)
                and not _to_window_proven(_win_m, bars)):
            _intraday_window_short = True
            try:
                _fetch_to_str = datetime.fromtimestamp(
                    int(rows[0][0]), _ZI("America/New_York")).strftime("%Y-%m-%d")
            except Exception:
                _intraday_window_short = False
    _win_fail_key = "towinfail_" + _win_key[len("towin_"):]
    if (_intraday_window_missing or _intraday_window_short) and (
            cache.get(_win_fail_key) is not None or _to_window_proven(_win_m, bars)):
        # ⛔ (review of #3011, LOAD) a fetch for this window just failed to prove it (or it is proven): re-polls answer
        # from the store, never a new fetch per re-poll
        _intraday_window_short = False
        _intraday_window_missing_fetch = False
    else:
        _intraday_window_missing_fetch = _intraday_window_missing
    if _intraday_window_missing_fetch or _intraday_window_short:
        # Cold INTRADAY replay (e.g. AAPL 5-min at a 2008 cutoff — deep intraday this pod has
        # never fetched). The daily branch above is date_tf-only; without this an old intraday
        # cutoff falls to _get_bars_inner (recent-window) → EMPTY after the client's cutoff
        # filter → "Failed to load chart". Fetch the pre-cutoff window ONCE from Massive
        # (split-adjusted, NO lookback ceiling), persist to SQLite, then serve ≤ cutoff. Slow
        # the first time (~1-3s for a 2008 window), permanently cached + fast after. Bounded by
        # `bars`: ~bars/bars_per_day*1.5 calendar days ENDING at the cutoff (not 2003→cutoff).
        # WINDOW IS CAPPED (_REPLAY_INTRADAY_COLD_BARS) so the cold fetch is fast + small.
        # DEDUPED via _inflight so the burst from warming all intraday TFs on replay-start
        # (or a poll during the fetch) doesn't stampede the provider for the same window.
        try:
            eff_bars = min(int(bars), _REPLAY_INTRADAY_COLD_BARS)
            # Sized from the rows the series ACTUALLY prints per session (see
            # `_to_window_lookback_days`); a missing window's stored rows are another era,
            # so they count for density only, never toward the ask.
            lookback_days = _to_window_lookback_days(
                tf, eff_bars, rows if _intraday_window_short else [],
                density_rows=rows)
            _to_d = datetime.strptime(_fetch_to_str, "%Y-%m-%d")
            from_ymd = (_to_d - timedelta(days=lookback_days)).strftime("%Y-%m-%d")
            cold_key = f"replayto::{ticker_up}::{tf}::{_fetch_to_str}"
            # ⭐ (2026-12-14) A SHORT window answers from the store AT ONCE (`_TO_SHORT_WAIT_SECONDS`, 0): the stored
            # part, flagged `filling`, while `_fill_to_window` runs in the background (it waited 2 s). A window with
            # NOTHING stored has nothing to paint: it waits as briefly as a cold first ask does (`_TO_MISSING_WAIT_SECONDS`,
            # 0.9 s, the `_cold_first_wait_s` measure: a small window lands in ~0.1 s), never the 6 s deep ceiling, then
            # the warming 503 (re-poll).
            _win_wait = (min(_TO_MISSING_WAIT_SECONDS, _DEEP_DEADLINE_SECONDS) if _intraday_window_missing
                         else _TO_SHORT_WAIT_SECONDS)
            with _inflight_lock:
                ev = _inflight.get(cold_key)
                do_fetch = ev is None
                if do_fetch:
                    ev = _threading.Event()
                    _inflight[cold_key] = ev
            if do_fetch:
                # Global concurrency cap (_replay_cold_sem): a WARM request skips the fetch when
                # no slot is free (the on-demand chart request will fetch it later) so warming 5
                # TFs can't saturate the pod; a real CHART request waits briefly for a slot.
                # ⛔ (2026-11-10) The slot wait was 20 s and the fetch then ran INLINE with no
                # ceiling, and a peer waited 30 s — every one past the edge's 8 s abort. The
                # fetch now runs on a daemon thread (still persists when the request has
                # stopped waiting) and the request waits at most the request budget.
                # ⛔ (2026-12-14) never waits for a slot either (a chart waited up to 1 s): no slot = the store's answer
                # now (`filling` / warming), and the re-ask 3 s later tries again.
                got_slot = _replay_cold_sem.acquire(blocking=False)
                if got_slot:
                    def _replay_job(_ev=ev, _key=cold_key):
                        _later = []      # bars.db writes, run after the waiting request is released (review of #6050, F3)
                        try:
                            # Fetch the window, persist it, PROVE its span, and keep
                            # reaching back while the contiguous run ending at the cutoff
                            # is still short (`_fill_to_window`).
                            _why, _n = _fill_to_window(_fetch_intraday_range, ticker_up, tf, eff_bars,
                                                       to_key, from_ymd, _fetch_to_str)
                            # The provider has answered AND the answer is stored. It PROVES the window
                            # only when the run holds the ask or the fill ended final (the floor, a
                            # listing's start; review of #3011, F2): a short vendor gap or rounds used
                            # up prove nothing. A failed fetch or a failed write RAISES out of the fill.
                            _final = _why in ("floor", "listing", "listing-span")
                            if _final or _n >= int(eff_bars):
                                cache.set(_win_key, {"n": int(_n), "final": _final}, ttl=_TO_WINDOW_TTL)
                                if _why in ("floor", "listing"):       # facts only: never "listing-span" (a rule)
                                    _settle_window(ticker_up, tf, str(to_str), to_key, _n, False, defer=_later)
                                _window_warming_reset(_win_key)
                            elif _why == "gap" and _note_gap_end(_win_key, ticker_up, tf, to_key, _n,
                                                                 _run_first_t(ticker_up, tf, eff_bars, to_key) if _n else None,
                                                                 to_str=str(to_str), tier=_win_tier, defer=_later):
                                _window_warming_reset(_win_key)   # settled: no vendor intraday before the cutoff
                            else:
                                cache.set(_win_fail_key, 1, ttl=_TO_WINDOW_FAIL_TTL)
                        except Exception:     # noqa: BLE001 — background
                            cache.set(_win_fail_key, 1, ttl=_TO_WINDOW_FAIL_TTL)
                        finally:
                            _replay_cold_sem.release()
                            with _inflight_lock:
                                _inflight.pop(_key, None)
                            _ev.set()
                            _run_deferred(_later)
                    try:
                        _threading.Thread(target=_cpu_pin.bg(_replay_job), daemon=True,
                                          name=f"bars-replaycold-{ticker_up}-{tf}").start()
                    except Exception:         # noqa: BLE001
                        _replay_cold_sem.release()
                        with _inflight_lock:
                            _inflight.pop(cold_key, None)
                        ev.set()
                    ev.wait(timeout=_bounded_wait(_win_wait))
                else:
                    with _inflight_lock:
                        _inflight.pop(cold_key, None)
                    ev.set()
            else:
                # another request is fetching this exact window — wait (bounded), then read
                ev.wait(timeout=_bounded_wait(_win_wait + 0.5 if _win_wait > 0 else 0.0))
            rows, _trimmed = _window_read(ticker_up, tf, bars, to_key)
            # ⛔ RE-CHECK COVERAGE, not just emptiness (review F1): a store holding an
            # OLDER era (2012 rows for a 2015 cutoff) is non-empty but still does not
            # cover the window — serving it as a 1 h-cacheable answer paints the wrong
            # era. While the window fetch is still running, shed as warming.
            try:
                _intraday_window_missing = (not rows) or (to_key - int(rows[-1][0]) > 7 * 86400)
            except Exception:
                _intraday_window_missing = not rows
            with _inflight_lock:
                _replay_running = cold_key in _inflight
            if _intraday_window_missing and not warm:
                if _replay_running:
                    # Shed, clearly marked: the window is still landing — re-poll the tier.
                    return _window_warming(resp_ticker, tf, ticker_up, bars, _win_key)
            elif _intraday_window_short and _replay_running and rows:
                # ⛔ NEVER EMPTY-HANDED WHEN OLDER DATA EXISTS. The stored part of the
                # window is real and in order: serve it now, flagged `filling`, and tell
                # the client when the rest should be there.
                return _to_window_filling_response(resp_ticker, tf, _fmt_sqlite_bars(rows, tf, ticker_up), ticker_up)
        except Exception:
            rows = rows or []
    # ⛔⛔ (2026-11-28) A WINDOW ANSWER IS COMPLETE ONLY WHEN IT HOLDS WHAT WAS ASKED OR THE STORE IS PROVEN TO HOLD ALL
    # THERE IS (`_win_key`: set only after a cold fetch answered AND its rows were stored; D/W/M: the deep job ran).
    # Members saw short charts at past dates (738-1,086 of 1,152 on cold windows): a cold fetch that got no slot
    # (`_replay_cold_sem`) or whose thread failed re-read with `_replay_running` False and served the short rows as
    # static history for an hour, and a window with NO stored rows fell to `_get_bars_inner`, the RECENT bars, which
    # the client's cutoff turns into an EMPTY window.
    if not date_tf:
        _win_m = _win_marker()             # (after the fill: what it, or another tier's, settled)
    _proven = _date_done if date_tf else _to_window_proven(_win_m, bars)
    if not rows:
        if _proven and not date_tf and (_win_m or {}).get("none"):
            # settled by the repeated gap + the vendor's own "nothing at or before" (the block above _vendor_has_...)
            return _no_intraday_response(resp_ticker, tf, ticker_up, bars, "no_intraday_history")
        if _proven:
            # the fetch answered and nothing exists before the cutoff: an honest, settled empty answer
            _mark_serve("to-no-data")
            content = {"ticker": resp_ticker, "tf": tf, "bars": [], "no_data": True, "reason": NO_PROVIDER_DATA_REASON}
            if not date_tf:
                content.update(_window_signal(ticker_up, tf, _to_window_final(_win_m)))
            # ⭐ (owner rule 2026-11-29, cloud dated A/B 46209241352: a 15m chart at 1/3/2006 showed "No 15m bars at this
            # date" while its series holds years of them) AN INTRADAY WINDOW BEFORE THE SERIES' FIRST BAR CARRIES ITS
            # EARLIEST BARS beside the empty answer. ⛔ The empty answer stays: scroll-back asks `to=` its oldest bar's
            # date and reads it as "nothing older" (later rows would be bars it already holds). `proven` is always false:
            # no intraday proof exists (`_earliest_held`), so these are the oldest rows HELD, never claimed as the listing.
            if not date_tf:
                _early = _earliest_held(ticker_up, tf, bars)
                if _early is not None:
                    content["earliest"] = _early
            return JSONResponse(content=content, headers={"Cache-Control": "public, max-age=300"})
        if not date_tf:
            return _window_warming(resp_ticker, tf, ticker_up, bars, _win_key)   # counted: the backstop
        return _replay_warming_response(resp_ticker, tf)       # never the recent bars: re-poll the window
    if not date_tf and not _proven and (_intraday_window_missing or len(rows) < int(bars)):
        if _intraday_window_missing:
            # only another era is stored and nothing has proven the window empty: warming, never the wrong era
            return _window_warming(resp_ticker, tf, ticker_up, bars, _win_key)
        return _to_window_filling_response(resp_ticker, tf, _fmt_sqlite_bars(rows, tf, ticker_up), ticker_up)
    _mark_serve("sqlite")
    payload = {"ticker": resp_ticker, "tf": tf, "bars": _fmt_sqlite_bars(rows, tf, ticker_up)}
    if not date_tf:
        # (2026-11-30) COMPLETE only on proof: the fill ended FINAL (the provider's floor, a listing's start), nothing older
        # was cut at a gap, the window is this era's, and it holds fewer rows than asked (all there is before the cutoff)
        payload.update(_window_signal(ticker_up, tf,
                                      _to_window_final(_win_m) and not _trimmed
                                      and not _intraday_window_missing and len(rows) < int(bars)))
    # A window that is STILL not covered (the fetch finished without reaching it) is
    # an honest best effort, not static history: never pin it for an hour.
    # (2026-12-30) ...nor a series complete by its proved start whose window ends today: its rows are still coming.
    _replay_ttl = 30 if (not date_tf and (_intraday_window_missing or (_from_first and to_key >= _time.time()))) else 3600
    return JSONResponse(content=payload, headers={"Cache-Control": f"public, max-age={_replay_ttl}"})


# How long a fetched `to=` window vouches that the store holds all the provider has for
# it (see `_get_bars_to_response`). Long: history before a date does not change.
_TO_WINDOW_TTL = int(_os.environ.get("BARS_TO_WINDOW_TTL_SECONDS", str(6 * 3600)))
#: (2026-12-14) How long a `to=` window the store holds SHORT waits for its background fill before the stored part is
#: answered `filling`: none (it was 2 s). See the `_win_wait` note in `_get_bars_to_response`.
_TO_SHORT_WAIT_PROD = 0.0
_TO_SHORT_WAIT_SECONDS = _TO_SHORT_WAIT_PROD
#: ...and a window with NOTHING stored (capped by `_DEEP_DEADLINE_SECONDS`): the cold first ask's own brief wait.
_TO_MISSING_WAIT_SECONDS = float(_os.environ.get("BARS_TO_MISSING_WAIT_S", "0.9"))


# Timeframes the snapshot warm serves. Custom intraday tfs (2/45/240/…) are
# deliberately absent: StockChart drops `to=` for them and the registry marks
# them non-reconstructable, so warming would bank history nothing re-reads.
_SNAPWARM_TFS = ("1", "5", "15", "30", "60", "D", "W", "M")


def kick_snapshot_warm(ticker: str, tf: str, need_before_ymd: int | None = None) -> bool:
    """Capture-time warm for a journal snapshot: make sure the (ticker, tf)
    history behind a freshly-captured embed lands in the forever-store.
    Fire-and-forget and BOUNDED (review finding — the first cut spawned an
    unguarded full-history thread per call, reachable by any authed user):
    - pytest NO-OP, same reason as _maybe_kick_deepfill's (its docstring
      carries the 16,500-fixture-bars incident);
    - whitelisted tfs only; one dispatch per (ticker, tf) per _DEEPFILL_TTL;
    - intraday rides the deep-fill rail's own semaphore/throttle;
    - D/W/M runs warm_ticker_daily_deep on a daemon thread gated by the same
      deep-fill semaphore, with the caller's cutoff day so an already-deep
      store short-circuits instead of re-fetching 30 years.
    Returns whether a warm was dispatched."""
    if _roles.defer_to_leader('kick_snapshot_warm', f"{ticker}_{tf}"):   # a follower: best effort, the leader runs it
        return False
    if _os.environ.get("PYTEST_CURRENT_TEST"):
        return False
    tu = (ticker or "").strip().upper()
    if not tu or tf not in _SNAPWARM_TFS:
        return False
    marker = f"snapwarm_{tu}_{tf}"
    if cache.get(marker) is not None:
        return False
    cache.set(marker, 1, ttl=_DEEPFILL_TTL)
    if tf in ("1", "5", "15", "30", "60"):
        _maybe_kick_deepfill(tu, tf, 5000)
        return True

    def _run(_t=tu, _need=need_before_ymd):
        if not _deepfill_sem.acquire(blocking=False):
            return
        try:
            warm_ticker_daily_deep(_t, need_before_ymd=_need)
        except Exception:  # noqa: BLE001
            pass
        finally:
            _deepfill_sem.release()

    _threading.Thread(target=_cpu_pin.bg(_run), daemon=True, name=f"snapwarm-{tu}").start()
    return True


def warm_ticker_daily_deep(ticker: str, need_before_ymd: int | None = None) -> bool:
    """Fetch + persist a ticker's FULL daily history (deep: Massive + yfinance) into SQLite so
    replay / old-cutoff charts serve it INSTANTLY. Skips when SQLite already holds a bar at or
    before `need_before_ymd` (the sort's start — already deep enough for that window). Used by
    the Custom-Period Sort server warm; best-effort, returns True on success/skip."""
    tu = ticker.upper()
    if need_before_ymd:
        try:
            if _sqlite.get_bars_before(tu, "D", 1, int(need_before_ymd)):
                return True   # already has pre-window history — nothing to warm
        except Exception:
            pass
    try:
        data = _fetch_daily(tu, 12500, deep=True)
        if not data:
            return False
        try:
            _sqlite.put_bars(tu, "D", data, date_tf=True)
        except Exception:
            pass
        return True
    except Exception:
        return False


def _record_history_complete_if_proven(ticker_up: str, tf: str, written: int, clean: bool = False) -> bool:
    """After a deep warm wrote `written` rows: when that FULL deep answer held fewer rows than the deep target and the
    series is not pinned to the vendor's floor (a refused graft looks the same as a short answer there), the series
    starts at its first stored bar. Persist it (`history_complete`), so a young listing reads complete after a restart.
    ⛔ (review of #3053, M2b) ONLY on a CLEAN answer (`clean`: no provider fault noted during the warm,
    `provider_fault_scope`): a faulted call returns short or empty and would prove a shallow store whole. And never
    against a cached listing date: a first bar more than a week after the listing is a shallow store."""
    try:
        from api.services import deep_history_warm as _dhw, history_complete as _hc
        tfu = (tf or "D").upper()
        if not clean or written <= 0 or tfu not in _dhw._DEEP_TARGET or _dhw._already_deep(ticker_up, tfu):
            return False
        if _dhw._floor_pinned(ticker_up, tfu) or written >= _dhw._DEEP_TARGET[tfu]:
            return False
        first = _sqlite.get_first_ts(ticker_up, tfu)
        if not first:
            return False
        from api.services import bars_sanitize as _bsan
        ipo = str((_bsan._META_CACHE.get(_bsan._META_KEY.format(ticker_up)) or {}).get("ipo") or "")[:10]
        if len(ipo) == 10:
            s0 = str(int(first))
            first_d = datetime(int(s0[:4]), int(s0[4:6]), int(s0[6:])).date()
            if first_d > datetime.strptime(ipo, "%Y-%m-%d").date() + timedelta(days=7):
                return False
        _hc.record(ticker_up, tfu, int(first), source="warm")
        return True
    except Exception:                      # noqa: BLE001 — no proof is the safe answer
        return False


def kick_history_deep_warm(ticker: str, tf: str) -> bool:
    """The `/api/bars-history` backfill for a series not known complete: `warm_ticker_deep(T, tf)` for D, W AND M, once
    per (ticker, tf) per `_DEEPFILL_TTL`, on the deep-fill semaphore, deduped while in flight, never waited on.
    ⛔⛔ (review of #3053, M1) THE MARKER IS SET ONLY ONCE A SLOT IS HELD: `kick_snapshot_warm` sets its 6 h marker
    before taking `_deepfill_sem`, so a warm dropped for want of a slot blocked the next six hours of asks (the #2962 F1
    pattern); and it warmed the DAILY alone, so W/M never converged. After the warm, the persisted proof
    (`_record_history_complete_if_proven`). Returns whether THIS call started a warm (`history_warm_kick` says why not)."""
    return history_warm_kick(ticker, tf) == "started"


def history_warm_kick(ticker: str, tf: str) -> str:
    """`kick_history_deep_warm`, saying what happened: "started" (a slot was held: the warm runs), "busy" (no slot was
    free: NOTHING started, ask again later), "inflight" (that warm is already running), "marked" (it ran within
    `_DEEPFILL_TTL`), "bad" (not a D / W / M ask, or it could not be asked).
    ⛔ (2026-12-24) ONLY "started" IS AN ASK. Until then the kick returned True whatever `_bounded_job` did with the job,
    so a warm dropped for want of a slot (2 slots, no wait) counted as asked: build 20261224T0754Z logged "the deep
    warm asked for 70" while the store held 3 history proofs in all."""
    tu, tfu = (ticker or "").strip().upper(), (tf or "D").upper()
    if not tu or tfu not in ("D", "W", "M"):
        return "bad"
    marker = f"histwarm_{tu}_{tfu}"
    if cache.get(marker) is not None:
        return "marked"

    def _warm(_t=tu, _tf=tfu, _m=marker):
        cache.set(_m, 1, ttl=_DEEPFILL_TTL)          # the slot is held: from here the warm runs
        with _provider_fault_scope.scope() as sc:
            written = warm_ticker_deep(_t, _tf)
        _record_history_complete_if_proven(_t, _tf, written, clean=sc.clean)
    said: list = []
    try:
        _bounded_job(_history_warm_key(tu, tfu), _warm, 0.0, sem=_deepfill_sem, slot_wait=0.0, started=said)
    except Exception:                      # noqa: BLE001
        return "bad"
    return said[0] if said else "bad"


def _history_warm_key(tu: str, tfu: str) -> str:
    return f"histwarm::{tu}::{tfu}"


def history_warm_running(ticker: str, tf: str) -> bool:
    """Is the history warm of (ticker, tf) running now (its `_bounded_job` key in flight)?"""
    with _inflight_lock:
        return _history_warm_key((ticker or "").strip().upper(), (tf or "D").upper()) in _inflight


def warm_ticker_deep(ticker: str, tf: str) -> int:
    """Fetch + persist a ticker's FULL D/W/M history (deep: Massive + the yfinance
    pre-2003 graft) into SQLite, SYNCHRONOUSLY. Returns the row count written, 0 on
    failure. The generalization of `warm_ticker_daily_deep` to W/M.

    ⭐ WHY THE WARMER MUST NOT GO THROUGH THE SERVE PATH. `deep_history_warm` used to
    call `_get_bars_inner(sym, tf, _DEEP_TARGET[tf])` and count the RETURN as "warmed".
    That is only true for a COLD symbol. For one that already holds shallow rows —
    which, after the 2026-09-09 skip-test fix, is nearly every symbol the sweep now
    visits — `_get_bars_inner` serves the stale rows immediately and does the actual
    deep fetch on a background thread gated by `_bg_delta_sem` (BARS_BG_DELTA_MAX, 3 in
    prod). Two warmer threads issuing thousands of jobs would have had almost all of
    that work DROPPED at the semaphore, and reported every drop as a success.

    Synchronous by design: the warmer's own 2-thread pool is the concurrency limit, and
    the provider client's rate limiter is the politeness limit. Nothing accumulates in
    memory — one (ticker, tf) at a time, straight to SQLite.
    """
    tu = ticker.upper()
    tfu = (tf or "D").upper()
    if tfu not in ("D", "W", "M"):
        return 0
    try:
        if tfu == "W":
            data = _fetch_weekly(tu, 4000, deep=True)
        elif tfu == "M":
            data = _fetch_monthly(tu, 1200, deep=True)
        else:
            data = _fetch_daily(tu, 12500, deep=True)
        if not data:
            return 0
        _sqlite.put_bars(tu, tfu, data, date_tf=True)
        return len(data)
    except Exception:
        return 0


def _get_bars_since_response(ticker: str, tf: str, bars: int, since_str: str) -> JSONResponse:
    """Return only bars newer than `since_str` for the browser's delta sync.

    Triggers a delta fetch from Massive if SQLite data is stale, then returns
    only the new rows — typically 0-5 bars, so payload is ~500 bytes vs 50 KB.
    """
    _mark_serve("delta")
    ticker_up = ticker.upper()
    # Indices have no delta/SQLite path — return the full yfinance set (the
    # caller fetches index bars without `since`, so this is a safety net).
    if _is_yf_only_symbol(ticker_up):
        return _yf_only_bars_response(ticker_up, tf, bars)
    _record_intraday_request(ticker_up, tf)
    cache_key = f"bars_{ticker_up}_{tf}_{bars}"
    date_tf = tf in ("D", "W", "M")

    # Parse the since threshold (auto-detects ms vs seconds for intraday)
    since_val = _normalize_since_param(since_str, date_tf)

    # Refresh SQLite if stale (same logic as _get_bars_inner)
    _own_tail = _live_derive_on_read(ticker_up, tf)   # 15m/30m/60m from the live 5m (no-op without it)
    last_ts = _sqlite.get_last_ts(ticker_up, tf)
    # ⭐ THE STORE WAS STALE AND ITS REPAIR HAS NOT LANDED (live session 2026-11-24: the switch's own since= answer came
    # back without the bucket(s) that had just closed, RDDT three minutes short). The router's one-bucket tolerance could
    # still call that tail `current`; marked here, it is `unverified` (router `_apply_tail_status`), so no client reads it
    # as the frontier. Intraday only (D/W/M keep the blocking repair below).
    tail_pending = False
    if _needs_fresh(last_ts, tf, ticker_up):
        if _own_tail:                     # (the 5m lost its proof meanwhile) a repair starts at the STORED tail
            _sqlite.no_own_tails()
            return _get_bars_since_response(ticker, tf, bars, since_str)
        if _since_async_heal():
            # PHASE 1.4 — DON'T block this high-QPS poll on a provider. Heal the tail
            # in the background (bounded, deduped) and serve whatever local delta
            # exists NOW. The live candle is on the WS/Finnhub feed, so the just-
            # closed bar simply arrives on the next 30s poll instead of this one.
            _mark_serve("delta-async-heal")
            _enqueue_since_bg_heal(cache_key, ticker_up, tf, last_ts or 0, date_tf)
            tail_pending = not date_tf
        else:
            try:
                # ⛔ THE THIRD UNBOUNDED PROVIDER CALL ON A REQUEST THREAD, and the
                # highest-QPS one — this is the browser's tail poll, every open chart
                # × every member. Bounded for the same reason as the other two
                # (`_bounded_delta`): a slow provider must never push the tier past
                # the edge's 8 s abort. ⭐ It matters MORE here, not less: this is the
                # request that carries today's completed bars, so when it is shed the
                # client's bounded catch-up poll re-asks in 1.5 s and the just-landed
                # rows are read straight from SQLite.
                # ⛔⛔ INTRADAY ONLY — D/W/M keep the blocking call. Daily polls at 300 s
                # and has no catch-up, so shedding a daily tail would hold it stale for
                # five minutes. Same rule as Layer 4.
                if date_tf:
                    # Correct-first with a ceiling (`_bounded_date_delta`).
                    if _bounded_date_delta(ticker_up, tf, last_ts or 0):
                        last_ts = _sqlite.get_last_ts(ticker_up, tf)
                    else:
                        _mark_serve("delta-deadline")
                else:
                    if _bounded_delta(ticker_up, tf, last_ts or 0, False):
                        last_ts = _sqlite.get_last_ts(ticker_up, tf)
                    else:
                        _mark_serve("delta-deadline")
                        tail_pending = True
            except Exception:
                tail_pending = not date_tf

    # Read ONLY the new rows via an index range scan (WHERE ts > since), instead
    # of reading up to `bars` (5000) rows + formatting all of them + Python-
    # filtering to the 1-5 that are actually new. This is the browser's 30s SWR
    # revalidation path — the single highest-QPS bars entrypoint during RTH — so
    # the old full-window read was pure wasted CPU + SQLite page-cache churn on
    # the shared event loop, multiplied across every open chart × every user.
    #
    # SQLite stores date-TF ts as a YYYYMMDD int, but `since_val` for date TFs is
    # an ISO date string ("2026-07-03"); convert it to the int key for the SQL
    # `ts > ?` compare. Intraday `since_val` is already unix seconds.
    if date_tf:
        try:
            since_ts_sql = int(str(since_val).replace("-", "")) if since_val else 0
        except (ValueError, TypeError):
            since_ts_sql = 0
    else:
        try:
            since_ts_sql = int(since_val) if since_val else 0
        except (ValueError, TypeError):
            since_ts_sql = 0

    if since_ts_sql > 0:
        new_rows = _sqlite.get_bars_since(ticker_up, tf, since_ts_sql)
    else:
        # Degenerate since (parse failure / 0): preserve the old bounded window
        # rather than returning the entire history unbounded.
        new_rows = read_newest(ticker_up, tf, bars)
    delta = _fmt_sqlite_bars(new_rows, tf, ticker_up) if new_rows else []

    # Invalidate the full cache so the next non-delta request picks up fresh data
    cache.invalidate(cache_key)

    content = {"ticker": ticker_up, "tf": tf, "bars": delta, "delta": True}
    if tail_pending:
        content["tail_pending"] = True
    return JSONResponse(
        content=content,
        headers={"Cache-Control": "public, max-age=5"},
    )


# Background cache warmer — used by other routers to pre-populate /api/bars
# cache before the client requests it (e.g. when a breadth drill list is
# fetched, warm the top tickers' Daily bars so chart loads are instant).
from concurrent.futures import ThreadPoolExecutor as _BarsWarmExecutor


def _new_bars_warm_pool():
    """The bars-warm pool: 4 workers named "bars-warm_N". The ONE factory (import, the admin stop's fresh pool,
    the test suite's reopen in tests/conftest.py)."""
    return _BarsWarmExecutor(max_workers=4, thread_name_prefix="bars-warm", initializer=_cpu_pin.to_background)


_bars_warm_pool = _new_bars_warm_pool()
_bars_warm_lock = _threading.Lock()
#: Set by shutdown_bars_warm_pool() (process shutdown): from then on the pool stays stopped, nothing reopens it.
_bars_warm_closed = False


def stop_bars_warm_pool(*, reopen: bool) -> None:
    """Stop the bars-warm pool. THE one way it is stopped:
      reopen=True   /api/admin/warm-universe-stop: a fresh pool takes its place so the next warm can start,
                    unless the process already stopped it for good (then nothing reopens it);
      reopen=False  process shutdown (shutdown_bars_warm_pool, the web lifespan): stopped for good.
    `wait=False`: a job already running is a provider read Python cannot interrupt; it finishes on its own, and
    at process exit api/serve_dual.py's bounded join bounds it. `cancel_futures=True`: a job not yet started never
    runs. A submit to the stopped pool raises RuntimeError, which every submitter already reads as "pool shutting
    down" (warm_bars_async returns; the universe warms stop submitting and count what they submitted; scan_period's
    deep daily warm stops), so no request handler sees it. Safe to call twice."""
    global _bars_warm_pool, _bars_warm_closed
    with _bars_warm_lock:
        pool = _bars_warm_pool
        if not reopen:
            _bars_warm_closed = True
        elif not _bars_warm_closed:
            _bars_warm_pool = _new_bars_warm_pool()
    try:
        pool.shutdown(wait=False, cancel_futures=True)
    except Exception:  # noqa: BLE001 -- a stop never raises
        pass


def shutdown_bars_warm_pool() -> None:
    """At process shutdown (the web lifespan's last steps): let the bars-warm pool's IDLE workers exit now.

    Measured at web pod swaps after #2577 stopped the bars-seed pool: the exit join still spent its whole 5 s on
    "bars-warm_0..3" (exits at 12.0-12.6 s). Idle ThreadPoolExecutor workers wait on the work queue until
    interpreter shutdown wakes them, which api/serve_dual.py's `os._exit` never reaches. Same fix as the bars-seed
    pool (api/routers/stream.py shutdown_seed_pool) and the cold-preload pool (cold_start_guard.shutdown)."""
    stop_bars_warm_pool(reopen=False)

# ── Never-block cold fetch (instant-charts Phase 4) ──────────────────────────
# A truly-cold symbol's provider fetch can take ~15-22s; holding a REQUEST thread
# that long is the pool-exhaustion / HAR-outage class. So a cold miss kicks a
# bounded, deduped BACKGROUND fetch that warms bars.db and the request returns a
# fast "warming" 503 (below) — the client re-polls in ~3s and reads the SQLite
# layer the moment the bg fetch lands. No request thread is ever held on a provider.
_cold_bg_pool = _BarsWarmExecutor(max_workers=_COLD_FETCH_CONCURRENCY,
                                  thread_name_prefix="bars-cold-bg", initializer=_cpu_pin.to_background)
_cold_bg_inflight: set[str] = _roles.LeaderOnlySet(what="cold bg fetch")
_cold_bg_lock = _threading.Lock()
_COLD_BG_QUEUE_MAX = _COLD_FETCH_CONCURRENCY * 4   # running + a small queue; drop beyond
#: key -> the in-flight cold job's done-Event, so a second asker of the same key waits on the SAME job.
_cold_bg_done: dict = {}
#: key -> the depth (`bars`) the in-flight cold job fetches (`cold_fetch_depth`: does a request's own cold job already
#: fetch the depth its deep fill would ask for?).
_cold_bg_depth: dict = {}
#: at most this many request threads wait on a cold job at once (`BARS_COLD_WAITERS_MAX`, default 8): past it a cold
#: ask answers the warming 503 at once, as before, so a scan of obscure tickers cannot park the request pool.
_cold_waiters = _threading.BoundedSemaphore(max(1, int(_os.environ.get("BARS_COLD_WAITERS_MAX", "8"))))


#: a stored series counts as LIVE (an empty answer for it is suspect) only when its newest bar is within this many
#: sessions (review of #3111): a delisted / renamed / expired symbol a member opens holds rows that ENDED, and a
#: provider answering it empty is right, so it must never push a healthy source under the breaker's 95% mid-session.
_SUSPECT_RECENT_SESSIONS = 5


def _recent_session_cutoff(n: int = _SUSPECT_RECENT_SESSIONS):
    """The ET date of the n-th trading session back from today (today counts when it is a session)."""
    d = datetime.now(_ZI("America/New_York")).date()
    seen = 0
    for _ in range(40):
        if _is_trading_day_ymd(d):
            seen += 1
            if seen >= n:
                return d
        d -= timedelta(days=1)
    return d


def _empty_is_suspect(ticker: str, tf: str) -> bool:
    """During RTH, is an EMPTY provider answer for (ticker, tf) implausible? True when the symbol is in
    `bars_prewarm._LIQUID_SAMPLE`, or the store holds rows for it whose NEWEST bar is within the last
    `_SUSPECT_RECENT_SESSIONS` sessions: such a symbol is trading now, so "nothing" is the provider failing."""
    try:
        if not _is_market_open():
            return False
        from api.services import bars_prewarm as _bp
        if (ticker or "").upper() in _bp._LIQUID_SAMPLE:
            return True
        last = _sqlite.get_last_ts((ticker or "").upper(), tf)
        if last is None:
            return False
        last = int(last)
        if last > 10**9:                   # intraday: unix seconds
            last_d = datetime.fromtimestamp(last, _ZI("America/New_York")).date()
        else:                              # D/W/M: YYYYMMDD
            s0 = str(last)
            last_d = datetime(int(s0[:4]), int(s0[4:6]), int(s0[6:])).date()
        return last_d >= _recent_session_cutoff()
    except Exception:                      # noqa: BLE001 — unknown: not a failure
        return False


def _cold_first_wait_s() -> float:
    """How long a cold request waits for its own background fetch before answering the warming 503 (2026-11-28).

    ⛔⛔ MEASURED (zo A/B 46185652784 + a pod probe): a cold small cap's whole provider fetch + validation takes
    40-110 ms, yet the cold path answered EVERY first ask with a 503 and a 3 s re-poll, so the first chart came on
    the second ask at the earliest (p50 2.8 s on the shown tf). The request now waits up to this long (default
    0.9 s, `BARS_COLD_FIRST_WAIT_S`; 0 = the old never-wait) and serves the rows the job just wrote. Bounded: the job
    is the same bounded, deduped pool job; a slow provider still sheds at the deadline and lands for the re-poll."""
    try:
        return max(0.0, float(_os.environ.get("BARS_COLD_FIRST_WAIT_S", "0.9")))
    except ValueError:
        return 0.9


from api.services.provider_fault_scope import note as _note_provider_fault  # noqa: E402
from api.services import provider_fault_scope as _provider_fault_scope   # noqa: E402

# ── Cold NEGATIVE cache: "every provider was asked and none has this" ─────────
# ⛔⛔ MEASURED ON PRODUCTION 2026-10-08/09: `/api/bars/ZZQXV?tf=D` (a made-up
# ticker) answered 503 `{"error":"warming"}` on EVERY request, for as long as
# anyone asked. The warming 503 is a promise — "a fetch is running, re-poll" — and
# for a symbol no provider has, the fetch lands nothing, the next request finds
# SQLite still empty, kicks ANOTHER cold fetch and makes the same promise. The
# chart spun until the frontend gave up, and `symbol_presence` could never call a
# real typo a typo, because /api/bars never stopped saying "ask me again".
#
# ⭐ SO A COMPLETED cold fetch that came back empty from EVERY provider, with NO
# provider fault (error / timeout / breaker skip / rejected payload — see
# `provider_fault_scope`), is remembered for a bounded TTL. The router turns the
# next warming 503 for that (ticker, tf) into its honest 200 `no_data` with
# `reason: "no_provider_data"`, and `_kick_cold_fetch` stops re-asking.
#
# ⚠️ WHAT IT CAN NEVER DO:
#   • fire on a transient failure — any fault in the scope and nothing is cached,
#     so today's retry behaviour stands (the SQ/XYZ breaker-open case included);
#   • hide real bars — it is consulted only on the cold branch, i.e. when SQLite
#     holds NOTHING for the key; the moment any path writes rows, it is never read;
#   • outlive its TTL or grow without bound (in-process, oldest evicted first).
_COLD_NEGATIVE_TTL_S = float(_os.environ.get("BARS_COLD_NEGATIVE_TTL_S", "1800"))
_COLD_NEGATIVE_MAX = 5000
_cold_negative: dict[str, float] = {}     # key -> monotonic expiry
_cold_negative_lock = _threading.Lock()


#: (2026-12-08) The `reason` of the no-data answer a cold-negative (ticker, tf) gets (routers/bars `_serve_bars_impl`, and
#: a proven empty replay window here). ONE spelling: the device seed's `absent` list names its structural no-provider
#: symbols under this same key (ffseed._absent_reasons), and the chart's note keys on it.
NO_PROVIDER_DATA_REASON = "no_provider_data"


def _cold_neg_key(ticker: str, tf: str) -> str:
    return f"{(ticker or '').strip().upper()}_{tf}"


def _record_cold_negative(ticker: str, tf: str) -> None:
    import time as _t
    with _cold_negative_lock:
        _cold_negative[_cold_neg_key(ticker, tf)] = _t.monotonic() + _COLD_NEGATIVE_TTL_S
        if len(_cold_negative) > _COLD_NEGATIVE_MAX:
            for k, _ in sorted(_cold_negative.items(), key=lambda kv: kv[1])[
                    : len(_cold_negative) - _COLD_NEGATIVE_MAX]:
                _cold_negative.pop(k, None)


def cold_negative(ticker: str, tf: str) -> bool:
    """True while a completed, fault-free cold fetch for (ticker, tf) found nothing."""
    import time as _t
    key = _cold_neg_key(ticker, tf)
    with _cold_negative_lock:
        exp = _cold_negative.get(key)
        if exp is None:
            return False
        if _t.monotonic() >= exp:
            _cold_negative.pop(key, None)
            return False
        return True


def _cold_fetch_raw(ticker_up: str, tf: str, bars: int, deep: bool):
    """The cold provider fetch itself, `(rows, clean)`: what the providers answered for (ticker, tf) and whether none
    of them faulted (`provider_fault_scope`). ONE copy: `_do_cold_fetch` stores or negative-caches from it, and
    `cold_fetch_finds_none` gives its verdict."""
    with _provider_fault_scope.scope() as _faults:
        if tf in ("1", "5", "15", "30", "60"):
            raw = _fetch_intraday(ticker_up, tf, bars)
        elif tf == "W":
            raw = _fetch_weekly(ticker_up, bars, deep=deep)
        elif tf == "M":
            raw = _fetch_monthly(ticker_up, bars, deep=deep)
        else:
            raw = _fetch_daily(ticker_up, bars, deep=deep)
    return raw, _faults.clean


def cold_chain_unconfigured() -> list:
    """(2026-12-08) The providers of the cold fetch's chain (`fetch_with_validation`: Massive, FMP, yfinance) that THIS
    process has no key for, so the chain would skip them without a fault (`_fetch_intraday_fmp` answers [] with no key).
    yfinance needs none."""
    missing = []
    if not _os.environ.get("MASSIVE_API_KEY", "").strip():
        missing.append("massive")
    if not _os.environ.get("FMP_API_KEY", "").strip():
        missing.append("fmp")
    return missing


def cold_fetch_finds_none(ticker: str, tf: str, bars: int = 300):
    """(2026-12-08) The cold fetch's own verdict on (ticker, tf), asked now: True when every provider answered nothing
    and none faulted (exactly when `_do_cold_fetch` negative-caches, so `/api/bars` answers `no_provider_data`), False
    when one answered rows (stale ones included: they are no proof of "none"), None on a fault, any error, or a
    provider of the chain this process has no key for (`cold_chain_unconfigured`: no verdict). Stores nothing and caches nothing. The device seed's no_provider_data list proves its premise with it
    (routers/bars.no_provider_data_intraday_symbols)."""
    missing = cold_chain_unconfigured()
    if missing:
        # a provider the chain would skip says nothing: "none" from the rest is no proof (fail closed)
        import logging as _log
        _log.getLogger(__name__).warning("[bars] cold_fetch_finds_none %s tf=%s: no verdict, provider(s) not configured: %s",
                                         ticker, tf, ",".join(missing))
        return None
    try:
        t = str(ticker or "").strip().upper()
        raw, clean = _cold_fetch_raw(t, tf, bars, _is_deep_request(bars))
    except Exception:  # noqa: BLE001 - no verdict
        return None
    if raw:
        return False
    return True if clean else None


def _do_cold_fetch(ticker_up: str, tf: str, bars: int, date_tf: bool) -> None:
    """The cold provider fetch, run OFF the request thread → warms bars.db so the
    client's next poll is a SQLite hit. Same fetch + persist as the old inline path.

    When the fetch returns nothing AND no provider faulted, the (ticker, tf) is
    negative-cached (see `_cold_negative` above)."""
    import logging as _log
    _lg = _log.getLogger(__name__)
    try:
        _deep = _is_deep_request(bars)
        _t0 = _time.time()                # this fetch's provider check instant
        raw, _clean = _cold_fetch_raw(ticker_up, tf, bars, _deep)
        if raw and (date_tf or not _stale_fetch(raw)):
            if date_tf:
                _sqlite.put_bars(ticker_up, tf, raw, date_tf=date_tf)
            else:
                with _provider_write(_t0):
                    _put_fetched_intraday(ticker_up, tf, raw)   # fallback = add-only
                _record_full_cover(ticker_up, tf, raw, _t0)
                _stands_for_deepfill(ticker_up, tf, bars, raw)   # it did the view's deep fill
            if _deep:
                _mark_history_complete(ticker_up, tf, bars)
        elif not raw and _clean:
            _record_cold_negative(ticker_up, tf)
            _lg.info("[bars] cold bg fetch %s tf=%s: no provider has data — "
                     "negative-cached %.0fs", ticker_up, tf, _COLD_NEGATIVE_TTL_S)
    except Exception as e:
        _lg.warning("[bars] cold bg fetch failed %s tf=%s: %s", ticker_up, tf, e)


def _kick_cold_fetch(ticker_up: str, tf: str, bars: int, date_tf: bool):
    """Submit a deduped cold fetch to the bounded bg pool (drop past the queue cap so a
    fresh-browser scan of obscure tickers can't pile up unbounded work). A key every
    provider already answered "nothing" for is not re-asked until its TTL lapses.
    Returns the job's done-Event (the in-flight one for a deduped ask), or None when no job runs for this ask."""
    if cold_negative(ticker_up, tf):
        return None
    if _roles.defer_to_leader("cold-fetch", f"{ticker_up}_{tf}"):
        return None                        # a follower: the leader fetches; this request sheds as before
    key = f"{ticker_up}_{tf}"
    with _cold_bg_lock:
        if key in _cold_bg_inflight:
            return _cold_bg_done.get(key)
        if len(_cold_bg_inflight) >= _COLD_BG_QUEUE_MAX:
            return None
        _cold_bg_inflight.add(key)
        done = _threading.Event()
        _cold_bg_done[key] = done
        _cold_bg_depth[key] = int(bars)

    def _job():
        try:
            _do_cold_fetch(ticker_up, tf, bars, date_tf)
        finally:
            with _cold_bg_lock:
                _cold_bg_inflight.discard(key)
                _cold_bg_done.pop(key, None)
                _cold_bg_depth.pop(key, None)
            done.set()
    try:
        _cold_bg_pool.submit(_job)
    except Exception:
        with _cold_bg_lock:
            _cold_bg_inflight.discard(key)
            _cold_bg_done.pop(key, None)
            _cold_bg_depth.pop(key, None)
        return None
    return done


def cold_fetch_depth(ticker_up: str, tf: str) -> int:
    """The depth (`bars`) the cold job of (ticker, tf) running in THIS process fetches, 0 when none runs."""
    with _cold_bg_lock:
        return int(_cold_bg_depth.get(f"{ticker_up}_{tf}", 0) or 0)


# ── The one place a REQUEST thread may wait on a provider ────────────────────
# ⛔⛔ A BARE BLOCKING PROVIDER CALL ON THE REQUEST PATH IS THE 16-SECOND CLASS.
# Measured on production 2026-09-20: `UTMD tf=5` answered in 16,102 ms and then
# 503; `BATRK tf=1` in 16,331 ms. Neither number is a provider latency — it is TWO
# 8-second timeouts in series. The Cloudflare Worker `bars-edge-router` aborts
# `BARS_ORIGIN` at `BARS_TIMEOUT_MS = 8000` and retries against `WEB_ORIGIN`; the
# web pod then re-proxies to THIS SAME TIER with its own 8 s `httpx` timeout before
# finally serving locally. The Worker's fallback is meant to be a different path and
# it is not, so a slow tier is paid for twice.
#
# ⭐ SO THE FIX IS A CEILING HERE, NOT A BIGGER TIMEOUT THERE. Keep the tier under
# the edge's budget and the second hop never happens — the double path stops being
# reachable instead of being made faster.
#
# ⭐⭐ THE JOB IS NEVER CANCELLED. On timeout it keeps running and its SQLite write
# lands for the next poll, so a slow provider costs the caller a deadline and never a
# lost fetch. That is what makes this strictly better than the blocking call in every
# case: a fast provider behaves identically (correct first paint), and a slow one
# degrades to "serve the local store now, heal shortly" instead of holding an anyio
# worker for 8-20 s.
#
# ⚠️ CAPACITY IS THE EXISTING BOUND, NOT A NEW ONE. `_bg_delta_sem` already bounds
# background delta work (`BARS_BG_DELTA_MAX`, 3 on the bars tier); a request-path
# delta is the same kind of work, so it draws on the same budget. No free slot means
# the local store is served immediately — precise shedding under a scan storm rather
# than an unbounded pile-up.
_REQUEST_DEADLINE_SECONDS = float(
    _os.environ.get("BARS_REQUEST_DEADLINE_SECONDS", "2.5")
)
# The local 30m/60m rebuild (`_local_tail_repair`) is two indexed reads and one small
# write; this ceiling only matters under a held SQLite write lock.
_LOCAL_DERIVE_DEADLINE_SECONDS = float(
    _os.environ.get("BARS_LOCAL_DERIVE_DEADLINE_SECONDS", "0.75"))


def _bounded_delta(ticker_up: str, tf: str, last_ts: int, date_tf: bool,
                   deadline: float | None = None) -> bool:
    """Run the (ticker, tf) provider delta with a HARD wait ceiling.

    Returns True when the delta finished inside the deadline (the caller should
    re-read SQLite), False when it was shed for capacity or is still running (the
    caller serves what the local store already holds).
    """
    if deadline is None:
        deadline = _REQUEST_DEADLINE_SECONDS
    done = _start_bounded_delta(ticker_up, tf, last_ts, date_tf)
    if done is None:
        return False                      # no capacity → serve the local store now
    return done.wait(timeout=_bounded_wait(deadline))


def _start_bounded_delta(ticker_up: str, tf: str, last_ts: int, date_tf: bool):
    """Start the `_bounded_delta` job WITHOUT waiting. Returns its done-Event, or None
    when no slot was free / the thread could not start (lets the deep branch run the
    tail repair and the depth fetch in parallel)."""
    # ⭐ LOCAL FIRST (30m / 60m): rebuild the tail from the stored finer series BEFORE
    # taking a provider slot — so neither a full heal pool nor a slow provider can
    # keep a tail the store already holds off the first answer. Its own small thread
    # (the write never runs on the request thread), deduped, waited on briefly.
    if ((not date_tf) and last_ts and _LOCAL_DERIVE_ENABLED
            and _derived_base_tf(ticker_up, tf) is not None):
        _bounded_job(f"lderive_{ticker_up}_{tf}",
                     lambda: _local_tail_repair(ticker_up, tf, int(last_ts)),
                     _LOCAL_DERIVE_DEADLINE_SECONDS)
        try:
            _lt_now = _sqlite.get_last_ts(ticker_up, tf)
        except Exception:                 # noqa: BLE001
            _lt_now = None
        if _lt_now and int(_lt_now) > int(last_ts):
            if (not _needs_fresh(int(_lt_now), tf)
                    and intraday_tail_status(ticker_up, tf, _lt_now)["tail_status"] in TAIL_STATUSES_PROVEN):
                _mark_serve("derived-local")
                _kick_tail_gapfill(ticker_up, tf)   # interior holes: provider, background
                done_now = _threading.Event()
                done_now.set()
                return done_now
            last_ts = int(_lt_now)        # the provider fetches only what is still missing
    # ⭐ An interactive INTRADAY repair may draw on the reserved pool (see
    # `_interactive_heal_sem`); everything else competes for the shared one only.
    _slot = _acquire_heal_slot(interactive=(not date_tf) and _request_is_interactive())
    if _slot is None:
        return None
    done = _threading.Event()

    def _job():
        _tail_ok = False
        try:
            if not date_tf:
                # Persists (never an hours-old yfinance fallback — `_needs_fresh` reads
                # last_ts age, not data age) AND records the provider verification.
                # ⭐ TAIL-FIRST: only the missing tail on the request path; the interior
                # gap-fill scan follows in the background once the tail has landed.
                _heal_intraday_tail(ticker_up, tf, last_ts, tail_only=True)
                _tail_ok = True
            else:
                if tf == "D":
                    new = _delta_daily(ticker_up, last_ts)
                elif tf == "W":
                    new = _delta_weekly(ticker_up, last_ts)
                else:
                    new = _delta_monthly(ticker_up, last_ts)
                if new:
                    _sqlite.put_bars(ticker_up, tf, new, date_tf=date_tf)
        except Exception as _e:           # noqa: BLE001 — never raise into a serve
            import logging as _log_bd
            _log_bd.getLogger(__name__).warning(
                "[bars] bounded delta %s tf=%s: %s: %s",
                ticker_up, tf, type(_e).__name__, _e)
        finally:
            _slot.release()
            done.set()
        if _tail_ok:
            _kick_tail_gapfill(ticker_up, tf)

    try:
        _threading.Thread(target=_cpu_pin.bg(_job), daemon=True,
                          name=f"bars-reqdelta-{ticker_up}-{tf}").start()
    except Exception:                     # noqa: BLE001 — thread exhaustion → serve local
        _slot.release()
        return None
    return done


# ── D/W/M request-path delta: still CORRECT-FIRST, now with a ceiling ────────
# ⛔⛔ D/W/M deliberately keep a blocking first-paint delta (see Layer 4: daily has
# no catch-up poll, so a shed daily would sit stale for 300 s). But "blocking" was
# UNBOUNDED: the Massive client's read timeout is 25 s, so one slow daily delta held
# the request far past the edge's 8 s abort and the edge re-asked WEB_ORIGIN.
# Same job, same persistence, run on its own small pool (NOT the intraday heal
# pools, so a busy intraday tier can never shed a daily) and waited on for at most
# `_DATE_DELTA_DEADLINE_SECONDS` of the request budget. A delta that outlives it
# still lands for the next poll; the request serves the store and is marked
# `delta-deadline` with a short TTL + Retry-After.
_DATE_DELTA_DEADLINE_SECONDS = float(
    _os.environ.get("BARS_DATE_DELTA_DEADLINE_SECONDS", "6.0"))
_DATE_DELTA_MAX = max(1, int(_os.environ.get("BARS_DATE_DELTA_MAX", "8")))
_date_delta_sem = _roles.LeaderOnlySemaphore(_DATE_DELTA_MAX, what="D/W/M delta")
# ⭐ Warm (`warm=1`) traffic may hold at most this many of the slots, so a list
# pre-warm can never starve the chart a member clicked (review F3).
_DATE_DELTA_WARM_MAX = max(1, min(_DATE_DELTA_MAX - 2, int(
    _os.environ.get("BARS_DATE_DELTA_WARM_MAX", str(max(1, _DATE_DELTA_MAX - 2))))))
_date_delta_warm_sem = _roles.LeaderOnlySemaphore(_DATE_DELTA_WARM_MAX, what="D/W/M warm delta")
#: How long an INTERACTIVE request may wait for a free slot (from its budget).
_DATE_DELTA_SLOT_WAIT_S = 1.0
#: In-process (non-edge) callers keep the original blocking semantics, with a
#: generous safety ceiling instead of none.
_DATE_DELTA_INPROC_CEILING_S = 60.0
#: How long an in-process BACKGROUND caller may wait for its warm-share slot.
_DATE_DELTA_BG_SLOT_WAIT_S = 10.0


def _bounded_date_delta(ticker_up: str, tf: str, last_ts, deadline: float | None = None) -> bool:
    """D/W/M delta + persist with a hard wait ceiling. True when it finished in time."""
    if deadline is None:
        deadline = (_DATE_DELTA_DEADLINE_SECONDS if _budget_active()
                    else _DATE_DELTA_INPROC_CEILING_S)
    warm_slot = None
    if _is_background_caller() and not _budget_active():
        # in-process BACKGROUND (prewarm / warm_bars_async): counts against the warm
        # share like warm=1, so it can never hold the slots a click needs (N1). It is
        # not on a member's clock, so it may wait for its share rather than shed.
        if not _date_delta_warm_sem.acquire(timeout=_DATE_DELTA_BG_SLOT_WAIT_S):
            return False
        warm_slot = _date_delta_warm_sem
        got = _date_delta_sem.acquire(timeout=_DATE_DELTA_BG_SLOT_WAIT_S)
    elif _budget_active() and not _request_is_interactive():
        # warm=1 over HTTP: never more than the warm share, never waits for a slot
        if not _date_delta_warm_sem.acquire(blocking=False):
            return False
        warm_slot = _date_delta_warm_sem
        got = _date_delta_sem.acquire(blocking=False)
    else:
        # interactive (or in-process): wait briefly for a slot rather than shed at once
        got = _date_delta_sem.acquire(timeout=_bounded_wait(_DATE_DELTA_SLOT_WAIT_S))
    if not got:
        if warm_slot is not None:
            warm_slot.release()
        return False
    done = _threading.Event()

    def _job():
        landed = False
        try:
            if tf == "D":
                new = _delta_daily(ticker_up, last_ts)
            elif tf == "W":
                new = _delta_weekly(ticker_up, last_ts)
            else:
                new = _delta_monthly(ticker_up, last_ts)
            if new:
                _sqlite.put_bars(ticker_up, tf, new, date_tf=True)
                landed = True
        except Exception as _e:           # noqa: BLE001 — never raise into a serve
            import logging as _log_dd
            _log_dd.getLogger(__name__).warning(
                "[bars] bounded date delta %s tf=%s: %s", ticker_up, tf, type(_e).__name__)
        finally:
            _wm_note_asked(ticker_up, tf, last_ts, landed)
            _date_delta_sem.release()
            if warm_slot is not None:
                warm_slot.release()
            done.set()

    try:
        _threading.Thread(target=_cpu_pin.bg(_job), daemon=True,
                          name=f"bars-datedelta-{ticker_up}-{tf}").start()
    except Exception:                     # noqa: BLE001
        _date_delta_sem.release()
        if warm_slot is not None:
            warm_slot.release()
        return False
    return done.wait(timeout=_bounded_wait(deadline))


# ── Background gap-fill after a tail-first repair (2026-11-10) ───────────────
# The request-path repair is TAIL-ONLY (`_delta_intraday(tail_only=True)`), so the
# interior-hole scan it used to carry (`_DELTA_GAPFILL_DAYS`) runs here instead:
# AFTER the tail has landed and the request has been answered, on its OWN small
# pool (review F2: never `_bg_delta_sem`, which the deep fetch and the SWR depth
# kick need at that same moment, and never the interactive reserve).
# ⭐ NOT DROPPED, NOT LOCKED OUT: a key that finds the pool full is QUEUED (bounded)
# and drained by the next runner to finish; a FAILED pass may retry after
# `_TAIL_GAPFILL_RETRY_S`; only a SUCCESSFUL pass (the provider answered, which
# advances `verified_through`) earns the full cooldown. So a key with holes from the
# prior session heals within seconds of its first open, not "once the pool is idle".
_TAIL_GAPFILL_COOLDOWN_S = float(_os.environ.get("BARS_TAIL_GAPFILL_COOLDOWN_S", "900"))
_TAIL_GAPFILL_RETRY_S = float(_os.environ.get("BARS_TAIL_GAPFILL_RETRY_S", "60"))
_TAIL_GAPFILL_MAX = max(1, int(_os.environ.get("BARS_TAIL_GAPFILL_MAX", "2")))
_TAIL_GAPFILL_QUEUE_MAX = 500
_TAIL_GAPFILL_MAX_KEYS = 20000
_tail_gapfill_sem = _roles.LeaderOnlySemaphore(_TAIL_GAPFILL_MAX, what="tail gap-fill")
_tail_gapfill_at: dict = {}          # key -> monotonic instant before which no new pass
_tail_gapfill_pending: dict = {}     # insertion-ordered queue of keys waiting for a slot
_tail_gapfill_lock = _threading.Lock()


def _gapfill_disabled_in_tests() -> bool:
    return bool(_os.environ.get("PYTEST_CURRENT_TEST"))


def _kick_tail_gapfill(ticker_up: str, tf: str) -> bool:
    """Schedule the full-window gap-fill pass for (ticker, tf). True when started now."""
    if _roles.defer_to_leader('_kick_tail_gapfill', f"{ticker_up}_{tf}"):   # a follower: best effort, the leader runs it
        return False
    if _DELTA_GAPFILL_DAYS <= 0 or tf not in ("1", "5", "15", "30", "60"):
        return False
    # pytest NO-OP (same reason as `_maybe_kick_deepfill`): a background thread that
    # outlives a test's monkeypatches would reach the real provider / store.
    if _gapfill_disabled_in_tests():
        return False
    key = (ticker_up, tf)
    now = _time.monotonic()
    with _tail_gapfill_lock:
        until = _tail_gapfill_at.get(key)
        if until is not None and now < until:
            return False
        if not _tail_gapfill_sem.acquire(blocking=False):
            if key not in _tail_gapfill_pending and len(_tail_gapfill_pending) < _TAIL_GAPFILL_QUEUE_MAX:
                _tail_gapfill_pending[key] = True
            return False
        if len(_tail_gapfill_at) >= _TAIL_GAPFILL_MAX_KEYS:
            _tail_gapfill_at.clear()        # bounded; a cleared map costs one extra scan
        _tail_gapfill_at[key] = now + _TAIL_GAPFILL_RETRY_S     # in flight / failed
        _tail_gapfill_pending.pop(key, None)
    return _start_tail_gapfill(key)


def _start_tail_gapfill(key) -> bool:
    """Run one pass on an ALREADY-ACQUIRED `_tail_gapfill_sem` slot; on finish, hand the
    slot to the oldest queued key (if any) instead of releasing it."""
    def _run(k=key):
        while k is not None:
            t_up, t_tf = k
            started = _time.time()
            try:
                lt = _sqlite.get_last_ts(t_up, t_tf)
                if lt:
                    _heal_intraday_tail(t_up, t_tf, int(lt))
                vt = tail_verified_through(t_up, t_tf)
                if vt is not None and vt >= started:          # the provider answered
                    with _tail_gapfill_lock:
                        _tail_gapfill_at[k] = _time.monotonic() + _TAIL_GAPFILL_COOLDOWN_S
            except Exception as _e:           # noqa: BLE001 — background, never raises
                import logging as _log_gf
                _log_gf.getLogger(__name__).warning(
                    "[bars] tail gap-fill %s tf=%s: %s", t_up, t_tf, type(_e).__name__)
            k = None
            with _tail_gapfill_lock:
                now = _time.monotonic()
                while _tail_gapfill_pending:
                    nk = next(iter(_tail_gapfill_pending))
                    _tail_gapfill_pending.pop(nk, None)
                    until = _tail_gapfill_at.get(nk)
                    if until is None or now >= until:
                        _tail_gapfill_at[nk] = now + _TAIL_GAPFILL_RETRY_S
                        k = nk
                        break
                if k is None:
                    # ⛔ RELEASE UNDER THE LOCK (review #1034 N2). Released after the
                    # lock, a kick landing in between saw the pool still full, queued
                    # its key, and this runner then exited without draining it — the
                    # key waited for some unrelated future kick. `_kick_tail_gapfill`
                    # acquires under this same lock, so it now sees either a runner
                    # that will drain its queued key or a free slot.
                    _tail_gapfill_sem.release()

    try:
        _threading.Thread(target=_cpu_pin.bg(_run), daemon=True,
                          name=f"bars-gapfill-{key[0]}-{key[1]}").start()
    except Exception:                     # noqa: BLE001
        _tail_gapfill_sem.release()
        return False
    return True


# The deep-pan / large-window fetch has its own, LONGER ceiling. ⛔ It must still
# have one: `_is_deep_request(bars)` is True for any request ≥ 1200 bars, and that
# includes the FIRST PAINT of every custom timeframe — `_customBaseBars` is a flat
# 5000, so a 2m chart's initial load is classified as a deep backfill and took this
# synchronous branch. On a cold symbol that is the 16-second path again, by a
# different door.
#
# ⭐ LONGER, NOT EQUAL, BECAUSE A PAN IS AN EXPLICIT ASK. A user who drags into
# history has asked for a 3-20 s fetch and the old behaviour (block, then paint the
# deep window) is right for them. 6 s keeps that intent while staying under the
# edge's 8 s abort, so the double-origin path stays unreachable either way.
_DEEP_DEADLINE_SECONDS = float(
    _os.environ.get("BARS_DEEP_DEADLINE_SECONDS", "6.0")
)


def _bounded_fetch_intraday(ticker_up: str, tf: str, bars: int,
                            deadline: float | None = None) -> bool:
    """Run the deep intraday fetch with a hard wait ceiling.

    Same contract as `_bounded_delta`: True when it finished inside the deadline,
    and the job is never cancelled — a shed fetch still persists for the next poll.
    """
    if deadline is None:
        deadline = _DEEP_DEADLINE_SECONDS
    done = _start_bounded_fetch_intraday(ticker_up, tf, bars)
    if done is None:
        return False
    return done.wait(timeout=_bounded_wait(deadline))


def _start_bounded_fetch_intraday(ticker_up: str, tf: str, bars: int):
    """Start the deep fetch job WITHOUT waiting; its done-Event, or None (no slot)."""
    if not _bg_delta_sem.acquire(blocking=False):
        return None
    done = _threading.Event()

    def _job():
        try:
            _t0 = _time.time()            # this fetch's provider check instant
            raw = _fetch_intraday(ticker_up, tf, bars)
            if raw and not _stale_fetch(raw):
                with _provider_write(_t0):
                    _put_fetched_intraday(ticker_up, tf, raw)   # fallback = add-only
                _record_full_cover(ticker_up, tf, raw, _t0)
                _mark_history_complete(ticker_up, tf, bars)  # refuses a fallback answer
                _stands_for_deepfill(ticker_up, tf, bars, raw)   # it did the view's deep fill
        except Exception as _e:           # noqa: BLE001
            import logging as _log_bf
            _log_bf.getLogger(__name__).warning(
                "[bars] bounded deep fetch %s tf=%s: %s: %s",
                ticker_up, tf, type(_e).__name__, _e)
        finally:
            _bg_delta_sem.release()
            done.set()

    try:
        _threading.Thread(target=_cpu_pin.bg(_job), daemon=True,
                          name=f"bars-deepfetch-{ticker_up}-{tf}").start()
    except Exception:                     # noqa: BLE001
        _bg_delta_sem.release()
        return None
    return done


#: (2026-12-14) The deep depth jobs a member's pan started (`_kick_deep_depth`): (TICKER, tf, depth tier) -> (done-Event,
#: monotonic start). For _DEEP_JOB_REUSE_S after a start, an ask of the same key gets that job (running or done), never
#: a new fetch: the client re-asks a `filling` answer every 3 s, and one pan must cost one provider fetch.
_deep_jobs: dict = {}
_deep_jobs_lock = _threading.Lock()
_DEEP_JOB_REUSE_S = float(_os.environ.get("BARS_DEEP_JOB_REUSE_S", "60"))
_DEEP_JOBS_MAX = 2000


def _kick_deep_depth(ticker_up: str, tf: str, bars: int):
    """Start (or join) the background deep fetch of a member's pan (`_start_bounded_fetch_intraday`: persists, proves
    its span, marks the history complete); never waits for it. Returns its done-Event, or None when no slot was free
    (nothing runs: the next ask tries again)."""
    key = (ticker_up, tf, _depth_tier(bars))
    now = _time.monotonic()
    with _deep_jobs_lock:
        job = _deep_jobs.get(key)
        if job is not None and (not job[0].is_set() or now - job[1] < _DEEP_JOB_REUSE_S):
            return job[0]
        ev = _start_bounded_fetch_intraday(ticker_up, tf, bars)
        if ev is not None:
            _deep_jobs.pop(key, None)
            _deep_jobs[key] = (ev, now, int(bars))
            while len(_deep_jobs) > _DEEP_JOBS_MAX:
                _deep_jobs.pop(next(iter(_deep_jobs)))
        return ev


def deep_job_depth(ticker_up: str, tf: str, bars: int) -> int:
    """The depth (`bars`) the deep job of this ask's depth tier (`_kick_deep_depth`) fetches, 0 when none is recorded."""
    with _deep_jobs_lock:
        job = _deep_jobs.get((ticker_up, tf, _depth_tier(bars)))
    return int(job[2]) if job is not None and len(job) > 2 else 0


def _deep_filling_response(payload: dict) -> JSONResponse:
    """A deep intraday answer from the store while its depth is still being fetched (`_kick_deep_depth`): the rows held,
    `filling: true` (the client asks again and never commits it as the whole series), Retry-After 3, `no-store`, never
    memory-cached. The same three facts a `to=` window still filling states (`_to_window_filling_response`)."""
    _mark_serve("deep-filling")
    payload["filling"] = True
    r = JSONResponse(content=payload, headers={"Cache-Control": "no-store"})
    r.headers["Retry-After"] = "3"
    return r


def warm_bars_async(tickers: list[str], tf: str = "D", bars: int = 8000) -> None:
    """Fire-and-forget cache warmer. Submits one task per ticker to a bounded
    thread pool and returns immediately. Errors are silenced (best-effort).

    Caller should pass a SHORT list (≤30) to avoid swamping the upstream API.

    Only tickers THIS pod serves are warmed (as `warm_universe`). ⚰️ Every movers, earnings, themes, leadership and
    watchlist answer kept building 8,000 daily bars per name on web long after bars-api served every chart: nobody
    read them, and these threads were in 32 of the 56 loop stalls captured on 2026-12-24.
    """
    if not tickers:
        return
    # The router itself, not its `bars_routed` wrapper: bars-api can run this function, and the wrapper would add a
    # file to what it runs and watches (`railway.bars.json`, tests/test_bars_api_closure.py).
    from api.routers import bars as bars_router

    def _warm_one(t: str) -> None:
        set_background_caller(True)       # warm share of the D/W/M pool (N1)
        try:
            _get_bars_inner(t, tf, bars)
        except Exception:
            pass  # warming is best-effort; don't poison the executor
        finally:
            set_background_caller(False)

    seen: set[str] = set()
    for t in tickers:
        if not t or t in seen:
            continue
        seen.add(t)
        if not bars_router._served_here(t):
            continue
        try:
            _bars_warm_pool.submit(_warm_one, t)
        except RuntimeError:
            # Executor shut down (app stopping) — drop silently
            return


# ─── Universe warm: scheduled bulk pre-cache ──────────────────────────────────
# State for the long-running universe warm. Tracked in module globals so the
# admin endpoint can return live progress and prevent overlapping runs.
_warm_state = {
    "running": False,
    "started_at": None,
    "total": 0,
    "done": 0,
    "skipped": 0,
    "errors": 0,
    "tf": None,
    "started_iso": None,
    "completed_iso": None,
}
_warm_state_lock = _threading.Lock()


# ⭐ A UNIVERSE WARM IS A RUN WITH AN ID (review of #2601, MEDIUM-1). The admin stop used to leave a multi-timeframe
# runner going: it woke from the cancelled jobs, moved on to the next timeframe and submitted every ticker to the
# FRESH pool the stop had just put in place (~3,700 x 7 provider-backed jobs), while the status read idle, a second run
# could start, and the old runner's last block then overwrote the new run's status. Now:
#   - a runner captures the pool ONCE at its start and submits only to it, so any stop (admin or process) makes its
#     next submit raise; a refused submit ends the WHOLE run, not only the current timeframe;
#   - each run has an id (`_warm_state["run_id"]`); the admin stop takes a new one (`supersede_warm_run`), and a runner
#     writes `_warm_state` (its counts, its end) only while its id is current: a stopped runner can never count into,
#     or end, the run started after it.
def _begin_warm_run(total: int, tf_label: str) -> int:
    """A universe warm's start: a new run id and a fresh status. Returns the id."""
    with _warm_state_lock:
        run_id = int(_warm_state.get("run_id") or 0) + 1
        _warm_state.update({
            "run_id": run_id,
            "running": True,
            "started_at": _time.time(),
            "started_iso": datetime.utcnow().isoformat() + "Z",
            "completed_iso": None,
            "total": total,
            "done": 0,
            "skipped": 0,
            "errors": 0,
            "tf": tf_label,
        })
    return run_id


def _warm_count(run_id: int, *, skipped: bool = False, error: bool = False) -> None:
    """One job (or one skip) of run `run_id`, counted only while that run is the current one."""
    with _warm_state_lock:
        if _warm_state.get("run_id") != run_id:
            return
        _warm_state["done"] += 1
        if skipped:
            _warm_state["skipped"] += 1
        if error:
            _warm_state["errors"] += 1


def _count_warm_results(run_id: int, futures: list) -> None:
    """Each job through its OWN result(), never as_completed(): a job that stop_bars_warm_pool cancelled
    (cancel_futures=True) never wakes as_completed (CPython tells its waiters only when a worker picks the job up), so
    the runner used to wait for ever after every stop with work queued."""
    for fut in futures:
        try:
            ok = fut.result()
        except Exception:  # a failed job, or one a stop cancelled (CancelledError)
            ok = False
        _warm_count(run_id, error=not ok)


def _end_warm_run(run_id: int) -> None:
    with _warm_state_lock:
        if _warm_state.get("run_id") == run_id:
            _warm_state["running"] = False
            _warm_state["completed_iso"] = datetime.utcnow().isoformat() + "Z"


def supersede_warm_run() -> bool:
    """The admin stop's half on the status: the current run loses its claim (a new id) and reads stopped. Returns
    whether a run was in progress. Call BEFORE stopping the pool, so nothing the stopped runner still does lands."""
    with _warm_state_lock:
        was_running = bool(_warm_state.get("running", False))
        _warm_state["run_id"] = int(_warm_state.get("run_id") or 0) + 1
        if was_running:
            _warm_state["running"] = False
            _warm_state["completed_iso"] = datetime.utcnow().isoformat() + "Z"
    return was_running


def _build_universe_ticker_list() -> list[str]:
    """Build the combined ticker list to warm: priority + breadth-list + cap-universe."""
    PRIORITY = ['SPY', 'QQQ', 'IWM', 'DIA', 'AAPL', 'NVDA', 'MSFT', 'TSLA',
                'AMZN', 'META', 'GOOGL', 'AMD', 'AVGO', 'SMCI', 'PLTR', 'ARM',
                'COIN', 'MSTR', 'HOOD', 'ANET', 'NFLX', 'CRM', 'ORCL', 'UBER']
    seen: set[str] = set()
    out: list[str] = []
    for t in PRIORITY:
        if t not in seen:
            seen.add(t)
            out.append(t)

    # Breadth-list tickers next (most-likely to be drilled today)
    try:
        from api.services import breadth_monitor as _bm
        latest = _bm.get_latest()
        if latest:
            for k, v in latest.items():
                if not k.endswith('_list') or not isinstance(v, list):
                    continue
                for item in v:
                    if isinstance(item, dict):
                        sym = item.get('t')
                        if sym and sym.upper() not in seen:
                            seen.add(sym.upper())
                            out.append(sym.upper())
    except Exception:
        pass

    # Full $300M+ cap universe last
    try:
        cap_path = _os.path.join(
            _os.path.dirname(_os.path.dirname(__file__)),
            "data", "cap_universe.json",
        )
        if _os.path.exists(cap_path):
            with open(cap_path) as f:
                cap_tickers = _json.load(f)
            for t in cap_tickers:
                if t and t.upper() not in seen:
                    seen.add(t.upper())
                    out.append(t.upper())
    except Exception:
        pass

    return out


def _run_universe_warm(tickers: list[str], tf: str, bars_count: int) -> None:
    """Warm the disk cache for `tickers`. Runs in a daemon thread; updates
    _warm_state as it progresses so /api/admin/warm-universe-status can report.

    Already-cached tickers are skipped (no Massive call). Cold tickers are
    submitted to the bars-warm pool (4 workers) so live API requests aren't
    blocked. This typically completes in 1-3 hours for ~3,700 tickers.
    """
    pool = _bars_warm_pool             # ⭐ captured ONCE: a stop makes every later submit raise (see the run notes)
    run_id = _begin_warm_run(len(tickers), tf)

    futures = []
    for sym in tickers:
        # Quick path: skip if disk cache already has it.
        try:
            if disk_cache.get(sym, tf, bars_count) is not None:
                _warm_count(run_id, skipped=True)
                continue
        except Exception:
            pass

        def _task(s=sym):
            try:
                _get_bars_inner(s, tf, bars_count)
                return True
            except Exception:
                return False

        try:
            futures.append(pool.submit(_task))
        except RuntimeError:
            break  # the pool was stopped (process shutdown or the admin stop): this run is over

    _count_warm_results(run_id, futures)
    _end_warm_run(run_id)


def _check_admin_auth(request: Request) -> None:
    secret = _os.environ.get("PUSH_SECRET", "")
    if not secret:
        raise HTTPException(status_code=500, detail="PUSH_SECRET not configured")
    auth = request.headers.get("Authorization", "")
    if auth != f"Bearer {secret}":
        raise HTTPException(status_code=401, detail="Unauthorized")


def _run_universe_warm_multi_tf(tickers: list[str], tfs: list[str], bars_count: int) -> None:
    """Run _run_universe_warm sequentially across multiple TFs.

    TFs are processed in priority order (Daily first, then Weekly, then
    intraday) so the most-viewed TF is hot earliest. Aggregate progress is
    reported in _warm_state.
    """
    total_jobs = len(tickers) * len(tfs)
    pool = _bars_warm_pool             # ⭐ captured ONCE: a stop makes every later submit raise (see the run notes)
    run_id = _begin_warm_run(total_jobs, ",".join(tfs))

    for tf in tfs:
        futures = []
        stopped = False
        is_deep_tf = tf in ("D", "W", "M")
        for sym in tickers:
            # For D/W/M we always re-warm because users may have already
            # populated the cache with Massive-only data via a normal /api/bars
            # request. Skipping would leave us with shallow history forever.
            if not is_deep_tf:
                try:
                    if disk_cache.get(sym, tf, bars_count) is not None:
                        _warm_count(run_id, skipped=True)
                        continue
                except Exception:
                    pass

            def _task(s=sym, t=tf, deep=is_deep_tf):
                try:
                    if deep:
                        # Deep warm: Massive + yfinance merged for full history.
                        # MUST write to SQLite (the audit's source of truth and
                        # _get_bars_inner's Layer 2). Earlier revisions wrote
                        # only to disk_cache + memory; that left SQLite empty
                        # for any ticker that hadn't been organically browsed,
                        # so audits showed bars_compared:0 and SWR delta-fetches
                        # had no last_ts to delta from. Persist to SQLite first
                        # then write the disk + memory layers as serving caches.
                        if t == 'D':
                            data = _fetch_daily(s, bars_count, deep=True)
                        elif t == 'W':
                            data = _fetch_weekly(s, bars_count, deep=True)
                        elif t == 'M':
                            data = _fetch_monthly(s, bars_count, deep=True)
                        else:
                            data = []
                        if data:
                            ticker_up = s.upper()
                            try:
                                _sqlite.put_bars(ticker_up, t, data, date_tf=True)
                            except Exception as _e:
                                # Persistence is the load-bearing write; if it
                                # fails the warm hasn't actually happened. Mark
                                # this ticker as failed instead of pretending
                                # success on the back of the disk_cache write.
                                import logging as _log_w
                                _log_w.getLogger(__name__).error(
                                    f"[warm] sqlite put_bars failed {ticker_up} tf={t}: "
                                    f"{type(_e).__name__}: {_e}"
                                )
                                return False
                            payload = {"ticker": ticker_up, "tf": t, "bars": data}
                            try:
                                disk_cache.put(ticker_up, t, bars_count, payload)
                                cache.set(f"bars_{ticker_up}_{t}_{bars_count}", payload, ttl=_CACHE_TTL.get(t, 300))
                            except Exception:
                                pass
                            return True
                        return False
                    # Intraday: standard cache fill via _get_bars_inner
                    _get_bars_inner(s, t, bars_count)
                    return True
                except Exception:
                    return False

            try:
                futures.append(pool.submit(_task))
            except RuntimeError:
                stopped = True
                break

        _count_warm_results(run_id, futures)
        if stopped:
            break                      # ⭐ the WHOLE run ends, not only this timeframe

    _end_warm_run(run_id)


# Default warm set: Daily first (dominant scan TF), then Weekly/Monthly for
# context, then intraday in descending order. Caller can override with ?tfs=.
_DEFAULT_WARM_TFS = ["D", "W", "M", "60", "30", "15", "5", "1"]


def serve_warm_from_cache(ticker: str, tf: str, bars: int):
    """A `warm=1` prefetch served from the CHEAP tiers ONLY (mem → SQLite), never the
    provider. Returns a JSONResponse on a cache hit, or None when nothing usable is
    cached (the caller then sheds a 503).

    ⭐ WHY (market-open HAR, 2026-09-01). The warm-serve semaphore sheds ALL warm
    prefetches under load. But a warm that's already in bars.db costs the pool almost
    nothing to serve, and shedding it defeats list pre-warming at the single MOST
    IMPORTANT moment — the open — when the pool is busiest AND the bars are already
    warm (the instant-symbol universe). So serve a cache hit even when every warm slot
    is full; reserve the shed for a warm that would need an expensive cold provider
    fetch. Freshness is the VISIBLE chart's own (non-warm) fetch's job — this only
    seeds the browser's cache so the click paints instantly, then refreshes.

    Never touches provider/index/breadth/delisted paths — pure cheap probe. Never
    raises (returns None on any error → the caller sheds cleanly).
    """
    try:
        ticker_up = ticker.upper()
        cache_key = f"bars_{ticker_up}_{tf}_{bars}"
        cached = cache.get(cache_key)
        if cached is not None:
            _mark_serve("warm-mem")
            return JSONResponse(
                content=cached,
                headers={"Cache-Control": f"public, max-age={_CACHE_TTL.get(tf, 300)}"},
            )
        last_ts = _sqlite.get_last_ts(ticker_up, tf)
        if last_ts is None:
            return None
        stored_rows, _stored_n = read_newest(ticker_up, tf, bars, with_raw=True)
        # Require a COMPLETE-enough set (mirror the serve path's guard) so a warm never
        # seeds the browser a truncated series that the chart would then have to refill.
        # Depth is the store's (`stored_n`): a cut is not missing depth (`read_newest`).
        if not stored_rows or not (
            _stored_n >= bars * 0.9 or _history_complete(ticker_up, tf, bars)
        ):
            return None
        payload = {"ticker": ticker_up, "tf": tf, "bars": _fmt_sqlite_bars(stored_rows, tf, ticker_up)}
        # ⛔⛔ CACHE MAY PROVIDE HISTORY; IT MAY NOT CREATE CURRENTNESS (2026-09-28).
        # `cache_key` is the SAME Layer-1 entry the member's own chart request reads.
        # Writing unchecked rows into it here meant a warm prefetch of a stale tail
        # answered the next interactive request from memory — skipping the repair for
        # the whole TTL (900 s on W). Only a store the serve path itself would call
        # fresh may be published there; otherwise the warm is served, not cached.
        if not _needs_fresh(last_ts, tf):
            cache.set(cache_key, payload, ttl=_CACHE_TTL.get(tf, 300))
        _mark_serve("warm-sqlite")
        return JSONResponse(
            content=payload,
            headers={"Cache-Control": f"public, max-age={_CACHE_TTL.get(tf, 300)}"},
        )
    except Exception:
        return None


def _own_depth_fetch(ticker_up: str, tf: str, bars: int) -> None:
    """THIS request started (or joined) a provider fetch of the very depth it asked for, in this process: its own deep
    fill would ask the provider for the same rows and write them a second time (`_get_bars_inner`). Until that fetch
    lands, the deep fill of the tier is held (`_OWN_FETCH_DEEPFILL_HOLD_S`; never shortening a marker already set)."""
    _req_ctx.own_depth_fetch = True
    try:
        if str(tf) in _INTRADAY_TFS_SET:
            marker = _deepfill_marker(ticker_up, tf, bars)
            if cache.get(marker) is None:
                cache.set(marker, 1, ttl=_OWN_FETCH_DEEPFILL_HOLD_S)
    except Exception:                      # noqa: BLE001 - no hold: a re-poll may kick the deep fill, as before
        pass


#: the kick's failures are logged once per process (`_get_bars_inner`): every intraday read passes there
_deepfill_kick_fault_logged = False


def _get_bars_inner(ticker: str, tf: str, bars: int):
    """`_get_bars_body`, then the view's deep gap-fill (`_maybe_kick_deepfill`), kicked AFTER the answer and only when
    the answer did not already start a provider fetch of the same depth (`_own_depth_fetch`).

    ⚰️ WHY (2026-12-22, bars-api production, OFFHRS1222 cold-ticker run 05:57-06:16Z): the deep fill was kicked FIRST
    on every intraday read, so on a cold or short (partial) series it fetched the viewed depth from the provider at the
    same moment as the read's own depth fetch (the cold job `_kick_cold_fetch`, the stale-while-revalidate full fetch of
    a partial key, the deep pan job `_kick_deep_depth`: all `_fetch_intraday(ticker, tf, bars)` of the SAME depth), and
    wrote its "missing" rows while that fetch wrote the same rows. 154 deep fills wrote 71,019 rows in 19 minutes
    (69 fills, 4,180 rows in the 19 quiet minutes before); 63,932 of those rows (90%) went into a series another writer
    re-wrote in the same 20 s (`[bars-history-bump]` from `_put_bars_bounded_now`, e.g. VKI 60m: a 3,017 ms write-lock
    hold and a 7,780-row fill 2 s apart). Every such write sits on the one store write lock the member's own tail
    repair waits on: in that window `_heal_intraday_tail` waited 1.4-3.4 s and 58 first answers expired the 2.0 s
    budget (`sd-deadline` / `delta-deadline`), the cold-ticker hangs of the goal scorecard.
    ⭐ NOW: the deep fill is kicked as before on every read that reaches it, except one whose own answer started that
    depth fetch here; that fetch already persists the depth, proves its span and busts the key's cached sizes
    (`_bust_series_cache`). It is kicked after the answer is built, so it never races the read's own fetch. A read whose
    depth fetch could not start (no slot) still kicks it. Rails: tests/test_bars_deepfill_not_twice.py."""
    outer = (getattr(_req_ctx, "deepfill_ask", None), getattr(_req_ctx, "own_depth_fetch", False))
    _req_ctx.deepfill_ask, _req_ctx.own_depth_fetch = None, False
    try:
        return _get_bars_body(ticker, tf, bars)
    finally:
        ask, own = getattr(_req_ctx, "deepfill_ask", None), getattr(_req_ctx, "own_depth_fetch", False)
        _req_ctx.deepfill_ask, _req_ctx.own_depth_fetch = outer
        if ask is not None and not own:
            try:
                _maybe_kick_deepfill(*ask)
            except Exception as _kick_e:   # noqa: BLE001 - a best-effort background kick never fails an answer
                global _deepfill_kick_fault_logged
                if not _deepfill_kick_fault_logged:
                    _deepfill_kick_fault_logged = True
                    import logging as _log_kick
                    _log_kick.getLogger(__name__).warning(
                        "[deepfill] kick failed %s tf=%s (logged once per process): %s: %s",
                        ask[0], ask[1], type(_kick_e).__name__, _kick_e)


def _get_bars_body(ticker: str, tf: str, bars: int):  # noqa: C901
    _mark_serve("miss")  # default; each serve path below overwrites it
    _time_reset()        # behavior-neutral phase timing (Server-Timing sub-metrics)
    ticker_up = ticker.upper()
    # Market indices (^IXIC etc.) live only in yfinance — short-circuit the
    # whole Massive/SQLite path. Used by the Model Book index-comparison pane.
    if _is_yf_only_symbol(ticker_up):
        _mark_serve("yf-only")
        return _yf_only_bars_response(ticker_up, tf, bars)
    _record_intraday_request(ticker_up, tf)
    # On-demand deep gap-fill of the viewed range (background, throttled, bounded;
    # fills interior holes at ANY history depth the user pans to). Never blocks.
    # Kicked by `_get_bars_inner` once this answer is built, unless it started that depth's fetch itself.
    _req_ctx.deepfill_ask = (ticker_up, tf, bars)
    cache_key = f"bars_{ticker_up}_{tf}_{bars}"
    date_tf   = tf in ("D", "W", "M")

    # ⭐ (2026-12-30) A TAIL THIS READ DERIVES ITSELF COMES BEFORE THE MEMORY CACHE (`_live_derive_on_read`). An answer with
    # rows the store does not hold yet is neither taken from that cache (a copy older than what another request was
    # just given) nor put there (the next reader's is corrected back to the store: `bar_contract._reconcile_tail`).
    _own_first = _sqlite.own_tails_open()
    if _own_first:
        _time_ck("pre_sqlite")
        _own_tail = _live_derive_on_read(ticker_up, tf)
        _time_ck("live_drv")
    else:
        _own_tail = False

    # ── Layer 1: In-memory TTL cache (<1 ms) ─────────────────────────────────
    # ⭐ Every memory-cache write and max-age of this function is cut at the next bucket boundary of `tf`
    # (`_bucket_capped_ttl`): a cached intraday answer never outlives the bucket it was built in.
    _cset = lambda k, v, ttl: _own_tail or cache.set(k, v, ttl=_bucket_capped_ttl(tf, ttl))  # noqa: E731
    _mage = lambda ttl: _bucket_capped_max_age(tf, ttl)  # noqa: E731
    cached = None if _own_tail else cache.get(cache_key)
    if cached is not None:
        _mark_serve("mem")
        return JSONResponse(
            content=cached,
            headers={"Cache-Control": f"public, max-age={_mage(_CACHE_TTL.get(tf, 300))}"},
        )

    # ── Layer 2: SQLite persistent store (<5 ms) ──────────────────────────────
    if not _own_first:
        _time_ck("pre_sqlite")
        _live_derive_on_read(ticker_up, tf)   # 15m/30m/60m from the live 5m (no-op without it)
        _time_ck("live_drv")
    last_ts     = _sqlite.get_last_ts(ticker_up, tf)
    _time_ck("last_ts")
    # ⛔ Never an older island spliced in and counted as depth (see `_contiguous_tail`).
    stored_rows, _stored_n = (read_newest(ticker_up, tf, bars, with_raw=True)
                              if last_ts is not None else ([], 0))
    _time_ck("get_bars")
    # 60m grid migration, serve-time half (the bounded boot sweep is the other):
    # rows in the pre-2026-11-10 clock-hour layout are never served. The ticker's
    # 60m is REBUILT locally from its stored 15m/30m (no provider call) and re-read;
    # depth the finer stores lack is refilled by the normal partial-depth path.
    if tf == "60" and stored_rows and any(_sqlite.is_old_grid_60m_ts(r[0]) for r in stored_rows):
        try:
            rebuild_sixty_min_grid(ticker_up)
            last_ts = _sqlite.get_last_ts(ticker_up, tf)
            stored_rows, _stored_n = (read_newest(ticker_up, tf, bars, with_raw=True)
                                      if last_ts is not None else ([], 0))
        except Exception:  # noqa: BLE001 — never serve the old grid: go cold instead
            last_ts, stored_rows, _stored_n = None, [], 0

    # W/M on a live daily (`_wm_overlay`): the answer carries the periods the stored daily derives, whatever happens to
    # their write (background, deduped, never awaited); `wm_drv` on Server-Timing is the derive's cost.
    _wm_live = False
    _wm_cold = False
    _wm_short = None
    if tf in ("W", "M") and stored_rows:
        _d_last_wm = _sqlite.get_last_ts(ticker_up, "D")
        _ov = _wm_overlay(ticker_up, tf, stored_rows, bars, _d_last_wm)
        if _ov is not None:
            stored_rows, last_ts, _wm_live = _ov[0], _ov[1], True
        else:
            stored_rows = _wm_completed_only(ticker_up, tf, stored_rows, _d_last_wm) or stored_rows
            _wm_cold = _wm_cold_behind(ticker_up, tf, stored_rows[-1], _d_last_wm)
        # ONE AUTHORITY FOR A COMPLETED W / M PERIOD (api/services/wm_source.py, BARS_WM_SOURCE): the default `stored`
        # returns the rows untouched; `dry` counts off the serving path; `d` serves the daily's resample where it wins.
        try:
            from api.services import wm_source as _wm_src
            stored_rows = _wm_src.on_read(ticker_up, tf, stored_rows, _d_last_wm) or stored_rows
        except Exception:                  # noqa: BLE001 - the read serves the store as it is
            pass
        # a period that has ended is never answered short of days the daily holds: the provider first (`_wm_short_since`)
        _wm_short = _wm_short_since(ticker_up, tf, stored_rows, _d_last_wm)
        if _wm_short is not None:
            _wm_live, _wm_cold = False, True
        _time_ck("wm_drv")

    # SQLite has fresh data AND enough rows for this request count.
    # The "len(stored_rows) >= bars * 0.9" check catches the case where SQLite
    # was previously populated with fewer bars than the user is now asking for
    # (e.g., a small bars=10 admin call populated SQLite with 10 rows, then a
    # chart asks for bars=300 — without this check the endpoint would happily
    # serve 10 rows because they're "fresh", leaving a huge gap on the chart).
    # Fall through to the stale-while-revalidate path when we have data but
    # less than requested — bg fetch will populate the missing depth.
    try:
        from api.services import bars_live_store as _bls
        _live = _bls.covered(ticker_up, tf)
    except Exception:
        _bls, _live = None, False
    # A 15m/30m/60m rebuilt from the live 5m changes every few seconds too: cache it as
    # briefly as a covered series (never pinned for the normal intraday TTL).
    _live_ttl = (_live or (_bls is not None and _live_derived_proof(ticker_up, tf) is not None)
                 # ⛔ (review of #3001, LOW) only a LIVE daily moves: W/M derived from a stored daily off-hours (a
                 # weekend) keep the normal TTL, or 500 members re-derive unchanging data every 10 s
                 or (tf in ("W", "M") and _bls is not None and _bls.covered(ticker_up, "D")))
    _time_ck("live_cov")
    _fresh_needed = False if _wm_live else (
        (_wm_short is not None or _needs_fresh(last_ts, tf, ticker_up)) if stored_rows else True)
    # The store's depth for this ask: the rows it HELD, before an unproven gap cut them (a
    # cut is never missing depth, `read_newest`), or the W/M overlay's derived rows.
    _depth_n = max(len(stored_rows), _stored_n)
    if stored_rows and not _fresh_needed and (
        _depth_n >= bars * 0.9 or _history_complete(ticker_up, tf, bars)
        or (_live and bars <= _bls.LIVE_HISTORY_MAX_BARS and _bls.history_complete(ticker_up, tf))
    ):
        # SQLite has enough fresh data (or holds the full available history,
        # which is < bars for stocks shorter-lived than the request) — serve
        # immediately, no API call.
        _mark_serve("sqlite")
        _time_ck("fresh_ck")
        payload = {"ticker": ticker_up, "tf": tf, "bars": _fmt_sqlite_bars(stored_rows, tf, ticker_up)}
        _time_ck("fmt")
        # A live-fed series changes every few seconds: never pin it in memory for the
        # normal 300 s daily TTL, or the developing candle would freeze for minutes.
        _ttl = _bls.covered_cache_ttl(tf, _CACHE_TTL.get(tf, 300)) if _live_ttl else _CACHE_TTL.get(tf, 300)
        _cset(cache_key, payload, _ttl)
        return JSONResponse(
            content=payload,
            headers={"Cache-Control": f"public, max-age={_mage(_ttl)}"},
        )
    # ⛔ A tail of this read's own serves a plain store read (above), or a follower's short one (below, where the leader is
    # asked to fetch the depth). Everything else below starts jobs that write from the newest candle on, waits for them
    # and fills the memory cache: all of that is about the STORED series, so such a read goes the store's way from the start.
    if _own_tail and (_fresh_needed or not _roles.is_follower()):
        _sqlite.no_own_tails()
        return _get_bars_body(ticker, tf, bars)

    # Cold-stale intraday (missing >=1 whole session) must NOT be served
    # stale-while-revalidate — charts fetch once per mount, so they'd pin
    # the frozen first paint and never pick up the bg heal (the May-8
    # universe-freeze bug). Fall through to Layer 4's synchronous,
    # de-duplicated delta fetch so the FIRST paint is already correct.
    # Same-session staleness still uses fast SWR below (serve instantly,
    # top up the developing bar in the background).
    # Cold-stale DAILY (missing >=1 completed session) gets the same
    # synchronous-first-paint treatment as cold-stale intraday — see
    # `_is_cold_stale_daily`. Without this, a daily cache stuck on the prior
    # session is served stale-while-revalidate and the live overlay fuses
    # today's price onto the frozen bar ("daily not recognizing today",
    # 2026-06-15). Same-session evolving dailies (last_ts == today) are NOT
    # cold-stale, so they keep the fast SWR developing-bar top-up.
    if (
        stored_rows and last_ts
        and (not _is_cold_stale_intraday(tf, last_ts) or _intraday_deblockable(tf, last_ts))
        and (not _is_cold_stale_daily(tf, last_ts) or _daily_deblockable(tf, last_ts))
        and not _is_cold_stale_weekly(tf, last_ts)
        and not _wm_cold
    ):
        # Partial cache: SQLite has SOME rows but fewer than the chart asked
        # for. The block above ("len(stored_rows) >= bars * 0.9") falls
        # through here on purpose so the bg path can populate the missing
        # historical depth — but a delta-only refresh fetches AFTER last_ts,
        # which is "today," so it returns nothing and the chart is stuck at
        # the truncated row count forever. Promote partial-cache bg fetches
        # to a full fetch so put_bars (INSERT OR REPLACE) actually fills the
        # gap. Symptom this fixes: warm-universe completed but NVDA/AAPL
        # only had 6 of 200 bars cached and never recovered.
        # ...unless we've already pulled the full available history (the deep
        # backfill of a stock with fewer bars than requested) — then it's NOT
        # partial; only a delta is needed. Without this guard such a chart would
        # re-run the full yfinance/Massive pull on every poll forever.
        is_partial = (_depth_n < bars * 0.9 and not _history_complete(ticker_up, tf, bars)
                      and not _whole_from_listing(ticker_up, tf))

        # Deep INTRADAY pan-backfill (bars >= _DEEP_REQUEST_THRESHOLD on an intraday TF, more than the store holds).
        # ⭐⭐ THE DEPTH IS FETCHED IN THE BACKGROUND AND NEVER AWAITED (2026-12-14). This branch used to hold the
        # request up to _DEEP_DEADLINE_SECONDS (6 s) for the provider: bars-api production 2026-12-14, pre-market, 18-27
        # `deep-deadline` answers took 2.3-5.0 s. It now answers from the store at once, stating what it holds: while
        # the depth job runs (or found no slot: still owed) the answer is flagged `filling` with Retry-After 3 and is
        # never memory-cached, so the client asks again (barStore network `_armFillRetry`, bounded rounds), never
        # commits the short copy as whole (`held_from` is not taken from a filling answer; `series_from` is stamped
        # only once `_history_complete` holds, which a partial read never does), and the edge never keeps it (a
        # Retry-After answer is not cacheable, tail.js). The job persists the depth and marks the history complete,
        # so the re-ask is the ordinary store answer. One job per (ticker, tf, depth tier) at a time
        # (`_kick_deep_depth`), so a member's re-asks never start a second fetch.
        # ⭐⭐ TAIL FIRST STAYS (2026-11-10: UPST 60m bars=2000 served a tail 4 h behind while bars=600 of the same key
        # was current): a stale tail is still repaired, bounded by its own short ceiling, before the answer.
        # D/W/M deliberately KEEP the background path — their 2.5s dwell-warm
        # fires on every chart open and must never block a request thread.
        if is_partial and _is_deep_request(bars) and tf in ("1", "5", "15", "30", "60"):
            with _inflight_lock:
                if cache_key in _inflight:
                    deep_waiter, i_fetch_deep = _inflight[cache_key], False
                else:
                    deep_waiter = _threading.Event()
                    _inflight[cache_key] = deep_waiter
                    i_fetch_deep = True
            if i_fetch_deep:
                try:
                    _tail_ev = (_start_bounded_delta(ticker_up, tf, last_ts, False)
                                if _fresh_needed else None)
                    _deep_ev = _kick_deep_depth(ticker_up, tf, bars)
                    if _deep_ev is not None and deep_job_depth(ticker_up, tf, bars) >= int(bars):
                        _own_depth_fetch(ticker_up, tf, bars)   # the deep job fetches this depth (a shallower one does not)
                    _deep_tail_ok = (not _fresh_needed) or (
                        _tail_ev is not None
                        and _tail_ev.wait(timeout=_bounded_wait(_REQUEST_DEADLINE_SECONDS)))
                    if not _deep_tail_ok:
                        _mark_serve("delta-deadline")
                    _filling = _deep_ev is None or not _deep_ev.is_set()
                    fresh_rows = (read_newest(ticker_up, tf, bars)
                                  if (_fresh_needed or not _filling) else None)
                    payload = {
                        "ticker": ticker_up, "tf": tf,
                        "bars": _fmt_sqlite_bars(fresh_rows or stored_rows, tf, ticker_up),
                    }
                    if _filling:
                        return _deep_filling_response(payload)
                    if payload["bars"]:
                        # A shed tail must not pin the answer for a full TTL — same rule as the
                        # same-session branch below.
                        _cset(cache_key, payload, _CACHE_TTL.get(tf, 300) if _deep_tail_ok else 5)
                    return JSONResponse(
                        content=payload,
                        headers={"Cache-Control": f"public, max-age={_mage(5)}"},
                    )
                except Exception as _deep_e:
                    import logging as _log_deep
                    _log_deep.getLogger(__name__).error(
                        f"[bars] deep intraday serve failed {ticker_up} tf={tf}: "
                        f"{type(_deep_e).__name__}: {_deep_e}"
                    )
                    # Fall through to the stale-serve below — same UX as before.
                finally:
                    with _inflight_lock:
                        _inflight.pop(cache_key, None)
                    deep_waiter.set()
            else:
                # Another request of this key is repairing its tail right now: never wait for it (it was up to 6.5 s).
                # The stored rows, flagged `filling` (the depth job is the same one, `_kick_deep_depth`): the re-ask
                # reads the repaired tail and whatever depth has landed.
                if (_kick_deep_depth(ticker_up, tf, bars) is not None
                        and deep_job_depth(ticker_up, tf, bars) >= int(bars)):
                    _own_depth_fetch(ticker_up, tf, bars)
                return _deep_filling_response(
                    {"ticker": ticker_up, "tf": tf, "bars": _fmt_sqlite_bars(stored_rows, tf, ticker_up)})

        # SAME-SESSION STALE intraday on the FIRST PAINT (no `since`): serve it
        # SYNCHRONOUSLY, not stale-while-revalidate. `_is_cold_stale_intraday` only
        # catches SESSION-scale staleness, so a cache that's a few bars behind "now"
        # (e.g. prewarmed 15 min ago) fell through to the async bg heal below — the
        # missing recent bars then showed as a blank GAP behind the live developing
        # candle until the next 30s poll ("first flip to intraday is missing candles").
        # The browser's `since=` delta path already fetches synchronously; give the
        # first paint the same. Only first paints reach this function (repeat polls
        # carry `since`), so this adds NO latency to steady-state polling. Bounded: a
        # small trailing delta, _inflight-deduped, intraday only, and only when the
        # cache has enough rows (partial/deep depth is handled by the branches above).
        # PHASE 1 (BARS_INTRADAY_ASYNC_HEAL): when the tail is a DEBLOCKABLE cold-stale
        # (carries the last closed session, missing only today's forming bars), skip
        # this synchronous delta and let the stale-serve + bg heal below run — the
        # client paints the prior-session tail instantly and `since=` fills today, so
        # blocking the first paint on a provider call buys nothing.
        # ⭐⭐ PARTIAL DEPTH NO LONGER SKIPS THE TAIL (2026-11-10). This branch used to
        # require `not is_partial`, so a key whose stored depth was short of the ask
        # (the per-process `histfull_` marker is lost on every restart, so this is
        # common) fell straight to stale-while-revalidate with a FULL-depth bg fetch —
        # measured 2026-11-10 RTH: ONON 15m first answer 4 h stale (`stale-swr`). Now
        # the tail is repaired synchronously (tail-only, bounded) for partial keys
        # too, and the partial key then falls through to the SWR block below, which
        # serves the repaired rows and still kicks the bg depth fetch.
        _sd_partial = is_partial
        _sd_ran_partial = False
        if (
            tf in ("1", "5", "15", "30", "60")
            and (not is_partial or _fresh_needed)
            and not _intraday_deblockable(tf, last_ts)
        ):
            with _inflight_lock:
                if cache_key in _inflight:
                    _sd_wait, _sd_do = _inflight[cache_key], False
                else:
                    _sd_wait = _threading.Event()
                    _inflight[cache_key] = _sd_wait
                    _sd_do = True
            if _sd_do:
                try:
                    # ⛔ BOUNDED (2026-09-28). This was a bare `_delta_intraday` + `put_bars`
                    # on the request thread — the last unbounded one. Under a held SQLite
                    # write lock the put waited out its 30 s busy_timeout, the edge aborted
                    # at 8 s and fell back to the WEB pod (a different store). Same ceiling
                    # and same capacity pools as Layer 4: a shed repair serves the store now
                    # and the response is marked unverified by the router.
                    _sd_done = _bounded_delta(ticker_up, tf, last_ts, False)
                    if not _sd_done:
                        _mark_serve("sd-deadline")
                    _sd_rows = read_newest(ticker_up, tf, bars) if _sd_done else stored_rows
                    if _sd_partial:
                        # Depth is still short: hand the (now tail-repaired) rows to the
                        # stale-while-revalidate block below, which serves them and kicks
                        # the bg depth fetch. `finally` frees the inflight key first.
                        stored_rows = _sd_rows or stored_rows
                        _sd_ran_partial = True
                        if _sd_done:
                            _mark_serve("sd-partial")
                    else:
                        payload = {
                            "ticker": ticker_up, "tf": tf,
                            "bars": _fmt_sqlite_bars(_sd_rows or stored_rows, tf, ticker_up),
                        }
                        if payload["bars"]:
                            # A shed repair must not pin the unrepaired rows for a full TTL.
                            _cset(cache_key, payload,
                                  _CACHE_TTL.get(tf, 300) if _sd_done else 5)
                        return JSONResponse(
                            content=payload,
                            headers={"Cache-Control": f"public, max-age={_mage(5)}"},
                        )
                except Exception as _sd_e:
                    import logging as _log_sd
                    _log_sd.getLogger(__name__).error(
                        f"[bars] sync intraday delta failed {ticker_up} tf={tf}: "
                        f"{type(_sd_e).__name__}: {_sd_e}"
                    )
                    # Fall through to the stale-serve below — same UX as before.
                finally:
                    with _inflight_lock:
                        _inflight.pop(cache_key, None)
                    _sd_wait.set()
            else:
                # ⛔ Was 8 s — AT the edge abort. The fetcher's own ceiling (+0.5 s so
                # the waiter loses the race), capped by the request budget.
                _sd_wait.wait(timeout=_bounded_wait(_REQUEST_DEADLINE_SECONDS + 0.5))
                hit = cache.get(cache_key)
                if hit is not None:
                    return JSONResponse(
                        content=hit,
                        headers={"Cache-Control": f"public, max-age={_mage(5)}"},
                    )

        # Stale-while-revalidate: SQLite has data but it needs updating.
        # Serve the stale data immediately (no spinner) and refresh in the background.
        # The browser's SWR will revalidate after a short TTL and pick up fresh data.
        stale_payload = {"ticker": ticker_up, "tf": tf, "bars": _fmt_sqlite_bars(stored_rows, tf, ticker_up)}
        _cset(cache_key, stale_payload, 12)  # short TTL so next poll gets fresh

        with _inflight_lock:
            # Only spawn a bg refresh if this key isn't already in flight AND we
            # have a free bars-bg slot. When the semaphore is full we skip the
            # spawn entirely — the stale payload is still served below and SWR
            # retries shortly, so freshness lags at most one poll instead of
            # the pod melting down under an unbounded thread pile-up.
            if _roles.defer_to_leader("swr-delta", cache_key):
                pass                       # a follower: the stale payload answers, the leader refreshes
            elif cache_key not in _inflight and _bg_delta_sem.acquire(blocking=False):
                _bg_ev = _threading.Event()
                _inflight[cache_key] = _bg_ev

                def _bg_delta(
                    _key=cache_key, _sym=ticker_up, _tf=tf, _bars=bars,
                    _last_ts=last_ts, _stored=stored_rows, _ev=_bg_ev, _dtf=date_tf,
                    _partial=is_partial,
                ):
                    try:
                        if _partial:
                            # Full fetch — cache is missing historical depth.
                            # put_bars uses INSERT OR REPLACE so this merges
                            # with any existing rows instead of duplicating.
                            # A deep backfill (bars above the first-paint window)
                            # pulls the yfinance pre-2003 IPO tail for D/W/M.
                            _deep = _is_deep_request(_bars)
                            _fetch_t0 = _time.time()      # this fetch's check instant
                            if _tf in ("1", "5", "15", "30", "60"):
                                new = _fetch_intraday(_sym, _tf, _bars)
                            elif _tf == "W":
                                new = _fetch_weekly(_sym, _bars, deep=_deep)
                            elif _tf == "M":
                                new = _fetch_monthly(_sym, _bars, deep=_deep)
                            else:
                                new = _fetch_daily(_sym, _bars, deep=_deep)
                            # Mirror cold-fetch guard: don't persist stale
                            # intraday fallback (yfinance returning hours-old
                            # data) since it'd be served as fresh next time.
                            if new and (_dtf or not _stale_fetch(new)):
                                if _dtf:
                                    _put_bars_bounded(_sym, _tf, new, date_tf=_dtf)   # sliced in market hours
                                else:
                                    with _provider_write(_fetch_t0):
                                        _put_fetched_intraday(_sym, _tf, new)   # fallback = add-only
                                    _record_full_cover(_sym, _tf, new, _fetch_t0)
                                    _stands_for_deepfill(_sym, _tf, _bars, new)   # it did the view's deep fill
                                # Mark full history loaded so a request larger
                                # than the stock's lifetime doesn't re-fetch every
                                # poll (the len>=bars*0.9 gate would never pass).
                                if _deep:
                                    _mark_history_complete(_sym, _tf, _bars)
                        else:
                            if _tf == "D":
                                new = _delta_daily(_sym, _last_ts)
                            elif _tf == "W":
                                new = _delta_weekly(_sym, _last_ts)
                            elif _tf == "M":
                                new = _delta_monthly(_sym, _last_ts)
                            else:
                                # Persists + records provider verification.
                                new = _heal_intraday_tail(_sym, _tf, _last_ts)
                            if new and _dtf:
                                _sqlite.put_bars(_sym, _tf, new, date_tf=_dtf)
                        # Re-read only when the delta actually advanced the store. When
                        # `new` is empty the SQLite rows are unchanged, so reuse the rows
                        # the serve already read — this skips a redundant multi-thousand-row
                        # get_bars().fetchall() (SQLite-C holds the GIL) on every idle poll,
                        # which is the dominant bg-delta contention under a warm flood.
                        fresh_rows = read_newest(_sym, _tf, _bars) if new else _stored
                        fresh_payload = {
                            "ticker": _sym, "tf": _tf,
                            "bars": _fmt_sqlite_bars(fresh_rows or _stored, _tf, _sym),
                        }
                        # Only cache with the full TF TTL when the bg fetch
                        # actually advanced the data. When `new` is empty, the
                        # delta-fetch either silently failed (httpx pool
                        # exhaustion, network blip, Polygon hiccup) or returned
                        # no new bars. Caching the unchanged stale payload
                        # with a 5-minute TTL traps the chart in stale state
                        # for that whole window — every subsequent request
                        # within 5min hits Layer 1 cache and skips the SWR
                        # path that would otherwise retry the bg fetch.
                        # Use a short retry TTL so we re-attempt soon.
                        if new:
                            _cset(_key, fresh_payload, _CACHE_TTL.get(_tf, 300))
                        else:
                            _cset(_key, fresh_payload, 15)
                    except Exception as _bg_e:
                        import logging as _log_bg
                        _log_bg.getLogger(__name__).error(
                            f"[bars] bg_delta {_sym} tf={_tf} partial={_partial}: "
                            f"{type(_bg_e).__name__}: {_bg_e}"
                        )
                    finally:
                        with _inflight_lock:
                            _inflight.pop(_key, None)
                        _ev.set()
                        _bg_delta_sem.release()  # free the bars-bg slot

                try:
                    _threading.Thread(
                        target=_cpu_pin.bg(_bg_delta), daemon=True,
                        name=f"bars-bg-{ticker_up}-{tf}{'-partial' if is_partial else ''}",
                    ).start()
                    if is_partial:
                        _own_depth_fetch(ticker_up, tf, bars)   # the full fetch of `bars` above: the deep fill's very ask
                except Exception:
                    # Thread couldn't start (e.g. process at its thread ceiling).
                    # Undo the slot + inflight reservation so we don't leak them;
                    # the stale payload is still served below.
                    _bg_delta_sem.release()
                    _inflight.pop(cache_key, None)

        if not _sd_ran_partial:           # keep `sd-partial` / `sd-deadline` visible
            _mark_serve("stale-swr")
        _time_ck("stale_return")
        return JSONResponse(
            content=stale_payload,
            headers={"Cache-Control": f"public, max-age={_mage(5)}"},
        )

    # ── Layer 3: Legacy disk cache fallback (transition period) ──────────────
    # Serves existing warm disk-cache entries during the SQLite cold-start.
    # Once SQLite is populated for a ticker, this branch is never reached.
    if not stored_rows:
        disk_cached = disk_cache.get(ticker_up, tf, bars)
        if disk_cached and disk_cached.get("bars"):
            payload = disk_cached
            _cset(cache_key, payload, _CACHE_TTL.get(tf, 300))
            return JSONResponse(
                content=payload,
                headers={"Cache-Control": f"public, max-age={_mage(_CACHE_TTL.get(tf, 300))}"},
            )

    # ── Layer 4: API fetch (delta or full) — with deduplication ──────────────
    # Prevent a stampede: only one thread fetches per cache_key; the rest wait.
    with _inflight_lock:
        if cache_key in _inflight:
            waiter_ev  = _inflight[cache_key]
            i_am_fetcher = False
        else:
            waiter_ev  = _threading.Event()
            _inflight[cache_key] = waiter_ev
            i_am_fetcher = True

    if not i_am_fetcher:
        # ⛔ Bounded by the SAME budget as the fetcher (`_bounded_delta`). This was
        # 12 s, which outlived the fetcher's own ceiling and re-introduced exactly
        # the long request hold that ceiling exists to remove — a second viewer of a
        # cold symbol would wait 12 s to be handed the same stale rows the fetcher
        # already served. +0.5 s so the waiter loses the race, never the fetcher.
        _mark_serve("inflight-wait")
        waiter_ev.wait(timeout=_bounded_wait(
            (_DATE_DELTA_DEADLINE_SECONDS if date_tf else _REQUEST_DEADLINE_SECONDS) + 0.5))
        hit = cache.get(cache_key)
        if hit is not None:
            return JSONResponse(
                content=hit,
                headers={"Cache-Control": f"public, max-age={_mage(_CACHE_TTL.get(tf, 300))}"},
            )
        # Fetcher may have failed — return stale SQLite data or empty
        stale = _fmt_sqlite_bars(stored_rows, tf, ticker_up) if stored_rows else []
        return JSONResponse(
            content={"ticker": ticker_up, "tf": tf, "bars": stale},
            headers={"Cache-Control": f"public, max-age={_mage(5)}"},
        )

    # We are the designated fetcher for this key.
    _mark_serve("fetch")
    import logging as _log
    _logger = _log.getLogger(__name__)
    result_bars: list[dict] = []
    ttl = _CACHE_TTL.get(tf, 300)
    # Pre-initialise payload so finally block always has something to cache
    payload: dict = {"ticker": ticker_up, "tf": tf, "bars": []}
    _cold_shed = False   # set True when a truly-cold fetch is shed for pool protection
    _delta_shed = False  # set True when the request-path delta outlived its ceiling

    try:
        if stored_rows and last_ts:
            # ── Delta fetch: only new bars since last stored ts ──────────────
            # ⛔ BOUNDED. This call USED to be a bare `_delta_intraday(...)` on the
            # request thread, and that is the measured 16-second path (see
            # `_bounded_delta`): this branch is reached exactly when the tail is
            # cold-stale and not deblockable, which is the common case for any
            # symbol outside the prewarm tier. The delta still runs — and still
            # persists — but the REQUEST stops waiting at the deadline and answers
            # from the local store, so the edge can never reach its 8 s abort.
            try:
                # ⛔⛔ INTRADAY ONLY. D/W/M keep the ORIGINAL blocking delta, on purpose:
                # the 16-second class was measured on 5m and 1m, daily was already
                # instant (edge-cached history + `_augment_daily_with_today` +
                # BARS_DAILY_ASYNC_HEAL), and — decisively — the client's bounded
                # catch-up poll that makes a shed payload safe is intraday-only
                # (`refreshInterval` is 300 s on D/W/M). Shedding a daily here would
                # trade a correct-but-slow first paint for a stale one held for five
                # minutes. That is a daily regression, which this project may not make.
                if date_tf:
                    # Still correct-first (waits for the delta), now with a ceiling.
                    _completed = _bounded_date_delta(ticker_up, tf, _wm_short or last_ts)
                else:
                    _completed = _bounded_delta(ticker_up, tf, last_ts, date_tf)
                if _completed:
                    # Read fresh rows from SQLite (includes the new bars)
                    fresh_rows = read_newest(ticker_up, tf, bars)
                    if _wm_short is not None and fresh_rows:
                        # asked from an older period on: a later one keeps a day the daily holds and the provider lacks
                        fresh_rows = _wm_completed_only(ticker_up, tf, fresh_rows, _d_last_wm) or fresh_rows
                    result_bars = _fmt_sqlite_bars(fresh_rows or stored_rows, tf, ticker_up)
                else:
                    # Deadline expired or no capacity. Serve what we hold; the job
                    # (when one started) lands its write for the next poll.
                    _mark_serve("delta-deadline")
                    _delta_shed = True
                    result_bars = _fmt_sqlite_bars(stored_rows, tf, ticker_up)
            except Exception as e:
                _logger.warning(f"[bars] delta failed {ticker_up} tf={tf}: {e}")
                result_bars = _fmt_sqlite_bars(stored_rows, tf, ticker_up)

        else:
            # ── Full fetch: first time we see this ticker/tf ──────────────────
            # 🔴 NEVER BLOCK THE REQUEST ON A COLD PROVIDER FETCH (instant-charts
            # Phase 4). A truly-cold provider fetch can hold this worker thread ~20s;
            # that is the pool-exhaustion / HAR-outage class (a fresh browser scanning
            # obscure tickers drags every warm chart to 5-20s). So instead of fetching
            # inline, kick a BOUNDED, DEDUPED background fetch that warms bars.db, and
            # return the fast "warming" 503+Retry-After below (via _cold_shed) — the
            # client re-polls in ~3s and reads the fresh SQLite rows the moment the bg
            # fetch lands. After the Phase-3 universe warm, cold misses are rare (a
            # brand-new listing); this keeps even those off the request thread entirely.
            _mark_serve("cold-bg")
            _cold_done = _kick_cold_fetch(ticker_up, tf, bars, date_tf)
            if _cold_done is not None and cold_fetch_depth(ticker_up, tf) >= int(bars):
                _own_depth_fetch(ticker_up, tf, bars)   # the cold job fetches this depth (a shallower one does not)
            _cold_shed = True   # reuse the warming-503 return path below
            raw = None
            # ⭐ (2026-11-28) WAIT BRIEFLY FOR THE JOB ITSELF (`_cold_first_wait_s`): a cold provider fetch is
            # usually ~0.1 s, so the rows it writes ARE the first answer; past the wait, the warming 503 as before.
            _cw = _cold_first_wait_s()
            if _cold_done is not None and _cw > 0 and _cold_waiters.acquire(blocking=False):
                try:
                    _landed = _cold_done.wait(timeout=_bounded_wait(_cw))
                finally:
                    _cold_waiters.release()
                if _landed:
                    _cold_rows = read_newest(ticker_up, tf, bars)
                    if _cold_rows:
                        _mark_serve("cold-wait")
                        result_bars = _fmt_sqlite_bars(_cold_rows, tf, ticker_up)

            try:
                if raw:
                    # Don't persist stale intraday fallback data to SQLite — it would
                    # be served as fresh on subsequent requests since _needs_fresh
                    # checks last_ts age, not data age.
                    if date_tf or not _stale_fetch(raw):
                        _sqlite.put_bars(ticker_up, tf, raw, date_tf=date_tf)
                        if _deep:
                            _mark_history_complete(ticker_up, tf, bars)
                # Slice to the requested count for the response. We stored ALL
                # fetched bars in SQLite above (so future larger requests don't
                # have to refetch), but the caller only needs `bars` count back.
                result_bars = raw[-bars:] if raw else result_bars    # the cold wait's rows, or []
                # First-fetch path serves `raw` directly (not via _fmt_sqlite_bars),
                # so normalize D/W/M here too — this is the deep-history load where
                # recycled-ticker / split-gap issues first surface.
                if date_tf and result_bars:
                    try:
                        from api.services.bars_sanitize import sanitize_daily_bars
                        result_bars = sanitize_daily_bars(ticker_up, result_bars, tf)
                    except Exception:
                        pass

            except Exception as e:
                import traceback as _tb
                _logger.error(
                    f"[bars] full fetch failed {ticker_up} tf={tf}: {e}\n{_tb.format_exc()}"
                )
                result_bars = []

        # Build payload and write to cache BEFORE releasing waiters, so that
        # concurrent waiters that wake in the finally block read fresh data.
        payload = {"ticker": ticker_up, "tf": tf, "bars": result_bars}
        # Don't cache empty results — let the next request retry immediately.
        # Caching empty for 5s creates a "poisoned" window where every concurrent
        # client gets bars=[] even if the upstream API would now succeed.
        if result_bars:
            # If the served intraday result is STILL cold-stale (the delta fetch
            # returned nothing — thin ticker, transient upstream failure — so we're
            # serving yesterday's `stored_rows`), cache it with a SHORT retry TTL,
            # not the full 5-min TTL. Otherwise the stale payload pins Layer 1 for
            # 300s and every 30s SWR poll re-serves it — the chart shows only the
            # prior session until an unrelated event (ticker switch) evicts it (the
            # SPCX "only fixes if I click another ticker" report). Mirrors the bg
            # path's `else: ttl=15`. Fresh (current-session) results keep full TTL.
            if _wm_short is not None:
                if _wm_asked.get(f"{ticker_up}_{tf}_{_wm_short}") != 1:
                    ttl = 15             # the provider brought nothing: the half period is not kept for the full time
                elif _live_ttl:
                    ttl = _bls.covered_cache_ttl(tf, ttl)     # a live daily moves the period in progress
            _serve_ttl = ttl
            if _delta_shed:
                _serve_ttl = 15          # a shed delta must not pin the unrepaired rows
            if tf in ("1", "5", "15", "30", "60"):
                try:
                    if _is_cold_stale_intraday(tf, int(result_bars[-1].get("t"))):
                        _serve_ttl = 15
                except (TypeError, ValueError, AttributeError):
                    pass
            _cset(cache_key, payload, _serve_ttl)

    finally:
        # Always release waiters — cache is already populated above.
        with _inflight_lock:
            _inflight.pop(cache_key, None)
        waiter_ev.set()

    # Pool-shed guard: this cold fetch was SKIPPED (the cold-fetch cap was full) to
    # protect the threadpool. Return 503 + a short Retry-After (ANY tf) so the client
    # re-polls in ~3s — once a fetch slot frees it warms — instead of rendering bars:[]
    # and waiting the full 300s daily SWR. Keeps any prior on-screen state.
    if _cold_shed and not result_bars:
        r = JSONResponse(
            status_code=503,
            content={"ticker": ticker_up, "tf": tf, "bars": [], "error": "warming"},
        )
        r.headers["Retry-After"] = "3"
        # Names this 503 as a DELIBERATE shed so the edge passes it to the browser
        # (re-poll the tier) instead of re-asking WEB_ORIGIN (edge worker.js).
        r.headers["X-Bars-Shed"] = "warming"
        return r

    # No-blank guard: a COLD intraday ticker (no stored rows, no disk fallback)
    # whose fetch came back empty because the primary source is circuit-broken
    # (transient: recent errors/corruption tripped the breaker) would otherwise
    # paint a blank chart that only self-heals on the next 30s SWR poll. Return
    # 503 + Retry-After so the frontend's error-retry kicks in within ~5s and
    # keeps any prior on-screen state, instead of rendering bars:[]. A genuinely
    # empty ticker (healthy sources, no trades / delisted) still returns 200+[]
    # so the frontend can show "no data" rather than retry forever.
    if not result_bars and not date_tf and not stored_rows:
        try:
            from api.services import source_circuit_breaker as _scb
            if not _scb.is_ok("massive"):
                r = JSONResponse(
                    status_code=503,
                    content={"ticker": ticker_up, "tf": tf, "bars": [], "error": "transient"},
                )
                r.headers["Retry-After"] = "5"
                return r
        except Exception:
            pass  # breaker unavailable → fall through to the normal empty 200

    _time_ck("layer4_return")
    if _delta_shed:
        # Clearly marked: short cache + re-poll hint (the router adds tail_status on
        # intraday; D/W/M carry the Retry-After alone).
        return JSONResponse(
            content=payload,
            headers={"Cache-Control": f"public, max-age={_mage(5)}", "Retry-After": "3"},
        )
    return JSONResponse(
        content=payload,
        headers={"Cache-Control": f"public, max-age={_mage(ttl)}"},
    )


# ── Multi-source retry on validation failure ────────────────────────────────
# Public wrapper that fetches from the configured intraday source chain
# (Massive → FMP → yfinance) and retries the next source whenever the
# returned payload fails bar-level validation.  Existing callers continue to
# use _fetch_intraday() directly; routes that opt in to this stricter path
# (Plan 3) call fetch_with_validation() instead.
from api.services import bar_validation as _bar_validation


def _extract_bars(result):
    """Normalize a fetch result into an iterable of bar dicts.

    The internal _fetch_intraday_* helpers return ``list[dict]``. Test
    doubles and future call sites may return a payload-shaped dict
    ``{"bars": [...], "source": "..."}``. Accept both.
    """
    if not result:
        return None
    if isinstance(result, dict):
        return result.get("bars")
    if isinstance(result, list):
        return result
    return None


_PARTIAL_VALIDATION_THRESHOLD = 0.5  # accept payload if ≥50% of bars validate


def _payload_passes_validation(result, prior_close=None) -> bool:
    """Return True if the payload exists and at least 50% of its bars validate.

    Per-bar validation + quarantine still happens at cache write — the bad
    bars are filtered there. This function only decides whether to fall
    through to an alternate source. A few invalid bars (earnings gaps,
    splits, halts) shouldn't force a 5s+ alt-source fetch.

    ``prior_close`` seeds the first bar's chained-context check; on subsequent
    bars, ``pc`` only advances when the bar validates so a corrupt bar can't
    drag the reference close (matches what bars_disk_cache.put() does).
    Non-dict elements are skipped (defensive against sentinels in legacy
    payloads).
    """
    bars = _extract_bars(result)
    if not bars:
        return False
    pc = prior_close
    valid = 0
    total = 0
    for bar in bars:
        if not isinstance(bar, dict):
            continue  # skip sentinels
        total += 1
        ok, _ = _bar_validation.validate_bar(bar, prior_close=pc)
        if ok:
            valid += 1
            pc = bar.get("c", pc)
    if total == 0:
        return False
    return (valid / total) >= _PARTIAL_VALIDATION_THRESHOLD


def fetch_with_validation(
    ticker: str,
    tf: str,
    bars: int,
    prior_close: float | None = None,
    expected_session: int | None = None,
    validate_for=None,
):
    """Fetch from primary; if it fails validation, fall back through alternates.

    ``validate_for`` (optional): ``payload -> bool``, replaces the ascending
    ``_payload_passes_validation(payload, prior_close)`` check — the intraday caller
    passes `_intraday_payload_valid` (chained backward from the stored close + the
    overlap-agreement rule).

    Order: Massive → FMP (intraday only) → yfinance.  Returns the first
    payload whose every bar passes validation, or ``None`` if every source
    yielded corrupt or empty data.  The return shape mirrors whatever the
    underlying fetch helper returned (typically ``list[dict]``).

    Per-source circuit breaker (Plan 3 Task 3): each source is gated on its
    rolling 1-hour pass-rate.  When a source has been silently producing
    corrupt or empty payloads, it gets marked ``degraded`` and skipped here
    so the next source in the chain takes over.  Auto-recovers when the
    rolling window shows 95%+ pass rate again.

    Staleness escalation (2026-06-13): when ``expected_session`` (a YYYYMMDD
    int, the latest session that should have bars) is supplied, a source that
    is VALID but LAGGING — its last bar predates the expected session — no
    longer short-circuits the chain. We keep escalating to the next source
    looking for one that's both valid AND fresh, falling back to the freshest
    valid-but-stale payload only if none reach the expected session. This is
    the intraday twin of the daily Massive-lag fix: Massive's intraday aggs
    can lag a few sessions for thin tickers (under the 5-day _is_intraday_stale
    floor), and without this the chart would freeze on stale-but-valid Massive
    data while FMP/yfinance had the fresh session. Validation still gates every
    candidate — a stale source never licenses admitting a corrupt one.

    ⛔⛔ MASSIVE IS THE VENDOR OF RECORD (2026-12-10, the ticker sweep: the packs, a chart's first answer and its next
    one disagreed on thin names). A name that did not trade in the expected session reads as "lagging" too, and the
    escalation then took ANOTHER vendor's whole answer: Yahoo and FMP draw bars for prints that set no consolidated
    price (odd lots; Yahoo's volume-0 rows), and stored add-only they filled every bucket Massive leaves empty, for
    weeks back, at whichever moment a member asked. Massive's own minute files hold no bar under one share (0 of
    1,891,320 on 2026-12-08), by its rule that a trade whose conditions do not update the last price makes no bar
    (`trade_conditions`). So once Massive has answered VALID rows, another vendor may only ADD bars newer than Massive's
    newest, and only ones that carry volume. It never fills a hole behind it, and silence proves nothing either way: the
    answer is Massive's rows, with no claim about what came after.
    """
    _roles.leader_only("provider fetch")   # a follower hands this request to the leader
    from api.services import source_circuit_breaker as _scb

    best_stale = None  # (last_session_yyyymmdd, payload, source) — freshest valid fallback
    _set_intraday_source(None)
    # ⛔ An FMP payload with NO extended-hours bar is RTH-only; Massive (and yfinance
    # with prepost) carry 04:00-20:00. Accepting it first would persist a series whose
    # pre/post sessions are silently empty. Held back until yfinance has been asked.
    fmp_rth = None

    def _accept(payload, source="massive"):
        """Return payload if it's fresh enough to short-circuit; else stash it
        as a stale fallback candidate and return None to keep escalating."""
        nonlocal best_stale
        if expected_session is None:
            _set_intraday_source(source)
            return payload  # legacy: first valid wins
        if not payload:
            return None
        sess = _payload_last_session_yyyymmdd(payload)
        if sess >= expected_session:
            _set_intraday_source(source)
            return payload  # valid AND fresh — best case
        if best_stale is None or sess > best_stale[0]:
            best_stale = (sess, payload, source)
        return None

    massive_rows = None                   # Massive's valid answer, when it stops before the expected session

    def _offer(payload, source):
        """Another vendor's valid answer: as it is when Massive gave none, else only what it adds AFTER Massive's."""
        if not massive_rows:
            return _accept(payload, source)
        last = int(massive_rows[-1]["t"])
        tail = [b for b in payload if int(b["t"]) > last and _safe_volume(b.get("v")) > 0]
        return _accept(list(massive_rows) + tail, source) if tail else None

    def _ask(fn):
        """(payload, clean): the source's answer and whether it faulted while answering. ⛔⛔ (2026-11-28) A CLEAN
        EMPTY answer is "this symbol has no bars here", NOT a source failure: counted as one, every no-data symbol a
        scan opened (warrants, units, preferreds) pushed Massive under the breaker's 95% and turned it off for EVERY
        cold intraday fetch (measured: `all sources failed validation` for every cold small cap on bars-api)."""
        with _provider_fault_scope.scope() as _sc:
            out = fn()
        return out, _sc.clean

    def _record(source, payload, clean, valid):
        if payload or not clean:
            _scb.record_attempt(source, success=valid)
        elif _empty_is_suspect(ticker, tf):
            # (review of #3111) during RTH a clean EMPTY answer for a symbol that HAS stored rows here, or is in the
            # always-liquid sample, is not "no bars": it is how a provider answering empty-for-everything looks.
            _scb.record_attempt(source, success=False)

    # Primary: Massive
    if _scb.try_probe("massive"):
        try:
            payload, _clean = _ask(lambda: _fetch_intraday_massive(ticker, tf, bars))
            valid = (validate_for(payload) if validate_for
                     else _payload_passes_validation(payload, prior_close))
            _record("massive", payload, _clean, valid)
            if valid:
                chosen = _accept(payload)
                if chosen is not None:
                    return chosen
                if not _is_intraday_stale(payload) or _every_bar_valid(payload):
                    massive_rows = payload
            elif payload:
                _note_provider_fault()   # it HAD bars; we refused them — not "nothing"
        except Exception as _e:
            _note_provider_fault(_e)
            _scb.record_attempt("massive", success=False)
    else:
        _note_provider_fault()       # breaker open: the source was never asked

    # FMP — intraday timeframes only
    if tf in ("1", "5", "15", "30", "60") and _scb.try_probe("fmp"):
        try:
            payload, _clean = _ask(lambda: _fetch_intraday_fmp(ticker, tf, bars))
            valid = (validate_for(payload) if validate_for
                     else _payload_passes_validation(payload, prior_close))
            _record("fmp", payload, _clean, valid)
            if valid and not _payload_has_extended_hours(payload):
                fmp_rth = payload          # RTH-only: yfinance first, this only if it fails
            elif valid:
                chosen = _offer(payload, "fmp")
                if chosen is not None:
                    return chosen
            elif payload:
                _note_provider_fault()   # it HAD bars; we refused them — not "nothing"
        except Exception as _e:
            _note_provider_fault(_e)
            _scb.record_attempt("fmp", success=False)
    elif tf in ("1", "5", "15", "30", "60"):
        _note_provider_fault()       # breaker open: the source was never asked

    # yfinance fallback (split-adjusted, includes premarket)
    if _scb.try_probe("yfinance"):
        try:
            payload, _clean = _ask(lambda: _fetch_intraday_yfinance(ticker, tf, bars))
            valid = (validate_for(payload) if validate_for
                     else _payload_passes_validation(payload, prior_close))
            _record("yfinance", payload, _clean, valid)
            if valid:
                chosen = _offer(payload, "yfinance")
                if chosen is not None:
                    return chosen
            elif payload:
                _note_provider_fault()   # it HAD bars; we refused them — not "nothing"
        except Exception as _e:
            _note_provider_fault(_e)
            _scb.record_attempt("yfinance", success=False)
    else:
        _note_provider_fault()       # breaker open: the source was never asked

    if fmp_rth is not None:
        chosen = _offer(fmp_rth, "fmp")
        if chosen is not None:
            return chosen

    # No source reached the expected session — return the freshest valid
    # payload we saw (better a few sessions behind than a blank chart). The
    # caller's _is_intraday_stale guard still rejects absurdly old (>5d) data.
    if best_stale:
        _set_intraday_source(best_stale[2], record=bool(massive_rows))
        return best_stale[1]
    return None


def fetch_minute_snapshot(ticker: str, minute_ts: int) -> dict | None:
    """Fetch the 1m bar for the given minute timestamp from Massive (primary).

    Used by candle_reconcile at minute boundaries to compare WS-built bars
    against an authoritative REST snapshot.

    Returns the bar dict or None if unavailable.
    """
    try:
        # Fetch a small window around the target minute (5 bars covers ~5 min)
        bars = _fetch_intraday_massive(ticker, "1", 5)
        if not bars:
            return None
        for b in bars:
            if isinstance(b, dict) and b.get("t") == minute_ts:
                return b
    except Exception:
        return None
    return None


# Public API for router + worker consumers.
__all__ = [
    "_get_bars_inner",
    "_get_bars_since_response",
    "_fmt_sqlite_bars",
    "_needs_fresh",
    "_run_universe_warm",
    "_run_universe_warm_multi_tf",
    "_warm_state",
    "_warm_state_lock",
    "_CACHE_TTL",
    "_inflight",
    "_inflight_lock",
    "warm_bars_async",
    "_check_admin_auth",
    "_build_universe_ticker_list",
    "_DEFAULT_WARM_TFS",
    "_bars_warm_pool",
    "_BarsWarmExecutor",
    "fetch_with_validation",
    "fetch_minute_snapshot",
]

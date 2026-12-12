"""Global history pre-warm — stocks Cloudflare's edge + Cache Reserve for every symbol's
SEALED daily/weekly/monthly history, so NO first-time user in ANY region ever hits the
origin for a chart's deep history (instant-charts Phase 5 — worldwide warmth).

How it works: periodically (overnight, after the sealed data settles) request every symbol's
DATED-IMMUTABLE history URL THROUGH the public Cloudflare domain. Each request populates the
edge PoP it lands on AND — with Cache Reserve enabled — Cloudflare's persistent GLOBAL store,
so the first real user anywhere is served from Cloudflare, never the origin. The dated URL
(`d=<last-sealed>`) is immutable for a year and changes only when a new trading day seals, so
a nightly pass keeps the whole universe globally warm at ~one origin serve per (symbol, tf)
per trading day. Our own sweep is the only thing that ever touches the origin for history.

Runs on the WORKER (off the user request path), gated by HISTORY_PREWARM_ENABLED (default OFF
— activate once Cloudflare Tiered Cache + Cache Reserve are on). Gentle + sequential so it
never loads the web pod even if a pass overlaps market hours.
"""
from __future__ import annotations

import logging
import os
import threading
import time

_log = logging.getLogger("history_prewarm")

_ENABLED = os.environ.get("HISTORY_PREWARM_ENABLED", "0") == "1"
# Go THROUGH Cloudflare (the public domain), never the origin directly, or the edge / Cache
# Reserve is never stocked. Cloudflare 1010-blocks non-browser UAs, so send a browser UA.
_BASE = os.environ.get("HISTORY_PREWARM_BASE", "https://uctintelligence.com").rstrip("/")


def _svc_headers() -> dict:
    """The credentials for one sweep request — `/api/bars-history` is paid.

    * The service BEARER, which the ORIGIN checks (`require_bars_access`).
    * ⭐ (2026-11-29) A render/service EDGE token (`X-Chart-Edge-Token`, `chart_edge_token.mint_service`), which the
      Worker checks. The route now runs the Worker (edge/bars-edge-router/bars_history.js), and only an entitled read
      meets the zone's cache: a bearer the edge cannot verify goes to the origin with the cache BYPASSED, so without
      this token the sweep would still get its answers but would stock nothing, which is the sweep's whole purpose.
      Minted per request (it lives 120 s); absent when `CHART_EDGE_SECRET` is unset on THIS service (the worker), and
      then `prewarm_pass` skips the sweep (2026-12-11: it ran for days without one, every read an uncached origin build).
    """
    from api.bars_auth import bars_service_headers
    h = bars_service_headers()
    try:
        from api import chart_edge_token
        tok = chart_edge_token.mint_service()
        if tok:
            h["X-Chart-Edge-Token"] = tok
    except Exception:  # noqa: BLE001 - a token that cannot be minted only means the sweep stocks nothing
        pass
    return h
_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
       "(KHTML, like Gecko) Chrome/120.0 Safari/537.36 uct-history-prewarm")
_PACE = float(os.environ.get("HISTORY_PREWARM_PACE_SECS", "0.4"))          # gap between requests
_INTERVAL = int(os.environ.get("HISTORY_PREWARM_INTERVAL_SECS", str(24 * 3600)))
_STARTUP_DELAY = int(os.environ.get("HISTORY_PREWARM_STARTUP_DELAY_SECS", "300"))
#: How often the scheduler asks whether the daily boundary moved (see `pass_due`).
_CHECK_EVERY = int(os.environ.get("HISTORY_PREWARM_CHECK_SECS", "900"))
_TIMEOUT = float(os.environ.get("HISTORY_PREWARM_TIMEOUT_SECS", "35"))
_TFS = ("D", "W", "M")
# The pre-warmed URL must BE the URL the browser requests (`bars=` is part of it), so the depth is the client's
# fullBarsFor(tf), read from the ONE server copy of it (`deep_history_warm._DEEP_TARGET`, railed against
# barsBackfill.js in tests/test_history_prewarm.py), never restated here.
# ⚰️ It was restated as M=2000 while the client asks M=1200 (2026-11-28 cloud sweep): no monthly URL any browser
# requests was ever warmed, and the edge answered M 23 MISS / 3 HIT.
from api.services.deep_history_warm import _DEEP_TARGET as _FULL  # noqa: E402


def _client():
    import httpx
    return httpx.Client(timeout=_TIMEOUT, headers={"User-Agent": _UA}, follow_redirects=True)


def _universe() -> list[str]:
    try:
        from api.services.bars_fetch import _build_universe_ticker_list
        syms = _build_universe_ticker_list()
        if syms:
            return syms
    except Exception:
        pass
    import json
    p = os.path.join(os.path.dirname(__file__), "..", "data", "cap_universe.json")
    try:
        with open(p, encoding="utf-8") as fh:
            raw = json.load(fh)
        return [str(t).upper() for t in (raw if isinstance(raw, list) else raw.get("tickers", []))]
    except Exception:
        return []


def _market_last_sealed(cli, tf: str) -> str:
    """The market's current sealed boundary for `tf`, so every symbol's pre-warm URL carries the SAME `d` the
    browser sends (an immutable match). D comes from the NYSE calendar (`bars.calendar_last_sealed_day`), the
    rule the browser's tail follows: the store this sweep reads can lag a day after a restart, and a sweep
    stamped with the store's day warms URLs no browser asks for (2026-11-19: it warmed d=2026-11-17 while
    browsers asked d=2026-11-18). W/M are read from a reference active symbol."""
    if tf == "D":
        try:
            from api.routers.bars import calendar_last_sealed_day
            d = calendar_last_sealed_day()
            if d:
                return d
        except Exception:  # noqa: BLE001 - fall back to the reference read below
            pass
    # ⛔ WITH THE SERVICE TOKEN, like every sweep request. `/api/bars-history` is paid: this read
    # without it was refused (401) on every pass, so the boundary was "" for D, W and M and the
    # sweep warmed NOTHING (2026-11-18 worker log: 3,639 symbols, 0 requests, "complete in 3s"),
    # while every member's first open of a ticker's daily history paid the 1-2 s origin build.
    for ref in ("SPY", "AAPL", "QQQ"):
        try:
            r = cli.get(f"{_BASE}/api/bars-history/{ref}?tf={tf}&bars={_FULL[tf]}", headers=_svc_headers())
            if r.status_code == 200:
                d = (r.json() or {}).get("last_sealed") or ""
                if d:
                    return d
        except Exception:
            continue
    return ""


#: The history URL's revision, the same as the chart's (`app/src/data/barStore/network.js::HISTORY_URL_REV`): the sweep
#: must warm the very URL members ask for (tests/test_history_url_rev_parity.py). "3" (2026-12-01): the worker's raw-row
#: answers for rebuilt tickers (`bars_rebuild.WORKER_FIX_EPOCH`). "4" (2026-12-01 21:30Z): ADP's rebuilt history served
#: immutable by the worker for minutes after its retire.
URL_REV = "4"


def _encode_symbol(sym: str) -> str:
    """The symbol as the browser puts it in the path: JavaScript's `encodeURIComponent` (network.js `barsHistoryUrl`),
    which leaves only A-Z a-z 0-9 and - _ . ! ~ * ' ( ) unescaped. httpx escapes a path far less (2026-12-11: `^VIX`
    went out raw while every browser sends `%5EVIX`, `:` and `=` likewise), and a different spelling is a different
    edge key: the sweep warmed copies nobody reads. httpx keeps an existing %XX escape as it is."""
    from urllib.parse import quote
    return quote(str(sym), safe="-_.!~*'()")


def _history_url(sym: str, tf: str, d: str) -> str:
    """The sweep's /api/bars-history URL: byte for byte the browser's `barsHistoryUrl(sym, tf, d)` on this zone
    (tests/test_history_url_rev_parity.py renders the client's template and compares)."""
    return f"{_BASE}/api/bars-history/{_encode_symbol(sym)}?tf={tf}&bars={_FULL[tf]}&d={d}&r={URL_REV}"


#: (2026-12-11) A pass stops after this many answers IN A ROW that the edge did not take as entitled (any
#: `X-Bars-Edge` but `history-cache`): a token the Worker rejects (a mismatched CHART_EDGE_SECRET) would otherwise make
#: the whole pass, ~11k reads, uncached origin builds that stock nothing.
_ABORT_AFTER_UNSTOCKED = int(os.environ.get("HISTORY_PREWARM_ABORT_AFTER", "20"))


#: (2026-12-09) The longest the sweep waits for a running seed build before it goes on anyway, and how often it looks.
_SEED_WAIT_MAX = float(os.environ.get("HISTORY_PREWARM_SEED_WAIT_MAX_SECS", str(5 * 3600)))
_SEED_WAIT_STEP = 30.0


def _wait_for_seed_build(sleep=time.sleep, clock=time.monotonic, max_wait=None) -> float:
    """While a nightly seed build runs in this process (api/services/ffseed.py `building`), wait (at most
    `max_wait`, default `_SEED_WAIT_MAX`; the sweep passes what is left of ONE bound for the whole sweep): the
    sweep and the build share the worker's Python, and the sweep's answers are the same serve formatter the build
    reads with. Returns the seconds waited. Never raises."""
    try:
        from api.services import ffseed
        busy = ffseed.building
    except Exception:  # noqa: BLE001 - no seed module: nothing to wait for
        return 0.0
    limit = _SEED_WAIT_MAX if max_wait is None else max_wait
    if limit <= 0:
        return 0.0                                  # the sweep's bound is spent: it goes on (said once, when it ran out)
    t0 = clock()
    told = False
    while True:
        try:
            if not busy():
                break
        except Exception:  # noqa: BLE001
            break
        if clock() - t0 >= limit:
            _log.warning("[history_prewarm] the seed build still runs after %ss: sweeping anyway", round(limit))
            break
        if not told:
            _log.info("[history_prewarm] a seed build is running: the sweep waits for it")
            told = True
        sleep(_SEED_WAIT_STEP)
    # ⛔ (2026-12-11) ONLY A REAL WAIT IS A WAIT. With no build running the loop breaks at once, yet `clock() - t0` is
    # a few microseconds, never 0: the sweep read that as "waited" and re-read the sealed boundary before EVERY symbol,
    # an uncached `/api/bars-history/SPY?tf=W|M` origin read each (~27k a day at ~236 ms, Cloudflare 2026-12-11).
    # A wait that never slept is no wait.
    return clock() - t0 if told else 0.0


#: The Worker's answer header (edge/bars-edge-router/bars_history.js): "history-cache" when the edge proved the read
#: entitled and sent it through the zone's cache, "history-origin" when it went to the origin with the cache BYPASSED.
_EDGE_HEADER = "x-bars-edge"
_EDGE_STOCKS = "history-cache"


def prewarm_pass() -> dict:
    """One full sweep of the universe × D/W/M through Cloudflare. Returns counts.

    ⛔ (2026-12-11) NO EDGE TOKEN, NO SWEEP. Without `X-Chart-Edge-Token` the Worker cannot prove the read entitled
    and forwards it to the origin with the cache bypassed: every read is an uncached origin build (Cloudflare cache
    status DYNAMIC) that stocks nothing. Measured 2026-12-11: ~65k such reads a day, because `CHART_EDGE_SECRET` was set
    on web but not on the worker service, where this sweep runs. A pass that can only load the origin is skipped, loudly.
    """
    syms = _universe()
    stats = {"symbols": len(syms), "requests": 0, "ok": 0, "hit": 0, "miss": 0, "err": 0, "stocked": 0, "dynamic": 0}
    if not syms:
        _log.warning("[history_prewarm] empty universe — nothing to warm")
        return stats
    if "X-Chart-Edge-Token" not in _svc_headers():
        _log.error("[history_prewarm] no edge token (CHART_EDGE_SECRET is unset on this service): every read would "
                   "bypass the edge cache and stock nothing, so the sweep is SKIPPED")
        stats["skipped"] = "no_edge_token"
        return stats
    t0 = time.time()
    seed_deadline = time.monotonic() + _SEED_WAIT_MAX       # one bound for the whole sweep, however many waits
    unstocked_run = 0
    with _client() as cli:
        for tf in _TFS:
            if stats.get("aborted"):
                break
            d = _market_last_sealed(cli, tf)
            if not d:
                _log.warning("[history_prewarm] no sealed boundary for tf=%s — skipping", tf)
                continue
            for sym in syms:
                if _wait_for_seed_build(max_wait=max(0.0, seed_deadline - time.monotonic())) > 0:
                    # (review of #4377) the build may have run past midnight ET: the boundary is read AGAIN after any
                    # wait, so the sweep warms the URLs browsers ask for now, never the previous day's
                    moved = _market_last_sealed(cli, tf)
                    if moved and moved != d:
                        _log.info("[history_prewarm] tf=%s: the boundary moved during the wait (%s -> %s)", tf, d, moved)
                        d = moved
                url = _history_url(sym, tf, d)
                try:
                    r = cli.get(url, headers=_svc_headers())
                    stats["requests"] += 1
                    if r.status_code == 200:
                        stats["ok"] += 1   # a refused (401/5xx) answer is never cached: it warms nothing
                    cf = (r.headers.get("cf-cache-status") or "").upper()
                    if cf == "HIT":
                        stats["hit"] += 1
                    else:
                        stats["miss"] += 1
                    if cf == "DYNAMIC":
                        stats["dynamic"] += 1
                    if (r.headers.get(_EDGE_HEADER) or "").lower() == _EDGE_STOCKS:
                        stats["stocked"] += 1   # the edge took it as entitled: the answer met the zone's cache
                        unstocked_run = 0
                    else:
                        unstocked_run += 1
                        if unstocked_run >= _ABORT_AFTER_UNSTOCKED:
                            _log.error("[history_prewarm] %s answers in a row did not meet the edge cache (last: HTTP %s, "
                                       "X-Bars-Edge %r, cf-ray %s): the Worker does not accept the sweep's token. Pass "
                                       "ABORTED: %s", unstocked_run, r.status_code, r.headers.get(_EDGE_HEADER),
                                       r.headers.get("cf-ray"), stats)
                            stats["aborted"] = "edge_not_caching"
                            break
                except Exception:
                    stats["err"] += 1
                time.sleep(_PACE)
            _log.info("[history_prewarm] tf=%s done (d=%s): %s", tf, d, stats)
    stats["secs"] = round(time.time() - t0)
    if stats.get("aborted"):
        pass                                        # said ONCE, as an ERROR, where it stopped (review of #4847, L3)
    elif syms and not stats["ok"]:
        # A pass that warmed nothing is a failure, never a quiet "complete" (it read as one for weeks).
        _log.error("[history_prewarm] sweep warmed NOTHING (no boundary, or every answer refused): %s", stats)
    elif not stats["stocked"]:
        # Answered, but the edge sent every read to the origin uncached: the token did not verify there (a
        # CHART_EDGE_SECRET that differs from the Worker's), so the sweep stocked nothing either.
        _log.error("[history_prewarm] sweep stocked NOTHING: the edge did not accept the sweep's token: %s", stats)
    else:
        _log.info("[history_prewarm] sweep complete in %ss: %s", stats["secs"], stats)
    return stats


def pass_warmed(stats: dict) -> bool:
    """Did this pass warm the boundary it read? Only a pass that answered AND ran to its end: an ABORTED pass (the edge
    stopped taking the token, maybe for a moment) is run again at the next check (review of #4847, L1)."""
    return bool(stats.get("ok")) and not stats.get("aborted")


def pass_due(boundary_now: str, warmed: str, last_pass: float, now: float, interval: float = None) -> bool:
    """Is a sweep pass due?

    ⭐ ON THE ROLLOVER, NOT 24 h AFTER BOOT (2026-11-19). Every history URL carries `d=<last sealed
    day>`, and the daily boundary moves at midnight ET (`_period_start_iso`): every symbol's daily
    URL is new from then on, and cold until something requests it. A pass every `_INTERVAL` after
    boot warmed the PREVIOUS day's URLs whenever the worker happened to boot in the evening, so the
    whole next session paid the origin build (1-2 s) on each first open. A pass is due when the
    daily boundary differs from the one the last complete pass warmed (the rollover, and the first
    pass after a boot), or `interval` after the last pass as a backstop. An unreadable boundary
    ("") never triggers one on its own.
    """
    interval = _INTERVAL if interval is None else interval
    if boundary_now and boundary_now != warmed:
        return True
    return bool(warmed) and now - last_pass >= interval


def start_history_prewarm() -> None:
    """Boot-delayed sweep on a daemon thread (worker only), re-run on every daily rollover
    (`pass_due`). No-op unless enabled."""
    if not _ENABLED:
        _log.info("[history_prewarm] disabled (set HISTORY_PREWARM_ENABLED=1 to enable)")
        return

    def _loop():
        time.sleep(_STARTUP_DELAY)
        warmed, last_pass = "", 0.0
        while True:
            try:
                with _client() as cli:
                    boundary = _market_last_sealed(cli, "D")
            except Exception:
                boundary = ""
            if pass_due(boundary, warmed, last_pass, time.time()):
                try:
                    stats = prewarm_pass()
                    last_pass = time.time()
                    if pass_warmed(stats):
                        warmed = boundary or warmed
                except Exception:
                    _log.exception("[history_prewarm] sweep error")
            time.sleep(_CHECK_EVERY)

    threading.Thread(target=_loop, name="history-prewarm", daemon=True).start()
    _log.info("[history_prewarm] started (base=%s, re-warm on each daily rollover, check every %ss, backstop %ss, pace=%ss)",
              _BASE, _CHECK_EVERY, _INTERVAL, _PACE)

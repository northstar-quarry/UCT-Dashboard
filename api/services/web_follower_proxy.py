"""The OUTERMOST middleware of web in several processes (`api/services/web_roles.py`).

  * role "solo" (WEB_WORKERS unset / 1): `await self.app(...)` inside `guard_drain` only. No header, no lookup.
  * role "leader": the request is served here; the answer carries `X-Web-Served-By: leader-<pid>`.
  * role "follower": a GET/HEAD whose ROUTE TEMPLATE is in `FOLLOWER_ROUTES` is served here (`follower-<pid>`).
    ⚠️ GET is not read-only: a few listed handlers write SQLite (the prefs heal CAS), safe under WAL.
    ⛔ EVERY OTHER REQUEST IS STREAMED VERBATIM TO THE LEADER's loopback port (method, raw path and query, every
    header but the hop-by-hop ones, the body as it arrives) and the leader's answer is streamed back, SSE included.
    Nothing inside this process sees it: not the rate-limit policy, not auth, not a handler. FAIL CLOSED: a route
    nobody proved safe on a follower is the leader's, so it is answered exactly as the single process answers it.

⭐ A DEPLOY DRAIN ANSWERS 503, NEVER 500 (2026-11-30: a member's POST /api/auth/login and sign-out got 500 in the
07:02Z swap). uvicorn CANCELS what is still running when its graceful-shutdown timeout ends, and answers a cancelled
request that had not started its response with a 500. `guard_drain` (every request served in this process, every
role) and `proxy_to_leader` (a hand-off cancelled before the leader's answer started) answer the same retryable 503
instead, shielded, then let the cancellation go on. A response already started is never started twice.

The leader unreachable = 503 + Retry-After: 2, WITHOUT `X-UCT-App` (`api/app_response_stamp.py`), so the SPA and the
site Worker treat it as the gateway failure it is and ride through it, never as the app's own answer.

⛔ THE ALLOWLIST IS ROUTE TEMPLATES, NOT PATHS: the template FastAPI matched (`/api/research/snapshot/{ticker}`), read
from the app's own route table, so a new route under a listed prefix is never let in by a prefix match.
"""
from __future__ import annotations

import asyncio
import functools
import json
import logging
import os
from http.cookiejar import CookieJar, DefaultCookiePolicy

from api.services import web_roles

_log = logging.getLogger("uvicorn.error")

#: Route template -> why a FOLLOWER answers it exactly as the leader would. ⛔ An entry needs a reason that names what
#: the handler reads, and the census rail (`tests/test_web_follower_proxy.py`) refuses an entry that is not a GET
#: route of the real app. Filled from the MEASURED cold /charts burst (2026-11-29, bench member), one vetted route
#: at a time; a route whose answer depends on the leader's memory (live prices, flow, streams, a warm cache a
#: follower cannot restore, an admin toggle held in a module global) never belongs here.
_DB = "reads SQLite through the session's own auth.db check, nothing in memory a follower lacks"
FOLLOWER_ROUTES: dict[str, str] = {
    # ── liveness: answered by whichever process took the connection (2026-11-30: on the leader it waited 1-5 s for the
    #    GIL behind its background threads, so a busy leader read as a slow site) ──
    "/api/health": "this process's own uptime / threads / RSS / build / role; wire_date from the cache or the volume "
                   "copy the push writes (/data/wire_data.json); the leader's state (`leader`, boot, bg_lane) from the "
                   "follower's BACKGROUND loopback ping, with its age; `?leader=1` is handed to the leader",
    "/internal/leader-latency": "PUSH_SECRET-gated diagnostic: this process's loop lag plus one timed loopback GET of "
                                "the leader's /api/health; nothing held in memory",
    # ── the shell: who am I, my settings ──
    "/api/auth/me": "validate_session + get_user_plan read auth.db on every call; flags are per-call env reads",
    "/api/auth/preferences": "user_preferences rows; the workspace-doc heal writes with BEGIN IMMEDIATE CAS, not an in-process lock",
    "/api/auth/preferences/version": "member_sync_head / member_sync_scope rows in auth.db (one indexed read, no writes); "
                                     "the knob is a per-call env read",
    "/api/auth/avatar/{user_id}": "a file under AVATAR_DIR on the volume, no auth, no memory",
    # ── the board's lists, tags and layouts (the 3 s /api/watchlists is the biggest single wait in the burst) ──
    "/api/watchlists": "watchlist_service SQLite + the prebuilt list files (watchlist_prebuilt file memo); origin annotate is SQLite",
    "/api/watchlists/public": "watchlist_service SQLite: " + _DB,
    "/api/watchlists/prebuilt": "watchlist_service SQLite + the committed prebuilt config files",
    "/api/ticker-tags": "ticker_tag_service reads auth.db only, no module state",
    "/api/ticker-tags/shared": "ticker_tag_service reads auth.db only, no module state",
    "/api/ticker-tags/public": "ticker_tag_service reads auth.db only, no module state",
    "/api/charts/layouts": "charts layouts list_for_user is a SQLite read: " + _DB,
    "/api/watchlist-alerts": "watchlist_alert_service SELECT (the alert CHECK runs on /api/live-prices, which stays on the leader)",
    # ── journal reads the board's widgets ask at mount ──
    "/api/j2/positions": "journal_two positions SQLite: " + _DB,
    "/api/j2/trades": "journal_two trades SQLite: " + _DB,
    "/api/j2/accounts": "journal_two accounts SQLite; the default-account migration is BEGIN IMMEDIATE + INSERT OR IGNORE",
    "/api/j2/accounts/{account_id}/settings": "journal_two account settings SQLite: " + _DB,
    "/api/j2/settings": "journal_two settings SQLite: " + _DB,
    "/api/voice/settings": "voice_settings_service SQLite (its ALTER is idempotent): " + _DB,
    "/api/voice/insights/pending": "requires_voice_access (DB plan) + a voice_proactive_service SELECT",
    "/api/voice/insights/unspoken": "requires_voice_access (DB plan) + voice settings SQLite + the same "
                                    "list_pending_insights SELECT as /insights/pending (2026-11-30 audit)",
    "/api/community/status": "env flags + community_store SQLite: " + _DB,
    "/api/community/unread": "require_community (env + DB plan) + a community_store SQLite count",
    "/api/indicator-alerts/delivery-health": "alert_fired_log SQLite reads: " + _DB,
    "/api/exports/quota": "the export flag is env; daily_counters is a durable SQLite read (never an in-process count)",
    "/api/user-definitions/runtime-kill": "env vars + the committed kill / allow list files, read per call",
    "/api/signature/definitions": "the static signature registry (registry_defs.list_definitions), the same in every process",
    "/api/ticker-search": "the leader's search index read from the volume (ticker_search_index.json + "
                          "ticker_search_liquidity.json, both written only by the leader; follower_sync re-reads them "
                          "when they change); the breadth, indicator, econ and delisted rows read the same registries "
                          "/api/breadth-symbols and /api/market-indicators already serve here; no name backfill (a "
                          "vendor read) on a follower; no index on the volume hands off",
    "/api/delisted/{sym}": "the delisted registry loaded from the release JSON, the same file in every process",
    # ── the options log's lists (2026-12-28: on the leader the first member after a restart waited 32-51 s for them) ──
    "/api/options-screener/screen": "SQL over the log's newest screen file, kept on the volume by the jobs process "
                                    "(research/options_log_kept); nothing kept hands off",
    "/api/options-screener/unusual-volume": "the ranking kept on the volume (options_log_kept), narrowed; none of this "
                                            "build's making hands off",
    "/api/options-screener/iv-percentile": "the ranking kept on the volume (options_log_kept), narrowed; none of this "
                                           "build's making hands off",
    # ── the chart's packs: an R2 GET per request, nothing held in memory ──
    "/api/barspack/manifest": "require_bars_access (DB) + data_sync.get_bytes, one R2 GET per request",
    "/api/barspack/{date}/hot": "require_bars_access (DB) + data_sync.get_bytes, one R2 GET per request",
    "/api/barspack/{date}/{idx}": "require_bars_access (DB) + data_sync.get_bytes, one R2 GET per request",
    "/api/intradaypack/manifest": "data_sync.get_bytes, one R2 GET per request (public by design, edge-cached)",
    "/api/intradaypack/{date}/{idx}": "data_sync.get_bytes, one R2 GET per request (public by design, edge-cached)",
    # ── the two catalogue builders (the 440 KB and 106 KB bodies) ──
    "/api/market-indicators": "require_paid (DB) + a 60 s TTL cache over the registry and env publication flags",
    "/api/breadth-symbols": "require_bars_access (DB) + a 60 s TTL cache over the registry, env flags and the store's availability read",
    # ── ⭐ (2026-12-01) the per-symbol page reads: HIT ON THE FOLLOWER, MISS ON THE LEADER. Each route's follower body
    #    (route_lanes.serve_split) reads only the shared store, never a vendor and never a refresh kick, and answers
    #    anything else with the hand-off marker: WebRoleMiddleware then hands the SAME request to the leader, which
    #    answers it as the single process would (the route-policy budget is not spent twice: rate_limit_policy).
    #    The 500-member load test collapsed on these five with their caches warm; the rail is
    #    tests/test_follower_reference_reads.py (identical answers, hand-off on a miss). ──
    "/api/ticker-meta/{ticker}": "HIT-ONLY: peek_ticker_meta (memory, then the fresh shared disk row) through the "
                                 "same tail; a miss or a stale row hands off (the leader builds / refreshes)",
    "/api/ticker-ipo/{ticker}": "HIT-ONLY: ticker_ipo.peek, a FINAL first-trade answer only; non-final or missing "
                                "hands off (the leader asks Massive and kicks the resolve)",
    "/api/chart/markers/{ticker}": "HIT-ONLY: peek_chart_markers (memory, then a disk copy the leader would not "
                                   "refresh); else hands off (the leader builds / refreshes)",
    "/api/chart-markers/{ticker}": "the same handler as /api/chart/markers/{ticker}: HIT-ONLY, else hands off",
    "/api/ticker-logo/{sym}": "HIT-ONLY (2026-12-25): the PNG the leader wrote to the shared volume (logo_cache), read "
                              "once on the route's own lane and held in memory for HIT_HOLD_S; a miss, or a coin whose "
                              "picture is being replaced, hands off (the resolve's cap and dedup, _INFLIGHT 8, are the "
                              "leader's). The leader served 379 of these in one minute on 2026-12-25 16:48Z and froze",
    "/api/research/snapshot/{sym}": "STALE-WHILE-REVALIDATE (2026-12-25): peek_snapshot (memory, then a FRESH "
                                    "fund_snapshots row), else peek_stale_snapshot (a stored row within the leader's "
                                    "own 2-day stale-serve window) answered at once with ONE background kick to the "
                                    "leader (leader_refresh_kick, per symbol per 120 s), which rebuilds; a MISSING "
                                    "row hands off (the leader builds)",
    # ── ⭐ (2026-12-08) the other research GETs: HIT-ONLY off the answer the LEADER kept (api/services/research_answers.py:
    #    its own answer, as encoded, until its cache entry expires, of this build), else hands off. Keyed by symbol and
    #    query only: none reads the caller. Rail: tests/test_research_answers_follower.py ──
    "/api/research/quote/{sym}": "HIT-ONLY: the leader's kept answer until its research_quote entry expires (60 s)",
    "/api/research/news/{sym}": "HIT-ONLY: the leader's kept answer per (sym, limit) until its research_news entry expires",
    "/api/research/company-news/{sym}": "HIT-ONLY: the leader's kept answer until its research_company_news entry "
                                        "expires; an outage (503) is never kept",
    "/api/research/financials/{sym}": "HIT-ONLY: the leader's kept answer until its research_fin entry expires; a fund "
                                      "typing that differs from this process's search index hands off",
    "/api/research/financial-history/{sym}": "HIT-ONLY: the leader's kept answer per (sym, period) until its fin_hist "
                                             "entry expires; nothing is kept while FIGURE_SOURCE_LINKS_ENABLED (read "
                                             "per request); fund typing checked as financials",
    "/api/research/estimates/{sym}": "HIT-ONLY: the leader's kept answer per (sym, consensus) until the FIRST of the "
                                     "research_consensus / research_est entries it holds expires; ?revisions=1 "
                                     "always hands off",
    "/api/research/ratings/{sym}": "HIT-ONLY: the leader's kept answer until its research_rat entry expires; a fund "
                                   "(answered per request from the index) always hands off",
    "/api/research/ownership/{sym}": "HIT-ONLY, BOUNDED: the leader's kept answer for at most OWNERSHIP_KEPT_S (60 s), "
                                     "never its 12 h record's life: its short interest block and overlays are read "
                                     "per request from the leader's memory",
    "/api/bars-history/{ticker}": "PROXY-ONLY: require_bars_access (DB) + a plain stock's sealed history from the bars "
                                  "worker (async httpx, this process's own breaker and history limiter); a currency "
                                  "pair, a market indicator, breadth, a Pine seed or a worker failure hands off (the "
                                  "leader composes those from its stores / serves the shallow fallback)",
    "/api/signature/columns": "HIT-ONLY: require_paid (DB) + an RS answer already built (rs_provider peek mode: memory, "
                              "then the shared rs_store, the leader's own TTL / age bounds); a miss, a bars read or a "
                              "non-RS definition hands off (the leader computes)",
    "/api/signature/columns-batch": "HIT-ONLY, ALL OR NOTHING: every ask an already built RS answer (peek mode), else "
                                    "the WHOLE batch hands off: a follower never answers a partial or stale set",
    "/api/live-prices": "HIT-ONLY: get_current_user (DB) + every ticker's row from the shared quote store "
                        "(api/services/shared_quotes.py), written by the LEADER when it fetched them, within the same "
                        "15 s its own cache keeps them plus LIVE_PRICES_FOLLOWER_GRACE_S (5 s; the stale ones are then "
                        "fetched on the leader behind the answer, alerts and all); kill cookies + no-store as the leader "
                        "sets them. A 400, a "
                        "breadth pseudo-ticker or any missing / stale row hands off: the leader fetches (one "
                        "_MASSIVE_SEM), publishes, and runs the price-alert check (alerts never run on a follower)",
    # ── ⭐ (2026-12-23) COINS. Only a path shaped like a pair is tried here (COIN_ONLY); a stock's bars are the leader's
    #    as before, without a pass through this process's app ──
    "/api/bars/{ticker}": "HIT-ONLY, COINS ONLY: crypto_mirror.bars_ok (the leader's live prices, read from RAM, the "
                          "coin's own files and the recorder's journal; asks no vendor, starts no job, names what is due "
                          "to the leader); a feed that is not current, a copy with a hole, a scroll-back past the "
                          "oldest bar held or any other symbol hands off. Rail: tests/test_crypto_mirror.py",
    "/api/crypto/quote/{symbol}": "HIT-ONLY: crypto_mirror.quote_ok, the same stores: a quote the leader read within "
                                  "4 minutes with the live price laid over it; else hands off",
    "/api/stream/coins": "names of coins whose price changed, from the leader's live prices read from RAM (crypto_push, "
                         "crypto_mirror.sync); asks no vendor, starts no job; its listeners are this process's own pages",
    "/api/crypto/pairs": "with symbol=: the pair list's file and the site's tickers, one lookup; the whole list (it "
                         "ranks by a market read) hands off",
    "/api/single-stock-etfs/{symbol}": "require_paid (DB) + ss.read_family: a read-only SQLite read every time, no "
                                       "_LOOKUP_CACHE (so no rebuild lag) and no self-heal; unreadable hands off",
    # ── ⭐ (2026-12-24) THE SCREENER'S FIRST OPEN. Every one of its requests went to the leader, so an evening of
    #    background work there held up a member's first list (45 opens: 2.1 s in the middle, 15.6 s at worst). Its scans
    #    are POSTs (READ_POSTS below). Rail: tests/test_screener_follower.py ──
    "/api/screener/saved-screens": "the member's saved screens in SQLite + the starters in code; the RS caution line, the "
                                   "first-night line and the RS alert toggle are rows of screener.db read per request: "
                                   "nothing in memory",
    "/api/screener/grammar": "the grammar as code (grammar.describe): the field registry and env flags, the same in "
                             "every process",
    # (2026-12-28) after a restart the leader took 3 to 30 s over the filters' names while followers ran scans in 0.2 s
    "/api/screener/meta": "the filter registry as code + the ranges and choices the leader measures and saves beside "
                          "screener.db (screener/distribution.py) + the member's own lists and scans, SQLite rows read per "
                          "request. Rows newer than the saved copy: the copy is served and the leader is left a note "
                          "(screener/shared_state.py). No copy at all hands off",
    "/api/screener/on-lists": "the ready-made lists' own scans over screener.db, worked out when the rows or the live sweep "
                              "moved and kept up to a minute in this process (screener/on_lists.py); the two facts of a scan "
                              "below, either one missing hands off",
}

#: ⭐ (2026-12-24) A POST THAT ONLY READS: a screen to run is sent in a body because it does not fit an address. Template
#: -> why a FOLLOWER answers it as the leader would, by the same rule as FOLLOWER_ROUTES. ⛔ Never a route that writes,
#: starts a job or asks a vendor. The follower keeps the body it read, so a hand-off sends the leader the same request.
_SCAN = ("screener.db + the member's own lists in auth.db, read per request; the two facts only the leader holds come from "
         "screener/shared_state.py (the live sweep's receipt, in RAM) and the buyout set the leader saves to the volume; "
         "either one missing hands off (query.another_process_must_answer)")
READ_POSTS: dict[str, str] = {
    "/api/screener/scan": _SCAN,
    "/api/screener/scan/batch": _SCAN,
    "/api/screener/analyze": "the same reads as a scan, grouped in SQL: " + _SCAN,
    "/api/screener/count/batch": "the same reads as a scan, counted; its 60 s count cache is per process and keyed on "
                                 "the member and the snapshot: " + _SCAN,
}
#: The biggest body a follower keeps. A bigger or endless one goes straight on to the leader.
READ_POST_MAX_BODY = 256 * 1024

#: Templates a follower tries only for a symbol shaped like a coin pair (the last part of the path).
COIN_ONLY = frozenset({"/api/bars/{ticker}", "/api/crypto/quote/{symbol}"})

#: Routes of the same burst that STAY on the leader, and why (the census rail keeps the two lists disjoint). Vetted
#: 2026-11-29; a change to one of these handlers is what would move it, never a wish to spread more load.
NOT_ON_FOLLOWER: dict[str, str] = {
    "/api/maintenance": "returns api.main._MAINTENANCE_MODE, a module global the admin toggle sets on the leader",
    "/api/alerts": "the ephemeral alert feed is an in-process cache written by the leader's engines and pushes",
    "/api/breadthpack/manifest": "breadth_pack._state is built in memory by the leader's breadth warmer",
    "/api/breadthpack/{version}/{idx}": "the same in-memory breadth_pack state",
    "/api/user-definitions": "definition_recheck._NOTICES is a no-TTL memo invalidated only by the leader's recheck job",
    "/api/watchlists/flagged": "VENDOR-ON-MISS: warm_bars_async provider fetches on a per-process pool",
    "/api/watchlists/{wl_id}": "VENDOR-ON-MISS: warm_bars_async provider fetches on a per-process pool",
    "/api/bars-today-pack": "VENDOR-ON-MISS: a whole-market Massive snapshot per process per 15 s",
    "/api/etf/symbols": "VENDOR-ON-MISS: a cold paginated Massive ETF listing per process",
    # ── 2026-11-30 audit of the next most-requested GETs (web-front's logs, the open): stay on the leader ──
    "/api/r/chart-settings": "_check_token's _rate_limit counts hits in an in-process list: a follower would double "
                             "the render routes' per-minute budget",
    "/api/research/compare/{sym}/{comparator}": "composes two symbols' estimates, fundamentals and ratings per request "
                                                "from several cache entries: no one expiry to keep the answer by",
    "/api/research/analyst-ratings/{sym}": "its answer is re-shaped from the analyst_grades entry on every request: no "
                                           "entry holds its content, so none can vouch for how long it stays true",
}

#: ⭐ THE LONG-LIVED FEEDS: GET event streams that never end on their own. Only THESE end at the shutdown signal
#: (`guard_drain`), so a deploy's drain is not held to its full grace by them; the EventSource reconnects with its own
#: backoff. ⛔ A FINITE answer stream (an agent turn, AI search, a notebook ask, writing help, the Compass coach) is
#: NOT here: it keeps the grace to finish its answer. Route templates, matched like FOLLOWER_ROUTES (the census rail in
#: tests/test_web_drain_503.py refuses an entry that is not a GET route of web or of the flow read proxy's prefixes); a
#: POST is never a feed.
FEED_ROUTES: dict[str, str] = {
    "/api/stream/prices": "the live price feed (stream.py); the SPA reconnects and falls back to REST polling",
    "/api/stream/bars": "the live bar feed (stream.py); the chart reconnects and re-merges by (ticker, tf, ts)",
    "/api/stream/quotes": "the quote feed (quote_stream.py)",
    "/api/stream/coins": "a coin's price changed (crypto_stream.py); the page asks on its own clock until it reconnects",
    "/api/stream/time-and-sales/{sym}": "the time & sales tape (time_and_sales.py)",
    "/api/live/massive/stream": "the flow tape (massive_stream_router.py, or flow_proxy's passthrough)",
    "/api/live/massive/curated-stream": "the curated flow tape (massive_stream_router.py)",
    "/api/live/massive/chain-stream/{sym}": "the live options-chain quotes (live_chain_stream.py)",
    "/api/trade-exchange-news/stream": "Trade Exchange News (trade_exchange_news.py)",
    "/api/community/chat/stream": "the Floor live chat (community.py); messages are stored, the stream only pushes",
}


def is_feed(method: str, path: str) -> bool:
    """True iff (method, path) is one of the long-lived FEED_ROUTES: a read method AND a path that a listed template
    matches. ⛔ Matched against the templates THEMSELVES, not against whichever route serves the path: with the flow
    read proxy on (api/flow_proxy.py), the tape is served by the catch-all `/api/live/massive/{path:path}`."""
    if method not in READ_METHODS:
        return False
    from starlette.routing import Match
    scope = {"type": "http", "method": "GET", "path": path, "root_path": ""}
    return any(r.matches(scope)[0] == Match.FULL for r in _feed_matchers(tuple(FEED_ROUTES)))


@functools.lru_cache(maxsize=4)
def _feed_matchers(templates: tuple):
    from starlette.routing import Route

    async def _never(request):                              # a matcher only; never called
        raise RuntimeError("feed matcher")
    return tuple(Route(t, _never, methods=["GET"]) for t in templates)


#: ⭐ (2026-12-01) A FOLLOWER-served route's "not mine" answer (route_lanes.serve_split: a cache miss or a stale entry).
#: The follower branch of WebRoleMiddleware swallows that answer and hands the SAME request to the leader, which
#: answers it as the single process would. Hop-by-hop below, so it can never reach a member in either direction.
HAND_OFF_HEADER = b"x-web-hand-to-leader"
#: Set by the follower on the request it re-sends after a hand-off: the follower's own pass through the app already
#: spent the member's route-policy budget, so the leader must not spend it again (rate_limit_policy honours it only
#: on a request that arrived through the token-gated loopback port, `web_roles.LOOPBACK_SCOPE_KEY`).
HANDED_HEADER = b"x-web-handed"
#: Hop-by-hop headers (RFC 9110 7.6.1) plus our own marker: never forwarded in either direction.
HOP_BY_HOP = frozenset({b"connection", b"keep-alive", b"proxy-authenticate", b"proxy-authorization", b"proxy-connection",
                        b"te", b"trailer", b"transfer-encoding", b"upgrade", b"x-web-hop", HAND_OFF_HEADER, HANDED_HEADER,
                        web_roles.TOKEN_HEADER})
SERVED_BY = b"x-web-served-by"
#: The shed's detail (`_shed`). Equal to the SPA's RESTARTING_MESSAGE (app/src/lib/retryAfter503.js; railed).
SHED_DETAIL = "Server restarting, try again in a moment"
#: Methods a follower may answer itself (still only for an allowlisted template).
READ_METHODS = frozenset({"GET", "HEAD"})

#: How long an idle hand-off connection is kept for the next request. It must be SHORTER than the leader loopback's
#: own idle limit (uvicorn's `timeout_keep_alive`, 5 s; `web_roles.start_leader_loopback`). With the two equal (httpx's
#: default is also 5 s), both sides let go of a connection in the same instant, and a request written in that instant
#: lands on a connection the leader has just closed: `ReadError` / "Server disconnected" ⇒ the member's 503
#: "leader-unreachable" while the leader was up (2026-12-21, /api/breadth-monitor/live at +729 s and /api/movers at
#: +864 s after a deploy, when a busy leader's loop closes idle sockets late). The same margin as front_app's
#: UPSTREAM_KEEPALIVE_EXPIRY_S; tests/test_web_handoff_keepalive.py reads the leader's limit and requires it.
HANDOFF_KEEPALIVE_EXPIRY_S = 2.0
#: A GET/HEAD whose pooled connection turned out closed is sent ONCE more on a new connection. "1" (default) on;
#: "0" / "off" / "false" = answer the 503 at once, as before. Never another method, never a refused connect.
STALE_RETRY_ENV = "WEB_HANDOFF_STALE_RETRY"

_client_box: dict = {}


def _stale_retry_enabled() -> bool:
    return (os.environ.get(STALE_RETRY_ENV) or "1").strip().lower() not in ("0", "off", "false", "no")


def _stale_connection_error(e: BaseException) -> bool:
    """A pooled connection the leader had already closed: the request never got an answer, and a new connection
    will. A refused or timed-out connect is NOT this (the leader is down or swamped): no retry for those."""
    import httpx
    return isinstance(e, (httpx.RemoteProtocolError, httpx.ReadError, httpx.WriteError))


def _client():
    c = _client_box.get("c")
    if c is None:
        import httpx
        # ⛔ A cookie jar that keeps NOTHING: every member's Set-Cookie passes through this client.
        jar = CookieJar(policy=DefaultCookiePolicy(allowed_domains=[]))
        c = httpx.AsyncClient(cookies=jar, follow_redirects=False, trust_env=False,
                              timeout=httpx.Timeout(connect=2.0, read=None, write=30.0, pool=5.0),
                              limits=httpx.Limits(max_connections=1024, max_keepalive_connections=128,
                                                  keepalive_expiry=HANDOFF_KEEPALIVE_EXPIRY_S))
        _client_box["c"] = c
    return c


async def aclose() -> None:
    c = _client_box.pop("c", None)
    if c is not None:
        try:
            await c.aclose()
        except Exception:                                   # noqa: BLE001
            pass


def _template_of(app, method: str, path: str):
    """The route template the app's router matches for (method, path), or None. Cached per process."""
    return _template_cached(id(app), app, method, path)


@functools.lru_cache(maxsize=8192)
def _template_cached(_app_id, app, method: str, path: str):
    from starlette.routing import Match
    scope = {"type": "http", "method": method, "path": path, "root_path": ""}
    for route in getattr(app, "routes", ()):
        try:
            match, _ = route.matches(scope)
        except Exception:                                   # noqa: BLE001
            continue
        if match == Match.FULL:
            return getattr(route, "path", None)
    return None


def follower_serves(app, method: str, path: str) -> bool:
    """True iff a follower answers (method, path) itself: a read method AND an allowlisted route template AND no
    published maintenance window (during one the leader answers everything, so its 503 reaches every member). A POST
    only when its own template is one of READ_POSTS: a GET entry never lets a write through."""
    if method == "POST":
        return _template_of(app, "POST", path) in READ_POSTS and not web_roles.maintenance_on()
    if method not in READ_METHODS:
        return False
    template = _template_of(app, "GET", path)
    if template not in FOLLOWER_ROUTES:
        return False
    if template in COIN_ONLY:
        from api.services import crypto_mirror
        if not crypto_mirror.shaped(path.rsplit("/", 1)[-1]):
            return False
    return not web_roles.maintenance_on()


async def _read_ahead(receive, limit: int):
    """(the body's messages as they came, whether that is the whole body). Stops at `limit` bytes."""
    kept, size = [], 0
    while True:
        m = await receive()
        kept.append(m)
        size += len(m.get("body", b""))
        if m["type"] == "http.disconnect" or not m.get("more_body", False):
            return kept, True
        if size > limit:
            return kept, False


def _again(kept: list, receive):
    """A `receive` that gives `kept` first and then whatever still comes: the same request, readable once more."""
    left = iter(kept)

    async def one():
        for m in left:
            return m
        return await receive()
    return one


def _asks_the_leader(scope) -> bool:
    """`/api/health?leader=1`: the LEADER answers (review of #3466, F1), for a monitor that must see the leader itself
    (dead or GIL-stuck), while plain /api/health stays the follower's fast liveness answer."""
    if scope.get("path") != "/api/health":
        return False
    from urllib.parse import parse_qs
    q = parse_qs((scope.get("query_string") or b"").decode("latin-1"))
    return (q.get("leader") or [""])[-1] in ("1", "true", "yes")


class WebRoleMiddleware:
    """Pure ASGI (never BaseHTTPMiddleware: it buffers, and the tape and the price feed are SSE)."""

    def __init__(self, app, route_app=None):
        self.app = app
        #: The app whose route table names the templates (the FastAPI instance; tests may pass their own).
        self.route_app = route_app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        role = web_roles.role()
        route_app = self.route_app or scope.get("app")

        def feed() -> bool:                 # asked only when an answer starts as an event stream
            return is_feed(scope.get("method", ""), scope.get("path", ""))

        if role == "solo":
            await guard_drain(self.app, scope, receive, send, is_feed=feed)
            return
        if role == "follower" and (not follower_serves(route_app, scope.get("method", ""), scope.get("path", ""))
                                   or _asks_the_leader(scope)):
            await proxy_to_leader(scope, receive, send, is_feed=feed)
            return
        kept = None
        if role == "follower" and scope.get("method") == "POST":
            kept, whole = await _read_ahead(receive, READ_POST_MAX_BODY)
            if not whole:
                await proxy_to_leader(scope, _again(kept, receive), send, is_feed=feed)
                return
        tag = web_roles.served_by().encode()
        handed = False
        follower = role == "follower"

        async def send_tagged(message):
            nonlocal handed
            if handed:
                return                                      # the rest of the swallowed hand-off answer
            if message.get("type") == "http.response.start":
                if follower and any(k.lower() == HAND_OFF_HEADER for k, _ in message.get("headers", ()) or ()):
                    handed = True                           # "not mine": the leader answers this request instead
                    return
                message = dict(message)
                message["headers"] = [*message.get("headers", ()), (SERVED_BY, tag)]
            await send(message)

        await guard_drain(self.app, scope, receive if kept is None else _again(kept, receive), send_tagged, is_feed=feed)
        if handed:
            await proxy_to_leader(scope, receive if kept is None else _again(kept, receive), send, is_feed=feed, handed=True)


def hand_off_response():
    """The answer a follower-served route gives for "let the leader answer this" (route_lanes.serve_split)."""
    from starlette.responses import Response
    return Response(status_code=204, headers={HAND_OFF_HEADER.decode(): "1", "cache-control": "no-store"})


async def _shed(send, why: str) -> None:
    # ⭐ The detail is what a client that does not retry shows the member (AuthContext shows it on sign-in): say what
    # is true. The SPA's sign-in / sign-out ride it first (app/src/lib/retryAfter503.js).
    body = json.dumps({"detail": SHED_DETAIL, "reason": why}).encode()
    await send({"type": "http.response.start", "status": 503,
                "headers": [(b"content-type", b"application/json"), (b"retry-after", b"2"),
                            (b"content-length", str(len(body)).encode()), (b"cache-control", b"no-store")]})
    await send({"type": "http.response.body", "body": body, "more_body": False})


async def _shed_shielded(send, why: str) -> None:
    """The 503, sent from a task that is being cancelled: shielded, so a second cancel cannot cut it in half; a
    client that has gone away (or a send that fails) ends it quietly."""
    try:
        await asyncio.shield(_shed(send, why))
    except BaseException:                                   # noqa: BLE001 - nothing more can be told to this client
        pass


def _is_event_stream(message) -> bool:
    for k, v in message.get("headers", ()) or ():
        if k.lower() == b"content-type" and v.lower().startswith(b"text/event-stream"):
            return True
    return False


async def guard_drain(app, scope, receive, send, why: str = "draining", is_feed=None) -> None:
    """Run `app`; when the server CANCELS it (uvicorn's graceful-shutdown timeout) before it started its response,
    answer 503 + Retry-After: 2 + no-store instead of uvicorn's 500, then re-raise the cancellation.

    ⭐ A FEED ENDS AT THE SHUTDOWN SIGNAL (`web_roles.shutdown_event`): an answer that starts as an event stream AND
    for which `is_feed()` says yes (FEED_ROUTES) has its handler cancelled at that moment (its generator's `finally`
    runs) and the response closed cleanly, so uvicorn's drain is not held to its full grace by it. The EventSource
    reconnects with its own backoff. Every other answer, a finite answer stream included, keeps the grace."""
    started = False
    ending = False
    watcher = None
    me = asyncio.current_task()

    async def end_at_shutdown(ev):
        nonlocal ending
        await ev.wait()
        ending = True
        me.cancel()

    async def tracked(message):
        nonlocal started, watcher
        if message.get("type") == "http.response.start":
            started = True
            ev = web_roles.shutdown_event()
            if (ev is not None and me is not None and watcher is None and is_feed is not None
                    and _is_event_stream(message) and is_feed()):
                watcher = asyncio.ensure_future(end_at_shutdown(ev))
        await send(message)

    try:
        await app(scope, receive, tracked)
    except asyncio.CancelledError:
        if ending:
            # Our own cancel: this stream ended at the shutdown signal. Close it as a complete answer.
            if hasattr(me, "uncancel") and me.cancelling():
                me.uncancel()
            try:
                await send({"type": "http.response.body", "body": b"", "more_body": False})
            except Exception:                               # noqa: BLE001 - the client already went away
                pass
            return
        if not started:
            _log.warning("[web-roles] %s %s cancelled before its answer started (shutdown drain): 503",
                         scope.get("method", ""), scope.get("path", ""))
            await _shed_shielded(send, why)
        raise
    finally:
        if watcher is not None and not watcher.done():
            watcher.cancel()


async def proxy_to_leader(scope, receive, send, port: int | None = None, is_feed=None, handed: bool = False) -> None:
    """Stream this request to the leader's loopback port and its answer back. Never raises to the server, except
    the server's own cancellation, which first answers a retryable 503 when the answer had not started. A relayed
    FEED (`is_feed`, as in guard_drain) ends at this process's shutdown signal."""
    disconnected = asyncio.Event()
    started = False

    async def tracked(message):
        nonlocal started
        if message.get("type") == "http.response.start":
            started = True
        await send(message)

    try:
        await _hand_off(scope, receive, tracked, port, disconnected, is_feed, handed)
    except asyncio.CancelledError:
        if not started and not disconnected.is_set():
            _log.warning("[web-follower] hand-off cancelled before the leader's answer started (shutdown drain): 503")
            await _shed_shielded(send, "draining")
        raise


async def _hand_off(scope, receive, send, port, disconnected: asyncio.Event, is_feed=None, handed: bool = False) -> None:
    import httpx
    port = web_roles.LEADER_PORT if port is None else port
    raw_path = scope.get("raw_path") or scope.get("path", "/").encode()
    qs = scope.get("query_string") or b""
    url = httpx.URL(scheme="http", host="127.0.0.1", port=port, raw_path=raw_path + (b"?" + qs if qs else b""))
    headers = [(k, v) for k, v in scope.get("headers", ()) if k.lower() not in HOP_BY_HOP]
    headers.append((b"x-web-hop", ("follower-%d" % os.getpid()).encode()))
    # ⛔ The leader's loopback port refuses a request without the current leader's token (web_roles.LoopbackTokenGate);
    # a client's own x-web-leader-token was dropped above with the hop-by-hop headers, so it can never be replayed.
    headers.append((web_roles.TOKEN_HEADER, web_roles.leader_token().encode()))
    if handed:
        headers.append((HANDED_HEADER, b"1"))
    has_body = any(k.lower() == b"content-length" and v.strip() not in (b"", b"0") for k, v in headers)
    has_body = has_body or any(k.lower() == b"transfer-encoding" for k, _ in scope.get("headers", ()))
    if handed and scope.get("method", "GET") in READ_METHODS:   # a handed POST brings its kept body along (_again)
        # ⛔ (review of #3542, N1) A hand-off re-sends a GET the follower ALREADY ran: whatever body it carried was
        # either read there or never will be, so re-streaming it from `receive` would wait for the client to
        # disconnect. The leader gets the request without a body (these are bodiless GET reads).
        has_body = False
        headers = [(k, v) for k, v in headers if k.lower() != b"content-length"]
    body_done = asyncio.Event()

    async def body():
        while True:
            m = await receive()
            if m["type"] == "http.disconnect":
                disconnected.set()
                break
            chunk = m.get("body", b"")
            if chunk:
                yield chunk
            if not m.get("more_body", False):
                break
        body_done.set()

    if not has_body:
        body_done.set()
    method = scope.get("method", "GET")
    req = httpx.Request(method, url, headers=headers, content=body() if has_body else None)
    try:
        resp = await _client().send(req, stream=True)
    except Exception as e:                                  # noqa: BLE001 - unreachable leader, refused, reset
        resp = None
        if (method in READ_METHODS and not disconnected.is_set() and _stale_connection_error(e)
                and _stale_retry_enabled()):
            # ⭐ The pooled connection was one the leader had just closed (see HANDOFF_KEEPALIVE_EXPIRY_S): the
            # request never reached an answer, so the same read goes once more, on a new connection. Only GET/HEAD:
            # never a sign-out, a sign-in or any other write, which could have reached the leader before the close.
            _log.info("[web-follower] hand-off met a closed connection (%s): sent again", type(e).__name__)
            try:
                resp = await _client().send(httpx.Request(method, url, headers=headers), stream=True)
            except Exception as e2:                         # noqa: BLE001 - the leader really is unreachable
                e = e2
        if resp is None:
            _log.warning("[web-follower] hand-off to 127.0.0.1:%d failed: %s", port, type(e).__name__)
            if not disconnected.is_set():
                await _shed(send, "leader-unreachable")
            return

    async def watch_disconnect():
        await body_done.wait()
        if disconnected.is_set():
            return
        while True:
            m = await receive()
            if m["type"] == "http.disconnect":
                disconnected.set()
                return

    stream_started = asyncio.Event()

    async def end_at_shutdown():
        # ⭐ A relayed SSE stream ends at THIS process's shutdown signal too (see guard_drain); any other answer runs on.
        ev = web_roles.shutdown_event()
        if ev is None:
            await asyncio.Event().wait()
        await ev.wait()
        await stream_started.wait()

    async def relay():
        start = {"type": "http.response.start", "status": resp.status_code,
                 "headers": [(k, v) for k, v in resp.headers.raw if k.lower() not in HOP_BY_HOP]}
        await send(start)
        if is_feed is not None and _is_event_stream(start) and is_feed():
            stream_started.set()
        try:
            async for chunk in resp.aiter_raw():
                if chunk:
                    await send({"type": "http.response.body", "body": chunk, "more_body": True})
        except Exception as e:                              # noqa: BLE001 - the leader went away mid-answer
            _log.warning("[web-follower] hand-off stream from the leader ended early: %s", type(e).__name__)
        await send({"type": "http.response.body", "body": b"", "more_body": False})

    relay_task = asyncio.ensure_future(relay())
    watch_task = asyncio.ensure_future(watch_disconnect())
    end_task = asyncio.ensure_future(end_at_shutdown())
    ended_at_shutdown = False
    try:
        # ⛔ A member who closes an SSE tab must close the leader's stream too: uvicorn drops a send to a closed
        # client silently, so without the watch the relay would read the leader's stream forever.
        await asyncio.wait({relay_task, watch_task, end_task}, return_when=asyncio.FIRST_COMPLETED)
        ended_at_shutdown = end_task.done() and not relay_task.done() and not disconnected.is_set()
    finally:
        for t in (relay_task, watch_task, end_task):
            if not t.done():
                t.cancel()
        for t in (relay_task, watch_task, end_task):
            try:
                await t
            except BaseException:                           # noqa: BLE001 - cancelled / already reported
                pass
        await resp.aclose()
    if ended_at_shutdown:
        try:
            await send({"type": "http.response.body", "body": b"", "more_body": False})
        except Exception:                                   # noqa: BLE001 - the client already went away
            pass

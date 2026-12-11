"""Let the member's own browser keep a reference answer for a while.

WHY. A ticker change asks for the same reference facts every time: is it delisted, its IPO day,
its single-stock ETFs, its name and sector, its earnings markers. Measured 2026-11-13 (Cloudflare,
real members): these per-ticker reads were about a quarter of all requests reaching `web` and about
40% of its time, and each symbol was asked for about five times. No `/api/*` answer carried a
`Cache-Control`, so every pop-out window, every reload and every return to a symbol went back to
the server for a fact that had not changed.

WHAT. `allow(response, seconds)` sets `Cache-Control: private, max-age=N`. `private` means only the
member's own browser may keep it: Cloudflare and any shared cache must not, so a paid answer never
reaches another person. The browser then answers a repeat `fetch` itself until the time is up.

RULES for a handler that calls it:
  * only for a fact that is the same for every entitled member and is not edited by the member;
  * only for a COMPLETE answer. An empty, "not resolved yet" or failed answer is never marked, so
    the next ask goes to the server and can get the real one;
  * the time is no longer than the page already goes without asking again inside one window.

THE EDGE (2026-12-01, edge/bars-edge-router/reference.js). For an ENTITLED member the Worker keeps a marked answer in
Cloudflare's cache too, keyed by URL (and, for a paid route, by the member's signed gate class): the answer takes no
member input, so it is the same for every member the gate admits. `edge_stale` (2026-12-11; only with `REFERENCE_EDGE_SWR` on) asks that Worker to keep
serving its copy that many seconds PAST `max-age` while it refreshes it in the background (`stale-while-revalidate=S`):
67-74% of its lookups were finding an expired copy. The Worker caps the window per route and removes the directive
before any browser sees it; a stale copy reaches a browser with `max-age=0`.

Kill switch: `REFERENCE_CACHE_ENABLED=0` (unset or anything else = on). Off, no header is set and
every answer is byte-for-byte what it was.
"""
from __future__ import annotations

import os

SWITCH = "REFERENCE_CACHE_ENABLED"
#: (2026-12-11) The edge stale window rides only when this is on ("1"/"true"/"on"/"yes"; DEFAULT OFF). A web deploy promotes
#: on its own schedule, and the Worker before reference.js's stale window passes the origin's Cache-Control to browsers
#: verbatim: so the window is armed only AFTER that Worker is live (edge/bars-edge-router/README.md). Off, every header
#: is byte-identical to what it was before the window existed.
EDGE_SWR_SWITCH = "REFERENCE_EDGE_SWR"
_ON = frozenset({"1", "true", "on", "yes"})
_OFF = frozenset({"0", "false", "no", "off"})

#: Seconds, per fact. Each is at or under the time the page already waits before re-asking.
DELISTED_S = 3600          # the registry changes only with a release; the page holds it for 1 h
TICKER_IPO_FINAL_S = 86400  # a FINAL first-trade day does not change
SINGLE_STOCK_ETFS_S = 300  # the server holds a family for 600 s; the page for 5 min
TICKER_META_S = 300        # name, sector, industry, primary theme
CHART_MARKERS_S = 600      # earnings, splits and dividends history; the server holds it for 12 h
RESEARCH_SNAPSHOT_S = 300   # ratings + fundamentals; the server holds a fresh one 30 min and refreshes stale ones

#: Seconds the EDGE may serve its copy past `max-age` while one background refresh runs (stale-while-revalidate). SHORT
#: where the answer moves intraday (the snapshot's market cap, the meta), LONG where it changes with a release or a
#: filing. Each is at or under the Worker's per-route `staleCapS` (railed in tests/test_edge_reference_reads.py).
TICKER_META_EDGE_STALE_S = 300
RESEARCH_SNAPSHOT_EDGE_STALE_S = 300
SINGLE_STOCK_ETFS_EDGE_STALE_S = 600       # the server itself holds a family 600 s
CHART_MARKERS_EDGE_STALE_S = 43200         # the server itself holds the history 12 h
DELISTED_EDGE_STALE_S = 86400              # the registry changes only with a release
TICKER_IPO_EDGE_STALE_S = 604800           # a FINAL first-trade day does not change


def enabled() -> bool:
    return (os.environ.get(SWITCH) or "1").strip().lower() not in _OFF


def edge_swr_enabled() -> bool:
    return (os.environ.get(EDGE_SWR_SWITCH) or "").strip().lower() in _ON


def allow(response, seconds: int, edge_stale: int = 0) -> None:
    """Mark `response` as keepable by the member's own browser for `seconds`, and the edge's entitled copy for
    `edge_stale` more seconds while it refreshes (0: no stale window). Never raises."""
    try:
        if response is not None and seconds > 0 and enabled():
            cc = "private, max-age=%d" % int(seconds)
            if edge_stale and int(edge_stale) > 0 and edge_swr_enabled():
                cc += ", stale-while-revalidate=%d" % int(edge_stale)
            response.headers["Cache-Control"] = cc
    except Exception:
        pass

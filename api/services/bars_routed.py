"""Which store a chart read for a symbol is answered from: this pod's own, or the bars tier's.

Its own module because both the Discord warm (`discord_interactions.page_bars_read_here`, which has the history) and the
intraday freshness watchdog (`bars_continuous_audit`) ask it. The watchdog is on bars-api's import graph, and importing
the Discord module from there put its unpinned threads in the scope of `tools/bars_spawn_census.py` (2026-12-22)."""
from __future__ import annotations

import os


def read_here(sym: str) -> bool:
    """True when `/api/bars` for `sym` is served by THIS pod's store. Any error answers True."""
    try:
        if not os.environ.get("BARS_ORIGIN_URL", "").strip():
            return True
        if float(os.environ.get("BARS_PROXY_PCT", "0")) < 100:
            return True
        from api.routers import bars as bars_router
        return not bars_router._bars_proxy_should_route(sym, 0)
    except Exception:  # noqa: BLE001
        return True

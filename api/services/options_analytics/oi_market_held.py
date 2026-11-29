"""READ ONLY: the bare OIC market lists (gap audit N-A4) as `oi_market` already holds them.

The OIC MARKET route (`GET /api/options-screener/oi-market`) answers `oi_market.market_change`, which asks `oi_change` for
the pair of log files (preparing it when none is held: a listing and up to two downloads) and STARTS one background scan
when the lists for that pair are not held. A reader that must never cause that work (the UCT Agent's
`options.oiChangeMarket` data kind) reads through `held_market()` instead: the lists the module holds, for whatever pair
they were built from, or nothing. It never prepares a pair, never starts or waits on a build and changes no state.

It lives beside the service and not inside it, so the service's own calls are unchanged.
"""
from __future__ import annotations

from typing import Optional

from api.services.options_analytics import oi_market as svc


def held_market(view: str, side: str) -> tuple[Optional[dict], str]:
    """READ ONLY: `(answer, how)`. `how` is `held` (the route's own `ok` fields for the lists held), `failed` (the last
    build failed and nothing is held; `error` names it) or `not_held`."""
    v, sd = svc.normalize(view, side)
    with svc._lock:
        got = svc._held
        failed = svc._failed
        building = svc._inflight is not None
    if got is None:
        if failed is not None:
            return {"error": failed[2]}, "failed"
        return None, "not_held"
    rows = got[v][sd]
    return {"view": v, "side": sd, "source": svc.oic.SOURCE, "max_rows": svc.MAX_ROWS, "status": "ok",
            "session": got["session"], "prior_session": got["prior_session"], "skipped_sessions": list(got["skipped_sessions"]),
            "rows": [dict(r) for r in rows], "shown": len(rows), "matched": got["matched"][v][sd],
            "underlyings": got["underlyings"], "compared": got["compared"], "new": dict(got["new"]), "gone": dict(got["gone"]),
            "volume_present": got["volume_present"], "volume_session": got["volume_session"], "built_at": got["built_at"],
            "refreshing": building}, "held"

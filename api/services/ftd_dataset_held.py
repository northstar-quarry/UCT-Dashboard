"""READ ONLY: one stock's SEC fails-to-deliver series (FTD) as this server already holds it.

The FTD route (`GET /api/research/ftd/{sym}`) answers `ftd_dataset.series(sym)`, which reads the local store only, but
opens it through `ftd_dataset._conn()`: that creates the data directory and the store file when they are missing, sets the
journal mode and creates the tables. A reader that must never cause work (the UCT Agent's `stock.failsToDeliver` data
kind, MD-1 §4.21) reads through `held_series()` instead: with no store file on this server it answers `not_held` before
anything is opened or created; with one, it is the route's own answer (`series(sym)`, whose table creation is then a
no-op). It never asks the SEC (the files are read by the scheduled ingest alone) and never writes a row.

It lives beside the service and not inside it, so the service's own calls are unchanged. A rail stores invented files
through the service's own ingest and checks this reader gives the route's own answer, and that no store is created when
there is none.
"""
from __future__ import annotations

import os
from typing import Optional


def held_series(sym: str) -> tuple[Optional[dict], str]:
    """READ ONLY: `(answer, how)` for one stock. `how` is `held` (the route's own answer: `ok`, `none_reported` or
    `not_ingested` in its `state`) or `not_held` (no store on this server). Never builds, never creates the store."""
    from api.services import ftd_dataset as svc
    s = (sym or "").upper().strip()
    if not s or not os.path.isfile(svc.db_path()):
        return None, "not_held"
    got = svc.series(s)
    return (dict(got), "held") if isinstance(got, dict) else (None, "not_held")


def held_market_list(rank: str = "shares") -> tuple[Optional[dict], str]:
    """READ ONLY: `(answer, how)` for the market list (`FTD MARKET`, gap audit N-A4): the route's own answer
    (`ftd_dataset.market_list`) when the newest ingested file's list is ALREADY worked out in the service
    (`ftd_dataset._market_held`), else nothing. `how` is `held` (`state` ok or none_reported), `not_ingested` (the store
    holds no ingested file yet) or `not_held` (no store, or the newest file's list not worked out yet). Never works the
    list out (the route does that on the request for a new file), never creates the store, never asks the SEC."""
    from api.services import ftd_dataset as svc
    if rank not in svc.MARKET_RANKS or not os.path.isfile(svc.db_path()):
        return None, "not_held"
    with svc._conn() as c:
        files = c.execute("SELECT name, state, first_date, last_date, fetched_at FROM ftd_file "
                          "WHERE state IN ('ok', 'count_mismatch') AND first_date IS NOT NULL ORDER BY name DESC").fetchall()
    if not files:
        return None, "not_ingested"
    name, state, first, last, fetched = files[0]
    with svc._market_lock:
        held = svc._market_held.get((name, fetched))
    if held is None:
        return None, "not_held"
    # the route's own composition (ftd_dataset.market_list), over the held list only: it can never reach the build
    out = {"source": svc.SOURCE, "rank": rank, "cap": svc.MARKET_CAP, "file": name, "period": {"from": first, "through": last},
           "fetched_at": fetched, "count_mismatch": state == "count_mismatch", "securities": held["securities"],
           "settle_dates": held["settle_dates"], "no_price": held["no_price"]}
    ranked = held[rank]
    total = held["securities"] if rank == "shares" else held["valued"]
    if not ranked:
        return {**out, "state": "none_reported", "rows": [], "total": total,
                "reason": f"no fails reported between {first} and {last}"}, "held"
    return {**out, "state": "ok", "rows": [dict(r) for r in ranked], "total": total, "cut": total > len(ranked)}, "held"

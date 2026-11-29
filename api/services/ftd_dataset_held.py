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
    """READ ONLY: `(answer, how)` for the market list (`FTD MARKET`, gap audit N-A4): the route's own composition
    (`ftd_dataset.market_list`) over the list the service ALREADY holds (`ftd_dataset._market_held`: the newest ingested
    file's, or the last file's while the newest one's builds), else nothing. `how` is `held` (`state` ok or
    none_reported; `refreshing` when the list held is an older file's), `not_ingested` (the store holds no ingested file
    yet), `failed` (the last build for the newest file failed and nothing is held) or `not_held` (no store, or no list
    built yet). Never starts the background build (`_market_start`, which the route and `warm()` call), never creates
    the store, never asks the SEC."""
    from api.services import ftd_dataset as svc
    if rank not in svc.MARKET_RANKS or not os.path.isfile(svc.db_path()):
        return None, "not_held"
    newest = svc._market_newest()
    if newest is None:
        return None, "not_ingested"
    key = (newest[0], newest[4])
    with svc._market_lock:
        held = svc._market_held.get(key)
        stale = None if held is not None else next(iter(svc._market_held.values()), None)
        failed = svc._market_failed if (svc._market_failed and svc._market_failed[0] == key) else None
    got = held or stale
    if got is None:
        return ({"error": failed[2]}, "failed") if failed is not None else (None, "not_held")
    first, last = got["first"], got["last"]
    out = {"source": svc.SOURCE, "rank": rank, "cap": svc.MARKET_CAP, "file": got["file"],
           "period": {"from": first, "through": last}, "fetched_at": got["fetched_at"],
           "count_mismatch": got["file_state"] == "count_mismatch", "securities": got["securities"],
           "settle_dates": got["settle_dates"], "no_price": got["no_price"], "refreshing": held is None}
    ranked = got[rank]
    total = got["securities"] if rank == "shares" else got["valued"]
    if not ranked:
        return {**out, "state": "none_reported", "rows": [], "total": total,
                "reason": f"no fails reported between {first} and {last}"}, "held"
    return {**out, "state": "ok", "rows": [dict(r) for r in ranked], "total": total, "cut": total > len(ranked)}, "held"

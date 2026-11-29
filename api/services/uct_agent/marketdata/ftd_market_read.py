"""MD-1 kind `market.failsToDeliver` (owner: terminal-data, data wave 15) — the market's biggest SEC fails to deliver, as held.

The biggest fails of the newest ingested SEC fails-to-deliver period across every security in the file: each security's
largest single-day balance in the period (shares, or that day's value), its newest balance and on how many of the period's
settlement dates it was listed. The Agent half of the bare FTD (`FTD MARKET`), over the answer of
`GET /api/research/ftd-market` (`api/services/ftd_dataset.py` `market_list`), with the route's own field names.

⛔ ONLY WHAT THE SERVER ALREADY HOLDS, NEVER A BUILD (MD-1 §5). The route starts the list's build (a scan of the whole file)
the first time it is asked for a newly ingested file, and its reader opens the store through a helper that creates
it when it is missing. This adapter reads through `ftd_dataset_held.held_market_list()`, which answers `not_held` when there
is no store or the newest file's list is not worked out yet, and otherwise composes the route's own answer from the held
list. Since master's #3100 the route never scans on the request either: it starts ONE background build per newest file
(and `ftd_dataset.warm()` does at boot); this read never starts it, and while it runs gives the older file's held list,
said (`refreshing`). provider_calls is always 0. A rail shows the route starting that build in the same state.

A BALANCE, NEVER A FLOW: each figure is the aggregate fails-to-deliver balance on one settlement date (the service's own
basis words), never a sum of days. A row without a price has no value, never 0, and is counted.

NOTHING HELD IS SAID, NEVER "NO FAILS": no store, no ingested file or no list worked out is `unavailable` with that reason;
a period with no fails reported is the service's own words for it, with the period.

THE ROUTE'S SWITCH IS RESPECTED EXACTLY: the route answers 404 unless FTD_DATASET_ENABLED is on; with it off this read is
`unavailable`, never an empty list.

TIME (MD-1 §3): `as_of` = the start of the Eastern day of the last settlement date the newest file covers, the data's own
date; never the time of the read. The SEC posts each half-month's file in the second half of the following period: said.
Every read is `historical`; the kind is DECLARED `periodic`.

MODEL-ISOLATED (ADR-005; when in doubt, isolate): the SEC's fails-to-deliver data is US government data, public domain;
the nearest row of docs/terminal-research/09-security-licensing-cost/licensing-register.md is T-83 (SEC EDGAR filings,
"A", public domain), which names EDGAR's filings and not these NSCC-derived files; the one row that mentions this store,
T-104, reads it only as a CUSIP-to-symbol input to the N-PORT fund index, and no row names a model lane for it. The narrower
rule is kept: no row of that register clears these figures for a model provider. Shown to the member only; the capability
is local-only.
"""
from __future__ import annotations

from typing import Any, Optional

from api.services.uct_agent.marketdata import envelope as env
from api.services.uct_agent.marketdata.short_interest import _day, _num, _whole, day_as_of

KIND = "market.failsToDeliver"
SOURCE = "sec-fails-to-deliver"
RANKS = ("shares", "value")                  # ftd_dataset.MARKET_RANKS (a rail pins the two)
DEFAULT_RANK = "shares"
DEFAULT_ROWS = 15
MAX_ROWS = 50                                # ftd_dataset.MARKET_CAP (a rail pins the two)
POINT_FIELDS = ("settle_date", "quantity", "price", "value")
ROW_FIELDS = ("symbol", "description", "days_listed", "peak", "peak_value", "latest")

NOTE_WHAT = ("the biggest fails to deliver across the market as UCT holds them for the FTD panel, from the SEC's "
             "fails-to-deliver file for {start} to {through} (NSCC's Continuous Net Settlement data), ranked by {rank}: each "
             "figure is one settlement date's aggregate balance of shares that failed to deliver, never a sum of days. Not "
             "advice")
NOTE_AS_OF = ("`as_of` is the last settlement date the newest file covers ({day}); it is never the time of the read, and "
              "this read never downloads a file or works the list out")
NOTE_LAG = ("the SEC posts each half-month's file in the second half of the following period, so the newest figure is "
            "some weeks old")
NOTE_CUT = ("{total} securities are ranked and the biggest {shown} are returned: the list is cut from the SMALL end")
NOTE_NO_PRICE = "{n} securities in the file carry no price, so they have no value (never 0) and are left out of the value ranking"
NOTE_MISMATCH = "the file {name} did not reconcile with its own row count and is kept, marked"
NOTE_NONE = "{reason}. That is not the same as no fails ever"
NOTE_NOT_INGESTED = ("no fails-to-deliver file has been ingested on this server yet, so nothing is stated. That is not the "
                     "same as no fails")
NOTE_SWITCHED_OFF = ("the fails-to-deliver data set is switched off on this server (its route answers nothing), so it is "
                     "not read. That is not the same as no fails")
NOTE_NOT_HELD = ("the market's fails-to-deliver list is not held on this server yet (it is worked out the first time FTD "
                 "is opened with no ticker after a new file arrives), and this read never works it out. That is not the "
                 "same as no fails. Open FTD in UCT, then ask again")
NOTE_FAILED = "the fails-to-deliver read failed; nothing is stated. That is not the same as no fails"
NOTE_REFRESHING = ("this is the list of the file before the newest one: the newest file's list is still being worked out "
                   "on the server, and this read never starts or waits for it")
NOTE_BUILD_FAILED = ("the last attempt to work out the market's fails-to-deliver list failed ({error}), and this read never "
                     "tries again. That is not the same as no fails")


def validate(params: dict) -> Optional[str]:
    """Pure parameter check, run by the gateway BEFORE admission. The kind takes no symbol."""
    if not isinstance(params, dict):
        return "the request must be an object"
    if params.get("rank", DEFAULT_RANK) not in RANKS:
        return "`rank` must be shares or value"
    n = params.get("rows", DEFAULT_ROWS)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_ROWS:
        return f"`rows` must be a whole number from 1 to {MAX_ROWS}"
    return None


def switched_on() -> bool:
    """The route's own switch (`ftd_dataset.is_enabled`, read per call)."""
    from api.services import ftd_dataset as svc
    return svc.is_enabled()


def held_answer(rank: str) -> tuple[Optional[dict], str]:
    """READ ONLY: (the route's own answer, how), WITHOUT working the list out or creating the store
    (`ftd_dataset_held.held_market_list`)."""
    from api.services import ftd_dataset_held as svc
    return svc.held_market_list(rank)


def _epoch_at(v: Any) -> Optional[str]:
    """The file's fetch time (the store keeps epoch seconds) as an MD-1 time, or None."""
    from datetime import datetime, timezone
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v <= 0:
        return None
    return env.utc_iso(datetime.fromtimestamp(v, timezone.utc))


def _point(p: Any) -> Optional[dict]:
    if not isinstance(p, dict) or not _day(p.get("settle_date")):
        return None
    return {"settle_date": p["settle_date"], "quantity": _whole(p.get("quantity")), "price": _num(p.get("price")),
            "value": _num(p.get("value"))}


def _row(r: Any) -> Optional[dict]:
    if not isinstance(r, dict) or not isinstance(r.get("symbol"), str) or not r["symbol"].strip():
        return None
    return {"symbol": r["symbol"].strip().upper()[:12], "description": str(r.get("description") or "")[:120] or None,
            "days_listed": _whole(r.get("days_listed")), "peak": _point(r.get("peak")),
            "peak_value": _point(r.get("peak_value")), "latest": _point(r.get("latest"))}


def read_ftd_market(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    why = validate(params)
    if why:
        return env.unavailable(KIND, params, SOURCE, why)
    rank, rows = params.get("rank", DEFAULT_RANK), params.get("rows", DEFAULT_ROWS)
    try:
        if not switched_on():
            return env.unavailable(KIND, params, SOURCE, NOTE_SWITCHED_OFF)
        got, how = held_answer(rank)
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    if how == "not_ingested":
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_INGESTED)
    if how == "failed":
        error = (got or {}).get("error") if isinstance((got or {}).get("error"), str) else "no reason recorded"
        return env.unavailable(KIND, params, SOURCE, NOTE_BUILD_FAILED.format(error=str(error)[:60]))
    if how != "held" or not isinstance(got, dict) or got.get("state") not in ("ok", "none_reported"):
        return env.unavailable(KIND, params, SOURCE, NOTE_NOT_HELD)
    try:
        period = got.get("period") if isinstance(got.get("period"), dict) else {}
        start, through = _day(period.get("from")), _day(period.get("through"))
        ranked = [x for x in (_row(r) for r in (got.get("rows") or [])) if x]
        shown = ranked[:rows]
        total = _whole(got.get("total"))
        total = total if total is not None and total >= len(ranked) else len(ranked)
        notes = [NOTE_WHAT.format(start=start or "a day it does not give", through=through or "a day it does not give",
                                  rank="the largest balance in shares" if rank == "shares" else "the largest balance's value"),
                 NOTE_AS_OF.format(day=through or "not given"), NOTE_LAG]
        if got.get("state") == "none_reported":
            notes.append(NOTE_NONE.format(reason=str(got.get("reason") or "no fails reported in the period")))
        if total > len(shown):
            notes.append(NOTE_CUT.format(total=total, shown=len(shown)))
        no_price = _whole(got.get("no_price")) or 0
        if no_price:
            notes.append(NOTE_NO_PRICE.format(n=no_price))
        if got.get("refreshing") is True:
            notes.append(NOTE_REFRESHING)
        if got.get("count_mismatch") is True:
            notes.append(NOTE_MISMATCH.format(name=str(got.get("file") or "the newest file")))
        data = {"rank": rank, "state": got.get("state"), "file": got.get("file") if isinstance(got.get("file"), str) else None,
                "period": {"from": start, "through": through}, "read_at": _epoch_at(got.get("fetched_at")),
                "basis": got.get("basis") if isinstance(got.get("basis"), str) else None,
                "count_mismatch": got.get("count_mismatch") is True, "securities": _whole(got.get("securities")),
                "settle_dates": _whole(got.get("settle_dates")), "no_price": no_price, "total": total, "refreshing": got.get("refreshing") is True,
                "rows": shown, "shown": len(shown), "cut": total > len(shown)}
    except Exception:  # noqa: BLE001
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    return env.make_envelope(KIND, params, status="ok", freshness="historical", as_of=day_as_of(through), source=SOURCE,
                             data=data, notes=notes, provider_calls=0,
                             coverage={"evaluated": total, "answered": len(shown), "dropped": max(0, total - len(shown)),
                                       "not_computable": 0})

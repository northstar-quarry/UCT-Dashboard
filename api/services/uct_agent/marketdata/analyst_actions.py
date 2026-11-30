"""MD-1 kind `analyst.actions` (owner: terminal-data, data wave 1) — analyst upgrades, downgrades and target changes.

Since v1.21 (gap audit N-A2, 2026-11-28) a thin adapter over the DATED store `UPDG` reads
(`api/services/analyst_history.py`, through `analyst_history_held.held_view`, the read behind
`GET /api/analyst-actions?date=...&full=1`): one day's FULL list, the Morning Wire's own and the nightly analyst pass's FMP
grades for that day, each item naming its `source`. With a `date`, exactly that day, or `unavailable` when the store holds
nothing for it (never a neighbouring day). No provider call, no write, and nothing is created: the store is read only when it
is already there.

WITH NO `date` (AUDIT #3108 (d), 2026-11-28: the OWNER's choice, ONE switch: `NO_DATE_DEFAULT` below):
  * "wire" (the DEFAULT in this module, the answer before v1.21): the latest morning wire's own list exactly as
    `GET /api/analyst-actions` serves it (`engine.get_analyst_actions()`: at most 12 upgrades, 12 downgrades and 15 price-target
    changes), no FMP grades. Its stub seam is `engine.get_analyst_actions` again (the wave 1 rails pin the kind there).
  * "full_day" (the alternative, as #3108 merged it): the latest wire's WHOLE day from the dated store, the wire's list plus
    the nightly pass's FMP grades, up to `rows` (default 200) per list, with each item's source and the cut said.
  The dated read (`date` given) is the dated store's under either value.

COMPATIBLE: the answer keeps its v1.7 shape (`upgrades`, `downgrades`, `pt_changes`, `summary`, `side`, `wire_date`,
`wire_status`; each item the wire's own six fields), and the request with no `date` and no `rows` is the request it always
was. Added: `date`, `requested_date`, `latest`, `held`, `sources`, `totals`, `cut`, `store_ok`, `dates` (the days held, newest
first, at most `MAX_DATES`), and `source` on each item.

WHICH MORNING (MD-1 §3: the data's own time)
  * The latest list is served unchanged until the next wire is pushed, so it is NEVER worded as "today's". `as_of` is the
    day's own date as the start of that Eastern day; a date, not a time (a note says so).
  * No date at all (a server that holds no dated wire) → `as_of` is null with a note, and the read is `stale`.
  * `stale` (latest only) = the service's OWN verdict (`wire_status` from `engine.wire_freshness`), reused, never restated
    here. A dated read is a record of that day and is not stale; while the day is inside the FMP pass's settle window its
    list may still grow, and a note says so.
  * freshness `periodic` (one list per day).

MODEL-ISOLATED (ADR-005): the rows are third-party analyst calls (a broker's rating and price target, relayed by the
wire's vendors, and FMP's grades) whose AI-processing right is unresolved in the provider ledger, the same reason
`catalysts.board`'s stored headlines are isolated. Shown to the member only; the reading capability is local-only.
"""
from __future__ import annotations

import re
from datetime import date as _date, datetime
from typing import Any, Optional
from zoneinfo import ZoneInfo

from api.services.uct_agent.marketdata import envelope as env

KIND = "analyst.actions"
SOURCE = "uct-morning-wire"
#: the service's three lists, by the payload's own keys; `all` is every one
BUCKETS = ("upgrades", "downgrades", "pt_changes")
SIDES = ("all",) + BUCKETS
ITEM_FIELDS = ("ticker", "action", "firm", "from_rating", "to_rating", "price_target", "source")
ITEM_SOURCES = ("wire", "fmp")
DEFAULT_ROWS = 200          # per list, when `rows` is not given: a whole day's list (the cut is said)

#: ⭐ OWNER DECISION POINT (AUDIT #3108 (d)): what a request with NO `date` answers. THE ONE SWITCH; nothing else reads it.
#:   "wire"      the latest morning wire's own list (engine.get_analyst_actions: <=12 upgrades / 12 downgrades / 15 PT
#:               changes), no FMP grades: the answer before v1.21. Default here, pending the owner's confirmation.
#:   "full_day"  the latest wire's whole day from the dated store (wire + FMP grades, up to `rows` per list), as #3108 merged.
NO_DATE_DEFAULT = "wire"
NO_DATE_DEFAULTS = ("wire", "full_day")
MAX_ROWS = 500              # per list; under analyst_history.MAX_PER_LIST (a rail pins the two)
MAX_DATES = 30              # the days held, newest first
_ET = ZoneInfo("America/New_York")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

NOTE_NO_WIRE = "no morning wire with analyst actions is held on this server yet"
NOTE_FROM_WIRE = ("analyst actions from the {date} morning wire; the list is served unchanged until the next wire is "
                  "pushed, so it may not be today's")
NOTE_DATE_ONLY = "as_of is the morning wire's date (a date, not a time of day)"
NOTE_UNDATED = ("the wire this list came from carries no date, so as_of is not given and the list cannot be called "
                "current")
NOTE_BEHIND = "a newer morning wire is expected by now: this list is from {date}"
NOTE_EMPTY = "the {date} morning wire lists no analyst actions of this kind"
NOTE_FAILED = "the morning wire's analyst actions could not be read"
NOTE_DAY = ("analyst actions recorded for {date}: a record of that day as UCT holds it, not today's list (as_of is that "
            "date, not a time of day)")
NOTE_DAY_NOT_HELD = ("UCT holds no analyst actions for {date} (it keeps {days} days); no neighbouring day is given in its "
                     "place. That is not the same as no analyst actions that day")
NOTE_SOURCES = ("sources: the morning wire's list ({wire} actions) and the nightly analyst pass's FMP grades not already "
                "on the wire ({fmp} actions); each item names its source. FMP grades carry no price target")
NOTE_FMP_GROWS = ("the nightly pass reaches every stock only once a week, so the FMP part of {date} may still grow for up "
                  "to {days} days")
NOTE_CUT = "{lists}: more than {limit} are held, and the first {limit} of each are returned: cut from the END of the list"
NOTE_STORE_DOWN = ("the dated store could not be read, so only the morning wire's own list is given (no FMP grades); that "
                   "is not the full day")
NOTE_BAD_DATE = "the date asked for is not a real calendar date"
NOTE_WIRE_LIST = ("the latest morning wire's list as UCT serves it (at most 12 upgrades, 12 downgrades and 15 price-target "
                  "changes), not the whole day: name a date for that day's full record")


def validate(params: dict) -> Optional[str]:
    """Pure pre-admission check (Kind.validate)."""
    if not isinstance(params, dict):
        return "the request must be an object"
    side = params.get("side", "all")
    if side not in SIDES:
        return "`side` must be one of " + ", ".join(SIDES)
    d = params.get("date")
    if d is not None:
        if not isinstance(d, str) or not _DATE_RE.match(d):
            return "`date` must be YYYY-MM-DD or null"
        try:
            _date.fromisoformat(d)
        except ValueError:
            return "`date` must be a real calendar date"
    n = params.get("rows", DEFAULT_ROWS)
    if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_ROWS:
        return f"`rows` must be a whole number from 1 to {MAX_ROWS}"
    return None


def wire_answer() -> dict:
    """The latest morning wire's own list, the read behind `GET /api/analyst-actions` (`engine.get_analyst_actions`): no
    provider call, no write. The no-date answer while `NO_DATE_DEFAULT` is "wire" (the stub seam the wave 1 rails pin)."""
    from api.services import engine
    return engine.get_analyst_actions()


def held_answer(ymd: Optional[str], rows: int) -> dict:
    """READ ONLY: the day as the dated store holds it (`analyst_history_held.held_view`), WITHOUT creating the store or
    asking a vendor."""
    from api.services import analyst_history_held
    return analyst_history_held.held_view(ymd, rows)


def _item(a: Any) -> Optional[dict]:
    if not isinstance(a, dict) or not str(a.get("ticker") or "").strip():
        return None
    out = {k: a.get(k) for k in ITEM_FIELDS}
    out["source"] = a.get("source") if a.get("source") in ITEM_SOURCES else None
    return out


def _day(v: Any) -> Optional[str]:
    """`YYYY-MM-DD` when `v` is a real calendar day, else None."""
    try:
        return datetime.fromisoformat(str(v)[:10]).date().isoformat()
    except (TypeError, ValueError):
        return None


_wire_day = _day


def read_analyst_actions(params: dict, ctx: dict) -> dict:  # noqa: ARG001 — no per-user state
    why = validate(params)
    if why:
        return env.unavailable(KIND, params, SOURCE, why)
    side = params.get("side", "all")
    asked = params.get("date")
    rows = params.get("rows", DEFAULT_ROWS)
    from_wire = asked is None and NO_DATE_DEFAULT != "full_day"
    try:
        payload = wire_answer() if from_wire else held_answer(asked, rows)
    except ValueError:
        return env.unavailable(KIND, params, SOURCE, NOTE_BAD_DATE)
    except Exception:  # noqa: BLE001 — a failing service is an honest unavailable, never a guess
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)
    if not isinstance(payload, dict):
        return env.unavailable(KIND, params, SOURCE, NOTE_FAILED)

    lists = {b: [x for x in (_item(a) for a in (payload.get(b) or [])) if x][:rows] if side in ("all", b) else []
             for b in BUCKETS}
    if from_wire:
        for x in (y for v in lists.values() for y in v):
            x["source"] = "wire"
    total = sum(len(v) for v in lists.values())
    wire_day = _day(payload.get("wire_date"))
    the_day = _day(payload.get("date")) or wire_day
    status_word = str(payload.get("wire_status") or "unknown").lower()
    if asked is not None:
        if payload.get("held") is False or the_day is None:
            from api.services import analyst_history
            return env.unavailable(KIND, params, SOURCE,
                                   NOTE_DAY_NOT_HELD.format(date=asked, days=analyst_history.RETENTION_DAYS))
    elif the_day is None and not total:
        return env.unavailable(KIND, params, SOURCE, NOTE_NO_WIRE)

    notes: list[str] = []
    day = the_day
    if day is None:
        as_of, stale = None, True
        notes.append(NOTE_UNDATED)
    else:
        y, m, d = (int(p) for p in day.split("-"))
        as_of = env.utc_iso(datetime(y, m, d, tzinfo=_ET))
        if asked is None:
            stale = status_word != "fresh"
            notes += [NOTE_FROM_WIRE.format(date=day), NOTE_DATE_ONLY]
            if from_wire:
                notes.append(NOTE_WIRE_LIST)
            if stale:
                notes.append(NOTE_BEHIND.format(date=day))
        else:
            stale = False
            notes.append(NOTE_DAY.format(date=day))
        if not total:
            notes.append(NOTE_EMPTY.format(date=day))
    sources = payload.get("sources") if isinstance(payload.get("sources"), dict) else None
    wire_src = (sources or {}).get("wire") if isinstance((sources or {}).get("wire"), dict) else {}
    fmp_src = (sources or {}).get("fmp") if isinstance((sources or {}).get("fmp"), dict) else {}
    if sources:
        notes.append(NOTE_SOURCES.format(wire=int(wire_src.get("count") or 0), fmp=int(fmp_src.get("count") or 0)))
        if fmp_src.get("may_grow") is True and day:
            notes.append(NOTE_FMP_GROWS.format(date=day, days=int(fmp_src.get("settle_days") or 7)))
    if payload.get("store_ok") is False:
        notes.append(NOTE_STORE_DOWN)
    totals = payload.get("totals") if isinstance(payload.get("totals"), dict) else None
    cut_lists = [b for b in BUCKETS if side in ("all", b) and totals and int(totals.get(b) or 0) > rows]
    if cut_lists:
        notes.append(NOTE_CUT.format(lists=", ".join(cut_lists), limit=rows))
    dates = [x for x in (_day(v) for v in (payload.get("dates") or [])) if x][:MAX_DATES]
    data = {**lists, "summary": {b: len(lists[b]) for b in BUCKETS}, "side": side, "wire_date": wire_day,
            "wire_status": status_word if status_word in ("fresh", "stale", "unknown") else "unknown",
            "date": day, "requested_date": asked, "latest": asked is None,
            "held": payload.get("held") is not False,
            "totals": {b: int(totals.get(b) or 0) for b in BUCKETS} if totals else None,
            "cut": {"limit": rows, "lists": cut_lists, "from": "end"},
            "sources": ({"wire": {"held": wire_src.get("held") is True, "count": int(wire_src.get("count") or 0)},
                         "fmp": {"count": int(fmp_src.get("count") or 0), "may_grow": fmp_src.get("may_grow") is True}}
                        if sources else None),
            # `store_ok` null: the no-date wire answer does not read the dated store (NO_DATE_DEFAULT "wire")
            "store_ok": None if from_wire else payload.get("store_ok") is not False, "dates": dates}
    return env.make_envelope(KIND, params, status="ok", freshness="periodic", as_of=as_of, source=SOURCE, data=data,
                             stale=stale, notes=notes, provider_calls=0,
                             coverage={"evaluated": total, "answered": total, "dropped": 0, "not_computable": 0})

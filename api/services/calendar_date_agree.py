"""One day for one report: what the week builders do when Finnhub and FMP date the same report differently.

MEASURED 2026-12-24 on production. Finnhub dates a report a company has ANNOUNCED correctly (JPM, GM, CMCSA), and every past
one. A date nobody has announced is its own guess, and that guess sits a day early: of 1,532 companies over $2 billion,
1,073 were exactly one day before FMP's date (NVDA Tue Feb 23, FMP Wed Feb 24; UAL on Jan 18, a market holiday), and its
future reports fell on 488 Mondays against 94 Thursdays. Where the company had spoken, FMP had it right: STZ announced Jan 6
(Finnhub Jan 5), SLB Jan 22 (Finnhub Jan 21). The guess carries a session hour like an announced date does, so the calendar
called it confirmed, and a company both sources listed was drawn on two days of one week (54 of 409 that January).

THE RULE, for a report still AHEAD (after today) with no actuals:
  * FMP lists the company in the same span on another day: Finnhub's row moves to FMP's day and keeps its session and its
    estimates. It is an estimate: the sources did not agree.
  * FMP answered and does not list it there at all: the row stays, as an estimate (INTC: Jan 20 here, Jan 28 at FMP). Not in
    the current week (`absent_is_unsure=False`): days out, a stated session is a report somebody announced.
  * FMP lists it on the same day, or FMP did not answer: untouched.
Today and the past are never touched. Pure: rows in, rows out, the input never changed.
"""
from __future__ import annotations

import logging
import time

_log = logging.getLogger(__name__)

#: The mark a corrected row carries; the week builders read it for the entry's `date_est`.
UNSURE = "_date_unsure"


def _key(row: dict) -> tuple[str, str]:
    return (row.get("symbol") or "").strip().upper(), str(row.get("date") or "").strip()[:10]


def agree(fh_rows: list, fmp_rows: list | None, today: str, absent_is_unsure: bool = True) -> list:
    """`fh_rows` with each future row on the day FMP gives the same company. `fmp_rows` None = FMP did not answer."""
    if fmp_rows is None or not fh_rows:
        return fh_rows
    days: dict[str, set] = {}
    for r in fmp_rows:
        sym, ds = _key(r)
        if sym and ds > today:
            days.setdefault(sym, set()).add(ds)
    if not days:                                    # an answer with nothing ahead says nothing about any company
        return fh_rows
    out = []
    for r in fh_rows:
        sym, ds = _key(r)
        if ds <= today or r.get("epsActual") is not None or r.get("revenueActual") is not None or ds in days.get(sym, ()):
            out.append(r)
        elif sym in days:
            at = min(days[sym], key=lambda d: (abs(_ordinal(d) - _ordinal(ds)), d))
            out.append({**r, "date": at, UNSURE: True})
        else:
            out.append({**r, UNSURE: True} if absent_is_unsure else r)
    return out


def _ordinal(ds: str) -> int:
    from datetime import date
    try:
        return date.fromisoformat(ds).toordinal()
    except ValueError:
        return 0


def is_estimate(row: dict, hour: str) -> bool:
    """A future date is an estimate with no session hour (a vendor's own projection), or when the sources disagreed."""
    return bool(row.get(UNSURE)) or hour not in ("bmo", "amc", "dmh")


def biggest(rows: list, cap: int, caps=None) -> list:
    """At most `cap` of `rows`, in the order given, dropping the SMALLEST companies. A forward day shows 40 a session and
    the rest were cut by the alphabet, so a peak week lost MSFT (absent from January 2027 altogether) and kept a bank of
    $300 million. The schedule's own ranked rows (`ew`) come first, then size; a company with no known size goes first."""
    if len(rows) <= cap:
        return rows
    size = (_caps if caps is None else caps)()
    if not size:
        return rows[:cap]
    order = sorted(range(len(rows)), key=lambda i: (-(rows[i].get("ew") or 0),
                                                    -(size.get((rows[i].get("sym") or "").upper()) or 0), i))
    keep = set(order[:cap])
    return [r for i, r in enumerate(rows) if i in keep]


#: The sizes are written once a night and read in 0.16 s (production); a peak week cuts eight sessions or more.
_CAPS_S = 1800.0
_held: dict = {"at": None, "caps": {}}


def _caps() -> dict:
    if _held["at"] is not None and time.monotonic() - _held["at"] < _CAPS_S:
        return _held["caps"]
    try:
        from api.services.breadth_server_universe import market_caps
        got = market_caps()
        if got:
            _held.update(at=time.monotonic(), caps=got)
        return got
    except Exception as e:  # noqa: BLE001 - no sizes: the day is cut as it always was
        _log.warning("[calendar] company sizes unavailable: %s", type(e).__name__)
        return {}

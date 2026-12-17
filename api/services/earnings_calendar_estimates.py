"""The next report's consensus from Finnhub's earnings calendar, for every company at once.

Owner, 2026-12-12: every company should show its estimates; we have free Finnhub, use it. FMP's
quarterly analyst estimates leave out companies analysts do cover (ARGX: none at FMP, while Finnhub's
calendar carries $7.46 for its 2027-02-25 report). The record's per-company Finnhub ask runs only when
FMP is empty and is the first call shed when the shared Finnhub budget is spent, so it came back blank.

Here the calendar is read a week at a time (Finnhub caps a range answer at 1,500 rows, filled from the
end backward), about fourteen calls once a day, and each company's next report is kept:
{"date", "eps", "rev", "year", "quarter"}. `earnings_intel` places it on the company's own fiscal
calendar and uses it only for a quarter FMP gives no estimate for. A week that does not answer keeps
what was held: it is asked again tomorrow.
"""
from __future__ import annotations

import logging
import time
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)

_KIND = "earnings_calendar_next"     # symbol -> the company's next report and its consensus
_ET = ZoneInfo("America/New_York")
_DONE = "earnings_calendar_next_done"
WEEKS = 14                           # a quarter ahead, and the week that has just begun
KEEP_DAYS = 120
FULL = 1500                          # Finnhub's most rows in one answer: a week this full lost its first days
PAUSE_S = 1.5                        # between weeks: members' Finnhub calls come first


def _fetch(start: str, end: str):
    from api.services.finnhub_client import fh_get
    return fh_get("/calendar/earnings", {"from": start, "to": end}, timeout=15)


def _num(v):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f else None


def refresh(today: date | None = None, fetch=_fetch, sleep=time.sleep) -> dict:
    """Read the coming weeks and keep each company's next report. Once per New York day: a read
    late one evening (a deploy restarts the pack) must not skip the next evening's, as a 20-hour
    wait did for the SEC read on 2026-12-12."""
    today = today or datetime.now(_ET).date()
    done = snap_store.get(_DONE, "*")
    if done and done[0].get("day") == today.isoformat():
        return {"skipped": True}
    nearest: dict = {}
    abroad: dict = {}           # a company's home-exchange listing (ARGX.BR, NICE.TA), by its US symbol
    answered = 0
    for w in range(WEEKS):
        start = today + timedelta(days=7 * w)
        rows = _week(start, fetch, sleep)
        if rows is not None:
            answered += 1
        for r in rows or []:
            raw = str(r.get("symbol") or "").strip().upper()
            base, dot, suffix = raw.partition(".")
            listing = raw if dot and len(suffix) >= 2 else None   # BRK.B is a share class; ARGX.BR a listing
            sym = base if listing else raw.replace(".", "-")
            d = str(r.get("date") or "")[:10]
            eps, rev = _num(r.get("epsEstimate")), _num(r.get("revenueEstimate"))
            if not sym or len(d) < 10 or d < today.isoformat() or (eps is None and rev is None):
                continue
            into = abroad if listing else nearest
            if sym not in into or d < into[sym]["date"]:
                into[sym] = {"date": d, "eps": eps, "rev": rev, "year": r.get("year"), "quarter": r.get("quarter"),
                             **({"listing": listing} if listing else {})}
        if w + 1 < WEEKS:
            sleep(PAUSE_S)
    if not answered:
        return {"weeks": 0, "kept": False}            # Finnhub did not answer: hold what we have
    # Finnhub lists some companies only under their home exchange (ARGX as ARGX.BR, NICE as NICE.TA,
    # 2026-12-15): kept where no US row is, and used only on the company's own report day (`earnings_intel`).
    for sym, row in abroad.items():
        nearest.setdefault(sym, row)
    changed = 0
    for sym, row in nearest.items():
        held = snap_store.get(_KIND, sym)
        if not held or held[0] != row:
            snap_store.put(_KIND, sym, row, KEEP_DAYS * 86400)
            changed += 1
    snap_store.put(_DONE, "*", {"day": today.isoformat()}, KEEP_DAYS * 86400)
    return {"weeks": answered, "companies": len(nearest), "changed": changed}


def _ask(fetch, start: date, end: date):
    try:
        data = fetch(start.isoformat(), end.isoformat())
    except Exception as e:  # noqa: BLE001 -- a range that fails is asked again tomorrow
        _log.debug("calendar %s..%s failed: %s", start, end, e)
        return None
    rows = data.get("earningsCalendar") if isinstance(data, dict) else None
    return rows if isinstance(rows, list) else None


def _week(start: date, fetch, sleep):
    """One week's rows; None where Finnhub did not answer. A week as full as an answer can be is
    asked again a day at a time: Finnhub fills a capped answer from the end backward, so a peak week
    of reports would lose its first days."""
    rows = _ask(fetch, start, start + timedelta(days=6))
    if rows is None or len(rows) < FULL:
        return rows
    out, seen = [], set()
    for d in range(7):
        sleep(PAUSE_S)
        day = start + timedelta(days=d)
        got = _ask(fetch, day, day)
        for r in (rows if got is None else got):    # a day that fails keeps what the week gave
            k = (r.get("symbol"), str(r.get("date") or "")[:10])
            if (got is not None or k[1] == day.isoformat()) and k not in seen:
                seen.add(k)
                out.append(r)
    return out


ASK_MAX = 150                          # companies asked one by one a night (Finnhub's free plan: 60 a minute)
ASK_AGAIN_DAYS = 7                     # a company asked and not answered is asked again a week on
_ASKED = "earnings_calendar_asked"     # symbol -> the day it was last asked on its own


def _ask_one(sym: str, today: date):
    from api.services.finnhub_client import fh_get
    return fh_get("/calendar/earnings", {"from": today.isoformat(),
                                         "to": (today + timedelta(days=7 * WEEKS)).isoformat(), "symbol": sym}, timeout=15)


def ask_each(symbols, today: date | None = None, ask=_ask_one, sleep=time.sleep) -> dict:
    """Each company with no estimate shown and no report held, asked of Finnhub on its own, at most
    ASK_MAX a night and each once a week. The week's calendar does not carry every company Finnhub
    knows: asked alone, ARGX is ARGX.BR (2027-02-25, $7.54) though no week's answer held it
    (2026-12-16, three nights with no consensus). A row under another listing keeps it (`listing`)."""
    today = today or datetime.now(_ET).date()
    asked, kept = 0, 0
    again = (today - timedelta(days=ASK_AGAIN_DAYS)).isoformat()
    for sym in symbols:
        if asked >= ASK_MAX:
            break
        if next_report(sym, today):
            continue
        last = snap_store.get(_ASKED, sym)
        if last and str(last[0]) > again:
            continue
        if asked:
            sleep(PAUSE_S)
        asked += 1
        snap_store.put(_ASKED, sym, today.isoformat(), KEEP_DAYS * 86400)
        try:
            data = ask(sym, today)
        except Exception as e:  # noqa: BLE001 -- one company never stops the others
            _log.debug("calendar ask %s failed: %s", sym, e)
            continue
        rows = data.get("earningsCalendar") if isinstance(data, dict) else None
        best = None
        for r in rows or []:
            raw = str(r.get("symbol") or "").strip().upper()
            d = str(r.get("date") or "")[:10]
            eps, rev = _num(r.get("epsEstimate")), _num(r.get("revenueEstimate"))
            if raw.partition(".")[0] != sym.partition("-")[0] or len(d) < 10 or d < today.isoformat() \
                    or (eps is None and rev is None):
                continue
            if best is None or d < best["date"]:
                best = {"date": d, "eps": eps, "rev": rev, "year": r.get("year"), "quarter": r.get("quarter"),
                        **({"listing": raw} if raw.replace(".", "-") != sym else {})}
        if best:
            snap_store.put(_KIND, sym, best, KEEP_DAYS * 86400)
            kept += 1
    return {"asked": asked, "kept": kept}


def next_report(sym: str, today: date | None = None) -> dict | None:
    """The company's next report with its consensus, while it is still ahead; None otherwise."""
    held = snap_store.get(_KIND, (sym or "").strip().upper())
    row = held[0] if held and isinstance(held[0], dict) else None
    today = today or date.today()
    if not row or str(row.get("date") or "") < today.isoformat():
        return None
    return row


def newer_than(sym: str, age_s: float) -> bool:
    """A consensus for `sym` was kept after a record of this age was built."""
    held = snap_store.get(_KIND, (sym or "").strip().upper())
    return bool(held and held[1] < age_s)

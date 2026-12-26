"""The next report date of a stock: picked once a night, the same wherever it is shown.

The Screener read FMP's calendar, the chart header read Yahoo and the Calendar mixed Finnhub with FMP, so one stock could show
two or three dates. Read on production 2026-12-25: 3,732 stocks had a date from both Yahoo and FMP, 718 differed. No vendor is
right by itself. Of 163 dates companies had CONFIRMED (EarningsWhispers' list, the same evening), Yahoo had 158, FMP 152,
Finnhub 76; where Yahoo and FMP differed on one of them (8), Yahoo's own "confirmed" mark was on the right day 6 times of 6.
A date nobody has announced is each vendor's guess, and the company's habit (the same weekday, 52 weeks on) stands with either:
of the 718 the rule below takes FMP's for 530 and Yahoo's for 188. AAPL: Jan 28 at Yahoo, Feb 4 at FMP, Jan 29 the year before.

THE PICK, for a report still ahead:
  1. The day the company has confirmed: Yahoo's when it is marked confirmed, else EarningsWhispers'.
  2. Both vendors give the same day, or only one gives any: that one.
  3. The one nearer the day of the same report a year before, moved by 52 weeks (GATX: Jan 20 at Yahoo, Feb 18 at FMP, Feb 19
     the year before). Each on a day of its own habit: two quarters' reports, and the earlier is the next.
  4. FMP's.

`earnings_dates.run_pull` (02:50, before the Screener's build) calls `settle` on what it read and writes the result to its
file, marked `picked`. Everything that shows a next report date reads that file: the Screener's columns, the header and what
is built from it (`shown`; a stored answer is given its date as it is served, `dated`), the earnings table and its readers
(`picked`), the earnings record and what is built from it (`recorded`), and the Calendar's later weeks (`place`). Each keeps
its own vendor's date only where the file has none. The Calendar goes on asking `earnings_session_resolver` what companies
have confirmed, and hears of an announcement within the hour; the rest of the site has it the next morning.

The first night, 2026-12-26: 49 of 50 stocks on one day in all five places (30 before), Calendar and Screener together on
2,095 of 2,105. What was left: a guess weeks from the pick stood beside it (`same`), a record with no date on its next
report named the one after (`recorded`), and two "confirmed" days for one report (`overruled`).
"""
from __future__ import annotations

import json
import logging
import os
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)
_ET = ZoneInfo("America/New_York")

#: What Yahoo last said of a stock's next report: {date, confirmed, session}.
KIND = "report_date_yahoo"
KEEP_S = 10 * 86400
YEAR = 364          # days: 52 weeks, so the same weekday
_NEAR = 21          # two dates this many days apart can be the same report
_QUARTER = 45       # further apart than this, they are two quarters' reports
_APART = 60         # `same` is not asked past this: the reports of a year stand 90 days apart
_SOONEST = 10       # days from a quarter's end to the first reports on it
_GIVE_UP = 3        # days EarningsWhispers failed to answer
_STALE_DAYS = 4     # a file older than this is not asked (`earnings_dates._STALE_DAYS`)

_file: dict = {"key": None, "rows": {}}


def _today() -> str:
    return datetime.now(_ET).date().isoformat()


def _day(iso) -> int | None:
    try:
        return date.fromisoformat(str(iso)[:10]).toordinal()
    except ValueError:
        return None


def pick(fmp: str | None, yahoo: str | None, past=()) -> str | None:
    """Steps 2 to 4 of the rule above. `past`: the days this company has reported on."""
    if not fmp or not yahoo or fmp == yahoo:
        return fmp or yahoo
    f, y = _day(fmp), _day(yahoo)
    if f is None or y is None:
        return fmp if f is not None else yahoo
    due = [d + YEAR for d in map(_day, past) if d is not None]
    if not due:
        return fmp
    (off_f, for_f), (off_y, for_y) = (min((abs(v - d), d) for d in due) for v in (f, y))
    if min(off_f, off_y) > _NEAR:
        return fmp
    if for_f != for_y and max(off_f, off_y) <= _NEAR:      # two quarters' reports: the next one is the earlier
        return min(fmp, yahoo)
    return yahoo if off_y < off_f else fmp


def remember(sym: str, yahoo: str | None, info: dict) -> None:
    """Keep what Yahoo said, for the night's pick: "no date" too, or the page's own, already picked, would be read as Yahoo's.
    Never raises (the store does not)."""
    from api.services.earnings_session_resolver import yahoo_answer
    said = yahoo_answer(info) or {}
    sure = bool(yahoo and said.get("confirmed")) and said.get("date") == yahoo
    snap_store.put(KIND, sym, {"date": yahoo, "confirmed": sure, "session": said.get("session") if sure else None}, KEEP_S)


def _yahoo_said() -> dict:
    """{ticker: {date, confirmed, session}}. A page built before `remember` existed holds Yahoo's date as its own."""
    out = {t: {"date": p.get("next_earnings")} for t, p in snap_store.rows_of("research_snapshot", KEEP_S)}
    out.update(snap_store.rows_of(KIND, KEEP_S))
    return {t: p for t, p in out.items() if p.get("date")}


def _past(sym: str) -> list:
    from api.services.earnings_intel import _KIND as intel
    held = snap_store.get(intel, sym)
    quarters = held[0].get("quarters") if held and isinstance(held[0], dict) else None
    return [q["report_date"] for q in quarters or () if isinstance(q, dict) and q.get("report_date")]


def _announced(today: str) -> dict:
    """{ticker: (day, session)} the companies have confirmed, over the file's span. A day that fails to answer is left out,
    and after `_GIVE_UP` of them the rest are not asked: a site that hangs must not hold the night's file back."""
    from api.services import earnings_session_resolver as R
    from api.services.screener.earnings_dates import _TOTAL_DAYS
    if not R.is_enabled():
        return {}
    first = date.fromisoformat(today)
    days = [d.isoformat() for d in (first + timedelta(i) for i in range(1, _TOTAL_DAYS)) if d.weekday() < 5]

    failed: list = []

    def ask(ds):
        if len(failed) >= _GIVE_UP:
            return ds, []
        try:
            return ds, R._ew_fetch(ds)
        except Exception as e:  # noqa: BLE001
            failed.append(ds)
            _log.info("[report-date] no confirmed dates for %s: %s", ds, type(e).__name__)
            return ds, []
    out: dict = {}
    with ThreadPoolExecutor(max_workers=3, thread_name_prefix="report-date") as pool:
        for ds, rows in pool.map(ask, days):
            for r in rows:
                if isinstance(r, dict) and r.get("confirmDate") and r.get("ticker"):
                    out.setdefault(str(r["ticker"]).strip().upper(), (ds, R._EW_TIME.get(r.get("releaseTime"))))
    return out


def settle(rows: dict, today: str) -> dict:
    """FMP's `rows` ({ticker: {date, session}}), each on the picked day; returns what was done. Never raises: with no
    answer from the store the rows stay FMP's."""
    did = {"yahoo": 0, "announced": 0, "moved": 0, "added": 0}
    try:
        yahoo = {t: p for t, p in _yahoo_said().items() if str(p["date"])[:10] >= today}
        listed = _announced(today)
        said = {**listed, **{t: (p["date"][:10], p.get("session")) for t, p in yahoo.items() if p.get("confirmed") is True}}
        did.update(yahoo=len(yahoo), announced=len(said))
        for sym in {**yahoo, **said}:
            row, session = rows.get(sym), None
            fmp = row["date"] if row else None
            if sym in said:
                at, session = said[sym]
            else:
                other = str(yahoo[sym]["date"])[:10]
                at = pick(fmp, other, _past(sym) if fmp and fmp != other else ())
            if at != fmp:
                did["moved" if row else "added"] += 1
            rows[sym] = {**(row or {}), "date": at, "session": session or (row or {}).get("session") or "tbd"}
            if sym in listed and listed[sym][0] != at:
                rows[sym]["over"] = listed[sym][0]
    except Exception as e:  # noqa: BLE001 - the night's calendar is worth more than its second opinion
        _log.warning("[report-date] not settled: %s: %s", type(e).__name__, e)
    return did


def _picked() -> dict:
    """The night's file, read again only when it changed. {} when there is none, when it is old, or was never settled."""
    from api.services.screener.earnings_dates import _artifact_path
    path = _artifact_path()
    try:
        st = os.stat(path)
        key = (path, st.st_mtime_ns, st.st_size)
        if _file["key"] != key:
            with open(path, encoding="utf-8") as f:
                blob = json.load(f)
            _file.update(key=key, rows=blob["rows"] if blob.get("picked") else {}, as_of=_day(blob.get("as_of")))
    except (OSError, ValueError, KeyError, AttributeError):
        return {}
    as_of = _file.get("as_of")
    return _file["rows"] if as_of and _day(_today()) - as_of <= _STALE_DAYS else {}


def picked(sym: str, today: str | None = None) -> str | None:
    """The night's pick for `sym` while it is ahead, else None."""
    row = _picked().get((sym or "").strip().upper())
    at = str(row.get("date") or "")[:10] if isinstance(row, dict) else ""
    return at if at and at >= (today or _today()) else None


def shown(sym: str, own: str | None) -> str | None:
    """The date to show for `sym`: the night's pick, else the caller's `own`."""
    return picked(sym) or own


def overruled(sym: str, day: str) -> tuple | None:
    """(day, session) of the pick, when EarningsWhispers' confirmed `day` is the one it was preferred to: the Calendar asks
    that list first (WFRD: Feb 3 there, Feb 2 after the close confirmed at Yahoo). A day the list names since is news: None."""
    at, row = picked(sym), _picked().get((sym or "").strip().upper())
    return (at, row.get("session") or "tbd") if at and row.get("over") == day else None


def dated(sym: str, payload):
    """A STORED payload as it is served: its `next_earnings` is of the day it was built. A copy when it changes."""
    if not isinstance(payload, dict) or "next_earnings" not in payload:
        return payload
    at = shown(sym, payload["next_earnings"])
    return payload if at == payload["next_earnings"] else {**payload, "next_earnings": at}


def recorded(sym: str, record):
    """An earnings record (`earnings_intel`) as it is served: its next report on the picked day, in the summary and on the
    estimate it belongs to. Read 2026-12-25: 343 of 1,081 stood on another day, most of them a day early. A record with no
    date keeps none (the company is gone), and one whose day has passed is waiting for its result. One a quarter EARLY speaks
    of a report the pick does not know, and stays; one a quarter LATE has skipped the picked one (`_sooner`). A copy when it
    changes."""
    old = str(record.get("next_report_date") or "")[:10] if isinstance(record, dict) else ""
    at = picked(sym) if old >= _today() else None
    late = (_day(old) or 0) - (_day(at) or 0) if at else 0
    if not at or at == old or late < -_QUARTER:
        return record
    if late > _QUARTER:
        return _sooner(record, at)
    return {**record, "next_report_date": at, "summary": {**(record.get("summary") or {}), "next_report_date": at},
            "estimates": [{**e, "report_date": at} if str(e.get("report_date") or "")[:10] == old else e
                          for e in record.get("estimates") or ()]}


def _sooner(record: dict, at: str) -> dict:
    """A record whose next report has no date names the one after it: EPAC, 2026-12-26, reports November's quarter on Jan 5
    and read "FY2027 Q2, Mar 23". The picked day goes on the last quarter that had ended by then and has neither a result nor
    a day, and the summary speaks of that one. With no such estimate the day stands alone: the later report's label and
    estimates are not this one's. 11 of the 1,589 stocks with a report in the next four weeks."""
    ended = [e for e in record.get("estimates") or () if not e.get("reported") and not e.get("report_date")
             and 0 < (_day(e.get("period_end")) or 0) <= _day(at) - _SOONEST]
    own = max(ended, key=lambda e: e["period_end"], default=None)
    said = own or {}
    return {**record, "next_report_date": at,
            "summary": {**(record.get("summary") or {}), "next_report_date": at, "next_report_label": said.get("label"),
                        "next_eps_estimate": said.get("eps_estimate"), "next_revenue_estimate": said.get("revenue_estimate")},
            "estimates": [{**e, "report_date": at} if e is own else e for e in record.get("estimates") or ()]}


def near(a: str, b: str) -> bool:
    """The two days can be the same report, not two quarters'."""
    x, y = _day(a), _day(b)
    return x is not None and y is not None and abs(x - y) <= _NEAR


def same(sym: str, ds: str, at: str) -> bool:
    """A vendor's day `ds` and the picked `at` are one report. A small company's annual report comes in March and a vendor
    guesses February (BALY: Feb 15 and Mar 15, FRMI: Feb 11 and Mar 29), so past `_NEAR` its own habit says: the pick stands on
    one of its days, and no other of them is nearer to `ds`. Six weeks can also be the next quarter (FRMI: Mar 30, May 14)."""
    if near(ds, at):
        return True
    x, y = _day(ds), _day(at)
    if x is None or y is None or abs(x - y) > _APART:
        return False
    due = [d + YEAR for d in map(_day, _past(sym)) if d is not None]
    own = min(due, key=lambda d: abs(d - y), default=None)
    return own is not None and abs(own - y) <= _NEAR and all(abs(own - x) <= abs(d - x) for d in due)


def place(rows: list | None, first: str, last: str, today: str, add: bool = False) -> list | None:
    """A vendor's calendar `rows` for the days `first` to `last`, each report still ahead on its picked day: moved inside the
    span, or left out when its day is outside it (it is on that week). Another quarter's report of the same company, a past one
    and one with results are untouched. `add`: also the reports picked for this span that the vendor has elsewhere. The
    vendor's answer that never came (None) stays None."""
    picks = _picked()
    if rows is None or not picks:
        return rows
    from api.services.calendar_date_agree import UNSURE
    out, seen = [], set()
    for r in rows:
        sym, ds = str(r.get("symbol") or "").strip().upper(), str(r.get("date") or "")[:10]
        at = picked(sym, today)
        if at and at != ds and ds > today and r.get("epsActual") is None and r.get("revenueActual") is None \
                and same(sym, ds, at):
            if not first <= at <= last or (sym, at) in seen:
                continue
            r, ds = {**r, "date": at, UNSURE: True}, at
        seen.add((sym, ds))
        out.append(r)
    if add:
        here = {s for s, _ in seen}
        out += [{"symbol": s, "date": at} for s, p in picks.items()
                if s not in here and isinstance(p, dict) and today < (at := str(p.get("date") or "")[:10]) and first <= at <= last]
    return out

"""Every company, every night: complete, or listed with what is missing and why.

Read from the records the earnings pack publishes (`earnings_pack.run_night`), so it describes
what members are shown and not what was meant to be. Kept as tonight's report plus a daily
history of the totals, which is the scorecard's reliability trend (plan, Stage 3).

A company is in one of three states:
  complete      a recent report with EPS and sales, at least two years of quarters, estimates
  noted         shown, with something a member should know (no analyst covers it, a short
                history, the last good record shown in place of tonight's)
  missing       not shown, or shown without its latest report: the reason is named
"""
from __future__ import annotations

import logging
import re
from collections import Counter
from datetime import date, timedelta

from api.services import fundamentals_snapshot_store as snap_store

_log = logging.getLogger(__name__)

_KIND, _KEY = "earnings_coverage", "*"
_HISTORY = "earnings_coverage_history"
KEEP_S = 30 * 86400
HISTORY_DAYS = 180
STALE_DAYS = 135                  # a quarter is ~91 days; a company this long without one has missed it
HALF_YEARLY = 140                 # reports this far apart, as a rule: a company that reports twice a year
DUE_WINDOW = 30                   # a report dated this close, either side, is due rather than missed
FULL_QUARTERS = 8
HALF_YEAR_WAIT = 300              # a twice-a-year reporter: its year's results come up to ~9 months after its half
YEAR_WAIT = 365 + 90               # a company that reports once a year (a 20-F): a year and a quarter


def _days(a: str, b: date) -> int | None:
    try:
        return (b - date.fromisoformat(str(a)[:10])).days
    except (TypeError, ValueError):
        return None


def _bare(bare: dict | None) -> tuple[str, list[str]]:
    """A company with no record, by what it files (`earnings_bare`): a SPAC or a fund has nothing to
    tabulate; a company listed recently that has reported nothing yet is as current as it can be;
    a foreign filer or one whose filings hold no figure is a gap, named."""
    from api.services import earnings_bare as eb
    kind_ = (bare or {}).get("kind")
    if kind_ in eb.NOT_A_GAP:
        return "not_applicable", [f"no table: {_BARE_WORDS[kind_]}"]
    if kind_ == eb.NEW:
        return "noted", [f"no table: {_BARE_WORDS[kind_]}"]
    if kind_ in _BARE_WORDS:
        return "missing", [f"no table: {_BARE_WORDS[kind_]}"]
    return "missing", ["no record built yet"]


_BARE_WORDS = {"blank_check": "a blank-check company (SPAC)", "fund": "a fund or trust",
               "new_listing": "listed recently, nothing reported yet",
               "foreign_filer": "a foreign filer, results only in its releases",
               "no_figures": "its filings hold no EPS or sales"}


def _not_a_company_now(sym: str) -> str | None:
    """Why `sym` has nothing more to tabulate though it may hold a record: it stopped reporting
    (`earnings_gone`: a Form 15, most often a buyout) or it is a fund (GLD, a gold trust that files
    10-Qs). None for a company that reports."""
    try:
        from api.services import earnings_gone
        gone = earnings_gone.held(sym)
        if gone:
            return ("no table: stopped reporting (deregistered)" if gone["kind"] == earnings_gone.DEREGISTERED
                    else "no table: trades under another ticker now")
        from api.services import ticker_search_index as tsi
        if tsi.is_fund(sym):
            return f"no table: {_BARE_WORDS['fund']}"
    except Exception as e:  # noqa: BLE001 -- unknown: judged as a company
        _log.debug("coverage apart %s: %s", sym, e)
    return None


def judge(payload: dict | None, held_out: list[str] | None, today: date,
          bare: dict | None = None) -> tuple[str, list[str]]:
    """(state, reasons) for one company. `payload` is the record shown (None: nothing is);
    `held_out` is what was wrong with tonight's record, when it failed the pack's checks;
    `bare`, for a company with no record, is why (`earnings_bare.held`)."""
    if payload is None:
        if held_out:
            return "missing", [f"held out: {held_out[0]}"]
        return _bare(bare)
    reasons: list[str] = []
    if held_out:
        reasons.append(f"last good record shown: {held_out[0]}")
    reported = [q for q in payload.get("quarters") or [] if q.get("reported") and not q.get("preliminary")]
    if not reported:
        cal = (payload.get("meta") or {}).get("fiscal_calendar") or {}
        why = "no reported quarters" + (" (a fund or non-US listing)" if cal.get("known") is False else "")
        return "missing", [why]
    latest = reported[0]
    age = _days(latest.get("report_date"), today)
    half = payload.get("half_year") or {}
    if half.get("period_end"):       # a company that reports every six months: its half is its report
        h = _days(half.get("filed"), today)
        age = h if h is not None and (age is None or h < age) else age
        reasons.append(f"reports every six months: six months to {half['period_end']} shown")
    nxt = _days((payload.get("summary") or {}).get("next_report_date") or payload.get("next_report_date"), today)
    wait = (HALF_YEAR_WAIT if payload.get("period_months") == 6
            else YEAR_WAIT if payload.get("period_months") == 12 else allowed(reported))
    if age is not None and age > wait and not (nxt is not None and abs(nxt) <= DUE_WINDOW):
        return "missing", [f"no report since {str(latest.get('report_date'))[:10]}"]
    blank = [k for k, f in (("EPS", "eps_actual"), ("sales", "revenue_actual")) if latest.get(f) is None]
    if len(blank) == 2:
        return "missing", [f"{latest.get('label')}: no figures"]
    if blank:
        reasons.append(f"{latest.get('label')}: no {blank[0]}")
    if not payload.get("estimates"):
        reasons.append("no analyst estimates")
    if payload.get("period_months") == 6:              # two years is four halves
        if len(reported) < FULL_QUARTERS // 2:
            reasons.append(f"{len(reported)} halves on record")
    elif payload.get("period_months") == 12:           # a company that reports once a year: two years
        if len(reported) < FULL_QUARTERS // 4:
            reasons.append(f"{len(reported)} years on record")
    elif len(reported) < FULL_QUARTERS:
        reasons.append(f"{len(reported)} quarters on record")
    return ("noted" if reasons else "complete"), reasons


_SINCE_KINDS = (("is not in the record", "a filing the record does not carry"),
                ("reports yearly", "reports yearly, year shown"),
                ("six-month results are due", "reports every six months, next half not due yet"),
                ("the company is late", "the company is late"),
                ("foreign filer", "foreign interim results not carried"),
                ("nothing filed since", "nothing filed"),
                ("not an SEC filer", "not an SEC filer"))


def kind(reason: str) -> str:
    """A reason without its company's particulars, to count: "held out: one quarter twice" is
    "held out", "FY2026 Q3: no EPS" is "latest quarter: no EPS", "7 quarters on record" is
    "short history"."""
    if reason.startswith(("held out", "last good record shown")):
        return reason.split(":")[0]
    if reason.startswith("no report since"):
        for phrase, short in _SINCE_KINDS:
            if phrase in reason:
                return f"no report since: {short}"
        return "no report since"
    if reason.startswith("reports every six months: six months to"):
        return "reports every six months, half shown"
    if reason.endswith(("quarters on record", "halves on record", "years on record")):
        return "short history"
    if reason.startswith("FY") and ": " in reason:
        return "latest quarter: " + reason.split(": ", 1)[1]
    return reason


def allowed(reported: list) -> int:
    """How long this company may go without a report before one is missing: a quarter and a
    half, or, for a company whose reports run half a year apart (many foreign filers), a half
    and a quarter. One report alone says nothing of the rhythm, so it gets the longer wait."""
    ends = []
    for q in reported[:5]:
        try:
            ends.append(date.fromisoformat(str(q.get("report_date"))[:10]))
        except (TypeError, ValueError):
            continue
    gaps = sorted((a - b).days for a, b in zip(ends, ends[1:]) if (a - b).days > 0)
    if not gaps:
        return HALF_YEARLY + 90
    rhythm = gaps[len(gaps) // 2]
    return rhythm + 90 if rhythm >= HALF_YEARLY else STALE_DAYS


def _checked(payload: dict | None) -> bool:
    """The latest reported quarter confirmed by the SEC filing or the company's own release."""
    for q in (payload or {}).get("quarters") or []:
        if q.get("reported") and not q.get("preliminary"):
            return bool(q.get("sales_checked") or q.get("eps_checked") or q.get("eps_gaap_checked"))
    return False


# ── why a company has no recent report: what it has filed since ────────────
_RESULTS = ("10-Q", "10-K", "20-F", "40-F")      # a period's results (an amendment adds no period)
_FOREIGN = ("20-F", "20-F/A", "6-K", "40-F")
SAME_QUARTER_DAYS = 21                          # the 10-Q that follows the release is the same quarter


def since(filings: list[tuple[str, str]], last: str, due: str | None = None,
          today: date | None = None) -> tuple[str, str]:
    """(state, reason) for a company with no report since `last`, from [(form, filing date)]
    of what it filed with the SEC. A late notice or nothing at all is the company's own state
    (the record is as current as the company); interim results a foreign filer files by 6-K, or
    a 10-Q the record does not carry, are ours to name as missing; unless `due`, the day a
    twice-a-year reporter's next half must be furnished by, is still ahead (the company is not late)."""
    after = sorted(((f, d) for f, d in filings if d > last), key=lambda x: x[1])
    forms = {f for f, _ in after}
    try:
        cut = (date.fromisoformat(last) + timedelta(days=SAME_QUARTER_DAYS)).isoformat()
    except ValueError:
        cut = last
    results = [(f, d) for f, d in after if f in _RESULTS and d > cut]
    if results:
        return "missing", f"a {results[-1][0]} filed {results[-1][1]} is not in the record"   # the latest
    late = [(f, d) for f, d in after if f.startswith("NT ")]
    if late:
        return "noted", f"the company is late: {late[-1][0]} filed {late[-1][1]}"
    if forms & set(_FOREIGN):
        if due and today and today.isoformat() <= due:
            return "noted", f"reports every six months: the next six-month results are due by {due}"
        return "missing", "foreign filer: its interim results (6-K) are not carried"
    return "noted", f"nothing filed since {last}"


def _sec_filings(cik: int) -> list[tuple[str, str]]:
    from api.services.fundamentals_pit import sec_client
    r = ((sec_client.get_json(f"{sec_client.DATA}/submissions/CIK{cik:010d}.json").get("filings") or {})
         .get("recent") or {})
    return list(zip(r.get("form", []), r.get("filingDate", [])))


_ANNUAL_FORMS = ("20-F", "40-F")


def annual_held(payload: dict | None, form: str, filed: str) -> int | None:
    """The fiscal year of the record's annual results that an annual report (20-F / 40-F) filed on
    `filed` is the report OF, when the record holds it: filed in year Y, it reports the year that
    ended in Y - 1 (or in Y, for a year ending early in it). None when the record lacks it."""
    if form not in _ANNUAL_FORMS:
        return None
    years = [a.get("fiscal_year") for a in ((payload or {}).get("annual") or {}).get("reported") or []
             if isinstance(a.get("fiscal_year"), int) and not a.get("estimate")]
    try:
        y = int(filed[:4])
    except (TypeError, ValueError):
        return None
    return max(years) if years and max(years) >= y - 1 else None


def _half_due(payload: dict | None) -> str | None:
    """When a company that may report every six months owes its next half: from its latest period."""
    rep = [q for q in (payload or {}).get("quarters") or [] if q.get("reported")]
    if not rep or (payload or {}).get("period_months") != 6:
        return None                  # only a record that reads twice a year: a quarter missed is missing
    from api.services import earnings_half
    return earnings_half.due(rep[0].get("period_end"))


def _explain(listed: dict, lookup, tickers, shown: dict | None = None, today: date | None = None) -> None:
    """Replace "no report since" with what the company filed since, in place. Read only for
    those companies (a few dozen a night); one that cannot be read keeps its first reason. An
    annual report whose year the record's annual results already hold is not a hole: the
    company reports yearly, and the year is shown."""
    for sym, entry in listed.items():
        first = entry["why"][0]
        if not first.startswith("no report since "):
            continue
        cik = tickers.get(sym)
        if not cik:
            entry["why"] = [f"{first}; not an SEC filer"]
            continue
        try:
            state, reason = since(lookup(cik), first[len("no report since "):],
                                  _half_due((shown or {}).get(sym)), today)
        except Exception as e:  # noqa: BLE001 -- one company's filings never stop the report
            _log.debug("coverage lookup %s: %s", sym, e)
            continue
        m = re.match(r"a (\S+) filed (\d{4}-\d{2}-\d{2}) is not in the record$", reason)
        fy = annual_held((shown or {}).get(sym), m.group(1), m.group(2)) if m else None
        if fy is not None:
            state, reason = "noted", f"reports yearly: its {m.group(1)} filed {m.group(2)} is in the record as FY{fy}"
        entry["state"], entry["why"] = state, [f"{first}: {reason}"]


def report(syms, shown: dict, bad: dict, today: date | None = None, lookup=None, tickers=None) -> dict:
    """Tonight's report over `syms`, stored with its totals added to the history."""
    today = today or date.today()
    states: Counter = Counter()
    reasons: Counter = Counter()
    listed: dict = {}
    checked = 0
    from api.services import earnings_bare
    for sym in syms:
        apart = _not_a_company_now(sym)
        if apart:                    # stopped reporting, or a fund with a record: nothing more to tabulate
            listed[sym] = {"state": "not_applicable", "why": [apart]}
            continue
        nothing = shown.get(sym) is None and not bad.get(sym)
        state, why = judge(shown.get(sym), bad.get(sym), today, earnings_bare.held(sym) if nothing else None)
        if why:
            listed[sym] = {"state": state, "why": why}
        checked += _checked(shown.get(sym))
    try:
        if tickers is None:
            from api.services.fundamentals_pit import sec_client
            tickers = sec_client.company_tickers()
        _explain(listed, lookup or _sec_filings, tickers, shown, today)
    except Exception as e:  # noqa: BLE001 -- without the SEC, the reasons stay as judged
        _log.debug("coverage explain: %s", e)
    for sym in syms:
        state, why = (listed[sym]["state"], listed[sym]["why"]) if sym in listed else ("complete", [])
        states[state] += 1
        for w in why:
            reasons[kind(w)] += 1
    total = sum(states.values())
    totals = {"day": today.isoformat(), "companies": total,
              "complete": states["complete"], "noted": states["noted"], "missing": states["missing"],
              # a SPAC or a fund: listed as a company, nothing to tabulate. Counted, and out of the share.
              "not_applicable": states["not_applicable"],
              "shown_pct": (round(100 * (total - states["not_applicable"] - states["missing"])
                                  / (total - states["not_applicable"]), 2)
                            if total > states["not_applicable"] else 0.0),
              "latest_checked": checked,
              "fresh": _fresh(today),
              "reasons": dict(reasons.most_common(12))}
    snap_store.put(_KIND, _KEY, {**totals, "companies_listed": listed}, KEEP_S)
    held = snap_store.get(_HISTORY, _KEY)
    days = [d for d in (held[0] if held and isinstance(held[0], list) else []) if d.get("day") != totals["day"]]
    days = (days + [{k: v for k, v in totals.items() if k != "reasons"}])[-HISTORY_DAYS:]
    snap_store.put(_HISTORY, _KEY, days, HISTORY_DAYS * 86400)
    return totals


def _fresh(today: date) -> dict | None:
    """How fresh the last whole report day was (earnings_live): the day before tonight's."""
    d = today - timedelta(days=1)
    while d.weekday() > 4:
        d -= timedelta(days=1)
    try:
        from api.services import earnings_live
        return earnings_live.freshness(d.isoformat())
    except Exception as e:  # noqa: BLE001 -- the report stands without it
        _log.debug("coverage freshness: %s", e)
        return None


def current() -> dict:
    """Tonight's report and the history, for the admin view."""
    held = snap_store.get(_KIND, _KEY)
    hist = snap_store.get(_HISTORY, _KEY)
    return {"report": held[0] if held else None, "history": hist[0] if hist else []}

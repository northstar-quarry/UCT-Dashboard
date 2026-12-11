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

from collections import Counter
from datetime import date

from api.services import fundamentals_snapshot_store as snap_store

_KIND, _KEY = "earnings_coverage", "*"
_HISTORY = "earnings_coverage_history"
KEEP_S = 30 * 86400
HISTORY_DAYS = 180
STALE_DAYS = 135                  # a quarter is ~91 days; a company this long without one has missed it
HALF_YEARLY = 140                 # reports this far apart, as a rule: a company that reports twice a year
DUE_WINDOW = 30                   # a report dated this close, either side, is due rather than missed
FULL_QUARTERS = 8


def _days(a: str, b: date) -> int | None:
    try:
        return (b - date.fromisoformat(str(a)[:10])).days
    except (TypeError, ValueError):
        return None


def judge(payload: dict | None, held_out: list[str] | None, today: date) -> tuple[str, list[str]]:
    """(state, reasons) for one company. `payload` is the record shown (None: nothing is);
    `held_out` is what was wrong with tonight's record, when it failed the pack's checks."""
    if payload is None:
        return "missing", [f"held out: {held_out[0]}" if held_out else "no record built yet"]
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
    nxt = _days((payload.get("summary") or {}).get("next_report_date") or payload.get("next_report_date"), today)
    if age is not None and age > allowed(reported) and not (nxt is not None and abs(nxt) <= DUE_WINDOW):
        return "missing", [f"no report since {str(latest.get('report_date'))[:10]}"]
    blank = [k for k, f in (("EPS", "eps_actual"), ("sales", "revenue_actual")) if latest.get(f) is None]
    if len(blank) == 2:
        return "missing", [f"{latest.get('label')}: no figures"]
    if blank:
        reasons.append(f"{latest.get('label')}: no {blank[0]}")
    if not payload.get("estimates"):
        reasons.append("no analyst estimates")
    if len(reported) < FULL_QUARTERS:
        reasons.append(f"{len(reported)} quarters on record")
    return ("noted" if reasons else "complete"), reasons


def kind(reason: str) -> str:
    """A reason without its company's particulars, to count: "held out: one quarter twice" is
    "held out", "FY2026 Q3: no EPS" is "latest quarter: no EPS", "7 quarters on record" is
    "short history"."""
    if reason.startswith(("held out", "last good record shown")):
        return reason.split(":")[0]
    if reason.startswith("no report since"):
        return "no report since"
    if reason.endswith("quarters on record"):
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


def report(syms, shown: dict, bad: dict, today: date | None = None) -> dict:
    """Tonight's report over `syms`, stored with its totals added to the history."""
    today = today or date.today()
    states: Counter = Counter()
    reasons: Counter = Counter()
    listed: dict = {}
    checked = 0
    for sym in syms:
        state, why = judge(shown.get(sym), bad.get(sym), today)
        states[state] += 1
        for w in why:
            reasons[kind(w)] += 1
        if why:
            listed[sym] = {"state": state, "why": why}
        checked += _checked(shown.get(sym))
    total = sum(states.values())
    totals = {"day": today.isoformat(), "companies": total,
              "complete": states["complete"], "noted": states["noted"], "missing": states["missing"],
              "shown_pct": round(100 * (total - states["missing"]) / total, 2) if total else 0.0,
              "latest_checked": checked,
              "reasons": dict(reasons.most_common(12))}
    snap_store.put(_KIND, _KEY, {**totals, "companies_listed": listed}, KEEP_S)
    held = snap_store.get(_HISTORY, _KEY)
    days = [d for d in (held[0] if held and isinstance(held[0], list) else []) if d.get("day") != totals["day"]]
    days = (days + [{k: v for k, v in totals.items() if k != "reasons"}])[-HISTORY_DAYS:]
    snap_store.put(_HISTORY, _KEY, days, HISTORY_DAYS * 86400)
    return totals


def current() -> dict:
    """Tonight's report and the history, for the admin view."""
    held = snap_store.get(_KIND, _KEY)
    hist = snap_store.get(_HISTORY, _KEY)
    return {"report": held[0] if held else None, "history": hist[0] if hist else []}

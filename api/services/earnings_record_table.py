"""The earnings record (`earnings_intel`) in the older table shape, for the server's own readers: the
assistant's `earnings` kind, the letter's cards, the fundamentals monitor. The browser's copy of this
is `app/src/lib/earningsTable.js`; a shared fixture in tests/test_earnings_record_table.py holds the
two together. Nothing here computes a number the record already carries, so nothing that reads it can
disagree with the table a member is looking at."""
from __future__ import annotations

import time
from datetime import date

BACK, AHEAD = 8, 4


def _place(q: dict) -> int:
    return q["fiscal_year"] * 4 + q["fiscal_quarter"]


def _label(q: dict) -> str:
    return f"{q['fiscal_year']} Q{q['fiscal_quarter']}"


def _round(v, places):
    return None if v is None else round(float(v), places)


def _quarters_behind(last: dict | None, now: float) -> int:
    """Quarters behind a typical filer, which has reported by 60 days after its quarter ends."""
    try:
        end = date.fromisoformat(str((last or {}).get("period_end"))[:10])
    except ValueError:
        return 0
    return max(0, ((date.fromtimestamp(now) - end).days - 60) // 91)


def shape(intel: dict | None, now: float | None = None) -> dict | None:
    """None when there is no record; `quarterly` and `annual` both read oldest first."""
    if not isinstance(intel, dict) or not (intel.get("quarters") or intel.get("estimates") or intel.get("annual")):
        return None
    placed = lambda rows: sorted((q for q in rows or [] if q.get("fiscal_year") and q.get("fiscal_quarter")), key=_place)
    reported = placed(intel.get("quarters"))
    ahead = placed(intel.get("estimates"))[:AHEAD]
    last = reported[-1] if reported else None
    annual = intel.get("annual") or {}
    years = sorted((annual.get("reported") or []) + (annual.get("estimates") or []), key=lambda y: y["fiscal_year"])
    return {
        "ticker": intel.get("ticker"),
        "currency": intel.get("currency"),
        "quarters_currency": intel.get("quarters_currency") or intel.get("currency"),
        "reported_through": _label(last) if last else None,
        "stale_quarters": _quarters_behind(last, time.time() if now is None else now),
        "quarterly": [{
            "label": _label(q), "reported": True,
            "eps_actual": q.get("eps_actual"), "eps_estimate": q.get("eps_estimate"),
            "eps_surprise_pct": _round(q.get("eps_surprise_pct"), 1),
            "rev_actual": q.get("revenue_actual"), "rev_estimate": q.get("revenue_estimate"),
            "rev_surprise_pct": _round(q.get("rev_surprise_pct"), 1),
        } for q in reported[-BACK:]] + [{
            "label": _label(q), "reported": False, "report_date": q.get("report_date"),
            "eps_estimate": q.get("eps_estimate"), "rev_estimate": q.get("revenue_estimate"),
            "eps_est_chg_pct": _round(q.get("eps_yoy_pct"), 1),
            "rev_est_chg_pct": _round(q.get("rev_yoy_pct"), 1),
        } for q in ahead],
        "annual": [{
            "year": y["fiscal_year"], "estimate": bool(y.get("estimate")),
            "eps": y.get("eps"), "sales": y.get("revenue"),
            "eps_chg_pct": _round(y.get("eps_yoy_pct"), 0), "sales_chg_pct": _round(y.get("rev_yoy_pct"), 0),
        } for y in years],
    }


def get_table(sym: str, now: float | None = None) -> dict:
    from api.services import earnings_intel
    s = (sym or "").upper().strip()
    return shape(earnings_intel.get_earnings(s), now) or {"ticker": s, "annual": [], "quarterly": []}

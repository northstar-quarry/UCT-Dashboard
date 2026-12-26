"""Normalized earnings intelligence for the Company Intelligence panel.

ONE MODEL, ONE ENDPOINT
The Earnings tab used to assemble itself from three endpoints — this one for
reported quarters, `/api/fundamentals/earnings-table` for forward estimates and
annual history, `/api/fundamentals/{sym}` for the next report date. They
disagreed about fiscal labels ("2026 Q4" beside "FY2026 Q3"), duplicated growth
maths, and one of them was paid-gated, so a free member silently lost every
estimate and the whole Annual view. This module now owns all of it: reported
quarters, forward quarters, annual history, annual estimates and the summary.

WHY THAT ALSO SETTLES THE PAYWALL (product decision, 2026-09-07)
The gate on `earnings-table` was never about who is entitled to the data — it
was cost control on FMP-Ultimate call volume (its stated AlphaVantage
justification lapsed when that leg was removed on 2026-08-05). This module makes
the gate unnecessary rather than bypassing it: assembly is COMPANY-level and
shared, persisted to the same snapshot store as the other panels, so the first
viewer of a ticker pays once and every later viewer — free or paid — is served
from storage. It is strictly cheaper than what it replaces, because the old path
polled a per-request paid endpoint every five minutes per user per ticker.
`earnings-table` keeps its gate; it simply is not on the Earnings tab's path.

FISCAL PERIODS (the audit's top finding)
Provider rows do not carry the company's own fiscal label, and the previous
derivation assumed a calendar fiscal year, which put Micron and Microsoft two
quarters out and NVIDIA and Walmart a full year out. Fiscal identity now comes
from `fiscal_calendar.FiscalCalendar`, anchored on the fiscal-year-end dates the
company itself filed. Everything — tier-1 consensus rows, tier-2 statement rows,
forward estimates — is placed on that one calendar, which is also what makes the
two tiers joinable at all.

SOURCE PRECEDENCE — explicit, not "whoever answered first":
  1. FMP / Finnhub via earnings_estimates — the only sources carrying CONSENSUS
     estimates, so the only ones that can produce a surprise.
  2. The quarterly income statement via financial_statements — reported EPS
     and revenue ACTUALS only. Already cached for the Financials tab, and the
     source of the fiscal anchors. financial_statements reads FMP first and
     Yahoo Finance (yfinance) only for a ticker FMP holds no statements for;
     each row and `meta.actuals_source` name the one that answered
     (`fmp-statement` / `yfinance-statement`).
Actuals from tier 2 never invent an estimate, and a quarter whose actual and
estimate come from different bases never gets a surprise.

EPS BASIS — the trap in earnings data. FMP's `epsActual` is the
consensus-comparable figure (typically adjusted/non-GAAP); an income
statement's Diluted EPS is GAAP. Comparing one against the other's estimate
would manufacture a fake surprise, so every quarter records `eps_basis` and a
surprise is computed ONLY when actual and estimate share a basis.

CACHING — company-level and shared. Reported quarters are immutable, so the
payload persists to the same SQLite store the other panels use. Freshness is
proximity-weighted off `next_report_date`: far from a report the payload is good
for a day, inside the report window it drops to minutes, because that is the
only time the numbers actually move.
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import date, datetime

from api.services import fundamentals_snapshot_store as snap_store
from api.services import report_date
from api.services.cache import cache
from api.services.fiscal_calendar import FiscalCalendar, label as fiscal_label

_log = logging.getLogger(__name__)

# VERSIONED: the normalized row shape is part of what gets persisted, so widening
# it must invalidate stored payloads — otherwise every ticker keeps serving the
# older shape and the new fields read as missing data. Bump on schema change.
#   v4: fiscal_calendar identity, forward quarters + annual folded in, whole
#       payload served without an entitlement check.
#   v5: all-null statement periods dropped; meta.fiscal_calendar.style renamed
#       to quarter_basis. Caught in validation BY this rule — v4 payloads kept
#       serving the old shape from disk until the bump, which is precisely the
#       failure the comment above warns about.
#   v6: per-quarter net_margin_delta_pp, plus margin facts and series on the
#       summary, for the Earnings Quality block.
#   v7: summary.next_report_date is resolved DIRECTLY when no forward estimate
#       carried one. Persisted payloads hold the old null, so without this bump
#       every cached ticker would keep saying "Date TBD" after the fix shipped.
# v9: `reaction` is now the CLOSE-TO-CLOSE move of the reacting session (was
# the opening gap), and the report date is the announcement rather than the
# later of two disagreeing providers. Both change stored VALUES, so a cached v8
# payload would keep serving MU's FY2026 Q3 as -6.3% instead of +15.7%.
#
# Safe to bump now in a way it was not this morning: `_has_quarterly` refuses to
# persist a build that lost its quarters, so a failed cold rebuild costs an hour
# rather than weeks of "No earnings history is available".
# v10: the announcement-date fix only actually took effect here — v9 shipped it
# with the min() comparing the incoming date against itself, so MU kept
# 2026-06-30 and the reaction measured the wrong session.
# v11 (2026-12-10): quarters that gap-fill legs date by PERIOD END are placed on that
# period (they landed one quarter early: MMC, BK, SNDK, COST printed one quarter twice);
# a feed that reports in another currency than its estimates (TSM: USD history, TWD
# consensus) is scaled; growth never crosses EPS bases; four forward quarters.
_KIND = "earnings_intel_v18"
_STALE_MAX = 45 * 86400
# A build that came back without its quarterly series is held only this
# long, and never written to disk, so a transient provider failure costs
# an hour rather than weeks of "No earnings history is available".
_PARTIAL_TTL = 3600
# Proximity-weighted freshness: estimates and a pending print move, settled
# history does not.
_TTL_FAR = 24 * 3600        # > 10 days from the next report
_TTL_NEAR = 3 * 3600        # within 10 days
_TTL_WINDOW = 15 * 60       # within ~2 days either side of the report

_QUARTERS_BACK = 40         # how far the history reaches when data supports it: ten years
_SUMMARY_QUARTERS = 12      # what the streaks (the Screener's too), beat rates and reactions are read over
_RECENT_YEARS = 3           # back to here every feed is asked; older years come from what is already in hand
_FORWARD_QUARTERS = 8       # how many consensus quarters ahead to carry
# The estimates feed opens with quarters already reported (its window reaches 130 days
# back), so asking it for exactly _FORWARD_QUARTERS left one. Ask wide, then keep.
_FORWARD_ASK = 12

_refreshing: set[str] = set()
_lock = threading.Lock()


# ── math with honest edge cases ─────────────────────────────────────────────
def _yoy(cur, prior):
    """(pct, note). A percentage across a sign change is meaningless, so those
    cases return a NOTE instead of a number."""
    if cur is None or prior is None:
        return None, None
    if prior == 0:
        return None, None
    if prior < 0 and cur >= 0:
        return None, "turned_profitable"
    if prior > 0 and cur < 0:
        return None, "turned_negative"
    if prior < 0 and cur < 0:
        # both losses: shrinking loss is an improvement, expressed on magnitudes
        return ((abs(prior) - abs(cur)) / abs(prior)) * 100.0, (
            "loss_narrowing" if abs(cur) < abs(prior) else "loss_widening")
    return ((cur - prior) / abs(prior)) * 100.0, None


def _surprise(actual, estimate, *, eps: bool):
    """(pct, abs, note). Percent surprise is unusable when the estimate sits near
    zero — a $0.01 estimate and a $0.03 actual is '+200%', which overstates a
    two-cent beat. Those return the absolute surprise instead."""
    if actual is None or estimate is None:
        return None, None, None
    diff = actual - estimate
    if eps and abs(estimate) < 0.05:
        return None, diff, "near_zero_estimate"
    if estimate == 0:
        return None, diff, "zero_estimate"
    return (diff / abs(estimate)) * 100.0, diff, None


def _is_gaap(q) -> bool:
    return str((q or {}).get("eps_basis") or "").startswith("gaap")


def _gaap_of(q) -> float | None:
    return q.get("eps_gaap") if q.get("eps_gaap") is not None else (q.get("eps_actual") if _is_gaap(q) else None)


def _eps_yoy(q: dict, prior: dict | None) -> tuple:
    """EPS growth against the same quarter a year earlier, on one basis. Where the two quarters' EPS are
    on different bases (adjusted against GAAP), GAAP against GAAP where both quarters carry it
    (`gaap_basis`); else none (`basis_differs`). ARGX's FY2026 Q2 (2026-12-15) showed no growth against
    a year-ago quarter with only its GAAP $3.74, while its own GAAP $7.32 was held: +96%."""
    if prior and _is_gaap(q) != _is_gaap(prior):
        now, then = _gaap_of(q), _gaap_of(prior)
        if now is None or then is None:
            return None, "basis_differs"
        pct, note = _yoy(now, then)
        return (pct, note or "gaap_basis") if pct is not None or note else (None, "basis_differs")
    return _yoy(q.get("eps_actual"), prior.get("eps_actual") if prior else None)


def _prev_fiscal(fy, fq):
    """The fiscal quarter immediately before (fy, fq)."""
    if not fy or not fq:
        return None
    return (fy, fq - 1) if fq > 1 else (fy - 1, 4)


def _year_ago_fiscal(fy, fq):
    return (fy - 1, fq) if fy and fq else None


# ── the company's fiscal calendar ───────────────────────────────────────────
# The calendar has always been built from the newest four fiscal-year ends and
# the newest five quarter ends, because that is what the statements carried. The
# FMP statements reach back twelve years and twenty-four quarters, and the
# calendar reads ALL of what it is given:
#   * every year end goes into deciding whether the company keeps a 52/53-week
#     year, so a fiscal-year-end change a decade ago (a December year end moved
#     to June, say) would read as that drift and shift the quarter numbers of a
#     company that has changed nothing since;
#   * a filed quarter end replaces a generated one when a report is placed, and
#     on a calendar read as 52/53-week the two are not the same date.
# So the calendar keeps reading the window it always read, and the fiscal labels
# of a company do not depend on which source answered. The deeper history still
# reaches the statements themselves (tier 2 below reads every quarter).
_ANCHOR_YEARS = 4
_ANCHOR_QUARTERS = 5
_SOURCE_FMP = "FMP"                    # financial_statements.SOURCE_LICENSED
_SOURCE_EDGAR = "SEC EDGAR"            # financial_statements.SOURCE_EDGAR
_SOURCE_YAHOO = "Yahoo Finance"        # financial_statements.SOURCE_FALLBACK: never in the record (T-73)


def _statement_source(statements: dict) -> str:
    """The tier-2 source token for the statements that answered."""
    src = ((statements or {}).get("meta") or {}).get("source")
    if src == _SOURCE_EDGAR:
        return "sec-edgar-statement"
    return "fmp-statement" if src == _SOURCE_FMP else "yfinance-statement"


def _newest(rows, keep: int) -> list:
    rows = [p for p in (rows or []) if isinstance(p, dict)]
    return sorted(rows, key=lambda p: str(p.get("period") or ""), reverse=True)[:keep]


def _anchor_view(statements: dict) -> dict:
    """The statements as the calendar reads them: the same payload with the
    income periods cut to the newest `_ANCHOR_YEARS` years and
    `_ANCHOR_QUARTERS` quarters when FMP supplied them. A Yahoo Finance payload
    is passed through untouched."""
    inc = (statements or {}).get("income")
    if (not isinstance(inc, dict)
            or ((statements.get("meta") or {}).get("source") != _SOURCE_FMP)):
        return statements
    return {**statements, "income": {**inc,
                                     "annual": _newest(inc.get("annual"), _ANCHOR_YEARS),
                                     "quarterly": _newest(inc.get("quarterly"), _ANCHOR_QUARTERS)}}


def _calendar_for(statements: dict) -> FiscalCalendar | None:
    """Anchored on the company's own filed fiscal-year ends where possible; a
    fiscal-year-end MONTH is the weaker fallback; nothing at all is the honest
    third case, in which quarters go unlabelled rather than guessed."""
    cal = FiscalCalendar.from_statements(_anchor_view(statements))
    if cal:
        return cal
    fye = ((statements or {}).get("meta") or {}).get("fiscal_year_end")   # "MM-DD"
    if fye:
        try:
            return FiscalCalendar.from_year_end_month(int(str(fye)[:2]))
        except (ValueError, TypeError):
            pass
    return None


def _cash_by_period(statements: dict, period: str) -> dict:
    rows = ((statements or {}).get("cashflow") or {}).get(period) or []
    return {str(r.get("period")): r.get("values") or {} for r in rows if isinstance(r, dict)}


def _profit(v: dict, cash: dict | None) -> dict:
    """What one filed period says beyond EPS and sales. A figure the filing lacks is absent."""
    rev, out = v.get("revenue"), {}
    if rev and rev > 0:
        # A "gross profit" equal to sales is a filer that reports no cost of sales (a bank).
        if v.get("gross_profit") not in (None, rev):
            out["gross_margin_pct"] = round(v["gross_profit"] / rev * 100, 2)
        if v.get("operating_income") is not None:
            out["operating_margin_pct"] = round(v["operating_income"] / rev * 100, 2)
    if v.get("shares_diluted"):
        out["shares_diluted"] = v["shares_diluted"]
    if (cash or {}).get("free_cash_flow") is not None:
        out["free_cash_flow"] = cash["free_cash_flow"]
    return out


# ── tier 2: quarterly ACTUALS from the statements we already cache ──────────
def _actuals_from_statements(statements: dict, cal: FiscalCalendar | None) -> dict:
    """{(fiscal_year, fiscal_quarter): row} of reported EPS/revenue from the
    quarterly income statement. GAAP diluted EPS — labelled as such, never
    silently mixed with a consensus estimate. Each row's `source` names the
    statements source that answered."""
    out = {}
    source = _statement_source(statements)
    rows = ((statements or {}).get("income") or {}).get("quarterly") or []
    cash = _cash_by_period(statements, "quarterly")
    for p in rows:
        period = str(p.get("period") or "")[:10]
        if len(period) < 10:
            continue
        info = cal.resolve(period) if cal else {}
        fy, fq = info.get("fiscal_year"), info.get("fiscal_quarter")
        if not fy or not fq:
            continue
        v = p.get("values") or {}
        rev, ni = v.get("revenue"), v.get("net_income")
        # A source can return a trailing period with every figure blank (yfinance:
        # Walmart's 2025-01-31 column, observed 2026-09-07). Carrying it would
        # put a row of em dashes in the table — an empty cell is a design
        # failure, not data. Tier 1 already drops its equivalent.
        if rev is None and v.get("eps_diluted") is None:
            continue
        # After-tax margin per quarter. Growth without margin corroboration is
        # the classic trap — a sales surge funded by discounting looks identical
        # to a real one until you see the margin. Free: same statement row.
        margin = (ni / rev * 100.0) if (rev not in (None, 0) and ni is not None) else None
        out[(fy, fq)] = {
            "period_end": period,
            "fiscal_year": fy, "fiscal_quarter": fq,
            "fiscal_confidence": info.get("confidence"),
            "eps_actual": v.get("eps_diluted"),
            "revenue_actual": rev,
            "net_margin_pct": margin,
            **_profit(v, cash.get(str(p.get("period")))),
            "eps_basis": "gaap_diluted",
            "source": source,
        }
    return out


# ── tier 1: consensus-bearing quarters ──────────────────────────────────────
def _quarters_from_estimates(sym: str, cal: FiscalCalendar | None) -> dict:
    """{(fiscal_year, fiscal_quarter): row} of reported quarters WITH consensus.

    FMP keys a quarter by its REPORT date and carries no period end, so fiscal
    identity is recovered by asking the calendar which quarter a report
    published on that date was reporting on. Without a calendar we cannot place
    these rows at all, and say so rather than falling back to calendar quarters.
    """
    rows: dict = {}
    if cal is None:
        return rows
    try:
        from api.services import earnings_estimates as ee
    except Exception:  # noqa: BLE001
        return rows
    this_year = date.today().year
    collisions = 0
    reports = _placed_reports(sym, cal, this_year - _QUARTERS_BACK // 4)
    batches = [reports]
    for year in range(this_year - _RECENT_YEARS, this_year + 1):
        try:
            got = ee.get_year_earnings(sym, year, fresh=True) or []
        except Exception as e:  # noqa: BLE001
            _log.debug("get_year_earnings %s %s failed: %s", sym, year, e)
            continue
        # FMP's own reports are placed already, all of them and from the whole history.
        batches.append([(r, None) for r in got if not (reports and r.get("leg") == "fmp")])
    for got in batches:
        for r, placed in got:
            if r.get("eps_actual") is None and r.get("revenue_actual") is None:
                continue
            rd = r.get("date")
            # What the date IS decides how it is placed. Only an announcement date may
            # go through the report lag; a period end put through it lands one quarter
            # early and takes that quarter's numbers with it.
            kind = r.get("date_kind") or "report"
            if placed:
                pass
            elif kind == "period_end":
                placed = {**cal.resolve(rd), "period_end": str(rd or "")[:10] or None}
            elif kind == "calendar_quarter_end":
                placed = cal.quarter_for_calendar_quarter_end(rd)
            else:
                placed = cal.period_end_for_report(rd)
            deep = kind == "report" and str(rd or "")[:4] < str(this_year - _RECENT_YEARS)
            if kind != "report":
                rd = None                     # not an announcement: no reaction, no date shown
            leg = r.get("leg")
            if leg == "yfinance":
                continue                      # no licence for Yahoo's figures (register T-73)
            statement_leg = leg == "fmp-income"
            fy, fq = placed.get("fiscal_year"), placed.get("fiscal_quarter")
            if not fy or not fq:
                continue
            # A quarter that has not ended has no result (CorVel: a December quarter "reported" by
            # Finnhub on the 10th, an older one under the wrong date).
            if str(placed.get("period_end") or "") >= date.today().isoformat():
                continue
            row = {
                "fiscal_year": fy, "fiscal_quarter": fq,
                "period_end": placed.get("period_end"),
                "fiscal_confidence": placed.get("confidence"),
                "report_date": rd,
                "eps_actual": r.get("eps_actual"),
                "eps_estimate": r.get("eps_estimate"),
                "revenue_actual": r.get("revenue_actual"),
                "revenue_estimate": r.get("revenue_estimate"),
                # FMP/Finnhub actuals are the consensus-comparable figure; a statement
                # leg's are GAAP as filed.
                "eps_basis": "gaap" if statement_leg else "consensus_comparable",
                "source": {"fmp-income": "fmp-statement", "yfinance": "yfinance-statement",
                           }.get(leg, "fmp/finnhub"),
                "_rank": 2 if statement_leg else 1 if leg == "finnhub" else 0,
                **({"_deep": True} if deep else {}),
            }
            prior = rows.get((fy, fq))
            if prior is None:
                rows[(fy, fq)] = row
                continue
            # Two reports resolving to one fiscal quarter is a data problem, not
            # a merge opportunity — combining them would fuse distinct periods.
            # Keep the one bearing a real consensus, else the later report.
            collisions += 1
            # Captured BEFORE the tiebreak below can replace the stored row.
            # Reading it afterwards compared the incoming date against itself,
            # so the min() was a no-op and MU kept 2026-06-30.
            prior_date = prior.get("report_date")
            prior_has = prior.get("eps_estimate") is not None
            new_has = row.get("eps_estimate") is not None
            # A better leg wins outright: FMP's row carries revenue and consensus that
            # Finnhub's EPS-only one does not (NVDA lost both to it).
            if row["_rank"] != prior["_rank"]:
                if row["_rank"] < prior["_rank"]:
                    rows[(fy, fq)] = row
                # The same actual is the same report on the same basis, so a consensus only
                # the other row carries still belongs to it.
                kept, other = rows[(fy, fq)], (prior if row["_rank"] < prior["_rank"] else row)
                if kept.get("eps_estimate") is None and kept.get("eps_actual") is not None \
                        and kept.get("eps_actual") == other.get("eps_actual"):
                    kept["eps_estimate"] = other.get("eps_estimate")
            elif new_has and not prior_has:
                rows[(fy, fq)] = row
            elif new_has == prior_has and str(rd or "") > str(prior.get("report_date") or ""):
                rows[(fy, fq)] = row
            # ⛔ ...but the DATE is decided separately, and it is the EARLIEST.
            #
            # The winner above is chosen on which row carries real consensus —
            # the right test for the financial fields. It is the wrong test for
            # the date. FMP and Finnhub disagree on when a quarter was reported:
            # for MU FY2026 Q3, FMP says 2026-06-24 (the announcement, after the
            # close) and Finnhub says 2026-06-30 (a later filing/period date).
            # Taking the later one made the earnings-reaction strip measure
            # 30 Jun -> 1 Jul, printing -6.3% for a print the market answered
            # with +17.6% on 25 Jun.
            #
            # A price reaction is measured from the ANNOUNCEMENT, so the
            # earliest date any provider reports for the quarter is the one that
            # can be right; a later one is always a filing artifact.
            dates = [d for d in (rd, prior_date) if d]
            if dates:
                rows[(fy, fq)]["report_date"] = min(str(d)[:10] for d in dates)
    if collisions:
        _log.info("earnings_intel %s: %d report(s) collided onto an occupied fiscal quarter",
                  sym, collisions)
    _drop_misplaced_copies(rows)
    return rows


def _drop_misplaced_copies(rows: dict) -> None:
    """In place: a row with no announcement date whose EPS and EPS estimate are, both, those of a
    dated report in another quarter is that report placed twice (Finnhub dated ARGX's May report by
    the December half it does not cover). The dated one stands."""
    dated = {}
    for k, r in rows.items():
        if r.get("report_date") and r.get("eps_actual") is not None and r.get("eps_estimate") is not None:
            dated.setdefault((r["eps_actual"], r["eps_estimate"]), set()).add(k)
    for k in [k for k, r in rows.items() if not r.get("report_date")]:
        r = rows[k]
        if r.get("eps_actual") is None or r.get("eps_estimate") is None:
            continue
        if dated.get((r["eps_actual"], r["eps_estimate"]), set()) - {k}:
            del rows[k]


def _covers_half(cal: FiscalCalendar, period_end) -> bool:
    """Is this filed period six months long: the filed period end before it about half a year back?"""
    try:
        p = date.fromisoformat(str(period_end)[:10])
    except ValueError:
        return False
    before = [e for e in cal._period_ends if e < p]
    return bool(before) and 150 <= (p - max(before)).days <= 210


def _drop_half_figures(tier1: dict, tier2: dict, cal: FiscalCalendar | None) -> None:
    """In place. A company that files halves and reports every quarter (ARGX): a filed period six
    months long is no quarter, so it is not one in the table; and a figure the feed gives a quarter
    that IS that half's total is not the quarter's (ARGX "Q2" sales $2.82B, the first half)."""
    if not cal or not cal._files_halves():
        return
    if not any(r.get("report_date") and r.get("fiscal_quarter") in (1, 3) for r in tier1.values()):
        return                            # a company that reports by the half (RIO): its halves stand
    for k in [k for k, r in tier2.items() if _covers_half(cal, r.get("period_end"))]:
        half, row = tier2.pop(k), tier1.get(k)
        if not row:
            continue
        a, b = row.get("revenue_actual"), half.get("revenue_actual")
        if a and b and abs(a / b - 1) <= 0.01:
            row["revenue_actual"], row["revenue_note"] = None, "half_year_figure"
        a, b = row.get("eps_actual"), half.get("eps_actual")
        if a is not None and b is not None and abs(a - b) <= 0.011 and abs(b) >= 0.05:
            row["eps_actual"], row["eps_note"] = None, "half_year_figure"


def _placed_reports(sym: str, cal: FiscalCalendar, since: int) -> list:
    """[(report, its fiscal quarter)] for each of FMP's reports from `since` on.

    Two reports weeks apart are never one quarter's. Where the dates alone put both there, the
    later is the next quarter's if that one had ended by then and nothing else claims it (Costco:
    Q4 on 24 September, Q1 on 10 December, its filing still to come); else the earlier is the
    quarter before's (a year-end report in April, then Q1's in May)."""
    from api.services import earnings_estimates as ee
    try:
        found = [r for r in ee.fmp_reports(sym) if r["date"][:4] >= str(since)]
    except Exception as e:  # noqa: BLE001
        _log.debug("fmp_reports %s failed: %s", sym, e)
        return []
    out = []
    for r in found:
        p = cal.period_end_for_report(r["date"])
        if p.get("fiscal_year") and p.get("fiscal_quarter"):
            out.append([r, p, p["fiscal_year"] * 4 + p["fiscal_quarter"] - 1])
    taken = {n for _, _, n in out}

    def move(item, n):
        end = cal.expected_end(n // 4, n % 4 + 1)
        lag = (date.fromisoformat(item[0]["date"]) - end).days if end else -1
        if n in taken or not _REPORT_LAG_MIN <= lag <= _REPORT_LAG_LATE:
            return False
        item[1] = {"period_end": end.isoformat(), "fiscal_year": n // 4, "fiscal_quarter": n % 4 + 1,
                   "confidence": "derived"}
        item[2] = n
        taken.add(n)
        return True
    for a, b in zip(out, out[1:]):
        if a[2] == b[2] and not move(b, b[2] + 1):
            move(a, a[2] - 1)
    return [(r, p) for r, p, _ in out]


_REPORT_LAG_MIN, _REPORT_LAG_LATE = 5, 200


# ── forward consensus quarters ──────────────────────────────────────────────
def _calendar_estimate(sym: str, cal: FiscalCalendar | None, reported: dict, estimates: list,
                       quarters: list, today: date | None = None) -> list:
    """The next quarter's consensus from Finnhub's earnings calendar where FMP gave none
    (`earnings_calendar_estimates`; ARGX 2026-12-12: none at FMP, $7.46 there). Placed by its report
    date on the company's own calendar; never over an FMP figure, never a quarter already reported,
    and never a figure ten times off the company's recent ones (a share and an ADS)."""
    if cal is None:
        return estimates
    try:
        from api.services import earnings_calendar_estimates as ece
        row = ece.next_report(sym, today)
    except Exception as e:  # noqa: BLE001 -- an extra source, never a failed build
        _log.debug("calendar estimate %s failed: %s", sym, e)
        return estimates
    if not row:
        return estimates
    if row.get("listing") and not _report_day_agrees(sym, row["date"]):
        return estimates          # another exchange's listing: only on the day this company reports
    placed = cal.period_end_for_report(row["date"]) or {}
    key = (placed.get("fiscal_year"), placed.get("fiscal_quarter"))
    if not all(key) or key in reported or (reported and key < max(reported)):
        return estimates
    eps, rev = row.get("eps"), row.get("rev")
    recent = [abs(q["eps_actual"]) for q in quarters[:4] if q.get("eps_actual") is not None]
    if eps is not None and recent and max(recent) >= 0.05 and not 0.1 <= abs(eps) / max(recent) <= 10:
        eps = None
    sales = [q["revenue_actual"] for q in quarters[:4] if q.get("revenue_actual")]
    if rev is not None and (rev <= 0 or (sales and not 0.2 <= rev / max(sales) <= 5)):
        rev = None
    if eps is None and rev is None:
        return estimates
    for e in estimates:
        if (e["fiscal_year"], e["fiscal_quarter"]) == key:
            if e.get("eps_estimate") is None and eps is not None:
                e["eps_estimate"], e["eps_estimate_source"] = eps, "finnhub-calendar"
            if e.get("revenue_estimate") is None and rev is not None:
                e["revenue_estimate"], e["revenue_estimate_source"] = rev, "finnhub-calendar"
            e["report_date"] = e.get("report_date") or row["date"]
            return estimates
    out = estimates + [{
        "fiscal_year": key[0], "fiscal_quarter": key[1], "label": fiscal_label(*key),
        "period_end": placed.get("period_end"), "report_date": row["date"],
        "fiscal_confidence": placed.get("confidence"), "reported": False,
        "eps_estimate": eps, "revenue_estimate": rev, "eps_actual": None, "revenue_actual": None,
        "source": "finnhub-calendar",
    }]
    out.sort(key=lambda r: (r["fiscal_year"], r["fiscal_quarter"]))
    return out


def _report_day_agrees(sym: str, day: str, within: int = 3) -> bool:
    """The company's own next report date (FMP's scheduled row, else Finnhub's own ask) is `day`, give or
    take `within` days: what ties a home-exchange listing (ARGX.BR) to this company and not to another
    that shares its letters."""
    try:
        from api.services import earnings_table as et
        own = et._next_report_date(sym)
        return bool(own) and abs((date.fromisoformat(str(own)[:10]) - date.fromisoformat(day[:10])).days) <= within
    except Exception as e:  # noqa: BLE001 -- unproven: not used
        _log.debug("report day %s: %s", sym, e)
        return False


def _forward_quarters(sym: str, cal: FiscalCalendar | None, reported: dict) -> list:
    """Upcoming quarters with consensus EPS/revenue, oldest-period first.

    Reuses the provider assembly `earnings_table` already owns rather than
    duplicating it, but re-derives every fiscal label through the calendar —
    that helper labels from a calendar-quarter assumption of its own.
    """
    out = []
    try:
        from api.services import earnings_table as et
        raw = et._forward_quarters(sym, _FORWARD_ASK, yahoo=False) or []
    except Exception as e:  # noqa: BLE001
        _log.debug("forward quarters failed for %s: %s", sym, e)
        return out
    seen = set()
    for r in raw:
        eps_e, rev_e = r.get("eps_estimate"), r.get("rev_estimate")
        if eps_e is None and rev_e is None:
            continue
        fy = fq = conf = None
        period_end = r.get("period_end")
        if cal and period_end:
            info = cal.resolve(period_end)
            fy, fq, conf = info.get("fiscal_year"), info.get("fiscal_quarter"), info.get("confidence")
        if (not fy or not fq) and cal and r.get("report_date"):
            placed = cal.period_end_for_report(r["report_date"])
            fy, fq = placed.get("fiscal_year"), placed.get("fiscal_quarter")
            period_end = period_end or placed.get("period_end")
            conf = placed.get("confidence")
        if not fy or not fq:
            # A provider row with no period end and no calendar cannot be placed
            # on the timeline; a sequence guess would be a fabricated label.
            continue
        if (fy, fq) in reported or (fy, fq) in seen:
            continue                      # already reported, or already carried
        # Behind the newest report is not ahead: a feed keeps an estimate for a quarter
        # whose actual it dropped, and that is a hole in history, not a forecast.
        if reported and (fy, fq) < max(reported):
            continue
        seen.add((fy, fq))
        out.append({
            "fiscal_year": fy, "fiscal_quarter": fq,
            "label": fiscal_label(fy, fq),
            "period_end": period_end,
            "report_date": r.get("report_date"),
            "fiscal_confidence": conf,
            "reported": False,
            "eps_estimate": eps_e,
            "revenue_estimate": rev_e,
            "eps_actual": None, "revenue_actual": None,
            "source": "fmp/finnhub-consensus",
        })
    out.sort(key=lambda r: (r["fiscal_year"], r["fiscal_quarter"]))
    return out[:_FORWARD_QUARTERS]


_RANGE = (("eps_low", "epsLow"), ("eps_high", "epsHigh"), ("eps_analysts", "numAnalystsEps"),
          ("revenue_low", "revenueLow"), ("revenue_high", "revenueHigh"),
          ("revenue_analysts", "numAnalystsRevenue"), ("ebitda_estimate", "ebitdaAvg"),
          ("net_income_estimate", "netIncomeAvg"))


def _add_ranges(sym: str, estimates: list) -> None:
    """The lowest and highest estimate behind each consensus, and how many analysts made it. The
    same FMP answer the consensus came from (one read, already stored), matched by period end."""
    if not estimates:
        return
    try:
        from api.services import fmp_client
        rows = fmp_client.body_or_none(fmp_client.get_analyst_estimates, sym,
                                       period="quarter", limit=40, timeout=10)
    except Exception as e:  # noqa: BLE001 -- the consensus stands without its range
        _log.debug("estimate ranges failed for %s: %s", sym, e)
        return
    by_end = {str(r.get("date") or "")[:10]: r for r in rows or [] if isinstance(r, dict)}
    for e in estimates:
        src = by_end.get(str(e.get("period_end") or "")[:10])
        if not src:
            continue
        for ours, theirs in _RANGE:
            v = src.get(theirs)
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                e[ours] = v


def _without_placeholders(estimates: list) -> list:
    """No estimate where no analyst made one. FMP fills a quarter no analyst covers with $0.00 (no
    analysts, low and high $0.00): PLAY showed $0.00 for three quarters of FY2029 (2026-12-15), and the
    pack held 652 such, every one with no analyst. A row with no estimate left is dropped."""
    out = []
    for e in estimates:
        for v, n, lo, hi in (("eps_estimate", "eps_analysts", "eps_low", "eps_high"),
                             ("revenue_estimate", "revenue_analysts", "revenue_low", "revenue_high")):
            if e.get(v) == 0 and e.get(n) == 0 and not e.get(lo) and not e.get(hi):
                e[v] = None
                e.pop(lo, None)
                e.pop(hi, None)
        if e.get("eps_estimate") is not None or e.get("revenue_estimate") is not None:
            out.append(e)
    return out


#: How an estimate has moved: what it read on earlier builds, oldest first, per quarter ahead.
_TRAIL = "earnings_estimate_trail"
_TRAIL_STEP_DAYS, _TRAIL_POINTS = 5, 24


def _add_revisions(sym: str, estimates: list, today: date | None = None) -> None:
    """`eps_30d` / `eps_90d`: the consensus about that long ago, where one was read. Kept from this
    module's own builds; the S&P 500's is older than that, in the Estimate history store."""
    today = today or date.today()
    held = snap_store.get(_TRAIL, sym)
    trail = dict(held[0]) if held and isinstance(held[0], dict) else {}
    old: dict = {}
    try:
        from api.services import estimate_history as eh
        if eh.is_enabled():
            old = eh.eps_points(sym, [str(e.get("period_end") or "")[:10] for e in estimates])
    except Exception as e:  # noqa: BLE001 -- a revision is an extra
        _log.debug("estimate history read failed for %s: %s", sym, e)
    keep: dict = {}
    for e in estimates:
        v, key = e.get("eps_estimate"), f"{e['fiscal_year']}-{e['fiscal_quarter']}"
        if v is None or e.get("converted"):
            continue
        points = {str(d): x for d, x in trail.get(key) or []}
        for days, name in ((30, "eps_30d"), (90, "eps_90d")):
            near = [(abs((today - date.fromisoformat(d)).days - days), x)
                    for d, x in [*points.items(), *(old.get(str(e.get("period_end") or "")[:10]) or [])] if x is not None]
            best = min(near, default=None)
            if best and best[0] <= days // 4:
                e[name] = best[1]
        last = max(points, default=None)
        if last is None or (today - date.fromisoformat(last)).days >= _TRAIL_STEP_DAYS:
            points[today.isoformat()] = v
        keep[key] = sorted(points.items())[-_TRAIL_POINTS:]
    if keep and keep != trail:
        snap_store.put(_TRAIL, sym, keep, 400 * 86400)


# ── one currency per column ─────────────────────────────────────────────────
def _median(xs):
    xs = sorted(xs)
    return xs[len(xs) // 2] if xs else None


#: What a dollar can buy of a currency close to it: a gap outside this is not an exchange rate.
_NEAR_A_DOLLAR = {"EUR": (0.80, 0.97), "GBP": (0.68, 0.85), "CHF": (0.75, 0.97), "CAD": (1.25, 1.50),
                  "AUD": (1.35, 1.65), "SGD": (1.20, 1.45), "NZD": (1.50, 1.85)}


def _foreign_enough(rev_ratio: float, currency: str | None) -> bool:
    """May this revenue gap be read as an exchange rate? Never for a dollar filer: a bank's
    gross statement revenue runs past twice its net (Goldman). With the currency unread,
    only a gap no accounting definition explains."""
    if currency:
        code = currency.upper()
        if 0.5 <= rev_ratio <= 2.0:
            lo, hi = _NEAR_A_DOLLAR.get(code, (1, 0))
            return lo <= rev_ratio <= hi
        return code != "USD"
    return rev_ratio > 5 or rev_ratio < 0.2


def _history_scale(tier1: dict, tier2: dict) -> dict | None:
    """{'rev': r, 'eps': r} = statements per unit of the reported-quarters feed, when the
    two are in DIFFERENT currencies; None when they agree (or nothing says otherwise).

    A foreign filer's earnings feed quotes US dollars per ADR while its statements and its
    analyst estimates are in the reporting currency: TSM printed $4.60 of history above an
    "estimate" of 161.40 (2026-12-10). Both feeds carry revenue for the same quarters, so
    the ratio says which case this is, and it IS the exchange rate when they differ."""
    def ratios(field):
        out = []
        for key in sorted(set(tier1) & set(tier2), reverse=True)[:4]:
            a, b = tier1[key].get(field), tier2[key].get(field)
            if a and b and a > 0 and b > 0:
                out.append(b / a)
        return out
    revs = ratios("revenue_actual")
    rev = _median(revs)
    if rev is None:
        return None
    # A dollar is close to a euro: a small gap is an exchange rate only when every quarter shows
    # the same one (ASML reports 12.97 in dollars against 11.1 filed in euros).
    steady = len(revs) >= 3 and all(abs(x / rev - 1) <= 0.08 for x in revs)
    if 0.5 <= rev <= 2.0 and not (steady and abs(rev - 1) > 0.03):
        return None
    return {"rev": rev, "eps": _median(ratios("eps_actual"))}


#: Sales this far from the forecast measure something else (fee revenue against total, a half year
#: against a quarter, a milestone payment): no surprise is computed and no beat or miss is counted.
SALES_SURPRISE_RANGE = (0.6, 1.67)


def _other_definition(actual, estimate) -> bool:
    if not actual or not estimate or estimate <= 0 or actual <= 0:
        return False
    lo, hi = SALES_SURPRISE_RANGE
    return not lo <= actual / estimate <= hi


def _other_sales(row: dict, filed: dict | None) -> bool:
    a, b = row.get("revenue_actual"), (filed or {}).get("revenue_actual")
    return bool(a and b and abs(a / b - 1) > 0.02)


def _correct_sales(tier1: dict, tier2: dict) -> None:
    """Put right a lone wrong figure in the feed, in place.

    The feed's sales and the filed ones differ for good reasons at some companies (an insurer's
    investment gains, Deere's finance arm), and there they differ every quarter. Where they agree
    in every other quarter, the one that does not is an error (Ford: 48.3 billion against 43.3
    filed), and the filing is right. So is a forecast repeated from the quarter beside it wrong."""
    gap = {}
    for k in set(tier1) & set(tier2):
        a, b = tier1[k].get("revenue_actual"), tier2[k].get("revenue_actual")
        if a and b and b > 0:
            gap[k] = abs(a / b - 1)
    wrong = [k for k, g in gap.items() if g > 0.05]
    if len(wrong) == 1 and len(gap) >= 5 and sum(g <= 0.01 for g in gap.values()) >= 0.75 * (len(gap) - 1):
        tier1[wrong[0]]["revenue_actual"] = tier2[wrong[0]]["revenue_actual"]
    for k in tier1:
        nxt = tier1.get((k[0], k[1] + 1) if k[1] < 4 else (k[0] + 1, 1)) or {}
        est = tier1[k].get("revenue_estimate")
        if est and est >= 1e6 and est == nxt.get("revenue_estimate"):
            tier1[k]["revenue_estimate"] = None


def _rescale_estimates(estimates: list, scale: dict | None, full: dict) -> bool:
    """Bring estimates quoted in the statements' currency onto the history's. True when any
    was converted. A row whose size already matches the history is left alone."""
    if not scale or not estimates or not full:
        return False
    last = full[max(full)].get("revenue_actual")
    done = False
    for e in estimates:
        rev = e.get("revenue_estimate")
        if not rev or not last:
            continue
        # Size says which currency it is in, unless the two are close in size: then the analyst
        # feed, which quotes the reporting currency (and is the one with a range), is what says.
        near = 0.5 <= scale["rev"] <= 2.0
        if ("eps_low" not in e and "revenue_low" not in e) if near else 0.4 <= rev / last <= 2.5:
            continue
        e["revenue_estimate"] = rev / scale["rev"]
        for k, by in (("revenue_low", "rev"), ("revenue_high", "rev"), ("ebitda_estimate", "rev"),
                      ("net_income_estimate", "rev"), ("eps_low", "eps"), ("eps_high", "eps")):
            if e.get(k) is not None:
                e[k] = e[k] / scale[by] if scale.get(by) else None
        e["eps_estimate"] = (e["eps_estimate"] / scale["eps"]
                             if e.get("eps_estimate") is not None and scale.get("eps") else None)
        e["converted"] = True
        done = True
    return done


# ── annual ──────────────────────────────────────────────────────────────────
def _annual(sym: str) -> dict:
    """{'reported': [...], 'estimates': [...]} newest-first.

    Growth on an estimate row is flagged, because an FY+2 estimate's growth is
    consensus-over-consensus and must never look like measured history.
    """
    blank = {"reported": [], "estimates": []}
    try:
        from api.services.annual_financials import get_annual_financials
        rows = get_annual_financials(sym, yahoo=False) or []
    except Exception as e:  # noqa: BLE001
        _log.debug("annual financials failed for %s: %s", sym, e)
        return blank
    # Sales below zero are no sales figure: N/A, and no growth read across them (see `_unreliable_feed`).
    rows = [{**r, "sales": None, "_negative_sales": True} if (r.get("sales") or 0) < 0 else r for r in rows]
    ordered = sorted((r for r in rows if r.get("year")), key=lambda r: r["year"])
    out = []
    for i, r in enumerate(ordered):
        prev = ordered[i - 1] if i else None
        eps_pct, eps_note = _yoy(r.get("eps"), prev.get("eps") if prev else None)
        rev_pct, rev_note = _yoy(r.get("sales"), prev.get("sales") if prev else None)
        est = bool(r.get("estimate"))
        out.append({
            "fiscal_year": r["year"],
            "label": f"FY{r['year']}",
            "estimate": est,
            **{k: r[k] for k in ("eps_low", "eps_high", "eps_analysts", "revenue_low", "revenue_high",
                                 "revenue_analysts", "eps_revision", "sales_revision") if r.get(k) is not None},
            "eps": r.get("eps"),
            "revenue": r.get("sales"),
            "eps_yoy_pct": eps_pct, "eps_yoy_note": eps_note,
            "rev_yoy_pct": rev_pct, "rev_yoy_note": rev_note,
            **({"revenue_note": "negative_sales"} if r.get("_negative_sales") else {}),
            # An estimate compared against another estimate is a projection of a
            # projection. The UI must not present it as measured growth.
            "yoy_basis": ("vs_estimate" if est and prev and prev.get("estimate")
                          else "vs_actual" if prev else None),
        })
    out.reverse()
    return {"reported": [r for r in out if not r["estimate"]],
            "estimates": [r for r in out if r["estimate"]]}


def _one_basis(annual: dict, quarters: list) -> None:
    """A reported year's EPS on the basis its estimates are on: the sum of its four adjusted quarters.

    The filed year is GAAP, and a GAAP year under an adjusted estimate is a growth rate of nothing
    (AMD: 2.65 filed, 4.17 adjusted, 8.08 expected, which read +205%). The filed figure stays beside
    it as `eps_gaap`. A year whose four quarters have landed is a result, whatever the feed calls it."""
    by_year: dict = {}
    for q in quarters:
        by_year.setdefault(q["fiscal_year"], []).append(q)

    def whole(fy, field):
        got = [q.get(field) for q in by_year.get(fy, [])]
        return round(sum(got), 4) if len(got) == 4 and None not in got else None

    for part in ("reported", "estimates"):
        for r in list(annual[part]):
            fy = r["fiscal_year"]
            eps = whole(fy, "eps_actual") if all(
                q.get("eps_basis") == "consensus_comparable" for q in by_year.get(fy, [])) else None
            if part == "estimates":
                sales = whole(fy, "revenue_actual")
                if eps is None or sales is None:
                    continue
                r = {k: r[k] for k in ("fiscal_year", "label")}
                r.update(estimate=False, eps=eps, revenue=sales, eps_basis="consensus_comparable")
                annual["estimates"] = [e for e in annual["estimates"] if e["fiscal_year"] != fy]
                annual["reported"] = [r] + annual["reported"]
            elif eps is not None:
                r.setdefault("eps_gaap", r.get("eps"))          # a held year carries both already
                r["eps"], r["eps_basis"] = eps, "consensus_comparable"
            else:
                r["eps_basis"] = "gaap"
    prev = None
    for r in sorted(annual["reported"] + annual["estimates"], key=lambda r: r["fiscal_year"]):
        if prev is not None:
            r["rev_yoy_pct"], r["rev_yoy_note"] = _yoy(r.get("revenue"), prev.get("revenue"))
            if (r.get("eps_basis") == "gaap") != (prev.get("eps_basis") == "gaap"):
                r["eps_yoy_pct"], r["eps_yoy_note"] = None, "basis_differs"
            else:
                r["eps_yoy_pct"], r["eps_yoy_note"] = _yoy(r.get("eps"), prev.get("eps"))
            r["yoy_basis"] = "vs_estimate" if r["estimate"] and prev["estimate"] else "vs_actual"
        prev = r


def _annual_detail(rows: list, statements: dict, cal: FiscalCalendar | None) -> None:
    """Margins, cash flow and share count on each reported year, from the filed statements."""
    if not cal:
        return
    cash = _cash_by_period(statements, "annual")
    by_year = {}
    equity = {}
    for p in ((statements or {}).get("balance") or {}).get("annual") or []:
        fy = cal.resolve(str(p.get("period") or "")[:10]).get("fiscal_year") if p.get("period") else None
        if fy:
            equity[fy] = (p.get("values") or {}).get("equity")
    for p in ((statements or {}).get("income") or {}).get("annual") or []:
        period = str(p.get("period") or "")
        fy = cal.resolve(period[:10]).get("fiscal_year") if len(period) >= 10 else None
        if fy:
            v = p.get("values") or {}
            rev, ni = v.get("revenue"), v.get("net_income")
            by_year[fy] = {**_profit(v, cash.get(period)), **(
                {"net_margin_pct": round(ni / rev * 100, 2)} if rev and rev > 0 and ni is not None else {})}
            # On the equity the year began and ended with. Below zero at either end it says nothing (MCD).
            ends = [equity.get(fy), equity.get(fy - 1)]
            if ni is not None and all(e is not None and e > 0 for e in ends):
                by_year[fy]["roe_pct"] = round(ni / (sum(ends) / 2) * 100, 1)
    for r in rows:
        r.update(by_year.get(r["fiscal_year"], {}))


def _growth_rates(reported: list) -> dict:
    """Compound yearly growth over three and five fiscal years, None across a loss or a gap."""
    by = {r["fiscal_year"]: r for r in reported}
    last = max(by) if by else None
    out = {}
    for name, field in (("eps", "eps"), ("sales", "revenue")):
        for n in (3, 5):
            a = (by.get(last) or {}).get(field)
            b = (by.get(last - n) or {}).get(field) if last else None
            if name == "eps" and (by.get(last) or {}).get("eps_basis") != (by.get((last or 0) - n) or {}).get("eps_basis"):
                b = None
            out[f"{name}_cagr_{n}y_pct"] = (round(((a / b) ** (1 / n) - 1) * 100, 1)
                                            if a and b and a > 0 and b > 0 else None)
    return out


# ── assembly ────────────────────────────────────────────────────────────────
def _filed_agrees(row: dict, filed: dict | None) -> bool:
    """Is an old quarter in the place its own filing is? Beyond the years the calendar is anchored
    on, a report date alone can land a quarter out, and the filing (which carries its period end)
    says so. An old quarter with no filing to check it against is not shown."""
    a, b = row.get("revenue_actual"), (filed or {}).get("revenue_actual")
    return bool(a and b and abs(a - b) <= 0.1 * abs(b))


def _result(fut, timeout: float = 10):
    try:
        return fut.result(timeout=timeout)
    except Exception:  # noqa: BLE001 -- unread
        return None


def _filed_currency(statements: dict) -> str | None:
    """The currency the SEC statements were filed in (`edgar_statements._reading`: JEM -> "HKD"),
    when they are the record's statements; None otherwise. Their rows are in it, whatever the
    vendor's profile says."""
    meta = (statements or {}).get("meta") or {}
    return meta.get("currency") if meta.get("source") == _SOURCE_EDGAR else None


def _reporting_currency(sym: str) -> str | None:
    """The company's reporting currency (TSM -> "TWD"), or None when unread.

    Every revenue figure here is in it whichever leg supplied it (FMP's consensus
    and statements, or Yahoo's statements); EPS is NOT reliably so, because the
    Finnhub gap-fill leg can carry a per-ADR figure in another currency, so the
    frontend labels revenue with this and shows EPS without a symbol for a
    non-USD filer. Never raises; nothing is converted."""
    try:
        from api.services.research import reporting_currency
        state, code = reporting_currency.read(sym, timeout=8)
        return code if state == "ok" else None
    except Exception:  # noqa: BLE001 -- unknown, never a guess
        return None


# ── a worse build never replaces a better one ───────────────────────────────
_SETTLED_DAYS = 7
_ESTIMATE_HELD_S = 7 * 86400
_HELD_FIELDS = ("fiscal_year", "fiscal_quarter", "period_end", "fiscal_confidence", "report_date",
                "eps_actual", "eps_estimate", "revenue_actual", "revenue_estimate", "eps_basis", "source")


def _held(sym: str) -> dict | None:
    stored = snap_store.get(_KIND, sym)
    payload = stored[0] if stored and stored[1] <= _STALE_MAX else None
    return payload if isinstance(payload, dict) else None


def _hold_quarters(tier1: dict, held: dict | None) -> int:
    """Put back, in place, what a feed that failed this minute took out of `tier1`.

    When FMP's earnings read fails, a lesser leg answers for the same quarter: GAAP from the
    statements, or Finnhub's EPS alone. That is how COST read $6.60 / $95.7B, then $6.75 / $93.9B,
    then $6.60 again inside twenty minutes with nothing reported (2026-12-10). A quarter already
    held on the consensus basis keeps it until FMP itself says otherwise."""
    dates = {str(r["report_date"])[:10] for r in tier1.values() if r.get("report_date")}
    placed = {str(r["report_date"])[:10]: k for k, r in tier1.items() if r.get("report_date")}
    today, n = date.today(), 0
    for q in (held or {}).get("quarters") or []:
        key, rd = (q.get("fiscal_year"), q.get("fiscal_quarter")), str(q.get("report_date") or "")[:10]
        if q.get("eps_basis") != "consensus_comparable" or not all(key) or not rd:
            continue
        keep = {k: q[k] for k in _HELD_FIELDS if q.get(k) is not None}
        if placed.get(rd, key) != key:
            continue                      # the same report, now placed in another quarter (ARGX's May
                                          # report held on the December half, and now on March)
        new = tier1.get(key)
        if new is None or new.get("eps_basis") == "gaap":
            if rd in dates:
                continue                  # the same report, now placed in another quarter
            tier1[key] = keep
        elif new.get("_rank") and q.get("revenue_estimate") is not None:
            try:
                settled = (today - date.fromisoformat(rd)).days > _SETTLED_DAYS
            except ValueError:
                continue
            tier1[key] = {**new, **keep} if settled else {
                **keep, **{k: v for k, v in new.items() if v is not None}}
        else:
            continue
        n += 1
    return n


def _hold_estimates(estimates: list, held: dict | None, reported: dict) -> list:
    """The estimates plus any the held record had for a quarter still ahead that this read lost,
    for a week at most: a quarter analysts really dropped must go."""
    have = {(e["fiscal_year"], e["fiscal_quarter"]) for e in estimates}
    read_at = ((held or {}).get("meta") or {}).get("retrieved_at") or 0
    out = list(estimates)
    for e in (held or {}).get("estimates") or []:
        key = (e.get("fiscal_year"), e.get("fiscal_quarter"))
        at = e.get("as_of") or read_at
        if not all(key) or key in have or key in reported or (reported and key < max(reported)) \
                or time.time() - at > _ESTIMATE_HELD_S:
            continue
        out.append({**e, "as_of": at})
    out.sort(key=lambda r: (r["fiscal_year"], r["fiscal_quarter"]))
    return out[:_FORWARD_QUARTERS]


def _drop_halves(merged: dict) -> None:
    """A company that reports every six months is given, by the statements feed, two quarters with the same EPS and
    the same sales: the half year cut in two (ABLV, 2026-12-10). Neither is a quarter it reported, so both go."""
    for (fy, fq), row in list(merged.items()):
        if fq not in (2, 4) or row.get("eps_basis") == "consensus_comparable":
            continue
        pair = merged.get((fy, fq - 1))
        if not pair or pair.get("eps_basis") == "consensus_comparable":
            continue
        # The other half beside it is another figure; a series that never moves is no half year.
        near = [merged.get(k) for k in ((fy, fq + 1) if fq == 2 else (fy + 1, 1), (fy, fq - 2) if fq == 4 else (fy - 1, 4))]
        if all(row.get(k) is not None and row.get(k) == pair.get(k) for k in ("eps_actual", "revenue_actual")) \
                and any(n and n.get("revenue_actual") not in (None, row["revenue_actual"]) for n in near):
            del merged[(fy, fq)], merged[(fy, fq - 1)]


_SPLITS = (2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 100)


GAAP_ZERO_FLOOR = 0.10           # an adjusted EPS this far from zero beside a GAAP 0.00 is a feed placeholder


def _gaap_placeholders(quarters: list) -> None:
    """A GAAP EPS of exactly 0.00 beside an adjusted EPS of a dime or more is the feed's placeholder
    for a figure it does not have yet (COST's FY2027 Q1 the day after it reported: $4.93 adjusted,
    0.00 GAAP; 25 such quarters on 2026-12-11), not a result: it is left blank, never shown as zero."""
    for q in quarters:
        a = q.get("eps_actual")
        if q.get("eps_gaap") == 0 and a is not None and abs(a) >= GAAP_ZERO_FLOOR:
            q["eps_gaap"] = None
            q["eps_gaap_note"] = "feed_placeholder"


def _split_basis(quarters: list) -> None:
    """Put the older estimates on the basis of the actuals, in place, after a split the estimates were not adjusted
    for (AMCR's 1-for-5: $0.80 reported against $0.16, a "+400%" beat). Read from the record alone: the oldest
    quarters run at one split's ratio, actual to estimate, with their sales in line, and the newer ones do not."""
    run = []
    for q in quarters[:16]:
        a, e, ra, re_ = (q.get(k) for k in ("eps_actual", "eps_estimate", "revenue_actual", "revenue_estimate"))
        ok = (q.get("eps_basis") == "consensus_comparable" and a is not None and e is not None and abs(e) >= 0.02
              and a * e > 0 and not (ra and re_ and abs(ra / re_ - 1) > 0.15))
        run.append(a / e if ok else None)
    for k in (*_SPLITS, *(1 / s for s in _SPLITS)):
        for i in range(1, len(run)):
            tail = [x for x in run[i:] if x is not None]
            if run[i] is None or len(tail) < 3 or not all(abs(x / k - 1) <= 0.12 for x in tail):
                continue
            head = [x for x in run[:i] if x is not None]
            if len(head) >= 2 and all(abs(x / k - 1) > 0.4 for x in head) \
                    and sum(abs(x - 1) < 0.3 for x in head) >= 0.6 * len(head):
                for q, x in zip(quarters[i:], run[i:]):
                    if x is not None:
                        for f in ("eps_estimate", "eps_low", "eps_high"):
                            if q.get(f) is not None:
                                q[f] = q[f] * k
                        q["estimate_split_adjusted"] = k
                return
            break


_TENS = (10, 100, 1000)


def _round_figure(x: float, eps: bool) -> bool:
    """Whole cents (EPS) or one significant digit (sales): a figure a forecaster rounds to."""
    if eps:
        return abs(x * 100 - round(x * 100)) < 1e-6
    return float(f"{abs(x):.0e}") == abs(x)


def _tenfold(actual, estimate, *, eps: bool) -> bool:
    """The forecast is the result moved by a power of ten, to the last digit (POWB: -1.4046 reported,
    -0.14046 expected; MSGS: 39.5 million in sales, 394.6 million expected): one side carries a unit or
    share-count slip and nothing says which. Two round figures (0.50 against 0.05) can be a real miss."""
    if not actual or not estimate or actual * estimate <= 0:
        return False
    if _round_figure(actual, eps) and _round_figure(estimate, eps):
        return False
    r = abs(actual / estimate)
    return any(abs(r / t - 1) <= 0.001 for k in _TENS for t in (k, 1 / k))


def _unreliable_feed(rows: list) -> None:
    """Blank, in place, the figures the feed cannot be trusted on; a blank shows as N/A, never a guess.

    Sales below zero are no sales figure (a fund's or a lender's net of its investment losses, POWB's
    -24,443): the row keeps its EPS and its sales read N/A. A forecast tenfold off its result to the
    last digit is a slip (see `_tenfold`): the result stays, the forecast and its range go, so no
    surprise or beat is computed from it."""
    for q in rows:
        for k in ("revenue_actual", "revenue_estimate"):
            if q.get(k) is not None and q[k] < 0:
                q[k] = None
                q["revenue_note"] = "negative_sales"
        for side, eps in (("eps", True), ("revenue", False)):
            if _tenfold(q.get(f"{side}_actual"), q.get(f"{side}_estimate"), eps=eps):
                q[f"{side}_estimate"] = None
                for f in (f"{side}_low", f"{side}_high"):
                    q.pop(f, None)
                q[f"{side}_estimate_note"] = "feed_unit_slip"


def _build(sym: str) -> dict:
    held = _held(sym)
    # Read alongside the statements rather than after them: one cached FMP call
    # (24h per symbol), so a cold build waits for the slower of the two.
    from concurrent.futures import ThreadPoolExecutor
    _ccy_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="earn-ccy")
    _ccy_fut = _ccy_pool.submit(_reporting_currency, sym)
    _ccy_pool.shutdown(wait=False)
    try:
        from api.services.financial_statements import get_statements
        statements = get_statements(sym) or {}
        # Yahoo's statements carry no licence (register T-73): the record is built as if there were none.
        if (statements.get("meta") or {}).get("source") == _SOURCE_YAHOO:
            statements = {}
    except Exception as e:  # noqa: BLE001
        _log.debug("statements failed for %s: %s", sym, e)
        statements = {}

    cal = _calendar_for(statements)
    tier2 = _actuals_from_statements(statements, cal)
    tier1 = _quarters_from_estimates(sym, cal)
    carried = _hold_quarters(tier1, held) if cal else 0
    filed_months = _filed_cadence((statements.get("meta") or {}).get("period_months"), tier1, tier2)
    _drop_half_figures(tier1, tier2, cal)
    tier1 = {k: r for k, r in tier1.items() if not r.pop("_deep", False) or _filed_agrees(r, tier2.get(k))}
    for row in tier1.values():
        row.pop("_rank", None)
    # A statement leg adds nothing to a quarter the statements already hold (and theirs is
    # the diluted figure).
    tier1 = {k: r for k, r in tier1.items()
             if not (r.get("eps_basis") == "gaap" and k in tier2)}
    # A row nobody forecast, in a quarter whose filed sales are another figure, is another quarter's
    # (SNDK before it was spun off: "reports" dated on the quarters' own last days).
    if len(tier1) > 1 and not _history_scale(tier1, tier2):
        tier1 = {k: r for k, r in tier1.items() if r.get("eps_estimate") is not None
                 or r.get("revenue_estimate") is not None or r.get("eps_basis") == "gaap"
                 or not _other_sales(r, tier2.get(k))}
    _correct_sales(tier1, tier2)
    scale = _history_scale(tier1, tier2)
    if scale:
        try:
            _ccy = _ccy_fut.result(timeout=10)
        except Exception:  # noqa: BLE001
            _ccy = None
        if not _foreign_enough(scale["rev"], _ccy):
            scale = None
    if scale:
        # A statement leg filling a hole in the feed is in the other currency too.
        tier1 = {k: r for k, r in tier1.items() if r.get("eps_basis") != "gaap"}
        # Statement-only quarters are in the other currency: never mix them into one column.
        tier2 = {k: ({**r, "eps_actual": None, "revenue_actual": None} if k in tier1 else r)
                 for k, r in tier2.items() if k in tier1}
        for r in tier2.values():
            r.pop("free_cash_flow", None)

    # ── merge on ONE fiscal identity ────────────────────────────────────────
    # Both tiers are now keyed by (fiscal_year, fiscal_quarter) off the same
    # calendar, which is what makes the join possible at all — the previous
    # model keyed tier 1 by (year, quarter) and tier 2 by period_end, so the
    # backfill never matched and net margin was permanently unreachable.
    merged: dict = {}
    for key, row in tier2.items():
        merged[key] = {**row, "reported": True}
    for key, row in tier1.items():
        base = merged.get(key, {})
        combined = {**base, **{k: v for k, v in row.items() if v is not None}}
        # Tier 1 owns consensus and basis; tier 2 owns margin and the filed
        # period end. Actuals prefer tier 1 (consensus-comparable), then tier 2.
        combined["eps_basis"] = row.get("eps_basis") or base.get("eps_basis")
        combined["net_margin_pct"] = base.get("net_margin_pct")
        if row.get("eps_basis") == "consensus_comparable" and base.get("eps_actual") is not None:
            combined["eps_gaap"] = base["eps_actual"]
        combined["period_end"] = base.get("period_end") or row.get("period_end")
        combined["reported"] = True
        for k in ("eps_actual", "revenue_actual"):
            if combined.get(k) is None:
                combined[k] = base.get(k)
        merged[key] = combined

    _drop_halves(merged)
    ordered = sorted(merged.values(),
                     key=lambda q: (q["fiscal_year"], q["fiscal_quarter"]), reverse=True)
    used = ("fmp/finnhub" if tier1 else _statement_source(statements) if tier2 else None)
    # A symbol used again: the company before it ends at a gap of a year or more (SUNC: 2018, then 2025).
    for n, (a, b) in enumerate(zip(ordered, ordered[1:])):
        if (a["fiscal_year"] - b["fiscal_year"]) * 4 + a["fiscal_quarter"] - b["fiscal_quarter"] > 4:
            ordered = ordered[:n + 1]
            break
    quarters = ordered[:_QUARTERS_BACK]
    _split_basis(quarters)
    _gaap_placeholders(quarters)
    annual = _annual(sym)         # read before the repairs: a year's sales confirm its quarters
    if not scale:                 # a foreign filer's quarters, from its own releases (before the repairs and growth)
        try:
            from api.services import earnings_foreign
            earnings_foreign.correct(sym, ordered)
        except Exception as e:  # noqa: BLE001 -- a correction is an extra
            _log.debug("foreign releases failed for %s: %s", sym, e)
    if not scale:                 # a figure placed twice by the feed takes the one filed (before growth reads it)
        try:
            from api.services import earnings_sec
            earnings_sec.repair(sym, ordered)
        except Exception as e:  # noqa: BLE001 -- a repair is an extra
            _log.debug("SEC repair failed for %s: %s", sym, e)
    try:                          # a quarter tenfold off both neighbours is a unit slip (before growth)
        from api.services import earnings_sec
        earnings_sec.slips(sym, ordered, filed=not scale)
    except Exception as e:  # noqa: BLE001 -- a repair is an extra
        _log.debug("unit-slip check failed for %s: %s", sym, e)
    try:                          # sales the feed repeated and no filing settled: blanked, not shown twice
        from api.services import earnings_sec
        earnings_sec.repeats(sym, ordered, filed=not scale, annual=None if scale else annual.get("reported"))
    except Exception as e:  # noqa: BLE001 -- a repair is an extra
        _log.debug("repeat check failed for %s: %s", sym, e)
    if not scale:                 # a quarter the feed left without sales: the filed figure (before growth reads it)
        try:
            from api.services import earnings_sec
            earnings_sec.fill(sym, ordered)
            filed = earnings_sec.newest(sym, ordered, cal)
            if filed:             # the quarter the company filed and the feed has not carried yet
                ordered.insert(0, filed)
                quarters.insert(0, filed)
                del quarters[_QUARTERS_BACK:]
        except Exception as e:  # noqa: BLE001 -- a repair is an extra
            _log.debug("SEC fill failed for %s: %s", sym, e)
    _unreliable_feed(ordered)     # after the repairs (they may settle a figure), before growth and surprises
    for q in quarters:
        q["label"] = fiscal_label(q.get("fiscal_year"), q.get("fiscal_quarter"))

    # ── year-over-year against the SAME fiscal quarter ──────────────────────
    # The YoY partner may sit outside the 12 we return, so index the full merge.
    full = {(q["fiscal_year"], q["fiscal_quarter"]): q for q in ordered}
    for q in quarters:
        prior = full.get(_year_ago_fiscal(q["fiscal_year"], q["fiscal_quarter"]))
        eps_yoy, eps_note = _eps_yoy(q, prior)
        rev_yoy, rev_note = _yoy(q.get("revenue_actual"), prior.get("revenue_actual") if prior else None)
        q["eps_yoy_pct"], q["eps_yoy_note"] = eps_yoy, eps_note
        q["rev_yoy_pct"], q["rev_yoy_note"] = rev_yoy, rev_note
        q["yoy_basis"] = "vs_actual" if prior else None
        # Margin moves in PERCENTAGE POINTS, not percent: 60% → 68% is +8pp, and
        # calling it "+13%" would be a different (and misleading) statement.
        pm = prior.get("net_margin_pct") if prior else None
        q["net_margin_delta_pp"] = (
            q["net_margin_pct"] - pm
            if (q.get("net_margin_pct") is not None and pm is not None) else None)

        # A surprise is only computed when both sides share a basis.
        if q.get("eps_basis") == "consensus_comparable":
            sp, sa, note = _surprise(q.get("eps_actual"), q.get("eps_estimate"), eps=True)
            q["eps_surprise_pct"], q["eps_surprise_abs"], q["eps_surprise_note"] = sp, sa, note
            rp, ra, rnote = _surprise(q.get("revenue_actual"), q.get("revenue_estimate"), eps=False)
            if _other_definition(q.get("revenue_actual"), q.get("revenue_estimate")):
                rp, ra, rnote = None, None, "definition_differs"
            q["rev_surprise_pct"], q["rev_surprise_abs"], q["rev_surprise_note"] = rp, ra, rnote
        else:
            q["eps_surprise_pct"] = q["eps_surprise_abs"] = None
            q["eps_surprise_note"] = "no_comparable_estimate"
            q["rev_surprise_pct"] = q["rev_surprise_abs"] = None
            q["rev_surprise_note"] = "no_comparable_estimate"

        # Factual statements about the reported numbers, never a verdict.
        q["eps_triple"] = bool(eps_yoy is not None and eps_yoy >= 100)
        q["rev_triple"] = bool(rev_yoy is not None and rev_yoy >= 100)
        q["double_triple"] = bool(q["eps_triple"] and q["rev_triple"])
        eb = (q.get("eps_surprise_abs") if q.get("eps_surprise_pct") is None
              else q.get("eps_surprise_pct"))
        rb = (q.get("rev_surprise_abs") if q.get("rev_surprise_pct") is None
              else q.get("rev_surprise_pct"))
        q["eps_beat"] = None if eb is None else bool(eb > 0)
        q["rev_beat"] = None if rb is None else bool(rb > 0)
        # None (not scored) is NOT a miss — see _summarize.
        q["double_beat"] = (None if (q["eps_beat"] is None or q["rev_beat"] is None)
                            else bool(q["eps_beat"] and q["rev_beat"]))

    # ── forward quarters, with growth against the year-ago ACTUAL ───────────
    estimates = _forward_quarters(sym, cal, full)
    if not scale:                 # dollars only: a converted record's estimates are another currency
        estimates = _calendar_estimate(sym, cal, full, estimates, quarters)
    _add_ranges(sym, estimates)
    estimates = _without_placeholders(estimates)
    estimates = _hold_estimates(estimates, held, full)
    converted = _rescale_estimates(estimates, scale, full)
    filed_ccy = _filed_currency(statements)
    if not scale and filed_ccy not in (None, "USD") and _result(_ccy_fut) != filed_ccy:
        # History in the currency the company files (HKD, from SEC) and estimates in one nobody
        # confirmed: a growth figure across the two would be the exchange rate.
        estimates = []
    for e in estimates:
        prior = full.get(_year_ago_fiscal(e["fiscal_year"], e["fiscal_quarter"]))
        eps_yoy, eps_note = _yoy(e.get("eps_estimate"), prior.get("eps_actual") if prior else None)
        if prior and _is_gaap(prior):
            eps_yoy, eps_note = None, "basis_differs"
        rev_yoy, rev_note = _yoy(e.get("revenue_estimate"), prior.get("revenue_actual") if prior else None)
        e["eps_yoy_pct"], e["eps_yoy_note"] = eps_yoy, eps_note
        e["rev_yoy_pct"], e["rev_yoy_note"] = rev_yoy, rev_note
        e["yoy_basis"] = "vs_actual" if prior else None
        e["eps_triple"] = bool(eps_yoy is not None and eps_yoy >= 100)
        e["rev_triple"] = bool(rev_yoy is not None and rev_yoy >= 100)
        e["double_triple"] = bool(e["eps_triple"] and e["rev_triple"])
    estimates.reverse()          # furthest-out first, reading down to the present

    if not scale:                 # converted into dollars, they are not the figures filed
        try:
            from api.services import earnings_sec
            earnings_sec.mark(sym, quarters)
            earnings_sec.mark_eps(sym, quarters)
            earnings_sec.rounded_from_year(ordered, annual.get("reported"))
        except Exception as e:  # noqa: BLE001 -- a check is an extra
            _log.debug("SEC check failed for %s: %s", sym, e)
        try:                      # the company's own release, after the filed sales (which win)
            from api.services import earnings_press
            earnings_press.mark(sym, quarters)
        except Exception as e:  # noqa: BLE001 -- a check is an extra
            _log.debug("press release check failed for %s: %s", sym, e)
    try:                          # after every repair: what is shown now, against what was shown first
        from api.services import earnings_first
        earnings_first.note(sym, quarters)
    except Exception as e:  # noqa: BLE001 -- a mark is an extra
        _log.debug("first-figure check failed for %s: %s", sym, e)
    for part in ("reported", "estimates"):
        if not annual[part] and held:
            annual[part] = (held.get("annual") or {}).get(part) or []
    if not scale:                 # converted quarters and the filed year are in two currencies
        _one_basis(annual, ordered)
    _annual_detail(annual["reported"], statements, cal)
    _add_revisions(sym, estimates)
    try:
        from api.services import earnings_guidance
        earnings_guidance.attach(sym, estimates)
        if not scale:
            earnings_guidance.attach(sym, annual["estimates"], annual=True)
    except Exception as e:  # noqa: BLE001 -- guidance is an extra
        _log.debug("guidance failed for %s: %s", sym, e)
    summary = _summarize(quarters[:_SUMMARY_QUARTERS], estimates)
    summary["roe_pct"] = next((r["roe_pct"] for r in annual["reported"][:1] if r.get("roe_pct") is not None), None)
    summary.update(_growth_rates(annual["reported"]))

    # ── the scheduled date is a FACT, independent of forecast placement ──────
    # `_summarize` can only report a date that rides on a forward estimate row,
    # and those rows are dropped when they cannot be placed on the fiscal
    # timeline — FMP's yfinance fallback supplies no period_end or label, so
    # every such row is discarded and the date goes with it. The panel then
    # said "Date TBD" (or showed nothing) for symbols whose next report date
    # the provider had told us plainly.
    #
    # The date does not depend on the estimate: ask for it directly when the
    # merge did not carry one through. Cheap (one cached provider read) and
    # only on the miss.
    if not summary.get("next_report_date"):
        try:
            from api.services import earnings_table as _et
            nrd = _et._next_report_date(sym)
            if nrd:
                summary["next_report_date"] = nrd
                if cal:
                    _pl = cal.period_end_for_report(nrd)
                    for e in estimates:
                        if (e["fiscal_year"], e["fiscal_quarter"]) == (
                                _pl.get("fiscal_year"), _pl.get("fiscal_quarter")):
                            e["report_date"] = e.get("report_date") or nrd
                if not summary.get("next_report_label") and cal:
                    placed = cal.period_end_for_report(nrd)
                    fy, fq = placed.get("fiscal_year"), placed.get("fiscal_quarter")
                    if fy and fq:
                        summary["next_report_label"] = fiscal_label(fy, fq)
        except Exception as e:  # noqa: BLE001 — a missing date is never fatal
            _log.debug("next_report_date fallback failed for %s: %s", sym, e)
    cal_desc = cal.describe() if cal else {"known": False}

    # Earnings-day price reaction, from OUR OWN daily bars (no metered call).
    # Never let it break the tab: the reaction strip is one block inside
    # Earnings, so a failure here must cost that block, not the whole payload.
    try:
        from api.services import earnings_reaction as _er
        reaction = _er.reaction_for(sym, quarters[:_SUMMARY_QUARTERS])
    except Exception as e:                                # noqa: BLE001
        _log.warning("earnings reaction failed for %s: %s", sym, e)
        reaction = None

    currency = _result(_ccy_fut) or filed_ccy
    try:                          # a company that reports every six months: its latest half, beside the quarters
        from api.services import earnings_half
        half_year = earnings_half.get(sym, quarters)
    except Exception as e:  # noqa: BLE001 -- an extra
        _log.debug("half year failed for %s: %s", sym, e)
        half_year = None
    payload = {
        "ticker": sym,
        "quarters": quarters,
        "estimates": estimates,
        # The company's reporting currency (TSM -> "TWD"); None = not known.
        # Revenue is in it; EPS may not be (see _reporting_currency). Not converted.
        "currency": currency,
        # What the QUARTERLY rows are quoted in: US dollars when the earnings feed quotes a
        # foreign filer in them, else the reporting currency. `annual` stays in `currency`.
        "quarters_currency": "USD" if scale else (filed_ccy or currency),
        "annual": annual,
        # {"period_end", "months": 6, "filed", "url", "revenue", "eps"} in US dollars, from the
        # company's own release, when it is newer than the latest quarter; else None.
        "half_year": half_year,
        "summary": summary,
        "reaction": reaction,
        # Drives the proximity-weighted TTL below. Previously read but never
        # written, so every payload silently took the 24-hour branch.
        "next_report_date": summary.get("next_report_date"),
        "meta": {
            "actuals_source": used,
            "estimates_available": bool(tier1),
            "estimates_converted": converted,
            # Quarters this build's own read lost and the held record supplied.
            "quarters_held": carried,
            "eps_basis": ("consensus-comparable (provider adjusted)" if tier1
                          else "GAAP diluted, as reported"),
            "retrieved_at": time.time(),
            "sales_checked": sum(1 for q in quarters[:_SUMMARY_QUARTERS] if q.get("sales_checked")),
            "eps_checked": sum(1 for q in quarters[:_SUMMARY_QUARTERS] if q.get("eps_checked") or q.get("eps_gaap_checked")),
            "eps_filed_checked": sum(1 for q in quarters[:_SUMMARY_QUARTERS] if q.get("eps_filed_checked")),
            "quarters_returned": len(quarters),
            "quarters_available": len(merged),
            "fiscal_calendar": cal_desc,
            "fiscal_year_end_month": cal_desc.get("fiscal_year_end_month"),
            "surprise_method": "(actual − estimate) ÷ |estimate|; absolute surprise when |EPS estimate| < $0.05",
            "yoy_method": "same fiscal quarter one year earlier; sign changes reported as turned profitable/negative rather than a percentage",
            "fiscal_method": (
                "Fiscal periods are placed on the company's own filed fiscal-year-end dates."
                if cal_desc.get("known") else
                "This company's fiscal calendar could not be established, so quarters are "
                "left unlabelled rather than assumed to follow the calendar year."),
        },
    }
    try:
        name_halves(payload, filed_months)
    except Exception as e:  # noqa: BLE001 -- a label is an extra
        _log.debug("half-year labels failed for %s: %s", sym, e)
    return payload


HALF_GAP = (170, 195)            # days between two period ends six months apart


QUARTERS_SUM = 0.6              # a year's "Q2" + "Q4" under this share of its sales: two quarters, not two halves


def half_yearly(quarters: list, annual: list | None = None) -> bool:
    """The company reports every six months: its latest reported periods (two or three) all end six
    months apart and the feed files them as its second and fourth quarters. A feed that reads such a
    company files each half as a "quarter"; the figures are the half's (RIO "FY2026 Q2" = its H1).
    Where a year's "Q2" and "Q4" sales and its annual sales are known in one currency, the typical
    year must add up to about the year: a quarterly filer whose feed lost Q1 and Q3 has the rhythm
    and adds up to half. (The feed's halves are noisy, 0.6x to 1.3x the year, so only that is read.)"""
    if annual:
        by: dict = {}
        for q in quarters:
            if q.get("reported") and q.get("fiscal_quarter") in (2, 4) and q.get("revenue_actual"):
                by.setdefault(q.get("fiscal_year"), {})[q["fiscal_quarter"]] = q["revenue_actual"]
        sums = [(h[2] + h[4]) / a["revenue"] for a in annual
                if not a.get("estimate") and a.get("revenue") and len(h := by.get(a.get("fiscal_year"), {})) == 2]
        if sums and sorted(sums)[len(sums) // 2] < QUARTERS_SUM:
            return False
    rep = [q for q in quarters if q.get("reported") and q.get("period_end")][:3]
    if len(rep) < 2 or any(q.get("fiscal_quarter") not in (2, 4) for q in rep):
        return False
    try:
        ends = [date.fromisoformat(str(q["period_end"])[:10]) for q in rep]
    except ValueError:
        return False
    return all(HALF_GAP[0] <= (a - b).days <= HALF_GAP[1] for a, b in zip(ends, ends[1:]))


def name_halves(payload: dict, filed_months: int | None = None) -> None:
    """A twice-a-year reporter's periods named as the halves they are, in place: "FY2026 H1" for
    the feed's Q2 and "H2" for its Q4, on every reported row and estimate, with `period_months`
    on the record. Their figures, growth and surprises are unchanged: each already compares a half
    with the same half (and its estimate is the half's)."""
    quarters = payload.get("quarters") or []
    same = payload.get("quarters_currency") in (None, payload.get("currency"))
    # `filed_months`: the statements themselves are halves (6) or years (12), a foreign filer's 6-K and
    # 20-F read from the SEC, so a missing period cannot make them read as quarters
    if filed_months == 12:
        _name_years(payload)
        return
    months = 6 if filed_months == 6 or half_yearly(
        quarters, (payload.get("annual") or {}).get("reported") if same else None) else 3
    payload["period_months"] = months
    if months != 6:
        return
    renamed = {}
    for q in [*quarters, *(payload.get("estimates") or [])]:
        fq = q.get("fiscal_quarter")
        if fq in (2, 4) and q.get("fiscal_year"):
            half = f"FY{q['fiscal_year']} H{fq // 2}"
            if q.get("label"):
                renamed[q["label"]] = half
            q["label"] = half
            q["period_months"] = 6
    # The share-price reactions were read off the quarters before they were renamed: each
    # carries the period's old label, which is how the table finds a row's reaction.
    for e in (payload.get("reaction") or {}).get("events") or []:
        if e and e.get("quarter") in renamed:
            e["quarter"] = renamed[e["quarter"]]
    s = payload.get("summary") or {}
    lab = s.get("next_report_label")
    if isinstance(lab, str) and lab.endswith((" Q2", " Q4")):
        s["next_report_label"] = f"{lab[:-3]} H{int(lab[-1]) // 2}"


_FITS = {6: (2, 4), 12: (4,)}


def _filed_cadence(months, tier1: dict, tier2: dict) -> int | None:
    """The period length the company's own filings give (6: halves, 12: years; `edgar_statements`), squared
    with the vendor's reported quarters, IN PLACE. Measured live 2026-12-17: WQEY's filings are years but
    the vendor holds 14 of its quarters (it reports quarterly in releases it does not tag), and KMRK's years
    came with one stray vendor "Q1". Two or more vendor quarters off the filed rhythm: the company reports
    quarterly, so the vendor's quarters stand and the filed years or halves are not periods (`tier2` is
    emptied, 3 is returned). One: it is the stray, and goes. A row is keyed (fiscal_year, fiscal_quarter)."""
    fits = _FITS.get(months)
    if not fits:
        return months
    off = [k for k in tier1 if k[1] not in fits]
    if len(off) >= 2:
        tier2.clear()
        return 3
    for k in off:
        tier1.pop(k, None)
    return months


def _name_years(payload: dict) -> None:
    """A company that reports once a year: each period is its fiscal year, "FY2025", with
    `period_months` 12 on the record and the rows. Growth compares a year with the year before."""
    payload["period_months"] = 12
    for q in [*(payload.get("quarters") or []), *(payload.get("estimates") or [])]:
        if q.get("fiscal_year") and q.get("fiscal_quarter") == 4:
            q["label"] = f"FY{q['fiscal_year']}"
            q["period_months"] = 12
    for e in (payload.get("reaction") or {}).get("events") or []:
        if e and isinstance(e.get("quarter"), str) and e["quarter"].endswith(" Q4"):
            e["quarter"] = e["quarter"][:-3]
    s = payload.get("summary") or {}
    lab = s.get("next_report_label")
    if isinstance(lab, str) and lab.endswith(" Q4"):
        s["next_report_label"] = lab[:-3]


def _summarize(quarters: list, estimates: list) -> dict:
    """Streaks and growth trend — computed over the quarters we actually have,
    returning None rather than a number when the inputs are absent."""
    rep = [q for q in quarters if q.get("reported")]

    def accel(key):
        """Consecutive most-recent quarters whose YoY growth RATE exceeded the
        prior quarter's — acceleration as a COUNT, not an adjective.

        Walks the FISCAL SEQUENCE. A quarter that is missing, or whose YoY is
        non-comparable (a swing through zero has a state, not a rate), ENDS the
        run. The previous version filtered nulls out of a list and then compared
        adjacent survivors, silently measuring across the gap — so a loss→profit
        inflection, the most dramatic one there is, was skipped and the two
        quarters either side of it were treated as consecutive.
        """
        if len(rep) < 2:
            return None, None
        run_up = run_down = 0
        for i in range(len(rep) - 1):          # rep is newest-first
            cur, prv = rep[i], rep[i + 1]
            if (prv.get("fiscal_year"), prv.get("fiscal_quarter")) != _prev_fiscal(
                    cur.get("fiscal_year"), cur.get("fiscal_quarter")):
                break                          # a quarter is missing from the run
            a, b = cur.get(key), prv.get(key)
            if a is None or b is None:
                break                          # non-comparable: the run stops here
            if a > b:
                if run_down:
                    break
                run_up += 1
            elif a < b:
                if run_up:
                    break
                run_down += 1
            else:
                break
        if run_up:
            return run_up, "accelerating"
        if run_down:
            return run_down, "decelerating"
        return None, None

    eps_n, eps_dir = accel("eps_yoy_pct")
    rev_n, rev_dir = accel("rev_yoy_pct")

    # Beat streak. A quarter with no revenue consensus is NOT SCORED, and an
    # unscored quarter cannot be claimed as part of a streak — so it ends the
    # run rather than counting as a miss, which is what `bool(None and x)` did.
    streak = 0
    streak_scored = 0
    for q in rep:                              # newest first
        if q.get("double_beat") is None:
            break
        streak_scored += 1
        if q["double_beat"]:
            streak += 1
        else:
            break

    def strong(key):
        """Latest results in a row that grew 25% or more on the year before."""
        n = 0
        for q in rep:
            if q.get(key) is None or q[key] < 25 or q.get(key.replace("_pct", "_note")):
                break
            n += 1
        return n or None

    scored = [q for q in rep if q.get("eps_beat") is not None]
    rev_scored = [q for q in rep if q.get("rev_beat") is not None]

    dated = next((e for e in reversed(estimates) if e.get("report_date")), None)
    nearest = estimates[-1] if estimates else None

    # Profitability trend. The series runs OLDEST → NEWEST so a sparkline can
    # consume it directly, and carries only quarters that actually reported a
    # margin — a gap is skipped rather than drawn as a dip to zero.
    margin_q = [q for q in rep if q.get("net_margin_pct") is not None]
    latest_margin = margin_q[0] if margin_q else None
    series = [q["net_margin_pct"] for q in reversed(margin_q)]

    return {
        "eps_beats": sum(1 for q in scored if q["eps_beat"]) if scored else None,
        "eps_beats_of": len(scored) or None,
        "rev_beats": sum(1 for q in rev_scored if q["rev_beat"]) if rev_scored else None,
        "rev_beats_of": len(rev_scored) or None,
        "double_beat_streak": streak or None,
        "double_beat_scored": streak_scored or None,
        "eps_accel_quarters": eps_n, "eps_trend": eps_dir,
        "rev_accel_quarters": rev_n, "rev_trend": rev_dir,
        "eps_25_quarters": strong("eps_yoy_pct"), "rev_25_quarters": strong("rev_yoy_pct"),
        "next_report_date": (dated or {}).get("report_date"),
        "next_report_label": (dated or nearest or {}).get("label"),
        "next_eps_estimate": (dated or nearest or {}).get("eps_estimate"),
        "next_revenue_estimate": (dated or nearest or {}).get("revenue_estimate"),
        "net_margin_pct": (latest_margin or {}).get("net_margin_pct"),
        "net_margin_delta_pp": (latest_margin or {}).get("net_margin_delta_pp"),
        # Only worth drawing when there is a trend to see, not two points.
        "net_margin_series": series if len(series) >= 6 else None,
    }


def _ttl_for(payload: dict) -> float:
    """Freshness by proximity to the next report — cheap when nothing is moving,
    responsive when it is."""
    nxt = payload.get("next_report_date")
    # Just reported: the date has rolled to next quarter, but the numbers still move (revenue
    # and consensus land after EPS), so the window follows the newest report too.
    try:
        rd = ((payload.get("quarters") or [{}])[0] or {}).get("report_date")
        if rd and 0 <= (date.today() - datetime.strptime(str(rd)[:10], "%Y-%m-%d").date()).days <= 2:
            return _TTL_WINDOW
    except (ValueError, TypeError):
        pass
    if not nxt:
        return _TTL_FAR
    try:
        d = datetime.strptime(str(nxt)[:10], "%Y-%m-%d").date()
    except (ValueError, TypeError):
        return _TTL_FAR
    days = (d - date.today()).days
    if abs(days) <= 2:
        return _TTL_WINDOW
    if 0 <= days <= 10:
        return _TTL_NEAR
    return _TTL_FAR


def _has_content(payload: dict) -> bool:
    """Anything worth returning to a caller at all."""
    return bool(payload.get("quarters") or payload.get("estimates")
                or (payload.get("annual") or {}).get("reported"))


def _has_quarterly(payload: dict) -> bool:
    """The QUARTERLY series — what this payload actually exists to carry.

    ⛔ Not the same question as `_has_content`, and conflating them cost the
    Earnings tab its history. A build can lose both quarterly tiers and still
    return populated `annual`, because annual is derived from the statements
    document while the quarters need the fiscal calendar and the estimates
    provider. `_has_content` said True on the annual alone, so that half-built
    payload was cached at full TTL AND persisted to disk — and the tab read "No
    earnings history is available for MU" while serving it stale for up to 45
    days. A payload with no quarters is a PARTIAL build: worth returning once,
    never worth remembering.
    """
    return bool(payload.get("quarters") or payload.get("estimates"))


from api.services.bounded_refresh import BoundedRefresh as _BoundedRefresh  # noqa: E402
#: The stale-serve rebuilds: 2 workers per process, one pending per symbol, at most 64 pending.
_REFRESH_LANE = _BoundedRefresh("earn-refresh", workers=2, max_pending=64)


def _schedule_refresh(sym: str) -> None:
    with _lock:
        if sym in _refreshing:
            return
        _refreshing.add(sym)

    def _run():
        try:
            _keep(sym, _build(sym))       # one keep-gate: a half build never lands on a good one
        except Exception as e:  # noqa: BLE001
            _log.warning("earnings refresh %s failed: %s", sym, e)
        finally:
            with _lock:
                _refreshing.discard(sym)

    # ⭐ (2026-12-01) On the bounded lane (api/services/bounded_refresh.py), never a thread per symbol: a full lane
    # drops the kick and frees the key, so the next stale read asks again.
    if not _REFRESH_LANE.kick(sym, _run):
        with _lock:
            _refreshing.discard(sym)


def _superseded(sym: str, hit: dict) -> bool:
    """A report landed after this copy was built (another process of ours rebuilt it)."""
    from api.services import earnings_live
    at = earnings_live.changed_at(sym)
    return bool(at) and at > (((hit or {}).get("meta") or {}).get("retrieved_at") or 0)


def get_earnings(ticker: str) -> dict:
    """Normalized earnings for a ticker. memory → disk (fresh) → disk (stale,
    refresh behind the response) → build. Shared by every user, free or paid."""
    sym = (ticker or "").upper().strip()
    if not sym:
        return {"error": "ticker required"}
    return report_date.recorded(sym, _get_earnings(sym))


def _get_earnings(sym: str) -> dict:
    ck = f"{_KIND}::{sym}"
    hit = cache.get(ck)
    if hit is not None and not _superseded(sym, hit):
        return hit
    stored = snap_store.get(_KIND, sym)
    if stored is not None:
        payload, age, ttl = stored
        # A persisted payload with no quarterly series is a partial build that
        # an earlier, more permissive check let through. Treat it as a miss so
        # it rebuilds now, rather than serving the gap for the rest of its TTL.
        if isinstance(payload, dict) and _has_quarterly(payload):
            payload.setdefault("meta", {})["age_seconds"] = int(age)
            if age <= ttl:
                cache.set(ck, payload, max(60, int(ttl - age)))
                return payload
            if age <= _STALE_MAX:
                payload["meta"]["stale"] = True
                cache.set(ck, payload, 300)
                _schedule_refresh(sym)
                return payload
    out = _build(sym)
    if not _keep(sym, out):
        # Partial or empty: hold it briefly so a burst of requests doesn't
        # re-hammer the providers, but NEVER persist it and never let it reach
        # the 45-day stale window. It retries on its own within the hour.
        cache.set(ck, out, _PARTIAL_TTL if _has_content(out) else 600)
    return out


def _keep(sym: str, payload: dict) -> bool:
    """Remember a build in BOTH layers at its proximity TTL, only when it carries the quarterly series
    (`_has_quarterly`). The one keep-gate for get_earnings' build branch and refresh_earnings."""
    if not (isinstance(payload, dict) and _has_quarterly(payload)):
        return False
    ttl = _ttl_for(payload)
    cache.set(f"{_KIND}::{sym}", payload, ttl)
    snap_store.put(_KIND, sym, payload, ttl)
    return True


def refresh_earnings(ticker: str) -> dict | None:
    """Build ONE fresh payload NOW, on the caller's thread, through `_build` (this module's only fetcher), and keep
    it the way get_earnings keeps a build. For the follow-up job (Tier 2 part B, final fix C, I1): a copy read
    before the reacting session closed holds the pre-news move, and get_earnings serves it for its whole TTL.
    ⛔ A build that raises, or comes back without the quarterly series, returns None and writes NOTHING: the copy
    UCT already holds stays exactly as it was. Never raises. Scheduler threads only: it waits on the vendors."""
    sym = (ticker or "").upper().strip()
    if not sym:
        return None
    try:
        fresh = _build(sym)
    except Exception as e:  # noqa: BLE001 -- a failed rebuild is "no fresh copy", never a failed caller
        _log.warning("earnings rebuild %s failed: %s", sym, e)
        return None
    return fresh if _keep(sym, fresh) else None


def get_earnings_held(ticker: str) -> dict | None:
    """What UCT already HOLDS for a ticker: memory, then the persisted snapshot at any age up to
    _STALE_MAX. ⛔ Never a build, never a provider call, never a background refresh. For a request
    path that must not wait on a vendor (Tier 2 part B's follow-up note, R-T2B-10); get_earnings stays
    the reader that builds, and the follow-up job calls it on its scheduler thread to warm this.

    Both branches apply the SAME `_has_quarterly` test, so one payload gets one answer whichever
    layer happens to hold it. get_earnings parks a partial build in memory for a few minutes on
    purpose (to spare the providers a burst), and a held read must not serve that as history."""
    sym = (ticker or "").upper().strip()
    if not sym:
        return None
    hit = cache.get(f"{_KIND}::{sym}")
    if isinstance(hit, dict) and _has_quarterly(hit):
        return report_date.recorded(sym, hit)
    stored = snap_store.get(_KIND, sym)
    if stored is None:
        return None
    payload, age, _ttl = stored
    if isinstance(payload, dict) and _has_quarterly(payload) and age <= _STALE_MAX:
        return report_date.recorded(sym, payload)
    return None

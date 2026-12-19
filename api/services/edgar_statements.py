"""Financial statements read straight from SEC EDGAR's XBRL company facts.

The licensed-first chain for statements (licensed-first pass 1, 2026-11-28):

    FMP  ->  SEC EDGAR (this module)  ->  Yahoo Finance (last)

EDGAR is public domain (licensing register T-83, class A; `provider_licensing_class`
("sec_edgar", "fundamentals")). Yahoo is class X (register T-73: no licence exists).
So where FMP holds no statements for a ticker, the figures the company itself filed
come before a Yahoo read. The callers: `financial_statements` (the FA panel, the
fiscal calendar, the Agent's `fundamentals` kind), `research/financials` (the
Financials tab grids) and `annual_financials` (the annual actuals widget).

WHAT IS READ. One document per company, `data.sec.gov/api/xbrl/companyfacts`, through
`fundamentals_pit.sec_client` (the repo's one fair-access EDGAR client: declared
User-Agent, one process-wide rate limiter). `us-gaap` facts, or `ifrs-full` facts for a filer
that reports under IFRS (`_IFRS`), from periodic forms (10-K, 10-Q, and a foreign filer's 20-F /
40-F and 6-K, with their amendments). A company that reports every six months gets halves
(`_halves`). ONE taxonomy and ONE currency per company (`_reading`): the ones its newest results
are filed in, and among currencies filed for the same newest period the one with the longer
history (MEGL files Hong Kong dollars every year and a dollar translation of the latest only). The
answer names its currency; nothing is converted.

HOW A PERIOD IS BUILT (every value is a number the company filed; nothing is estimated):
  * a line item is a list of candidate tags, highest priority first; per period the
    first tag that reports it wins, and within a tag the LATEST filing's value wins
    (a restatement replaces the original);
  * annual = a reported duration of a fiscal-year length;
  * quarterly flows (revenue, income, cash flows) = `fundamentals_pit.quarters.
    standalone_quarters`: a reported 3-month figure, else the difference of two
    year-to-date figures with the same start (Q4 = FY - 9M), never across tags;
  * per-share figures and weighted share counts are NOT additive, so a quarter has
    them only when a 3-month figure was reported;
  * balance-sheet lines are instants at each period end;
  * cash paid out (capex, buybacks, dividends) is shown negative, the direction FMP
    shows it. That sign is the only transformation.

NEVER ON A MEMBER'S REQUEST THREAD (the house pattern, `api/services/scan_period.py`;
`sec_client`'s own rule): `snapshot()` reads what this module holds. With nothing
held it queues ONE background read on this module's single worker and answers
`pending`; a caller may wait a few seconds for it (`wait_s`). Answers are held in this
module, never in the shared cache.

States: ok (statements) | none (no SEC filer, or no us-gaap statements) |
pending (being read) | unavailable (SEC could not be read; asked again later).
"""
from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from typing import Any, Optional

_log = logging.getLogger(__name__)

SOURCE = "SEC EDGAR"
SOURCE_KIND = "company-filed XBRL figures (10-K / 10-Q), read from SEC EDGAR company facts"

OK, NONE, PENDING, UNAVAILABLE = "ok", "none", "pending", "unavailable"

OK_TTL_S = 12 * 3600.0          # a held answer is fresh this long
NONE_TTL_S = 24 * 3600.0        # "no statements here" is asked again once a day
UNAVAILABLE_TTL_S = 900.0       # a failed read is asked again after 15 minutes
STALE_SERVE_S = 7 * 86400.0     # the last ok answer is served this long while it refreshes
KEEP = 256                      # companies held
MAX_QUEUED = 32                 # reads queued at once; more answers `pending` without queueing
SEC_TIMEOUT_S = 20.0
SEC_RETRIES = 1
ANNUAL_KEEP = 12
QUARTER_KEEP = 24

_PERIODIC_FORMS = frozenset({"10-K", "10-K/A", "10-Q", "10-Q/A", "10-KT", "10-KT/A", "10-QT", "10-QT/A",
                             # a foreign private issuer's year (20-F / 40-F) and the interim results it
                             # furnishes on 6-K, when it tags them (2026-12-17: 28 of the 67 foreign filers
                             # with no table carried a recent year in US-GAAP dollars, 13 a recent half)
                             "20-F", "20-F/A", "40-F", "40-F/A", "6-K", "6-K/A"})
HALF_DAYS = (170, 200)
STALE_QUARTERS_DAYS = 400
# A foreign filer (a 20-F / 40-F year) whose quarters or halves stop more than a quarter before its
# newest year has moved on from them (BTCT: quarters to 2024, a 2025 year and half; TSM: halves to
# 2021, years to 2024); so has one whose last year holds fewer quarters than a year has (NBP: 2025's
# third and fourth only).
_FOREIGN_YEAR_FORMS = frozenset({"20-F", "20-F/A", "40-F", "40-F/A"})
FOREIGN_LAG_DAYS = 95

FLOW, PER_SHARE, INSTANT = "flow", "per_share", "instant"
_USD, _PER_SH, _SHARES = "USD", "USD/shares", "shares"
US_GAAP, IFRS = "us-gaap", "ifrs-full"

# (payload key, kind, unit, candidate us-gaap concepts in priority order, sign)
INCOME = [
    ("revenue", FLOW, _USD, ("Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax",
                            "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueNet",
                            "RevenuesNetOfInterestExpense"), 1),
    ("cost_of_revenue", FLOW, _USD, ("CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold"), 1),
    ("gross_profit", FLOW, _USD, ("GrossProfit",), 1),
    ("rnd", FLOW, _USD, ("ResearchAndDevelopmentExpense",), 1),
    ("sga", FLOW, _USD, ("SellingGeneralAndAdministrativeExpense",), 1),
    ("operating_expense", FLOW, _USD, ("OperatingExpenses",), 1),
    ("operating_income", FLOW, _USD, ("OperatingIncomeLoss",), 1),
    ("interest_expense", FLOW, _USD, ("InterestExpense",), 1),
    ("pretax_income", FLOW, _USD, (
        "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
        "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"), 1),
    ("tax", FLOW, _USD, ("IncomeTaxExpenseBenefit",), 1),
    ("net_income", FLOW, _USD, ("NetIncomeLoss", "ProfitLoss"), 1),
    ("eps_basic", PER_SHARE, _PER_SH, ("EarningsPerShareBasic", "EarningsPerShareBasicAndDiluted"), 1),
    ("eps_diluted", PER_SHARE, _PER_SH, ("EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"), 1),
    ("shares_basic", PER_SHARE, _SHARES, ("WeightedAverageNumberOfSharesOutstandingBasic",), 1),
    ("shares_diluted", PER_SHARE, _SHARES, ("WeightedAverageNumberOfDilutedSharesOutstanding",), 1),
]
BALANCE = [
    ("cash", INSTANT, _USD, ("CashAndCashEquivalentsAtCarryingValue",
                             "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"), 1),
    ("receivables", INSTANT, _USD, ("AccountsReceivableNetCurrent",), 1),
    ("inventory", INSTANT, _USD, ("InventoryNet",), 1),
    ("current_assets", INSTANT, _USD, ("AssetsCurrent",), 1),
    ("goodwill", INSTANT, _USD, ("Goodwill",), 1),
    ("total_assets", INSTANT, _USD, ("Assets",), 1),
    ("payables", INSTANT, _USD, ("AccountsPayableCurrent",), 1),
    ("current_liabilities", INSTANT, _USD, ("LiabilitiesCurrent",), 1),
    ("long_term_debt", INSTANT, _USD, ("LongTermDebtNoncurrent", "LongTermDebt"), 1),
    ("total_liabilities", INSTANT, _USD, ("Liabilities",), 1),
    ("retained_earnings", INSTANT, _USD, ("RetainedEarningsAccumulatedDeficit",), 1),
    ("equity", INSTANT, _USD, ("StockholdersEquity",
                               "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"), 1),
]
CASHFLOW = [
    ("d_and_a", FLOW, _USD, ("DepreciationDepletionAndAmortization", "DepreciationAndAmortization"), 1),
    ("sbc", FLOW, _USD, ("ShareBasedCompensation",), 1),
    ("operating_cf", FLOW, _USD, ("NetCashProvidedByUsedInOperatingActivities",), 1),
    ("capex", FLOW, _USD, ("PaymentsToAcquirePropertyPlantAndEquipment",), -1),
    ("investing_cf", FLOW, _USD, ("NetCashProvidedByUsedInInvestingActivities",), 1),
    ("buybacks", FLOW, _USD, ("PaymentsForRepurchaseOfCommonStock",), -1),
    ("dividends_paid", FLOW, _USD, ("PaymentsOfDividendsCommonStock", "PaymentsOfDividends"), -1),
    ("financing_cf", FLOW, _USD, ("NetCashProvidedByUsedInFinancingActivities",), 1),
]
STATEMENTS = {"income": INCOME, "balance": BALANCE, "cashflow": CASHFLOW}

# The same lines under IFRS (`ifrs-full`), priority first. A line with none reads as not reported.
_IFRS = {
    "revenue": ("Revenue", "RevenueFromContractsWithCustomers"),
    "cost_of_revenue": ("CostOfSales",),
    "gross_profit": ("GrossProfit",),
    "rnd": ("ResearchAndDevelopmentExpense",),
    "sga": ("SellingGeneralAndAdministrativeExpense",),
    "operating_income": ("ProfitLossFromOperatingActivities",),
    "interest_expense": ("FinanceCosts",),
    "pretax_income": ("ProfitLossBeforeTax",),
    "tax": ("IncomeTaxExpenseContinuingOperations",),
    "net_income": ("ProfitLossAttributableToOwnersOfParent", "ProfitLoss"),
    "eps_basic": ("BasicEarningsLossPerShare",),
    "eps_diluted": ("DilutedEarningsLossPerShare",),
    "shares_basic": ("WeightedAverageShares",),
    "shares_diluted": ("AdjustedWeightedAverageShares",),
    "cash": ("CashAndCashEquivalents",),
    "receivables": ("TradeAndOtherCurrentReceivables",),
    "inventory": ("Inventories",),
    "current_assets": ("CurrentAssets",),
    "goodwill": ("Goodwill",),
    "total_assets": ("Assets",),
    "payables": ("TradeAndOtherCurrentPayables",),
    "current_liabilities": ("CurrentLiabilities",),
    "long_term_debt": ("NoncurrentPortionOfNoncurrentBorrowings", "LongtermBorrowings"),
    "total_liabilities": ("Liabilities",),
    "retained_earnings": ("RetainedEarnings",),
    "equity": ("EquityAttributableToOwnersOfParent", "Equity"),
    "d_and_a": ("DepreciationAndAmortisationExpense",),
    "sbc": ("AdjustmentsForSharebasedPayments",),
    "operating_cf": ("CashFlowsFromUsedInOperatingActivities",),
    "capex": ("PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities",),
    "investing_cf": ("CashFlowsFromUsedInInvestingActivities",),
    "buybacks": ("PaymentsToAcquireOrRedeemEntitysShares",),
    "dividends_paid": ("DividendsPaidClassifiedAsFinancingActivities",),
    "financing_cf": ("CashFlowsFromUsedInFinancingActivities",),
}


def _concepts(tax: str, key: str, cands: tuple) -> tuple:
    return cands if tax == US_GAAP else _IFRS.get(key, ())


def _unit(unit: str, ccy: str) -> str:
    """A spec's unit in the company's currency: USD -> CNY, USD/shares -> CNY/shares; shares stay."""
    return {_USD: ccy, _PER_SH: f"{ccy}/shares"}.get(unit, unit)


ALL_TAGS = frozenset(
    [f"{US_GAAP}:{c}" for spec in STATEMENTS.values() for _k, _kd, _u, cands, _s in spec for c in cands]
    + [f"{IFRS}:{c}" for cands in _IFRS.values() for c in cands])
# what says which taxonomy and currency a company's results are in
_HEADLINE = ("revenue", "net_income")


def _reading(facts) -> tuple[str, str]:
    """(taxonomy, currency) the company's results are in: the pair whose newest revenue or net
    income period is latest, and among pairs as new the one with more periods (a dollar
    translation of the latest year beside a filer's own currency, JEM, MEGL). A unit is a currency
    when it is three capital letters. ("us-gaap", "USD") when nothing says."""
    want = {}
    for tax in (US_GAAP, IFRS):
        for key, _kd, _u, cands, _s in INCOME:
            if key in _HEADLINE:
                for c in _concepts(tax, key, cands):
                    want[f"{tax}:{c}"] = tax
    seen: dict = {}
    for f in facts:
        tax = want.get(f.tag)
        if tax is None or f.start is None or f.form not in _PERIODIC_FORMS or f.end > f.filed:
            continue
        if not (len(f.unit) == 3 and f.unit.isalpha() and f.unit.isupper()):
            continue
        seen.setdefault((tax, f.unit), set()).add((f.start, f.end))
    if not seen:
        return US_GAAP, _USD
    best = max(seen, key=lambda k: (max(e for _s, e in seen[k]), len(seen[k]), k == (US_GAAP, _USD)))
    return best


# ── pure: company facts -> statements ────────────────────────────────────────

def _latest_by_period(facts, tag: str, unit: str) -> tuple[dict, dict]:
    """({(start, end): value}, {end: value}) for one tag and unit: durations and
    instants, each period's value from the latest filing that reported it."""
    dur: dict = {}
    inst: dict = {}
    for f in facts:
        if f.tag != tag or f.unit != unit or f.form not in _PERIODIC_FORMS:
            continue
        if f.end > f.filed:
            # a period that had not ended when it was filed is a tagging error, never a result: OMSW's 6-K
            # of 2025-12-02 tags 2025-07-01..2025-12-31 sales with its first half's figure
            continue
        if f.start is None:
            prev = inst.get(f.end)
            if prev is None or f.filed >= prev[0]:
                inst[f.end] = (f.filed, f.val)
        else:
            k = (f.start, f.end)
            prev = dur.get(k)
            if prev is None or f.filed >= prev[0]:
                dur[k] = (f.filed, f.val)
    return {k: v for k, (_d, v) in dur.items()}, {k: v for k, (_d, v) in inst.items()}


def _days(s: date, e: date) -> int:
    return (e - s).days + 1


def build_statements(facts, tax: str = US_GAAP, ccy: str = _USD) -> dict:
    """{"annual": {stmt: {end: {key: val}}}, "quarterly": {...}} from parsed facts, in one taxonomy
    and one currency (`_reading`). Pure."""
    from api.services.fundamentals_pit.quarters import QUARTER_DAYS, YEAR_DAYS, standalone_quarters

    def within(n, rng):
        return rng[0] <= n <= rng[1]

    annual: dict = {s: {} for s in STATEMENTS}
    quarterly: dict = {s: {} for s in STATEMENTS}
    for stmt, spec in STATEMENTS.items():
        if stmt == "balance":
            continue
        for key, kind, unit, cands, sign in spec:
            for concept in _concepts(tax, key, cands):
                dur, _inst = _latest_by_period(facts, f"{tax}:{concept}", _unit(unit, ccy))
                if not dur:
                    continue
                for (s, e), v in dur.items():
                    if within(_days(s, e), YEAR_DAYS):
                        annual[stmt].setdefault(e, {}).setdefault(key, sign * v)
                if kind == FLOW:
                    qs, _disc = standalone_quarters(dur)
                    for e, q in qs.items():
                        quarterly[stmt].setdefault(e, {}).setdefault(key, sign * q.val)
                else:
                    for (s, e), v in dur.items():
                        if within(_days(s, e), QUARTER_DAYS):
                            quarterly[stmt].setdefault(e, {}).setdefault(key, sign * v)
    # Quarters that stopped years before the newest year (HCM: 6-K quarters to 2019, 20-F years to
    # 2025) are not the company's rhythm now: its halves are.
    q_new, y_new = max(quarterly["income"], default=None), max(annual["income"], default=None)
    foreign = any(f.form in _FOREIGN_YEAR_FORMS for f in facts)
    if q_new and y_new and (y_new - q_new).days > STALE_QUARTERS_DAYS:
        quarterly = {s: {} for s in STATEMENTS}
    elif foreign and quarterly["income"] and not _keeps_rhythm(quarterly["income"], y_new, 3):
        quarterly = {s: {} for s in STATEMENTS}
    months = 3
    if not quarterly["income"]:
        _halves(facts, quarterly, within, YEAR_DAYS, tax, ccy)
        if foreign and quarterly["income"] and not _keeps_rhythm(quarterly["income"], y_new, 1):
            quarterly = {s: {} for s in STATEMENTS}
        months = 6 if quarterly["income"] else 3
    if not quarterly["income"] and annual["income"]:
        # A company that reports once a year (a 20-F and no tagged interim: 13 of the 67 foreign filers
        # with no table on 2026-12-17): its years are its periods.
        for stmt in ("income", "cashflow"):
            quarterly[stmt] = {e: dict(v) for e, v in annual[stmt].items()}
        months = 12
    # balance sheet: instants at every period end the flows describe
    for basis, out in (("annual", annual), ("quarterly", quarterly)):
        ends = set(out["income"]) | set(out["cashflow"])
        for key, _kind, unit, cands, sign in BALANCE:
            for concept in _concepts(tax, key, cands):
                _dur, inst = _latest_by_period(facts, f"{tax}:{concept}", _unit(unit, ccy))
                for e in ends:
                    if e in inst:
                        out["balance"].setdefault(e, {}).setdefault(key, sign * inst[e])
    return {"annual": annual, "quarterly": quarterly, "period_months": months}


def _keeps_rhythm(ends, y_new, need: int) -> bool:
    """Whether a foreign filer's periods (quarter or half ends) are still how it reports: none stops
    more than a quarter before its newest year, and a last year they reach holds `need` of them."""
    newest = max(ends)
    if y_new is None:
        return True
    if (y_new - newest).days > FOREIGN_LAG_DAYS:
        return False
    if newest <= y_new and sum(1 for e in ends if 0 <= (newest - e).days < 360) < need:
        return False
    return True


def _halves(facts, quarterly: dict, within, year_days, tax: str = US_GAAP, ccy: str = _USD) -> None:
    """A company that reports every six months (most foreign filers: a 20-F year and a 6-K half),
    in place, as its periods: the first half as filed, and the second as the year less the first
    (flows only; a per-share figure is not additive, so the second half has one only when the
    company filed it). Never for a company with quarters. Every value is one the company filed,
    or the difference of two it filed, as quarterly flows are (`standalone_quarters`)."""
    for stmt, spec in STATEMENTS.items():
        if stmt == "balance":
            continue
        for key, kind, unit, cands, sign in spec:
            for concept in _concepts(tax, key, cands):
                dur, _inst = _latest_by_period(facts, f"{tax}:{concept}", _unit(unit, ccy))
                halves = {k: v for k, v in dur.items() if within(_days(*k), HALF_DAYS)}
                if not halves:
                    continue
                years = {k: v for k, v in dur.items() if within(_days(*k), year_days)}
                for (s, e), v in halves.items():
                    quarterly[stmt].setdefault(e, {}).setdefault(key, sign * v)
                if kind == FLOW:
                    tag, u = f"{tax}:{concept}", _unit(unit, ccy)
                    filed = _filed_of(facts, tag, u)
                    for (s, e), fy in years.items():
                        h1 = next(((hs, he) for (hs, he) in halves if hs == s and he < e), None)
                        if h1 is None:
                            continue
                        tags = [f"{tax}:{c}" for c in _concepts(tax, key, cands)]
                        if _restated(facts, tags, u, e, filed[h1], filed[(s, e)], within, year_days):
                            continue
                        quarterly[stmt].setdefault(e, {}).setdefault(key, sign * (fy - halves[h1]))
                # every tag is read: a period takes the first tag that reports it (HCM moved its sales from
                # Revenues to RevenueFromContractWithCustomer...), and a second half is never across tags


def _filed_of(facts, tag: str, unit: str) -> dict:
    """{(start, end): the date of the filing `_latest_by_period` takes that period's value from}."""
    out: dict = {}
    for f in facts:
        if f.tag == tag and f.unit == unit and f.form in _PERIODIC_FORMS and f.start is not None \
                and f.end <= f.filed:
            k = (f.start, f.end)
            out[k] = max(out.get(k, f.filed), f.filed)
    return out


def _restated(facts, tags, unit: str, year_end: date, h1_filed: date, fy_filed: date, within,
              year_days) -> bool:
    """Whether the filing of a year restates the year before it, against what was on file when its
    first half was: then the half and the year are on two bases, and the year less the half is no
    second half (NAAS: its 2024 20-F cut 2023's sales from 320M to 233M yuan, and 2024's year less
    its first half read 13M against a first half of 188M). Across every tag of the line."""
    old = new = None
    for f in sorted(facts, key=lambda f: f.filed):
        if f.tag not in tags or f.unit != unit or f.start is None or f.form not in _PERIODIC_FORMS \
                or not within(_days(f.start, f.end), year_days) or abs((year_end - f.end).days - 365) > 15:
            continue
        if f.filed <= h1_filed:
            old = f.val
        elif f.filed == fy_filed:
            new = f.val
    return old is not None and new is not None and abs(new - old) > 0.02 * max(abs(old), 1.0)


def rows_of(built: dict, basis: str, stmt: str) -> list[dict]:
    """One statement's periods, newest first: [{"period_end": iso, "values": {key: val|None}}].
    Every key of the statement is present; a line the company did not report is None."""
    keep = ANNUAL_KEEP if basis == "annual" else QUARTER_KEEP
    keys = [k for k, *_ in STATEMENTS[stmt]]
    by_end = (built.get(basis) or {}).get(stmt) or {}
    out = []
    for e in sorted(by_end, reverse=True)[:keep]:
        vals = by_end[e]
        out.append({"period_end": e.isoformat(), "values": {k: vals.get(k) for k in keys}})
    return out


def year_end_month(doc: dict) -> Optional[int]:
    """The month a company's fiscal year ends, from its 10-Qs alone: each 10-Q names its fiscal quarter
    (`fp`), and the latest period it reports is that quarter's end, so the year ends 3, 6 or 9 months
    later. For a company with no 10-K yet (a new listing), which has no filed year end to anchor on.
    None unless every 10-Q agrees."""
    latest: dict = {}
    for tag in ((doc or {}).get("facts") or {}).get("us-gaap", {}).values():
        for unit in (tag.get("units") or {}).values():
            for f in unit:
                q = {"Q1": 1, "Q2": 2, "Q3": 3}.get(f.get("fp"))
                if f.get("form") != "10-Q" or not q or not f.get("accn") or not f.get("end"):
                    continue
                key = (f["accn"], q)
                if f["end"] > latest.get(key, ""):
                    latest[key] = f["end"]
    months = set()
    for (_, q), end in latest.items():
        try:
            m = int(end[5:7])
        except ValueError:
            continue
        months.add((m + 3 * (4 - q) - 1) % 12 + 1)
    return months.pop() if len(months) == 1 else None


def _answer_from_doc(doc: dict, cik: int) -> dict:
    from api.services.fundamentals_pit.facts import parse_companyfacts
    facts = parse_companyfacts(doc or {}, tags=set(ALL_TAGS))
    tax, ccy = _reading(facts)
    built = build_statements(facts, tax, ccy)
    stmts = {basis: {stmt: rows_of(built, basis, stmt) for stmt in STATEMENTS}
             for basis in ("annual", "quarterly")}
    if not any(stmts[b][s] for b in stmts for s in STATEMENTS):
        return {"state": NONE, "cik": cik, "reason": "no US-GAAP or IFRS statements"}
    return {"state": OK, "cik": cik, "source": SOURCE, "source_kind": SOURCE_KIND,
            # the company's own currency, as filed (`_reading`): never converted
            "currency": ccy, "taxonomy": tax, "fetched_at": time.time(), "year_end_month": year_end_month(doc),
            # its periods are halves (`_halves`) or years: the record names them so, whatever gaps they have
            "period_months": built.get("period_months") or 3, **stmts}


# ── the reads (each small, so a test can stand in for it) ────────────────────

def _resolve_cik(sym: str) -> Optional[int]:
    from api.services import edgar
    raw = edgar.resolve_cik(sym)
    try:
        return int(raw) if raw else None
    except (TypeError, ValueError):
        return None


def _companyfacts(cik: int) -> dict:
    from api.services.fundamentals_pit import sec_client
    return sec_client.companyfacts(cik, retries=SEC_RETRIES, timeout=SEC_TIMEOUT_S)


def read_company(sym: str) -> dict:
    """One company's answer. Network; runs on this module's worker only. Never raises."""
    try:
        cik = _resolve_cik(sym)
    except Exception as exc:  # noqa: BLE001
        _log.warning("[edgar-statements] %s cik lookup failed (%s)", sym, type(exc).__name__)
        return {"state": UNAVAILABLE, "reason": "cik lookup failed"}
    if cik is None:
        return {"state": NONE, "reason": "no SEC filer for this symbol"}
    try:
        doc = _companyfacts(cik)
    except Exception as exc:  # noqa: BLE001
        if getattr(exc, "status", None) == 404:
            return {"state": NONE, "cik": cik, "reason": "no XBRL company facts"}
        _log.warning("[edgar-statements] %s company facts failed (%s, status=%s)", sym,
                     type(exc).__name__, getattr(exc, "status", None))
        return {"state": UNAVAILABLE, "cik": cik, "reason": "SEC could not be read"}
    try:
        return _answer_from_doc(doc, cik)
    except Exception as exc:  # noqa: BLE001
        _log.warning("[edgar-statements] %s parse failed (%s)", sym, type(exc).__name__)
        return {"state": UNAVAILABLE, "cik": cik, "reason": "company facts could not be read"}


# ── held answers + the one worker ────────────────────────────────────────────

_lock = threading.Lock()
_held: dict[str, tuple[float, float, dict]] = {}      # sym -> (fresh until, servable until, answer)
_inflight: dict[str, threading.Event] = {}
_POOL = ThreadPoolExecutor(max_workers=1, thread_name_prefix="edgar-stmts")


def _ttl(answer: dict) -> float:
    return {OK: OK_TTL_S, NONE: NONE_TTL_S}.get(answer.get("state"), UNAVAILABLE_TTL_S)


def _remember(sym: str, answer: dict) -> None:
    now = time.time()
    with _lock:
        prev = _held.get(sym)
        if answer.get("state") == UNAVAILABLE and prev and prev[2].get("state") == OK and prev[1] > now:
            # a failed refresh never replaces the last good statements
            _held[sym] = (now + UNAVAILABLE_TTL_S, prev[1], prev[2])
        else:
            servable = now + (STALE_SERVE_S if answer.get("state") == OK else _ttl(answer))
            _held[sym] = (now + _ttl(answer), servable, answer)
        while len(_held) > KEEP:
            _held.pop(min(_held, key=lambda k: _held[k][0]), None)


def _run(sym: str, done: threading.Event) -> None:
    try:
        _remember(sym, read_company(sym))
    except Exception as exc:  # noqa: BLE001 -- never leave a read "pending" for ever
        _log.warning("[edgar-statements] %s read failed (%s)", sym, type(exc).__name__)
        _remember(sym, {"state": UNAVAILABLE, "reason": "read failed"})
    finally:
        with _lock:
            _inflight.pop(sym, None)
        done.set()


def _schedule(sym: str) -> Optional[threading.Event]:
    with _lock:
        ev = _inflight.get(sym)
        if ev is not None:
            return ev
        if len(_inflight) >= MAX_QUEUED:
            return None
        ev = _inflight[sym] = threading.Event()
    _POOL.submit(_run, sym, ev)
    return ev


def _clean(ticker: Any) -> str:
    return str(ticker or "").strip().upper()


def snapshot(ticker: Any, *, wait_s: float = 0.0) -> dict:
    """What this module holds for one company. NEVER reads SEC on the caller's
    thread: a miss (or an expired answer) queues one background read; the caller
    may wait up to `wait_s` for it. A stale ok answer is served marked `stale`
    while it refreshes."""
    sym = _clean(ticker)
    if not sym:
        return {"state": NONE, "reason": "no symbol"}
    now = time.time()
    with _lock:
        hit = _held.get(sym)
    if hit is not None and hit[0] > now:
        return hit[2]
    stale = hit[2] if hit is not None and hit[1] > now and hit[2].get("state") == OK else None
    ev = _schedule(sym)
    if stale is not None:
        return {**stale, "stale": True}
    if ev is not None and wait_s > 0:
        ev.wait(wait_s)
        with _lock:
            hit = _held.get(sym)
        if hit is not None and hit[0] > time.time():
            return hit[2]
    return {"state": PENDING}


def reset_for_tests() -> None:
    with _lock:
        _held.clear()
        _inflight.clear()

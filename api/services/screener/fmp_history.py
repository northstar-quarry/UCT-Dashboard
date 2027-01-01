"""fmp_history — FMP's quarterly statements as the PRE-SEC point-in-time source of the screener history backfill.

    python -m api.services.screener.fmp_history fetch [--tickers A,B] [--force] [--pause 0.12]

WHY (owner 12-03): the SEC filings store (fundamentals_pit) has nothing before mid-2010 (XBRL phase-in), ~13% of
tickers in mid-2011 and 60-70% from 2012, so every fundamentals column of a 2006-2011 archived session was empty.
FMP's statements go back decades and carry a filing timestamp.

MEASURED (feasibility probe 12-03, read-only, rates only):
  • 116 of 150 tickers of the 2008-06-16 universe have >= 8 quarters ending before 2010-06-30, all with
    `filingDate` / `acceptedDate`; ~16% of rows carry a PLACEHOLDER date (filed "on" the period end), every year.
    Real filing lag after the period end: p10 29 d, p50 39 d, p90 73 d.
  • vs the SEC store in 2012-2014 (83 tickers x 4 dates, same in_force timing), share within 2% / 10%:
    assets 99/100, cash 97/97, equity 96/99, net income TTM 91/96, revenue TTM 90/96, shares (weighted basic vs
    the cover count) 80/93, EPS TTM (sum of 4 quarters) 73/86.
  • FMP per-share values and share counts are ALREADY on today's split basis (FMP/SEC ~1.0 for NVDA, AAPL, TSLA
    across their later splits; no split-sized jump 2008 -> 2012). So these series are on the store's basis and
    asof_backfill.as_traded converts them exactly like the SEC ones.

WHAT:
  fetch()   one trimmed JSON per ticker under DATA_DIR/fmp_hist/ (3 quarterly statements + dividends), resumable,
            throttled, a receipt. Reads go through the adapter (fmp_client typed functions; it owns the key).
  series()  the SEC store's series shape `[t_eff, value | None, 'YYYY-MM-DD' period end, method]`, ascending by
            t_eff, for each store series FMP can honestly supply, with the fundamentals_pit METRICS formulas.
  for_ticker() the checked series for one ticker (CIK check, seam check), and splice() the merge rule.

⛔ TIMING. t_eff is the filing's `acceptedDate` (US/Eastern, the store's clock). A row whose filing date is within
PLACEHOLDER_LAG_DAYS of its period end is a placeholder, not a filing: it is known at period end + 75 days
(+90 for a fiscal year-end quarter) -- the measured p90 lag, so the row is not shown before it was public.

⛔ SEC STAYS AUTHORITATIVE. Per series, FMP points are used only STRICTLY BEFORE the store's first point of that
series (a GAP point counts: the store said "unknown" there on purpose). A series the store does not have for a
ticker (or a ticker it does not know) takes FMP for EVERY year (owner 12-04: the 12-03 fidelity check found 791 of
3,535 stocks with no SEC fundamentals at all and gross margin for 970 vs live 3,169 -- small US filers, ADRs and
foreign filers whose 20-F/40-F carry no quarterly XBRL). Same timing rules; the restatement caveat below applies.

⛔ A QUARTER THE STORE HAS NO NUMBER FOR, AFTER ITS FIRST ONE (`between`, 2026-12-31): FMP's where the two agree around it. "Unknown on
purpose" was unknown to a member too: of the companies of a billion dollars and more about one in ten had no earnings on any past day,
Alphabet from 2016 to 2018, Bank of America, Wells Fargo and Tesla in some years, and 320 of 2,461 on 2026-12-03, where the store ends
early for Citigroup and most utilities. MEASURED over 5,220 companies on the quarters both know, each taken out in turn: where the
quarters around it agree FMP's number is within 10% of the store's in 98 to 99% (EPS 96%, its growth 91%); of all it is 83 to 98%.

⚠️ RESTATEMENTS. FMP shows each period as LATEST restated, not as first reported: a pre-2010 value can carry a
later restatement (look-ahead). The seam check bounds it per series (FMP vs the store's first value for the same
period, > SEAM_MAX_OFF off -> that series is dropped for that ticker); a restatement only before the seam is not
detectable and is the documented residual.
"""
from __future__ import annotations

import argparse
import datetime
import json
import logging
import os
import time
from typing import Optional
from zoneinfo import ZoneInfo

log = logging.getLogger(__name__)

ET = ZoneInfo("America/New_York")
DOC_VERSION = 1
STATEMENT_LIMIT = 120             # quarters back from today: reaches ~2000, enough for 5-year growth from 2006
DIVIDEND_LIMIT = 200
PLACEHOLDER_LAG_DAYS = 5          # a filing date this close to the period end is FMP's placeholder, not a filing
PLACEHOLDER_KNOWN_DAYS = 75       # ... known this long after a quarter end (measured p90 filing lag 73 d)
PLACEHOLDER_KNOWN_DAYS_FY = 90    # ... or a fiscal year-end quarter's (the 10-K is due later)
DATE_ONLY_HOUR_ET = 20            # a filing with no time of day is known after that day's close
QUARTER_GAP_DAYS = (75, 125)      # fundamentals_pit.quarters.QUARTER_DAYS: consecutive quarter ends
HALF_GAP_DAYS = (170, 195)        # ... or half-years: BHP, Unilever, Diageo and most of London file twice a year
HALVES = 4                        # this many half-years in a row, or a quarterly filer's missing quarters pass for them
YEAR_BACK_DAYS = (358, 372)       # metrics.prior_quarter_end / avg_level: the quarter one fiscal year back
SEAM_MAX_OFF = 0.10               # FMP vs the store's first value for the same period: further off -> drop series
NEAR = 4                          # a quarter is filled where the nearest four both know agree (SEAM_MAX_OFF), all but one
SAME_END_DAYS = 10                # the same quarter: two sources end it some days apart (a 52-week year)
LATE_S = 45 * 86400               # the store's number for a quarter comes this long after FMP's at most, else FMP's until then
A_PART = 2.0                      # FMP's sales of a quarter this much over the store's (three times them): the store has a part of them
MOSTLY_PARTS = 0.2                # ... in this many of the quarters both know: FMP's alone
SAME_ASSETS = 0.02                # total assets this near are of one company, whatever number it files under
GOES_OVER = 2.0                   # ... and within this factor from one registration number's last quarter to the next one's first
HOLE_DAYS = 200                   # with no more than this between them (a half-year's filer has 184)
FRACTION_FLOOR = 5.0              # a growth / margin / return (in PERCENT) is compared relative to max(|sec|, this)
#: The store holds growths, margins and returns in PERCENT (45.0 = 45%; measured 12-04: store/FMP = 100.0 on every
#: fraction series over 369 tickers). The formulas below give fractions, so series() scales them by this.
PERCENT = 100.0
PER_SHARE_SLIP = 10.0             # a quarter's EPS this many times its profit over its shares is a slip (Bloom Energy's $380 for $0.38)
SEC_ERA_START = datetime.datetime(2012, 1, 1, tzinfo=ET)   # the old FMP-only stop (kept for callers passing a cutoff)
METHOD = "fmp"
GAP = "gap"
#: Not a series of the store: FMP's own numbers of shares over ALL years, beside the store's, for the days a company's filings say
#: nothing of (asof_backfill._others). ⛔ Never spliced into `shares_outstanding`, where the SEC's stay the only ones once they begin.
BESIDE = "shares_beside"
#: ... and its list of dividends by ex-date, [[YYYYMMDD, dollars on today's shares], ...] (`asof_dividends`).
PAID = "dividends_listed"

#: trimmed fields per statement (period identity + the primitives below)
COMMON = ("date", "period", "fiscalYear", "filingDate", "acceptedDate", "cik")
FIELDS = {
    "income": ("revenue", "grossProfit", "operatingIncome", "netIncome", "epsDiluted", "weightedAverageShsOut"),
    "balance": ("totalStockholdersEquity", "totalAssets", "cashAndCashEquivalents"),
    "cash": ("operatingCashFlow", "capitalExpenditure"),
}
DIV_FIELDS = ("date", "adjDividend", "declarationDate")

#: store series -> how FMP builds it (kind, primitive[s])
SERIES = {
    "revenue_ttm": ("ttm", "revenue"),
    "net_income_ttm": ("ttm", "net_income"),
    "eps_diluted_ttm": ("ttm", "eps_diluted"),
    "operating_cash_flow_ttm": ("ttm", "operating_cash_flow"),
    "fcf_ttm": ("ttm", "fcf"),
    "dividends_per_share_ttm": ("ttm", "dividends_per_share"),
    "revenue_growth_yoy_q": ("q_growth", "revenue"),
    "eps_growth_yoy_q": ("q_growth", "eps_diluted"),
    "gross_margin_ttm": ("ttm_ratio", ("gross_profit", "revenue")),
    "operating_margin_ttm": ("ttm_ratio", ("operating_income", "revenue")),
    "net_margin_ttm": ("ttm_ratio", ("net_income", "revenue")),
    "roe_ttm": ("ttm_over_avg", ("net_income", "equity")),
    "roa_ttm": ("ttm_over_avg", ("net_income", "assets")),
    "equity": ("instant", "equity"),
    "assets": ("instant", "assets"),
    "cash": ("instant", "cash"),
    "shares_outstanding": ("instant", "shares"),
}
#: series whose values are fractions near zero (compared against an absolute floor at the seam)
FRACTION_SERIES = {"revenue_growth_yoy_q", "eps_growth_yoy_q", "gross_margin_ttm", "operating_margin_ttm",
                   "net_margin_ttm", "roe_ttm", "roa_ttm"}
#: what the store works out from its sales
OF_SALES = ("revenue_ttm", "net_margin_ttm", "revenue_growth_yoy_q", "gross_margin_ttm", "operating_margin_ttm")
#: the anchor primitive whose newest period a series describes (metrics.METRICS' second element)
ANCHOR = {"revenue_ttm": "revenue", "net_income_ttm": "net_income", "eps_diluted_ttm": "eps_diluted",
          "operating_cash_flow_ttm": "operating_cash_flow", "fcf_ttm": "fcf",
          "dividends_per_share_ttm": "dividends_per_share", "revenue_growth_yoy_q": "revenue",
          "eps_growth_yoy_q": "eps_diluted", "gross_margin_ttm": "revenue", "operating_margin_ttm": "revenue",
          "net_margin_ttm": "revenue", "roe_ttm": "net_income", "roa_ttm": "net_income", "equity": "equity",
          "assets": "assets", "cash": "cash", "shares_outstanding": "shares"}


# ── where ──────────────────────────────────────────────────────────────────────

def root() -> str:
    return os.path.join(os.environ.get("DATA_DIR") or "/data", "fmp_hist")


def enabled() -> bool:
    """Kill switch: SCREENER_HISTORY_FMP=0 turns the FMP fill off (the backfill then reads the SEC store only)."""
    return os.environ.get("SCREENER_HISTORY_FMP", "1").strip() not in ("0", "false", "off", "")


def active_root() -> Optional[str]:
    """The cache directory when the fill is on AND the cache exists, else None (the backfill behaves as before)."""
    if not enabled():
        return None
    r = root()
    return r if os.path.isdir(r) else None


def path_for(base: str, ticker: str) -> str:
    safe = str(ticker).upper().replace("/", "_").replace("\\", "_")
    return os.path.join(base, f"{safe}.json")


def load(base: str, ticker: str) -> Optional[dict]:
    try:
        with open(path_for(base, ticker), encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, ValueError):
        return None
    return doc if isinstance(doc, dict) and doc.get("v") == DOC_VERSION else None


# ── fetch (worker, by hand) ───────────────────────────────────────────────────

def _trim(rows, fields) -> list:
    out = []
    for r in rows if isinstance(rows, list) else ():
        if isinstance(r, dict) and r.get("date"):
            out.append({k: r.get(k) for k in fields if r.get(k) is not None})
    return out


def _adapter_getters() -> dict:
    from api.services import fmp_client as fc
    return {
        "income": lambda t: fc.body_or_none(fc.get_income_statement, t, period="quarter", limit=STATEMENT_LIMIT, timeout=30),
        "balance": lambda t: fc.body_or_none(fc.get_balance_sheet_statement, t, period="quarter", limit=STATEMENT_LIMIT, timeout=30),
        "cash": lambda t: fc.body_or_none(fc.get_cash_flow_statement, t, period="quarter", limit=STATEMENT_LIMIT, timeout=30),
        "dividends": lambda t: fc.body_or_none(fc.get_dividends, t, limit=DIVIDEND_LIMIT, timeout=30),
    }


def fetch_one(ticker: str, getters: dict, *, pause_s: float = 0.0, retries: int = 2, sleep=time.sleep) -> tuple:
    """(doc | None, calls). None when any read failed (the ticker is fetched again next run); FMP answering
    "nothing" ([]) is an answer and is stored."""
    doc = {"v": DOC_VERSION, "symbol": ticker.upper(),
           "fetched_at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")}
    calls = 0
    for part in ("income", "balance", "cash", "dividends"):
        body = None
        for attempt in range(retries + 1):
            calls += 1
            body = getters[part](ticker)
            if pause_s:
                sleep(pause_s)
            if body is not None:
                break
            sleep(min(30.0, 2.0 * (attempt + 1)))       # a 429 / budget denial / 5xx: back off, try again
        if body is None:
            return None, calls
        doc[part] = _trim(body, DIV_FIELDS if part == "dividends" else COMMON + FIELDS[part])
    return doc, calls


def _write_atomic(path: str, doc: dict) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    os.replace(tmp, path)


def fetch(tickers, base: Optional[str] = None, *, force: bool = False, pause_s: float = 0.12,
          getters: Optional[dict] = None, sleep=time.sleep) -> dict:
    """Fetch every ticker not yet cached (all with `force`). Resumable: a stored file is a finished ticker.
    Logs and returns COUNTS only."""
    base = base or root()
    os.makedirs(base, exist_ok=True)
    getters = getters or _adapter_getters()
    started = time.time()
    rc = {"requested": 0, "skipped_cached": 0, "fetched": 0, "empty": 0, "failed": 0, "calls": 0}
    for i, t in enumerate(sorted({str(x).upper() for x in tickers if x})):
        rc["requested"] += 1
        p = path_for(base, t)
        if not force and os.path.exists(p):
            rc["skipped_cached"] += 1
            continue
        doc, calls = fetch_one(t, getters, pause_s=pause_s, sleep=sleep)
        rc["calls"] += calls
        if doc is None:
            rc["failed"] += 1
            continue
        if not doc.get("income"):
            rc["empty"] += 1
        _write_atomic(p, doc)
        rc["fetched"] += 1
        if (i + 1) % 200 == 0:
            log.info("[fmp-history] %d tickers seen, %d fetched, %d failed, %d calls", i + 1, rc["fetched"],
                     rc["failed"], rc["calls"])
    rc["seconds"] = round(time.time() - started, 1)
    rc["finished_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    try:
        _write_atomic(os.path.join(base, "_receipt.json"), rc)
    except OSError:
        log.warning("[fmp-history] receipt not written", exc_info=True)
    return rc


# ── the series (pure) ─────────────────────────────────────────────────────────

def _day(s) -> Optional[datetime.date]:
    try:
        return datetime.date.fromisoformat(str(s)[:10])
    except (TypeError, ValueError):
        return None


def _num(v) -> Optional[float]:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    v = float(v)
    return v if v == v and v not in (float("inf"), float("-inf")) else None


def _at(d: datetime.date, hour: int = DATE_ONLY_HOUR_ET) -> float:
    return datetime.datetime(d.year, d.month, d.day, hour, 0, tzinfo=ET).timestamp()


def _fy_end(row: dict) -> bool:
    return str(row.get("period") or "").upper() in ("Q4", "FY")


def known_at(row: dict) -> Optional[float]:
    """Unix seconds at which a statement row became public (see the module's TIMING note)."""
    end = _day(row.get("date"))
    if end is None:
        return None
    raw = row.get("acceptedDate") or row.get("filingDate")
    filed = _day(raw)
    if filed is None or (filed - end).days <= PLACEHOLDER_LAG_DAYS:
        lag = PLACEHOLDER_KNOWN_DAYS_FY if _fy_end(row) else PLACEHOLDER_KNOWN_DAYS
        return _at(end + datetime.timedelta(days=lag))
    text = str(raw)
    if len(text) > 10:
        try:
            t = datetime.datetime.fromisoformat(text.replace("T", " ")[:19])
        except ValueError:
            t = None
        if t is not None and (t.hour, t.minute, t.second) != (0, 0, 0):
            return t.replace(tzinfo=ET).timestamp()
    return _at(filed)


def primitives(doc: dict) -> dict:
    """{primitive: {period_end(date): (value, known_ts)}} from a cached doc."""
    out: dict = {}

    def put(prim, end, v, ts):
        if v is not None and ts is not None:
            out.setdefault(prim, {})[end] = (v, ts)

    inc_known = {}
    for r in doc.get("income") or ():
        end, ts = _day(r.get("date")), known_at(r)
        if end is None or ts is None:
            continue
        inc_known[end] = ts
        put("revenue", end, _num(r.get("revenue")), ts)
        put("gross_profit", end, _num(r.get("grossProfit")), ts)
        put("operating_income", end, _num(r.get("operatingIncome")), ts)
        profit, eps, sh = (_num(r.get(c)) for c in ("netIncome", "epsDiluted", "weightedAverageShsOut"))
        put("net_income", end, profit, ts)
        put("eps_diluted", end, None if eps and profit and sh and abs(eps) * sh > PER_SHARE_SLIP * abs(profit) and abs(eps) > 1.0 else eps, ts)
        put("shares", end, sh if sh and sh > 0 else None, ts)
    for r in doc.get("balance") or ():
        end, ts = _day(r.get("date")), known_at(r)
        if end is None or ts is None:
            continue
        put("equity", end, _num(r.get("totalStockholdersEquity")), ts)
        put("assets", end, _num(r.get("totalAssets")), ts)
        put("cash", end, _num(r.get("cashAndCashEquivalents")), ts)
    for r in doc.get("cash") or ():
        end, ts = _day(r.get("date")), known_at(r)
        if end is None or ts is None:
            continue
        ocf, capex = _num(r.get("operatingCashFlow")), _num(r.get("capitalExpenditure"))
        put("operating_cash_flow", end, ocf, ts)
        # FCF = operating cash flow - capex (metrics' definition); FMP signs capex negative
        put("fcf", end, (ocf - abs(capex)) if ocf is not None and capex is not None else None, ts)
    # dividends per share per fiscal quarter: ex-dates in (previous quarter end, quarter end], known when that
    # quarter's statements are (a payer only: a company with no dividend rows gets no series)
    divs = [(d, v) for d, v in ((_day(x.get("date")), _num(x.get("adjDividend"))) for x in doc.get("dividends") or ())
            if d is not None and v is not None]
    if divs:
        ends = sorted(inc_known)
        for prev, end in zip(ends, ends[1:]):
            if QUARTER_GAP_DAYS[0] <= (end - prev).days <= QUARTER_GAP_DAYS[1]:
                put("dividends_per_share", end, sum(v for d, v in divs if prev < d <= end), inc_known[end])
    return out


def _window(qmap: dict, end: datetime.date, n: int = 4) -> Optional[list]:
    """The period ends that make up the twelve months to `end`: four quarters, or two half-years of a company that files twice a year."""
    ends = sorted(e for e in qmap if e <= end)
    if not ends or ends[-1] != end:
        return None
    apart = lambda w, span: all(span[0] <= (b - a).days <= span[1] for a, b in zip(w, w[1:]))
    if len(ends) >= n and apart(ends[-n:], QUARTER_GAP_DAYS):
        return ends[-n:]
    if len(ends) >= HALVES and apart(ends[-HALVES:], HALF_GAP_DAYS):
        return ends[-n // 2:]
    return None


def _ttm(prims: dict, prim: str, end) -> Optional[tuple]:
    q = prims.get(prim) or {}
    w = _window(q, end)
    if w is None:
        return None
    return sum(q[e][0] for e in w), max(q[e][1] for e in w)


def _year_back(qmap: dict, end) -> Optional[datetime.date]:
    for e in sorted(qmap, reverse=True):
        if YEAR_BACK_DAYS[0] <= (end - e).days <= YEAR_BACK_DAYS[1]:
            return e
    return None


def _value(prims: dict, series: str, end) -> Optional[tuple]:
    """(value, known_ts) of a store series for the period ending `end`, or None when not derivable."""
    kind, arg = SERIES[series]
    if kind == "ttm":
        return _ttm(prims, arg, end)
    if kind == "instant":
        return (prims.get(arg) or {}).get(end)
    if kind == "q_growth":
        q = prims.get(arg) or {}
        cur = q.get(end)
        p = _year_back(q, end)
        if cur is None or p is None or q[p][0] <= 0:
            return None
        return cur[0] / q[p][0] - 1.0, max(cur[1], q[p][1])
    if kind == "ttm_ratio":
        num, den = _ttm(prims, arg[0], end), _ttm(prims, arg[1], end)
        if num is None or den is None or den[0] == 0:
            return None
        return num[0] / den[0], max(num[1], den[1])
    if kind == "ttm_over_avg":
        num = _ttm(prims, arg[0], end)
        lv = prims.get(arg[1]) or {}
        cur = lv.get(end)
        p = _year_back(lv, end)
        if num is None or cur is None or p is None:
            return None
        avg = (cur[0] + lv[p][0]) / 2.0
        if avg == 0:
            return None
        return num[0] / avg, max(num[1], cur[1], lv[p][1])
    return None


def _same(a: float, b: float) -> bool:
    return a == b or abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))


def series(doc: dict, want=None) -> dict:
    """{store series: points} in the store's shape, ascending by t_eff. Like series.build_series: one point when
    a period becomes derivable (at the latest of its inputs' public instants), never a step back to an older
    period, and a GAP point (value None) when the anchor's newest period is public but not derivable."""
    prims = primitives(doc or {})
    out = {}
    for s in SERIES:
        if want is not None and s not in want:
            continue
        anchor = prims.get(ANCHOR[s]) or {}
        events = []
        for end, (_v, a_ts) in anchor.items():
            val = _value(prims, s, end)
            if val is not None and s in FRACTION_SERIES:
                val = (val[0] * PERCENT, val[1])                # the store's unit: percent
            if val is None:
                events.append((a_ts, end, None))
            else:
                events.append((max(a_ts, val[1]), end, val[0]))
        events.sort(key=lambda e: (e[0], e[1]))
        pts: list = []
        for ts, end, v in events:
            last_end = _day(pts[-1][2]) if pts else None
            if last_end is not None and end < last_end:
                continue                                        # never step back to an older period
            if v is None:
                if pts and end > last_end and not (pts[-1][3] == GAP and last_end == end):
                    pts.append([ts, None, end.isoformat(), GAP])
                continue
            if pts and last_end == end and pts[-1][1] is not None and _same(pts[-1][1], v):
                continue
            pts.append([ts, v, end.isoformat(), METHOD])
        if any(p[1] is not None for p in pts):
            out[s] = pts
    return out


# ── checks + the merge rule ───────────────────────────────────────────────────

def doc_cik(doc: dict) -> Optional[int]:
    """The single CIK every statement row names, or None (none named, or more than one: a reused ticker)."""
    ciks = set()
    for part in ("income", "balance", "cash"):
        for r in doc.get(part) or ():
            c = r.get("cik")
            if c in (None, ""):
                continue
            try:
                ciks.add(int(str(c)))
            except ValueError:
                return None
    return ciks.pop() if len(ciks) == 1 else None


def _number(cik) -> Optional[int]:
    """A registration number, None where a row names none ("", None or "0000000000")."""
    try:
        return int(str(cik)) or None
    except (TypeError, ValueError):
        return None


def of_the_company(doc: dict, sec_cik, sec_metrics: Optional[dict] = None) -> Optional[dict]:
    """`doc` as far as it is of the company the store knows the ticker by, or None. A row that names no registration number says nothing.

    One number, the store's or one it does not know: the whole of it. Several: back from the newest, as long as the balance sheet goes
    over from one number to the next (GOES_OVER, HOLE_DAYS). Not the store's number: only where the total assets of the quarters both
    have are the same. No number at all: a company the store knows, by the ticker it was asked for (ASML).

    ⚰️ 2026-12-31: Exxon Mobil files under a new number since June 2026. Two numbers in one file were taken for two companies, and it
    stood on every past day back to 2006 without earnings, sales, margins or growth. So did AngloGold, Bancolombia and Viper."""
    own, rows = _number(sec_cik), {}
    for part in ("income", "balance", "cash"):
        for r in doc.get(part) or ():
            end = _day(r.get("date"))
            if end is not None:
                was = rows.setdefault(end, [None, None])
                was[0], was[1] = was[0] or _number(r.get("cik")), was[1] or (_num(r.get("totalAssets")) if part == "balance" else None)
    numbers = {c for c, _a in rows.values() if c}
    if len(numbers) == 1 and own in (None, *numbers):
        return doc
    if own is None or not rows:
        return None                                                       # several, or none, and nothing says which
    if own not in numbers:
        store = {_day(p[2]): float(p[1]) for p in (sec_metrics or {}).get("assets") or () if p[1]}
        both = [abs(a / store[end] - 1.0) <= SAME_ASSETS for end, (_c, a) in rows.items() if a and store.get(end)]
        if both and (len(both) < 2 or not all(both)) or numbers and not both:
            return None
    since, ends = None, sorted(rows, reverse=True)
    for new, old in zip(ends, ends[1:]):
        if not rows[old][0]:
            rows[old][0] = rows[new][0]
        if rows[old][0] == rows[new][0] or not rows[new][0]:
            continue
        a, b = next((rows[e][1] for e in ends if e <= old and rows[e][1]), None), next((rows[e][1] for e in reversed(ends) if e >= new and rows[e][1]), None)
        if (new - old).days > HOLE_DAYS or not a or not b or not 1 / GOES_OVER < b / a < GOES_OVER:
            since = new
            break
    if since is None:
        return doc
    return {**doc, **{part: [r for r in doc.get(part) or () if (_day(r.get("date")) or since) >= since] for part in ("income", "balance", "cash")}}


def _off(fmp_v: float, sec_v: float, fraction: bool) -> float:
    den = max(abs(sec_v), FRACTION_FLOOR) if fraction else abs(sec_v)
    if den == 0:
        return 0.0 if fmp_v == 0 else float("inf")
    return abs(fmp_v - sec_v) / den


def seam_ok(series_id: str, fmp_pts: list, sec_pts: list) -> bool:
    """False when FMP's value for the period of the store's FIRST value is more than SEAM_MAX_OFF off it (a
    restatement, a different definition or a different company). No comparable period: nothing to refuse."""
    first = next((p for p in sec_pts or () if p[1] is not None), None)
    if first is None:
        return True
    same = [p for p in fmp_pts if p[2] == str(first[2])[:10] and p[1] is not None]
    if not same:
        return True
    return _off(float(same[-1][1]), float(first[1]), series_id in FRACTION_SERIES) <= SEAM_MAX_OFF


def payments(doc: dict) -> list:
    """The dividends of a cached doc, as PAID has them."""
    said = ((_day(x.get("date")), _num(x.get("adjDividend"))) for x in doc.get("dividends") or ())
    return sorted([day.year * 10000 + day.month * 100 + day.day, v] for day, v in said if day is not None and v)


def for_ticker(doc: Optional[dict], sec_metrics: dict, sec_cik, want=None, receipt: Optional[dict] = None) -> dict:
    """The FMP series one ticker may use (before splicing): {} when there is no doc or it is not of the company the
    store knows the ticker by (`of_the_company`); a series whose seam check fails is dropped."""
    def note(k):
        if receipt is not None:
            receipt[k] = receipt.get(k, 0) + 1
    if not doc:
        return {}
    c = doc_cik(doc)
    if c is None or sec_cik not in (None, "") and _number(sec_cik) != c:
        doc = of_the_company(doc, sec_cik, sec_metrics)
        if doc is None:
            note("cik_unknown" if c is None else "cik_mismatch")
            return {}
        want = set(SERIES if want is None else want) - {"shares_outstanding"}      # its size stands by the covers of its reports
    out = {}
    for s, pts in series(doc, want).items():
        if not seam_ok(s, pts, (sec_metrics or {}).get(s)):
            note("seam_dropped")
            continue
        out[s] = pts
    return out


def whole_sales(sec_metrics: dict, doc: dict) -> dict:
    """The store's series without sales that are only a part of the company's, for FMP's to take their place.

    A part: FMP's for the same quarter are A_PART over them, and half of such quarters or more have the same profit in both (in
    another currency, or of another company, none has). In MOSTLY_PARTS of the quarters: none of the store's sales stay, nor the
    margins and the growth it made of them. In fewer: those quarters go, and `between` fills them.

    ⚰️ 2027-01-01: since 2018 a bank's filing names the fees it earns from contracts, and the store took those for its sales:
    with some landlords and lenders 255 companies. Regions stood at 148 times sales with a net margin of 2,003% in June 2020, Huntington at 21 times in June 2026, Peoples
    Bancorp at an operating margin of 26,542% in 2019."""
    theirs = series(doc, {"revenue_ttm", "net_income_ttm"}) if (sec_metrics or {}).get("revenue_ttm") else {}
    sales, profit = (dict(_pairs(s, sec_metrics.get(s) or (), [p for p in theirs.get(s) or () if p[1] and (p[1] > 0 or s != "revenue_ttm")]))
                     for s in ("revenue_ttm", "net_income_ttm"))
    parts = [end for end, off in sales.items() if A_PART < off < float("inf")]                # none at all: a company without sales
    same = [profit[end] <= SEAM_MAX_OFF for end in parts if end in profit]
    if not same or 2 * sum(same) < len(same):
        return sec_metrics
    if len(parts) >= MOSTLY_PARTS * len(sales):
        return {s: pts for s, pts in sec_metrics.items() if s not in OF_SALES}
    stays = lambda p: not any(abs((_day(p[2]) - end).days) <= SAME_END_DAYS for end in parts)
    return {**sec_metrics, **{s: [p for p in sec_metrics[s] if stays(p)] for s in OF_SALES if s in sec_metrics}}


def splice(sec_metrics: dict, fmp_series: dict, cutoff: Optional[float] = None) -> dict:
    """Per series: FMP points STRICTLY BEFORE the store's first point of that series, then the store's points
    unchanged. A series the store lacks takes every FMP point (before `cutoff` when one is given). The store's
    dict is not mutated."""
    out = dict(sec_metrics or {})
    for s, pts in (fmp_series or {}).items():
        sec = out.get(s) or []
        bound = float(sec[0][0]) if sec else (float("inf") if cutoff is None else cutoff)
        pre = [p for p in pts if float(p[0]) < bound]
        if pre and any(p[1] is not None for p in pre):
            out[s] = pre + list(sec)
    return out


def _pairs(series_id: str, sec_pts: list, fmp_pts: list) -> list:
    """[(period end, how far apart the two are)] of the quarters both have a number for."""
    store: dict = {}
    for p in sec_pts:
        if p[1] is not None:
            store.setdefault(_day(p[2]), []).append(float(p[1]))
    out = []
    for p in fmp_pts:
        end = _day(p[2])
        same = min(store, key=lambda e: abs((e - end).days), default=None) if p[1] is not None else None
        if same is not None and abs((same - end).days) <= SAME_END_DAYS:
            out.append((end, min(_off(float(p[1]), v, series_id in FRACTION_SERIES) for v in store[same])))
    return out


def _agree(pairs: list, end) -> bool:
    """Whether the two sources say the same around a quarter: of the NEAR nearest both know all but one, and two at least."""
    near = sorted((q for q in pairs if q[0] != end), key=lambda q: abs((q[0] - end).days))[:NEAR]
    return sum(off <= SEAM_MAX_OFF for _e, off in near) >= max(2, len(near) - 1)


def between(series_id: str, sec_pts: list, fmp_pts: list) -> list:
    """The store's points and, for the quarters it has no number for after its first point, FMP's where the two agree around them.
    The store's own number for a quarter stands, FMP's until then where it is late (LATE_S); never a step back to an older period."""
    if not sec_pts or not fmp_pts:
        return sec_pts
    known, first, pairs = {}, float(sec_pts[0][0]), _pairs(series_id, sec_pts, fmp_pts)
    for p in sec_pts:
        if p[1] is not None:
            known.setdefault(_day(p[2]), float(p[0]))
    add = []
    for p in fmp_pts:
        end = _day(p[2])
        if p[1] is None or float(p[0]) < first or not _agree(pairs, end):
            continue
        own = min((e for e in known if abs((e - end).days) <= SAME_END_DAYS), key=lambda e: abs((e - end).days), default=None)
        if own is None or known[own] > float(p[0]) + LATE_S:
            add.append(p)
    if not add:
        return sec_pts
    out: list = []
    for p in sorted([*sec_pts, *add], key=lambda p: (float(p[0]), p[1] is None)):
        ahead = (_day(out[-1][2]) - _day(p[2])).days if out else -HOLE_DAYS
        if ahead > SAME_END_DAYS or p[1] is None and out[-1:] and out[-1][1] is not None and abs(ahead) <= SAME_END_DAYS:
            continue                                                      # older than what is known, or "unknown" for a quarter that is
        out.append(p)
    return out


def merged(ticker: str, sec_metrics: dict, sec_cik, base: Optional[str], want=None,
           receipt: Optional[dict] = None) -> dict:
    """The series the backfill reads for one ticker: the store's, with FMP spliced in before it. `base` None (the
    fill off or no cache) or no cached doc: the store's series, untouched. With BESIDE in `want`, FMP's numbers of
    shares too, whatever the seam says (a filing that names each class of a company apart gives the store one of them)."""
    if not base:
        return sec_metrics
    doc = load(base, ticker)
    if doc is None:
        return sec_metrics
    whole = of_the_company(doc, sec_cik, sec_metrics) if sec_metrics else None
    if whole and (sales := whole_sales(sec_metrics, whole)) is not sec_metrics:
        sec_metrics = sales
        if receipt is not None:
            receipt["sales"] = receipt.get("sales", 0) + 1
    fmp = for_ticker(doc, sec_metrics, sec_cik, want, receipt)
    if want and PAID in want and (listed := payments(doc)):
        sec_metrics = {**(sec_metrics or {}), PAID: listed}
    if want and BESIDE in want:
        for pts in for_ticker(doc, {}, sec_cik, {"shares_outstanding"}).values():
            sec_metrics = {**(sec_metrics or {}), BESIDE: pts}
    out = splice(sec_metrics, fmp)
    if receipt is not None and fmp:
        receipt["spliced"] = receipt.get("spliced", 0) + 1
    for s, pts in series(whole, want).items() if whole else ():
        have = (sec_metrics or {}).get(s)
        if have and s != "shares_outstanding":                            # ⛔ its numbers of shares stay beside (BESIDE)
            filled = between(s, have, pts)
            if filled is not have:
                out = {**out, s: [*(out.get(s) or [])[: len(out.get(s) or []) - len(have)], *filled]}
                if receipt is not None:
                    receipt["between"] = receipt.get("between", 0) + 1
    return out


# ── CLI ───────────────────────────────────────────────────────────────────────

def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="fmp_history")
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch", help="cache FMP statements for the screener universe under DATA_DIR/fmp_hist")
    f.add_argument("--tickers", default="", help="comma-separated (default: the screener universe)")
    f.add_argument("--force", action="store_true")
    f.add_argument("--pause", type=float, default=0.12, help="seconds after every FMP call")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    # the shared response cache is for the app's repeat reads: 15k one-off history bodies would only churn it
    os.environ["FMP_RESPONSE_CACHE"] = "0"
    from api.services import fmp_client
    if not fmp_client.is_configured():
        print("FMP_API_KEY is not set in this shell (export it from the service env first)")
        return 2
    if a.tickers:
        tickers = [t.strip() for t in a.tickers.split(",") if t.strip()]
    else:
        from . import screener_universe
        tickers = sorted(set(screener_universe.symbols()))
    rc = fetch(tickers, force=a.force, pause_s=a.pause)
    print(json.dumps(rc))
    return 0 if rc["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

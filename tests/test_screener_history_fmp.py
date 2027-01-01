"""The screener history's pre-SEC fundamentals from FMP statements (api/services/screener/fmp_history.py).

Synthetic fixtures only: every number below is made up."""
from __future__ import annotations

import datetime
import json

import pytest

from api.services import group_stats_calc as G
from api.services.fundamentals_pit import asof
from api.services.screener import asof_backfill, fmp_history as F

CIK = "0000001234"
ENDS = ["2007-03-31", "2007-06-30", "2007-09-30", "2007-12-31",
        "2008-03-31", "2008-06-30", "2008-09-30", "2008-12-31",
        "2009-03-31", "2009-06-30", "2009-09-30", "2009-12-31"]


def _acc(end: str, lag: int = 40, hhmmss: str = "16:30:00") -> str:
    d = datetime.date.fromisoformat(end) + datetime.timedelta(days=lag)
    return f"{d.isoformat()} {hhmmss}"


def _doc(cik=CIK, placeholder_last=False, dividends=True):
    inc, bal, cf = [], [], []
    for i, end in enumerate(ENDS):
        q = "Q4" if end.endswith("12-31") else f"Q{(i % 4) + 1}"
        acc = _acc(end)
        if placeholder_last and i == len(ENDS) - 1:
            acc = f"{end} 00:00:00"
        common = {"date": end, "period": q, "fiscalYear": end[:4], "filingDate": acc[:10], "acceptedDate": acc,
                  "cik": cik}
        inc.append({**common, "revenue": 100.0 + 10 * i, "grossProfit": 40.0 + 4 * i, "operatingIncome": 20.0 + i,
                    "netIncome": 10.0 + i, "epsDiluted": 1.0 + 0.1 * i, "weightedAverageShsOut": 10.0})
        bal.append({**common, "totalStockholdersEquity": 200.0 + 10 * i, "totalAssets": 500.0 + 20 * i,
                    "cashAndCashEquivalents": 50.0})
        cf.append({**common, "operatingCashFlow": 15.0, "capitalExpenditure": -5.0})
    divs = [{"date": f"{y}-{m:02d}-15", "adjDividend": 0.25} for y in (2007, 2008, 2009) for m in (2, 5, 8, 11)]
    return {"v": F.DOC_VERSION, "symbol": "TEST", "income": inc, "balance": bal, "cash": cf,
            "dividends": divs if dividends else []}


def _at(series, day: str):
    d = datetime.date.fromisoformat(day)
    return G.in_force(series, asof.close_utc(d).timestamp(), d)


# ── formulas ────────────────────────────────────────────────────────────────

def test_f1_builder_formulas_match_the_store_metrics():
    s = F.series(_doc())
    day = "2009-06-01"            # Q1-09 (index 8) public since 2009-05-10
    assert _at(s["revenue_ttm"], day) == pytest.approx(sum(100 + 10 * i for i in range(5, 9)))
    assert _at(s["net_income_ttm"], day) == pytest.approx(sum(10 + i for i in range(5, 9)))
    assert _at(s["eps_diluted_ttm"], day) == pytest.approx(sum(1 + 0.1 * i for i in range(5, 9)))
    assert _at(s["revenue_growth_yoy_q"], day) == pytest.approx(100 * (180 / 140 - 1))
    assert _at(s["eps_growth_yoy_q"], day) == pytest.approx(100 * (1.8 / 1.4 - 1))
    rev = sum(100 + 10 * i for i in range(5, 9))
    assert _at(s["gross_margin_ttm"], day) == pytest.approx(100 * sum(40 + 4 * i for i in range(5, 9)) / rev)
    assert _at(s["operating_margin_ttm"], day) == pytest.approx(100 * sum(20 + i for i in range(5, 9)) / rev)
    assert _at(s["net_margin_ttm"], day) == pytest.approx(100 * sum(10 + i for i in range(5, 9)) / rev)
    ni = sum(10 + i for i in range(5, 9))
    assert _at(s["roe_ttm"], day) == pytest.approx(100 * ni / ((280 + 240) / 2))
    assert _at(s["roa_ttm"], day) == pytest.approx(100 * ni / ((660 + 580) / 2))
    assert _at(s["equity"], day) == pytest.approx(280)
    assert _at(s["assets"], day) == pytest.approx(660)
    assert _at(s["cash"], day) == pytest.approx(50)
    assert _at(s["shares_outstanding"], day) == pytest.approx(10)
    assert _at(s["operating_cash_flow_ttm"], day) == pytest.approx(60)
    assert _at(s["fcf_ttm"], day) == pytest.approx(40)            # OCF - |capex|, per quarter, then TTM
    assert _at(s["dividends_per_share_ttm"], day) == pytest.approx(1.0)


def test_f2_every_backfill_series_is_supplied():
    from api.services.screener import fund_trends
    want = set(asof_backfill.FUND_SERIES) | set(fund_trends.SERIES_NEEDED)
    assert want <= set(F.SERIES)
    assert set(F.series(_doc(), want)) == want


def test_f3_no_dividend_rows_no_dividend_series():
    assert "dividends_per_share_ttm" not in F.series(_doc(dividends=False))


def test_f4_points_are_store_shaped_and_ascending():
    for pts in F.series(_doc()).values():
        ts = [p[0] for p in pts]
        assert ts == sorted(ts)
        for p in pts:
            assert len(p) == 4 and isinstance(p[2], str) and p[3] in (F.METHOD, F.GAP)


# ── timing: no look-ahead ───────────────────────────────────────────────────

def test_t1_unknown_before_the_acceptance_instant():
    s = F.series(_doc())
    # the first TTM (period 2007-12-31) is accepted 2008-02-09 16:30 ET: after that day's close
    assert _at(s["revenue_ttm"], "2008-02-08") is None
    assert _at(s["revenue_ttm"], "2008-02-09") is None             # 16:30 ET is after the 16:00 close
    assert _at(s["revenue_ttm"], "2008-02-11") == pytest.approx(100 + 110 + 120 + 130)


def test_t2_a_placeholder_filing_date_waits_the_fiscal_year_lag():
    s = F.series(_doc(placeholder_last=True))
    # the 2009-12-31 row says it was filed on its period end: known only at +90 d (a Q4), 2010-03-31
    before = _at(s["revenue_ttm"], "2010-03-30")
    after = _at(s["revenue_ttm"], "2010-04-01")
    assert before == pytest.approx(sum(100 + 10 * i for i in range(7, 11)))     # still the Q3-09 TTM
    assert after == pytest.approx(sum(100 + 10 * i for i in range(8, 12)))


def test_t3_known_at_rules():
    row = {"date": "2008-03-31", "period": "Q1", "acceptedDate": "2008-03-31 00:00:00"}
    assert F.known_at(row) == F._at(datetime.date(2008, 6, 14))
    row = {"date": "2008-12-31", "period": "Q4", "filingDate": "2009-01-02"}
    assert F.known_at(row) == F._at(datetime.date(2009, 3, 31))
    row = {"date": "2008-03-31", "period": "Q1", "filingDate": "2008-05-01", "acceptedDate": "2008-05-01 00:00:00"}
    assert F.known_at(row) == F._at(datetime.date(2008, 5, 1))      # date only: after that day's close
    assert F.known_at({"date": "x"}) is None


def test_t4_a_period_that_cannot_be_derived_is_a_gap_not_the_old_value():
    d = _doc()
    d["balance"] = [r for r in d["balance"] if r["date"] != "2008-12-31"]   # no equity a year before 2009-12-31
    s = F.series(d)
    assert _at(s["roe_ttm"], "2010-01-04") is not None                       # the Q3-09 value
    assert _at(s["roe_ttm"], "2010-03-01") is None                           # 2009-12-31 filed, not derivable
    assert s["roe_ttm"][-1][1] is None and s["roe_ttm"][-1][3] == F.GAP


# ── CIK + seam checks ───────────────────────────────────────────────────────

def test_c1_cik_mismatch_drops_the_ticker():
    rc = {}
    assert F.for_ticker(_doc(), {}, 9999, receipt=rc) == {}
    assert rc == {"cik_mismatch": 1}
    assert F.for_ticker(_doc(), {}, 1234) != {}
    assert F.for_ticker(_doc(), {}, None) != {}                    # the store does not know it: FMP alone


def test_c2_no_single_cik_drops_the_ticker():
    d = _doc()
    d["income"][0]["cik"] = "0000005555"                            # a reused ticker: two companies
    rc = {}
    assert F.for_ticker(d, {}, None, receipt=rc) == {} and rc == {"cik_unknown": 1}
    d = _doc(cik=None)
    assert F.for_ticker(d, {}, None) == {}


def _changed(at: int, number="0000009999", assets=None, hole=0) -> dict:
    """The file of a company whose rows carry another registration number from the quarter `at` on."""
    d = _doc()
    for part in ("income", "balance", "cash"):
        for i, r in enumerate(d[part]):
            if i >= at:
                r["cik"] = number
                if hole:
                    r["date"] = (datetime.date.fromisoformat(r["date"]) + datetime.timedelta(days=hole)).isoformat()
            if part == "balance" and assets and i >= at:
                r["totalAssets"] *= assets
    return d


def test_c5_a_company_under_a_new_registration_number_is_one_company():
    """Exxon Mobil since June 2026: two numbers in one file, and nothing of it on any past day."""
    whole = [r["date"] for r in _doc()["income"]]
    ends = lambda doc: doc and [r["date"] for r in doc["income"]]
    for own in (1234, 9999, "0000009999"):
        assert ends(F.of_the_company(_changed(8), own)) == whole
    # a ticker used again: its balance sheet is another one, or it was nobody's for a while
    for other in (_changed(8, assets=2.5), _changed(8, assets=0.3), _changed(8, hole=150)):
        got = F.of_the_company(other, 9999)
        assert len(ends(got)) == 4 and ends(got) == [r["date"] for r in other["income"]][8:] and len(got["balance"]) == len(got["cash"]) == 4
    assert ends(F.of_the_company(_changed(8, assets=1.7), 9999)) == whole
    twice = _changed(8, assets=2.5)                                       # and before that one it was a third one's
    for r in twice["income"][:4] + twice["balance"][:4] + twice["cash"][:4]:
        r["cik"] = "0000008888"
    for r in twice["balance"][:4]:
        r["totalAssets"] *= 9
    assert ends(F.of_the_company(twice, 9999)) == whole[8:]
    assert F.of_the_company(_changed(8), None) is None                    # the store does not know the ticker: nothing says which
    assert F.for_ticker(_changed(8), {}, 9999).keys() == F.for_ticker(_doc(), {}, 1234).keys() - {"shares_outstanding"}      # its size stands by its covers


def test_c5_a_number_the_store_does_not_have_needs_the_same_balance_sheet():
    assets = lambda *ends, times=1.0: {"assets": [[1.0, (500.0 + 20 * ENDS.index(e)) * times, e, "x"] for e in ends]}
    ok = lambda metrics, doc=None: F.of_the_company(doc or _doc(), 777, metrics) is not None
    assert ok(assets("2009-03-31", "2009-06-30")) and ok(assets("2009-03-31", "2009-06-30", times=1.015))
    assert not ok(assets("2009-03-31", "2009-06-30", times=1.03)) and not ok(assets("2009-03-31")) and not ok({})
    # no number named at all (ASML): the store knows the ticker, and nothing speaks against it
    unnamed = _doc(cik=None)
    assert ok({}, unnamed) and ok(assets("2009-03-31", "2009-06-30"), unnamed) and not ok(assets("2009-03-31", "2009-06-30", times=3.0), unnamed)
    assert F.of_the_company(unnamed, None) is None


def test_c3_seam_mismatch_drops_that_series_only():
    fmp = F.series(_doc())
    p = next(x for x in fmp["revenue_ttm"] if x[2] == "2009-12-31")
    e = next(x for x in fmp["equity"] if x[2] == "2009-12-31")
    sec = {"revenue_ttm": [[p[0] + 10, p[1] * 1.3, "2009-12-31", "fy"]],      # 30% off: refused
           "equity": [[e[0] + 10, e[1] * 1.05, "2009-12-31", "inst"]]}       # 5% off: kept
    rc = {}
    out = F.for_ticker(_doc(), sec, 1234, receipt=rc)
    assert "revenue_ttm" not in out and "equity" in out and rc == {"seam_dropped": 1}


def test_c4_seam_on_a_fraction_uses_the_floor():
    assert F.seam_ok("net_margin_ttm", [[0, 1.2, "2010-03-31", "fmp"]], [[1, 1.0, "2010-03-31", "x"]])
    assert not F.seam_ok("net_margin_ttm", [[0, 20.0, "2010-03-31", "fmp"]], [[1, 10.0, "2010-03-31", "x"]])


def test_u1_fraction_series_come_out_in_the_stores_percent_unit():
    # 12-04: the SEC store holds growths / margins / returns in PERCENT; a fraction here was 100x too small
    s = F.series(_doc())
    for k in F.FRACTION_SERIES:
        v = next((p[1] for p in s.get(k, []) if p[1] is not None), None)
        if v is not None:
            assert abs(v) > 1.0, k                                   # every fixture value is >= 1% as percent
    assert _at(s["revenue_ttm"], "2009-06-01") == pytest.approx(sum(100 + 10 * i for i in range(5, 9)))  # levels unscaled
    assert F.seam_ok("equity", [[0, 5.0, "2010-03-31", "fmp"]], [[1, None, "2010-03-31", "gap"]])


# ── the splice ──────────────────────────────────────────────────────────────

def test_s1_fmp_only_strictly_before_the_first_sec_point():
    fmp = F.series(_doc())
    first = fmp["revenue_ttm"][3][0]
    sec = {"revenue_ttm": [[first, 999.0, "2008-09-30", "x"], [first + 100, 998.0, "2008-12-31", "x"]]}
    out = F.splice(sec, fmp)
    pts = out["revenue_ttm"]
    n_fmp = sum(1 for p in pts if p[3] in (F.METHOD, F.GAP))
    assert all(p[0] < first for p in pts[:n_fmp])
    assert pts[n_fmp:] == sec["revenue_ttm"]                          # the store's points untouched
    assert [p[0] for p in pts] == sorted(p[0] for p in pts)
    assert sec == {"revenue_ttm": [[first, 999.0, "2008-09-30", "x"], [first + 100, 998.0, "2008-12-31", "x"]]}


def test_s2_a_sec_gap_point_is_the_seam_too():
    fmp = F.series(_doc())
    t = fmp["equity"][5][0]
    out = F.splice({"equity": [[t, None, "2008-06-30", "gap"]]}, fmp)
    assert all(p[0] < t for p in out["equity"][:-1]) and out["equity"][-1][3] == "gap"


def test_s3_a_series_the_store_lacks_takes_fmp_for_every_year():
    pts = [[F.SEC_ERA_START.timestamp() - 1, 1.0, "2011-09-30", "fmp"],
           [F.SEC_ERA_START.timestamp() + 1, 2.0, "2011-12-31", "fmp"]]
    assert [p[1] for p in F.splice({}, {"cash": pts})["cash"]] == [1.0, 2.0]
    # an explicit cutoff still bounds it; a series the store HAS still takes FMP only before its first point
    assert [p[1] for p in F.splice({}, {"cash": pts}, cutoff=F.SEC_ERA_START.timestamp())["cash"]] == [1.0]
    sec = [[F.SEC_ERA_START.timestamp(), 9.0, "2011-12-31", "sec"]]
    assert [p[1] for p in F.splice({"cash": sec}, {"cash": pts})["cash"]] == [1.0, 9.0]


# ── the quarters the store has no number for ─────────────────────────────

def _both(*lacks, off=(), gaps=(), at=5, late=(), days=0):
    """(the store's points of a year's sales, FMP's), of nine quarters, but for `lacks`; `off`: 30% apart there; `gaps`: the store says
    `at` seconds after FMP's number that it does not know; `late`: its number came so many `days` after FMP's."""
    fmp = F.series(_doc())["revenue_ttm"]
    assert len(fmp) == 9 and all(p[1] for p in fmp)
    sec = []
    for i, p in enumerate(fmp):
        if i in gaps:
            sec.append([p[0] + at, None, p[2], "gap"])
        elif i not in lacks:
            sec.append([p[0] + (86400 * days if i in late else -5), p[1] * (1.3 if i in off else 1.01), p[2], "x"])
    return sorted(sec, key=lambda p: p[0]), fmp


def test_c6_a_store_without_a_number_takes_the_one_company_there_is():
    """The store knows many small companies by their ticker alone."""
    doc = _doc()
    for part in ("income", "balance", "cash"):
        for r in doc[part]:
            r["cik"] = "0000001234"
    assert F.of_the_company(doc, None) is doc and F.of_the_company(doc, 1234) is doc
    doc["income"][0]["cik"] = "0000005678"
    assert F.of_the_company(doc, None) is None


def test_b1_a_quarter_the_store_lacks_is_filled_where_both_agree_around_it():
    """Bank of America, Alphabet from 2016 to 2018, Citigroup, whose series ends in February 2026."""
    for lacks in ((3,), (7, 8), (4, 5)):
        sec, fmp = _both(*lacks)
        out = F.between("revenue_ttm", sec, fmp)
        assert [p[2] for p in out] == [p[2] for p in fmp] and [p for p in out if p[3] == "x"] == sec      # its own all stand
        assert [p for p in out if p[3] == F.METHOD] == [fmp[i] for i in lacks]
        assert [p[0] for p in out] == sorted(p[0] for p in out)
    # said to be unknown: FMP's number for that quarter, and what the store says after it does not take it away
    for at, nones in ((5, []), (86400 * 3, []), (-5, [4])):
        sec, fmp = _both(gaps=(4,), at=at)
        out = F.between("revenue_ttm", sec, fmp)
        assert [i for i, p in enumerate(out) if p[1] is None] == nones and [p[2] for p in out if p[1]] == [p[2] for p in fmp]
    sec, fmp = _both()
    assert F.between("revenue_ttm", sec, fmp) is sec and F.between("revenue_ttm", sec, []) is sec and F.between("revenue_ttm", [], fmp) == []


def test_b2_not_where_they_do_not_agree():
    """A bank's sales are another thing at each of the two."""
    lacking = lambda *off, lacks=(4,): len(F.between("revenue_ttm", *_both(*lacks, off=off))) - (9 - len(lacks))
    assert lacking() == 1 and lacking(3) == 1 and lacking(0, 1, 7, 8) == 1                 # one of the nearest four may be off
    assert lacking(3, 5) == 0 and lacking(2, 3, 5, 6) == 0
    assert lacking(lacks=(2, 3, 4, 5, 6, 7, 8)) == 7 and lacking(1, lacks=(2, 3, 4, 5, 6, 7, 8)) == 0      # by two at least
    assert lacking(lacks=(1, 2, 3, 4, 5, 6, 7, 8)) == 0


def test_b3_a_late_number_waits_for_nobody_and_none_steps_back():
    for days, quarters in ((60, [0, 1, 2, 3, 4, 4, 5, 6, 7, 8]), (100, [0, 1, 2, 3, 4, 5, 6, 7, 8])):
        sec, fmp = _both(late=(4,), days=days)
        out = F.between("revenue_ttm", sec, fmp)
        # FMP's from its day on, then the store's own; not once the next quarter's is known
        assert [p[2] for p in out if p[3] == F.METHOD] == [fmp[4][2]] and [p[2] for p in out] == [fmp[i][2] for i in quarters]
    assert F.between("revenue_ttm", *_both(late=(4,), days=40)) == _both(late=(4,), days=40)[0]        # soon enough
    # before the store's first number it is `splice` that fills
    sec, fmp = _both(0, 1)
    assert [p[2] for p in F.between("revenue_ttm", sec, fmp)] == [p[2] for p in fmp[2:]]


def test_b4_two_half_years_are_a_year():
    """BHP, Unilever and Diageo file twice a year. A quarterly filer's missing quarters are no half-years."""
    ends = [datetime.date(y, m, d) for y in (2007, 2008, 2009) for m, d in ((6, 30), (12, 31))]
    quarters = {"revenue": {e: (100.0 + i, float(i)) for i, e in enumerate(ends)}}
    assert F._ttm(quarters, "revenue", ends[-1]) == (209.0, 5.0) and F._ttm(quarters, "revenue", ends[3]) == (205.0, 3.0)
    assert F._ttm(quarters, "revenue", ends[2]) is None                                    # four in a row
    holes = {"revenue": {e: v for e, v in quarters["revenue"].items() if e != ends[2]}}
    assert F._ttm(holes, "revenue", ends[-1]) is None and F._ttm(holes, "revenue", ends[4]) is None


def test_b5_a_quarters_earnings_a_share_are_near_its_profit_over_its_shares():
    """Bloom Energy's $380 for $0.38."""
    slipped = _doc()
    slipped["income"][5]["epsDiluted"] *= 1000.0
    eps, bare = (F.primitives(d)["eps_diluted"] for d in (slipped, _doc()))
    end = datetime.date.fromisoformat(ENDS[5])
    assert end not in eps and {e: v for e, v in bare.items() if e != end} == eps
    small = _doc()
    small["income"][5].update(netIncome=0.001, epsDiluted=0.01)                            # rounded to a cent
    assert F.primitives(small)["eps_diluted"][end][0] == 0.01


def test_b6_what_the_backfill_reads(tmp_path):
    base = str(_write_cache(tmp_path))
    fmp = F.series(_doc())
    sec = {s: [[p[0] - 5, p[1], p[2], "x"] for i, p in enumerate(fmp[s]) if p[1] is not None and i not in (0, 7)] for s in ("revenue_ttm", "equity", "shares_outstanding")}
    rc = {}
    out = F.merged("TEST", sec, 1234, base, set(sec), rc)
    for s in ("revenue_ttm", "equity"):
        assert [p[2] for p in out[s] if p[1] is not None] == [p[2] for p in fmp[s] if p[1] is not None], s
    assert [p[2] for p in out["shares_outstanding"]] == [p[2] for i, p in enumerate(fmp["shares_outstanding"]) if i != 7]      # ⛔ never its numbers of shares
    assert rc["between"] == 2


def _fees(parts, of=0.1, profit=1.0, off=()):
    """The store's series of a company whose sales it has `of` times FMP's in the quarters `parts` (nine in all), its profit `profit`
    times FMP's (30% more in `off`)."""
    fmp = F.series(_doc())
    times = {"revenue_ttm": lambda i: of if i in parts else 1.0, "net_margin_ttm": lambda i: 1 / of if i in parts and of else 1.0,
             "gross_margin_ttm": lambda i: 1 / of if i in parts and of else 1.0, "operating_margin_ttm": lambda i: 1 / of if i in parts and of else 1.0,
             "revenue_growth_yoy_q": lambda i: 1.0, "net_income_ttm": lambda i: 1.3 if i in off else profit, "equity": lambda i: 1.0}
    ends = [p[2] for p in fmp["revenue_ttm"]]
    return {s: [[p[0] - 5, p[1] * by(ends.index(p[2])), p[2], "x"] for p in fmp[s] if p[2] in ends and p[1] is not None] for s, by in times.items()}


def test_w1_a_banks_fees_are_not_its_sales(tmp_path):
    """Regions stood at 148 times sales with a net margin of 2,003%: its filings' "revenue" is $71 million of fees."""
    fmp, base = F.series(_doc()), str(_write_cache(tmp_path))
    for parts in (range(9), (7, 8)):                                                  # all of it, or the years since 2018
        sec, rc = _fees(parts), {}
        out = F.merged("TEST", sec, 1234, base, set(sec), rc)
        for s in F.OF_SALES:
            assert out[s] == fmp[s], s                                               # every quarter, also before the store's first
        assert [p for p in out["net_income_ttm"] if p[3] == "x"] == sec["net_income_ttm"] and [p for p in out["equity"] if p[3] == "x"] == sec["equity"]
        assert rc["sales"] == 1
    # one quarter of nine: that one is FMP's, the store's others stand
    sec = _fees((4,))
    out = F.merged("TEST", sec, 1234, base, set(sec))
    for s in ("revenue_ttm", "net_margin_ttm", "gross_margin_ttm", "operating_margin_ttm"):
        since = [p for p in out[s] if p[0] >= sec[s][0][0]]
        assert [p[3] for p in since] == ["x"] * 4 + [F.METHOD] + ["x"] * 4 and since[4] in fmp[s], s


def test_w2_what_is_no_part_of_the_sales_stays():
    same = lambda sec: F.whole_sales(sec, _doc()) is sec
    assert same(_fees(range(9), of=1 / 7, profit=1 / 7))                              # another currency
    assert same(_fees(range(9), of=0.5)) and same(_fees(range(9), of=0.35)) and not same(_fees(range(9), of=0.32))     # net of the interest paid
    assert same(_fees(range(9), of=0.0))                                              # a company without sales
    assert same(_fees(())) and same({}) and same({"equity": _fees(())["equity"]})
    # the profit has to be the same in half of them
    assert not same(_fees(range(4), off=(0, 1))) and same(_fees(range(4), off=(0, 1, 2)))
    doc = _doc()
    for r in doc["income"]:
        r["revenue"] *= -5                                                           # a year's loss on its bonds, as FMP books it
    assert F.whole_sales(sec := _fees(()), doc) is sec
    sec = _fees(range(9))
    del sec["net_income_ttm"]
    assert same(sec)                                                                 # nothing says whether it is the same company


# ── the backfill's read: kill switch + absent cache ─────────────────────────

class _Store:
    def __init__(self, arts):
        self.arts = arts

    def reader(self):
        return (lambda t: (self.arts.get(t), t in self.arts)), (lambda: None), "test"


def _sec_art():
    t0 = datetime.datetime(2012, 3, 1, tzinfo=F.ET).timestamp()
    return {"cik": 1234, "metrics": {"revenue_ttm": [[t0, 1.0, "2011-12-31", "x"]],
                                     "equity": [[t0, 2.0, "2011-12-31", "x"]]}}


@pytest.fixture
def store(monkeypatch):
    from api.services.screener import fund_trends
    st = _Store({"TEST": _sec_art()})
    monkeypatch.setattr(fund_trends, "artifact_reader", st.reader)
    return st


def _write_cache(tmp_path, doc=None):
    base = tmp_path / "fmp_hist"
    base.mkdir()
    (base / "TEST.json").write_text(json.dumps(doc or _doc()), encoding="utf-8")
    return base


def test_k1_absent_cache_is_exactly_the_sec_store(store, monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("SCREENER_HISTORY_FMP", raising=False)
    assert F.active_root() is None
    whose = {}
    assert asof_backfill._w_fund_metrics(["TEST", "NOPE"], whose) == {"TEST": _sec_art()["metrics"]}
    assert whose == {"TEST": 1234}                                                  # the company they are of


def test_k2_kill_switch_ignores_a_present_cache(store, monkeypatch, tmp_path):
    _write_cache(tmp_path)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setenv("SCREENER_HISTORY_FMP", "0")
    assert F.active_root() is None
    assert asof_backfill._w_fund_metrics(["TEST"]) == {"TEST": _sec_art()["metrics"]}


def test_k3_with_a_cache_the_past_is_filled_and_sec_wins_after(store, monkeypatch, tmp_path):
    _write_cache(tmp_path)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("SCREENER_HISTORY_FMP", raising=False)
    m = asof_backfill._w_fund_metrics(["TEST"])["TEST"]
    sec = _sec_art()["metrics"]
    assert m["revenue_ttm"][-1] == sec["revenue_ttm"][0] and _at(m[F.BESIDE], "2009-06-01") == 10.0
    assert _at(m["revenue_ttm"], "2009-06-01") is not None             # 2009: FMP
    assert _at(m["revenue_ttm"], "2012-03-02") == 1.0                  # after the seam: the store
    assert "cash" in m                                                # a series the store lacks: FMP, every year


def test_k7_its_numbers_of_shares_are_kept_beside_the_stores(tmp_path):
    """For the days a company's filings say nothing of: of all years, and where the seam drops them too, but of that company alone."""
    base, own = str(_write_cache(tmp_path)), {"shares_outstanding": [[datetime.datetime(2009, 2, 20, tzinfo=F.ET).timestamp(), 1.0, "2008-12-31", "instant"]]}
    theirs = F.series(_doc(), {"shares_outstanding"})["shares_outstanding"]
    assert not F.seam_ok("shares_outstanding", theirs, own["shares_outstanding"])
    got = F.merged("TEST", own, 1234, base, {"shares_outstanding", F.BESIDE})
    assert got == {**own, F.BESIDE: theirs} and max(p[2] for p in theirs) == ENDS[-1]
    assert F.merged("TEST", own, 1234, base, {"shares_outstanding"}) == own                      # not asked for
    assert F.merged("TEST", own, 99, base, {"shares_outstanding", F.BESIDE}) == own              # another company's
    assert F.merged("TEST", own, 1234, None, {F.BESIDE}) == own and F.merged("NOPE", own, 1234, base, {F.BESIDE}) == own


def test_k4_a_ticker_the_store_lacks_gets_fmp_for_every_year(store, monkeypatch, tmp_path):
    base = _write_cache(tmp_path)
    (base / "GONE.json").write_text(json.dumps(_doc()), encoding="utf-8")
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    out = asof_backfill._w_fund_metrics(["GONE"])
    assert set(out) == {"GONE"} and out["GONE"]
    assert max(p[2] for s, v in out["GONE"].items() if s != F.PAID for p in v) == ENDS[-1]   # its whole FMP history, no era stop


def test_k5_fund_columns_fill_a_2009_session(store, monkeypatch, tmp_path):
    _write_cache(tmp_path)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    m = asof_backfill._w_fund_metrics(["TEST"])["TEST"]
    cols = asof_backfill.fund_columns(m, 20.0, 20090601)
    for c in ("eps_ttm", "rev_growth", "gross_margin", "net_margin", "roe", "roa", "shares_outstanding", "pe_ttm",
              "market_cap", "ps", "book_value_ps", "fcf_ps", "dividend_yield", "payout_ratio", "income_quality",
              "asset_turnover"):
        assert c in cols, c


# ── fetch ───────────────────────────────────────────────────────────────────

def test_x1_fetch_is_resumable_trims_and_counts(tmp_path):
    calls = []

    def getter(part):
        def g(t):
            calls.append((part, t))
            if t == "BAD" and part == "cash":
                return None
            if part == "dividends":
                return [{"date": "2008-02-15", "adjDividend": 0.1, "yield": 9, "extra": 1}]
            return [{"date": "2008-03-31", "revenue": 1.0, "cik": CIK, "junk": "x", "acceptedDate": "2008-05-01 08:00:00"}]
        return g
    getters = {p: getter(p) for p in ("income", "balance", "cash", "dividends")}
    rc = F.fetch(["ok", "BAD"], str(tmp_path), pause_s=0, getters=getters, sleep=lambda s: None)
    assert rc["fetched"] == 1 and rc["failed"] == 1 and rc["requested"] == 2
    doc = F.load(str(tmp_path), "OK")
    assert "junk" not in doc["income"][0] and "yield" not in doc["dividends"][0]
    assert not (tmp_path / "BAD.json").exists()
    n = len(calls)
    rc2 = F.fetch(["OK"], str(tmp_path), pause_s=0, getters=getters, sleep=lambda s: None)
    assert rc2["skipped_cached"] == 1 and len(calls) == n
    assert json.loads((tmp_path / "_receipt.json").read_text())["skipped_cached"] == 1


def test_prefetch_runs_before_any_session_and_respects_the_switch(monkeypatch):
    """A rebuild must not start building 2006-2011 rows before the FMP cache exists (they would be counted done
    with no fundamentals): run() fills it first; the switch turns it off; no key skips it."""
    from api.services.screener import asof_backfill as B, fmp_history
    from api.services import fmp_client
    seen = []
    monkeypatch.setattr(fmp_history, "fetch", lambda tickers, **kw: seen.append(list(tickers)) or {"fetched": 0})
    monkeypatch.setattr(fmp_client, "is_configured", lambda: True)
    monkeypatch.delenv("SCREENER_HISTORY_FMP", raising=False)
    B._fmp_prefetch(["AAA", "BBB"])
    assert seen == [["AAA", "BBB"]]
    monkeypatch.setenv("SCREENER_HISTORY_FMP", "0")
    B._fmp_prefetch(["AAA"])
    assert len(seen) == 1
    monkeypatch.delenv("SCREENER_HISTORY_FMP", raising=False)
    monkeypatch.setattr(fmp_client, "is_configured", lambda: False)
    B._fmp_prefetch(["AAA"])
    assert len(seen) == 1

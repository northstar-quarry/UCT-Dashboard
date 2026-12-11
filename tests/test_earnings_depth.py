"""How much the record carries: ten years back, two years ahead with the spread behind each
estimate, margins and cash flow per period, long-run growth."""
import pytest

from api.services import earnings_intel as ei


def filed(period, rev, **v):
    return {"period": period, "values": {"revenue": rev, "eps_diluted": 1.0, "net_income": rev / 10, **v}}


def test_a_filed_period_carries_its_margins_cash_flow_and_shares():
    got = ei._profit({"revenue": 200.0, "gross_profit": 120.0, "operating_income": 50.0, "shares_diluted": 9e6},
                     {"free_cash_flow": 0.0})
    assert got == {"gross_margin_pct": 60.0, "operating_margin_pct": 25.0, "shares_diluted": 9e6, "free_cash_flow": 0.0}


@pytest.mark.parametrize("v", [{"revenue": 0, "gross_profit": 5}, {"revenue": None, "operating_income": 5},
                               {"revenue": 200.0, "gross_profit": 200.0}, {"revenue": -5.0, "gross_profit": 1.0}])
def test_a_margin_that_means_nothing_is_absent(v):
    assert "gross_margin_pct" not in ei._profit(v, None) and "operating_margin_pct" not in ei._profit(v, None)


def test_the_quarter_s_cash_flow_is_its_own():
    from api.services.fiscal_calendar import FiscalCalendar
    cal = FiscalCalendar(["2025-12-31", "2024-12-31"])
    st = {"income": {"quarterly": [filed("2026-09-30", 100.0), filed("2026-06-30", 90.0)]},
          "cashflow": {"quarterly": [{"period": "2026-06-30", "values": {"free_cash_flow": 7.0}}]}}
    rows = ei._actuals_from_statements(st, cal)
    assert rows[(2026, 2)]["free_cash_flow"] == 7.0 and "free_cash_flow" not in rows[(2026, 3)]


def test_yearly_detail_lands_on_its_own_fiscal_year():
    from api.services.fiscal_calendar import FiscalCalendar
    cal = FiscalCalendar(["2026-01-25", "2025-01-26"])
    rows = [{"fiscal_year": 2026}, {"fiscal_year": 2025}]
    ei._annual_detail(rows, {"income": {"annual": [filed("2025-01-31", 100.0, operating_income=40.0)]}}, cal)
    assert rows == [{"fiscal_year": 2026}, {"fiscal_year": 2025, "operating_margin_pct": 40.0, "net_margin_pct": 10.0}]


def test_growth_rates_stop_at_a_loss_or_a_gap():
    def yr(fy, eps, rev):
        return {"fiscal_year": fy, "eps": eps, "revenue": rev}
    got = ei._growth_rates([yr(2026, 8.0, 100.0), yr(2023, 1.0, 100.0), yr(2021, -1.0, None)])
    assert got == {"eps_cagr_3y_pct": 100.0, "eps_cagr_5y_pct": None, "sales_cagr_3y_pct": 0.0, "sales_cagr_5y_pct": None}
    assert set(ei._growth_rates([]).values()) == {None}


@pytest.mark.parametrize("filed_rev,ok", [(100.0, True), (108.0, True), (130.0, False), (None, False)])
def test_an_old_quarter_is_shown_only_where_its_filing_agrees(filed_rev, ok):
    assert ei._filed_agrees({"revenue_actual": 100.0}, {"revenue_actual": filed_rev}) is ok
    assert ei._filed_agrees({"revenue_actual": 100.0}, None) is False


def test_old_years_come_from_the_history_already_read(monkeypatch):
    from datetime import date

    from api.services import earnings_estimates as ee
    from api.services.fiscal_calendar import FiscalCalendar
    this = date.today().year
    asked = []
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **k: asked.append(y) or [])
    monkeypatch.setattr(ee, "fmp_reports", lambda s: [
        {"date": f"{y}-11-01", "eps_actual": 1.0, "revenue_actual": 5.0, "leg": "fmp"} for y in range(this - 12, this)])
    rows = ei._quarters_from_estimates("AAA", FiscalCalendar([f"{this - 1}-12-31", f"{this - 2}-12-31"]))
    assert sorted(asked) == list(range(this - 3, this + 1))         # no more years asked than before
    assert set(rows) == {(y, 3) for y in range(this - 10, this)}
    assert {k for k, r in rows.items() if r.get("_deep")} == {(y, 3) for y in range(this - 10, this - 3)}


# ── the spread behind an estimate ───────────────────────────────────────────
def test_each_estimate_carries_its_own_period_s_range(monkeypatch):
    from api.services import fmp_client
    asked = []

    def body(fn, sym, **kw):
        asked.append(kw)
        return [{"date": "2026-12-31", "epsLow": 1.0, "epsHigh": 2.0, "numAnalystsEps": 9, "revenueLow": 10, "revenueHigh": 20,
                 "numAnalystsRevenue": True},
                {"date": "2027-03-31", "epsLow": 5.0}]
    monkeypatch.setattr(fmp_client, "body_or_none", body)
    rows = [{"period_end": "2026-12-31"}, {"period_end": "2027-06-30"}]
    ei._add_ranges("AAA", rows)
    assert rows[0]["eps_low"] == 1.0 and rows[0]["eps_analysts"] == 9 and "revenue_analysts" not in rows[0]
    assert rows[1] == {"period_end": "2027-06-30"}
    # the very request the consensus came from: a different one is a second download for every company
    assert asked == [{"period": "quarter", "limit": 40, "timeout": 10}]


def test_a_failed_range_read_leaves_the_consensus(monkeypatch):
    from api.services import fmp_client
    monkeypatch.setattr(fmp_client, "body_or_none", lambda *a, **k: (_ for _ in ()).throw(RuntimeError()))
    rows = [{"period_end": "2026-12-31", "eps_estimate": 1.0}]
    ei._add_ranges("AAA", rows)
    assert rows == [{"period_end": "2026-12-31", "eps_estimate": 1.0}]


def test_a_range_is_converted_with_its_estimate():
    e = [{"revenue_estimate": 3200.0, "eps_estimate": 64.0, "revenue_low": 2880.0, "revenue_high": 3520.0,
          "eps_low": 32.0, "eps_high": 96.0}]
    ei._rescale_estimates(e, {"rev": 32.0, "eps": 32.0}, {(2026, 3): {"revenue_actual": 100.0}})
    assert (e[0]["revenue_low"], e[0]["revenue_high"], e[0]["eps_low"], e[0]["eps_high"]) == (90.0, 110.0, 1.0, 3.0)


def test_yearly_estimates_carry_their_range(monkeypatch):
    from api.services import annual_financials as af
    monkeypatch.setenv("FUNDAMENTALS_FMP_ANALYST_ESTIMATES", "1")
    monkeypatch.setattr(af.fmp_client, "body_or_none", lambda *a, **k: [
        {"date": "2027-12-31", "epsAvg": 2.0, "revenueAvg": 9.0, "epsLow": 1.0, "epsHigh": 3.0, "numAnalystsEps": 4}])
    got = af._forward_estimates_fmp("AAA", 1.79e9, 2026)
    assert got == [{"fiscal_year": 2027, "eps": 2.0, "sales": 9.0, "eps_low": 1.0, "eps_high": 3.0, "eps_analysts": 4}]
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: [{"year": 2027, "estimate": True, "eps": 2.0, "sales": 9.0, "eps_low": 1.0}])
    assert ei._annual("AAA")["estimates"][0]["eps_low"] == 1.0


def test_the_pack_carries_three_years():
    import gzip
    import json

    from api.services import earnings_pack as ep
    qs = [{"fiscal_year": 2026 - i // 4, "fiscal_quarter": 4 - i % 4} for i in range(40)]
    b = ep.build([("AAA", {"quarters": qs, "meta": {}})])
    t = [x for x in (json.loads(gzip.decompress(g)) for g in b["shards"].values()) if x["t"]][0]
    assert ep.decode(json.loads(t["t"]["AAA"]), t["strings"])["quarters"] == qs[:12]


@pytest.mark.parametrize("scaled", [False, True])
def test_the_record_carries_all_of_it(monkeypatch, scaled):
    """Through `_build`, so nothing above is built and left unplugged."""
    from datetime import date

    from api.services import annual_financials, earnings_reaction, earnings_table, financial_statements, fmp_client
    y = date.today().year
    ends = [f"{yr}-{md}" for yr in range(y - 1, y - 6, -1) for md in ("12-31", "09-30", "06-30", "03-31")]
    monkeypatch.setattr(ei, "_held", lambda s: None)
    split = []
    monkeypatch.setattr(ei, "_split_basis", lambda qs: split.append(len(qs)))
    from api.services import earnings_sec
    monkeypatch.setattr(earnings_sec, "mark", lambda s, qs: qs[0].update(sales_checked="sec"))
    from api.services import earnings_press
    from api.services import earnings_first
    monkeypatch.setattr(earnings_first, "note", lambda s, qs: qs[2].update(revised={"eps": 9.0, "on": "2026-01-01"}))
    monkeypatch.setattr(earnings_press, "mark", lambda s, qs: [q.update(eps_checked="press_release") for q in qs[1:3]])
    monkeypatch.setattr(earnings_sec, "repair", lambda s, qs: qs[0].update(revenue_actual=105.0))
    read = []
    monkeypatch.setattr(earnings_sec, "slips", lambda s, qs, filed: (read.append(filed), qs[1].update(revenue_actual=110.0)))
    if scaled:                    # converted into dollars: no filing is read, the slips are still looked for
        monkeypatch.setattr(ei, "_history_scale", lambda *a: {"rev": 32.0, "eps": 32.0})
        monkeypatch.setattr(ei, "_foreign_enough", lambda *a: True)
    monkeypatch.setattr(financial_statements, "get_statements", lambda s: {
        "income": {"annual": [filed(f"{yr}-12-31", 400.0, operating_income=100.0) for yr in range(y - 1, y - 6, -1)],
                   "quarterly": [filed(e, 100.0, operating_income=30.0) for e in ends]},
        "meta": {"source": "FMP"}})
    keys = [(yr, q) for yr in range(y - 1, y - 6, -1) for q in (4, 3, 2, 1)]

    def feed(sym, cal):
        return {(fy, fq): {"fiscal_year": fy, "fiscal_quarter": fq, "report_date": f"{fy + (fq == 4)}-0{fq % 4 + 1}-20",
                           "eps_actual": 2.0, "eps_estimate": 1.0, "revenue_actual": 100.0 if i != 18 else 500.0,
                           "revenue_estimate": 90.0, "eps_basis": "consensus_comparable", "source": "fmp/finnhub",
                           "_rank": 0, **({"_deep": True} if i >= 16 else {})}
                for i, (fy, fq) in enumerate(keys)}
    monkeypatch.setattr(ei, "_quarters_from_estimates", feed)
    monkeypatch.setattr(ei, "_forward_quarters", lambda *a: [
        {"fiscal_year": y, "fiscal_quarter": 1, "period_end": f"{y}-03-31", "eps_estimate": 3.0, "revenue_estimate": 110.0}])
    monkeypatch.setattr(fmp_client, "body_or_none", lambda *a, **k: [{"date": f"{y}-03-31", "epsLow": 2.5, "numAnalystsEps": 8, "ebitdaAvg": 44.0}])
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: "USD")
    monkeypatch.setattr(annual_financials, "get_annual_financials",
                        lambda s, **kw: [{"year": yr, "eps": 1.0 + yr - y, "sales": 400.0} for yr in range(y - 5, y)])
    seen = []
    monkeypatch.setattr(earnings_reaction, "reaction_for", lambda s, qs: seen.append(len(qs)))
    monkeypatch.setattr(earnings_table, "_next_report_date", lambda s: None)
    out = ei._build("AAA")
    assert read == [not scaled]
    if scaled:
        return
    assert len(out["quarters"]) == 20
    basis = [q["eps_basis"] for q in out["quarters"]]
    assert basis.count("gaap_diluted") == 1 and basis[18] == "gaap_diluted"   # the misplaced one: the filing's instead
    assert out["quarters"][0]["operating_margin_pct"] == 30.0
    assert out["estimates"][0]["eps_low"] == 2.5 and out["estimates"][0]["eps_analysts"] == 8
    assert out["annual"]["reported"][0]["operating_margin_pct"] == 25.0
    assert out["summary"]["eps_beats_of"] == 12 and seen == [12]              # the recent record, not ten years
    assert out["summary"]["sales_cagr_3y_pct"] == 0.0
    assert out["quarters"][0]["sales_checked"] == "sec" and out["meta"]["sales_checked"] == 1
    assert out["quarters"][1]["eps_checked"] == "press_release" and out["meta"]["eps_checked"] == 2
    assert out["quarters"][2]["revised"] == {"eps": 9.0, "on": "2026-01-01"}
    assert out["quarters"][0]["revenue_actual"] == 105.0 and out["quarters"][0]["rev_yoy_pct"] == 5.0  # repaired before growth
    assert out["quarters"][1]["revenue_actual"] == 110.0 and out["quarters"][1]["rev_yoy_pct"] == 10.0  # slips too
    assert out["estimates"][0]["ebitda_estimate"] == 44.0
    assert split == [20]

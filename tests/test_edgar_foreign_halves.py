"""A foreign filer's own figures make its table: a 20-F year and a 6-K half, read from the SEC.

Measured 2026-12-17: of the 67 foreign filers with no table, 28 had a recent year tagged in US-GAAP
dollars and 13 a recent half, but `edgar_statements` read only 10-K and 10-Q forms. Read with 20-F /
40-F / 6-K and built into halves, 15 of the 67 get a table (CRE, ZYN, HCM, UZX ...).
"""
from api.services import earnings_intel as ei
from api.services import edgar_statements as es
from api.services import financial_statements as fs


def f(start, end, val, form, filed, unit="USD"):
    return {"start": start, "end": end, "val": val, "form": form, "filed": filed, "accn": f"{form}-{end}-{filed}"}


def doc(revenue=(), eps=(), revenue_tag="Revenues"):
    facts = {revenue_tag: {"units": {"USD": list(revenue)}}}
    if eps:
        facts["EarningsPerShareDiluted"] = {"units": {"USD/shares": list(eps)}}
    return {"facts": {"us-gaap": facts}}


# ZYN as the SEC held it on 2026-12-17: years on 20-F, first halves on 6-K
ZYN_REV = [f("2025-01-01", "2025-12-31", 71647383, "20-F", "2026-04-20"),
           f("2025-01-01", "2025-06-30", 43555675, "6-K", "2025-09-15"),
           f("2024-01-01", "2024-12-31", 98133646, "20-F", "2025-04-20"),
           f("2024-01-01", "2024-06-30", 50273589, "6-K", "2024-09-15")]
ZYN_EPS = [f("2025-01-01", "2025-06-30", 0.05, "6-K", "2025-09-15"),
           f("2025-01-01", "2025-12-31", 0.09, "20-F", "2026-04-20")]


def built(d):
    from api.services.fundamentals_pit.facts import parse_companyfacts
    return es.build_statements(parse_companyfacts(d, tags=set(es.ALL_TAGS)))


def test_a_foreign_filers_year_and_halves_are_read():
    b = built(doc(ZYN_REV, ZYN_EPS))
    inc = b["quarterly"]["income"]
    assert b["period_months"] == 6
    first, second = inc[es.date(2025, 6, 30)], inc[es.date(2025, 12, 31)]
    assert first == {"revenue": 43555675, "eps_diluted": 0.05}
    assert second == {"revenue": 71647383 - 43555675}                 # the year less the first half
    assert "eps_diluted" not in second                                 # a per-share figure is not additive
    assert b["annual"]["income"][es.date(2025, 12, 31)]["revenue"] == 71647383


def test_a_10_k_filer_with_quarters_is_untouched():
    q = [f("2026-07-01", "2026-09-30", 30, "10-Q", "2026-11-01"), f("2026-04-01", "2026-06-30", 20, "10-Q", "2026-08-01"),
         f("2026-01-01", "2026-06-30", 40, "10-Q", "2026-08-01"), f("2025-01-01", "2025-12-31", 100, "10-K", "2026-02-20")]
    b = built(doc(q))
    assert b["period_months"] == 3
    assert b["quarterly"]["income"][es.date(2026, 9, 30)] == {"revenue": 30}
    assert es.date(2026, 6, 30) in b["quarterly"]["income"] and b["quarterly"]["income"][es.date(2026, 6, 30)]["revenue"] == 20


def test_quarters_that_stopped_long_before_the_newest_year_give_way_to_halves():
    # HCM: 6-K quarters to 2019, 20-F years and 6-K halves to 2025
    old_q = [f("2019-01-01", "2019-03-31", 52, "6-K", "2019-05-01")]
    b = built(doc(old_q + ZYN_REV))
    assert b["period_months"] == 6 and es.date(2019, 3, 31) not in b["quarterly"]["income"]


def test_every_tag_is_read_and_a_half_never_spans_two():
    # HCM moved its sales from Revenues to RevenueFromContractWithCustomer...: the newer halves are not hidden
    d = doc([f("2019-01-01", "2019-06-30", 5, "6-K", "2019-09-01")])
    d["facts"]["us-gaap"]["RevenueFromContractWithCustomerExcludingAssessedTax"] = {"units": {"USD": [
        f("2025-01-01", "2025-06-30", 277677000, "6-K", "2025-09-01"),
        f("2025-01-01", "2025-12-31", 548512000, "20-F", "2026-04-01")]}}
    inc = built(d)["quarterly"]["income"]
    assert inc[es.date(2025, 6, 30)]["revenue"] == 277677000
    assert inc[es.date(2025, 12, 31)]["revenue"] == 548512000 - 277677000
    assert inc[es.date(2019, 6, 30)]["revenue"] == 5


def test_a_company_that_reports_once_a_year_has_its_years_as_periods():
    b = built(doc([f("2025-01-01", "2025-12-31", 100, "20-F", "2026-04-01"),
                   f("2024-01-01", "2024-12-31", 80, "20-F", "2025-04-01")],
                  [f("2025-01-01", "2025-12-31", 0.4, "20-F", "2026-04-01")]))
    assert b["period_months"] == 12
    assert b["quarterly"]["income"] == {es.date(2025, 12, 31): {"revenue": 100, "eps_diluted": 0.4},
                                        es.date(2024, 12, 31): {"revenue": 80}}
    assert built(doc([]))["period_months"] == 3 and built(doc([]))["quarterly"]["income"] == {}


def test_years_are_named_years():
    payload = {"quarters": [{"label": "FY2025 Q4", "fiscal_year": 2025, "fiscal_quarter": 4, "reported": True},
                            {"label": "FY2024 Q4", "fiscal_year": 2024, "fiscal_quarter": 4, "reported": True}],
               "estimates": [{"label": "FY2026 Q4", "fiscal_year": 2026, "fiscal_quarter": 4}],
               "reaction": {"events": [{"quarter": "FY2025 Q4"}]}, "summary": {"next_report_label": "FY2026 Q4"}}
    ei.name_halves(payload, 12)
    assert payload["period_months"] == 12
    assert [q["label"] for q in payload["quarters"] + payload["estimates"]] == ["FY2025", "FY2024", "FY2026"]
    assert payload["reaction"]["events"][0]["quarter"] == "FY2025"
    assert payload["summary"]["next_report_label"] == "FY2026"


def test_coverage_counts_a_yearly_reporters_years():
    from datetime import date as _d
    from api.services import earnings_coverage as ec
    rows = [{"label": f"FY{y}", "reported": True, "report_date": f"{y + 1}-04-01", "eps_actual": 0.4,
             "revenue_actual": 100} for y in (2025, 2024, 2023)]
    state, why = ec.judge({"period_months": 12, "quarters": rows, "estimates": [1]}, None, _d(2026, 12, 17))
    assert state == "complete" and why == []
    state, why = ec.judge({"period_months": 12, "quarters": rows[:1], "estimates": [1]}, None, _d(2026, 12, 17))
    assert why == ["1 years on record"] and ec.kind(why[0]) == "short history"


def test_the_record_names_them_halves_even_with_one_missing():
    # BRNX: no second half in 2024, so the gaps alone would read as quarters
    a = {"state": "ok", "cik": 1, "currency": "USD", "fetched_at": 0, "year_end_month": None, "period_months": 6,
         "annual": {"income": [{"period_end": "2025-12-31", "values": {"revenue": 387000}}]},
         "quarterly": {"income": [{"period_end": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in
                                  (("2025-12-31", 0.0, None), ("2025-06-30", 387000.0, -3.79),
                                   ("2024-06-30", None, -2.25), ("2023-12-31", 41000.0, None))]}}
    st = fs._build_edgar("BRNX", a)
    assert st["meta"]["period_months"] == 6
    payload = {"quarters": [{"label": f"FY{y} Q{q}", "fiscal_year": y, "fiscal_quarter": q, "reported": True}
                            for y, q in ((2025, 4), (2025, 2), (2024, 2), (2023, 4))], "estimates": []}
    ei.name_halves(payload, 6)
    assert payload["period_months"] == 6
    assert [q["label"] for q in payload["quarters"]] == ["FY2025 H2", "FY2025 H1", "FY2024 H1", "FY2023 H2"]
    plain = {"quarters": [{"label": "FY2025 Q4", "fiscal_year": 2025, "fiscal_quarter": 4, "reported": True}], "estimates": []}
    ei.name_halves(plain)
    assert plain["period_months"] == 3 and plain["quarters"][0]["label"] == "FY2025 Q4"


def test_the_answer_says_it_is_halves():
    a = es._answer_from_doc(doc(ZYN_REV, ZYN_EPS), 1)
    assert a["state"] == es.OK and a["period_months"] == 6
    assert es._answer_from_doc(doc([f("2026-07-01", "2026-09-30", 30, "10-Q", "2026-11-01")]), 1)["period_months"] == 3


# ── the filings' rhythm against the vendor's quarters (measured live 2026-12-17) ─────────────
def test_a_vendor_that_holds_the_quarters_wins_over_filed_years():
    # WQEY: years on its 20-F, 14 quarters at the vendor -> it reports quarterly
    tier1 = {(2026, 2): {"eps_actual": 0.1}, (2026, 1): {"eps_actual": 0.1}, (2025, 4): {"eps_actual": 0.2}}
    tier2 = {(2025, 4): {"revenue_actual": 9e6}, (2024, 4): {"revenue_actual": 8e6}}
    assert ei._filed_cadence(12, tier1, tier2) == 3
    assert tier2 == {} and len(tier1) == 3


def test_one_stray_vendor_quarter_goes():
    # KMRK: four filed years and one vendor "FY2027 Q1"
    tier1 = {(2027, 1): {"eps_actual": 0.1}, (2026, 4): {"eps_actual": 0.5}}
    tier2 = {(2026, 4): {"revenue_actual": 9e6}, (2025, 4): {"revenue_actual": 8e6}}
    assert ei._filed_cadence(12, tier1, tier2) == 12
    assert set(tier1) == {(2026, 4)} and len(tier2) == 2
    # CRE: halves and one vendor "Q3"
    t1, t2 = {(2026, 3): {}, (2025, 4): {}}, {(2025, 4): {}, (2025, 2): {}}
    assert ei._filed_cadence(6, t1, t2) == 6 and set(t1) == {(2025, 4)}


def test_quarterly_filings_are_left_alone():
    t1, t2 = {(2026, 3): {}, (2026, 2): {}}, {(2026, 3): {}}
    assert ei._filed_cadence(3, t1, t2) == 3 and len(t1) == 2 and len(t2) == 1
    assert ei._filed_cadence(None, t1, t2) is None and len(t1) == 2


def test_a_whole_build_with_vendor_quarters_is_not_named_in_years(monkeypatch):
    from api.services import annual_financials as af
    from api.services import earnings_estimates as ee
    from api.services import earnings_table as et
    years = [("2025-12-31", 9e6, 0.4), ("2024-12-31", 8e6, 0.3), ("2023-12-31", 7e6, 0.2)]
    monkeypatch.setattr(fs, "get_statements", lambda s: {"meta": {"source": "SEC EDGAR", "period_months": 12,
                                                                  "fiscal_year_end": "12-31"}, "income": {
        "quarterly": [{"period": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in years],
        "annual": [{"period": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in years]}})
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **kw: [])
    monkeypatch.setattr(et, "_forward_quarters", lambda *a, **kw: [])
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: [])
    monkeypatch.setattr(ei, "_held", lambda s: None)
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: None)
    vendor = {(2026, q): {"period_end": f"2026-0{3 * q}-30", "fiscal_year": 2026, "fiscal_quarter": q,
                          "eps_actual": 0.1, "eps_estimate": 0.09, "report_date": f"2026-0{3 * q + 1}-15",
                          "eps_basis": "consensus"} for q in (1, 2)}
    monkeypatch.setattr(ei, "_quarters_from_estimates", lambda s, cal: {k: dict(v) for k, v in vendor.items()})
    out = ei._build("WQEY")
    assert out["period_months"] == 3
    assert not any(q.get("label", "").startswith("FY") and " " not in q.get("label", "") for q in out["quarters"])


def test_a_period_filed_before_it_ended_is_not_a_result():
    # OMSW: its 6-K of 2025-12-02 tags July-December 2025 with the first half's figure
    b = built(doc([f("2025-01-01", "2025-06-30", 5216078, "6-K", "2025-12-02"),
                   f("2025-07-01", "2025-12-31", 5216078, "6-K", "2025-12-02"),
                   f("2025-01-01", "2025-12-31", 9519777, "20-F", "2026-04-28")]))
    assert b["quarterly"]["income"][es.date(2025, 12, 31)]["revenue"] == 9519777 - 5216078

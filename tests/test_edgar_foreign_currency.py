"""A foreign filer's table in the currency and the accounting it files in, and only on periods it
still reports.

Measured 2026-12-18 on the 67 foreign filers that had no table: JEM, MEGL and SMJF file Hong Kong or
Singapore dollars every year and a dollar translation of the latest only, so their tables held one
year; POWB, YFOR and NAAS file under IFRS, which was not read; BTCT, CURR, OPHI and NBP showed
quarters that had stopped a year before their newest 20-F; NAAS's 2024 20-F restated 2023, and its
year less its first half read 13M yuan against a first half of 188M.
"""
from api.services import earnings_intel as ei
from api.services import edgar_statements as es
from api.services import financial_statements as fs
from api.services.fundamentals_pit.facts import parse_companyfacts


def f(start, end, val, form, filed):
    return {"start": start, "end": end, "val": val, "form": form, "filed": filed, "accn": f"{form}-{start}-{end}-{filed}"}


def doc(**taxonomies):
    """doc(us_gaap={"Revenues": {"USD": [...]}}, ifrs_full={...})"""
    return {"facts": {tax.replace("_", "-"): {c: {"units": units} for c, units in concepts.items()}
                      for tax, concepts in taxonomies.items()}}


def built(d):
    facts = parse_companyfacts(d, tags=set(es.ALL_TAGS))
    return es._reading(facts), es.build_statements(facts, *es._reading(facts))


# JEM as the SEC held it: Hong Kong dollars each year, a dollar translation of the latest
JEM = doc(us_gaap={
    "RevenueFromContractWithCustomerExcludingAssessedTax": {
        "HKD": [f("2024-10-01", "2025-09-30", 106909244, "20-F", "2026-01-20"),
                f("2023-10-01", "2024-09-30", 87679104, "20-F", "2025-01-20"),
                f("2022-10-01", "2023-09-30", 83996443, "20-F", "2024-01-20")],
        "USD": [f("2024-10-01", "2025-09-30", 13740000, "20-F", "2026-01-20")]},
    "EarningsPerShareBasic": {"HKD/shares": [f("2024-10-01", "2025-09-30", -1.86, "20-F", "2026-01-20")],
                              "USD/shares": [f("2024-10-01", "2025-09-30", -0.24, "20-F", "2026-01-20")]}})


def test_a_filer_in_its_own_currency_is_read_in_it():
    (tax, ccy), b = built(JEM)
    assert (tax, ccy) == ("us-gaap", "HKD")
    years = b["quarterly"]["income"]
    assert b["period_months"] == 12 and len(years) == 3
    assert years[es.date(2025, 9, 30)] == {"revenue": 106909244, "eps_basic": -1.86}
    a = es._answer_from_doc(JEM, 1)
    assert a["state"] == es.OK and a["currency"] == "HKD" and a["taxonomy"] == "us-gaap"
    assert fs._build_edgar("JEM", a)["meta"]["currency"] == "HKD"


def test_a_dollar_filer_stays_in_dollars():
    d = doc(us_gaap={"Revenues": {"USD": [f("2026-07-01", "2026-09-30", 30, "10-Q", "2026-11-01"),
                                          f("2025-01-01", "2025-12-31", 100, "10-K", "2026-02-20")]}})
    (tax, ccy), _b = built(d)
    assert (tax, ccy) == ("us-gaap", "USD")
    assert es._answer_from_doc(d, 1)["currency"] == "USD"
    assert es._reading([]) == ("us-gaap", "USD")


def test_the_newest_results_name_the_currency():
    # BTCT: yuan to 2022, dollars since
    d = doc(us_gaap={"Revenues": {
        "CNY": [f(f"{y}-01-01", f"{y}-12-31", 50 + y, "20-F", f"{y + 1}-04-01") for y in range(2015, 2023)],
        "USD": [f(f"{y}-01-01", f"{y}-12-31", 7 + y, "20-F", f"{y + 1}-04-01") for y in range(2022, 2026)]}})
    (_tax, ccy), b = built(d)
    assert ccy == "USD" and set(b["annual"]["income"]) == {es.date(y, 12, 31) for y in range(2022, 2026)}


# POWB: IFRS, Canadian dollars, a 40-F year
POWB = doc(ifrs_full={
    "Revenue": {"CAD": [f("2024-07-01", "2025-06-30", 41531000, "40-F", "2025-09-25"),
                        f("2023-07-01", "2024-06-30", 58377000, "40-F", "2024-09-25")]},
    "ProfitLossAttributableToOwnersOfParent": {"CAD": [f("2024-07-01", "2025-06-30", -9e6, "40-F", "2025-09-25")]},
    "BasicEarningsLossPerShare": {"CAD/shares": [f("2024-07-01", "2025-06-30", -0.97, "40-F", "2025-09-25")]}})


def test_an_ifrs_filer_is_read():
    (tax, ccy), b = built(POWB)
    assert (tax, ccy) == ("ifrs-full", "CAD")
    assert b["quarterly"]["income"][es.date(2025, 6, 30)] == {"revenue": 41531000, "net_income": -9e6, "eps_basic": -0.97}
    a = es._answer_from_doc(POWB, 1)
    assert a["state"] == es.OK and a["currency"] == "CAD" and a["taxonomy"] == "ifrs-full"


def test_the_newer_taxonomy_wins():
    # BRNX: IFRS to 2023, US-GAAP since
    d = doc(ifrs_full={"Revenue": {"USD": [f("2022-07-01", "2023-06-30", 9, "20-F", "2023-10-01")]}},
            us_gaap={"Revenues": {"USD": [f("2025-01-01", "2025-12-31", 5, "20-F", "2026-04-01")]}})
    assert built(d)[0] == ("us-gaap", "USD")


def half_year(year, h1, fy, h1_filed=None, fy_filed=None, form="6-K"):
    return [f(f"{year}-01-01", f"{year}-06-30", h1, form, h1_filed or f"{year}-09-15"),
            f(f"{year}-01-01", f"{year}-12-31", fy, "20-F", fy_filed or f"{year + 1}-04-20")]


def test_foreign_quarters_that_stopped_give_way_to_the_halves_after_them():
    # BTCT: 6-K quarters to 2024, then a 2025 half and year
    q = [f(f"2024-{m:02d}-01", e, 10 + i, "6-K", "2025-01-30")
         for i, (m, e) in enumerate(((1, "2024-03-31"), (4, "2024-06-30"), (7, "2024-09-30"), (10, "2024-12-31")))]
    d = doc(us_gaap={"Revenues": {"USD": q + half_year(2025, 5731000, 14041000)
                                  + [f("2024-01-01", "2024-12-31", 46, "20-F", "2025-04-20")]}})
    _r, b = built(d)
    assert b["period_months"] == 6
    assert b["quarterly"]["income"][es.date(2025, 12, 31)] == {"revenue": 14041000 - 5731000}


def test_a_foreign_year_holding_two_quarters_is_read_by_halves():
    # NBP: a third quarter and a year (fourth = year less nine months), and a first half
    rows = [f("2025-07-01", "2025-09-30", 3, "6-K", "2025-11-30"), f("2025-01-01", "2025-09-30", 9, "6-K", "2025-11-30"),
            *half_year(2025, 6, 13)]
    _r, b = built(doc(us_gaap={"Revenues": {"USD": rows}}))
    assert b["period_months"] == 6 and b["quarterly"]["income"][es.date(2025, 12, 31)] == {"revenue": 7}


def test_a_new_us_listing_keeps_its_quarters():
    # a 10-K year and the two quarters around it: not a foreign filer, so its quarters stand
    rows = [f("2025-07-01", "2025-09-30", 3, "10-Q", "2025-11-10"), f("2025-01-01", "2025-09-30", 9, "10-Q", "2025-11-10"),
            f("2025-01-01", "2025-12-31", 13, "10-K", "2026-03-01")]
    _r, b = built(doc(us_gaap={"Revenues": {"USD": rows}}))
    assert b["period_months"] == 3 and b["quarterly"]["income"][es.date(2025, 12, 31)] == {"revenue": 4}


def test_halves_that_stopped_give_way_to_the_years():
    # TSM under IFRS: halves to 2021, years to 2024
    rows = half_year(2021, 7, 15) + [f(f"{y}-01-01", f"{y}-12-31", 20 + y, "20-F", f"{y + 1}-04-20") for y in (2022, 2023, 2024)]
    (tax, ccy), b = built(doc(ifrs_full={"Revenue": {"TWD": rows}}))
    assert (tax, ccy) == ("ifrs-full", "TWD")
    assert b["period_months"] == 12 and max(b["quarterly"]["income"]) == es.date(2024, 12, 31)


def test_a_restated_year_makes_no_second_half():
    # NAAS: the 2024 20-F cut 2023's sales from 320M to 233M; 2024's first half was filed before it
    restated = [f("2023-01-01", "2023-12-31", 320078000, "20-F", "2024-05-09"),
                f("2024-01-01", "2024-06-30", 187930000, "6-K", "2024-08-15"),
                f("2023-01-01", "2023-12-31", 233363000, "20-F", "2025-07-09"),
                f("2024-01-01", "2024-12-31", 200976000, "20-F", "2025-07-09")]
    _r, b = built(doc(ifrs_full={"Revenue": {"CNY": restated}}))
    # no second half, so the half stops before the newest year: the years are the periods
    assert b["period_months"] == 12
    assert b["quarterly"]["income"][es.date(2024, 12, 31)] == {"revenue": 200976000}
    # with a line that was not restated the halves stand, and the restated one has no second half
    profit = half_year(2024, -5e6, -9e6, h1_filed="2024-08-15", fy_filed="2025-07-09")
    _r, b = built(doc(ifrs_full={"Revenue": {"CNY": restated}, "ProfitLoss": {"CNY": profit}}))
    assert b["period_months"] == 6
    assert b["quarterly"]["income"][es.date(2024, 12, 31)] == {"net_income": -9e6 + 5e6}
    # the same filings without the restatement: the second half is the year less the first
    kept = [r for r in restated if r["val"] != 233363000] + [f("2023-01-01", "2023-12-31", 320078000, "20-F", "2025-07-09")]
    _r, b = built(doc(ifrs_full={"Revenue": {"CNY": kept}}))
    assert b["quarterly"]["income"][es.date(2024, 12, 31)] == {"revenue": 200976000 - 187930000}


# ── the record ──────────────────────────────────────────────────────────────
def _whole_build(monkeypatch, filed_ccy, profile_ccy, estimates):
    from api.services import annual_financials as af
    from api.services import earnings_estimates as ee
    from api.services import earnings_table as et
    years = [("2025-09-30", 106909244.0, -1.86), ("2024-09-30", 87679104.0, 0.37), ("2023-09-30", 83996443.0, 0.32)]
    monkeypatch.setattr(fs, "get_statements", lambda s: {
        "meta": {"source": "SEC EDGAR", "period_months": 12, "fiscal_year_end": "09-30", "currency": filed_ccy},
        "income": {"quarterly": [{"period": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in years],
                   "annual": [{"period": e, "values": {"revenue": r, "eps_diluted": x}} for e, r, x in years]}})
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **kw: [])
    monkeypatch.setattr(et, "_forward_quarters", lambda *a, **kw: [dict(e) for e in estimates])
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: [])
    monkeypatch.setattr(ei, "_held", lambda s: None)
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: profile_ccy)
    monkeypatch.setattr(ei, "_quarters_from_estimates", lambda s, cal: {})
    return ei._build("JEM")


EST = [{"fiscal_year": 2026, "fiscal_quarter": 4, "period_end": "2026-09-30", "label": "FY2026 Q4",
        "eps_estimate": 0.5, "revenue_estimate": 15e6, "report_date": "2027-01-20"}]


def test_the_record_is_labelled_in_the_filed_currency(monkeypatch):
    out = _whole_build(monkeypatch, "HKD", None, [])
    assert out["currency"] == "HKD" and out["quarters_currency"] == "HKD"
    assert [q["revenue_actual"] for q in out["quarters"] if q.get("reported")][0] == 106909244.0
    # a profile quoting the listing's dollars does not relabel figures filed in Hong Kong dollars
    assert _whole_build(monkeypatch, "HKD", "USD", [])["quarters_currency"] == "HKD"


def test_estimates_in_an_unconfirmed_currency_are_not_set_beside_filed_ones(monkeypatch):
    # dollar-sized estimates beside Hong Kong dollar history: growth across them would be the exchange rate
    assert _whole_build(monkeypatch, "HKD", None, EST)["estimates"] == []
    assert _whole_build(monkeypatch, "HKD", "USD", EST)["estimates"] == []
    # the profile confirms the filings' currency: the estimates are in it
    assert len(_whole_build(monkeypatch, "HKD", "HKD", EST)["estimates"]) == 1
    # a dollar filer is untouched
    assert len(_whole_build(monkeypatch, "USD", None, EST)["estimates"]) == 1


def test_the_annual_widget_takes_dollar_filings_only(monkeypatch):
    from api.services import annual_financials as af
    a = es._answer_from_doc(JEM, 1)
    monkeypatch.setattr(es, "snapshot", lambda t, wait_s=0: a)
    assert af._annual_actuals_from_edgar("JEM") == {}
    usd = {**a, "currency": "USD"}
    monkeypatch.setattr(es, "snapshot", lambda t, wait_s=0: usd)
    assert af._annual_actuals_from_edgar("JEM")[2025]["sales"] == 106909244

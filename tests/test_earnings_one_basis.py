"""A year, its estimate and its growth on one basis; and the facts beside them."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import earnings_intel as ei
from api.services import fundamentals_snapshot_store as store


def qs(fy, eps, rev=10.0, basis="consensus_comparable"):
    return [{"fiscal_year": fy, "fiscal_quarter": i + 1, "eps_actual": e, "revenue_actual": rev, "eps_basis": basis}
            for i, e in enumerate(eps)]


def year(fy, eps, est=False, rev=40.0):
    return {"fiscal_year": fy, "label": f"FY{fy}", "estimate": est, "eps": eps, "revenue": rev,
            "eps_yoy_pct": 205.0, "eps_yoy_note": None, "rev_yoy_pct": None, "rev_yoy_note": None, "yoy_basis": "vs_actual"}


def test_an_estimate_grows_on_the_adjusted_year_not_the_filed_one():
    """AMD, 2026-12-10: 2.65 filed, 4.17 adjusted, 8.08 expected, shown as +205%."""
    a = {"reported": [year(2025, 2.65), year(2024, 1.00)], "estimates": [year(2026, 8.08, True)]}
    ei._one_basis(a, qs(2025, [.96, .48, 1.2, 1.53]) + qs(2024, [.62, .69, .92, 1.09]))
    assert a["reported"][0]["eps"] == 4.17 and a["reported"][0]["eps_gaap"] == 2.65
    assert round(a["estimates"][0]["eps_yoy_pct"]) == 94
    assert round(a["reported"][0]["eps_yoy_pct"]) == 26


@pytest.mark.parametrize("quarters", [
    qs(2025, [1, 1, 1]),                                             # one is missing
    qs(2025, [1, 1, 1, None]),
    qs(2025, [1, 1, 1, 1], basis="gaap_diluted"),
    qs(2025, [1, 1, 1]) + qs(2025, [1], basis="gaap_diluted"),
])
def test_a_year_we_cannot_add_up_keeps_the_filed_figure_and_claims_no_growth(quarters):
    a = {"reported": [year(2025, 2.65)], "estimates": [year(2026, 8.08, True)]}
    ei._one_basis(a, quarters)
    assert a["reported"][0]["eps"] == 2.65 and "eps_gaap" not in a["reported"][0]
    # Nothing says what the estimate's basis is against a GAAP year.
    assert a["estimates"][0]["eps_yoy_pct"] is None and a["estimates"][0]["eps_yoy_note"] == "basis_differs"


def test_a_year_that_has_been_reported_is_not_an_estimate():
    a = {"reported": [year(2025, 4.0)], "estimates": [year(2027, 9.0, True), year(2026, 8.0, True)]}
    ei._one_basis(a, qs(2026, [2, 2, 2, 2.5], rev=11.0))
    assert [r["fiscal_year"] for r in a["reported"]] == [2026, 2025]
    assert a["reported"][0]["eps"] == 8.5 and a["reported"][0]["revenue"] == 44 and not a["reported"][0]["estimate"]
    assert [r["fiscal_year"] for r in a["estimates"]] == [2027]


def test_a_held_year_is_not_taken_for_the_filed_one():
    held = {**year(2025, 4.17), "eps_gaap": 2.65}
    a = {"reported": [held], "estimates": []}
    ei._one_basis(a, qs(2025, [.96, .48, 1.2, 1.53]))
    assert held["eps"] == 4.17 and held["eps_gaap"] == 2.65


def test_a_growth_rate_never_crosses_from_one_basis_to_the_other():
    r = [{**year(2025, 8.0), "eps_basis": "consensus_comparable"}, {**year(2022, 1.0), "eps_basis": "gaap"}]
    assert ei._growth_rates(r)["eps_cagr_3y_pct"] is None
    r[1]["eps_basis"] = "consensus_comparable"
    assert ei._growth_rates(r)["eps_cagr_3y_pct"] == 100.0            # control


def test_strong_quarters_are_counted_until_one_is_not():
    q = lambda p, n=None: {"reported": True, "eps_yoy_pct": p, "eps_yoy_note": n, "rev_yoy_pct": 5}
    assert ei._summarize([q(30), q(25), q(24), q(90)], [])["eps_25_quarters"] == 2
    assert ei._summarize([q(30), q(60, "loss_narrowing"), q(90)], [])["eps_25_quarters"] == 1
    assert ei._summarize([q(30)], [])["rev_25_quarters"] is None


@pytest.fixture
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))
    monkeypatch.delenv("ESTIMATE_HISTORY_ENABLED", raising=False)


def est(v, **kw):
    return {"fiscal_year": 2027, "fiscal_quarter": 1, "period_end": "2027-01-31", "eps_estimate": v, **kw}


def test_an_estimate_remembers_where_it_was(disk):
    ei._add_revisions("AAA", [est(1.0)], date(2026, 9, 10))
    ei._add_revisions("AAA", [est(1.5)], date(2026, 11, 10))
    e = est(2.0)
    ei._add_revisions("AAA", [e], date(2026, 12, 10))
    assert e["eps_30d"] == 1.5 and e["eps_90d"] == 1.0
    e = est(2.0)
    ei._add_revisions("BBB", [e], date(2026, 12, 10))
    assert "eps_30d" not in e                                        # never read before: nothing is claimed
    e = est(2.5)
    ei._add_revisions("BBB", [e], date(2026, 12, 20))
    assert "eps_30d" not in e                                        # ten days ago is not thirty


def test_a_converted_estimate_leaves_no_trail(disk):
    ei._add_revisions("TSM", [est(1.0, converted=True)], date(2026, 11, 10))
    assert store.get(ei._TRAIL, "TSM") is None


def test_return_on_equity_is_on_the_years_average():
    from api.services.fiscal_calendar import FiscalCalendar
    cal = FiscalCalendar(["2024-12-31", "2025-12-31"])
    inc = [{"period": "2025-12-31", "values": {"revenue": 100.0, "net_income": 30.0}}]
    bal = lambda a, b: [{"period": "2025-12-31", "values": {"equity": a}}, {"period": "2024-12-31", "values": {"equity": b}}]
    r = [{"fiscal_year": 2025}]
    ei._annual_detail(r, {"income": {"annual": inc}, "balance": {"annual": bal(200.0, 100.0)}}, cal)
    assert r[0]["roe_pct"] == 20.0
    r = [{"fiscal_year": 2025}]
    ei._annual_detail(r, {"income": {"annual": inc}, "balance": {"annual": bal(200.0, -5.0)}}, cal)
    assert "roe_pct" not in r[0]


def test_no_figure_from_yahoo_reaches_the_record(monkeypatch):
    """Register T-73: Yahoo's data carries no licence, so it is never a fallback in the earnings record."""
    from api.services import annual_financials as af
    from api.services import earnings_estimates as ee
    from api.services import earnings_table as et
    from api.services import financial_statements as fs
    asked = {}
    monkeypatch.setattr(af, "get_annual_financials", lambda s, **kw: asked.update(annual=kw) or [])
    ei._annual("AAA")
    monkeypatch.setattr(et, "_forward_quarters", lambda s, n, *a, **kw: asked.update(forward=kw) or [])
    ei._forward_quarters("AAA", None, {})
    assert asked == {"annual": {"yahoo": False}, "forward": {"yahoo": False}}
    leg = {"date": "2026-11-05", "date_kind": "report", "quarter": 3, "year": 2026, "eps_actual": 1.0,
           "revenue_actual": 9e8, "eps_estimate": None, "revenue_estimate": None}
    monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **kw: [{**leg, "leg": "yfinance"}] if y == 2026 else [])
    from api.services.fiscal_calendar import FiscalCalendar
    assert ei._quarters_from_estimates("AAA", FiscalCalendar(["2024-12-31", "2025-12-31"])) == {}
    monkeypatch.setattr(fs, "get_statements", lambda s: {"income": {"quarterly": [{"period": "2026-09-30",
                        "values": {"revenue": 9e8, "eps_diluted": 1.0}}], "annual": []}, "meta": {"source": "Yahoo Finance"}})
    monkeypatch.setattr(ei, "_held", lambda s: None)
    monkeypatch.setattr(ei, "_reporting_currency", lambda s: None)
    out = ei._build("AAA")
    assert out["quarters"] == [] and out["meta"]["actuals_source"] is None


def test_annual_figures_ask_yahoo_only_when_allowed(monkeypatch):
    from api.services import annual_financials as af
    monkeypatch.setattr(af, "_annual_actuals_from_fmp", lambda t: {})
    monkeypatch.setattr(af, "_annual_actuals_from_edgar", lambda t: {})
    monkeypatch.setattr(af, "_forward_estimates_fmp", lambda *a: [])
    yahoo = []
    monkeypatch.setattr(af, "_annual_actuals_from_yf", lambda t: yahoo.append("actuals") or {})
    monkeypatch.setattr(af, "_forward_estimates_yf", lambda *a: yahoo.append("estimates") or [])
    monkeypatch.setattr(af, "_annual_rollup_from_quarters", lambda t, ys: {})
    af.get_annual_financials("AAA", yahoo=False)
    assert yahoo == []
    af.get_annual_financials("AAA")
    assert yahoo == ["actuals", "estimates"]


def test_the_forward_quarters_leave_yahoo_out_when_asked(monkeypatch):
    from api.services import earnings_table as et
    monkeypatch.setattr(et, "_fmp_forward_quarters", lambda *a, **kw: [])
    monkeypatch.setattr(et, "_next_earnings", lambda t: None)
    asked = []
    monkeypatch.setattr(et, "_yf_forward_quarters", lambda t, n: asked.append(t) or [{"eps_estimate": 1.0}])
    monkeypatch.setattr(et, "_stamp_next_report_date", lambda t, rows, now=None: rows)
    assert et._forward_quarters("AAA", 4, yahoo=False) == [] and asked == []
    assert et._forward_quarters("AAA", 4) and asked == ["AAA"]


def test_a_half_year_cut_in_two_is_not_two_quarters():
    """ABLV, 2026-12-10: the statements feed gave Q3 and Q4 the same EPS and sales, the half year halved."""
    row = lambda fq, eps, rev, basis="gaap_diluted": {"fiscal_year": 2025, "fiscal_quarter": fq, "eps_actual": eps,  # noqa: E731
                                                      "revenue_actual": rev, "eps_basis": basis}
    m = {(2025, 4): row(4, -0.03, 29e6), (2025, 3): row(3, -0.03, 29e6), (2025, 2): row(2, -0.01, 23e6),
         (2025, 1): row(1, -0.01, 24e6)}
    ei._drop_halves(m)
    assert set(m) == {(2025, 2), (2025, 1)}
    def year():
        m = {(y, q): {**row(q, round(0.1 * q + y - 2025, 2), q * 1e8 + (y - 2020) * 1e7), "fiscal_year": y} for y in (2024, 2025, 2026) for q in (1, 2, 3, 4)}
        return m
    for case in (                     # (2025, q) is EPS 0.1q and sales q x 100M + 50M before each case
        {(2025, 2): dict(eps_actual=0.1, revenue_actual=1.5e8, eps_basis="consensus_comparable")},   # a report
        {(2025, 2): dict(eps_actual=0.1, revenue_actual=1.5e8), (2025, 1): dict(eps_basis="consensus_comparable")},
        {(2025, 3): dict(eps_actual=0.2, revenue_actual=2.5e8)},         # Q3 and Q2 are in two halves
        {(2025, 2): dict(revenue_actual=1.5e8)},                         # the sales alone repeat
    ):
        m = year()
        for k, v in case.items():
            m[k] = {**m[k], **v}
        ei._drop_halves(m)
        assert len(m) == 12, case


def test_estimates_from_before_a_split_are_put_on_the_actuals_basis():
    """AMCR, 2026-12-10: after its 1-for-5 the old quarters read $0.80 against $0.16, a "+400%" beat."""
    def q(a, e, ra=100.0, re_=100.0):
        return {"eps_basis": "consensus_comparable", "eps_actual": a, "eps_estimate": e, "eps_low": e,
                "revenue_actual": ra, "revenue_estimate": re_}
    qs = [q(0.95, 0.96), q(1.23, 1.19), q(0.96, 0.957), q(0.86, 0.83), q(0.8, 0.16), q(0.8, 0.1637), q(1.05, 0.2047)]
    ei._split_basis(qs)
    assert [x["eps_estimate"] for x in qs[:4]] == [0.96, 1.19, 0.957, 0.83]
    assert [round(x["eps_estimate"], 3) for x in qs[4:]] == [0.8, 0.819, 1.023]
    assert qs[4]["eps_low"] == qs[4]["eps_estimate"] and qs[4]["estimate_split_adjusted"] == 5


@pytest.mark.parametrize("old", [
    [(0.8, 0.16), (0.8, 0.1637)],                           # two quarters are not a run
    [(0.8, 0.16), (0.8, 0.30), (1.05, 0.2047)],             # not one ratio
    [(0.8, 0.16, 100.0, 300.0), (0.8, 0.1637), (1.05, 0.2047)],   # sales a third of the estimate: not a split
    "all",                                                  # every quarter at one ratio: nothing to tell it from
    "one",                                                  # one newer quarter is too little to tell it from
])
def test_no_split_is_read_where_the_record_does_not_show_one(old):
    def q(a, e, ra=100.0, re_=100.0):
        return {"eps_basis": "consensus_comparable", "eps_actual": a, "eps_estimate": e,
                "revenue_actual": ra, "revenue_estimate": re_}
    if old == "one":
        qs = [q(0.95, 0.96), q(0.8, 0.16), q(0.8, 0.1637), q(1.05, 0.2047)]
    elif old == "all":
        qs = [q(0.8, 0.16), q(0.85, 0.17), q(0.9, 0.18), q(0.8, 0.16), q(1.0, 0.2)]
    else:
        qs = [q(0.95, 0.96), q(1.23, 1.19), q(0.96, 0.957)] + [q(*o) for o in old]
    before = [x["eps_estimate"] for x in qs]
    ei._split_basis(qs)
    assert [x["eps_estimate"] for x in qs] == before

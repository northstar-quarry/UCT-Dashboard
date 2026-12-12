"""Quarters land in the quarter they belong to, in one currency, on one EPS basis.

Every case here was on screen on 2026-12-10: MMC/BK/SNDK/COST printed one quarter under two
labels, NVDA lost its revenue to Finnhub's EPS-only row, MU carried two different estimates for
one quarter, and TSM showed $4.60 of history above an "estimate" of 161.40.
"""
from __future__ import annotations

import pytest

from api.services import annual_financials as af
from api.services import earnings_intel as ei
from api.services.fiscal_calendar import FiscalCalendar

DEC = FiscalCalendar(["2023-12-31", "2024-12-31", "2025-12-31"],
                     ["2026-06-30", "2026-03-31", "2025-12-31", "2025-09-30"])
NVDA = FiscalCalendar(["2024-01-31", "2025-01-31", "2026-01-31"])
MU = FiscalCalendar(["2024-08-31", "2025-08-31", "2026-08-31"])


def _leg(date, kind, leg, eps, rev=None, est=None, q=1):
    return {"date": date, "date_kind": kind, "leg": leg, "quarter": q, "year": 2026,
            "eps_actual": eps, "eps_estimate": est, "revenue_actual": rev, "revenue_estimate": None}


@pytest.fixture
def years(monkeypatch):
    def put(rows):
        from api.services import earnings_estimates as ee
        done = []

        def fake(sym, year, **kw):
            if done:
                return []
            done.append(1)
            return rows
        monkeypatch.setattr(ee, "get_year_earnings", fake)
    return put


def test_a_period_end_is_placed_on_its_own_quarter_not_the_one_before(years):
    years([_leg("2026-06-30", "period_end", "fmp-income", 2.63, 7_404e6)])
    got = ei._quarters_from_estimates("MMC", DEC)
    assert set(got) == {(2026, 2)}
    row = got[(2026, 2)]
    assert row["report_date"] is None                 # a period end is not an announcement
    assert row["eps_basis"] == "gaap" and row["source"] == "fmp-statement"


def test_an_announcement_date_still_goes_through_the_report_lag(years):
    years([_leg("2026-07-16", "report", "fmp", 2.72, 6_974e6, 2.67)])
    got = ei._quarters_from_estimates("MMC", DEC)
    assert set(got) == {(2026, 2)} and got[(2026, 2)]["report_date"] == "2026-07-16"


def test_fmps_row_beats_finnhubs_for_one_quarter_whichever_comes_first(years):
    fmp = _leg("2026-11-18", "report", "fmp", 2.68, 115_844e6, 2.49, q=3)
    fh = _leg("2026-12-31", "calendar_quarter_end", "finnhub", 2.68, None, 2.5252, q=4)
    for order in ([fmp, fh], [fh, fmp]):
        years([dict(r) for r in order])
        got = ei._quarters_from_estimates("NVDA", NVDA)
        assert set(got) == {(2027, 3)}
        assert got[(2027, 3)]["revenue_actual"] == 115_844e6
        assert got[(2027, 3)]["eps_estimate"] == 2.49
        assert got[(2027, 3)]["report_date"] == "2026-11-18"


def test_the_better_leg_wins_even_when_only_the_other_has_consensus(years):
    fmp = _leg("2026-11-18", "report", "fmp", 2.68, 115_844e6, None, q=3)
    fh = _leg("2026-12-31", "calendar_quarter_end", "finnhub", 2.68, None, 2.5252, q=4)
    for order in ([fmp, fh], [fh, fmp]):
        years([dict(r) for r in order])
        row = ei._quarters_from_estimates("NVDA", NVDA)[(2027, 3)]
        assert row["revenue_actual"] == 115_844e6      # FMP's row, with its revenue
        assert row["eps_estimate"] == 2.5252           # and the consensus for the same actual


def test_a_consensus_for_a_different_actual_is_not_borrowed(years):
    years([_leg("2026-11-18", "report", "fmp", 2.68, 115_844e6, None, q=3),
           _leg("2026-12-31", "calendar_quarter_end", "finnhub", 2.40, None, 2.5252, q=4)])
    assert ei._quarters_from_estimates("NVDA", NVDA)[(2027, 3)]["eps_estimate"] is None


def test_a_finnhub_row_for_a_calendar_filer_is_not_a_quarter_early(years):
    years([_leg("2026-06-30", "calendar_quarter_end", "finnhub", 2.63, None, 2.6)])
    got = ei._quarters_from_estimates("MMC", DEC)
    assert set(got) == {(2026, 2)} and got[(2026, 2)]["report_date"] is None


@pytest.mark.parametrize("cal,when,expect", [
    (DEC, "2026-06-30", (2026, 2)),      # a calendar filer's own quarter end
    (NVDA, "2026-12-31", (2027, 3)),     # 31 Oct closes inside Oct-Dec
    (MU, "2026-09-30", (2026, 4)),       # 31 Aug closes inside Jul-Sep
    (MU, "2026-06-30", (2026, 3)),       # 31 May closes inside Apr-Jun
])
def test_finnhubs_calendar_quarter_end_names_the_fiscal_quarter_inside_it(cal, when, expect):
    got = cal.quarter_for_calendar_quarter_end(when)
    assert (got["fiscal_year"], got["fiscal_quarter"]) == expect


def test_a_year_end_dated_days_late_is_q4_not_a_days_long_q1():
    got = MU.resolve("2026-09-03")
    assert (got["fiscal_year"], got["fiscal_quarter"]) == (2026, 4)
    nov = MU.resolve("2026-11-30")       # control: a real Q1 is still Q1
    assert (nov["fiscal_year"], nov["fiscal_quarter"]) == (2027, 1)


def _forward(monkeypatch, rows):
    from api.services import earnings_table as et
    asked = []

    def fake(sym, limit, *a, **k):
        asked.append(limit)
        return rows[:limit]
    monkeypatch.setattr(et, "_forward_quarters", fake)
    return asked


def test_forward_quarters_survive_the_reported_rows_the_feed_opens_with(monkeypatch):
    rows = [{"period_end": p, "eps_estimate": e, "rev_estimate": 1e9} for p, e in (
        ("2026-06-30", 1.0), ("2026-09-30", 1.1), ("2026-12-31", 1.2), ("2027-03-31", 1.3),
        ("2027-06-30", 1.4), ("2027-09-30", 1.5), ("2027-12-31", 1.6))]
    _forward(monkeypatch, rows)
    got = ei._forward_quarters("X", DEC, {(2026, 3): {}, (2026, 1): {}})
    # (2026, 2) has no actual but sits BEHIND the newest report: a hole, never a forecast.
    assert [(r["fiscal_year"], r["fiscal_quarter"]) for r in got] == [
        (2026, 4), (2027, 1), (2027, 2), (2027, 3), (2027, 4)]


def test_one_estimate_per_quarter(monkeypatch):
    _forward(monkeypatch, [{"period_end": "2026-11-30", "eps_estimate": 38.27, "rev_estimate": 1e9},
                           {"period_end": "2026-12-03", "eps_estimate": 31.77, "rev_estimate": 1e9}])
    got = ei._forward_quarters("MU", MU, {(2026, 4): {}})
    assert [(r["label"], r["eps_estimate"]) for r in got] == [("FY2027 Q1", 38.27)]


def _rows(**kw):
    return {(2026, q): {"revenue_actual": r, "eps_actual": e} for q, (r, e) in kw["qs"].items()}


def test_estimates_in_the_statements_currency_are_brought_onto_the_historys():
    t1 = _rows(qs={2: (40.2e9, 4.22), 3: (46.06e9, 4.60)})                # USD per ADR
    t2 = _rows(qs={2: (1266e9, 133.0), 3: (1451e9, 145.0)})              # TWD
    scale = ei._history_scale(t1, t2)
    assert scale and 31 < scale["rev"] < 32
    est = [{"revenue_estimate": 1500e9, "eps_estimate": 161.4}]
    assert ei._rescale_estimates(est, scale, t1) is True
    assert est[0]["converted"] is True
    assert 46e9 < est[0]["revenue_estimate"] < 49e9
    assert 4.8 < est[0]["eps_estimate"] < 5.5


def test_a_same_currency_company_is_never_rescaled():
    t = _rows(qs={2: (40e9, 2.0), 3: (41e9, 2.1)})
    off = _rows(qs={2: (44e9, 1.6), 3: (40e9, 1.7)})      # GAAP vs adjusted, bank revenue definitions
    assert ei._history_scale(t, off) is None
    est = [{"revenue_estimate": 45e9, "eps_estimate": 2.2}]
    assert ei._rescale_estimates(est, None, t) is False and est[0]["eps_estimate"] == 2.2


@pytest.mark.parametrize("ratio,currency,foreign", [
    (2.3, "USD", False),     # Goldman: gross statement revenue over net
    (2.3, None, False),      # currency unread: an accounting gap is the likelier story
    (31.5, None, True), (31.5, "TWD", True), (7.1, "CNY", True),
])
def test_a_revenue_gap_is_an_exchange_rate_only_for_a_foreign_filer(ratio, currency, foreign):
    assert ei._foreign_enough(ratio, currency) is foreign


def test_an_estimate_already_in_the_historys_currency_is_left_alone():
    t1 = _rows(qs={3: (46.06e9, 4.60)})
    est = [{"revenue_estimate": 47e9, "eps_estimate": 4.9}]
    assert ei._rescale_estimates(est, {"rev": 31.5, "eps": 31.5}, t1) is False
    assert est[0]["eps_estimate"] == 4.9


def test_annual_eps_is_the_diluted_figure(monkeypatch):
    monkeypatch.setattr(af.fmp_client, "body_or_none",
                        lambda *a, **k: [{"date": "2025-12-31", "eps": 2.0, "epsDiluted": 1.9, "revenue": 10.0},
                                         {"date": "2024-12-31", "eps": 1.5, "revenue": 9.0}])
    got = af._annual_actuals_from_fmp("X")
    assert got[2025]["eps"] == 1.9
    assert got[2024]["eps"] == 1.5        # no diluted figure: the basic one, as before

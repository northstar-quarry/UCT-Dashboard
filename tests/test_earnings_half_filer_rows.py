"""A company that files halves and reports every quarter: one report in one quarter, and a half
year's figure never shown as a quarter's."""
from api.services import earnings_intel as ei
from api.services.fiscal_calendar import FiscalCalendar

ARGX = FiscalCalendar(["2023-12-31", "2024-12-31", "2025-12-31"],
                      ["2026-09-30", "2026-06-30", "2025-12-31", "2025-06-30", "2024-12-31", "2024-06-30"])
RIO = FiscalCalendar(["2023-12-31", "2024-12-31", "2025-12-31"],
                     ["2026-06-30", "2025-12-31", "2025-06-30", "2024-12-31"])


def row(fy, fq, rd, eps, est, rev=None):
    return {"fiscal_year": fy, "fiscal_quarter": fq, "report_date": rd, "eps_actual": eps,
            "eps_estimate": est, "revenue_actual": rev}


def test_the_same_report_placed_twice_keeps_the_dated_one():
    rows = {(2026, 1): row(2026, 1, "2026-05-07", 5.9, 5.16), (2025, 4): row(2025, 4, None, 5.9, 5.16)}
    ei._drop_misplaced_copies(rows)
    assert list(rows) == [(2026, 1)]


def test_a_dateless_quarter_with_its_own_figures_stays():
    rows = {(2026, 2): row(2026, 2, "2026-07-30", 7.8, 7.44), (2026, 3): row(2026, 3, None, 7.8, 8.23),
            (2025, 4): row(2025, 4, None, 5.9, None)}
    ei._drop_misplaced_copies(rows)
    assert set(rows) == {(2026, 2), (2026, 3), (2025, 4)}


def test_a_held_quarter_never_returns_beside_its_report_placed_elsewhere():
    tier1 = {(2026, 1): {**row(2026, 1, "2026-05-07", 5.9, 5.16), "eps_basis": "consensus_comparable", "_rank": 0},
             (2025, 4): {**row(2025, 4, None, 5.9, None), "eps_basis": "consensus_comparable", "_rank": 1}}
    held = {"quarters": [{**row(2025, 4, "2026-05-07", 5.9, 5.16, 3.2e9), "eps_basis": "consensus_comparable",
                          "revenue_estimate": 1.4e9}]}
    ei._hold_quarters(tier1, held)
    assert tier1[(2025, 4)].get("report_date") is None and tier1[(2025, 4)].get("revenue_actual") is None


def tier2_row(pe, rev, eps):
    return {"period_end": pe, "revenue_actual": rev, "eps_actual": eps}


def test_a_half_is_no_quarter_and_its_total_is_not_the_quarter_s():
    tier1 = {(2026, 2): row(2026, 2, "2026-07-30", 7.8, 7.44, 2.815e9), (2026, 1): row(2026, 1, "2026-05-07", 5.9, 5.16)}
    tier2 = {(2026, 2): tier2_row("2026-06-30", 2.8158e9, 12.1), (2026, 3): tier2_row("2026-09-30", 1.721e9, 7.8),
             (2025, 2): tier2_row("2025-06-30", 1.77e9, 6.32)}
    ei._drop_half_figures(tier1, tier2, ARGX)
    assert set(tier2) == {(2026, 3)}                                    # the September quarter is a quarter
    assert tier1[(2026, 2)]["revenue_actual"] is None and tier1[(2026, 2)]["revenue_note"] == "half_year_figure"
    assert tier1[(2026, 2)]["eps_actual"] == 7.8                        # EPS was not the half's


def test_a_quarter_s_own_figure_beside_a_half_stays():
    tier1 = {(2025, 2): row(2025, 2, "2025-07-31", 3.1, 2.9, 0.95e9), (2025, 1): row(2025, 1, "2025-05-08", 2.58, 2.32)}
    tier2 = {(2025, 2): tier2_row("2025-06-30", 1.77e9, 6.32)}
    ei._drop_half_figures(tier1, tier2, ARGX)
    assert tier1[(2025, 2)]["revenue_actual"] == 0.95e9 and tier1[(2025, 2)]["eps_actual"] == 3.1
    assert "revenue_note" not in tier1[(2025, 2)]


def test_a_company_that_reports_by_the_half_keeps_its_halves():
    tier1 = {(2026, 2): row(2026, 2, "2026-07-28", 4.21, 4.09, 31.03e9)}
    tier2 = {(2026, 2): tier2_row("2026-06-30", 31.03e9, 4.21)}
    ei._drop_half_figures(tier1, tier2, RIO)
    assert tier2 and tier1[(2026, 2)]["revenue_actual"] == 31.03e9


def test_a_quarterly_filer_is_untouched():
    q = FiscalCalendar(["2024-12-31", "2025-12-31"], ["2026-06-30", "2026-03-31", "2025-12-31", "2025-09-30"])
    tier1 = {(2026, 1): row(2026, 1, "2026-05-07", 1.0, 0.9, 5e8)}
    tier2 = {(2026, 1): tier2_row("2026-03-31", 5e8, 1.0)}
    ei._drop_half_figures(tier1, tier2, q)
    assert tier2 and tier1[(2026, 1)]["revenue_actual"] == 5e8

"""A company that files halves and reports every quarter: each report on its own quarter, and sales
that measure something else carry no surprise."""
from datetime import date

from api.services import earnings_intel as ei
from api.services.fiscal_calendar import FiscalCalendar

# ARGX: statements at June and December only (and its first 10-Q, September 2026); results every quarter.
ARGX = FiscalCalendar(["2023-12-31", "2024-12-31", "2025-12-31"],
                      ["2026-09-30", "2026-06-30", "2025-12-31", "2025-06-30", "2024-12-31", "2024-06-30"])
QUARTERLY = FiscalCalendar(["2024-12-31", "2025-12-31"],
                           ["2026-09-30", "2026-06-30", "2026-03-31", "2025-12-31", "2025-09-30", "2025-06-30"])


def at(cal, report):
    p = cal.period_end_for_report(report)
    return p["period_end"], p["fiscal_year"], p["fiscal_quarter"]


def test_a_may_report_is_the_march_quarter_not_the_december_half():
    assert at(ARGX, "2026-05-07") == ("2026-03-31", 2026, 1)
    assert at(ARGX, "2025-10-30") == ("2025-09-30", 2025, 3)
    assert at(ARGX, "2025-05-08") == ("2025-03-31", 2025, 1)


def test_the_half_s_own_report_stays_on_the_half():
    assert at(ARGX, "2026-07-30") == ("2026-06-30", 2026, 2)
    assert at(ARGX, "2026-02-26") == ("2025-12-31", 2025, 4)


def test_a_quarterly_filer_reporting_late_keeps_its_filed_quarter():
    # A 10-K 105 days after the year: the March quarter is not reported 15 days after it closed.
    late = FiscalCalendar(["2024-12-31", "2025-12-31"], ["2025-12-31", "2025-09-30", "2025-06-30", "2025-03-31"])
    assert at(late, "2026-04-15") == ("2025-12-31", 2025, 4)
    # 115 days after December, 25 after March: a quarterly filer's late 10-K, still December's.
    assert at(late, "2026-04-25") == ("2025-12-31", 2025, 4)


def test_a_late_report_from_a_half_filer_without_a_quarter_s_lag_stays():
    # 112 days after December and only 12 after March: the March quarter cannot be out yet.
    assert at(ARGX, "2026-04-12") == ("2025-12-31", 2025, 4)


def test_quarterly_filers_are_untouched():
    assert at(QUARTERLY, "2026-05-07") == ("2026-03-31", 2026, 1)
    assert at(QUARTERLY, "2026-02-12") == ("2025-12-31", 2025, 4)


def test_half_filer_detection():
    assert ARGX._files_halves() and not QUARTERLY._files_halves()


def test_sales_this_far_from_the_forecast_carry_no_surprise():
    assert ei._other_definition(3.2e9, 1.45e9)          # ARGX's half year against a quarter's estimate
    assert ei._other_definition(0.5e9, 1.0e9)
    assert not ei._other_definition(1.6e9, 1.0e9)       # a big beat is still a beat
    assert not ei._other_definition(0.62e9, 1.0e9)
    assert not ei._other_definition(None, 1e9) and not ei._other_definition(1e9, None)

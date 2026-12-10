"""Every report in its own quarter. Each case was on screen on 2026-12-10."""
import pytest

from api.services import earnings_estimates as ee
from api.services import earnings_intel as ei
from api.services.fiscal_calendar import FiscalCalendar

# Costco: quarters of 12, 12, 12 and 16 weeks.
COST = FiscalCalendar(["2023-08-31", "2024-08-31", "2025-08-31", "2026-08-31"],
                      ["2025-08-31", "2025-11-23", "2026-02-15", "2026-05-10", "2026-08-31"])
DEC = FiscalCalendar(["2023-12-31", "2024-12-31", "2025-12-31"],
                     ["2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"])


@pytest.fixture
def feed(monkeypatch):
    def put(rows, other=()):
        monkeypatch.setattr(ee, "fmp_reports", lambda s: [
            {"date": d, "eps_actual": e, "revenue_actual": 10.0, "eps_estimate": 1.0, "leg": "fmp", "date_kind": "report"}
            for d, e in rows])
        left = list(other)
        monkeypatch.setattr(ee, "get_year_earnings", lambda s, y, **k: [left.pop()] if left else [])
        return lambda cal: {k: r["eps_actual"] for k, r in ei._quarters_from_estimates("X", cal).items()}
    return put


def test_a_report_before_its_filing_is_the_next_quarter_not_the_last_ones(feed):
    got = feed([("2026-05-28", 4.93), ("2026-09-24", 6.6), ("2026-12-10", 4.94)])(COST)
    assert got == {(2026, 3): 4.93, (2026, 4): 6.6, (2027, 1): 4.94}
    row = ei._quarters_from_estimates("X", COST)[(2027, 1)]
    assert row["report_date"] == "2026-12-10" and row["period_end"] == "2026-11-23"


def test_a_quarter_that_is_not_three_months_long_keeps_its_place_in_years_past(feed):
    got = feed([("2025-03-06", 4.02), ("2025-05-29", 4.28), ("2025-09-25", 5.87)])(COST)
    assert got == {(2025, 2): 4.02, (2025, 3): 4.28, (2025, 4): 5.87}


def test_a_late_year_end_report_does_not_take_the_first_quarters_place(feed):
    got = feed([("2025-04-10", 4.0), ("2025-05-15", 1.0), ("2025-08-12", 2.0)])(DEC)
    assert got == {(2024, 4): 4.0, (2025, 1): 1.0, (2025, 2): 2.0}


def test_nothing_is_moved_to_a_quarter_that_has_not_ended(feed):
    # a second row in March is no first-quarter result
    got = feed([("2026-01-28", 4.0), ("2026-03-02", 4.1)])(DEC)
    assert (2026, 1) not in got


def test_finnhubs_copy_of_the_last_result_is_not_the_next_one(feed):
    fh = {"date": "2026-12-31", "date_kind": "calendar_quarter_end", "leg": "finnhub", "eps_actual": 3.91,
          "eps_estimate": 3.89}
    assert feed([("2026-10-28", 3.91)], [fh])(DEC) == {(2026, 3): 3.91}
    assert feed([("2026-10-28", 3.91)], [{**fh, "eps_actual": 4.0}])(DEC) == {(2026, 3): 3.91, (2026, 4): 4.0}


def test_expected_end_changes_nothing_for_month_end_quarters():
    for fy in (2022, 2025, 2028):
        for q in (1, 2, 3, 4):
            assert DEC.expected_end(fy, q) == DEC.quarter_end(fy, q)


# ── FMP's history ───────────────────────────────────────────────────────────
def test_one_row_a_report_and_no_report_lost(monkeypatch):
    def r(d, a, e=None):
        return {"date": d, "epsActual": a, "epsEstimated": e, "revenueActual": None, "revenueEstimated": None}
    rows = [r("2027-02-01", None, 2.0), r("2025-05-15", 1.0), r("2025-04-10", 4.0, 3.0), r("2025-04-12", 4.4), r("bad", 1),
            r("2024-11-10", 9.0), r("2024-11-12", 2.0, 1.9), "x"]
    monkeypatch.setattr(ee, "_raw_history", lambda kind, sym, fetch: rows)
    assert [(x["date"], x["eps_actual"]) for x in ee.fmp_reports("X")] == [
        ("2024-11-10", 2.0), ("2025-04-10", 4.0), ("2025-05-15", 1.0)]


# ── a currency close to the dollar ──────────────────────────────────────────
def tiers(ratio, spread=0.0):
    keys = [(2026, q) for q in (3, 2, 1)]
    return ({k: {"revenue_actual": 100.0, "eps_actual": 10.0} for k in keys},
            {k: {"revenue_actual": 100.0 * (ratio + spread * i), "eps_actual": 10.0 * ratio} for i, k in enumerate(keys)})


@pytest.mark.parametrize("ratio,spread,ccy,foreign", [
    (0.86, 0.0, "EUR", True), (0.86, 0.02, "EUR", True), (1.38, 0.0, "CAD", True),
    (0.86, 0.0, "USD", False), (0.86, 0.0, None, False), (1.01, 0.0, "EUR", False),
    (1.2, 0.0, "EUR", False), (0.86, 0.0, "TWD", False), (0.86, 0.1, "EUR", False), (32.0, 0.0, "TWD", True),
    (1.0, 0.0, "CAD", False)])
def test_when_a_gap_is_an_exchange_rate(ratio, spread, ccy, foreign):
    scale = ei._history_scale(*tiers(ratio, spread))
    assert bool(scale and ei._foreign_enough(scale["rev"], ccy)) is foreign


def test_a_euro_estimate_is_converted_and_an_unknown_one_is_not():
    t1, t2 = tiers(0.8)
    est = [{"revenue_estimate": 88.0, "eps_estimate": 8.0, "eps_low": 7.2}, {"revenue_estimate": 110.0, "eps_estimate": 11.0}]
    ei._rescale_estimates(est, ei._history_scale(t1, t2), t1)
    assert est[0]["revenue_estimate"] == pytest.approx(110) and est[0]["eps_estimate"] == pytest.approx(10)
    assert est[1] == {"revenue_estimate": 110.0, "eps_estimate": 11.0}


def test_one_report_alone_is_placed_by_the_companys_own_quarter_ends(feed):
    assert feed([("2025-05-29", 4.28)])(COST) == {(2025, 3): 4.28}


def test_a_quarter_already_claimed_is_not_taken_over(feed):
    got = feed([("2025-02-20", 3.9), ("2025-04-10", 4.0), ("2025-05-15", 1.0)])(DEC)
    assert got == {(2024, 4): 3.9, (2025, 1): 1.0}


def test_fmps_calendar_sorted_rows_do_not_overrule_its_own_history(feed):
    again = {"date": "2026-12-01", "date_kind": "report", "leg": "fmp", "eps_actual": 9.9, "eps_estimate": 1.0}
    assert feed([("2026-10-28", 3.91)], [again])(DEC) == {(2026, 3): 3.91}
    assert feed([], [again])(DEC) == {(2026, 3): 9.9}             # with no history it is what there is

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


def test_two_quarters_in_a_row_can_report_the_same_eps(feed):
    fh = {"date": "2026-09-30", "date_kind": "calendar_quarter_end", "leg": "finnhub", "eps_actual": 3.91,
          "eps_estimate": 3.89}
    assert feed([("2026-07-28", 3.91)], [fh])(DEC) == {(2026, 2): 3.91, (2026, 3): 3.91}


# Albertsons: quarters of 16, 12, 12 and 12 weeks.
ACI = FiscalCalendar(["2023-02-25", "2024-02-24", "2025-02-22", "2026-02-28"],
                     ["2025-06-14", "2025-09-06", "2025-11-29", "2026-02-28", "2026-06-20", "2026-09-12"])


@pytest.mark.parametrize("end,at", [("2025-06-14", (2025, 1)), ("2025-09-06", (2025, 2)), ("2025-11-29", (2025, 3)),
                                    ("2026-02-28", (2026, 4)), ("2026-06-20", (2026, 1)), ("2026-09-12", (2026, 2))])
def test_a_sixteen_week_first_quarter_is_still_the_first(end, at):
    got = ACI.resolve(end)
    # the year a fiscal year carries is the one it ends in
    assert (got["fiscal_year"], got["fiscal_quarter"]) == ((at[0] + 1, at[1]) if at[1] < 4 else at)


def test_a_long_first_quarters_reports_are_placed(feed):
    got = feed([("2025-04-15", .46), ("2025-07-15", .55), ("2025-10-14", .44), ("2026-01-07", .72), ("2026-04-14", .48),
                ("2026-07-23", .42), ("2026-10-13", .36)])(ACI)
    assert got == {(2025, 4): .46, (2026, 1): .55, (2026, 2): .44, (2026, 3): .72, (2026, 4): .48, (2027, 1): .42, (2027, 2): .36}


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


# ── the calendar itself ─────────────────────────────────────────────────────
KMX = FiscalCalendar(["2023-02-28", "2024-02-29", "2025-02-28", "2026-02-28"],
                     ["2025-05-31", "2025-08-31", "2025-11-30", "2026-05-31"])


def test_a_leap_year_is_not_a_52_week_calendar():
    assert not KMX.is_5253
    assert [KMX.resolve(d)["fiscal_quarter"] for d in ("2025-05-31", "2025-08-31", "2025-11-30", "2026-02-28")] == [1, 2, 3, 4]
    drifting = FiscalCalendar(["2024-08-29", "2025-08-28", "2026-09-03"])
    assert drifting.is_5253


def test_a_year_end_nine_months_after_the_last_is_not_one():
    crh = FiscalCalendar(["2024-12-31", "2025-12-31", "2026-09-30"], ["2026-09-30", "2026-06-30"])
    assert crh.resolve("2026-09-30")["fiscal_quarter"] == 3 and crh.resolve("2026-09-30")["fiscal_year"] == 2026
    assert crh.resolve("2026-12-31")["fiscal_quarter"] == 4 and crh.resolve("2026-12-31")["fiscal_year"] == 2026
    assert FiscalCalendar(["2025-08-28", "2026-08-27"]).anchors[-1].isoformat() == "2026-08-27"
    assert len(FiscalCalendar(["2026-09-30"]).anchors) == 1


# ── a lone wrong figure ─────────────────────────────────────────────────────
def sales(feed_, filed):
    keys = [(2025, 1), (2025, 2), (2025, 3), (2025, 4), (2026, 1), (2026, 2)]
    return ({k: {"revenue_actual": v} for k, v in zip(keys, feed_)}, {k: {"revenue_actual": v} for k, v in zip(keys, filed)})


@pytest.mark.parametrize("filed,fixed", [
    ([100, 100, 100, 100, 100, 100], 100),              # alone in disagreeing: the filing
    ([100, 93, 100, 93, 100, 100], 112),                # they often disagree: the company's own measure
    ([103, 103, 103, 103, 100, 100], 112),
    ([100, 100, 100, 100, 108, 100], 112),              # close enough to be a definition
    ([None, None, None, 100, 100, 100], 112)])          # too little to go on
def test_the_feeds_lone_error_is_the_filings_figure(filed, fixed):
    t1, t2 = sales([100, 100, 100, 100, 112, 100], filed)
    ei._correct_sales(t1, t2)
    assert t1[(2026, 1)]["revenue_actual"] == fixed and t1[(2025, 2)]["revenue_actual"] == 100


def test_a_forecast_repeated_from_the_quarter_beside_it_goes():
    t1 = {(2025, 4): {"revenue_estimate": 4e9}, (2026, 1): {"revenue_estimate": 5e9}, (2026, 2): {"revenue_estimate": 5e9}}
    ei._correct_sales(t1, {})
    assert [r["revenue_estimate"] for r in t1.values()] == [4e9, None, 5e9]


@pytest.fixture
def build(monkeypatch):
    def put(tier1, tier2):
        monkeypatch.setattr(ei, "_calendar_for", lambda s: DEC)
        monkeypatch.setattr(ei, "_actuals_from_statements", lambda s, c: tier2)
        monkeypatch.setattr(ei, "_quarters_from_estimates", lambda s, c: tier1)
        monkeypatch.setattr(ei, "_held", lambda s: None)
        monkeypatch.setattr(ei, "_reporting_currency", lambda s: "USD")
        monkeypatch.setattr(ei, "_forward_quarters", lambda *a: [])
        monkeypatch.setattr(ei, "_add_ranges", lambda *a: None)
        monkeypatch.setattr(ei, "_annual", lambda s: {"reported": [], "estimates": []})
        from api.services import earnings_reaction, earnings_table, financial_statements
        monkeypatch.setattr(financial_statements, "get_statements", lambda s: {})
        monkeypatch.setattr(earnings_table, "_next_report_date", lambda s, now=None: None)
        monkeypatch.setattr(earnings_reaction, "reaction_for", lambda *a: None)
        return ei._build("X")["quarters"]
    return put


def row(y, q, sales=5.0, **k):
    return {"fiscal_year": y, "fiscal_quarter": q, "eps_actual": 1.0, "revenue_actual": sales, **k}


def test_a_symbol_used_again_drops_the_company_before_it(build):
    got = build({}, {(y, q): row(y, q) for y, q in [(2026, 2), (2026, 1), (2025, 3), (2017, 4), (2017, 3)]})
    # a quarter or two missing is only a gap
    assert [(q["fiscal_year"], q["fiscal_quarter"]) for q in got] == [(2026, 2), (2026, 1), (2025, 3)]


def test_a_row_nobody_forecast_gives_way_to_the_filing_it_contradicts(build):
    feed_ = {"eps_basis": "consensus_comparable", "eps_actual": 9.0}
    got = build({(2025, 1): row(2025, 1, 60.0, **feed_), (2025, 2): row(2025, 2, 60.0, **{**feed_, "eps_estimate": 8.0}),
                 (2025, 3): row(2025, 3, 50.5, **feed_), (2025, 4): row(2025, 4, 60.0, **feed_)},
                {(2025, n): row(2025, n, 50.0, eps_basis="gaap") for n in (1, 2, 3)})
    assert {q["fiscal_quarter"]: (q["eps_actual"], q["revenue_actual"]) for q in got} == {
        1: (1.0, 50.0), 2: (9.0, 60.0), 3: (9.0, 50.5), 4: (9.0, 60.0)}


def test_a_quarter_that_has_not_ended_has_no_result(feed, monkeypatch):
    from datetime import date

    class Tenth(date):
        @classmethod
        def today(cls):
            return cls(2026, 12, 10)
    monkeypatch.setattr(ei, "date", Tenth)
    fh = {"date": "2026-12-31", "date_kind": "calendar_quarter_end", "leg": "finnhub", "eps_actual": .61}
    assert feed([("2026-11-03", .67)], [fh])(DEC) == {(2026, 3): .67}

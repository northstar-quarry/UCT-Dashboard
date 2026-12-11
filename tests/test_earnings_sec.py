"""The second source: sales as filed with the SEC confirm a quarter, and never change one."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import earnings_sec as es
from api.services import fundamentals_snapshot_store as store

TODAY = date(2026, 12, 10)


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def f(cik, start, end, val):
    return {"cik": cik, "start": start, "end": end, "val": val}


YEAR = [f(1, "2025-01-01", "2025-03-31", 10), f(1, "2025-04-01", "2025-06-30", 20),
        f(1, "2025-07-01", "2025-09-30", 30), f(1, "2025-01-01", "2025-12-31", 100)]


def test_the_fourth_quarter_is_the_year_less_the_other_three():
    assert es.quarters_of(YEAR)[1]["2025-12-31"] == 40


def test_no_fourth_quarter_from_a_year_with_a_quarter_missing():
    assert "2025-12-31" not in es.quarters_of(YEAR[1:])[1]


def test_a_filed_fourth_quarter_is_not_replaced():
    assert es.quarters_of([*YEAR, f(1, "2025-10-01", "2025-12-31", 41)])[1]["2025-12-31"] == 41


def test_the_periods_asked_for_are_finished_ones():
    q, y = es._periods(TODAY, 5)
    assert q == ["CY2026Q3", "CY2026Q2", "CY2026Q1", "CY2025Q4", "CY2025Q3"] and y == ["CY2026", "CY2025"]


def market(tag, period, n=1200):
    if tag != es.TAGS[0] or period != "CY2026Q3":
        return []
    return [f(i, "2026-07-01", "2026-09-30", 1000.0 + i) for i in range(1, n + 1)]


def test_a_read_is_kept_and_not_repeated_the_same_day():
    assert es.refresh(TODAY, market, {"AAA": 5})["kept"]
    assert store.get(es._KIND, "AAA")[0] == {"2026-09-30": [1005.0]}
    assert es.refresh(TODAY, market, {"AAA": 5}) == {"skipped": True}


def test_an_answer_from_hardly_anyone_changes_nothing():
    assert not es.refresh(TODAY, lambda t, p: market(t, p, 50), {"AAA": 5})["kept"]
    assert store.get(es._KIND, "AAA") is None and store.get(es._DONE, "*") is None


def test_the_nightly_read_is_short_and_keeps_the_older_quarters():
    store.put(es._KIND, "AAA", {"2024-09-30": [7.0]}, 9e6)
    store.put(es._DONE, "*", {"whole": TODAY.isoformat()}, 9e6, now=0)
    asked = []
    es.refresh(TODAY, lambda t, p: asked.append(p) or market(t, p), {"AAA": 5})
    assert len(set(asked)) < 10
    assert store.get(es._KIND, "AAA")[0] == {"2024-09-30": [7.0], "2026-09-30": [1005.0]}


@pytest.mark.parametrize("rev,end,ok", [(100.0, "2026-09-30", True), (100.9, "2026-09-26", True),
                                        (102.0, "2026-09-30", False), (100.0, "2026-06-30", False)])
def test_a_quarter_is_marked_only_where_the_two_agree(rev, end, ok):
    store.put(es._KIND, "AAA", {"2026-09-30": [55.0, 100.0]}, 9e6)
    q = {"revenue_actual": rev, "period_end": end}
    es.mark("AAA", [q])
    assert (q.get("sales_checked") == "sec") is ok and q["revenue_actual"] == rev


def _pair(a_end="2025-03-31", b_end="2024-12-31", rev=81058e6):
    return [{"revenue_actual": rev, "period_end": a_end}, {"revenue_actual": rev, "period_end": b_end}]


def test_the_copy_of_a_neighbours_sales_takes_the_figure_filed():
    store.put(es._KIND, "XOM", {"2025-03-31": [83130e6, 2e6], "2024-12-31": [81058e6]}, 9e6)
    qs = _pair()
    es.repair("XOM", qs)
    assert qs[0]["revenue_actual"] == 83130e6 and qs[0]["revenue_source"] == "sec"
    assert qs[1]["revenue_actual"] == 81058e6 and "revenue_source" not in qs[1]


def test_of_two_filed_revenue_lines_the_nearer_is_taken():
    store.put(es._KIND, "XOM", {"2025-03-31": [99000e6, 83130e6]}, 9e6)
    qs = _pair()
    es.repair("XOM", qs)
    assert qs[0]["revenue_actual"] == 83130e6


def test_the_copy_is_found_when_the_other_quarter_has_no_filing():
    store.put(es._KIND, "XOM", {"2025-03-31": [83130e6]}, 9e6)
    qs = _pair()
    es.repair("XOM", qs)
    assert [q["revenue_actual"] for q in qs] == [83130e6, 81058e6]


@pytest.mark.parametrize("held", [
    {"2025-03-31": [83130e6], "2024-12-31": [79000e6]},     # both disagree: which is the copy is unknown
    {"2025-03-31": [81058e6], "2024-12-31": [81058e6]},     # both agree: two real quarters
    {"2025-03-31": [300000e6]},                              # nothing filed near the repeat's size
    {"2025-06-30": [83130e6]},                               # a filing for another quarter
])
def test_no_repair_unless_the_filing_names_the_copy(held):
    store.put(es._KIND, "XOM", held, 9e6)
    qs = _pair()
    es.repair("XOM", qs)
    assert [q["revenue_actual"] for q in qs] == [81058e6, 81058e6]


def test_sales_that_differ_are_never_touched():
    store.put(es._KIND, "XOM", {"2025-03-31": [83130e6]}, 9e6)
    qs = [{"revenue_actual": 81058e6, "period_end": "2025-03-31"},
          {"revenue_actual": 81059e6, "period_end": "2024-12-31"}]
    es.repair("XOM", qs)
    assert qs[0]["revenue_actual"] == 81058e6


def test_a_quarter_with_no_figure_or_no_date_is_passed_over():
    store.put(es._KIND, "AAA", {"2026-09-30": [100.0]}, 9e6)
    qs = [{"revenue_actual": None, "period_end": "2026-09-30"}, {"revenue_actual": 100.0, "period_end": None}]
    es.mark("AAA", qs)
    assert not any("sales_checked" in q for q in qs)


def test_converted_estimates_convert_every_money_figure():
    from api.services import earnings_intel as ei
    e = {"revenue_estimate": 3000.0, "revenue_low": 2900.0, "ebitda_estimate": 900.0, "net_income_estimate": 300.0,
         "eps_estimate": None}
    assert ei._rescale_estimates([e], {"rev": 30.0, "eps": 30.0}, {(2026, 3): {"revenue_actual": 95.0}})
    assert (e["revenue_estimate"], e["ebitda_estimate"], e["net_income_estimate"]) == (100.0, 30.0, 10.0)


def test_a_short_stub_period_is_not_a_quarter():
    assert es.quarters_of([f(1, "2026-07-01", "2026-08-15", 9)]) == {}

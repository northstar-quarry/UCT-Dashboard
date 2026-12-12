"""tools/earnings_scorecard.py: the pure parts (judging a period, scoring)."""
from tools import earnings_scorecard as sc


def _cf(rows, tag="Revenues", unit="USD"):
    return {"facts": {"us-gaap": {tag: {"units": {unit: rows}}}}}


def test_sales_agree_within_a_percent_under_any_line():
    cf = _cf([{"start": "2026-04-01", "end": "2026-06-30", "val": 1000.0}])
    p = sc.judge_period({"label": "Q2", "period_end": "2026-06-30", "revenue_actual": 1005.0}, cf, 3, "USD")
    assert p["sales"] == "agree"
    p = sc.judge_period({"label": "Q2", "period_end": "2026-06-30", "revenue_actual": 1100.0}, cf, 3, "USD")
    assert p["sales"] == "differ"


def test_a_fourth_quarter_is_its_year_less_nine_months_for_sales_never_eps():
    rows = [{"start": "2025-07-01", "end": "2026-06-30", "val": 4000.0},
            {"start": "2025-07-01", "end": "2026-03-31", "val": 2900.0}]
    assert sc.filed_values(_cf(rows), sc.REV_TAGS, lambda u: u == "USD", "2026-06-30", 3) == [1100.0]
    eps = _cf(rows, "EarningsPerShareDiluted", "USD/shares")
    assert sc.filed_values(eps, sc.EPS_TAGS, lambda u: u.startswith("USD/"), "2026-06-30", 3) == []


def test_nothing_filed_alone_is_never_a_failure():
    p = sc.judge_period({"label": "Q4", "period_end": "2026-06-30", "revenue_actual": 5.0, "eps_gaap": 1.0}, {}, 3, "USD")
    assert p["sales"] == p["eps"] == "not filed alone"


def test_the_score_counts_only_what_ran_and_never_visual():
    pts = sc.score({"agree_pct": 96.0}, {"shown_pct": 99.0, "companies": 100, "complete": 80,
                                         "fresh": {"reports": 10, "not_caught": 1, "over_5m": 1}},
                   {"within_goal_pct": 90.0, "page_errors": []})
    assert pts == {"speed": 18.0, "accuracy": 24.0, "freshness": 8.0, "reliability": 14.8, "depth": 12.0}
    assert sc.score(None, None, {"within_goal_pct": 100.0, "page_errors": ["boom"]}) == {"speed": 0.0}

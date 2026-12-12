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


class _Resp:
    def __init__(self, status, body):
        self.status, self._b = status, body

    def json(self):
        return self._b


class _Admin:
    def __init__(self, rebuilt, after):
        self.rebuilt, self.after, self.posts = rebuilt, after, []

    def post(self, url, timeout=0):
        self.posts.append(url)
        return _Resp(200, {"rebuilt": self.rebuilt})

    def get(self, url, timeout=0):
        return _Resp(200, {"quarters": [{"label": "Q2", "reported": True, "period_end": "2026-06-30",
                                         "revenue_actual": self.after}]})


def test_a_stale_figure_the_rebuild_clears_is_fixed_and_one_it_does_not_is_listed(monkeypatch):
    from api.services.fundamentals_pit import sec_client
    monkeypatch.setattr(sec_client, "company_tickers", lambda: {"AAA": 1})
    monkeypatch.setattr(sec_client, "companyfacts", lambda cik: _cf([{"start": "2026-04-01", "end": "2026-06-30", "val": 1000.0}]))
    acc = {"differ": [("AAA", "Q2", "sales", 900.0, 1000.0)]}
    fixed = sc.autofix(_Admin(True, 1000.0), acc, wait_s=0)
    assert fixed["fixed"] == [("AAA", "Q2", "sales", 900.0, 1000.0)] and not fixed["still_differ"]
    still = sc.autofix(_Admin(True, 900.0), acc, wait_s=0)
    assert still["still_differ"] and not still["fixed"]
    nope = sc.autofix(_Admin(False, 1000.0), acc, wait_s=0)
    assert nope["rebuild_failed"] == [("AAA", 200)] and not nope["fixed"]


def test_a_flagged_difference_passes_and_an_unflagged_one_does_not():
    cf = _cf([{"start": "2026-07-01", "end": "2026-09-30", "val": 23192e6}])
    base = {"label": "Q3", "period_end": "2026-09-30", "revenue_actual": 22301e6}
    assert sc.judge_period(dict(base, sales_filed=23192e6), cf, 3, "USD")["sales"] == "flagged"
    assert sc.judge_period(base, cf, 3, "USD")["sales"] == "differ"


# ── funds, SPACs, preferreds and notes are not counted against depth (owner, 2026-12-12) ──
def _sub(sic="", forms=(), tickers=("XEL",)):
    return {"sic": sic, "tickers": list(tickers), "filings": {"recent": {"form": list(forms)}}}


def test_what_is_not_a_company_is_named_from_its_filings():
    assert sc.kind_of("AAC", _sub(sic="6770", forms=["10-Q"])) == "spac"
    assert sc.kind_of("ADX", _sub(forms=["N-CSR", "N-PORT-P"])) == "fund"
    assert sc.kind_of("XELLL", _sub(forms=["10-Q"], tickers=["XEL", "XELLL"])) == "security"
    assert sc.kind_of("HBANZ", _sub(forms=["10-Q"], tickers=["HBAN", "HBANM", "HBANZ"])) == "security"


def test_a_share_class_and_an_ordinary_company_stay_companies():
    assert sc.kind_of("GOOG", _sub(forms=["10-Q"], tickers=["GOOGL", "GOOG"])) == "company"
    assert sc.kind_of("LBRDA", _sub(forms=["10-Q"], tickers=["LBRDK", "LBRDA"])) == "company"
    assert sc.kind_of("UONEK", _sub(forms=["10-Q"], tickers=["UONE", "UONEK"])) == "company"
    assert sc.kind_of("SKY", _sub(sic="2451", forms=["10-Q", "10-K"], tickers=["SKY"])) == "company"
    assert sc.kind_of("ARGX", _sub(forms=["6-K", "20-F"], tickers=["ARGX"])) == "company"
    # a longer symbol under the same filer that does not extend its first one (a renamed listing)
    assert sc.kind_of("TWOAB", _sub(forms=["10-Q"], tickers=["NEW", "TWOAB"])) == "company"


def test_depth_counts_only_companies():
    cov_report = {"report": {"companies": 10, "complete": 6, "shown_pct": 100.0, "companies_listed": {
        "A": {"state": "complete"}, "F": {"state": "noted"}, "S": {"state": "missing"}, "C": {"state": "noted"}}}}

    class Req:
        def get(self, url, timeout=0):
            return _Resp(200, cov_report)
    kinds = lambda syms: {"F": "fund", "S": "spac", "C": "company"}  # noqa: E731
    cov = sc.coverage(Req(), kinds=kinds)
    assert cov["companies_counted"] == 8 and cov["not_companies"] == {"fund": 1, "spac": 1}
    assert sc.score(None, cov, None)["depth"] == round(15 * 6 / 8, 1)


def test_the_kinds_are_kept_and_reused(tmp_path, monkeypatch):
    from datetime import date
    path = tmp_path / "kinds.json"
    path.write_text('{"ADX": {"kind": "fund", "at": "2026-12-10"}}', encoding="utf-8")
    assert sc.classify(["ADX"], path=path, today=date(2026, 12, 12)) == {"ADX": "fund"}

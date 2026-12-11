"""Every company every night: complete, noted, or missing with its reason (earnings_coverage)."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.services import earnings_coverage as ec

TODAY = date(2026, 12, 11)


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def q(days_ago, **over):
    return {"reported": True, "label": "FY2026 Q3", "eps_actual": 1.0, "revenue_actual": 1e9,
            "report_date": (TODAY - timedelta(days=days_ago)).isoformat(), **over}


def rec(quarters=None, estimates=("e",), **over):
    quarters = [q(30 + 91 * i) for i in range(12)] if quarters is None else quarters
    return {"quarters": quarters, "estimates": list(estimates), **over}


def test_a_full_record_is_complete():
    assert ec.judge(rec(), None, TODAY) == ("complete", [])


def test_a_company_with_no_record_or_a_held_out_one_is_missing_with_its_reason():
    assert ec.judge(None, None, TODAY) == ("missing", ["no record built yet"])
    assert ec.judge(None, ["one quarter twice"], TODAY) == ("missing", ["held out: one quarter twice"])


def test_the_last_good_record_shown_in_place_of_tonights_is_noted():
    assert ec.judge(rec(), ["one quarter twice"], TODAY) == ("noted", ["last good record shown: one quarter twice"])


def test_a_quarterly_reporter_past_a_quarter_and_a_half_has_missed_one():
    late = rec([q(140 + 91 * i) for i in range(12)])
    assert ec.judge(late, None, TODAY)[0] == "missing"
    assert ec.judge(late, None, TODAY)[1][0].startswith("no report since ")
    assert ec.judge(rec([q(130 + 91 * i) for i in range(12)]), None, TODAY)[0] == "complete"


def test_a_report_due_in_the_last_month_is_not_yet_missed():
    late = rec([q(140 + 91 * i) for i in range(12)], summary={"next_report_date": (TODAY - timedelta(days=5)).isoformat()})
    assert ec.judge(late, None, TODAY)[0] == "complete"
    soon = rec([q(140 + 91 * i) for i in range(12)], summary={"next_report_date": (TODAY + timedelta(days=20)).isoformat()})
    assert ec.judge(soon, None, TODAY)[0] == "complete"
    gone = rec([q(140 + 91 * i) for i in range(12)], summary={"next_report_date": (TODAY - timedelta(days=45)).isoformat()})
    assert ec.judge(gone, None, TODAY)[0] == "missing"


def test_a_half_yearly_reporter_waits_half_a_year_and_a_quarter():
    half = [q(140 + 182 * i) for i in range(8)]
    assert ec.allowed(half) == 182 + 90
    assert ec.judge(rec(half), None, TODAY)[0] == "complete"
    assert ec.judge(rec([q(280 + 182 * i) for i in range(8)]), None, TODAY)[0] == "missing"


def test_the_rhythm_is_the_usual_gap_not_the_longest():
    assert ec.allowed([q(0), q(91), q(182), q(273), q(573)]) == ec.STALE_DAYS


def test_one_report_alone_gets_the_longer_wait():
    assert ec.allowed([q(200)]) == ec.HALF_YEARLY + 90
    assert ec.allowed([q(10), q(101)]) == ec.STALE_DAYS


def test_what_a_member_should_know_is_noted():
    assert ec.judge(rec(estimates=()), None, TODAY) == ("noted", ["no analyst estimates"])
    assert ec.judge(rec([q(30), q(121)]), None, TODAY) == ("noted", ["2 quarters on record"])
    assert ec.judge(rec([q(30, eps_actual=None)] + [q(121 + 91 * i) for i in range(11)]), None, TODAY) \
        == ("noted", ["FY2026 Q3: no EPS"])


def test_a_latest_quarter_with_no_figures_or_no_quarters_is_missing():
    assert ec.judge(rec([q(30, eps_actual=None, revenue_actual=None)]), None, TODAY) == ("missing", ["FY2026 Q3: no figures"])
    assert ec.judge(rec([]), None, TODAY) == ("missing", ["no reported quarters"])
    fund = rec([], meta={"fiscal_calendar": {"known": False}})
    assert ec.judge(fund, None, TODAY) == ("missing", ["no reported quarters (a fund or non-US listing)"])


def test_estimates_and_newswire_quarters_are_not_the_latest_report():
    early = [q(-1, preliminary=True, eps_actual=None, revenue_actual=None),
             q(5, reported=False, eps_actual=None, revenue_actual=None)] + [q(30 + 91 * i) for i in range(12)]
    assert ec.judge(rec(early), None, TODAY) == ("complete", [])


@pytest.mark.parametrize("reason, kind", [
    ("held out: one quarter twice", "held out"),
    ("last good record shown: x", "last good record shown"),
    ("no report since 2026-03-25", "no report since"),
    ("7 quarters on record", "short history"),
    ("FY2026 Q3: no EPS", "latest quarter: no EPS"),
    ("no analyst estimates", "no analyst estimates"),
])
def test_reasons_are_counted_without_their_particulars(reason, kind):
    assert ec.kind(reason) == kind


def test_the_report_counts_lists_and_keeps_a_history():
    shown = {"A": rec(), "B": rec(estimates=()),
             "C": rec([q(30, sales_checked="sec")] + [q(121 + 91 * i) for i in range(11)])}
    t = ec.report(["A", "B", "C", "D"], shown, {"D": ["one quarter twice"]}, TODAY, tickers={})
    assert (t["companies"], t["complete"], t["noted"], t["missing"]) == (4, 2, 1, 1)
    assert t["shown_pct"] == 75.0 and t["latest_checked"] == 1
    assert t["reasons"] == {"no analyst estimates": 1, "held out": 1}
    cur = ec.current()
    assert cur["report"]["companies_listed"] == {
        "B": {"state": "noted", "why": ["no analyst estimates"]},
        "D": {"state": "missing", "why": ["held out: one quarter twice"]}}
    ec.report(["A"], shown, {}, TODAY, tickers={})               # the same night again replaces it
    ec.report(["A"], shown, {}, TODAY + timedelta(days=1), tickers={})
    assert [d["day"] for d in ec.current()["history"]] == ["2026-12-11", "2026-12-12"]
    assert ec.current()["history"][0]["companies"] == 1 and "reasons" not in ec.current()["history"][0]


# ── what a late company filed since ─────────────────────────────────────────
@pytest.mark.parametrize("filings, state, says", [
    ([("10-Q", "2026-05-14"), ("10-Q", "2026-08-14")], "missing", "a 10-Q filed 2026-08-14 is not in the record"),
    ([("10-Q", "2026-05-14"), ("NT 10-Q", "2026-11-16")], "noted", "the company is late: NT 10-Q filed 2026-11-16"),
    ([("10-K/A", "2026-07-29")], "noted", "nothing filed since 2026-05-13"),          # an amendment adds no period
    ([("20-F", "2025-04-29"), ("6-K", "2026-09-01")], "missing", "foreign filer: its interim results (6-K) are not carried"),
    ([("6-K", "2026-09-01"), ("20-F", "2026-11-06")], "missing", "a 20-F filed 2026-11-06 is not in the record"),
    ([("8-K", "2026-09-01")], "noted", "nothing filed since 2026-05-13"),
    ([], "noted", "nothing filed since 2026-05-13"),
])
def test_what_was_filed_since_names_the_reason(filings, state, says):
    assert ec.since(filings, "2026-05-13") == (state, says)


def test_a_filing_before_the_last_report_says_nothing_about_since():
    assert ec.since([("10-Q", "2026-02-14")], "2026-05-13") == ("noted", "nothing filed since 2026-05-13")
    assert ec.since([("NT 10-Q", "2026-02-14")], "2026-05-13") == ("noted", "nothing filed since 2026-05-13")
    assert ec.since([("20-F", "2025-04-29")], "2026-05-13") == ("noted", "nothing filed since 2026-05-13")


def test_the_latest_late_notice_is_named():
    assert ec.since([("NT 10-Q", "2026-08-14"), ("NT 10-Q", "2026-11-16")], "2026-05-13") \
        == ("noted", "the company is late: NT 10-Q filed 2026-11-16")


def _late(days=200):
    return rec([q(days + 91 * i) for i in range(12)])


def test_the_report_asks_the_sec_only_about_late_companies_and_names_the_reason():
    asked = []

    def lookup(cik):
        asked.append(cik)
        return [("NT 10-Q", "2026-11-16")] if cik == 1 else [("10-Q", "2026-10-01")]
    shown = {"OK": rec(), "LATE": _late(), "HOLE": _late(), "FOREIGN": _late(), "NOSEC": _late()}
    t = ec.report(sorted(shown), shown, {}, TODAY, lookup=lookup,
                  tickers={"OK": 9, "LATE": 1, "HOLE": 2, "FOREIGN": 3})
    assert sorted(asked) == [1, 2, 3]
    listed = ec.current()["report"]["companies_listed"]
    assert listed["LATE"]["state"] == "noted" and "the company is late" in listed["LATE"]["why"][0]
    assert listed["HOLE"]["state"] == "missing" and "a 10-Q filed 2026-10-01 is not in the record" in listed["HOLE"]["why"][0]
    assert listed["NOSEC"]["why"][0].endswith("; not an SEC filer")
    assert (t["complete"], t["noted"], t["missing"]) == (1, 1, 3)
    assert t["reasons"]["no report since: the company is late"] == 1
    assert t["reasons"]["no report since: a filing the record does not carry"] == 2


def test_without_the_sec_the_reasons_stay_as_judged():
    def down(cik):
        raise OSError("down")
    t = ec.report(["LATE"], {"LATE": _late()}, {}, TODAY, lookup=down, tickers={"LATE": 1})
    assert t["missing"] == 1 and ec.current()["report"]["companies_listed"]["LATE"]["why"][0].startswith("no report since ")


def test_the_report_carries_the_last_whole_days_freshness(monkeypatch):
    from api.services import earnings_live
    asked = []
    monkeypatch.setattr(earnings_live, "freshness", lambda d: asked.append(d) or {"day": d, "reports": 3})
    t = ec.report([], {}, {}, date(2026, 12, 14), tickers={})          # a Monday: Friday's reports
    assert asked == ["2026-12-11"] and t["fresh"] == {"day": "2026-12-11", "reports": 3}
    assert ec.current()["history"][-1]["fresh"]["reports"] == 3
    monkeypatch.setattr(earnings_live, "freshness", lambda d: 1 / 0)
    assert ec.report([], {}, {}, date(2026, 12, 15), tickers={})["fresh"] is None


# ── a company that reports yearly ───────────────────────────────────────────
def _yearly(fy=2025):
    return {**rec([q(400 + 182 * i) for i in range(4)]), "annual": {"reported": [{"fiscal_year": fy}, {"fiscal_year": fy - 1}]}}


def test_the_latest_results_filing_is_named():
    assert ec.since([("20-F", "2024-04-30"), ("20-F", "2025-04-29"), ("20-F", "2026-04-28")], "2023-09-26") \
        == ("missing", "a 20-F filed 2026-04-28 is not in the record")


@pytest.mark.parametrize("form, filed, fy, held", [
    ("20-F", "2026-04-28", 2025, 2025),        # filed in 2026: the year that ended in 2025
    ("20-F", "2026-07-31", 2026, 2026),        # a year that ended early in 2026
    ("20-F", "2026-04-28", 2024, None),        # the record stops a year short
    ("40-F", "2026-03-10", 2025, 2025),
    ("10-K", "2026-03-10", 2025, None),        # a 10-K filer reports quarters too
])
def test_an_annual_report_the_record_holds(form, filed, fy, held):
    assert ec.annual_held(_yearly(fy), form, filed) == held


def test_estimate_years_do_not_count_as_held():
    p = {"annual": {"reported": [{"fiscal_year": 2026, "estimate": True}, {"fiscal_year": 2023}]}}
    assert ec.annual_held(p, "20-F", "2026-04-28") is None
    assert ec.annual_held(None, "20-F", "2026-04-28") is None


def test_a_yearly_reporter_whose_year_is_shown_is_noted_not_missing():
    shown = {"Y": _yearly(2025), "H": _yearly(2023)}
    t = ec.report(["Y", "H"], shown, {}, TODAY, lookup=lambda cik: [("20-F", "2026-04-28")], tickers={"Y": 1, "H": 2})
    listed = ec.current()["report"]["companies_listed"]
    assert listed["Y"]["state"] == "noted" and "reports yearly: its 20-F filed 2026-04-28 is in the record as FY2025" in listed["Y"]["why"][0]
    assert listed["H"]["state"] == "missing" and "is not in the record" in listed["H"]["why"][0]
    assert t["reasons"]["no report since: reports yearly, year shown"] == 1

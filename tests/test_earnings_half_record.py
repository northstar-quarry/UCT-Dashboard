"""A twice-a-year reporter's record: its periods named as halves, and the coverage report reading
it on a six-month rhythm (earnings_intel.name_halves, earnings_coverage.judge / since)."""
from datetime import date

from api.services import earnings_coverage as ec
from api.services import earnings_intel as ei


def _q(fy, fq, end, rev=None, reported=True, report=None):
    return {"fiscal_year": fy, "fiscal_quarter": fq, "period_end": end, "reported": reported,
            "revenue_actual": rev, "eps_actual": 1.0, "report_date": report or end,
            "label": f"FY{fy} Q{fq}"}


RIO = [_q(2026, 2, "2026-06-30", 31.0e9, report="2026-07-30"), _q(2025, 4, "2025-12-31", 30.8e9),
       _q(2025, 2, "2025-06-30", 26.9e9), _q(2024, 4, "2024-12-31", 26.9e9)]
ANNUAL = [{"fiscal_year": 2025, "revenue": 57.8e9}, {"fiscal_year": 2024, "revenue": 53.7e9}]


def _payload(quarters, annual=ANNUAL, **kw):
    return {"quarters": [dict(q) for q in quarters],
            "estimates": [{"fiscal_year": 2026, "fiscal_quarter": 4, "label": "FY2026 Q4"}],
            "annual": {"reported": annual}, "summary": {"next_report_label": "FY2026 Q4"},
            "currency": "USD", "quarters_currency": "USD", **kw}


def test_a_twice_a_year_reporter_reads_as_halves():
    p = _payload(RIO)
    ei.name_halves(p)
    assert p["period_months"] == 6
    assert [q["label"] for q in p["quarters"]] == ["FY2026 H1", "FY2025 H2", "FY2025 H1", "FY2024 H2"]
    assert p["estimates"][0]["label"] == "FY2026 H2"
    assert p["summary"]["next_report_label"] == "FY2026 H2"
    assert p["quarters"][0]["revenue_actual"] == 31.0e9            # the figures never move


def test_the_reactions_are_named_as_the_halves_they_follow():
    p = _payload(RIO, reaction={"events": [
        {"quarter": "FY2025 Q2", "report_date": "2025-06-30", "reaction_pct": -4.5},
        {"quarter": "FY2026 Q2", "report_date": "2026-07-30", "reaction_pct": 2.2}]})
    ei.name_halves(p)
    assert [e["quarter"] for e in p["reaction"]["events"]] == ["FY2025 H1", "FY2026 H1"]
    assert [q["label"] for q in p["quarters"]][0] == p["reaction"]["events"][1]["quarter"]


def test_a_quarterly_filer_stays_quarters():
    q = [_q(2026, 3, "2026-09-30"), _q(2026, 2, "2026-06-30"), _q(2026, 1, "2026-03-31")]
    p = _payload(q)
    ei.name_halves(p)
    assert p["period_months"] == 3 and p["quarters"][0]["label"] == "FY2026 Q3"


def test_a_quarterly_filer_whose_feed_lost_q1_and_q3_fails_the_sum():
    halves_sized_as_quarters = [dict(q, revenue_actual=q["revenue_actual"] / 2) for q in RIO]
    p = _payload(halves_sized_as_quarters)
    ei.name_halves(p)
    assert p["period_months"] == 3


def test_the_sum_is_not_read_across_two_currencies():
    halves_sized_as_quarters = [dict(q, revenue_actual=q["revenue_actual"] / 2) for q in RIO]
    p = _payload(halves_sized_as_quarters, quarters_currency="USD", currency="GBP")
    ei.name_halves(p)
    assert p["period_months"] == 6                                # the rhythm alone decides


def test_one_period_alone_says_nothing_of_the_rhythm():
    p = _payload(RIO[:1])
    ei.name_halves(p)
    assert p["period_months"] == 3


TODAY = date(2026, 12, 11)


def test_coverage_waits_a_half_for_a_twice_a_year_reporter():
    p = _payload(RIO)
    ei.name_halves(p)
    # Report dates a quarter apart, as the feed files them (BANL): 225 days since the last one.
    for q, d in zip(p["quarters"], ("2026-04-30", "2026-01-30", "2025-10-30", "2025-07-30")):
        q["report_date"] = d
    state, why = ec.judge(p, None, TODAY)
    assert state != "missing", why
    p["period_months"] = 3               # the same record read as quarters is a missed quarter
    assert ec.judge(p, None, TODAY)[0] == "missing"


def test_a_half_from_the_release_is_a_report():
    p = _payload([_q(2025, 4, "2025-12-31", 30.8e9, report="2026-03-27")], annual=[])
    p["half_year"] = {"period_end": "2026-06-30", "filed": "2026-09-29", "revenue": 9.8e6}
    state, why = ec.judge(p, None, TODAY)
    assert state == "noted" and "reports every six months: six months to 2026-06-30 shown" in why
    assert ec.kind(why[0]) == "reports every six months, half shown"


def test_a_half_not_yet_due_is_not_missing():
    f = [("6-K", "2026-08-01"), ("6-K", "2026-10-01")]
    assert ec.since(f, "2026-04-10", "2026-12-31", TODAY)[0] == "noted"
    assert ec.since(f, "2026-04-10", "2026-12-31", date(2027, 1, 5))[0] == "missing"
    assert ec.since(f, "2026-04-10", None, TODAY)[0] == "missing"     # a quarterly record: missing


def test_a_due_date_only_for_a_record_read_as_halves():
    p = _payload(RIO)
    assert ec._half_due(p) is None
    ei.name_halves(p)
    assert ec._half_due(p) == "2027-06-30"

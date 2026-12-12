"""A new listing (10-Qs, no 10-K yet) gets its quarters placed: the year end comes from its 10-Qs.

Measured 2026-12-12: 33 of the 240 companies with "no record built yet" had two or more filed quarters at
the SEC (ADBT, SWRD, FBDT, ...). With no 10-K there was no filed year end, the fiscal calendar was None, and
every quarter was dropped. Each 10-Q names its fiscal quarter (`fp`), which says where the year ends.
"""
from api.services import earnings_intel as ei
from api.services import edgar_statements as es
from api.services import financial_statements as fs


def _fact(form, fp, accn, end, val=1.0):
    return {"form": form, "fp": fp, "accn": accn, "end": end, "val": val}


def _doc(*facts):
    return {"facts": {"us-gaap": {"Revenues": {"units": {"USD": list(facts)}}}}}


def test_the_year_end_is_read_from_the_quarters_the_10qs_name():
    # ADBT: Q1 ends in June and Q2 in September, so its year ends in March. Each 10-Q also carries
    # last year's comparative figures: the latest period in a filing is the quarter it names.
    doc = _doc(_fact("10-Q", "Q1", "a1", "2026-06-30"), _fact("10-Q", "Q1", "a1", "2025-06-30"),
               _fact("10-Q", "Q2", "a2", "2026-09-30"), _fact("10-Q", "Q2", "a2", "2025-09-30"))
    assert es.year_end_month(doc) == 3
    assert es.year_end_month(_doc(_fact("10-Q", "Q3", "b", "2026-09-30"))) == 12


def test_no_year_end_is_claimed_when_the_10qs_disagree_or_there_are_none():
    assert es.year_end_month(_doc(_fact("10-Q", "Q3", "a", "2026-09-30"),
                                  _fact("10-Q", "Q3", "b", "2026-06-30"))) is None
    assert es.year_end_month(_doc(_fact("10-K", "FY", "a", "2025-12-31"))) is None
    assert es.year_end_month({}) is None


def _edgar(year_end_month, annual=()):
    q = [{"period_end": e, "values": {"revenue": 5e6, "eps_basic": -0.1, "eps_diluted": -0.1}}
         for e in ("2026-09-30", "2026-06-30", "2025-09-30", "2025-06-30")]
    a = [{"period_end": e, "values": {"revenue": 2e7, "eps_basic": -0.4, "eps_diluted": -0.4}} for e in annual]
    return {"state": "ok", "cik": 1, "currency": "USD", "fetched_at": 0, "year_end_month": year_end_month,
            "annual": {"income": a}, "quarterly": {"income": q}}


def test_a_new_listings_quarters_are_placed_on_the_year_its_10qs_name():
    st = fs._build_edgar("NEWCO", _edgar(12))
    assert st["meta"]["fiscal_year_end"] == "12-31"
    rows = ei._actuals_from_statements(st, ei._calendar_for(st))
    assert {(2026, 3), (2026, 2), (2025, 3), (2025, 2)} <= set(rows)


def test_a_filed_year_end_still_wins():
    st = fs._build_edgar("OLDCO", _edgar(12, annual=("2025-06-30",)))
    assert st["meta"]["fiscal_year_end"] == "06-30"


def test_with_no_year_end_anywhere_nothing_is_guessed():
    st = fs._build_edgar("NEWCO", _edgar(None))
    assert st["meta"]["fiscal_year_end"] is None
    assert ei._calendar_for(st) is None

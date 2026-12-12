"""A twice-a-year reporter's half, read from its own release (api/services/earnings_half.py).

The releases here are written for the test in the shapes the 2026-12-11 survey found: a summary
sentence, a rounded figure and an exact one, a figure in another currency with dollars beside it,
a table row, a comparison with last year.
"""
from datetime import date

import pytest

from api.services import earnings_half as eh

END = "2026-06-30"


def test_reads_the_half_its_sales_and_eps():
    t = ("Total revenue was $8.3 million for the six months ended June 30, 2026, compared to $8.7 million "
         "for the same period of last year. Basic and diluted earnings per share were $0.64 for the six "
         "months ended June 30, 2026, compared to basic and diluted loss per share of $286.93 for the same "
         "period of last year.")
    assert eh.read(t) == {"period_end": END, "revenue": 8.3e6, "eps": 0.64}


def test_a_loss_per_share_is_negative():
    t = "Net loss per share was $1.27 for the six months ended June 30, 2026, compared to $1.39."
    assert eh.eps(t, END) == -1.27


def test_a_rounded_and_an_exact_figure_agree_on_the_exact_one():
    t = ("Revenue was $9.8 million for the six months ended June 30, 2026. Revenue remained stable at "
         "$9,845,018 for the six months ended June 30, 2026, representing a decrease of 6.0%.")
    assert eh.revenue(t, END) == 9845018


def test_figures_that_disagree_give_nothing():
    t = ("Revenue was $9.8 million for the six months ended June 30, 2026. Revenue was $12,400,000 for "
         "the six months ended June 30, 2026.")
    assert eh.revenue(t, END) is None


def test_another_currency_gives_its_dollar_figure_or_nothing():
    both = "Revenue was HK$77.2 million (US$9.8 million) for the six months ended June 30, 2026."
    alone = "Revenue was HK$77.2 million for the six months ended June 30, 2026."
    assert eh.revenue(both, END) == 9.8e6
    assert eh.revenue(alone, END) is None


def test_a_table_row_has_no_verb_and_gives_nothing():
    t = "Six months ended June 30, 2026 2025 Revenue $ 0 $ 387 Operating loss $ (5,967 ) $ (6,572 )"
    assert eh.revenue(t, END) is None


def test_a_change_to_a_figure_reads_the_figure():
    t = ("Revenue decreased by approximately $0.1 million or 1.0% to approximately $6.1 million for the "
         "six months ended June 30, 2026 from approximately $6.2 million.")
    assert eh.revenue(t, END) == 6.1e6


def test_a_comparisons_to_is_never_the_figure():
    t = "Revenue increased 5% compared to $8.0 million for the six months ended June 30, 2026."
    assert eh.revenue(t, END) is None


def test_cost_of_revenue_and_a_part_of_revenue_are_not_sales():
    t = ("Cost of revenue decreased by 12.8%, to $6.5 million for the six months ended June 30, 2026. "
         "Wheelchair revenue of approximately $0.8 million for the six months ended June 30, 2026.")
    assert eh.revenue(t, END) is None


def test_last_years_half_is_not_this_ones():
    t = "Total revenue was US$667,000 in the first half of 2025. The six months ended June 30, 2026 were busy."
    assert eh.revenue(t, END) is None


def test_the_first_half_of_the_year_names_the_half():
    t = ("First Half 2026 Results Total net revenues were US$667,000, representing an increase of 602%. "
         "For the six months ended June 30, 2026 the company grew.")
    assert eh.revenue(t, END) == 667000


def test_a_release_without_six_months_is_not_a_half():
    assert eh.read("Revenue was $5.0 million for the three months ended September 30, 2026.") is None


def test_the_newest_half_named_is_the_release_s():
    t = "the six months ended June 30, 2025 ... the six months ended June 30, 2026"
    assert eh.period(t) == END


# ── finding, storing, showing ───────────────────────────────────────────────
class _SEC:
    DATA, WWW = "https://data", "https://www"

    def __init__(self, docs):
        self.docs, self.calls = docs, 0

    def company_tickers(self):
        return {"ABC": 7}

    def get_json(self, url):
        self.calls += 1
        return {"filings": {"recent": {"form": ["6-K", "6-K", "20-F"],
                                       "filingDate": ["2026-09-18", "2026-08-01", "2026-04-01"],
                                       "accessionNumber": ["0001-26-2", "0001-26-1", "0001-26-0"]}}}

    def get_bytes(self, url):
        self.calls += 1
        if url.endswith("-index.htm"):
            acc = url.rsplit("/", 1)[1][:-len("-index.htm")]
            return f'<a href="/Archives/edgar/data/7/{acc}/ex99.htm">'.encode()
        acc = url.split("/")[-2]
        return self.docs.get(acc, "").encode()


RELEASE = "Total revenue was $8.3 million for the six months ended June 30, 2026."
RECORD = {"quarters": [{"reported": True, "period_end": "2025-12-31", "report_date": "2026-04-01"}]}


def test_find_reads_the_newest_6k_after_the_last_report(monkeypatch):
    store = {}
    monkeypatch.setattr(eh.snap_store, "get", lambda k, s: store.get((k, s)))
    monkeypatch.setattr(eh.snap_store, "put", lambda k, s, v, ttl: store.__setitem__((k, s), (v, 0, ttl)))
    sec = _SEC({"0001-26-2": RELEASE})
    out = eh.refresh([("ABC", RECORD)], today=date(2026, 12, 11), client=sec)
    assert out == {"read": 1, "found": 1, "with_figures": 1, "errors": 0}
    got = store[(eh._KIND, "ABC")][0]
    assert got["period_end"] == END and got["revenue"] == 8.3e6 and got["filed"] == "2026-09-18"
    assert got["url"].endswith("/0001-26-2/ex99.htm")


def test_a_company_read_recently_is_not_read_again(monkeypatch):
    monkeypatch.setattr(eh.snap_store, "get", lambda k, s: ({"none": "2026-12-10"}, 3600, 1))
    monkeypatch.setattr(eh.snap_store, "put", lambda *a: None)
    sec = _SEC({})
    assert eh.refresh([("ABC", RECORD)], today=date(2026, 12, 11), client=sec)["read"] == 0


def test_a_record_with_a_recent_report_is_not_read(monkeypatch):
    monkeypatch.setattr(eh.snap_store, "get", lambda k, s: None)
    fresh = {"quarters": [{"reported": True, "period_end": "2026-09-30", "report_date": "2026-11-01"}]}
    sec = _SEC({"0001-26-2": RELEASE})
    assert eh.refresh([("ABC", fresh)], today=date(2026, 12, 11), client=sec)["read"] == 0
    assert sec.calls == 0


@pytest.mark.parametrize("latest_end, shown", [("2025-12-31", True), ("2026-06-30", False)])
def test_a_half_is_shown_only_when_newer_than_the_table(monkeypatch, latest_end, shown):
    monkeypatch.setattr(eh.snap_store, "get", lambda k, s: ({"period_end": END, "revenue": 1.0}, 0, 1))
    q = [{"reported": True, "period_end": latest_end}]
    assert (eh.get("ABC", q) is not None) is shown


def test_a_read_that_found_nothing_is_never_shown(monkeypatch):
    monkeypatch.setattr(eh.snap_store, "get", lambda k, s: ({"none": "2026-12-11"}, 0, 1))
    assert eh.get("ABC", []) is None


def test_a_schedule_of_future_halves_is_not_the_half_reported(monkeypatch):
    store = {}
    monkeypatch.setattr(eh.snap_store, "get", lambda k, s: store.get((k, s)))
    monkeypatch.setattr(eh.snap_store, "put", lambda k, s, v, ttl: store.__setitem__((k, s), (v, 0, ttl)))
    notes = RELEASE + " Amortization: For the six months ended December 31, 2026 $ 509."
    sec = _SEC({"0001-26-2": notes})
    eh.refresh([("ABC", RECORD)], today=date(2026, 12, 11), client=sec)
    got = store[(eh._KIND, "ABC")][0]
    assert got["period_end"] == END and got["revenue"] == 8.3e6


def test_a_stored_future_half_is_never_shown(monkeypatch):
    bad = {"period_end": "2026-12-31", "filed": "2026-09-16", "revenue": None}
    monkeypatch.setattr(eh.snap_store, "get", lambda k, s: (bad, 0, 1))
    assert eh.get("ABC", [{"reported": True, "period_end": "2025-12-31"}]) is None

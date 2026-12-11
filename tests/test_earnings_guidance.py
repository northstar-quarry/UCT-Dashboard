"""Company guidance from the newswire: read, held to the record, and put beside the consensus."""
from __future__ import annotations

from datetime import date

import pytest

from api.services import earnings_guidance as eg
from api.services import earnings_intel as ei
from api.services import fundamentals_snapshot_store as store

DAY = date(2026, 10, 28)


@pytest.fixture(autouse=True)
def disk(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))


def got(text):
    return [(g["period"], g["q"] or g["year"], g["metric"], g["low"], g["high"], g["est"]) for g in eg.read(text)]


@pytest.mark.parametrize("text,want", [
    ("ACME Q3 2026 EARNINGS - ADJ EPS: $4.59 (EST $4.52) - SALES: $9.40B (EST $9.17B) - SEES Q4 ADJ EPS: $4.40 TO $4.50 (EST $4.46)",
     [("Q", 4, "eps", 4.40, 4.50, 4.46)]),
    ("ACME SEES 4Q REVENUE $15B TO $16B, EST. $17.05B", [("Q", 4, "revenue", 15e9, 16e9, 17.05e9)]),
    ("ACME Revenue $3.66B - Q4 guidance: $3.90B–$4.00B revenue, EPS $1.26–$1.30", [("Q", 4, "eps", 1.26, 1.30, None)]),
    ("ACME Raises FY26 revenue guide to $1.24B-$1.28B vs $1.17B est", [("FY", 2026, "revenue", 1.24e9, 1.28e9, 1.17e9)]),
    ("ACME SEES FY ADJUSTED EPS: $9.25 TO $9.75 (EST $9.42)", [("FY", None, "eps", 9.25, 9.75, 9.42)]),
    ("ACME 2Q ADJ EPS 52C, EST. 47C *ACME SEES 3Q ADJ EPS 52C TO 60C, EST. 55C", [("Q", 3, "eps", 0.52, 0.60, 0.55)]),
    ("ACME Sees FY Adjusted EPS: -$1.2 To -$0.85", [("FY", None, "eps", -1.2, -0.85, None)]),
    ("ACME SEES Q4 ORGANIC REVENUE: +13% TO +15% (EST +12.9%)", []),
    ("ACME Q3 revenue $1.2B vs $1.1B est, EPS $0.50 vs $0.45 est", []),          # results, not guidance
    ("ACME SEES FY GAAP EPS $2.00 TO $2.10", []),
    ("ACME SEES FY CLOUD REVENUE $2.0B TO $2.1B", []),                         # a segment, not the company
])
def test_what_a_print_says_is_to_come(text, want):
    assert got(text) == want


def rec(**kw):
    return {"quarters_currency": "USD", "currency": "USD",
            "quarters": [{"fiscal_year": 2026, "fiscal_quarter": 3, "report_date": "2026-10-27"}],
            "estimates": [{"fiscal_year": 2026, "fiscal_quarter": 4, "eps_estimate": 4.46, "revenue_estimate": 10e9}],
            "annual": {"reported": [], "estimates": [{"fiscal_year": 2026, "eps": 17.8}, {"fiscal_year": 2027, "eps": 19.5}]},
            **kw}


def g(period, q, metric, lo, hi, est=None, year=None):
    return {"period": period, "q": q, "year": year, "metric": metric, "low": lo, "high": hi, "est": est}


def test_the_next_quarter_and_the_year_are_taken():
    out = eg.accept([g("Q", 4, "eps", 4.4, 4.5, 4.46), g("FY", None, "eps", 17.82, 17.92)], rec(), DAY)
    assert out == {"2026-4": {"eps": [4.4, 4.5]}, "2026-0": {"eps": [17.82, 17.92]}}


@pytest.mark.parametrize("found,record,day", [
    ([g("Q", 1, "eps", 4.4, 4.5)], rec(), DAY),                                  # not the next quarter
    ([g("Q", 4, "eps", 9.0, 9.5)], rec(), DAY),                                  # another company's size
    ([g("Q", 4, "eps", 4.4, 4.5, est=9.1)], rec(), DAY),                         # its estimate is not ours
    ([g("Q", 4, "revenue", 30e9, 31e9)], rec(), DAY),
    ([g("Q", 4, "revenue", 8e9, 13e9)], rec(), DAY),                             # too wide to say anything
    ([g("Q", 4, "eps", 4.4, 4.5)], rec(), date(2026, 11, 20)),                   # nowhere near a report
    ([g("Q", 4, "eps", 4.4, 4.5)], rec(quarters_currency="TWD"), DAY),
    ([g("FY", None, "eps", 17.8, 17.9, year=2029)],
     rec(annual={"reported": [], "estimates": [{"fiscal_year": 2029, "eps": 17.8}]}), DAY),     # years ahead
    ([g("Q", 4, "revenue", 10e9, 10.2e9, est=14e9)], rec(), DAY),
    ([g("Q", 4, "eps", 4.4, 4.5)], rec(estimates=[]), DAY),                    # nothing to set it against
])
def test_anything_that_does_not_fit_the_record_is_left_out(found, record, day):
    assert eg.accept(found, record, day) == {}


def test_a_new_range_keeps_the_one_it_replaced_and_lands_on_the_rows():
    eg._keep("AAA", {"2026-0": {"eps": [17.7, 17.9]}}, date(2026, 7, 28))
    eg._keep("AAA", {"2026-0": {"eps": [17.82, 17.92]}}, DAY)
    eg._keep("AAA", {"2026-0": {"eps": [17.82, 17.92]}}, DAY)
    rows = [{"fiscal_year": 2026}, {"fiscal_year": 2027}, {"fiscal_year": 2026, "converted": True}]   # converted: not its currency
    eg.attach("AAA", rows, annual=True)
    assert rows[0] == {"fiscal_year": 2026, "guide_eps": [17.82, 17.92], "guide_eps_was": [17.7, 17.9],
                       "guide_day": "2026-10-28"}
    assert rows[1] == {"fiscal_year": 2027} and "guide_eps" not in rows[2]


def test_a_pass_reads_new_headlines_patches_the_record_and_marks_it(monkeypatch):
    from api.services import earnings_live
    store.put(ei._KIND, "ACME", rec(meta={"retrieved_at": 5}), 9e6)
    lines = [{"seq": 1, "source": "TX-News1", "at_ms": 1793224800000,   # 2026-10-28 ET
              "content": "ACME Q3 EARNINGS - SEES Q4 ADJ EPS: $4.40 TO $4.50 (EST $4.46)"},
             {"seq": 2, "source": "TX-PressRelease", "at_ms": 1793224800000,
              "content": "ACME SEES Q4 ADJ EPS: $4.41 TO $4.49"}]                 # a release is not read
    asked = []
    monkeypatch.setattr(eg, "_headlines", lambda after, now: asked.append(after) or [x for x in lines if x["seq"] > (after or 0)])
    assert eg.tick() == 1 and eg.tick() == 0 and asked == [0, 2]
    assert not eg._behind["now"]
    r = store.get(ei._KIND, "ACME")[0]
    assert r["estimates"][0]["guide_eps"] == [4.4, 4.5] and r["meta"]["retrieved_at"] > 5
    assert earnings_live.changed_at("ACME") == r["meta"]["retrieved_at"]


def test_a_full_batch_means_more_are_waiting_and_the_next_comes_at_once(monkeypatch):
    lines = [{"seq": i, "source": "TX-News1", "at_ms": 1793224800000, "content": "nothing here"} for i in range(1, 6)]
    monkeypatch.setattr(eg, "_BATCH", 3)
    monkeypatch.setattr(eg, "_headlines", lambda after, now: [x for x in lines if x["seq"] > after][:3])
    eg.tick()
    assert eg._behind["now"]
    eg.tick()
    assert not eg._behind["now"] and store.get(eg._CURSOR, "*")[0] == {"seq": 5}
    waits = []

    def sleep(s):
        waits.append(s)
        if len(waits) == 3:
            raise SystemExit
    eg._behind["now"] = True
    monkeypatch.setattr(eg, "tick", lambda: eg._behind.update(now=len(waits) < 2) or 0)
    monkeypatch.setattr(eg.time, "sleep", sleep)
    monkeypatch.setattr(eg, "datetime", type("D", (), {"now": staticmethod(lambda tz: __import__("datetime").datetime(2026, 12, 12, 23, 0))}))
    with pytest.raises(SystemExit):
        eg.loop()                                   # a Saturday night: only the catch-up runs
    assert waits == [150, 3, 60]

"""What a share paid in the year to a past day (api/services/screener/asof_dividends.py), and where a rebuilt day gets its yield.

The dividends of the named companies are public record; every other number is made up."""
from __future__ import annotations

import datetime
import gzip
import json

import pytest

from api.services import reference_corp_actions as rca
from api.services.screener import asof_backfill as B
from api.services.screener import asof_dividends as V
from api.services.screener import asof_money, asof_traded, fmp_history

pay = lambda *rows, special=False: [[day, dollars, special] for day, dollars in rows]
QUARTERLY = pay((20151105, 0.5), (20160204, 0.52), (20160505, 0.52), (20160804, 0.52), (20161103, 0.52), (20170202, 0.55), (20170504, 0.55))


def year(session, payments=(), second=(), splits=(), american=True):
    paid, more = list(payments), [list(r) for r in second]
    return V.a_year(*(V.ordinary(paid, more, splits) if american else (paid, more)), session, splits, american)


@pytest.mark.parametrize("session, dollars", [
    (20161102, 2.06), (20161103, 2.08), (20170201, 2.08),                 # the day before a payment and the day of it: four, never five or three
    (20170503, 2.11), (20170504, 2.14), (20170815, 2.14),                 # the next one is late: PayPal's came two weeks after last year's
    (20171010, 1.62), (20180215, 1.10), (20180401, 0.55), (20180607, 0.55), (20180608, 0.0),   # it has stopped: one after another goes
    (20151104, 0.0)])
def test_d1_a_year_holds_each_quarter_once(session, dollars):
    assert year(session, QUARTERLY) == pytest.approx(dollars)


def test_d1_once_a_year_and_every_month():
    yearly, monthly = pay((20150610, 1.0), (20160622, 1.1), (20170614, 1.2)), pay(*((2016 * 10000 + m * 100 + 15, 0.1) for m in range(1, 13)), (20170113, 0.1))
    assert [year(s, yearly) for s in (20160621, 20160622, 20170613, 20170614)] == [1.0, 1.1, 1.1, 1.2]
    assert [year(s, monthly) for s in (20161214, 20161215, 20170112, 20170113)] == pytest.approx([1.1, 1.2, 1.2, 1.2])


def test_d2_the_years_payments_are_on_the_shares_of_the_day():
    """Apple paid $0.77, $0.77, $0.82 and $0.82 on the shares of before its 4 for 1 of 2020-08-31, and $0.205 since."""
    apple = pay((20191107, 0.77), (20200207, 0.77), (20200508, 0.82), (20200807, 0.82), (20201106, 0.205))
    four = [("2014-06-09", 7.0), ("2020-08-31", 4.0)]
    assert year(20200828, apple, splits=four) == pytest.approx(3.18) and year(20200831, apple, splits=four) == pytest.approx(0.795)
    assert year(20201106, apple, splits=four) == pytest.approx((0.77 + 0.82 + 0.82) / 4 + 0.205)
    assert year(20200831, apple, splits=None) == pytest.approx(3.18)      # nobody has asked for its splits


def test_d3_a_special_payment_is_no_yield_of_an_american_company():
    """Costco's $15 of December 2023; Petrobras calls ordinary ones special. One in another money makes the year unknown."""
    costco = sorted(pay((20230504, 1.02), (20230824, 1.02), (20231102, 1.02), (20240208, 1.02)) + pay((20231227, 15.0), special=True))
    assert year(20240301, costco) == pytest.approx(4.08) and year(20240301, costco, american=False) == pytest.approx(19.08)
    assert year(20240301, pay((20231227, 15.0), special=True)) == 0.0
    assert year(20240301, [*costco, [20240229, None, False]]) is None


def test_d4_the_record_that_knows_more_of_the_year_is_gone_by():
    second = [(20160204, 0.4), (20160505, 0.4), (20160804, 0.4), (20161103, 0.4)]
    assert year(20161201, QUARTERLY[1:5], second) == pytest.approx(2.08)                    # as many: what was paid, not what a spin-off made of it
    assert year(20161201, QUARTERLY[3:5], second) == pytest.approx(1.6) == year(20161201, [], second)
    assert year(20161201, [], second, [("2018-01-02", 2.0)]) == pytest.approx(3.2)         # it lists them on today's shares
    # it calls none special: one the first does is left out here too, beside an ordinary one of that day, and so is a spin-off it
    # lists among them (Altria's of Kraft)
    special = pay((20160805, 1.0), special=True)
    for once in (1.0, 0.8, 1.3):                                                           # by what a spin-off since made of it
        assert year(20161201, special, sorted([*second, (20160803, once)])) == pytest.approx(1.6)
        assert year(20161201, special, sorted([*second, (20160803, once)]), american=False) == pytest.approx(1.6 + once)
    assert year(20161201, special, sorted([*second, (20160730, 1.0)])) == pytest.approx(2.6)                          # another day's
    assert year(20161201, special, second) == pytest.approx(1.6)                           # it does not list it: the ordinary one stays
    assert year(20161201, special, sorted([*second, (20160803, 0.5)]), [("2018-01-02", 2.0)]) == pytest.approx(3.2)
    assert year(20161201, [], [*second, (20160901, 30.0)]) == pytest.approx(1.6) and year(20161201, [], [*second, (20160901, 1.1)]) == pytest.approx(2.7)
    assert year(20161201, [], [*second, (20160901, 30.0)], american=False) == pytest.approx(31.6)


def test_d5_the_payments_are_of_the_company_and_not_of_the_ticker(monkeypatch):
    former = {"BBWI": [["LTD", 20060103, 20131129], ["LB", 20131202, 20210802]], "IR": [["GDI", 20170512, 20200228]], "BNY": [["BK", 20060103, 20260520]]}
    monkeypatch.setattr(asof_traded, "former", lambda: former)
    days = lambda got: [[r[0] for r in rows] for rows in got]
    # filed under the new ticker alone, back to before the first day of the charts
    record = {"BBWI": pay((20050302, 0.15), (20070302, 0.15), (20150302, 0.5), (20210901, 0.15)), "LB": pay((20210604, 0.15), (20210901, 9.9))}
    assert days(V.whose("BBWI", record, 20060103)) == [[20050302, 20070302, 20210604, 20210901], []]
    # Gardner Denver paid nothing: what is on record under IR for its days is the old Ingersoll-Rand's
    record = {"IR": pay((20160601, 0.32), (20180601, 0.45), (20211110, 0.02))}
    assert days(V.whose("IR", record, 20200302)) == [[20211110], [20160601, 20180601]]
    # another company's under the ticker, up to the day it became the bank's
    record = {"BNY": pay((20260206, 0.051), (20260727, 0.63)), "BK": pay((20260130, 0.53), (20260727, 9.9))}
    assert days(V.whose("BNY", record, 20260521)) == [[20260130, 20260727], [20260206]]
    assert V.of(["BNY", "XYZ"], record).keys() == {"BNY", "BK"}
    assert days(V.whose("NEW", {"NEW": pay((20160601, 1.0), (20190601, 1.0))}, 20180102)) == [[20190601], [20160601]]


def test_d5_a_second_kind_of_share_is_filed_with_and_without_its_dot():
    record = {"HEIA": pay((20150701, 0.06), (20190701, 0.07)), "HEI-A": pay((20190701, 0.07), (20230701, 0.1)), "HEI": pay((20230701, 0.1))}
    assert V.of(["HEI-A"], record) == {"HEI-A": pay((20150701, 0.06), (20190701, 0.07), (20230701, 0.1))}
    assert V.of(["HEI", "GS-PA", "A"], {**record, "GSPA": pay((20190701, 9.0))}) == {"HEI": pay((20230701, 0.1))}


class Vendor:
    """The market's dividends, by ex-date; `most`: more in one answer is refused as too many pages."""
    def __init__(self, monkeypatch, tmp_path, rows, most=99, refusals=0):
        self.rows, self.most, self.refusals, self.asked, self.waited = rows, most, refusals, [], []
        monkeypatch.setenv("DATA_DIR", str(tmp_path))
        monkeypatch.setattr(rca, "fetch_market_dividends_strict", self)
        monkeypatch.setattr(V.time, "sleep", self.waited.append)

    def __call__(self, first, last):
        self.asked.append((first, last))
        cause = None
        if self.refusals:
            self.refusals -= 1
            cause = RuntimeError("slow down")
        got = [r for r in self.rows if first <= r["ex_dividend_date"] <= last]
        if len(got) > self.most:
            cause = RuntimeError("more than so many pages")
            cause.code = "truncated"
        if cause:
            raise rca.CorpActionsUnavailable("failed") from cause
        return got


def row(ticker, day, dollars, kind="CD", currency="USD"):
    return {"ticker": ticker, "ex_dividend_date": day, "cash_amount": dollars, "currency": currency, "dividend_type": kind}


def test_d6_the_record_is_read_once_and_its_newest_weeks_again(monkeypatch, tmp_path):
    rows = [row("KO", "2005-03-13", 0.28), row("BF.B", "2005-03-14", 0.2), row("COST", "2005-03-14", 7.0, "SC"), row("TM", "2005-03-15", 90.0, currency="JPY"), row("KO", "2005-06-13", 0.28)]
    vendor = Vendor(monkeypatch, tmp_path, rows)
    got = V.fetch(datetime.date(2005, 6, 30))
    assert got == {"KO": pay((20050313, 0.28), (20050613, 0.28)), "BF-B": pay((20050314, 0.2)), "COST": pay((20050314, 7.0), special=True), "TM": pay((20050315, None))}
    assert vendor.asked[0][0] == "2005-01-01" and vendor.asked[-1][1] == "2005-06-30"
    assert all(a[1] < b[0] for a, b in zip(vendor.asked, vendor.asked[1:]))                 # every day once
    # weeks later: the newest are asked for again, and what the vendor has put right there replaces what is kept
    rows[-1] = row("KO", "2005-06-14", 0.29)
    rows.append(row("KO", "2005-07-01", 0.3))
    vendor.asked.clear()
    assert V.fetch(datetime.date(2005, 7, 5))["KO"] == pay((20050313, 0.28), (20050614, 0.29), (20050701, 0.3))
    assert vendor.asked[0][0] == "2005-05-16"
    # a run that ends earlier loses none of it
    assert V.fetch(datetime.date(2005, 4, 1))["KO"][-1][0] == 20050701


def test_d6_too_many_pages_are_asked_for_in_halves_and_a_refusal_waited_for(monkeypatch, tmp_path):
    rows = [row(f"T{i}", f"2005-01-{i:02d}", 1.0) for i in range(1, 11)]
    vendor = Vendor(monkeypatch, tmp_path, rows, most=3)
    assert sorted(V.fetch(datetime.date(2005, 1, 10))) == sorted(r["ticker"] for r in rows)
    assert set(vendor.waited) == {V.PAUSE_S}                                                # nothing to wait for: the span was too long
    vendor = Vendor(monkeypatch, tmp_path / "again", rows, refusals=2)
    (tmp_path / "again").mkdir()
    assert len(V.fetch(datetime.date(2005, 1, 10))) == 10 and vendor.waited == [V.PAUSE_S, V.WAITS_S[0], V.PAUSE_S, V.WAITS_S[1], V.PAUSE_S]


def test_d6_no_answer_is_not_nothing_paid(monkeypatch, tmp_path):
    vendor = Vendor(monkeypatch, tmp_path, [row("KO", "2005-01-03", 0.28)])
    V.fetch(datetime.date(2005, 1, 10))
    vendor.refusals = 99
    with pytest.raises(rca.CorpActionsUnavailable):
        V.fetch(datetime.date(2005, 3, 10))
    kept = json.load(gzip.open(V.path(), "rt"))
    assert kept == {"until": 20050110, "paid": {"KO": [[20050103, 0.28, False]]}} and [p.name for p in tmp_path.iterdir()] == ["screener_history_dividends.json.gz"]


def test_d7_the_yield_and_the_part_of_the_earnings():
    held = {"price": 50.0, "eps_ttm": 4.0, "dividend_yield": 0.09, "payout_ratio": 1.0}
    put = lambda dollars, own_books=True, **more: (lambda r: (V.put(r, dollars, own_books), {c: r.get(c) for c in ("dividend_yield", "payout_ratio")})[1])({**held, **more})
    assert put(1.0) == {"dividend_yield": 2.0, "payout_ratio": 25.0} and put(1.0, eps_ttm=-2.0) == {"dividend_yield": 2.0, "payout_ratio": -50.0}
    assert put(1.0, eps_ttm=None) == {"dividend_yield": 2.0, "payout_ratio": None}         # the filings' year was another
    assert put(0.0) == {"dividend_yield": 0.0, "payout_ratio": 0.0}
    assert put(1.0, own_books=False) == {"dividend_yield": 2.0, "payout_ratio": 1.0}       # a receipt: both sides for one share at home
    assert put(None) == {"dividend_yield": 0.09, "payout_ratio": 1.0} == put(1.0, price=None)
    assert put(None, own_books=False) == {"dividend_yield": None, "payout_ratio": 1.0}     # the filings' is not over a price in dollars


def test_d8_whom_a_part_of_the_names_is_given_a_year_for(monkeypatch):
    monkeypatch.setattr(asof_traded, "former", lambda: {})
    statics = {"FUND": {"is_etf": True}, "HERE": {"country": "US", "security_type": "Stock", asof_money.SETTLED: "USD"}, "THERE": {"country": "BR", "security_type": "Stock", asof_money.SETTLED: "BRL"},
               "PAPER": {"country": "BR", "security_type": "ADR"}, "NEW": {"country": "US", "security_type": "Stock"}}
    record = {t: sorted(pay((20160601, 1.0), (20160901, 1.0)) + pay((20161001, 5.0), special=True)) for t in statics}
    listed = {"HERE": {fmp_history.PAID: [[20160301, 0.5], [20160601, 1.0], [20160901, 1.0]]}, "NEW": {fmp_history.PAID: [[20160301, 0.5], [20160601, 1.0], [20160901, 1.0]]}}
    got = B._given({20161201: list(statics), 20160701: ["NEW"], 20160102: ["NEW", "HERE"]}, statics, {}, {"HERE": 20060103, "NEW": 20160815}, record, listed)
    assert got == {20161201: {"HERE": (2.5, True), "THERE": (7.0, False), "PAPER": (7.0, False), "NEW": (1.0, True)},
                   20160701: {"NEW": (1.0, True)},                                         # of the company that had the ticker, by the record alone
                   20160102: {"NEW": (None, True), "HERE": (0.0, True)}}                   # ... and none on record is not none paid


def test_d9_the_second_sources_list_comes_with_the_statements(tmp_path):
    doc = {"v": fmp_history.DOC_VERSION, "symbol": "TEST", "income": [], "balance": [], "cash": [], "dividends": [
        {"date": "2009-05-15", "adjDividend": 0.25}, {"date": "2009-02-15", "adjDividend": 0.24}, {"date": None, "adjDividend": 1.0}, {"date": "2009-08-15", "adjDividend": 0}]}
    (tmp_path / "TEST.json").write_text(json.dumps(doc))
    want = {"eps_diluted_ttm", fmp_history.PAID}
    assert fmp_history.merged("TEST", {"equity": [[1.0, 2.0, "2009-03-31", "x"]]}, None, str(tmp_path), want) == {
        "equity": [[1.0, 2.0, "2009-03-31", "x"]], fmp_history.PAID: [[20090215, 0.24], [20090515, 0.25]]}
    assert fmp_history.PAID not in fmp_history.merged("TEST", {}, None, str(tmp_path), {"eps_diluted_ttm"})

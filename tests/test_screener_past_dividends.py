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

pay = lambda *rows, kind=0: [[day, dollars, kind] for day, dollars in rows]
QUARTERLY = pay((20151105, 0.5), (20160204, 0.52), (20160505, 0.52), (20160804, 0.52), (20161103, 0.52), (20170202, 0.55), (20170504, 0.55))


days_of = lambda rows: [r[0] for r in rows]


def year(session, payments=(), second=(), splits=(), american=True, filed=None):
    return V.a_year(V.together(list(payments), [list(r) for r in second], splits, american, filed), session, splits, american)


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
    costco = sorted(pay((20230504, 1.02), (20230824, 1.02), (20231102, 1.02), (20240208, 1.02)) + pay((20231227, 15.0), kind=V.SPECIAL))
    assert year(20240301, costco) == pytest.approx(4.08) and year(20240301, costco, american=False) == pytest.approx(19.08)
    assert year(20240301, pay((20231227, 15.0), kind=V.SPECIAL)) == 0.0
    assert year(20240301, [*costco, [20240229, None, 0]]) is None
    # its $10 of December 2020 was not called special, only one with no rhythm: so were ordinary ones (AT&T's of January 2005)
    costco = pay((20200813, 0.7), (20201029, 0.7), (20210204, 0.7), (20210429, 0.79)) + pay((20201201, 10.0), kind=V.ONCE)
    assert year(20210701, sorted(costco)) == pytest.approx(2.89) and year(20210701, sorted(costco), american=False) == pytest.approx(12.89)
    assert year(20210701, sorted([*costco[:4], [20201201, 2.0, V.ONCE]])) == pytest.approx(4.89)
    assert year(20210701, pay((20201029, 0.7), (20210204, 0.7)) + pay((20210429, 10.0), kind=V.ONCE)) == pytest.approx(11.4)      # too few to say what is usual


SECOND = [(20160204, 0.4), (20160505, 0.4), (20160804, 0.4), (20161103, 0.4)]


def test_d4_what_both_know_is_what_was_paid():
    """The second source's amounts are cut down by every spin-off since: AT&T's $0.42 stands at $0.3172."""
    assert year(20161201, QUARTERLY[1:5], SECOND) == pytest.approx(2.08)
    assert year(20161201, QUARTERLY[1:5], [(day + 2, 0.4) for day, _d in SECOND]) == pytest.approx(2.08)
    assert year(20161201, QUARTERLY[1:2], SECOND) == pytest.approx(0.52 + 1.2)              # one alone does not say by how much
    assert year(20161201, [], SECOND) == pytest.approx(1.6) and year(20161201, [], SECOND, [("2018-01-02", 2.0)]) == pytest.approx(3.2)   # on today's shares
    # Honeywell's of November 9 is listed on the 8th as well, at double the amount
    honeywell = pay((20230511, 1.03), (20230810, 1.03), (20231109, 1.08), (20240229, 1.08))
    assert year(20240513, honeywell, [(20230511, 1.0802), (20230810, 1.0802), (20231108, 2.16), (20231109, 1.1327), (20240229, 1.0675)]) == pytest.approx(4.22)
    assert year(20240513, honeywell, [(20230511, 1.0802), (20230810, 1.0802), (20231109, 1.1327), (20231110, 2.16), (20240229, 1.0675)]) == pytest.approx(4.22)


def test_d4_a_hole_of_the_one_is_filled_from_the_other_at_what_was_paid():
    att = pay((20100106, 0.42), (20100407, 0.42), (20101006, 0.42), (20110406, 0.43))                    # none of July 2010 and January 2011
    second = [(20100106, 0.3172), (20100407, 0.3172), (20100707, 0.3172), (20101006, 0.3172), (20110106, 0.3248), (20110406, 0.3248)]
    assert year(20110331, att, second) == pytest.approx(0.42 * 3 + 0.43, rel=2e-3)
    assert [r[0] for r in V.together(att, second, None, True) if r[2] == V.ONCE] == [20100707, 20110106]
    # the same across a 2 for 1: the first is on the shares of each day, the second on today's
    halves = lambda rows: [[r[0], r[1] / 2, *r[2:]] for r in rows]
    assert year(20110331, att[:1] + halves(att[1:]), halves(second), [("2010-02-01", 2.0)]) == pytest.approx((0.42 * 3 + 0.43) / 2, rel=2e-3)
    assert year(20100129, att[:1] + halves(att[1:]), halves(second), [("2010-02-01", 2.0)]) == pytest.approx(0.42)
    # the second has none of August: a payment three weeks from one it has is no hole
    assert year(20161201, QUARTERLY[1:5], [SECOND[0], SECOND[1], SECOND[3]]) == pytest.approx(2.08)
    assert year(20161201, sorted([*QUARTERLY[1:5], [20160825, 0.52, 0]]), SECOND) == pytest.approx(2.08)
    assert year(20161201, QUARTERLY[1:5], sorted([*SECOND, (20160825, 0.4)])) == pytest.approx(2.08)
    # with nothing from the other source each stands
    assert year(20161201, sorted([*QUARTERLY[1:5], [20160825, 0.52, 0]])) == pytest.approx(2.6) and year(20161201, [], sorted([*SECOND, (20160825, 0.4)])) == pytest.approx(2.0)


def test_d4_two_companies_under_one_ticker():
    """AT&T of today was SBC until 2005-11: the vendor files its payments and the old AT&T's under T."""
    first = pay((20050329, 0.2375), (20050406, 0.3225), (20050706, 0.3225), (20050706, 0.2375), (20051005, 0.2375), (20051005, 0.3225), (20060106, 0.3325), (20060406, 0.3325))
    second = [(20050406, 0.2435), (20050706, 0.2435), (20051005, 0.2435), (20060106, 0.2511), (20060406, 0.2511)]
    assert year(20060110, first, second) == pytest.approx(0.3225 * 3 + 0.3325)
    # two of one company on one day are both meant (Petrobras' interest and dividend)
    two = pay((20160204, 0.4), (20160505, 0.4), (20160804, 0.3), (20160804, 0.1), (20161103, 0.4))
    assert year(20161201, two, SECOND, american=False) == pytest.approx(1.6)
    assert year(20161201, two, [*SECOND[:2], (20160804, 0.3), (20160804, 0.1), SECOND[3]], american=False) == pytest.approx(1.6)


def test_d4_two_halves_on_one_day_are_two_payments():
    """Freeport pays a base and a variable dividend of the same amount; the vendor has called the second one special for a while, and
    has only one of the two later on. Rollins' extra of a November is one-time."""
    days = (20220113, 20220413, 20220714, 20221013, 20230112, 20230413, 20230713)
    second = [(day, 0.075) for day in days for _half in (1, 2)]
    first = [r for day in days[:3] for r in ([day, 0.075, 0], [day, 0.075, V.SPECIAL])] + [[day, 0.075, 0] for day in days[3:]]
    assert year(20230801, first, second) == year(20221231, first, second) == year(20220901, first + [[20211013, 0.15, 0]], second) == pytest.approx(0.6)
    # once or twice is not its way
    assert year(20221231, first[:4] + first[6:], second[:4] + second[6::2]) == pytest.approx(0.225)
    assert year(20221101, first, second[:7]) == pytest.approx(0.525)
    # two under one ticker are two; the same one filed under both spellings is one
    paid = {"FCX": pay((20220113, 0.075), (20220113, 0.075)), "HEI-A": pay((20220103, 0.09)), "HEIA": pay((20220103, 0.09), (20220701, 0.09))}
    assert days_of(V._under("FCX", paid)) == [20220113, 20220113] and days_of(V._under("HEI-A", paid)) == [20220103, 20220701]


def test_d4_a_spin_off_within_a_hole_is_placed_by_the_filings():
    """ITT paid $0.25 a quarter to 2011-08, $0.091 after it had split in three; the vendor has none from 2011 to 2015, and the second
    source has the old ones at a third."""
    quarters = [y * 10000 + md for y in range(2010, 2017) for md in (228, 518, 824, 1108)]
    paid = {q: 0.25 if q < 20111031 else 0.091 for q in quarters}
    second = [(q, paid[q] / 3.0 if q < 20111031 else paid[q]) for q in quarters]
    first = [[q, paid[q], 0] for q in quarters if not 20110101 < q < 20150601]

    def filed(session):
        """A year's by the quarters reported by then."""
        done = [q for q in quarters if V._date(q) + (V._date(20110220) - V._date(20110101)) <= V._date(session)]
        return sum(paid[q] for q in done[-4:]) if len(done) >= 4 else None
    for session, dollars in ((20110331, 1.0), (20110901, 1.0), (20111231, 0.841), (20121130, 0.364), (20140630, 0.364)):
        assert year(session, first, second, filed=filed) == pytest.approx(dollars, rel=2e-3), session
    assert year(20121130, first, second) == pytest.approx(1.092) != year(20140630, first, second)          # without them by the nearest: to 2013
    assert year(20121130, first, second, filed=lambda session: None) == pytest.approx(1.092)
    # `second` and `filed` are on today's shares, twice as many
    assert year(20121130, first, [(q, d / 2) for q, d in second], [("2016-12-31", 2.0)], filed=lambda s: (filed(s) or 0) / 2) == pytest.approx(0.364, rel=2e-3)


def test_d4_one_paid_in_another_currency_is_known_from_the_second():
    enbridge = pay((20160204, None), (20160505, None), (20160804, None), (20161103, None))
    assert year(20161201, enbridge, SECOND, american=False) == pytest.approx(1.6) and year(20161201, enbridge, american=False) is None
    assert year(20161201, enbridge, SECOND[:3], american=False) is None                                      # the last one is not


def test_d4_the_second_source_calls_none_special():
    """One the first does is left out here too, beside an ordinary one of that day, and so is a spin-off it lists among them (Altria's of
    Kraft)."""
    special = pay((20160805, 1.0), kind=V.SPECIAL)
    for once in (1.0, 0.8, 1.3):                                                           # by what a spin-off since made of it
        assert year(20161201, special, sorted([*SECOND, (20160803, once)])) == pytest.approx(1.6)
    assert year(20161201, special, sorted([*SECOND, (20160725, 1.0)])) == pytest.approx(2.6)                          # another day's
    assert year(20161201, special, SECOND) == pytest.approx(1.6)                           # it does not list it: the ordinary one stays
    assert year(20161201, special, sorted([*SECOND, (20160803, 0.5)]), [("2018-01-02", 2.0)]) == pytest.approx(3.2)
    assert year(20161201, [], [*SECOND, (20160925, 30.0)]) == pytest.approx(1.6) and year(20161201, [], [*SECOND, (20160925, 1.1)]) == pytest.approx(2.7)
    assert year(20161201, [], [*SECOND, (20160925, 30.0)], american=False) == pytest.approx(31.6)


def test_d5_the_payments_are_of_the_company_and_not_of_the_ticker(monkeypatch):
    former = {"BBWI": [["LTD", 20060103, 20131129], ["LB", 20131202, 20210802]], "IR": [["GDI", 20170512, 20200228]], "BNY": [["BK", 20060103, 20260520]]}
    monkeypatch.setattr(asof_traded, "former", lambda: former)
    days = lambda got: [[r[0] for r in rows] for rows in got]
    # filed under the new ticker alone, back to before the first day of the charts, or from some year on
    record = {"BBWI": pay((20050302, 0.15), (20070302, 0.15), (20150302, 0.5), (20210901, 0.15)), "LB": pay((20210604, 0.15), (20210901, 9.9))}
    assert days(V.whose("BBWI", record, 20060103)) == [[20050302, 20070302, 20150302, 20210604, 20210901], []]
    record["BBWI"] = sorted(record["BBWI"] + pay((20210602, 0.16)))                                                # the same one under both
    assert days(V.whose("BBWI", record, 20060103)) == [[20050302, 20070302, 20150302, 20210604, 20210901], []]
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


def row(ticker, day, dollars, kind="CD", currency="USD", frequency=4):
    return {"ticker": ticker, "ex_dividend_date": day, "cash_amount": dollars, "currency": currency, "dividend_type": kind, "frequency": frequency}


def test_d6_the_record_is_read_once_and_its_newest_weeks_again(monkeypatch, tmp_path):
    rows = [row("KO", "2005-03-13", 0.28), row("BF.B", "2005-03-14", 0.2), row("COST", "2005-03-14", 7.0, "SC"), row("TM", "2005-03-15", 90.0, currency="JPY"), row("KO", "2005-06-13", 0.28)]
    vendor = Vendor(monkeypatch, tmp_path, rows)
    got = V.fetch(datetime.date(2005, 6, 30))
    assert got == {"KO": pay((20050313, 0.28), (20050613, 0.28)), "BF-B": pay((20050314, 0.2)), "COST": pay((20050314, 7.0), kind=V.SPECIAL), "TM": pay((20050315, None))}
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
    assert kept == {"until": 20050110, "paid": {"KO": [[20050103, 0.28, 0]]}} and [p.name for p in tmp_path.iterdir()] == ["screener_history_dividends.json.gz"]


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
    record = {t: sorted(pay((20160601, 1.0), (20160901, 1.0)) + pay((20161001, 5.0), kind=V.SPECIAL)) for t in statics}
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

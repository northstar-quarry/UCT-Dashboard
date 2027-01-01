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
NO_CHART = lambda ticker: []


def year(session, payments=(), second=(), splits=(), american=True, filed=None, price=None):
    return V.a_year(V.together(list(payments), [list(r) for r in second], splits, american, filed, price), session, splits, american)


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
    # ... and one of the two alone fills the hole if the vendor has none of that November
    assert year(20240513, [*honeywell[:2], honeywell[3]], [(20230511, 1.0802), (20230810, 1.0802), (20231108, 2.16), (20231109, 1.1327), (20240229, 1.0675)]) == pytest.approx(4.22, rel=1e-3)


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
    # once or twice is not its way: the second source has Host Hotels' of 2007-12-27 twice
    assert year(20161201, QUARTERLY[1:5], sorted([*SECOND, SECOND[2]])) == pytest.approx(2.08)
    assert year(20221231, first[:4] + first[6:], second[:4] + second[6::2]) == pytest.approx(0.225)
    assert year(20221101, first, second[:7]) == pytest.approx(0.525)
    # two under one ticker are two; the same one filed under both spellings is one
    paid = {"FCX": pay((20220113, 0.075), (20220113, 0.075)), "HEI-A": pay((20220103, 0.09)), "HEIA": pay((20220103, 0.09), (20220701, 0.09))}
    assert days_of(V._under("FCX", paid)) == [20220113, 20220113] and days_of(V._under("HEI-A", paid)) == [20220103, 20220701]


YEARS = [y * 10000 + 510 for y in range(2012, 2022)]


@pytest.mark.parametrize("rows, dollars, american, splits", [
    # UBS: three years the vendor has the half from its reserves alone, the whole before and after
    ({2015: (0.30, 0.60), 2016: (0.325, 0.65), 2017: (0.35, 0.70)}, {2015: 0.60, 2016: 0.65, 2017: 0.70}, False, None),
    ({2015: (0.30, 0.60), 2016: (0.325, 0.65), 2017: (0.35, 0.70)}, {2015: 0.30, 2016: 0.325, 2017: 0.35}, True, None),        # an American one
    ({2015: (0.30, 0.30), 2016: (0.325, 0.325), 2017: (0.35, 0.35)}, {2015: 0.30, 2016: 0.325, 2017: 0.35}, False, [("2020-01-02", 2.0)]),   # or before a split
    # the double is a slip of the second source's: the vendor's runs on
    ({2015: (0.60, 1.20), 2016: (0.65, 1.30), 2017: (0.70, 1.40)}, {2015: 0.60, 2016: 0.65, 2017: 0.70}, False, None),
    # no half: another payment, or a tax
    ({2015: (0.36, 0.60), 2016: (0.39, 0.65), 2017: (0.42, 0.70)}, {2015: 0.36, 2016: 0.39, 2017: 0.42}, False, None),
    # Petrobras: what it pays swings, so no run says which; five in a row are no slip, and four may be
    ({2014: (0.45, 0.9), 2015: (0.6, 1.2), 2016: (0.1, 0.2), 2017: (0.25, 0.5), 2018: (0.4, 0.8)}, {2014: 0.9, 2015: 1.2, 2016: 0.2, 2017: 0.5, 2018: 0.8}, False, None),
    ({2014: (0.45, 0.9), 2015: (0.6, 1.2), 2016: (0.1, 0.2), 2017: (0.4, 0.8)}, {2014: 0.45, 2015: 0.6, 2016: 0.1, 2017: 0.4}, False, None),
    # ... and the last ones
    ({2019: (0.40, 0.80), 2020: (0.42, 0.84), 2021: (0.44, 0.88)}, {2019: 0.80, 2020: 0.84, 2021: 0.88}, False, None)])
def test_d4_a_part_of_what_a_company_abroad_paid(rows, dollars, american, splits):
    """`rows`: the years the two differ in, the rest runs on; each payment is that year's yield."""
    usual = {day // 10000: 0.5 + 0.03 * i for i, day in enumerate(YEARS)}
    first = [[day, rows.get(day // 10000, (usual[day // 10000],))[0], 0] for day in YEARS]
    second = [(day, rows.get(day // 10000, (0, usual[day // 10000] / (2.0 if splits and day < 20200102 else 1.0)))[1]) for day in YEARS]
    got = {y: year(y * 10000 + 601, first, second, splits, american) for y in usual}
    assert got == pytest.approx({**usual, **dollars})


def test_d4_anothers_payments_do_not_make_a_hole():
    """What is usual is the time between two of the second source's: a fund's monthly ones in the vendor's record are no rhythm of it."""
    monthly = pay((20160304, 0.1), (20160404, 0.1), (20160604, 0.1), (20160704, 0.1), (20160904, 0.1), (20161004, 0.1))
    assert year(20161201, sorted([*QUARTERLY[1:5], *monthly]), SECOND) == pytest.approx(2.08)


def test_d4_the_filings_bear_witness_without_the_second_sources_own_numbers():
    """The store's series has the second source's quarters where the filings have none; some are filed below zero."""
    stamp = lambda day: datetime.datetime.fromisoformat(day + "T21:00:00+00:00").timestamp()
    points = [[stamp("2012-05-01"), 1.0, "2012-03-31"], [stamp("2012-08-01"), 1.05, "2012-06-30", fmp_history.METHOD], [stamp("2012-11-01"), -0.2, "2012-09-30"],
              [stamp("2013-02-20"), 1.2, "2012-12-31", "x"]]
    filed = V.by_filings({"dividends_per_share_ttm": points, "eps_diluted_ttm": [[stamp("2012-05-01"), 9.0, "2012-03-31"]]})
    assert [filed(day) for day in (20120430, 20120502, 20120802, 20121102, 20130221)] == [None, 1.0, 1.0, None, 1.2]
    assert V.by_filings(None)(20120502) is None is V.by_filings({"dividends_per_share_ttm": [[stamp("2012-05-01"), None, "2012-03-31"]]})(20120502)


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
    # a run asks the company's own filings, where they are in dollars and for the listed share: a receipt's are neither
    stamp = lambda q: datetime.datetime.combine(V._date(q) + datetime.timedelta(days=50), datetime.time(21), datetime.timezone.utc).timestamp()
    said = [[stamp(q), sum(paid[x] for x in quarters[i - 3:i + 1]), V._date(q).isoformat(), "x"] for i, q in enumerate(quarters) if i > 2]
    fund = {t: {fmp_history.PAID: [list(r) for r in second], "dividends_per_share_ttm": said} for t in ("ITT", "PAPER")}
    statics = {"ITT": {"country": "US", "security_type": "Stock", asof_money.SETTLED: "USD"}, "PAPER": {"country": "US", "security_type": "ADR"}}
    got = B._given({20121130: list(statics)}, statics, {}, dict.fromkeys(statics, 20060103), dict.fromkeys(statics, first), fund, NO_CHART)[20121130]
    assert got == {"ITT": (pytest.approx(0.364, rel=2e-3), True), "PAPER": (pytest.approx(1.092), False)}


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
    assert year(20161201, special, [(20160805, 1.0)]) == year(20161201, special, [(20160803, 0.8)]) == 0.0         # and it paid nothing else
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
    # 2006-01-03 is where the record of tickers begins, not where the ticker does: the year to that day has the old one's of 2005
    assert days(V.whose("BBWI", {"LTD": pay((20050601, 0.15), (20060601, 0.15))}, 20060103)) == [[20050601, 20060601], []]
    # Gardner Denver paid nothing: what is on record under IR for its days is the old Ingersoll-Rand's
    record = {"IR": pay((20160601, 0.32), (20180601, 0.45), (20211110, 0.02))}
    assert days(V.whose("IR", record, 20200302)) == [[20211110], [20160601, 20180601]]
    # another company's under the ticker, up to the day it became the bank's
    record = {"BNY": pay((20260206, 0.051), (20260727, 0.63)), "BK": pay((20260130, 0.53), (20260727, 9.9))}
    assert days(V.whose("BNY", record, 20260521)) == [[20260130, 20260727], [20260206]]
    assert V.of(["BNY", "XYZ"], record).keys() == {"BNY", "BK"}
    assert days(V.whose("NEW", {"NEW": pay((20160601, 1.0), (20190601, 1.0))}, 20180102)) == [[20190601], [20160601]]


def test_d5_two_companies_that_pay_at_the_same_time(monkeypatch):
    """Barrick's of its days as ABX are on record under GOLD, and Barnes' under B; the Spanish Santander's under SAN, and the Chilean one's
    of its days as SAN under BSAC. The second source says whose are meant."""
    former = {"B": [["ABX", 20060103, 20181231], ["GOLD", 20190102, 20250508]], "BSAC": [["SAN", 20060103, 20120411]]}
    monkeypatch.setattr(asof_traded, "former", lambda: former)
    quarters = lambda days, dollars: pay(*((y * 10000 + md, dollars) for y in (2009, 2010) for md in days))
    barrick, later = quarters((226, 529, 827, 1127), 0.1), pay((20190530, 0.04), (20250530, 0.15))
    record = {"B": quarters((225, 523, 826, 1126), 0.12) + later[1:], "GOLD": barrick + later[:1], "ABX": pay((20261201, 9.0))}
    got = lambda t, second=(): V.whose(t, record, 20060103, [[d, 1.0] for d in second])[0]
    assert got("B", days_of(barrick)) == got("B") == barrick + later                        # near both, or not known: the old ticker's
    chilean = pay((20090421, 2.0), (20090921, 0.1), (20100420, 2.7), (20100920, 0.1), (20130422, 1.0))
    record = {"SAN": quarters((127, 427, 727, 1027), 0.17), "BSAC": chilean}
    assert got("BSAC", days_of(chilean)) == got("BSAC", (20090421, 20100420)) == chilean                 # half of them do
    assert got("BSAC", (20090421,)) == record["SAN"] + chilean[-1:]
    statics = {"BSAC": {"country": "CL", "security_type": "ADR"}}                           # the same in a run
    given = lambda *second: B._given({20101231: ["BSAC"]}, statics, {}, {"BSAC": 20060103}, record, {"BSAC": {fmp_history.PAID: [list(r[:2]) for r in second]}}, NO_CHART)
    assert given(*chilean) == {20101231: {"BSAC": (pytest.approx(2.8), False)}} and given() == {20101231: {"BSAC": (pytest.approx(0.68), False)}}
    # one company under both, each with holes: the one after the other
    record = {"B": pay((20190530, 0.04), (20190830, 0.05), (20250530, 0.15)), "GOLD": pay((20190228, 0.03), (20190529, 0.04))}
    assert got("B", (20190228, 20190530, 20190830)) == pay((20190228, 0.03), (20190529, 0.04), (20190830, 0.05), (20250530, 0.15))


def test_d5_a_former_owners_payments_under_the_ticker(monkeypatch):
    """Both sources have Regal's of its days as RBC under RBC, which is RBC Bearings (ROLL to 2022), and the old Ingersoll-Rand's of the
    days on which today's was Gardner Denver; Callaway's CALY was a fund's."""
    former = {"RBC": [["ROLL", 20060103, 20220923]], "RRX": [["RBC", 20060103, 20211004]], "CALY": [["MODG", 20220907, 20260115]], "XYZ": [["ABC", 20060103, 20100101]]}
    monkeypatch.setattr(asof_traded, "former", lambda: former)
    regal = pay((20190627, 0.3), (20190926, 0.3), (20220330, 0.33), (20220929, 0.35), (20230330, None))
    record = V.of(["RBC"], {"RRX": regal, "RBC": regal + pay((20220929, 9.0)), "ROLL": pay((20140528, 2.0)), "XYZ": regal})
    assert record.keys() == {"RBC", "ROLL", "RRX"}                                          # it goes to the process with the name
    listed = [[20140528, 2.0], [20190627, 0.301], [20190926, 0.3], [20220330, 0.4], [20220930, 0.35]]
    assert V.its_own("RBC", listed, record) == [listed[0], *listed[3:]]                     # another amount, or another day, is another payment
    assert V.whose("RBC", record, 20060103, listed)[0] == pay((20140528, 2.0), (20220929, 9.0), (20230330, None))
    assert V.its_own("RRX", listed, record) == listed and V.its_own("RBC", None, {}) == []
    assert V.its_own("ABC", regal, {"XYZ": regal}) == regal                                 # it took over none: both rows are one company's
    assert V.whose("RBC", record, 20220926, listed)[1] == [r for r in record["RBC"] if r[0] < 20220926]       # the days of the old owner
    fund = [[20230801, 0.1], [20251219, 0.11]]
    assert V.its_own("CALY", [[20200526, 0.01], *fund, [20260401, 0.02]], {}) == [[20200526, 0.01], [20260401, 0.02]]
    # and on a rebuilt day, though nothing it paid is known: none
    statics = {"RBC": {"country": "US", "security_type": "Stock", asof_money.SETTLED: "USD"}}
    given = lambda: B._given({20191001: ["RBC"]}, statics, {}, {"RBC": 20060103}, record, {"RBC": {fmp_history.PAID: listed[:3]}}, NO_CHART)
    assert given() == {20191001: {"RBC": (0.0, True)}}
    monkeypatch.setattr(asof_traded, "former", lambda: {**former, "RRX": []})
    assert given() == {20191001: {"RBC": (0.6, True)}}


def test_d5_another_companys_payments_by_the_table(monkeypatch):
    """`NOT_ITS`: both lists (Paramount's under PARA, which was BNZI then), the vendor's with the same days of the second's (Healthcare Trust's
    under HR), or only what the second source has besides (IESI's under WCN)."""
    monkeypatch.setattr(asof_traded, "former", lambda: {"PARA": [["OLD", 20060103, 20101231], ["BNZI", 20110103, 20151231]]})
    monkeypatch.setattr(V, "NOT_ITS", {"PARA": ((20080101, 20151231, V.ALL),), "HR": ((20120601, 20121231, V.RECORD),), "WCN": ((20120601, 20121231, V.SECOND),)})
    monkeypatch.setattr(V, "PAID", {})
    monkeypatch.setattr(V, "ALREADY", {"ELSE": (20270101, 9.0)})
    own = lambda t, record, second=(): (V.whose(t, record, 20060103, V.its_own(t, second, record, V.SECOND))[0], V.its_own(t, second, record, V.SECOND))
    paramount, listed = pay((20071201, 0.5), (20080101, 0.06), (20151231, 0.05), (20160301, 0.7)), [[20071201, 0.5], [20080101, 0.06], [20151231, 0.05], [20160301, 0.7]]
    assert own("PARA", {"PARA": paramount}, listed) == ([paramount[0], paramount[3]], [listed[0], listed[3]])
    # what stands under the ticker it had that day is its own, under a later one it is not
    record = {"OLD": pay((20080601, 0.2)), "BNZI": pay((20071101, 0.1), (20090601, 0.3), (20120601, 0.4)), "PARA": paramount}
    assert own("PARA", record)[0] == pay((20071101, 0.1), (20080601, 0.2), (20120601, 0.4), (20160301, 0.7))
    trust, listed = pay((20120501, 0.1), (20120627, 0.05), (20121227, 0.14), (20130327, 0.14)), [[20120501, 0.1], [20120627, 0.1], [20120815, 0.3], [20121227, 0.28], [20130327, 0.14]]
    assert own("HR", {"HR": trust}, listed) == ([trust[0], trust[3]], [listed[0], listed[2], listed[4]])
    assert own("WCN", {"WCN": trust}, listed) == (trust, [listed[0], listed[4]])
    monkeypatch.setattr(V, "NOT_ITS", {"PARA": ((20080101, 20151231, V.ALL | V.THEN),)})                  # under the ticker of then as well
    assert own("PARA", record)[0] == pay((20071101, 0.1), (20071201, 0.5), (20160301, 0.7))
    monkeypatch.setattr(V, "NOT_ITS", {"PARA": ((20080101, 20151231, V.ALL),)})
    # and what is known by hand stands in its place
    monkeypatch.setattr(V, "PAID", {"PARA": ((20090401, 0.6),)})
    assert own("PARA", {"PARA": paramount})[0] == [paramount[0], [20090401, 0.6, 0], paramount[3]]


def test_d5_payments_already_on_the_shares_of_after_a_split():
    """Waste Connections' $0.13 of February 2015 stands in the vendor's record as $0.087, its 3 for 2 was in June 2017."""
    got = V.whose("WCN", {"WCN": pay((20150226, 0.1), (20150428, None), (20170619, 0.12))}, 0)[0]
    assert got == pay((20150226, pytest.approx(0.15)), (20150428, None), (20170619, 0.12))
    assert V.whose("ABC", {"ABC": pay((20150226, 0.1))}, 0)[0] == pay((20150226, 0.1))


def test_d5_the_table_is_whole():
    for ticker, runs in V.NOT_ITS.items():
        assert all(19000101 < since <= until < 21000101 and left in (V.RECORD, V.SECOND, V.ALL, V.ALL | V.THEN) for since, until, left in runs), ticker
        assert all(a[1] < b[0] for a, b in zip(runs, runs[1:])), ticker
    for ticker, rows in V.PAID.items():                                                     # by hand only where no list counts, each day once
        assert all(any(since <= day <= until and left == V.ALL for since, until, left in V.NOT_ITS[ticker]) for day, _dollars in rows), ticker
        assert list(days_of(rows)) == sorted(set(days_of(rows))) and all(0 < dollars < 2 for _day, dollars in rows), ticker
    # Tyco as Johnson Controls' row had it: ten cents a quarter, then fifteen, then twenty; the old Johnson Controls' are not in it
    record = {"JCI": pay((20060308, 0.28), (20080312, 0.13), (20120125, 0.25), (20120425, 0.25))}
    listed = [[20060308, 0.28], [20080328, 0.0781], [20120125, 0.1301], [20120307, 0.18]]
    got = V.whose("JCI", record, 20060103, V.its_own("JCI", listed, record, V.SECOND))[0]
    assert V.its_own("JCI", listed, record, V.SECOND) == [] and (20060308, 0.28) not in [tuple(r[:2]) for r in got]
    assert [V.a_year(got, day, (), False) for day in (20070115, 20080701, 20091231, 20120501)] == pytest.approx([0.4, 0.6, 0.8, 0.5])


def _price(*rows):
    return V.before([{"t": day, "c": close} for day, close in rows])


def test_d3_what_was_paid_once_and_called_nothing():
    """TransDigm's $12.85 of 2012, Generac's $6: no rhythm, and over 8% of the price of the day before. Lloyds' rights of 2009 and Fiat
    Industrial under Stellantis: in the second source's list alone."""
    price, once = _price((20120629, 24.0), (20120702, 18.0)), pay((20120702, 6.0), kind=V.ONCE)
    assert price(20120629) is None and price(20120630) == price(20120702) == 24.0 and price(20120703) == 18.0
    assert year(20120801, once) == 6.0 and year(20120801, once, price=price) == 0.0
    assert year(20120801, once, american=False, price=price) == 6.0                         # abroad ordinary ones are called so
    assert year(20120801, pay((20120702, 6.0)), price=price) == 6.0                         # one with a rhythm
    assert year(20120801, pay((20120702, 1.9), kind=V.ONCE), price=price) == 1.9            # Leucadia's $0.25 a year
    assert year(20120801, once, price=lambda day: None) == 6.0                              # nothing to measure it by
    assert [year(20120801, second=[(20120702, 6.0)], american=us, price=price) for us in (True, False)] == [0.0, 0.0]
    # on the shares of then: twenty old ones are one of today's, in the chart as in the second's list
    assert year(20120801, once, splits=[("2015-01-02", 0.05)], price=_price((20120629, 480.0))) == 0.0
    assert year(20120801, once, splits=[("2015-01-02", 0.05)], price=_price((20120629, 4800.0))) == pytest.approx(6.0)
    # a tenth of the price each quarter is how a shipping company pays; ten times that is not
    ship = pay(*((day, 2.0) for day in (20110901, 20111201, 20120301)))
    more = lambda dollars: year(20120801, ship, [[r[0], r[1]] for r in ship] + [[20120601, dollars]], american=False, price=_price((20120531, 24.0)))
    assert more(5.9) == pytest.approx(11.9) and more(6.1) == pytest.approx(6.0)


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
    rows = [row("KO", "2005-03-13", 0.28), row("BF.B", "2005-03-14", 0.2), row("COST", "2005-03-14", 7.0, "SC"), row("TM", "2005-03-15", 90.0, currency="JPY"), row("KO", "2005-06-13", 0.28),
            row("COST", "2005-06-14", 10.0, frequency=0)]
    vendor = Vendor(monkeypatch, tmp_path, rows)
    got = V.fetch(datetime.date(2005, 6, 30))
    assert got == {"KO": pay((20050313, 0.28), (20050613, 0.28)), "BF-B": pay((20050314, 0.2)), "COST": [[20050314, 7.0, V.SPECIAL], [20050614, 10.0, V.ONCE]], "TM": pay((20050315, None))}
    assert vendor.asked[0][0] == "2005-01-01" and vendor.asked[-1][1] == "2005-06-30"
    assert all(a[1] < b[0] for a, b in zip(vendor.asked, vendor.asked[1:]))                 # every day once
    # weeks later: the newest are asked for again, and what the vendor has put right there replaces what is kept
    rows[-2] = row("KO", "2005-06-14", 0.29)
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
    assert put(0.0) == {"dividend_yield": 0.0, "payout_ratio": 0.0} == put(0.0, own_books=False) == put(0.0, eps_ttm=None)
    assert put(1.0, own_books=False) == {"dividend_yield": 2.0, "payout_ratio": 1.0}       # a receipt: both sides for one share at home
    assert put(None) == {"dividend_yield": 0.09, "payout_ratio": 1.0} == put(1.0, price=None)
    assert put(None, own_books=False) == {"dividend_yield": None, "payout_ratio": 1.0}     # the filings' is not over a price in dollars


def test_d8_whom_a_part_of_the_names_is_given_a_year_for(monkeypatch):
    monkeypatch.setattr(asof_traded, "former", lambda: {})
    statics = {"FUND": {"is_etf": True}, "HERE": {"country": "US", "security_type": "Stock", asof_money.SETTLED: "USD"}, "THERE": {"country": "BR", "security_type": "Stock", asof_money.SETTLED: "BRL"},
               "PAPER": {"country": "BR", "security_type": "ADR"}, "NEW": {"country": "US", "security_type": "Stock"},
               "BOUGHT": {"security_type": "Stock", asof_money.SETTLED: "USD"}, "DEPOSIT": {"security_type": "ADR"}}        # no night has their country
    record = {t: sorted(pay((20160601, 1.0), (20160901, 1.0)) + pay((20161001, 5.0), kind=V.SPECIAL)) for t in statics}
    listed = {"HERE": {fmp_history.PAID: [[20160301, 0.5], [20160601, 1.0], [20160901, 1.0]]}, "NEW": {fmp_history.PAID: [[20160301, 0.5], [20160601, 1.0], [20160901, 1.0]]}}
    got = B._given({20161201: list(statics), 20160701: ["NEW"], 20160102: ["NEW", "HERE"]}, statics, {}, {"HERE": 20060103, "NEW": 20160815}, record, listed, NO_CHART)
    assert got == {20161201: {"HERE": (2.5, True), "THERE": (7.0, False), "PAPER": (7.0, False), "NEW": (1.0, True), "BOUGHT": (2.0, True), "DEPOSIT": (7.0, False)},
                   20160701: {"NEW": (1.0, True)},                                         # of the company that had the ticker, by the record alone
                   20160102: {"NEW": (None, True), "HERE": (0.0, True)}}                   # ... and none on record is not none paid


def test_d8_a_run_goes_by_the_table_and_by_the_chart(monkeypatch):
    """Lloyds' right of December 2009 is $1.449 in the second source's list alone, at a price of $5.12; IESI's payments are in the one of
    Waste Connections."""
    monkeypatch.setattr(asof_traded, "former", lambda: {})
    statics = {"LYG": {"country": "GB", "security_type": "ADR"}, "WCN": {"country": "CA", "security_type": "Stock", asof_money.SETTLED: "USD"}}
    listed = {"LYG": {fmp_history.PAID: [[20091214, 1.449]]}, "WCN": {fmp_history.PAID: [[20120815, 0.3]]}}
    given = lambda t, day, read: B._given({day: [t]}, statics, {}, {t: 20060103}, {}, listed, read)[day][t][0]
    assert given("LYG", 20100407, lambda t: [{"t": 20091211, "c": 5.12}, {"t": 20091214, "c": 3.5}]) == 0.0
    assert given("LYG", 20100407, lambda t: [{"t": 20091211, "c": 51.2}, {"t": 20091214, "c": 3.5}]) == 1.449

    def none(ticker):
        raise LookupError(ticker)
    assert given("LYG", 20100407, none) == given("LYG", 20100407, NO_CHART) == 1.449        # a row can stand without a chart
    assert given("WCN", 20121231, NO_CHART) == 0.0


def test_d9_the_second_sources_list_comes_with_the_statements(tmp_path):
    doc = {"v": fmp_history.DOC_VERSION, "symbol": "TEST", "income": [], "balance": [], "cash": [], "dividends": [
        {"date": "2009-05-15", "adjDividend": 0.25}, {"date": "2009-02-15", "adjDividend": 0.24}, {"date": None, "adjDividend": 1.0}, {"date": "2009-08-15", "adjDividend": 0}]}
    (tmp_path / "TEST.json").write_text(json.dumps(doc))
    want = {"eps_diluted_ttm", fmp_history.PAID}
    assert fmp_history.merged("TEST", {"equity": [[1.0, 2.0, "2009-03-31", "x"]]}, None, str(tmp_path), want) == {
        "equity": [[1.0, 2.0, "2009-03-31", "x"]], fmp_history.PAID: [[20090215, 0.24], [20090515, 0.25]]}
    assert fmp_history.PAID not in fmp_history.merged("TEST", {}, None, str(tmp_path), {"eps_diluted_ttm"})


def test_d9_a_run_asks_for_the_second_sources_list(monkeypatch):
    from api.services.screener import fund_trends
    asked, art = [], {"cik": 21344, "metrics": {"dividends_per_share_ttm": [[1.0, 0.98, "2008-12-31"]], "goodwill": [[1.0, 5.0, "2008-12-31"]]}}
    monkeypatch.setattr(fund_trends, "artifact_reader", lambda: (lambda t: (art, True), lambda: None, "store"))
    monkeypatch.setattr(fmp_history, "active_root", lambda: "kept")
    monkeypatch.setattr(fmp_history, "merged", lambda t, keep, cik, root, want, receipt: asked.append((t, cik, root, want)) or {**keep, **{k: [[20090215, 0.24]] for k in want if k == fmp_history.PAID}})
    assert B._w_fund_metrics(["KO"]) == {"KO": {"dividends_per_share_ttm": [[1.0, 0.98, "2008-12-31"]], fmp_history.PAID: [[20090215, 0.24]]}}
    assert asked[0][:3] == ("KO", 21344, "kept") and fmp_history.BESIDE in asked[0][3]

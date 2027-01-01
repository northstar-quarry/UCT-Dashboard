"""A past day's rows have the price that was paid that day (asof_traded), and what rests on it follows.

  P1 the same share keeps step with the chart on one scale; another company under its ticker does not
  P2 a company that changed its ticker is found by its moves, or known; a fund is not looked for
  P3 a day's file for the whole market, in the app's spelling, and nothing left in memory
  P4 a price put right moves the size, the P/E and the volumes, not what was filed
  P5 where the two split lists differ by the same factor, the count was put back wrongly and the size was right
  P6 a rebuilt day: stored rows and new ones, before the ratings; a price that is right is not touched
  P7 without the filings' split list, or the traded closes, nothing is stored
  P10 a chart that is off for some days between two it was right on takes the traded close
  P11 a slip in what another vendor fills in of a company's shares goes; what a small company truly sold stays
  P12 until the next filing after a spin-off the number of shares, and a size that rests on it, are put back by it
  P15 a close of the vendor's that is wrong, or missing, on a single day: the price by the days around
  P14 a split the filings' list lacks is told by the company's own numbers, and goes for all that was filed before it
"""
import datetime
import math
import sqlite3

import numpy as np
import pytest

from api.services.screener import asof_archive as h
from api.services.screener import asof_backfill as B
from api.services.screener import asof_columns as AC
from api.services.screener import asof_traded as T
from tests.test_screener_history_every_name import NIGHT, S1, S2, S3, market  # noqa: F401 - the fixture

DAYS = 21
WALK = 50.0 * np.cumprod(1.0 + 0.04 * np.sin(np.arange(DAYS) * 1.7))
OTHER = 30.0 * np.cumprod(1.0 + 0.015 * np.cos(np.arange(DAYS) * 2.3))


def _cents(x):
    return np.round(x, 2)


def test_p1_the_same_share_keeps_step_with_the_chart():
    paid = _cents(WALK * 1.6051)                                       # General Electric before its two spin-offs
    assert T.paid(paid, WALK, 10) == pytest.approx(paid[10]) and T.paid(paid, WALK, 0) == paid[0] and T.paid(paid, WALK, DAYS - 1) == paid[-1]
    assert T.paid(_cents(OTHER), WALK, 10) is None                     # COR was another company's
    small = _cents(WALK / 48.0)                                        # a dollar's cent is one part in a hundred
    assert T.paid(small, WALK, 10) == small[10]


def test_p1_from_one_scale_to_the_next():
    paid = _cents(np.where(np.arange(DAYS) < 12, WALK * 3.0, WALK))    # three for one on day 12
    assert T.paid(paid, WALK, 11) == paid[11] and T.paid(paid, WALK, 12) == paid[12]
    late = _cents(np.where(np.arange(DAYS) < 14, WALK * 3.0, WALK))
    assert T.paid(late, WALK, 14) is None and T.paid(late, WALK, 13) == late[13]      # seven days are too few to tell
    assert T.RUN == 8


def test_p1_days_without_a_close():
    paid = _cents(WALK * 2.0)
    paid[[3, 9, 11]] = np.nan
    assert T.paid(paid, WALK, 10) == paid[10] and T.paid(paid, WALK, 9) is None
    chart = WALK.copy()
    chart[10] = np.nan
    assert T.paid(_cents(WALK * 2.0), chart, 10) is None
    assert T.paid(np.full(DAYS, np.nan), WALK, 10) is None and T.paid(np.zeros(DAYS), WALK, 10) is None


def test_p1_two_flat_prices_prove_nothing():
    assert T.paid(np.full(DAYS, 10.0), np.full(DAYS, 25.0), 10) is None
    cents = np.full(DAYS, 0.02)                                        # a cent is half of it: it keeps step with anything
    assert T.paid(cents, WALK, 10) is None and T.namesake(cents[None, :], WALK, 10) is None
    wide = 13.0 * np.cumprod(1.0 + 0.09 * np.sin(np.arange(DAYS) * 1.7))
    assert T.paid(_cents(wide / 26.0), wide, 10) == _cents(wide / 26.0)[10]            # half a dollar, and the price moved by a sixth


def test_p1_a_penny_stock_under_the_ticker_is_not_the_company():
    """ASB in June 2010: another security at about 30 cents, the bank at $13.59. It kept within a cent and a bit for days."""
    bank = np.array([13.42, 13.0, 12.9, 13.21, 13.4, 13.72, 13.2, 12.71, 13.05, 13.44, 13.59, 13.7, 13.5, 13.3, 13.6, 13.9, 13.5, 13.2, 12.9, 13.1, 13.4])
    other = np.array([0.3, 0.3, 0.29, 0.29, 0.3, 0.3, 0.29, 0.29, 0.29, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.29, 0.29, 0.29, 0.3])
    assert bank.max() > (1.0 + 2.0 * (T.STEADY + T.CENT / 0.3)) * bank.min(), "it had moved by twice what a cent allows"
    assert T.paid(other, bank, 10) is None and T.paid(_cents(bank * 1.216), bank, 10) == round(13.59 * 1.216, 2)
    few = np.vstack([_cents(WALK / 26.0), _cents(WALK * 1.5887)])
    assert T.namesake(few[:1], WALK, 10) is None and T.namesake(few, WALK, 10) == 1                 # nor is an old ticker looked for there
    assert T.paid(few[0], WALK, 10) == few[0][10] and T.namesake(_cents(WALK / 24.0)[None, :], WALK, 10) == 0


def test_p2_a_company_is_found_under_its_old_ticker():
    closes = np.vstack([_cents(OTHER), _cents(WALK * 1.01 ** np.arange(DAYS)), _cents(WALK * 1.5887), np.full(DAYS, np.nan)])
    assert T.namesake(closes, WALK, 10) == 2 and T.namesake(closes[:2], WALK, 10) is None and T.namesake(closes[3:], WALK, 10) is None
    assert T.namesake(closes, np.full(DAYS, 50.0), 10) is None         # a chart that does not move finds nobody
    gone = WALK.copy()
    gone[:7] = np.nan
    assert T.namesake(closes, gone, 10) is None and T.namesake(closes, gone, 3) is None            # 14 days
    beside = np.vstack([closes[2] * (1 + 0.003 * np.sin(np.arange(DAYS))), closes[2]])
    assert T.namesake(beside, WALK, 10) == 1 == T.namesake(beside[::-1], WALK, 10) + 1             # the nearest of two
    near = np.vstack([WALK * (1 + 0.0015 * np.sin(np.arange(DAYS))), WALK * 2.0])                  # both in step on every day
    assert T.namesake(near, WALK, 10) == 1 == T.namesake(near[::-1], WALK, 10) + 1


def test_p2_the_days_in_step_are_in_a_row():
    long = 60.0 * np.cumprod(1.0 + 0.03 * np.sin(np.arange(60) * 1.7))
    held = _cents(long * 1.3)
    held[::3] = _cents(long[::3] * 1.5)                                # two days of three on one scale, never eight in a row
    assert T.namesake(held[None, :], long, 31) is None and T.paid(held, long, 31) is None
    held = _cents(long * np.where(np.arange(60) < 30, 1.3, 1.5))       # a spin-off on day 30: each side by itself
    held[20] = np.nan
    assert T.namesake(held[None, :], long, 5) == 0 == T.namesake(held[None, :], long, 40) and T.paid(held, long, 29) == held[29]
    calm = 50.0 * (1.0 + 0.004 * np.sin(np.arange(60) * 1.7))
    assert T.namesake(_cents(calm * 1.3)[None, :], calm, 31) is None
    calm[50:] *= 1.05                                                  # weeks without a move, and one at the end of the block
    assert T.namesake(_cents(calm * 1.3)[None, :], calm, 5) == 0


def test_p2_its_own_ticker_first_then_the_ones_before(monkeypatch):
    monkeypatch.setattr(T, "former", dict)                             # as for a company whose former ticker nobody has written down
    days = list(range(20120601, 20120601 + DAYS))
    chart = {d: float(p) for d, p in zip(days, WALK)}
    closes = np.vstack([_cents(OTHER), _cents(WALK * 1.5887)])
    on = lambda t, fund=False, some=(days[5], days[15]): T.paid_on(list(some), days, {"RTX": 0, "UTX": 1}, closes, t, chart, fund)
    assert on("RTX") == {days[5]: closes[1, 5], days[15]: closes[1, 15]} == on("UTX") == on("NONE")
    assert on("RTX", fund=True) == {} and on("UTX", fund=True) == on("UTX")
    assert on("UTX", some=()) == {} and T.paid_on([days[5]], days, {}, closes, "UTX", {}, False) == {}
    changed = np.vstack([np.where(np.arange(DAYS) < 11, np.nan, closes[1]), np.where(np.arange(DAYS) < 11, closes[1], np.nan)])
    monkeypatch.setattr(T, "FOUND", 10)                                # half of the days under each name
    got = T.paid_on([days[3], days[17]], days, {"RTX": 0, "UTX": 1}, changed, "RTX", chart, False)
    assert got == {days[3]: closes[1, 3], days[17]: closes[1, 17]}
    begins = np.vstack([closes[0], np.where(np.arange(DAYS) < 9, np.nan, closes[1])])
    assert on("NONE", some=days[::4]) == on("UTX", some=days[::4]) and len(on("NONE", some=days)) == DAYS
    got = T.paid_on(days, days, {"RTX": 0, "UTX": 1}, begins, "RTX", chart, False)
    assert got == {d: closes[1, i] for i, d in enumerate(days) if i > 10}, "not there on the first of them: looked for among the later half"


def test_p2_a_former_ticker_that_is_known(monkeypatch):
    """Fury Gold was Auryn's until October 2020: under two dollars nobody is looked for, and the chart's $1.84 stood for $1.24."""
    days = list(range(20120601, 20120601 + DAYS))
    chart = {d: float(p) for d, p in zip(days, WALK)}
    row, was, first, last = {"FURY": 0, "AUG": 1, "UTX": 2}, _cents(WALK / 40.0), days[2], days[12]
    tape = np.vstack([_cents(np.where(np.arange(DAYS) > 12, WALK / 2.0, OTHER)), was, _cents(WALK * 1.5887)])
    on = lambda t="FURY", fund=False, chart=chart, row=row, tape=tape: T.paid_on(days, days, row, tape, t, chart, fund)
    assert not {days[5], days[11]} & on(fund=True).keys() and on()[days[5]] == tape[2, 5], "another company in step with the chart is taken"
    monkeypatch.setattr(T, "former", lambda: {"FURY": [["AUG", first, last]]})
    want = {**{d: tape[2, i] for i, d in enumerate(days) if i < 2}, **{d: was[i] for i, d in enumerate(days) if 2 <= i <= 12}, **{d: tape[0, i] for i, d in enumerate(days) if i > 12}}
    monkeypatch.setattr(T, "FOUND", 10)
    monkeypatch.setattr(T, "RUN", 6)
    assert on() == want
    assert on(fund=True) == {d: c for d, c in want.items() if d >= first}, "a fund has those that are known and no others"
    step = tape.copy()
    step[0] = _cents(WALK / 2.0)
    assert on(tape=step) == want, "the one it became one with kept step with it for months before, and had that ticker then"
    off = {d: p * (1.0 + 0.4 * (i % 3)) for i, (d, p) in enumerate(chart.items())}                 # whatever the chart says of those days,
    got = on(chart={d: p for d, p in off.items() if d != days[4]})
    assert [got.get(d) for d in days[2:13]] == [None if i == 4 else was[i] for i in range(2, 13)]   # but none where it has no bar
    assert first not in on(row={"FURY": 0, "UTX": 2}, fund=True), "a ticker the days' files have not"
    gone = tape.copy()
    gone[1, 5:8] = np.nan
    there = on(tape=gone, fund=True)                                                               # days without one have the price by those around
    assert [there[d] for d in days[5:8]] == pytest.approx((WALK[5:8] / 40.0).tolist(), rel=0.01) and on(tape=gone) == {**want, **{d: there[d] for d in days[5:8]}}
    assert on(tape=gone, chart={d: p * (1.0 + 0.3 * (i % 2)) for i, (d, p) in enumerate(chart.items())}, fund=True).keys().isdisjoint(days[5:8])


def test_p2_the_known_ones_follow_one_another():
    former = T.former()
    assert all(a < b <= 20261231 and a >= 20060103 for v in former.values() for _old, a, b in v)
    assert all(x[2] < y[1] for v in former.values() for x, y in zip(v, v[1:])) and not any(old == t for t, v in former.items() for old, _a, _b in v)
    assert former["FURY"] == [["AUG", 20170717, 20201009]] and former["GPUS"][1] == ["NILE", 20211213, 20221230]
    assert former["ILLR"] == [["AGBA", 20190731, 20241015]] and former["OPHI"] == [["CLGN", 20180131, 20261112]]
    # every ticker a company had, not the last one alone; a ticker given to another company in between; the days after a reverse split
    assert former["JXG"] == [["AQU", 20130307, 20140918], ["KBSF", 20141105, 20211012], ["LLL", 20211013, 20221007], ["JXJT", 20221010, 20241219]]
    assert former["PRMB"] == [["COT", 20060103, 20200302], ["PRMW", 20200303, 20241108]] and former["TFC"] == [["BBT", 20060103, 20191206]] and former["B"] == [["ABX", 20060103, 20181231], ["GOLD", 20190102, 20250508]]
    assert former["DOMH"][:2] == [["SPEX", 20060103, 20110506], ["SPEXD", 20110509, 20110607]] and [x[0] for x in former["ZNB"]] == ["CADC", "CSCW", "ADD"]
    # two that merged: the one whose shares went on, not the one whose name did; and the ticker that traded on while another company had the new one
    assert former["BHC"] == [["BVF", 20060103, 20100927], ["VRX", 20100928, 20180713]] and former["PLD"] == [["AMB", 20060103, 20110602]] and former["CB"] == [["ACE", 20060103, 20160114]]
    assert former["RILY"] == [["AMV", 20070813, 20090731]] and former["ADEA"][0] == ["TSRA", 20060103, 20170222] and former["AEO"] == [["AEOS", 20060103, 20070307]]
    # those whose chart begins at the change of ticker, or whose old ticker's first year it lacks: all of their days (2026-12-31)
    assert former["WM"] == [["WMI", 20060103, 20090804]] and former["RIO"] == [["RTP", 20060103, 20101011]] and former["SAN"] == [["STD", 20060103, 20120613]]
    assert former["BNY"] == [["BK", 20060103, 20260520]] and former["DOC"] == [["HCP", 20060103, 20191104], ["PEAK", 20191105, 20240229]] and former["TTE"] == [["TOT", 20060103, 20210610]]
    # the company behind the ticker, not the one it was before: Gardner Denver at Ingersoll Rand, Eldorado at Caesars. Fiserv had its own ticker twice; MCC was a share, MCV a note
    assert former["IR"] == [["GDI", 20170512, 20200228]] and former["CZR"] == [["ERI", 20140922, 20200720]] and former["FISV"] == [["FI", 20230607, 20251110]] and former["PFX"] == [["MCC", 20110120, 20201231]]
    # ⛔ and not where another company, or another class, had the old ticker till then: MSG Networks, Starz, NRG Yield's class A; nor a unit or a note
    assert former["MSGS"] == [["MSG", 20151001, 20200417]] and former["FWONA"] == [["LMCA", 20130110, 20170124]] and former["CWEN"] == [["NYLD", 20150515, 20180914]] and not {"WSTN", "EMIS", "GAINZ"} & former.keys()
    assert list(former) == sorted(former) and T.FORMER_TICKERS.stat().st_size < 100_000


def test_p10_days_on_which_the_chart_itself_is_off():
    """InterContinental's in June 2006 stands 59 to 240 times too high, another time on every day."""
    assert [T.bridged([5, 21], i) for i in (4, 6, 20, 22)] == [False, True, True, False] and not T.bridged([], 5)
    assert T.bridged([5, 35], 20) and not T.bridged([5, 36], 20) and not T.bridged([4, 35], 20) and not T.bridged([5], 6)
    days = list(range(20120601, 20120601 + DAYS))
    off = np.ones(DAYS)
    off[9:12] = 1.31, 0.74, 1.22
    chart = {d: float(p) for d, p in zip(days, WALK * off)}
    tape = np.vstack([_cents(OTHER), _cents(WALK * 1.5887)])
    on = lambda t, tape=tape, fund=False: T.paid_on(days, days, {"RTX": 0, "UTX": 1}, tape, t, chart, fund)
    assert on("UTX") == {d: tape[1, i] for i, d in enumerate(days)} and T.paid(tape[1], np.array(list(chart.values())), 10) is None
    with pytest.MonkeyPatch.context() as m:                            # found by its moves alone, under another name
        m.setattr(T, "former", dict)
        m.setattr(T, "FOUND", 8)
        assert on("RTX") == {d: tape[1, i] for i, d in enumerate(days) if not 9 <= i < 12} == on("NONE")
    some = lambda *at: T.paid_on([days[i] for i in at], days, {"UTX": 1}, tape, "UTX", chart, False).keys()
    assert some(8, 9, 10) == {days[8], days[9], days[10]} == some(9, 10, 8) and some(10) == {days[10]}       # those beside the block say it
    with pytest.MonkeyPatch.context() as m:                            # another's under a ticker it had for a day is none of its own
        m.setattr(T, "former", lambda: {"UTX": [["RTX", days[8], days[8]]]})
        got = T.paid_on([days[8], days[10]], days, {"RTX": 0, "UTX": 1}, tape, "UTX", chart, False)
        assert got == {days[8]: pytest.approx(WALK[8] * 1.5887, rel=1e-3), days[10]: tape[1, 10]} and got[days[8]] != tape[1, 8]
    gone = tape.copy()
    gone[1, 10] = np.nan
    assert on("UTX", gone).keys() == set(days) - {days[10]}
    assert gone[1, 9] == on("UTX", gone)[days[9]], "no close, and a chart that leaves the days around: nothing says it"
    off[12:] = 1.31                                                    # and for good: which of the two is right nobody can tell
    off[14:18] = 0.9, 1.4, 1.1, 0.7
    chart.update(zip(days, (WALK * off).tolist()))
    assert on("UTX").keys() == set(days[:9])


def _around(tape, chart=WALK, sessions=None, fund=False, t="NTES", row=None):
    days = list(range(20070601, 20070601 + DAYS))
    asked = days if sessions is None else [days[i] for i in sessions]
    got = T.paid_on(asked, days, row or {"NTES": 0}, np.atleast_2d(tape), t, {d: float(p) for d, p in zip(days, chart) if p > 0}, fund)
    return {days.index(d): p for d, p in got.items()}


@pytest.mark.parametrize("fund", [False, True])
def test_p15_a_close_of_the_vendors_that_is_wrong_on_a_single_day(fund):
    """2007-06-13: $25.55 for NetEase at $17.68, for Axcelis at $5.96 and 45 others."""
    paid = _cents(WALK * 1.5887)
    wrong = paid.copy()
    wrong[10] = 25.55
    right = pytest.approx(WALK[10] * 1.5887, rel=1e-3)
    assert _around(wrong, fund=fund) == {**dict(enumerate(paid)), 10: right} and _around(wrong, sessions=[10], fund=fund) == {10: right}
    near = paid.copy()
    near[10] = _cents(paid[10] * 0.973)                                # a few hundredths off, as often in 2006 and 2007
    assert _around(near, fund=fund) == {**dict(enumerate(paid)), 10: right}
    near[10] = _cents(paid[10] * 0.991)                                # within a hundredth and a cent it is the close
    assert _around(near, fund=fund)[10] == near[10]
    two = wrong.copy()
    two[11] = 25.55
    assert _around(two, fund=fund) == {**dict(enumerate(paid)), 10: right, 11: pytest.approx(WALK[11] * 1.5887, rel=1e-3)}


def test_p15_a_day_a_share_rose_and_the_close_did_not():
    """Visa on 2011-06-29: 75.06 the day before, 86.57 that day, 84.26 on the next; the vendor's close is $81.92."""
    chart = WALK * np.where(np.arange(DAYS) >= 10, 1.15, 1.0)
    paid = _cents(chart * 4.0)
    late = paid.copy()
    late[10] = _cents(paid[10] / 1.15 * 1.05)
    assert _around(late, chart)[10] == pytest.approx(chart[10] * 4.0, rel=1e-3)
    chart = WALK * np.where(np.arange(DAYS) >= 10, 1.3, 1.0)           # however far it rose: it is there on the next day too
    late = _cents(chart * 4.0)
    late[10] = _cents(late[10] / 1.3 * 1.02)
    assert _around(late, chart)[10] == pytest.approx(chart[10] * 4.0, rel=1e-3)
    jump = WALK * np.where(np.arange(DAYS) == 10, 1.15, 1.0)           # and where it comes back at once: no more than a share can do
    calm = _cents(WALK * 4.0)
    assert T.LEFT[0] > math.log(1.15) and _around(calm, jump)[10] == pytest.approx(jump[10] * 4.0, rel=1e-3)
    leap = WALK * np.where(np.arange(DAYS) == 10, 1.25, 1.0)           # more is the chart's, unless the close went most of the way as well
    some = calm.copy()
    some[10] = _cents(calm[10] * 1.18)
    assert _around(calm, leap)[10] == calm[10] and _around(some, leap)[10] == pytest.approx(leap[10] * 4.0, rel=1e-3)


def test_p15_a_day_without_a_close_has_the_price_by_those_around():
    """United Technologies on 2006-01-18, under today's RTX at $35.02 for $55.60: the vendor has no close of that day."""
    paid = _cents(WALK * 1.5887)
    gone = paid.copy()
    gone[[10, 11]] = np.nan, 0.0
    want = {**dict(enumerate(paid)), 10: pytest.approx(WALK[10] * 1.5887, rel=1e-3), 11: pytest.approx(WALK[11] * 1.5887, rel=1e-3)}
    assert _around(gone) == want == _around(gone, fund=True)
    off = WALK * np.where(np.arange(DAYS) == 10, 1.4, 1.0)             # where the chart itself is off, nothing says it
    assert _around(gone, off) == {i: p for i, p in want.items() if i != 10}
    bare = WALK.copy()
    bare[10] = np.nan                                                  # nor where it has no such day
    assert _around(gone, bare) == {i: p for i, p in want.items() if i != 10}


def test_p15_between_two_former_tickers_todays_is_another_companys(monkeypatch):
    """Evotec was RNVS until 2008-05-02 and EVTC from 05-09; EVO was a fund at $12.65 then."""
    paid = _cents(WALK * 1.5887)
    was = lambda some: np.where(np.isin(np.arange(DAYS), some), paid, np.nan)
    tape = np.vstack([np.full(DAYS, 12.65), was(range(8)), _cents(was(range(11, DAYS)) * 2.0)])
    monkeypatch.setattr(T, "former", lambda: {"EVO": [["RNVS", 20070601, 20070608], ["EVTC", 20070612, 20070631]]})
    got = _around(tape, t="EVO", row={"EVO": 0, "RNVS": 1, "EVTC": 2}, fund=True)
    assert got == {i: tape[1 if i < 8 else 2, i] for i in range(DAYS) if i not in (8, 9, 10)}
    monkeypatch.setattr(T, "former", lambda: {"EVO": [["RNVS", 20070610, 20070612]]})               # before the first of them, and after the last, it is its own
    assert _around(np.vstack([paid, was([9, 10, 11]) / 2.0]), t="EVO", row={"EVO": 0, "RNVS": 1}, fund=True).keys() == set(range(DAYS))


def test_p15_about_a_split_it_is_the_close():
    """Three for one on day 12: a day off both levels may be either; one without a close is left to the declared splits."""
    long = 60.0 * np.cumprod(1.0 + 0.03 * np.sin(np.arange(40) * 1.7))
    days = list(range(20070601, 20070631)) + list(range(20070701, 20070711))
    tape = _cents(long * np.where(np.arange(40) < 20, 3.0, 1.0))
    on = lambda tape: T.paid_on(days, days, {"NTES": 0}, tape[None, :], "NTES", dict(zip(days, long.tolist())), False)
    assert on(tape) == dict(zip(days, tape))
    off = tape.copy()
    off[19] = 100.0
    assert on(off) == dict(zip(days, off))
    off[19] = np.nan
    assert on(off) == {d: p for d, p in zip(days, tape) if d != days[19]}
    off[18:22] = tape[19], 100.0, 31.0, tape[21]                       # four days that keep step with nothing, two of them on a level
    assert on(off) == dict(zip(days, off))


def test_p15_one_beside_the_days_found_is_none():
    paid = _cents(WALK * 1.5887)
    first, last = paid.copy(), paid.copy()
    first[0], last[-1] = 25.55, 25.55
    assert _around(first).keys() == set(range(1, DAYS)) and _around(last).keys() == set(range(DAYS - 1))
    assert _around(_cents(OTHER)) == {} == _around(paid, t="NONE", row={"NTES": 0}, fund=True)


def test_p3_a_days_file_for_the_whole_market(tmp_path, monkeypatch):
    from api.services import massive
    asked, held = [], {"2012-06-14": {"GE": 19.5, "BRK.B": 80.1}, "2012-06-15": {"GE": 20.0, "FB": 30.01}}

    def closes(day, adjusted=True):
        asked.append((day, adjusted))
        massive.cache.set(massive._day_ck("close", day, adjusted), held.get(day, {}), ttl=60)
        return held.get(day, {})
    monkeypatch.setattr(massive, "get_grouped_daily_closes", closes)
    path = str(tmp_path / "traded.npz")
    assert T.put_closes(path, [20120614, 20120615, 20120618]) == 2
    assert asked == [("2012-06-14", False), ("2012-06-15", False), ("2012-06-18", False)]
    assert not any(massive.cache.get(massive._day_ck("close", d, False)) for d, _ in asked)
    days, row, got = T.closes_of(path)
    assert days == [20120614, 20120615, 20120618] and set(row) == {"GE", "BRK-B", "FB"}
    assert got[row["GE"]].tolist()[:2] == [19.5, 20.0] and got[row["BRK-B"]][0] == pytest.approx(80.1) and np.isnan(got[row["FB"]][[0, 2]]).all()
    assert T.put_closes(path, []) == 0 and T.closes_of(path)[1] == {}


ROW = {"price": 29.9, "prev_day_close": 29.0, "avg_volume_10d": 2e7, "shares_outstanding": 1.5734e9, "market_cap": 29.9 * 1.5734e9, "ps": 1.2, "pb": 2.0,
       "fcf_yield": 15.0, "pe_ttm": 9.228, "earnings_yield": 10.84, "dividend_yield": 6.4, "eps_ttm": 3.24, "book_value_ps": 15.5, "gross_margin": 60.0,
       "dollar_vol_30d": 6e8, "chg_pct_1d": 1.1}
SPUN = (1.0, True)                                                     # no list knows of the spin-off


def _twice(row, close, lists, ours):
    """What the step makes of a row; and it is the same when a later run finds the row put right."""
    T.put_right(row, close, lists, ours)
    once = dict(row)
    T.put_right(row, close, lists, ours)
    assert row == once
    return row


@pytest.mark.parametrize("ours", [{}, {"shares_outstanding": 1.5734e9, "eps_ttm": 3.24, "dividend_yield": 0.064 * 29.9}])
def test_p4_a_price_put_right_moves_what_rests_on_it(ours):
    row = _twice(dict(ROW), 62.5, SPUN, ours)                          # Abbott on 2012-06-15
    k = 62.5 / 29.9
    assert row["price"] == 62.5 and row["prev_day_close"] == pytest.approx(29.0 * k) and row["avg_volume_10d"] == pytest.approx(2e7 / k)
    assert row["market_cap"] == pytest.approx(62.5 * 1.5734e9) and (row["ps"], row["pb"], row["fcf_yield"]) == pytest.approx((1.2 * k, 2.0 * k, 15.0 / k))
    assert (row["pe_ttm"], row["earnings_yield"], row["dividend_yield"]) == pytest.approx((62.5 / 3.24, 10.84 / k, 6.4 / k), rel=1e-3)
    same = ("shares_outstanding", "eps_ttm", "book_value_ps", "gross_margin", "dollar_vol_30d", "chg_pct_1d")
    assert {c: row[c] for c in same} == {c: ROW[c] for c in same}


def test_p4_a_size_of_its_own_stays():
    row = {**ROW, "price": 17.12, "shares_outstanding": 1.288e9, "market_cap": 52.52e9}       # eBay: the data set had its size right
    _twice(row, 40.67, (2.376, False), {})
    assert row["market_cap"] == 52.52e9 and row["ps"] == 1.2 and row["fcf_yield"] == 15.0
    assert row["pe_ttm"] == pytest.approx(9.228 * 40.67 / 17.12) and row["shares_outstanding"] == 1.288e9 and row["eps_ttm"] == 3.24


def test_p4_a_size_that_rests_on_the_charts_price_moves_with_it():
    # Labcorp on 2016-06-15: 101.6 million shares, $126.39 for $17.55, held at $2.09 billion
    held = {**ROW, "price": 17.55, "shares_outstanding": 101.6e6, "market_cap": 2.09e9}
    row = _twice(dict(held), 126.39, SPUN, {"shares_outstanding": 101.6e6})
    size = 126.39 * 101.6e6 / 2.09e9                                   # the company's own count: what it was worth
    assert row["market_cap"] == pytest.approx(126.39 * 101.6e6) and row["pb"] == pytest.approx(2.0 * size) and row["fcf_yield"] == pytest.approx(15.0 / size)
    assert row["eps_ttm"] == 3.24 and row["book_value_ps"] == 15.5
    paying = _twice({**held, "eps_ttm": 3.0, "pe_ttm": 5.85, "earnings_yield": 17.1, "dividend_yield": 4.0}, 35.1, SPUN,
                    {"eps_ttm": 6.0, "dividend_yield": 0.702})         # each filed number on its own: twice the earnings, the same dividend
    assert (paying["pe_ttm"], paying["earnings_yield"], paying["dividend_yield"]) == pytest.approx((5.85, 17.1, 2.0))
    k = 126.39 / 17.55                                                 # another vendor's: as many times the price
    assert _twice(dict(held), 126.39, SPUN, {})["market_cap"] == pytest.approx(2.09e9 * k)
    assert _twice({**held, "shares_outstanding": None}, 126.39, SPUN, {})["market_cap"] == 2.09e9          # nothing to tell it by
    assert _twice(dict(held), None, SPUN, {"shares_outstanding": 101.6e6})["market_cap"] == 2.09e9         # the price was right


def test_p4_a_size_beside_no_number_of_shares():
    """Philips in February 2021, days before its yearly report: half its size, as its shares were counted 13 months before."""
    def put(near, close=55.2, **more):
        row = {**ROW, "price": 25.4, "shares_outstanding": None, "market_cap": 23e9, **more}
        T.put_right(row, close, SPUN, {}, None, None, near)
        return row
    k, row = 55.2 / 25.4, put(9.05e8)
    assert row["market_cap"] == pytest.approx(23e9 * k) and row["pb"] == pytest.approx(2.0 * k) and row["fcf_yield"] == pytest.approx(15.0 / k)
    assert row["price"] == 55.2 and row["shares_outstanding"] is None
    assert put(4.2e8)["market_cap"] == 23e9 == put(None)["market_cap"]                  # it is the company's; or nothing tells
    assert put(9.05e8, close=None)["market_cap"] == 23e9                                # the price was right
    assert put(9.05e8, shares_outstanding=4.2e8)["market_cap"] == 23e9                  # the number of that day comes first


def test_p4_a_price_that_is_right_and_a_row_without_one():
    for close in (29.9, 30.1, 29.7, None):
        assert _twice(dict(ROW), close, SPUN, {}) == ROW
    assert _twice({"price": 0.35, "eps_ttm": 1.0}, 0.36, SPUN, {})["price"] == 0.35           # a cent
    assert _twice({"market_cap": 1e9, "price": None}, 5.0, SPUN, {}) == {"market_cap": 1e9, "price": None}
    row = _twice({"price": 5.0, "chg_pct_1d": 2.0, "market_cap": 3e9}, 10.0, (2.0, True), {})  # a size, and no count beside it
    assert row == {"price": 10.0, "chg_pct_1d": 2.0, "market_cap": 3e9}


def test_p5_the_number_of_shares_is_the_filings():
    # Hilton on 2016-06-15: $65.04 for $21.68, the declared list has no merging of three shares into one, the filings' has
    row = _twice({**ROW, "price": 65.04, "shares_outstanding": 329.9e6, "market_cap": 65.04 * 329.9e6, "eps_ttm": 4.74, "pe_ttm": 13.72}, 21.68, (1 / 3, True),
                 {"shares_outstanding": 989.8e6, "eps_ttm": 1.58})
    assert row["shares_outstanding"] == pytest.approx(989.8e6) and row["eps_ttm"] == pytest.approx(1.58) and row["pe_ttm"] == pytest.approx(13.72, rel=1e-3)
    assert row["market_cap"] == pytest.approx(21.68 * 989.8e6) and row["ps"] == pytest.approx(1.2, rel=1e-3)
    assert row["book_value_ps"] == pytest.approx(15.5 / 3, rel=1e-3) and row["earnings_yield"] == pytest.approx(10.84, rel=1e-3)
    # FedEx, a spin-off the vendor's list was given later: the same factor, and the filings were never changed for it
    row = _twice({**ROW, "price": 70.61, "shares_outstanding": 315.4e6, "market_cap": 70.61 * 315.4e6}, 87.63, (1.0, True), {"shares_outstanding": 315.4e6})
    assert row["shares_outstanding"] == 315.4e6 and row["market_cap"] == pytest.approx(87.63 * 315.4e6)


def test_p5_also_where_the_price_is_right():
    row = {**ROW, "shares_outstanding": 1.5734e9 * 1.4}                # its size is not that count times the price
    _twice(row, None, (1.4, False), {"shares_outstanding": 1.5734e9, "eps_ttm": 3.24 * 1.4, "dividend_yield": 0.064 * 29.9 * 1.4})
    assert row["price"] == 29.9 and row["prev_day_close"] == 29.0 and row["avg_volume_10d"] == 2e7 and row["market_cap"] == ROW["market_cap"]
    assert row["shares_outstanding"] == pytest.approx(1.5734e9) and row["book_value_ps"] == pytest.approx(15.5 * 1.4)
    assert (row["eps_ttm"], row["pe_ttm"], row["earnings_yield"], row["dividend_yield"]) == pytest.approx((3.24 * 1.4, 9.228 / 1.4, 10.84 * 1.4, 6.4 * 1.4))
    own = _twice({**ROW, "shares_outstanding": 1.5734e9 * 1.4, "market_cap": 29.9 * 1.5734e9 * 1.4}, None, (1.4, False), {"shares_outstanding": 1.5734e9})
    assert own["market_cap"] == pytest.approx(29.9 * 1.5734e9) and own["pb"] == pytest.approx(2.0 / 1.4) and own["eps_ttm"] == 3.24


def test_p5_a_value_of_the_other_sign_is_left():
    row = _twice({**ROW, "eps_ttm": -0.2, "pe_ttm": None}, 62.5, SPUN, {"eps_ttm": 0.3})
    assert row["eps_ttm"] == -0.2 and row["price"] == 62.5
    assert "eps_ttm" not in _twice({"price": 5.0}, 62.5, SPUN, {"eps_ttm": 0.3})


def test_p5_another_vendors_count_goes_by_whole_splits_or_by_the_size():
    # Kodiak Sciences on 2020-06-15: $315 for $63 by a merging of five shares into one that never was
    row = {**ROW, "price": 315.0, "shares_outstanding": 9e6, "market_cap": 315.0 * 9e6, "eps_ttm": -7.5, "pe_ttm": None}
    _twice(row, 63.0, (0.2, True), {})
    assert row["market_cap"] == 315.0 * 9e6 and row["shares_outstanding"] == pytest.approx(45e6) and row["eps_ttm"] == pytest.approx(-1.5)
    assert row["ps"] == 1.2 and row["earnings_yield"] == 10.84 and row["price"] == 63.0 and row["avg_volume_10d"] == pytest.approx(1e8)
    k = 1.6051
    ge = {**ROW, "price": 20.0 / k, "shares_outstanding": 17.6628e9, "market_cap": 137.54e9, "eps_ttm": 0.7208, "pe_ttm": 17.286}
    _twice(ge, 20.0, (k, False), {})                                   # the count was on the scale of the chart, the size too small
    assert ge["shares_outstanding"] == pytest.approx(17.6628e9 / k) and ge["pe_ttm"] == 17.286 and ge["eps_ttm"] == pytest.approx(1.157, rel=1e-3)
    assert ge["market_cap"] == pytest.approx(137.54e9 * k) and ge["pb"] == pytest.approx(2.0 * k)      # it had rested on the chart's price
    mmm = {**ROW, "price": 73.11, "shares_outstanding": 696.8e6, "market_cap": 60.67e9}
    _twice(mmm, 87.44, (1.196, False), {})                             # the size agrees with the count as it is
    assert mmm["shares_outstanding"] == 696.8e6 and mmm["market_cap"] == 60.67e9
    fdx = {**ROW, "price": 70.61, "shares_outstanding": 315.4e6, "market_cap": 70.61 * 315.4e6}
    _twice(fdx, 87.63, (1.241, False), {})                             # no size of its own to go by
    assert fdx["shares_outstanding"] == 315.4e6 and fdx["market_cap"] == pytest.approx(87.63 * 315.4e6)
    trn = _twice({**ROW, "price": 28.43}, 39.49, (0.5, True), {})      # Trinity: the lists differ, but not by what the price was off
    assert trn["shares_outstanding"] == ROW["shares_outstanding"] and trn["eps_ttm"] == 3.24


def test_p5_what_is_between_the_two_lists():
    ours = [("2021-08-02", 0.125), ("2000-05-08", 3.0)]
    theirs = [("2021-08-02", 0.125), ("2023-01-04", 1.281), ("2024-04-02", 1.253)]
    assert T.between(ours, theirs, 20120615) == (pytest.approx(1.281 * 1.253), False)
    assert T.between(ours, theirs, 20230601) == (pytest.approx(1.253), False) and T.between(ours, theirs, 20240402) == (1.0, True)
    assert T.between(ours, None, 20120615) == (pytest.approx(8.0), True) and T.between(None, None, 20120615) == (1.0, True)
    assert T.between([("2019-05-09", 1 / 12)], [("2019-05-10", 0.08333), ("2024-11-11", 1 / 30)], 20120615) == (pytest.approx(1 / 30, rel=1e-3), True)


FILED = {"market_cap": 0.0, "shares_outstanding": 1e9, "eps_ttm": 2.0, "pe_ttm": 0.0, "gross_margin": 40.0}


def _by_the_filings(monkeypatch, series=()):
    monkeypatch.setattr(B, "_w_fund_metrics", lambda t, by=None: {x: dict(series).get(x) or {"x": []} for x in t})
    monkeypatch.setattr(B, "fund_columns", lambda metrics, price, s, mcap=None: {**FILED, "market_cap": price * 1e9, "pe_ttm": price / 2.0})


def _point(value, how, days_before=60):
    end = datetime.date(S1 // 10000, S1 // 100 % 100, S1 % 100) - datetime.timedelta(days=days_before)
    return [datetime.datetime.combine(end, datetime.time(21), datetime.timezone.utc).timestamp(), value, end.isoformat(), how]


def test_p6_a_rebuilt_day_has_the_prices_paid(market, monkeypatch):  # noqa: F811
    _by_the_filings(monkeypatch, {"OLDB": {"shares_outstanding": [_point(9e9, "instant", 150), _point(2e9, "instant")]},     # half of what the row has
                                  "OLDA": {"shares_outstanding": [_point(7e9, "fmp")]}})
    market.as_it_was(monkeypatch)
    before = {s: B.rows_of(market.day(s)) for s in (S1, S2, S3)}
    market.paid.update(OLDA=1.6, NEWC=1.25, LATE=0.1)
    market.filings_list.update(LATE=[("2030-01-02", 0.1)], OLDB=[("2030-01-02", 4.0)])
    rated = []
    real = AC.rated
    monkeypatch.setattr(AC, "rated", lambda rows, curated: rated.append({t: r.get("price") for t, r in rows.items()}) or real(rows, curated))
    market.run()
    for s in (S1, S2, S3):
        rows, chart = B.rows_of(market.day(s)), {t: next(b["c"] for b in market.series[t] if b["t"] == s) for t in market.series}
        for t, k, size in (("OLDA", 1.6, 1.6), ("NEWC", 1.25, 1.25), ("LATE", 0.1, 1.0), ("OLDB", 1.0, 0.5), ("FUND", 1.0, 1.0)):
            r, count = rows[t], {"LATE": 10.0, "OLDB": 0.5}.get(t, 1.0) * 1e9
            assert r["price"] == pytest.approx(chart[t] * k, rel=1e-5) and r["market_cap"] == pytest.approx(chart[t] * size * 1e9, rel=1e-5)
            assert r["pe_ttm"] == pytest.approx(chart[t] * (1.0 if t == "OLDB" else size) / 2.0, rel=1e-5) and r["gross_margin"] == 40.0
            assert r["shares_outstanding"] == pytest.approx(count) and r["eps_ttm"] == pytest.approx(0.2 if t == "LATE" else 2.0)
        own = {c for c in before[s]["OLDB"] if c in rows["OLDB"] and not c.startswith(("rating", "rs_", "shares", "market_cap"))}
        assert len(own) > 100 and {c: rows["OLDB"][c] for c in own} == {c: before[s]["OLDB"][c] for c in own}
    assert rated and all(day["OLDA"] == pytest.approx(1.6 * next(b["c"] for b in market.series["OLDA"] if b["t"] == s), rel=1e-5)
                         for day, s in zip(rated, sorted((S1, S2, S3)))), "the ratings came before the prices"


def test_p6_another_company_under_the_ticker_changes_nothing(market, monkeypatch):  # noqa: F811
    from api.services import massive
    _by_the_filings(monkeypatch)
    real = massive.get_grouped_daily_closes
    monkeypatch.setattr(massive, "get_grouped_daily_closes", lambda day, adjusted=True: {
        **real(day, adjusted=adjusted), "NEWC": 30.0 + 3.0 * math.sin(int(day[-2:]) * 1.9)})
    market.run()
    for s in (S1, S2, S3):
        assert B.rows_of(market.day(s))["NEWC"]["price"] == pytest.approx(next(b["c"] for b in market.series["NEWC"] if b["t"] == s), rel=1e-5)


@pytest.mark.parametrize("what", ["filings", "closes"])
def test_p7_nothing_is_stored_without_them(what, market, monkeypatch, tmp_path):  # noqa: F811
    from api.services import massive
    from api.services.fundamentals_pit import v5_prod
    if what == "filings":
        monkeypatch.setattr(v5_prod, "paths", lambda r=None: {"live_db": str(tmp_path / "none.db")})
        monkeypatch.setattr(T, "filed_lists", FILED_LISTS)
    else:
        monkeypatch.setattr(massive, "get_grouped_daily_closes", lambda day, adjusted=True: {})
    with pytest.raises(h.StoreUnavailable):
        market.run()
    assert not [k for k in market.store.objs if k in {h.session_key(s) for s in (S1, S2, S3)}]


def test_p7_the_splits_the_filings_were_put_back_by(monkeypatch, tmp_path):
    from api.services.fundamentals_pit import derive, store, v5_prod
    path = str(tmp_path / "live.db")
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE split_event (ticker TEXT, ex_date TEXT, ratio REAL, source TEXT, source_ref TEXT, first_seen_at INTEGER)")
    con.executemany("INSERT INTO split_event VALUES (?,?,?,?,'',0)", [
        ("BRK.B", "2010-01-21", 50.0, "massive"), ("GE", "2021-08-02", 0.125, "massive"), ("GE", "2023-01-04", 1.281, "massive"),
        ("GE", "2024-04-02", 9.0, "guess"), ("XYZ", "2020-01-02", 2.0, "massive"), ("XYZ", "2020-01-02", 3.0, "massive"),
        ("XRX", "2017-06-15", 0.25, "massive"), ("XRX", "2026-02-09", 1.5, "massive")])
    con.commit()
    con.close()
    monkeypatch.setattr(v5_prod, "paths", lambda r=None: {"live_db": path})
    monkeypatch.setattr(store, "security", lambda conn, cik: {"tickers": {7: ["BRK.A", "BRK.B"], 8: ["XYZ"]}[cik]})
    got = FILED_LISTS(["BRK-A", "BRK-B", "GE", "XYZ", "NONE", "XRX", "HON"], {"BRK-A": 7, "BRK-B": 7, "XYZ": 8})
    # both shares by the company's one list; GE has no company there: by its ticker; where the store's list contradicts itself
    # it has put no number back, and the names stay with what the ticker says
    assert got == {"BRK-A": [("2010-01-21", 50.0)], "BRK-B": [("2010-01-21", 50.0)], "GE": [("2021-08-02", 0.125), ("2023-01-04", 1.281)],
                   "XYZ": [("2020-01-02", 2.0), ("2020-01-02", 3.0)], "XRX": [("2017-06-15", 0.25)], "HON": [("2026-06-29", 0.5)]}
    assert derive.company_ledger(sqlite3.connect(path), 8)[0] is None


FILED_LISTS = T.filed_lists


def test_p7_what_the_lists_have_wrong_of_a_split():
    """Motorola's and Honeywell's are in no list, ArcelorMittal's is twice in one, Xerox's was none and Jacobs's of 2017 neither."""
    names = ["MSI", "VOD", "MT", "J", "HON", "AAPL", "XRX"]
    declared = {"MSI": [("2000-06-02", 3.0)], "VOD": [("2006-07-31", 0.875)], "MT": [("2017-05-22", 1 / 3), ("2014-10-02", 14.0)],
                "J": [("2017-02-15", 2.0), ("2007-03-16", 2.0)], "HON": [("1997-09-16", 2.0)], "AAPL": [("2020-08-31", 4.0)], "XRX": []}
    assert T.announced(declared, names, 0) == {
        "MSI": [("2000-06-02", 3.0), ("2011-01-04", 1 / 7)], "VOD": [("2006-07-31", 0.875), ("2014-02-24", 6 / 11)], "MT": [("2017-05-22", 1 / 3)],
        "J": [("2007-03-16", 2.0)], "HON": [("1997-09-16", 2.0)], "AAPL": [("2020-08-31", 4.0)], "XRX": []}
    filings = {"MSI": [("2008-01-29", 0.5)], "MT": [("2017-05-22", 1 / 3), ("2017-05-26", 1 / 3)], "HON": [("2025-10-30", 1.061), ("2031-01-02", 2.0)],
               "XRX": [("2017-06-15", 0.25), ("2026-02-09", 1.5)]}
    assert T.announced(filings, names, 1) == {
        "MSI": [("2011-01-04", 1 / 7)], "MT": [("2017-05-22", 1 / 3)], "HON": [("2025-10-30", 1.061), ("2026-06-29", 0.5), ("2031-01-02", 2.0)],
        "XRX": [("2017-06-15", 0.25)]}
    # Ryanair's receipts, which the filings' list has right for 2024 and twice for 2007; Cybin in neither; Mobilicom's home shares alone
    names, twice, doge = ["RYAAY", "HELP", "MOB", "DWTX"], [("2007-02-28", 2.0), ("2024-09-30", 2.5)], {"DWTX": [("2024-10-09", 1 / 25)]}
    assert T.announced({"RYAAY": twice[:1], "HELP": [], "MOB": [("2025-10-10", 1 / 275)], "DWTX": []}, names, 0) == {"RYAAY": twice, "HELP": [("2024-09-19", 1 / 38)], "MOB": [], **doge}
    assert T.announced({"RYAAY": [("2007-02-26", 2.0), *twice]}, names, 1) == {"RYAAY": twice, "HELP": [("2024-09-19", 1 / 38)], **doge}
    # companies renamed since, which traded under $2: nothing but the list tells their old prices. DarkHorse four times, TON Strategy (Verb) once more
    dark = [("2017-07-12", 1 / 25), ("2018-11-06", 1 / 8), ("2023-06-29", 1 / 7), ("2026-02-10", 1 / 10)]
    verb = [("2019-02-04", 1 / 15), ("2023-04-19", 1 / 40), ("2024-10-09", 1 / 200)]
    assert T.announced({"DRK": [], "TONX": verb[:2]}, ["DRK", "TONX"], 0) == {"DRK": dark, "TONX": verb} and T.announced({"TONX": []}, ["TONX", "DRK"], 1) == {"TONX": verb}
    # splits the declared list has of companies that had none: Sanofi's receipts were half a share all the time, Chubb's was the old Chubb's and the chart ACE's
    never = {"SNY": [("2010-11-17", 10.0), ("2013-09-30", 5.0)], "BFH": [("2006-06-06", 0.25)], "ES": [("2013-04-30", 2.0)], "CB": [("2006-04-19", 0.5)],
             "MC": [("2014-08-29", 0.5)], "CPA": [("2013-05-16", 0.5)], "HR": [("2014-12-16", 0.5)]}
    # AgeX (Serina since) and Creek Road Miners (Prairie) made one share of 35.17 and of 28.57 at $0.45 and $0.37, a fund one of 11, and MINT none at all
    small = {"SER": [("2015-05-06", 16 / 15)], "PROP": [("2020-02-27", 0.05)], "LDDR": [], "MINT": [("2015-04-17", 1 / 1.1), ("2012-04-09", 1 / 1.1)]}
    assert T.announced(small, list(small), 0) == {"SER": [("2015-05-06", 16 / 15), ("2024-03-15", 1 / 35.17)], "PROP": [("2020-02-27", 0.05), ("2023-10-16", 1 / 28.5714)], "LDDR": [("2025-02-03", 1 / 11)], "MINT": []}
    # splits told by the price paid: one the declared list has not, one it has twice or of a fund that had none, one it has at another ratio
    told = {"PIII": [], "MYSZ": [("2022-12-09", 0.04)], "RAYA": [("2026-04-20", 0.1)], "SVRE": [("2025-02-21", 1 / 13)], "FRGT": [], "VABK": [], "IMNN": [("2017-05-30", 1 / 14)],
            "GPUS": [("2024-01-17", 0.04), ("2024-09-04", 0.04)], "BGH": [("2014-04-29", 0.1)], "PED": [("2017-04-10", 0.1), ("2017-07-10", 0.1)], "XTLB": [("2025-12-24", 0.25), ("2026-03-25", 0.25)],
            "PBHC": [("1998-02-06", 1.5)]}
    assert T.announced(told, list(told), 0) == {
        "PIII": [("2025-04-14", 1 / 50)], "MYSZ": [("2022-12-09", 0.04), ("2026-12-11", 1 / 2.65)], "RAYA": [("2025-09-30", 1 / 220), ("2026-04-20", 0.1)], "SVRE": [("2025-02-21", 0.075)],
        "FRGT": [("2022-02-15", 1 / 2.2)], "VABK": [("2026-11-20", 1.08)], "IMNN": [("2013-10-29", 1 / 4.5), ("2017-05-30", 1 / 14), ("2025-08-07", 1.15)],
        "GPUS": [("2024-01-17", 0.04), ("2024-11-25", 1 / 35)], "BGH": [], "PED": [("2017-04-10", 0.1)], "XTLB": [("2026-03-25", 0.25)],
        "PBHC": [("1998-02-06", 1.5), ("2014-10-17", 1.6472)]}                # Pathfinder Bancorp: 1.6472 new shares for each one, 16.75 and then 9.75
    # one there never was, one no list has (Synaptogenix, TAO Synergies since: $0.18 and then $5.00), one put off by sixteen days
    late, on_time = {"AZIO": [("2022-03-11", 1 / 15), ("2022-06-27", 0.05)], "TAOX": [], "VRAX": [("2026-06-26", 0.04), ("2026-12-14", 0.25)]}, [("2026-06-26", 0.04), ("2026-12-30", 0.25)]
    assert T.announced(late, list(late), 0) == {"AZIO": [("2022-06-27", 0.05)], "TAOX": [("2024-04-05", 1 / 25)], "VRAX": on_time}
    assert T.announced({"VRAX": late["VRAX"]}, ["AZIO", "TAOX", "VRAX"], 1) == {"TAOX": [("2024-04-05", 1 / 25)], "VRAX": on_time}
    # splits from before a company had its ticker, which stand under the old one's name alone: each at the price's own step (Banzai opened at 43 times its close)
    before = {"ACH": [("2010-04-01", 1.5)], "BNY": [("1998-08-14", 2.0)], "PARA": [("2026-10-27", 0.1), ("2026-11-23", 0.01)], "FFR": [], "SUNE": [("2024-06-12", 1 / 15), ("2024-10-17", 0.02)], "HLSQ": [("2026-09-09", 0.1)]}
    assert T.announced(before, list(before), 0) == {
        "ACH": [("2010-04-01", 1.5), ("2026-12-15", 1 / 30)], "BNY": [("1998-08-14", 2.0), ("2007-07-02", 0.9434)],
        "PARA": [("2024-09-19", 1 / 50), ("2025-07-08", 1 / 10), ("2026-05-08", 1 / 20), ("2026-10-27", 0.1), ("2026-11-23", 0.01)],
        "FFR": [("2018-03-23", 1 / 10), ("2020-05-26", 1 / 25), ("2022-11-23", 1 / 10), ("2024-11-05", 1 / 50)],
        "SUNE": [("2024-06-12", 1 / 15), ("2024-10-17", 0.02), ("2025-04-21", 1 / 200)], "HLSQ": [("2024-08-26", 1 / 10), ("2025-11-25", 1 / 19), ("2026-09-09", 0.1)]}
    assert [round(1 / r) for t in ("ATTT", "ENGY", "EOCN", "FGC", "PDC", "TSGB", "XGPU") for _day, r in T.KNOWN[0][t].items()] == [16, 100, 12, 15, 12, 8, 25, 5, 5, 70, 50, 20, 24, 15, 17, 40]
    assert T.announced(never, list(never), 0) == dict.fromkeys(never, []) and T.announced({"CB": [("2006-04-19", 2.0)]}, ["CB"], 1) == {"CB": []}
    assert T.announced({"MSI": None}, ["MSI", "VOD"], 0) == {"MSI": None}                     # not read, never asked for: unknown
    assert T.announced({}, ["AAPL"], 1) == {} == T.announced({}, [], 1) and declared["J"][0] == ("2017-02-15", 2.0)
    assert T.announced({"MSI": [["2000-06-02", 3.0]]}, ["MSI"], 0) == {"MSI": [["2000-06-02", 3.0], ("2011-01-04", 1 / 7)]}      # as a file has them


def test_p7_nano_dimensions_receipts_became_one_share_each():
    """It made one share of fifty the day a receipt went from fifty of them to one."""
    since = [("2019-10-22", 0.1), ("2020-06-29", 0.02)]
    assert T.announced({"NNDM": since}, ["NNDM"], 0) == {"NNDM": since[:1]} and T.announced({"NNDM": since}, ["NNDM"], 1) == {"NNDM": since}


def test_p7_a_split_still_to_come_is_in_no_chart(monkeypatch):
    lists = {"IQ": [("2027-01-20", 0.05)], "SES": [("2026-12-29", 0.05), ("2026-12-30", 2.0)], "X": None, "Y": []}
    for today, ses in (("2026-12-29", 1), ("2026-12-28", 0), ("2026-12-30", 2)):
        monkeypatch.setattr(T, "_today", lambda: today)
        assert T.announced(lists, ["IQ", "SES", "MSI"], 0) == {"IQ": [], "SES": lists["SES"][:ses], "X": None, "Y": []}
        assert T.announced(lists, ["IQ", "SES"], 1) == lists                                    # the filings' own numbers have it as they say
    monkeypatch.setattr(T, "_today", lambda: "2010-12-31")
    assert T.announced({"MSI": [("2000-06-02", 3.0)]}, ["MSI"], 0) == {"MSI": [("2000-06-02", 3.0)]}


def test_p7_today_is_new_yorks(monkeypatch):
    class Clock(datetime.datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.datetime(2026, 12, 31, 3, 0, tzinfo=datetime.timezone.utc).astimezone(tz)
    monkeypatch.setattr(T.datetime, "datetime", Clock)
    assert T._today() == "2026-12-30"


def test_p7_the_declared_lists_are_read_with_them(monkeypatch, tmp_path):
    from api.services import declared_splits
    from api.services.screener import snapshot_db
    monkeypatch.setattr(snapshot_db, "get_db_path", lambda: str(tmp_path / "s.db"))
    held = {"J": [("2017-02-15", 2.0), ("2007-03-16", 2.0)], "AAPL": [("2020-08-31", 4.0)], "NONE": None}
    monkeypatch.setattr(declared_splits, "DeclaredSplits", lambda conn, budget, persist: held.get)
    assert B._split_lists(list(held)) == {"J": [("2007-03-16", 2.0)], "AAPL": [("2020-08-31", 4.0)], "NONE": None}


def test_p7_a_filed_number_is_put_back_by_them():
    metrics = {"shares_outstanding": [_point(9e9, "instant", 150), _point(2e9, "instant")], "eps_diluted_ttm": [_point(0.5, "fmp")],
               "dividends_per_share_ttm": [_point(0.12, "ytd_roll")]}
    after = f"{S3 // 10000 + 1}-01-02"
    assert T.filed(metrics, S1, [("2001-01-02", 7.0), (after, 4.0)]) == {"shares_outstanding": 5e8, "dividend_yield": 0.48}
    assert T.filed(metrics, S1, None) == {"shares_outstanding": 2e9, "dividend_yield": 0.12}
    assert T.filed(None, S1, None) == {} == T.filed({"shares_outstanding": [_point(2e9, "instant", 4000)]}, S1, None)      # ten years old


def _quarters(*counts, how="fmp"):
    """Three quarters of 2010 and what came of them, as the other vendor holds them: millions of shares."""
    ends = ["2010-03-31", "2010-06-30", "2010-09-30", "2010-12-31"]
    return [[datetime.datetime.fromisoformat(end + "T00:00:00+00:00").timestamp() + 40 * 86400, n * 1e6, end, how] for end, n in zip(ends, counts)]


@pytest.mark.parametrize("counts, splits, by", [
    ((929.0, 937.0, 945.0, 904.0), [("2010-11-04", 1.046)], 1.046),                       # IBM: taken for a split
    ((691.0, 690.0, 689.0, 691.0), [("2010-11-04", 1.319)], 1.0),                         # Danaher: not
    ((465.0, 540.0, 415.0, 391.0), [("2010-11-04", 1.391)], 1.0),                         # Yum bought back 6% in the one quarter
    ((2208.0, 2210.0, 2214.0, 1726.0), [("2010-11-04", 1.281), ("2011-08-02", 0.125)], 1.281 * 0.125),       # and a split after it
    ((691.0, 690.0, 689.0, 691.0), [("2009-01-02", 1.5), ("2010-11-04", 1.319)], 1.0),    # one before that day is in the numbers
    ((691.0, 690.0, 689.0, 691.0), [("2010-11-04", 1.319), ("2010-11-18", 1.014)], None),    # too small to tell
    ((691.0, 690.0, 689.0), [("2010-11-04", 1.319)], None),                               # no quarter after it
    ((691.0, 690.0, 689.0, 691.0), [("2011-11-04", 1.319)], None),                        # ... nor near it
    ((691.0, 690.0, 689.0, 691.0), [("2011-08-02", 0.125)], None),                        # no spin-off at all
])
def test_p8_a_spin_off_another_vendor_took_for_a_split(counts, splits, by):
    metrics = {"shares_outstanding": _quarters(*counts), "eps_diluted_ttm": _quarters(12.83e-6, 12.83e-6, how="fmp")}
    got = T.filed(metrics, 20100615, splits)
    assert got == ({} if by is None else {"shares_outstanding": pytest.approx(counts[0] * 1e6 / by), "eps_ttm": pytest.approx(12.83 * by)})
    assert T.filed(metrics, 20100615, splits, []) == got                # what it shows itself goes first
    if by is None:                                                     # the store's own numbers go by its own list all the same
        own = T.filed({"shares_outstanding": _quarters(*counts, how="instant")}, 20100615, splits)
        assert own == {"shares_outstanding": pytest.approx(counts[0] * 1e6 / math.prod(r for d, r in splits if d > "2010-06-15"))}


def test_p8_only_that_vendors_own_step_counts():
    """The company's own numbers around the spin-off say nothing of what another vendor did to those of before."""
    mixed = [*_quarters(691.0, 690.0), *_quarters(691.0, 690.0, 689.0, 691.0, how="instant")[2:]]
    assert T.filed({"shares_outstanding": mixed}, 20100615, [("2010-11-04", 1.319)]) == {}


def _held(*counts, start=2005, how="fmp"):
    """Quarters from March of a year on: millions of shares, or (millions, how)."""
    ends = [f"{start + i // 4}-{('03-31', '06-30', '09-30', '12-31')[i % 4]}" for i in range(len(counts))]
    return [[datetime.datetime.fromisoformat(end + "T00:00:00+00:00").timestamp() + 40 * 86400, n and n * 1e6, end, by]
            for end, (n, by) in zip(ends, (c if isinstance(c, tuple) else (c, how) for c in counts))]


def _numbers(metrics):
    return [p[1] and round(p[1] / 1e6, 1) for p in metrics["shares_outstanding"]]


@pytest.mark.parametrize("counts, splits, right", [
    ((300,) * 8 + (120, 121, 125), [], [120.0, 121.0, 125.0]),                                 # one number for the years it has none of
    ((300,) * 7 + (120, 121, 125), [], None), ((179,) * 8 + (120, 121, 125), [], None), ((50,) * 11, [], None),
    ((300,) * 8 + (121,) * 3, [], [121.0] * 3), ((181,) * 8 + (120, 121, 125), [], [120.0, 121.0, 125.0]),
    ((50,) * 8 + (120, 121, 125), [], None),                                                   # and then it sold shares
    ((100, 101, 310, 103, 104), [], [100.0, 101.0, 103.0, 104.0]), ((100, 101, 30, 103), [], [100.0, 101.0, 103.0]),
    ((100, 101, 310, 160, 161), [], None),                                                     # and it does not come back
    ((100, 101, 421, 140, 141), [], [100.0, 101.0, 140.0, 141.0]), ((100, 101, 415, 140, 141), [], None),        # not quite, and further off: three times both
    ((100, 101, 33, 140, 141), [], [100.0, 101.0, 140.0, 141.0]), ((100, 101, 34, 140, 141), [], None),
    ((100, 101, 40500, 400, 401), [], [100.0, 101.0, 400.0, 401.0]), ((100, 101, 39500, 400, 401), [], None),        # INDUS Holdings, a thousand times
    ((400, 401, 1.0, 100, 101), [], [400.0, 401.0, 100.0, 101.0]), ((400, 401, 1.1, 100, 101), [], None),
    ((100, 430, 430, 101, 430, 140, 141), [], None),                                           # it is no slip that stands there three times
    ((100, 101, 140, 103), [], None), ((100, 101, 310), [], None),
    ((100, 101, 310, 305, 103), [], None),                                                     # two quarters: shares lent for a while
    ((200, 202, 204, 206, 104, 105, 106), [("2006-06-01", 2.0)], [100.0, 101.0, 102.0, 103.0, 104.0, 105.0, 106.0]),      # counted twice
    ((100, 101, 102, 206, 104, 105, 106), [("2006-06-01", 2.0)], [100.0, 101.0, 102.0, 104.0, 105.0, 106.0]),            # one alone
    ((60, 101, 204, 206, 104, 105, 106), [("2006-06-01", 2.0)], [60.0, 101.0, 102.0, 103.0, 104.0, 105.0, 106.0]),       # no further back
    ((2000, 2020, 104, 105, 106), [("2005-08-01", 0.05)], [100.0, 101.0, 104.0, 105.0, 106.0]),                          # a reverse one never
    ((5, 5.1, 104, 105, 106), [("2005-08-01", 0.05)], None),                                   # it sold twenty times as many
    ((200, 202, 104, 105, 106), [("2007-01-15", 2.0)], None),                                  # not near that day
    ((400, 404, 202, 204, 206, 104, 105, 106), [("2005-08-01", 2.0), ("2006-05-01", 2.0)], [100.0, 101.0, 101.0, 102.0, 103.0, 104.0, 105.0, 106.0]),      # both
    ((250, 252, 104, 105, 106), [("2005-08-01", 2.0)], None), ((146, 147, 104, 105, 106), [("2005-08-01", 1.25)], None),      # near it, and no nearer
    ((200, 202, 104, 105, 106), [("2005-08-01", 1.5)], None), ((155, 156, 104, 105, 106), [("2005-08-01", 1.5)], [103.3, 104.0, 104.0, 105.0, 106.0]),
    ((115, 116, 104, 105, 106), [("2005-08-01", 1.1)], None),                                  # too small to tell
    ((132, 133, 104, 105, 106), [("2005-08-01", 1.319)], None),                                # a spin-off is no split
    ((200, 202, 104, 70, 72), [("2005-08-01", 2.0)], None),                                    # what comes after has no level
    ((2000, 2020, 104, 60, 62), [("2005-08-01", 0.05)], [100.0, 101.0, 104.0, 60.0, 62.0]),              # but one share of twenty is one of twenty
    ((190, 188, 14, 14.2, 17.9), [("2005-08-01", 0.05)], [9.5, 9.4, 14.0, 14.2, 17.9]),         # Wallbox: it sold half as many again that quarter
    ((9.6, 190, 188, 14, 14.2), [("2005-11-01", 0.05)], [9.6, 9.5, 9.4, 14.0, 14.2]), ((44, 190, 188, 14, 14.2), [("2005-11-01", 0.05)], [2.2, 9.5, 9.4, 14.0, 14.2]),        # back to where they came up
    ((62, 61, 14, 14.2), [("2005-08-01", 0.05)], None), ((64, 63, 14, 14.2), [("2005-08-01", 0.05)], [3.2, 3.1, 14.0, 14.2]),        # by the split's root, and no less
    ((320, 318, 14, 14.2), [("2005-08-01", 0.05)], [16.0, 15.9, 14.0, 14.2]), ((330, 328, 14, 14.2), [("2005-08-01", 0.05)], None),        # nor by more than the split
    ((57, 56, 24, 24.2), [("2005-08-01", 0.25)], [14.2, 14.0, 24.0, 24.2]), ((57, 56, 24, 24.2), [("2005-08-01", 0.3)], None),        # one of four, not of three
    ((190, 188, 14, 14.2), [("2006-08-04", 0.05)], [9.5, 9.4, 14.0, 14.2]), ((190, 188, 14, 14.2), [("2006-08-05", 0.05)], None),        # within so many days
    ((190, 188, 14, 14.2), [("2004-08-26", 0.05)], [9.5, 9.4, 14.0, 14.2]), ((190, 188, 14, 14.2), [("2004-08-25", 0.05)], None),
    ((190, (188, "instant"), 14, 14.2), [("2005-08-01", 0.05)], None), ((190, 188, (14, "instant"), 14.2), [("2005-08-01", 0.05)], [9.5, 9.4, 14.0, 14.2]),        # its own numbers are on today's shares
    ((900, 890, 190, 188, 14, 14.2), [("2005-08-01", 0.2), ("2006-08-01", 0.05)], [9.0, 8.9, 9.5, 9.4, 14.0, 14.2]),        # both
    ((320, 318, 14, 5, 5.2), [("2005-08-01", 0.05)], [16.0, 15.9, 14.0, 5.0, 5.2]), ((600, 120, 10, 10.1), [("2005-08-01", 0.05)], [30.0, 6.0, 10.0, 10.1]),        # the largest fall that is one
    ((1.6, 42.5, 40, 1.7, 1.7, 40.8, 1.76), [("2015-04-30", 0.04)], [1.6, 1.7, 1.6, 1.7, 1.7, 1.6, 1.8]),        # reAlpha Tech: twice, years before its split
    ((1.6, 42.5, 40, 1.7), [("2003-06-30", 0.04)], None), ((1.6, 42.5, 40, 1.7), [("2015-04-30", 0.03)], None),        # after it; another one
    ((1.6, 42.5, 40), [("2015-04-30", 0.04)], None), ((1.6, 42.5, 40, 3.2), [("2015-04-30", 0.04)], None),        # it stayed there, or for a part
    ((1.6, (42.5, "instant"), 40, 1.7), [("2015-04-30", 0.04)], None), ((1.6, 42.5, (40, "instant"), 1.7), [("2015-04-30", 0.04)], None),
    ((1.6, 42.5, 20, 21, 41, 1.7), [("2015-04-30", 0.04)], None),                              # not one number
    ((10, 41, 40.5, 10.2), [("2015-04-30", 0.25)], [10.0, 10.2, 10.1, 10.2]), ((10, 10.1, 32, 33, 10.2, 10.3), [("2015-04-30", 0.3)], None),        # one of four, not of three
    ((200, (202, "instant"), 104, 105, 106), [("2005-08-01", 2.0)], None),                     # the company's own number
    ((438, 465, 465, 310, 310, 310, 413, 311, 312, 313), [("2006-01-15", 1.5), ("2006-06-15", 4 / 3)],
     [292.0, 310.0, 310.0, 310.0, 310.0, 310.0, 309.8, 311.0, 312.0, 313.0]),                  # D.R. Horton: a quarter for the second, which undoes no first
    ((97, 195, 195, 195, 195, 98, 195, 195, 98, 98, 98), [], None),                            # AMC: which is the slip, those two do not say
    ((195, 195, 195, 195, 195, 98, 195, 195, 98, 98, 98), [], [195.0] * 7 + [98.0] * 3),       # as many as say it are fewer
    ((98,) * 6 + (195,) * 4 + (98,) + (195,) * 4 + (98,) * 6, [], [98.0] * 6 + [195.0] * 8 + [98.0] * 6),      # those are too far away
    ((100, 310, 103), [], [100.0, 103.0]),
    ((100, 101, 310, 103, 104, 310), [], [100.0, 101.0, 103.0, 104.0, 310.0]),
])
def test_p11_a_slip_in_another_vendors_numbers(counts, splits, right):
    metrics = {"shares_outstanding": _held(*counts), "eps_diluted_ttm": [[0.0, 1.5, "2005-03-31", "fmp"]]}
    for lists in ((splits,), (splits, None), ([], splits), (splits, splits)):
        got = T.cleaned(metrics, *lists)
        assert _numbers(got) == (right or [round(float(c[0] if isinstance(c, tuple) else c), 1) for c in counts]) and got["eps_diluted_ttm"] is metrics["eps_diluted_ttm"]
        assert (got is metrics) is (right is None)
    assert _numbers(metrics) == [round(float(c[0] if isinstance(c, tuple) else c), 1) for c in counts]          # what was read is left as it was


@pytest.mark.parametrize("counts, splits, right", [
    ((48, 48, 96, 95, 96, 47.6, 47.7), [], [48.0, 48.0, 48.0, 47.5, 48.0, 47.6, 47.7]),
    ((50, 48, 96, 96, 48, 48, 95, 94, 47, 47), [], [50.0, 48.0, 48.0, 48.0, 48.0, 48.0, 47.5, 47.0, 47.0, 47.0]),             # Templeton Emerging Markets: twice
    ((110, 268.5, 268.7, 134.4), [], [110.0, 134.2, 134.3, 134.4]),                               # sold a fifth more that half-year
    ((30, 63, 100, 160, 166, 83.8), [], [30.0, 31.5, 50.0, 80.0, 83.0, 83.8]),                    # ... or grew all the while
    ((96, 96, 96, 48, 48), [], None),                                                             # nobody knows since when
    ((48, 72, 96, 48), [], None),
    ((48, 96, 96, 50.5, 50.6), [], None),                                                         # not by half
    ((48, 48, 96, 96, 96, 48, 48), [("2006-06-01", 1.5)], None),                                  # a split
    ((48, 48, *(96,) * 9, 48, 48), [("2007-10-20", 3.0)], None), ((48, 48, *(96,) * 9, 48, 48), [("2005-08-15", 3.0)], None),        # at either end
    ((48, 48, *(96,) * 9, 48, 48), [("2006-09-15", 3.0)], [48.0] * 13),                           # in between it says nothing of them
    ((48, 48, 96, 96, 96, 96, 96, 48, 48), [("2005-08-15", 2.0)], None),
    ((48, 48, (96, "instant"), (96, "instant"), 48), [], None),                                   # as filed
])
def test_p12_a_fund_that_stood_at_twice_its_shares(counts, splits, right):
    """Forty-six closed-end funds did, most of them from 2020 to 2023; a company may well have halved its own (it bought back a
    class, or was another one until then)."""
    metrics = {"shares_outstanding": _held(*counts)}
    assert T.cleaned(metrics, splits) is metrics
    got = T.cleaned(metrics, splits, None, fund=True)
    assert (got is metrics) is (right is None) and (right is None or [round(x, 1) for x in _numbers(got)] == right)


def test_p13_a_companys_last_split():
    assert T.last_split([("2020-08-31", 4.0), ("2014-06-09", 7.0)], None) == 20200831 == T.last_split(None, [("2020-08-31", 4.0)])
    assert T.last_split([("2014-06-09", 7.0)], [("2020-08-31", 0.05)]) == 20200831 and T.last_split() == T.last_split(None, []) == 0
    assert T.last_split([("2014-06-09", 7.0), ("2020-08-31", 1.0283), ("2021-01-04", 0.0), ("2021-06-01", 1.0)]) == 20140609          # a spin-off's, and none


def test_p11_what_was_withheld_stays_so():
    """No slip, and no neighbour either; a number of none is none."""
    held = {"shares_outstanding": _held(200, None, 202, 0, 104, 105, 106)}
    assert T.cleaned(held, []) is held and T.cleaned(None, []) is None and T.cleaned({}, []) == {}
    assert _numbers(T.cleaned(held, [("2005-12-01", 2.0)])) == [100.0, None, 101.0, 0, 104.0, 105.0, 106.0]
    same = {"shares_outstanding": _held(*[(300, "instant")] * 9, 120, 121)}                     # as the company filed it
    assert T.cleaned(same, []) is same


SPLIT = [("2021-07-14", 0.02)]
JULY = (20210701, 20210709, 20210712, 20210713, 20210714, 20210715, 20210716, 20260911, 20261229)


def _based(made, splits=SPLIT, said=lambda s: 4e6, days=JULY, closes=None):
    """What `one_basis` makes of these numbers of shares (millions), each times its day's close, in the same way."""
    closes = {d: 10.0 + i for i, d in enumerate(days)} if closes is None else closes
    caps = (days, [n and n * 1e6 * closes.get(d, 7.0) for d, n in zip(days, made)])
    got = T.one_basis(caps, closes, splits, said)
    assert got is caps or got[0] == days
    return None if got is caps else [v and round(v / closes.get(d, 7.0) / 1e6, 4) for d, v in zip(*got)]


def test_p13_market_values_from_before_a_later_split():
    """New Fortress Energy, one share of fifty: before it the dataset has today's shares at the price of the time."""
    before, after = [.08] * 4, [4.0] * 5
    assert _based(before + after) == [4.0] * 9
    assert _based([.08, .0801, .0799, .0808] + after) == [4.0, 4.005, 3.995, 4.04] + after
    assert _based([4.0] * 9) is None is _based(before + after, []) is _based(before + after, None)
    assert _based([.09] * 4 + after) is None                                                   # a step of its own: it sold shares
    assert _based([.08] * 3 + [.0834] + after) == [4.0] * 3 + [4.17] + after and _based([.08] * 3 + [.0845] + after) is None
    assert T.one_basis(None, {}, SPLIT, None) is None and T.one_basis(((), ()), {}, SPLIT, None) == ((), ())
    assert _based([3.4] * 4 + after, [("2021-07-14", .85)]) is None                            # a spin-off is no split
    assert _based(before + after, [("2021-07-14", 0.0)]) is None is _based(before + after, [("2021-07-14", -.02)])


def test_p13_only_the_days_that_are_off():
    """Blue Ridge in 2021, three shares for two: those since its last report, not the ones before it. West's was right until March 2004."""
    assert _based([4.0, 4.0, 6.0, 6.0] + [4.0] * 5, [("2021-07-14", 1.5)]) == [4.0] * 9
    assert _based([6.0, 4.0, 6.0, 6.0] + [4.0] * 5, [("2021-07-14", 1.5)]) == [4.0] * 9
    grew = {20210701: 2e6, 20210709: 2e6, 20210712: 3e6, 20210713: 4e6}                        # by the number filed for the day
    assert _based([2.0, 4.0, 6.0, 8.0] + [4.0] * 5, [("2021-07-14", 2.0)], lambda s: grew.get(s, 4e6)) == [2.0, 2.0, 3.0, 4.0] + [4.0] * 5
    # where no number was filed, as the next day before it that has one; and none before the first
    some = lambda *gone: lambda s: None if s in gone else 4e6
    assert _based([4.0, 6.0, 6.0, 6.0] + [4.0] * 5, [("2021-07-14", 1.5)], some(20210712, 20210713)) == [4.0] * 9
    assert _based([4.0, 6.0, 6.0, 6.0] + [4.0] * 5, [("2021-07-14", 1.5)], some(20210709)) == [4.0, 6.0, 4.0, 4.0] + [4.0] * 5
    assert _based([.08] * 4 + [4.0] * 5, said=some(20210701)) == [4.0] * 9
    assert _based([.08] * 4 + [4.0] * 5, said=lambda s: None) is None                          # nothing to tell them by
    assert _based([.08] * 4 + [4.0] * 5, said=lambda s: 4e6 if s < 20210714 else None) is None  # nor when no late day has a number


def test_p13_measured_as_the_last_days_have_it():
    """A receipt's filings count the shares at home, ten for each: what the last days make of that number is right."""
    assert _based([.08] * 4 + [4.0] * 5, said=lambda s: 4e7) == [4.0] * 9
    assert _based([4.0, .08, .08, .08] + [4.0] * 5, said=lambda s: 4e7) == [4.0] * 9
    late = lambda s: None if s == 20261229 else 4e7
    assert _based([4.0, .08, .08, .08] + [4.0] * 5, said=late) == [4.0] * 9                    # the last day that has both


def test_p13_two_splits_and_days_without_a_value():
    days = (20200101, 20200301, 20200302, 20210713, 20210714, 20261229)
    two = [("2020-03-02", 0.5), ("2021-07-14", 0.02)]
    assert _based([.04, .04, .08, .08, 4.0, 4.0], two, days=days) == [4.0] * 6
    assert _based([.08, None, None, .08, None, 4.0], days=days) == [4.0, None, None, 4.0, None, 4.0]
    closes = {d: 10.0 for d in days if d != 20210713}                                          # a day the chart has none of: with the one before it
    assert _based([.08, .08, .08, .08, 4.0, 4.0], days=days, closes=closes) == [4.0] * 6
    long = tuple(range(20210101, 20210101 + 12)) + (20210714, 20261229)
    assert _based([.08] * 5 + [None] * 7 + [4.0] * 2, days=long) is None                       # the last value is too long ago
    assert _based([.08] * 8 + [None] * 4 + [4.0] * 2, days=long) == [4.0] * 8 + [None] * 4 + [4.0] * 2


EBAY = [("2001-01-02", 2.0), ("2015-07-20", 2.376), ("2030-01-02", 3.0)]


# ── a split the filings' list lacks ───────────────────────────────

def _said(*counts, how="instant"):
    """(millions, the day they were counted, the day that was known[, how]) of a company, as the store has them."""
    return [_own(n and n * 1e6, end, known, by) for n, end, known, by in ((*c, how)[:4] for c in counts)]


IDAHO = (60.0, "2021-12-31", "2022-03-01"), (4.4, "2022-05-10", "2022-05-13")              # one share of fourteen on 2022-03-14


@pytest.mark.parametrize("counts, split, now, right", [
    (IDAHO, 1 / 14, 13e6, [4.3, 4.4]), (IDAHO[:1], 1 / 14, 4.6e6, [4.3]),                    # by the next number, or where none is by today's
    (IDAHO[:1], 1 / 14, 58e6, None), (IDAHO[:1], 1 / 14, None, None),
    ((IDAHO[0], (61.0, *IDAHO[1][1:])), 1 / 14, 4e6, None),                                  # the store had it, or there was none
    ((IDAHO[0], (4.4, "2022-03-14", "2022-05-13")), 1 / 14, None, [4.3, 4.4]), ((IDAHO[0], (4.4, "2022-03-13", "2022-05-13")), 1 / 14, None, None),        # counted that very day
    ((IDAHO[0], (39.0, *IDAHO[1][1:])), 1 / 14, None, [4.3, 39.0]), ((IDAHO[0], (41.0, *IDAHO[1][1:])), 1 / 14, None, None),        # it sold as many again
    (((10.0, *IDAHO[0][1:]), (31.0, *IDAHO[1][1:])), 4.0, None, [40.0, 31.0]), (((10.0, *IDAHO[0][1:]), (19.0, *IDAHO[1][1:])), 4.0, None, None),
    (((10.0, *IDAHO[0][1:]), (5.0, *IDAHO[1][1:])), 4.0, None, None),                        # bought back: no more shares, and no split
    (((70.0, "2020-12-31", "2021-03-01"), *IDAHO), 1 / 14, None, [5.0, 4.3, 4.4]),            # with all those before
    ((*IDAHO, (20.0, "2022-11-10", "2022-11-12")), 1 / 14, None, [4.3, 4.4, 20.0]),           # and none of what it sold later
    (((60.0, "2021-02-05", "2021-02-20"), IDAHO[1]), 1 / 14, None, None), (((60.0, "2021-02-07", "2021-02-20"), IDAHO[1]), 1 / 14, None, [4.3, 4.4]),        # too long before
    ((IDAHO[0], (59.0, "2022-02-28", "2022-03-20"), IDAHO[1]), 1 / 14, None, [4.3, 4.2, 4.4]),        # counted before that day, known after it: the old shares
    ((IDAHO[0], (4.25, "2022-02-28", "2022-03-20"), IDAHO[1]), 1 / 14, None, [4.3, 4.2, 4.4]),        # ... or the new ones already
    (((60.0, "2021-12-31", "2022-03-20"), IDAHO[1]), 1 / 14, None, None),                     # nothing known that day
    ((IDAHO[0], (0.0, "2022-04-01", "2022-04-02"), IDAHO[1]), 1 / 14, None, [4.3, 0.0, 4.4]), ((IDAHO[0], (None, "2022-04-01", "2022-04-02"), IDAHO[1]), 1 / 14, None, [4.3, None, 4.4]),
    ((IDAHO[0], (60.0, "2022-04-01", "2022-04-02", "fmp"), IDAHO[1]), 1 / 14, None, [4.3, 60.0, 4.4]),        # another vendor's are on a basis of their own
    ((IDAHO[0], (4.4, "2022-05-10", "2022-05-13", "fmp")), 1 / 14, None, None), (((60.0, "2021-12-31", "2022-03-01", "fmp"), IDAHO[1]), 1 / 14, None, None),
    (((100.0, *IDAHO[0][1:]), (76.0, *IDAHO[1][1:])), 0.781, None, None), (((100.0, *IDAHO[0][1:]), (87.0, *IDAHO[1][1:])), 7 / 8, None, None),        # a spin-off; too small to tell
    ((), 1 / 14, 4e6, None), (IDAHO, 0.0, None, None),
])
def test_p14_a_split_only_a_companys_own_numbers_tell_of(counts, split, now, right):
    """IDR stood at $1.8 billion in March 2022 for 0.13."""
    metrics = {"shares_outstanding": _said(*counts), "eps_diluted_ttm": [_own(0.07, "2021-12-31", "2022-03-01", "ttm"), _own(0.5, "2022-03-31", "2022-05-13", "ttm"),
                                                                         _own(None, "2021-09-30", "2021-11-01", "ttm"), _own(0.02, "2020-12-31", "2021-03-01", "fmp")],
               "dividends_per_share_ttm": [_own(0.01, "2021-12-31", "2022-03-01", "ytd_roll")], "equity": [_own(5e7, "2021-12-31", "2022-03-01")]}
    was, declared, filings = _numbers(metrics), [("2022-03-14", split)], [("2015-06-01", 0.5), ("2024-01-02", 0.2)]
    got, lists = T.told_of(metrics, declared, filings, now)
    if right is None:
        assert got is metrics and lists is filings
        return
    assert _numbers(got) == pytest.approx(right, abs=0.06) and lists == [filings[0], declared[0], filings[1]] and len(filings) == 2
    assert [p[1] for p in got["eps_diluted_ttm"]] == [pytest.approx(0.07 / split), 0.5, None, 0.02]              # filed for the old shares until then
    assert got["dividends_per_share_ttm"][0][1] == pytest.approx(0.01 / split) and got["equity"] is metrics["equity"]
    assert [p[0] for p in got["shares_outstanding"]] == [p[0] for p in metrics["shares_outstanding"]] and _numbers(metrics) == was


def test_p14_a_split_the_filings_list_has_is_in_their_numbers():
    metrics = {"shares_outstanding": _said(*IDAHO)}
    told = lambda filings, declared=(("2022-03-14", 1 / 14),): T.told_of(metrics, declared, filings)[0] is not metrics
    assert told(None) and told([]) and told([("2022-03-14", 0.2)]) and told([("2021-07-06", 1 / 14)]) and told([("2022-11-20", 1 / 14)])
    assert not told([("2022-03-14", 1 / 14)]) and not told([("2022-03-31", 1 / 15)]) and not told([("2021-07-07", 1 / 14)]) and not told([("2022-11-19", 1 / 14)])
    assert not told([], None) and not told([], ()) and T.told_of(None, [("2022-03-14", 1 / 14)], None) == (None, None)
    nothing = {"eps_diluted_ttm": metrics["shares_outstanding"]}
    assert T.told_of(nothing, [("2022-03-14", 1 / 14)], None) == (nothing, None)


def test_p14_two_splits_and_what_a_day_is_put_back_by():
    """One of ten and one of five: the numbers of before both, between them and since, and the day's own number from each."""
    held = {"shares_outstanding": _said((100.0, "2021-12-31", "2022-02-01"), (11.0, "2022-12-31", "2023-02-01"), (2.4, "2023-06-30", "2023-08-01"))}
    since = [("2023-05-01", 0.2), ("2022-03-14", 0.1)]
    got, lists = T.told_of(held, since, None)
    assert _numbers(got) == [2.0, 2.2, 2.4] and lists == sorted(since)
    for day, n in ((20220301, 100e6), (20220401, 10e6), (20230301, 11e6), (20230502, 2.2e6), (20230901, 2.4e6)):
        assert T.filed(got, day, lists)["shares_outstanding"] == pytest.approx(n), day
    assert _numbers(T.told_of(held, since[:1], [since[1]])[0]) == [20.0, 2.2, 2.4]                # the other is in them
    # twice the same within half a year: two all the same
    twice = {"shares_outstanding": _said((100.0, "2021-12-31", "2022-02-01"), (1.1, "2022-12-31", "2023-02-01"))}
    assert _numbers(T.told_of(twice, [("2022-03-14", 0.1), ("2022-09-12", 0.1)], None)[0]) == [1.0, 1.1]
    # between two numbers that tell of one alone: the earlier one, in whatever order they are listed
    once = {"shares_outstanding": _said((100.0, "2021-12-31", "2022-02-01"), (10.4, "2022-12-31", "2023-02-01"))}
    for listed in ([("2022-09-12", 0.05), ("2022-03-14", 0.1)], [("2022-03-14", 0.1), ("2022-09-12", 0.05)]):
        got, lists = T.told_of(once, listed, None)
        assert _numbers(got) == [10.0, 10.4] and lists == [("2022-03-14", 0.1)]


def test_p11_a_companys_own_number_just_after_a_split_the_filings_list_lacks():
    """Maase's of August 2025: one share of sixty of 373 million and what it had sold since, before it sold 426 million more. The numbers
    around it are of one size only as they stand, the one before it on the old shares."""
    held = {"shares_outstanding": _held(370, (373, "instant"), (15.9, "instant"), (442, "instant"))}
    split, slip = [("2005-08-15", 1 / 60)], [370.0, 373.0, 442.0]
    assert T.cleaned(held, split, []) is held is T.cleaned(held, split) and T.cleaned(held, split, [("2005-08-15", 0.2)]) is held
    assert T.cleaned(held, [("2005-09-30", 1 / 60)], []) is held is T.cleaned(held, [("2005-07-01", 1 / 60)], [])       # that very day; the day after the one before
    # the list has it, so the store put them on the new shares; or it was before both, or after it
    for declared, filings in ((split, split), ([], split), (None, None), ([("2005-06-30", 1 / 60)], []), ([("2005-10-01", 1 / 60)], []), ([("2005-08-15", 1.1)], [])):
        assert _numbers(T.cleaned(held, declared, filings)) == slip, (declared, filings)
    theirs = {"shares_outstanding": _held(370, (373, "instant"), 15.9, (442, "instant"))}          # another vendor's
    assert _numbers(T.cleaned(theirs, split, [])) == slip


def test_p12_a_spin_off_of_the_quarter():
    for session, r in ((20150717, None), (20150720, 2.376), (20150817, 2.376), (20151126, 2.376), (20151127, None)):
        assert T.just_spun(EBAY, session) == r, session                 # 130 days, and no split
    assert T.just_spun(None, 20150817) is None is T.just_spun([], 20150817) is T.just_spun([("2015-07-20", 1.03)], 20150817)
    assert T.just_spun([("2015-07-20", 1.03), ("2015-08-03", 1.17)], 20150817) == pytest.approx(1.03 * 1.17) and T.just_spun([("2015-07-20", 2.0)], 20150817) is None


def _own(value, end, filed_on, how="instant"):
    return [datetime.datetime.fromisoformat(filed_on).timestamp(), value, end, how]


def test_p12_a_number_from_before_a_spin_off():
    """eBay on August 17, 2015: 1,217 million shares, held as 2,891 since PayPal left: the store counts every split of the filings
    since the day of the number, and puts what is earned on a share by those since the day it was filed."""
    shares = _own(1217e6 * 2.376, "2015-06-30", "2015-07-16T20:15:00+00:00")
    early, late = (_own(value, "2015-06-30", at, "ytd_roll") for value, at in ((2.31 / 2.376, "2015-07-16T20:15:00+00:00"), (2.31, "2015-07-21T03:59:00+00:00")))
    told = lambda session, eps=early, filings=EBAY[:2], count=shares: T.filed({"shares_outstanding": [count], "eps_diluted_ttm": [eps]}, session, filings)
    assert told(20150817) == {"shares_outstanding": pytest.approx(1217e6), "eps_ttm": pytest.approx(2.31)}
    assert told(20150717) == {"shares_outstanding": pytest.approx(1217e6), "eps_ttm": pytest.approx(2.31)}      # the day before it
    # a minute to midnight of the 20th in New York (and 3:59 of the 21st in Greenwich): on the day itself it is on the new share
    assert told(20150817, late)["eps_ttm"] == pytest.approx(2.31)
    assert told(20150817, _own(2.31, "2015-06-30", "2015-07-20T04:30:00+00:00"))["eps_ttm"] == pytest.approx(2.31 * 2.376)      # still the 19th
    assert told(20150817, count=_own(1217e6 * 2.376, "2015-06-30", "2015-07-22T20:15:00+00:00"))["shares_outstanding"] == pytest.approx(1217e6)      # filed after it
    after = _own(1190e6, "2015-07-20", "2015-08-10T20:15:00+00:00")
    assert told(20150817, count=after)["shares_outstanding"] == pytest.approx(1190e6)                   # counted on the day it left
    assert told(20150817, filings=[("2015-07-20", 2.0)])["shares_outstanding"] == pytest.approx(1217e6 * 2.376)      # a split is counted rightly
    assert told(20150817, filings=EBAY)["shares_outstanding"] == pytest.approx(1217e6 / 3)              # and those after the day as ever
    # another vendor's number is not of that store
    assert T.filed({"shares_outstanding": [_own(1217e6, "2015-06-30", "2015-07-16T20:15:00+00:00", "fmp")]}, 20150817, EBAY[:2]) == {}


@pytest.mark.parametrize("size, worth", [(2.376, 1.0), (2.376 * 1.09, 1.09), (2.376 / 1.09, 1 / 1.09), (2.376 * 1.11, 2.376 * 1.11), (1.0, 1.0), (0.9, 0.9), (4.0, 4.0)])
def test_p12_a_size_that_rests_on_that_number(size, worth):
    """The dataset multiplies a company's price by the same number: eBay at $77 billion for $32 billion."""
    n = 1217e6
    row = {**ROW, "price": 26.6, "shares_outstanding": n * 2.376, "market_cap": 26.6 * n * size}
    T.put_right(row, None, (1.0, True), {"shares_outstanding": n}, None, 2.376)
    assert row["shares_outstanding"] == pytest.approx(n) and row["market_cap"] == pytest.approx(26.6 * n * worth)
    assert row["ps"] == pytest.approx(1.2 * worth / size) and row["fcf_yield"] == pytest.approx(15.0 * size / worth) and row["eps_ttm"] == 3.24


def test_p12_a_size_that_is_price_times_number_goes_with_the_number_alone():
    n = 1217e6
    row = {**ROW, "price": 26.6, "shares_outstanding": n * 2.376, "market_cap": 26.6 * n * 2.376}
    T.put_right(row, None, (1.0, True), {"shares_outstanding": n}, None, 2.376)
    assert row["market_cap"] == pytest.approx(26.6 * n) and row["pb"] == pytest.approx(2.0 / 2.376)
    small = {**ROW, "price": 26.6, "shares_outstanding": n * 1.06, "market_cap": 26.6 * n * 1.06}        # and not twice by a small one
    T.put_right(small, None, (1.0, True), {"shares_outstanding": n}, None, 1.06)
    assert small["market_cap"] == pytest.approx(26.6 * n)
    for late, close in ((None, None), (1.3, None)):
        held = {**ROW, "price": 26.6, "shares_outstanding": n, "market_cap": 26.6 * n * 2.376}
        T.put_right(held, close, (1.0, True), {"shares_outstanding": n}, None, late)
        assert held["market_cap"] == 26.6 * n * 2.376, "nothing left it, or something else did"
    paid = {**ROW, "price": 13.3, "shares_outstanding": n, "market_cap": 26.6 * n * 2.376}               # and by the price paid
    T.put_right(paid, 26.6, (1.0, True), {"shares_outstanding": n}, None, 2.376)
    assert paid["price"] == 26.6 and paid["market_cap"] == pytest.approx(26.6 * n)


FUEL, GENESIS = [("2015-12-04", 1 / 12), ("2019-05-09", 1 / 12)], [("2011-04-12", 10.0)]


@pytest.mark.parametrize("last, first, declared, filings, k, by", [
    (0.9, 0.0305, FUEL, [*FUEL, ("2024-11-11", 1 / 30)], 1 / 30, 1 / 144),           # FuelCell Energy: its last merger is not in them
    (39.45, 43.93, GENESIS, None, 0.047, 1.0),                                      # Genesis Energy: no such split; they never held it
    (92.0, 91.8, [], [("2011-10-31", 0.5)], 3.016, 0.5),                            # ITT: the declared list lacks one
    (92.0, 91.8, [("2010-07-01", 3.0)], [("2010-07-01", 3.0), ("2011-10-31", 0.5)], 3.016, 1.5),      # and one while they were the other's
    (92.0, 91.8, [("2010-01-05", 3.0)], [("2011-10-31", 0.5)], 3.016, 0.5),         # one from before that day is in them
    (7818.2, 5909.0, [], [], 1.324, 1.324),                                         # AT&T: a spin-off neither list has
    (7818.2, 5909.0, [("2010-07-01", 2.0)], [("2010-07-01", 2.0)], 1.324, 2.648),
    (7818.2, 5909.0, [], [], 1.0, None), (7818.2, 5909.0, [], [], 1.36, None),      # it has bought back a quarter; it is not of that
    (7818.2, 5909.0, [], [("2012-01-03", 1.324)], 1.324, None),                     # one of the lists has it: then the step is to be none
    (186.6, 166.8, [], [], 1.1116, None),                                           # Vishay: it bought back as much
    (55.3, 109.4, [], [], 0.5, None),                                               # Cedar Fair: another company's, that took its name
    (12.5, 91.8, [], [("2011-10-31", 0.5)], 3.016, None),                           # neither: it sold many more in the quarter
    (92.0, 80.0, [], [("2011-10-31", 1.25)], 1.0, None), (92.0, 85.0, [], [("2011-10-31", 1.25)], 1.0, 1.25),      # half way there; nearer
    (92.0, 115.0, [], [("2011-10-31", 1.25)], 1.0, 1.0),
    (183.0, 91.8, [], [("2011-10-31", 1 / 30)], 1.0, None),                         # nor this, however far apart the two are
    (92.0, 91.8, None, [("2011-10-31", 0.5)], 3.016, None),                         # a receipt
    (92.0, None, [], [("2011-10-31", 0.5)], 3.016, None),                           # it has filed none itself
])
def test_p9_whose_splits_another_vendors_numbers_hold(last, first, declared, filings, k, by):
    """The step where the company's own numbers begin, which hold the filings' splits, tells it."""
    counts = [*_quarters(100.0, last), *(_quarters(1e-6, 1e-6, first, 1e-6, how="instant")[2:] if first else [])]
    metrics = {"shares_outstanding": counts, "eps_diluted_ttm": _quarters(12.83e-6, 12.83e-6)}
    got = T.filed(metrics, 20100615, filings, declared, k)
    assert got == ({} if by is None else {"shares_outstanding": pytest.approx(1e8 / by), "eps_ttm": pytest.approx(12.83 * by)})
    if by is not None:                                                                              # a day its own number is in force
        own = T.filed(metrics, 20101215, filings, declared, k)
        assert own["shares_outstanding"] == pytest.approx(first * 1e6 / math.prod(r for d, r in filings or () if d > "2010-12-15"))


def test_p8_a_quarter_long_before_it_tells_nothing():
    far = [q for q in _quarters(691.0, 690.0, 689.0, 691.0) if q[2] in ("2010-03-31", "2010-12-31")]
    assert T.filed({"shares_outstanding": far}, 20100615, [("2010-11-04", 1.319)]) == {}


def test_p8_ibm_in_june_2012():
    held = {**ROW, "price": 190.34, "shares_outstanding": 1212.4e6, "market_cap": 102.2e9, "eps_ttm": 12.83, "pe_ttm": 190.34 / 12.83}
    row = _twice(held, 199.10, (1.046, False), {"shares_outstanding": 1212.4e6 / 1.046, "eps_ttm": 12.83 * 1.046})
    assert row["shares_outstanding"] == pytest.approx(1159.1e6, rel=1e-4) and row["market_cap"] == pytest.approx(199.10 * 1159.1e6, rel=1e-4)
    assert row["eps_ttm"] == pytest.approx(13.42, abs=0.005) and row["pe_ttm"] == pytest.approx(199.10 / 13.42, rel=1e-3)


# ── a price store that is off the chart ─────────────────────────

SIZES = {"market_cap": 1.0, "ps": 2.0, "pb": 3.0, "p_fcf": 4.0, "p_ocf": 5.0, "fcf_yield": 6.0}


def _off(paid, size, count, store, sure=False, worth=None, stands=False, receipt=False, close=None, lists=(1.0, True), ours=(), near=None):
    """The size, in billions, of a row at the chart's price, `paid`, where the price store has `store` (all on the shares of the day)."""
    row = {**SIZES, "price": paid, "market_cap": size * 1e9, "shares_outstanding": count and count * 1e6, "eps_ttm": 1.5}
    was = dict(row)
    T.put_right(row, close, lists, dict(ours), (store, sure, worth and worth * 1e9, stands, receipt), near=near)
    k = row["market_cap"] / was["market_cap"]
    assert (row["ps"], row["pb"], row["p_fcf"], row["p_ocf"], row["fcf_yield"]) == pytest.approx((2.0 * k, 3.0 * k, 4.0 * k, 5.0 * k, 6.0 / k)) and row["eps_ttm"] == 1.5
    return row["market_cap"] / 1e9


def test_p9_where_the_store_is_off_the_chart():
    assert T.strayed(113.5893, 70.698) == 113.5893 and T.strayed(24.8, 39.5) == 24.8                # Unilever, Barrick
    assert T.strayed(196.54, 196.54) is None is T.strayed(100.0, 101.5) and T.strayed(None, 5.0) is None is T.strayed(0.0, 5.0)


def test_p9_a_companys_own_number_is_right():
    assert _off(20.1, 5.8, 61.69, 94.19, sure=True, worth=3.96) == pytest.approx(20.1 * 0.06169)        # Coherent in 2016, held at 5.8
    assert _off(20.1, 1.5, 61.69, 94.19, sure=True, worth=1.2) == pytest.approx(20.1 * 0.06169)         # near it, and still that
    assert _off(20.1, 5.8, 61.69, 94.19, sure=True) == pytest.approx(20.1 * 0.06169)                    # nothing known of today
    # Spectrum Brands in June 2018: the number of the company it merged into, before the merging of its shares
    spb = dict(close=78.5, lists=(0.16125, False), ours={"shares_outstanding": 203.1e6})
    assert _off(77.6543, 15.94, 32.75, 486.82, sure=True, worth=1.79, **spb) == pytest.approx(77.6543 * 0.03275)
    assert _off(77.6543, 9.0, 32.75, 486.82, sure=True, worth=5.5, **spb) == pytest.approx(78.5 * 0.2031, rel=1e-3)      # under three times it
    assert _off(77.6543, 15.94, 32.75, 486.82, sure=True, worth=8.0, **spb) == pytest.approx(78.5 * 0.2031, rel=1e-3)


def test_p9_another_vendors_number_is_the_measure():
    assert _off(20.25, 58.7, 838.6, 1.66, worth=12.0) == pytest.approx(20.25 * 0.8386)                  # Gen Digital in 2008
    assert _off(60.03, 17.72, 330.7, 53.08) == pytest.approx(17.72 * 60.03 / 53.08)                    # Chubb: worked out with the store's close
    assert _off(60.03, 19.0, 330.7, 53.08) == 19.0                                                     # nearer as it is
    assert _off(10.0, 9.0, 1000.0, 80.0, close=20.0) == pytest.approx(18.0)                            # ... or with the price, twice the chart's
    assert _off(60.03, 20.0 / 1.4, 330.7, 60.03 * 0.7, worth=20.0) == pytest.approx(20.0 / 1.4 / 0.7)
    # ArcelorMittal in 2008: a split of 14 for 1 that never was, in the declared list; the chart's price with the number as held is today's
    mt = dict(paid=976.0, size=8.6, count=122.8, store=853.0, close=96.6)
    assert _off(**mt, worth=157.0, lists=(0.0238, True)) == pytest.approx(976.0 * 0.1228)
    assert _off(**mt, lists=(0.0238, True)) == pytest.approx(96.6 * 0.1228, rel=0.4)                   # nothing known of today: the price paid


@pytest.mark.parametrize("sure", [True, False])
def test_p9_a_chart_that_carries_an_exchange_says_nothing_of_the_old_company(sure):
    """Tidewater in June 2012: 51 million shares at $45.99. After its bankruptcy one new share stood for 32 old ones, on the chart too."""
    assert _off(1482.0, 2.36, 51.3, 45.99, sure=sure, worth=73.7, close=45.99) == pytest.approx(2.36, rel=1e-3)
    assert _off(1482.0, 0.2, 51.3, 45.99, sure=sure, worth=73.7, close=45.99) == pytest.approx(45.99 * 0.0513, rel=1e-3)


def test_p9_a_receipts_filing_counts_the_shares_at_home():
    ul = dict(paid=62.84, size=254.9, store=100.97, sure=True, receipt=True)
    assert _off(count=2525.0, worth=152.2, **ul) == pytest.approx(254.9 * 62.84 / 100.97) == _off(count=None, worth=152.2, **ul)
    assert _off(count=2525.0, worth=85.0, stands=True, **ul) == pytest.approx(254.9 * 62.84 / 100.97)               # years ago: 1.9 times today's
    assert _off(count=2525.0, worth=75.0, stands=True, **ul) == pytest.approx(75.0)                                 # and twice that is another's
    assert _off(62.84, 20.0, 9000.0, 100.97, receipt=True, worth=152.2, stands=True) == pytest.approx(152.2)        # BHP at a fifth
    assert _off(62.84, 20.0, 9000.0, 100.97, receipt=True, worth=152.2) == 20.0                                     # may not stand in: as it is
    assert _off(26.7, 1.03, 505.8, 6.1, receipt=True, worth=42.66, stands=True) == pytest.approx(26.7 * 0.5058)     # Telefonica Brasil: fewer
    assert _off(26.7, 1.03, 300.0, 6.1, receipt=True, worth=42.66, stands=True) == pytest.approx(42.66)             # too few
    assert _off(26.7, 1.03, 505.8, 6.1, receipt=True) == 1.03                                                       # nothing to go by


def test_p9_a_company_without_a_filed_number():
    assert _off(24.0, 0.26, None, 26.4, worth=2.08) == 0.26 and _off(24.0, 9.0, None, 48.0) == 9.0      # Berkshire Hills in 2008 was right
    assert _off(24.0, 9.0, None, 48.0, worth=5.0) == pytest.approx(4.5) and _off(24.0, 0.26, None, 26.4, worth=20.8, stands=True) == pytest.approx(20.8)
    # Thomson Reuters in September 2018: right at 32.3, the store at twice its price, and a third of its shares bought back since
    tri = dict(paid=45.51, size=32.28, count=None, store=96.78, worth=19.7)
    assert _off(**tri) == pytest.approx(32.28 * 45.51 / 96.78) and _off(**tri, near=709e6) == _off(**{**tri, "worth": None}, near=709e6) == 32.28
    assert _off(96.78, 64.0, None, 96.78 * 2.127, worth=19.7, close=45.51, near=709e6) == pytest.approx(64.0 * 45.51 / 96.78)      # by the price paid
    ul = dict(paid=62.84, size=254.9, count=None, store=100.97, worth=152.2, sure=True, receipt=True)
    assert _off(**ul, near=4e9) == _off(**ul) == pytest.approx(254.9 * 62.84 / 100.97)                  # a receipt's filings count the shares at home


def test_p9_a_size_that_is_that_numbers_moves_only_with_the_price():
    for receipt in (False, True):
        row = {**SIZES, "price": 20.0, "market_cap": 2e10, "shares_outstanding": 1e9}
        T.put_right(row, None, (1.0, True), {}, (90.0, True, 9e10, True, receipt))
        assert row == {**SIZES, "price": 20.0, "market_cap": 2e10, "shares_outstanding": 1e9}
    none = {"price": 20.0, "shares_outstanding": 1e9}
    T.put_right(none, None, (1.0, True), {}, (90.0, True, 5e10, True, False))
    assert none == {"price": 20.0, "shares_outstanding": 1e9}


def test_p9_whose_number_it_is():
    own, other = _point(2e9, "instant"), _point(1e9, "fmp", 150)
    assert T.by_itself({"shares_outstanding": [other, own]}, S1) and not T.by_itself({"shares_outstanding": [_point(2e9, "instant", 150), _point(1e9, "fmp")]}, S1)
    assert not T.by_itself({"shares_outstanding": [other, _point(2e9, "instant", -30)]}, S1)            # filed after that day
    assert not T.by_itself(None, S1) and not T.by_itself({}, S1)


def test_p9_when_todays_number_of_shares_stands_in():
    from api.services.screener import asof_money
    facts = {"count": 2e9, "size": 1e10, "security_type": "ADR"}
    assert B._by_todays_count(20100615, facts, 20.0) == (4e10, True, True)                                       # a large company: any day
    assert B._by_todays_count(20100615, {**facts, "size": 9.9e9, "security_type": "Stock"}, 20.0) == (4e10, False, False)       # another: lately
    assert B._by_todays_count(asof_money.RECENT, {**facts, "size": None}, 20.0) == (4e10, True, True)
    assert B._by_todays_count(20100615, {**facts, "count": None}, 20.0) == (None, False, True) and B._by_todays_count(20100615, facts, None)[0] is None


def test_p9_a_rebuilt_day_looks_at_the_price_store(market, monkeypatch):  # noqa: F811
    """OLDA (stored), NEWC (new) and LATE, a receipt, at 1.6 times the chart's in the store, and their market values with it; OLDB has as odd
    a value, and a store that is right. The number of today is the filed one. OLDA and LATE have made two shares of one since."""
    night = {t: {"price": 10.0, "market_cap": 1e10, "security_type": "ADR" if t == "LATE" else "Stock"} for t in ("OLDA", "OLDB", "NEWC", "LATE")}
    h.publish(NIGHT, {**night, "FUND": {"price": 1.0, "security_type": "ETF"}}, "nightly")
    monkeypatch.setattr(B, "_w_fund_metrics", lambda t, by=None: {x: {"shares_outstanding": [_point(1e9, "instant" if x == "NEWC" else "fmp")]} for x in t})
    who, real = [], B._w_chunk

    def chunk(tickers, *a, **k):
        who[:] = tickers
        return real(tickers, *a, **k)
    monkeypatch.setattr(B, "_w_chunk", chunk)
    monkeypatch.setattr(B, "NAMES_AT_ONCE", 1)
    monkeypatch.setattr(B, "fund_columns", lambda metrics, price, s, mcap=None: {
        "market_cap": price * 1e9 * {"OLDA": 1.68, "NEWC": 1.9, "LATE": 3.6, "OLDB": 1.68}.get(who[0], 1.0), "shares_outstanding": 1e9})
    market.prices.execute("UPDATE ohlcv SET c = c * 1.6 WHERE ticker IN ('OLDA', 'NEWC', 'LATE')")
    halved = {t: [("2030-01-02", 2.0)] for t in ("OLDA", "LATE")}
    monkeypatch.setattr(B, "_split_lists", lambda names: {t: halved.get(t, []) for t in names})
    market.filings_list.update(halved)
    market.paid.update(OLDA=2.0, LATE=2.0)
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: [rows[t].update(market_cap=rows[t]["price"] * n) for t, n in (("OLDA", 0.84e9), ("OLDB", 1.68e9))])
    market.run()
    for s in (S1, S2, S3):
        rows = B.rows_of(market.day(s))
        by = {t: rows[t]["market_cap"] / rows[t]["price"] / 1e9 for t in ("OLDA", "NEWC", "LATE", "OLDB")}
        assert by == {"OLDA": pytest.approx(1.05 / 2), "NEWC": pytest.approx(1.0), "LATE": pytest.approx(1.0 / 2), "OLDB": pytest.approx(1.68)}, s


def test_p9_a_count_as_it_was_stored_is_held_against_the_filed_one(market, monkeypatch):  # noqa: F811
    """OLDB's row was stored with twice the shares filed and three times the size. Its price is right and the lists say the same: only the
    price store, which has another close, tells that the row has to be looked at."""
    h.publish(NIGHT, {"OLDB": {"price": 10.0, "market_cap": 1e10, "security_type": "Stock"}, "FUND": {"price": 1.0, "security_type": "ETF"}}, "nightly")
    monkeypatch.setattr(B, "_w_fund_metrics", lambda t, by=None: {x: {"shares_outstanding": [_point(1e9, "instant")]} for x in t})
    market.prices.execute("UPDATE ohlcv SET c = c * 1.6 WHERE ticker = 'OLDB'")
    market.as_it_was(monkeypatch)
    for s in (S1, S2, S3):
        market.change(s, lambda rows: rows["OLDB"].update(shares_outstanding=2e9, market_cap=rows["OLDB"]["price"] * 3e9))
    market.run()
    for s in (S1, S2, S3):
        row = B.rows_of(market.day(s))["OLDB"]
        assert (row["shares_outstanding"], row["market_cap"]) == pytest.approx((1e9, row["price"] * 1e9)), s


def test_the_columns_a_split_moves_are_all_there():
    """`put_right` against the list the levels are put on the shares of the day by (asof_backfill.as_traded)."""
    from api.services.screener import asof_money
    assert set(T.LEVELS) | set(asof_money.PER_SHARE) == set(B.PRICE_LEVEL_COLUMNS) and set(T.VOLUMES) | {T.COUNT} == set(B.SHARE_COUNT_COLUMNS)

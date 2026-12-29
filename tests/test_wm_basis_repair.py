"""Old W / M rows on the app's basis, and repair-held rows at the grain (wm_basis_repair, 2026-12-19). A real bars.db.

The shapes are production's (read 2026-12-19): LGND / CASS / BAM worker W rows at ONE ratio to their own daily (a factor
the daily does not carry), POST / XLF dailies that are not the vendor's (never written), ALLY's W 37.560326 held by a
wm_rewrite (its undo must still find what it wrote)."""
import inspect
import json
import time
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_corrections as bc, bars_fetch as bf, bars_rebuild as rb, bars_regrain as rg
from api.services import bars_sqlite as bs, bars_vendor_check as vc
from api.services import bars_live_store as bls, ffseed, wm_basis_repair as wb
from tests.test_history_rev_corrections import store  # noqa: F401 -- fixture

ET = ZoneInfo("America/New_York")
MUST_STOP = vc._must_stop          # the real gate (the fixture opens it for every other test)
HOLIDAYS = {date(2025, 4, 18), date(2025, 5, 26)}
DAYS = [d for d in (date(2025, 4, 1) + timedelta(n) for n in range(64)) if d.weekday() < 5 and d not in HOLIDAYS]
DAY = (10.0, 11.0, 9.0, 10.5, 100)
WK = 20250509                      # a complete week: 05-05..05-09
WK2 = 20250516
APR = 20250401                     # a complete month


def ymd(d):
    return int(d.strftime("%Y%m%d"))


def put(sym, tf, rows):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.executemany("INSERT OR REPLACE INTO ohlcv(ticker,tf,ts,o,h,l,c,v) VALUES(?,?,?,?,?,?,?,?)",
                      [(sym, tf, t, *r) for t, r in rows])
        bs.bump_series_revs(c, [(sym, tf)], history={(sym, tf): rows[0][0]}, changed_from={(sym, tf): rows[0][0]})
        c.commit()


def held(sym, tf):
    return {int(r[0]): tuple(r[1:6]) for r in bs._conn().execute(
        "SELECT ts, o, h, l, c, v FROM ohlcv WHERE ticker=? AND tf=? ORDER BY ts", (sym, tf))}


def seed(sym, k=0.5, days=DAYS, tf="W"):
    """A daily on the vendor's basis; its W / M rows its own resample, but the one(s) at WK (or APR) at ratio k."""
    put(sym, "D", [(ymd(d), DAY) for d in days])
    rs = wb.resample({ymd(d): DAY for d in days}, tf)
    bad = {WK, WK2} if tf == "W" else {APR}
    put(sym, tf, [(key, (r[0] * k, r[1] * k, r[2] * k, r[3] * k, int(r[4] / k)) if key in bad else r)
                  for key, r in sorted(rs.items())])
    return rs


def vendor_of(rows=None, calls=None):
    """A vendor that answers the daily's own resample (its adjusted aggregates), or `rows`."""
    def v(sym, tf, lo, hi):
        if calls is not None:
            calls.append((sym, tf, lo, hi))
        if rows is not None:
            return rows
        return {k: r[:4] for k, r in wb.resample(held(sym, "D"), tf).items()}
    return v


class Reviewed(dict):
    """A list file in which every ticker is reviewed on the daily it has, over its newest period only (never a candidate):
    the vendor decides every other period, as for a ticker whose wrong rows all lie in the vendor's years."""
    def get(self, sym, default=None):
        rs = {tf: wb.resample(_current(wb._own_daily(sym)), tf) for tf in wb.TFS}
        return {tf: [max(r), max(r), [[max(r), wb.mark(sym, max(r), r[max(r)][3])]]] for tf, r in rs.items() if r}


def _current(daily):
    days = sorted(daily)
    cut = wb.listing_break.start_index(days, [daily[d][3] for d in days])
    return {d: daily[d] for d in days[cut or 0:]}


def reviewed(*first):
    return {"first": list(first), "hold": {}, "flip": [], "tickers": Reviewed()}


@pytest.fixture
def wbs(store, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(store))
    monkeypatch.setattr(vc, "REST", 0.0)
    monkeypatch.setattr(vc, "_must_stop", lambda now: False)
    monkeypatch.setattr(rg, "_split_pending", lambda: set())
    monkeypatch.setattr(wb, "second_source", reviewed)
    monkeypatch.setenv("BARS_CORRECTIONS_SERVE", "1")            # (as in production; the root conftest.py turns both off)
    monkeypatch.setenv("BARS_REBUILD_SERVE", "1")
    monkeypatch.setitem(bc._state, "loaded", True)               # (the ledger and the rebuilt history: read, nothing in them)
    monkeypatch.setitem(rb._state, "loaded", True)
    return store


def run(job="basis", vendor=None, symbols=None):
    return wb.run(20261219, job=job, tier="worker", symbols=symbols, vendor=vendor or vendor_of(),
                  clock=lambda: datetime(2026, 12, 19, 22, 0))


# ---- the basis ------------------------------------------------------------------------------------------------------

def test_a_w_row_at_one_ratio_to_its_vendor_proven_daily_is_taken_back(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    rs = seed("LGND", k=1 / 1.6)
    before = bs.series_meta("LGND", "W")["history_rev"]
    out = run()
    assert held("LGND", "W")[WK] == (10.0, 11.0, 9.0, 10.5, 500) == rs[WK]
    assert held("LGND", "W")[WK2] == rs[WK2]
    assert out["tonight"]["written"] == 2
    assert bs.series_meta("LGND", "W")["history_rev"] != before
    log = bs._conn().execute("SELECT kind, o, o2 FROM wm_basis_undo WHERE ticker='LGND' AND ts=?", (WK,)).fetchone()
    assert log == ("basis", pytest.approx(10.0 / 1.6), 10.0)


def test_the_volume_is_taken_back_by_the_same_factor(wbs):
    seed("BAMX", k=1 / 1.5)
    plan, _ = wb.plan_basis("BAMX", vendor_of())
    assert dict((k, n) for k, _o, n in plan["W"])[WK] == (10.0, 11.0, 9.0, 10.5, 500)


def test_a_month_on_another_basis_is_taken_back(wbs):
    rs = seed("ACMR", k=3.0, tf="M")
    plan, _ = wb.plan_basis("ACMR", vendor_of())
    assert [(k, n) for k, _o, n in plan["M"]] == [(APR, rs[APR])]


def test_a_daily_that_is_not_the_vendors_is_never_spread(wbs):
    """POST / XLF: the vendor's period sits elsewhere than the store's daily: the daily is the wrong one, not the row."""
    seed("POST", k=1 / 1.53)
    other = {k: tuple(x * 1.53 for x in r[:4]) for k, r in wb.resample(held("POST", "D"), "W").items()}
    plan, counts = wb.plan_basis("POST", vendor_of(other))
    assert plan == {} and counts["daily-off"] == 2


def test_a_period_the_vendor_has_no_row_of_is_left(wbs):
    seed("CRVO")
    plan, counts = wb.plan_basis("CRVO", vendor_of({}))
    assert plan == {} and counts["no-vendor"] == 2


def test_no_vendor_answer_leaves_the_ticker(wbs):
    seed("ITUB")
    plan, counts = wb.plan_basis("ITUB", lambda *a: None)
    assert plan == {} and counts["vendor-unread"] == 2


def test_a_reused_symbols_earlier_listing_is_never_proved_or_written(wbs):
    """BBBY: Bed Bath & Beyond's rows (to 2023) under the ticker Beyond Inc took in 2025, its stored W at 1/1.1 to that
    earlier company's daily, the vendor's rows under the name agreeing with it. Only the CURRENT listing is read."""
    old = [d for d in DAYS if d < date(2025, 5, 12)]            # the earlier listing: weeks to WK2's Monday
    new = [d for d in (date(2025, 11, 3) + timedelta(n) for n in range(40)) if d.weekday() < 5
           and d not in (date(2025, 11, 27), date(2025, 12, 25))]
    put("BBBX", "D", [(ymd(d), (0.4, 0.44, 0.36, 0.42, 100)) for d in old] + [(ymd(d), DAY) for d in new])
    rs = wb.resample(held("BBBX", "D"), "W")
    bad = {WK, ymd(date(2025, 11, 14))}
    put("BBBX", "W", [(key, (*(x / 1.1 for x in r[:4]), int(r[4] * 1.1)) if key in bad else r)
                      for key, r in sorted(rs.items())])
    plan, counts = wb.plan_basis("BBBX", vendor_of())
    assert [k for k, _o, _n in plan["W"]] == [ymd(date(2025, 11, 14))]        # (control) the current listing's row
    assert counts["earlier-listing"] >= 1 and WK not in [k for k, _o, _n in plan["W"]]


def test_a_print_is_made_from_the_daily_where_the_vendor_proves_the_daily(wbs):
    """Four prices NOT at one ratio (three at 0.5, the high at 0.9): a wrong row of another kind, the same rule."""
    rs = seed("WICK", k=1.0)
    put("WICK", "W", [(WK, (5.0, 9.9, 4.5, 5.25, 1000))])
    assert wb.one_ratio((5.0, 9.9, 4.5, 5.25), (10.0, 11.0, 9.0, 10.5)) is None
    assert wb.one_ratio((5.0, 5.5, 4.5, 5.25), (10.0, 11.0, 9.0, 10.5)) == pytest.approx(0.5)     # (control)
    plan, counts = wb.plan_basis("WICK", vendor_of())
    assert [(k, n) for k, _o, n in plan["W"]] == [(WK, rs[WK])] and "scale" not in counts


def test_a_print_only_the_row_and_the_vendor_have_is_the_dailys_fault(wbs):
    """The daily lacks a high the vendor has (a session stuck at its partial bar): the row is the better one."""
    rs = seed("PART", k=1.0)
    row = (10.0, 14.0, 9.0, 10.5, 900)
    put("PART", "W", [(WK, row)])
    theirs = {**{k: r[:4] for k, r in rs.items()}, WK: row[:4]}
    plan, counts = wb.plan_basis("PART", vendor_of(theirs))
    assert plan == {} and counts["daily-off"] == 1


def test_a_vendor_near_both_the_row_and_the_daily_decides_nothing(wbs):
    rs = seed("MID", k=1.0)
    put("MID", "W", [(WK, (10.0, 11.16, 9.0, 10.5, 500))])         # 1.45% over the daily's high
    theirs = {**{k: r[:4] for k, r in rs.items()}, WK: (10.0, 11.08, 9.0, 10.5)}
    plan, counts = wb.plan_basis("MID", vendor_of(theirs))
    assert plan == {} and counts["vendor-between"] == 1


# ---- where the vendor has no row: the second source's list ----------------------------------------------------------

def listing(sym, rs, lo=WK, hi=WK2, close=None, hold=None, flip=()):
    return {"first": [], "hold": hold or {}, "flip": list(flip), "tickers": {sym: {
        "W": [lo, hi, [[WK, wb.mark(sym, WK, rs[WK][3] if close is None else close)], [WK2, wb.mark(sym, WK2, rs[WK2][3])]]]}}}


def test_a_listed_ticker_is_made_from_its_daily_where_the_vendor_has_no_row(wbs):
    rs = seed("OLDW")
    plan, counts = wb.plan_basis("OLDW", vendor_of({}), lists=listing("OLDW", rs))
    assert [(k, n) for k, _o, n in plan["W"]] == [(WK, rs[WK]), (WK2, rs[WK2])] and counts["listed"] == 2


def test_a_listed_ticker_is_left_while_the_vendor_gives_no_answer(wbs):
    """No answer is not "the vendor has no row": the list speaks only where the vendor was read and is silent."""
    rs = seed("MUTE")
    plan, counts = wb.plan_basis("MUTE", lambda *a: None, lists=listing("MUTE", rs))
    assert plan == {} and counts["vendor-unread"] == 2


def test_the_list_reaches_no_further_than_its_range(wbs):
    rs = seed("RNGE")
    left = {}
    plan, counts = wb.plan_basis("RNGE", vendor_of({}), listing("RNGE", rs, hi=WK), left)
    assert plan == {} and counts["no-vendor"] == 1 and left == {"W": "no-vendor"}        # WK alone would be a new step
    assert len(wb.plan_basis("RNGE", vendor_of({}), listing("RNGE", rs))[0]["W"]) == 2    # (control)


def test_a_store_whose_daily_is_not_the_reviewed_one_is_refused(wbs):
    """The worker's daily may be the wrong one where bars-api's is right: the list's word is for the reviewed closes only."""
    rs = seed("ANCH")
    left, calls = {}, []
    plan, counts = wb.plan_basis("ANCH", vendor_of(None, calls), listing("ANCH", rs, close=rs[WK][3] * 1.02), left)
    assert plan == {} and counts == {"list-changed": 1} and left == {"W": "list-changed"} and calls == []


def test_a_ticker_nobody_reviewed_is_named_and_left_at_its_scale(wbs):
    """The vendor may agree with a daily that has a false step (BVFL): that a stretch sits at another scale does not say
    which side is wrong. A lone wrong print needs no review."""
    rs = seed("NEWT")
    left = {}
    nobody = {"first": [], "hold": {}, "flip": [], "tickers": {}}
    assert wb.plan_basis("NEWT", vendor_of(), nobody, left)[0] == {} and left == {"W": "unreviewed"}
    put("NEWT", "W", [(WK, (5.0, 9.9, 4.5, 5.25, 1000)), (WK2, rs[WK2])])
    left = {}
    assert [k for k, _o, _n in wb.plan_basis("NEWT", vendor_of(), nobody, left)[0]["W"]] == [WK] and left == {}


def test_a_reviewed_close_is_known_again_within_a_percent():
    refs = lambda c: {WK: (1, 1, 1, c, 1)}   # noqa: E731
    for close in (0.0213, 1.0, 37.4, 71234.5):
        entry = [WK, WK, [[WK, wb.mark("MRKS", WK, close)]]]
        for f in (0.9905, 0.996, 1.0, 1.004, 1.0095):
            assert wb._listed("MRKS", entry, refs(close * f)) == (WK, WK), (close, f)
        for f in (0.5, 0.982, 1.018, 3.0):
            assert wb._listed("MRKS", entry, refs(close * f)) is None, (close, f)
        assert wb._listed("OTHR", entry, refs(close)) is None


def test_a_listed_close_the_daily_does_not_hold_is_refused(wbs):
    rs = seed("GONE")
    entry = {"first": [], "hold": {}, "flip": [], "tickers": {"GONE": {"W": [WK, WK2, [[19990108, 1], [WK, wb.mark("GONE", WK, rs[WK][3])]]]}}}
    assert wb.plan_basis("GONE", vendor_of({}), lists=entry)[0] == {}


def test_the_list_never_overrules_the_vendor(wbs):
    rs = seed("OVER")
    other = {k: tuple(x * 2 for x in r[:4]) for k, r in rs.items()}
    plan, counts = wb.plan_basis("OVER", vendor_of(other), lists=listing("OVER", rs))
    assert plan == {} and counts["daily-off"] == 2


def test_a_ticker_whose_old_candles_a_chart_request_brings_back_is_left(wbs):
    """CNI: too few stored months make a chart request fetch the vendor's, which miss the 3-for-2 of 2004, and REPLACE the
    stored ones: mended candles would come and go."""
    rs = seed("CNIX", k=3.0)
    left, calls = {}, []
    assert len(wb.plan_basis("CNIX", vendor_of(), listing("CNIX", rs))[0]["W"]) == 2                # (control)
    plan, _counts = wb.plan_basis("CNIX", vendor_of(None, calls), listing("CNIX", rs, flip=["CNIX"]), left)
    assert plan == {} and left == {"W": "flips"} and calls == []


def test_a_ticker_with_a_rebuilt_daily_is_left(wbs, monkeypatch):
    """Members get DHR's daily from bars_rebuild: the stored one is not the daily to make a week of."""
    rs = seed("RBLT")
    left = {}
    monkeypatch.setitem(rb._state, "symbols", frozenset({"RBLT"}))
    monkeypatch.setattr(rb, "series", lambda s: [{"t": "2025-05-05"}])
    assert wb.plan_basis("RBLT", vendor_of(), listing("RBLT", rs), left)[0] == {} and left == {"W": "rebuilt"}


def test_a_ticker_on_hold_is_never_made_from_its_daily(wbs):
    """BVFL: its daily falls 43% on 2023-08-01 (a share exchange nobody carries), the vendor's too: the week is the right
    one. Out altogether, after the date too, until its daily is mended."""
    rs = seed("BVFX", k=0.6532)
    left, calls = {}, []
    plan, counts = wb.plan_basis("BVFX", vendor_of(None, calls), listing("BVFX", rs, hold={"BVFX": 20250402}), left)
    assert plan == {} and counts == {"held": 2} and left == {"W": "held"} and calls == []


def test_without_its_file_the_pass_does_nothing(wbs, monkeypatch, tmp_path):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    seed("NOLI")
    before = held("NOLI", "W")
    monkeypatch.setattr(wb, "second_source", lambda: None)
    assert "refused" in run() and not wb._owed("basis", 20261219) and held("NOLI", "W") == before
    assert wb.plan_basis("NOLI", vendor_of())[0] == {}


def test_a_listed_tickers_print_is_left_where_the_vendor_has_no_row(wbs):
    rs = seed("PRNT", k=1.0)
    put("PRNT", "W", [(WK, (5.0, 9.9, 4.5, 5.25, 1000))])
    plan, counts = wb.plan_basis("PRNT", vendor_of({}), lists=listing("PRNT", rs))
    assert plan == {} and counts["no-vendor"] == 1


def test_the_daily_is_the_one_members_get(wbs, monkeypatch):
    """The corrections ledger is applied to the daily before a week is made of it."""
    seed("LEDG", k=1.0)
    newest = max(held("LEDG", "W").items())
    put("LEDG", "W", [(newest[0], tuple(x * 2 for x in newest[1][:4]) + (100,))])        # (the week in progress is right)
    fixed = lambda t, tf, rows, src="store": [(r[0], r[1] * 2, r[2] * 2, r[3] * 2, r[4] * 2, r[5]) for r in rows]  # noqa: E731
    monkeypatch.setattr(bc, "apply_rows", fixed)
    theirs = {k: tuple(x * 2 for x in r[:4]) for k, r in wb.resample(held("LEDG", "D"), "W").items()}
    plan, _ = wb.plan_basis("LEDG", vendor_of(theirs))
    assert dict((k, n) for k, _o, n in plan["W"])[WK] == (20.0, 22.0, 18.0, 21.0, 500)


def test_a_daily_whose_corrections_are_not_read_here_is_no_daily(wbs, monkeypatch):
    seed("LEDU")
    for m in (bc, rb):
        with monkeypatch.context() as mp:
            mp.setitem(m._state, "loaded", False)
            assert wb.plan_basis("LEDU", vendor_of()) == ({}, {"ledger-unread": 1})
    assert len(wb.plan_basis("LEDU", vendor_of())[0]["W"]) == 2                    # (control)
    monkeypatch.setitem(bc._state, "loaded", False)
    for sym in ("AAA", "BBB", "CCC", "DDD"):
        seed(sym)
    out = run()
    assert "3 tickers in a row unread" in out["ended"] and out["unread"] == ["AAA", "BBB", "CCC"] and not out["done"]


def test_a_print_is_never_made_wider(wbs):
    """TD 2018-05-17: a high 28% over any other source's, the vendor's week carrying the vendor's day. The daily chart
    clamps such a wick when it is read; written into the week it would stay."""
    days = {ymd(d): DAY for d in DAYS}
    clean = wb.resample(days, "W")
    days[20250507] = (10.0, 30.0, 9.0, 10.5, 100)
    put("WIDE", "D", sorted(days.items()))
    put("WIDE", "W", sorted(clean.items()))
    plan, counts = wb.plan_basis("WIDE", vendor_of())
    assert plan == {} and counts["wider"] == 1
    put("WIDE", "W", [(k, tuple(x * .5 for x in r[:4]) + (r[4],)) for k, r in sorted(clean.items()) if k in (20250502, WK, WK2)])
    plan, counts = wb.plan_basis("WIDE", vendor_of())                       # in a stretch: its own shape, on the daily's scale
    assert {k: n for k, _o, n in plan["W"]} == {k: clean[k] for k in (20250502, WK, WK2)}
    assert run()["wider"] == [] and wb._load_state("basis")["wide"] == []


def test_wider_is_told_whatever_the_rounding():
    """58.07 x 58.67 / 58.67 is not 58.07: a row that is only wider must not pass for one that reaches less, too."""
    odd = 0
    for i in range(400):
        c = round(20 + i * .37, 2)
        row = (round(c - .06, 2), round(c + .47, 2), round(c - .6, 2), c, 500)
        own = [x * c / c for x in row[:4]]
        odd += own[1] > row[1] or own[2] < row[2]
        for ref in ((row[0], round(c * 1.28, 2), row[2], c), (row[0], row[1], round(c * .7, 2), c),
                    (row[0], round(row[1] * .997, 2), round(c * .7, 2), c)):
            assert wb._wider(own, ref), (row, ref)
        assert not wb._wider(own, (row[0], round((row[0] + c) / 2 * .98, 2), row[2], c)), row          # (it reaches less)
    assert not wb._wider((10, 11, 9, 10.5), (10, 11, 9.5, 10.5)) and not wb._wider((10, 11, 9, 10.5), (10, 12, 9.5, 10.5))
    assert odd > 5                                                          # (the rounding is there)


def test_the_line_names_a_print_left_wider(wbs):
    days = {ymd(d): DAY for d in DAYS}
    put("WIDN", "W", sorted(wb.resample(days, "W").items()))
    days[20250507] = (10.0, 30.0, 9.0, 10.5, 100)
    put("WIDN", "D", sorted(days.items()))
    out = run()
    assert out["wider"] == ["WIDN"] and out["tonight"]["wider"] == 1 and out["left"] == {}


def test_the_list_file_is_whole():
    d = wb.second_source()
    assert len(d["tickers"]) > 50 and len(d["first"]) == len(set(d["first"])) and set(d["tickers"]) <= set(d["first"])
    assert not set(d["tickers"]) & set(wb.PROVEN_DAILY)
    assert {"CNI", "HTLD", "CAKE", "ADI", "KELYA"} <= set(d["flip"]) and {"AVB", "FSEA"} <= set(d["hold"])
    assert {"BVFL", "IEP", "REZI", "USNA", "SPVM"} <= set(d["hold"]) and all(1960 < v // 10000 < 2027 for v in d["hold"].values())
    for sym, by in d["tickers"].items():
        assert set(by) and set(by) <= {"W", "M"} and sym not in d["hold"] and sym not in d["flip"], sym
        for lo, hi, anchors in by.values():
            ks = [k for k, _c in anchors]
            assert 19600101 < lo <= hi < 20261229 and ks == sorted(set(ks)) and ks[0] >= lo and ks[-1] <= hi, sym
            assert all(isinstance(c, int) and 0 <= c < 2 ** 32 for _k, c in anchors), sym       # (check words, no prices)
            years = {k // 10000 for k in ks}
            assert len(years) >= 0.5 * (hi // 10000 - lo // 10000 + 1), sym          # a close a year


# ---- all or nothing: a stretch is mended whole, or the series stays as it is ------------------------------------------

OLD = [d for d in (date(1995, 1, 3) + timedelta(n) for n in range(116)) if d.weekday() < 5
       and d not in (date(1995, 1, 16), date(1995, 2, 20), date(1995, 4, 14))]          # 1995-01-03 .. 04-28
PRES = 19950224                    # Presidents' Day week: the calendar file (from 2000 on) counts its Monday as a session
END = 19950324                     # the last week at the old scale


def old_weeks(sym, k=0.8, days=OLD, edit=None, upto=END, start=0):
    """AA's shape: a daily that moves, its weeks at ratio k to `upto`, then its own. (the resample, a list over all)."""
    put(sym, "D", [(ymd(d), tuple(round(x + i * .1, 2) for x in (10, 10.35, 9.8, 10.1)) + (100,)) for i, d in enumerate(days)])
    rs = wb.resample(held(sym, "D"), "W")
    rows = {key: (tuple(x * k for x in r[:4]) + (r[4],) if start <= key <= upto else r) for key, r in rs.items()}
    put(sym, "W", sorted({**rows, **(edit(rs) if edit else {})}.items()))
    keys = sorted(rs)
    return rs, {"first": [], "hold": {}, "flip": [], "tickers": {sym: {"W": [keys[0], keys[-1], [[x, wb.mark(sym, x, rs[x][3])] for x in keys[::5]]]}}}


def plan_of(sym, lists, vendor=None):
    left = {}
    plan, counts = wb.plan_basis(sym, vendor or vendor_of({}), lists, left)
    return {k: n for k, _o, n in plan.get("W", [])}, counts, left.get("W")


def after(sym, plan):
    return {**held(sym, "W"), **plan}


def test_a_holiday_the_calendar_does_not_know_never_leaves_a_week_behind(wbs):
    """AA, 1995-02-24: one week left at 0.8 between mended ones is two false steps; its weekly had 341 of them."""
    rs, lists = old_weeks("AAH")
    assert not bf._wm_period_rows_complete("W", PRES, [(ymd(d),) for d in OLD if date(1995, 2, 20) <= d <= date(1995, 2, 24)],
                                           ymd(OLD[-1]))
    plan, counts, why = plan_of("AAH", lists)
    assert why is None and set(plan) == {k for k in rs if k <= END} and PRES in plan and after("AAH", plan) == rs
    assert "incomplete" not in counts


def test_a_left_week_in_the_stretch_goes_with_it(wbs):
    """Cheap old prices: rounding spreads the four ratios, so the list alone does not take the row; its neighbours do."""
    row = lambda rs, k: tuple(x * f for x, f in zip(rs[k][:4], (.796, .8, .803, .8))) + (500,)   # noqa: E731
    rs, lists = old_weeks("CHEP", edit=lambda rs: {19950210: row(rs, 19950210), PRES: row(rs, PRES)})
    assert wb.one_ratio(held("CHEP", "W")[PRES], rs[PRES]) is None
    plan, counts, why = plan_of("CHEP", lists)
    assert why is None and after("CHEP", plan) == rs and counts["stretch"] == 2


def test_a_left_week_at_the_stretchs_end_goes_with_it(wbs):
    row = lambda rs, k: tuple(x * f for x, f in zip(rs[k][:4], (.796, .8, .803, .8))) + (500,)   # noqa: E731
    first = 19950106
    rs, lists = old_weeks("ENDS", edit=lambda rs: {first: row(rs, first), END: row(rs, END)})
    plan, _counts, why = plan_of("ENDS", lists)
    assert why is None and after("ENDS", plan) == rs


def test_a_week_whose_high_the_daily_misses_keeps_its_shape_on_the_new_scale(wbs):
    """The daily lacks a session of it (or its print): the evidence is for the scale, so only the scale moves."""
    edit = lambda rs: {PRES: (rs[PRES][0] * .8, 20.0 * .8, rs[PRES][2] * .8, rs[PRES][3] * .8, 500)}   # noqa: E731
    rs, lists = old_weeks("SHAP", edit=edit)
    plan, _counts, why = plan_of("SHAP", lists)
    assert why is None and plan[PRES][:4] == pytest.approx((rs[PRES][0], 20.0, rs[PRES][2], rs[PRES][3])) and plan[PRES][4] == rs[PRES][4]
    assert {k: v for k, v in after("SHAP", plan).items() if k != PRES} == {k: v for k, v in rs.items() if k != PRES}


def test_a_week_whose_last_session_the_daily_misses_goes_by_the_vendors_close(wbs):
    """Its close is 3% off the daily's, on the stretch's scale it is the vendor's. The week before it is a print the vendor
    proves: made from the daily, and no end of the stretch."""
    days = [d for d in DAYS if d != date(2025, 5, 16)]
    late = lambda rs: (rs[WK2][0], rs[WK2][3] * 1.05, rs[WK2][2], rs[WK2][3] * 1.03)   # noqa: E731
    edit = lambda rs: {WK: (rs[WK][0] * .8, rs[WK][1] * .88, rs[WK][2] * .8, rs[WK][3] * .8, 500),   # noqa: E731
                       WK2: tuple(x * .8 for x in late(rs)) + (500,)}
    rs, lists = old_weeks("LAST", days=days, upto=20250523, edit=edit)
    theirs = {**{k: r[:4] for k, r in rs.items()}, WK2: late(rs)}
    plan, _counts, why = plan_of("LAST", lists, vendor_of(theirs))
    assert why is None and plan[WK] == rs[WK] and plan[WK2][:4] == pytest.approx(late(rs), abs=1e-4)
    # the vendor has no row of that week: the list backs the daily's scale there, or, where it ends before it, nobody does
    without = vendor_of({k: r[:4] for k, r in rs.items() if k != WK2})
    assert plan_of("LAST", lists, without)[0] == plan
    ends = lists["tickers"]["LAST"]["W"]
    ends[1:] = [WK, [m for m in ends[2] if m[0] <= WK]]
    assert plan_of("LAST", lists, without)[::2] == ({}, "incomplete")


def test_a_week_the_daily_has_no_day_of_keeps_the_series(wbs):
    """Nobody can say which scale it is on: left alone in a mended stretch it is two false steps, and `_steps` cannot see it."""
    rs, lists = old_weeks("GONE", days=[d for d in OLD if not date(1995, 2, 20) <= d <= date(1995, 2, 24)])
    assert PRES not in rs and set(plan_of("GONE", lists)[0]) == {k for k in rs if k <= END}             # (control: no such week)
    keys = sorted(rs)
    here = [k for k in keys if k < PRES][-1]
    put("GONE", "W", [(PRES, tuple(x * .8 for x in rs[here][:4]) + (500,))])
    assert plan_of("GONE", lists)[::2] == ({}, "no-days")
    c = bs._conn()
    c.execute("DELETE FROM ohlcv WHERE ticker='GONE' AND tf='W' AND ts=?", (PRES,))
    c.commit()
    far = [k for k in keys if k > END][3]                        # among weeks nobody mends it holds nothing back
    c.execute("DELETE FROM ohlcv WHERE ticker='GONE' AND tf='D' AND ts>? AND ts<=?", ([k for k in keys if k < far][-1], far))
    c.commit()
    plan, _counts, why = plan_of("GONE", lists)
    assert far in held("GONE", "W") and why is None and set(plan) == {k for k in rs if k <= END}
    line, moved = [10, 20, 30, 40, 50, 60], {30, 40}
    assert [k for k in (15, 25, 35, 45, 55) if wb._beside(line, moved, [k])] == [25, 35, 45]
    assert wb._beside(line, moved, [15, 45]) and not wb._beside(line, moved, [])


def test_a_print_beside_a_week_without_a_day_is_mended(wbs):
    """Its scale does not move, so the week beside it is no worse than before."""
    seed("PRNG", k=1.0, days=[d for d in DAYS if not date(2025, 5, 12) <= d <= date(2025, 5, 16)])
    put("PRNG", "W", [(WK, (10.0, 14.0, 9.0, 10.5, 500)), (WK2, (8.0, 8.8, 7.2, 8.4, 500))])
    left = {}
    assert [k for k, _o, _n in wb.plan_basis("PRNG", vendor_of(), left=left)[0]["W"]] == [WK] and left == {}


def test_a_week_that_cannot_be_told_leaves_the_whole_series(wbs):
    """In the stretch, a session missing, its close on the daily's scale already: neither side of it is known."""
    edit = lambda rs: {PRES: (rs[PRES][0] * .8, rs[PRES][1], rs[PRES][2] * .8, rs[PRES][3], 500)}   # noqa: E731
    rs, lists = old_weeks("TELL", edit=edit)
    plan, counts, why = plan_of("TELL", lists)
    assert plan == {} and why == "incomplete" and counts["refused"] == len([k for k in rs if k <= END]) - 1


def test_one_period_the_vendor_closes_elsewhere_leaves_the_whole_series(wbs):
    rs, lists = old_weeks("ONEV", days=[d for d in DAYS], upto=WK2)
    whole = {k: r[:4] for k, r in rs.items()}
    assert set(plan_of("ONEV", lists, vendor_of(whole))[0]) == {k for k in rs if k <= WK2}          # (control)
    theirs = {**whole, WK: tuple(x * 1.03 for x in whole[WK])}
    assert plan_of("ONEV", lists, vendor_of(theirs))[::2] == ({}, "daily-off")
    high = {**whole, WK: (whole[WK][0], whole[WK][1] * 1.03, *whole[WK][2:])}                          # a print of the vendor's
    assert after("ONEV", plan_of("ONEV", lists, vendor_of(high))[0]) == rs


def test_the_week_the_vendors_series_begins_in(wbs):
    """2003-09-12: the vendor has Wednesday to Friday of it, the daily all five. The list speaks for it, and must."""
    begins = [d for d in DAYS if d >= date(2025, 5, 7)]
    rs, lists = old_weeks("BGIN", days=DAYS, upto=20250523)
    part = {k: r[:4] for k, r in wb.resample({k: r for k, r in held("BGIN", "D").items() if k >= ymd(begins[0])}, "W").items()}
    assert not wb.near(part[WK], rs[WK]) and wb._same(part[WK][3], rs[WK][3])
    plan, _counts, why = plan_of("BGIN", lists, vendor_of(part))
    assert why is None and after("BGIN", plan) == rs
    lists["tickers"]["BGIN"]["W"][1] = 20250502                      # (the reviewed range ends before it)
    lists["tickers"]["BGIN"]["W"][2] = [[20250502, wb.mark("BGIN", 20250502, rs[20250502][3])]]
    assert plan_of("BGIN", lists, vendor_of(part))[::2] == ({}, "daily-off")


def test_the_junctions_own_candle_goes_with_the_stretch(wbs):
    """INDB 1987-10-02: its open is on the old scale and its close on the new. Left, it is a false body of 33%."""
    edit = lambda rs: {PRES: (rs[PRES][0] * .8, rs[PRES][1], rs[PRES][2] * .8, rs[PRES][3], 500)}   # noqa: E731
    rs, lists = old_weeks("JUNC", upto=19950217, edit=edit)
    plan, _counts, why = plan_of("JUNC", lists)
    assert why is None and plan[PRES] == rs[PRES] and after("JUNC", plan) == rs


def test_a_print_outside_the_stretch_holds_nothing_back(wbs):
    edit = lambda rs: {19950414: (rs[19950414][0], 20.0, *rs[19950414][2:])}   # noqa: E731
    rs, lists = old_weeks("OUTS", edit=edit)
    plan, counts, why = plan_of("OUTS", lists)
    assert why is None and set(plan) == {k for k in rs if k <= END} and counts["incomplete"] == 1


def test_a_series_that_would_jump_more_is_left_whatever_the_rules_say(wbs):
    """The week in progress is never written: with it on the old scale too, the mended weeks would end in a new step."""
    rs, lists = old_weeks("GRDW", upto=99999999)
    plan, counts, why = plan_of("GRDW", lists)
    assert plan == {} and why == "would-jump" and counts["refused"] == len(rs) - 1 and "rows" not in counts
    put("GRDW", "W", [(max(rs), rs[max(rs)])])
    plan, _counts, why = plan_of("GRDW", lists)                  # (control: the week in progress is right)
    assert why is None and after("GRDW", plan) == rs


def test_steps_are_counted_from_price_to_price():
    refs = {1: (10.0, 11, 9, 10.0, 1), 2: (10.0, 11, 9, 12.0, 1), 3: (12.0, 13, 9, 12.0, 1)}
    line = [1, 2, 3]
    assert wb._steps(refs, refs, line) == 0
    assert wb._steps({**refs, 2: (8.0, 8.8, 7.2, 9.6, 1)}, refs, line) == 2                 # a week at 0.8
    assert wb._steps({**refs, 1: (8.0, 8.8, 7.2, 8.0, 1), 2: (8.0, 11, 7.2, 12.0, 1)}, refs, line) == 1     # the junction's


def test_rows_older_than_the_daily_keep_the_series(wbs):
    """ARTW's months go back to 1980, its daily to 2006: mended from there on, 2006 gets a step that is not there now."""
    rs, lists = old_weeks("OLDR")
    put("OLDR", "W", [(19941223, (8.0, 8.1, 7.9, 8.0, 5)), (19941230, (8.0, 8.1, 7.9, 8.0, 5))])
    plan, counts, why = plan_of("OLDR", lists)
    assert plan == {} and why == "before-daily" and counts["refused"] > 5


def test_a_week_an_undo_put_back_keeps_the_series(wbs, monkeypatch):
    rs, lists = old_weeks("UNDN")
    monkeypatch.setattr(bf, "_wm_reverted_keys", lambda s, tf: {19950210} if tf == "W" else set())
    assert plan_of("UNDN", lists)[::2] == ({}, "undone")


def test_the_line_names_what_was_left_and_why(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    rs, lists = old_weeks("GRDX", upto=99999999)
    _rs, more = old_weeks("FINE")
    lists["tickers"].update(more["tickers"])
    monkeypatch.setattr(wb, "second_source", lambda: lists)
    before = held("GRDX", "W")
    out = run(vendor=vendor_of({}))
    assert out["left"] == {"would-jump": ["GRDX:W"]} and out["left_series"] == {"would-jump": 1}
    assert held("GRDX", "W") == before and held("FINE", "W") == wb.resample(held("FINE", "D"), "W")
    assert out["named"] == {"FINE:W": out["tonight"]["written"]} and out["tonight"]["refused"] == len(rs) - 1


def test_a_scale_of_a_few_percent_is_a_scale(wbs):
    """A 5% stock dividend, a small spin-off: at one ratio, so the list may speak where the vendor has no row."""
    rs, lists = old_weeks("SMAL", k=.97)
    plan, _counts, why = plan_of("SMAL", lists)
    assert why is None and set(plan) == {k for k in rs if k <= END}


def test_a_ratio_inside_the_basis_band_is_left(wbs):
    seed("NEAR", k=1.008)
    assert wb.plan_basis("NEAR", vendor_of())[0] == {}


def test_a_print_in_a_period_the_daily_misses_a_session_of_is_left(wbs):
    rs = seed("HOLE", k=1.0, days=[d for d in DAYS if d != date(2025, 5, 7)])
    put("HOLE", "W", [(WK, (10.0, 14.0, 9.0, 10.5, 500)), (WK2, (10.0, 14.0, 9.0, 10.5, 500))])
    left = {}
    plan, counts = wb.plan_basis("HOLE", vendor_of(), left=left)
    assert plan["W"] == [(WK2, (10.0, 14.0, 9.0, 10.5, 500), rs[WK2])] and counts["incomplete"] == 1 and left == {}


def test_the_period_in_progress_is_never_a_candidate(wbs):
    days = [d for d in DAYS if d <= date(2025, 5, 14)]           # the daily ends inside WK2's week
    seed("TAIL", days=days)
    plan, _ = wb.plan_basis("TAIL", vendor_of())
    assert [k for k, _o, _n in plan["W"]] == [WK]


def test_a_proven_dailys_print_is_not_written(wbs, monkeypatch):
    monkeypatch.setitem(wb.PROVEN_DAILY, "BAMQ", "test")
    seed("BAMQ", k=1.0)
    put("BAMQ", "W", [(WK, (5.0, 9.9, 4.5, 5.25, 1000))])
    assert wb.plan_basis("BAMQ", vendor_of())[0] == {}


def test_a_proven_daily_needs_no_vendor(wbs, monkeypatch):
    monkeypatch.setitem(wb.PROVEN_DAILY, "BAMP", "test")
    rs = seed("BAMP", k=1 / 1.5)
    calls = []
    plan, _ = wb.plan_basis("BAMP", vendor_of({}, calls))
    assert calls == [] and dict((k, n) for k, _o, n in plan["W"])[WK] == rs[WK]


def test_a_row_that_moved_since_the_plan_is_not_written(wbs):
    seed("RACE")
    plan, _ = wb.plan_basis("RACE", vendor_of())
    put("RACE", "W", [(WK, (1.0, 1.0, 1.0, 1.0, 1))])
    w, r, _m = wb.apply_series("RACE", "W", plan["W"], "basis")
    assert (w, r) == (0, 2) and held("RACE", "W")[WK] == (1.0, 1.0, 1.0, 1.0, 1)
    assert held("RACE", "W")[WK2] == dict((k, o) for k, o, _n in plan["W"])[WK2]        # all of the series or nothing
    assert not bs._conn().in_transaction and wb.undo() == 0


def test_dry_writes_nothing_and_names_what_it_would(wbs, monkeypatch):
    monkeypatch.delenv("BARS_WM_BASIS_REPAIR", raising=False)
    assert wb.mode() == "dry"
    seed("DRY")
    before = held("DRY", "W")
    out = run()
    assert held("DRY", "W") == before and out["tonight"]["rows"] == 2 and out["named"] == {"DRY:W": 2}


def test_the_known_tickers_are_read_first_and_once_and_the_pass_goes_on_from_there(wbs, monkeypatch):
    for sym in ("AAA", "BBB", "CCC"):
        seed(sym)
    monkeypatch.setattr(wb, "second_source", lambda: reviewed("CCC", "NONE"))
    seen, real = [], wb.plan_basis
    monkeypatch.setattr(wb, "plan_basis", lambda s, *a: seen.append(s) or real(s, *a))
    monkeypatch.setattr(wb, "cap", lambda: 2)                # one ticker's rows a night
    assert run()["ended"] == "tonight's rows are spent" and seen == ["CCC"]
    monkeypatch.setattr(wb, "cap", lambda: 50)
    assert run()["ended"] == "done" and seen == ["CCC", "NONE", "AAA", "BBB"]


def test_a_night_ends_at_its_vendor_reads_its_seconds_or_the_quiet_hours(wbs, monkeypatch):
    """`dry` reads the vendor as well: each limit stops it, and the next night goes on from there."""
    for sym in ("AAA", "BBB", "CCC", "DDD"):
        seed(sym)
    seen, real = [], wb.plan_basis
    monkeypatch.setattr(wb, "plan_basis", lambda s, *a: seen.append(s) or real(s, *a))
    with monkeypatch.context() as mp:
        mp.setenv("BARS_WM_BASIS_VENDOR_CAP", "1")
        out = run()
        assert out["ended"] == "tonight's vendor reads are spent" and seen == ["AAA"] and not out["done"]
    with monkeypatch.context() as mp:
        ticks = iter([0.0, 0.0, 601.0] + [601.0] * 50)           # the night's start, before BBB, before CCC
        mp.setattr(wb, "time", SimpleNamespace(monotonic=lambda: next(ticks), thread_time=time.thread_time, sleep=time.sleep))
        out = run()
        assert out["ended"] == "tonight's seconds are spent" and seen == ["AAA", "BBB"] and not out["done"]
    with monkeypatch.context() as mp:
        mp.setattr(vc, "_must_stop", lambda now: len(seen) >= 3)
        out = run()
        assert out["ended"] == "out of time" and seen == ["AAA", "BBB", "CCC"] and not out["done"]
    assert run()["done"] and seen == ["AAA", "BBB", "CCC", "DDD"]


def test_a_write_and_its_undo_drop_the_served_copies(wbs, monkeypatch):
    """Members get an answer from memory or disk: it holds the candles from before the write."""
    from api.services import intraday_split_heal as ish
    drops = []
    monkeypatch.setattr(ish, "_invalidate_served_caches", lambda sym, tfs: drops.append((sym, list(tfs))))
    seed("COPY")
    seed("SAME", k=1.0)
    run()
    assert drops == []                                           # (dry)
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    run()
    assert drops == [("COPY", ["W"])]
    assert wb.undo("basis") == 2 and drops == [("COPY", ["W"])] * 2


def _down(names, calls):
    """A vendor that answers for everybody but `names` (a live set), and logs whom it was asked for."""
    good = vendor_of()

    def v(sym, tf, lo, hi):
        calls.append(sym)
        return None if sym in names else good(sym, tf, lo, hi)
    return v


def test_a_ticker_the_vendor_gave_no_answer_for_is_asked_again_after_the_rest(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    for sym in ("AAA", "BBB", "CCC"):
        seed(sym)
    down, calls = {"AAA"}, []
    out = run(vendor=_down(down, calls))
    assert calls == ["AAA", "BBB", "CCC", "AAA"] and out["unread"] == ["AAA"] and not out["done"]
    down.clear()
    calls.clear()
    out = run(vendor=_down(down, calls))
    assert calls == ["AAA"] and out["done"] and out["unread"] == [] and out["total"]["written"] == 6


def test_only_tickers_in_a_row_mean_the_vendor_is_down(wbs):
    names = ["AAA", "BBB", "CCC", "DDD", "EEE"]
    for sym in names:
        seed(sym)
    calls = []
    out = run(vendor=_down({"AAA", "CCC", "EEE"}, calls))
    assert calls == names + ["AAA", "CCC"] and out["unread"] == ["AAA", "CCC", "EEE"]     # EEE, AAA, CCC: three in a row


def test_a_ticker_that_never_answers_does_not_keep_the_pass_open(wbs):
    seed("AAA")
    seed("BBB")
    calls = []
    assert not run(vendor=_down({"AAA"}, calls))["done"]
    out = run(vendor=_down({"AAA"}, calls))
    assert calls == ["AAA", "BBB", "AAA", "AAA"] and out["done"] and out["unread"] == []


def test_a_ticker_read_again_is_counted_once(wbs, monkeypatch):
    """The vendor answers for the months and not for the weeks: nothing of the ticker is counted or written until it is
    settled, or asked for the last time."""
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    seed("TWOX", tf="M")
    seed("TWOX")
    weeks = held("TWOX", "W")
    good = vendor_of()
    v = lambda s, tf, a, b: None if tf == "W" else good(s, tf, a, b)       # noqa: E731
    out = run(vendor=v)
    assert out["unread"] == ["TWOX"] and out["per_tf"] == {} and out["total"]["tickers"] == out["total"]["rows"] == 0
    out = run(vendor=v)                                                    # the third time in all
    assert out["done"] and out["per_tf"] == {"M": 1} and held("TWOX", "W") == weeks
    assert {k: out["total"][k] for k in ("tickers", "rows", "written", "vendor-unread")} == {
        "tickers": 1, "rows": 1, "written": 1, "vendor-unread": 2} and out["left"] == {"vendor-unread": ["TWOX:W"]}


def test_nothing_is_read_while_the_split_checks_record_is_unreadable(wbs, monkeypatch):
    seed("AAA")
    calls = []
    run(vendor=_down({"AAA"}, calls))
    monkeypatch.setattr(rg, "_split_pending", lambda: None)
    calls.clear()
    out = run(vendor=_down(set(), calls))
    assert calls == [] and out["ended"] == "the split check's record is unreadable" and out["unread"] == ["AAA"]


def test_a_vendor_that_is_down_ends_the_night_and_costs_no_ticker(wbs, monkeypatch):
    names = ["AAA", "BBB", "CCC", "DDD", "EEE"]
    for sym in names:
        seed(sym)
    monkeypatch.setattr(wb, "second_source", lambda: reviewed("DDD", "EEE"))
    calls = []
    out = run(vendor=_down(set(names), calls))
    assert calls == ["DDD", "EEE", "AAA"] and "3 tickers in a row unread" in out["ended"]
    calls.clear()
    out = run(vendor=_down(set(), calls))
    assert calls == ["BBB", "CCC", "AAA", "DDD", "EEE"] and out["done"] and out["total"]["rows"] == 10


def test_another_list_or_a_week_starts_the_pass_again(wbs, monkeypatch):
    seed("ONCE")
    assert run()["done"] and not wb._owed("basis", 20261220) and not wb._owed("basis", 20261225)
    assert wb._owed("basis", 20261226)                       # RESCAN_DAYS after 12-19
    monkeypatch.setattr(wb, "second_source", lambda: reviewed("ONCE"))
    assert wb._owed("basis", 20261219)
    out = run()
    assert out["total"]["rows"] == 2 and not wb._owed("basis", 20261219)      # counted afresh, not on top


def test_a_finished_undo_is_not_run_again(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "undo")
    run()
    assert not wb._owed("basis", 20270115)


def test_a_ticker_whose_split_is_unfinished_is_left(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    monkeypatch.setattr(rg, "_split_pending", lambda: {"SPLT"})
    seed("SPLT")
    before = held("SPLT", "W")
    assert run()["tonight"]["split_pending"] == 1 and held("SPLT", "W") == before


def test_undo_puts_every_row_back(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    seed("UND")
    before = held("UND", "W")
    run()
    assert held("UND", "W") != before
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "undo")
    assert run()["tonight"]["written"] == 2 and held("UND", "W") == before


def test_undo_says_what_it_did_not_put_back(wbs, monkeypatch):
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    seed("UNDX")
    before = held("UNDX", "W")
    run()
    moved = (*held("UNDX", "W")[WK][:4], 777)                              # any later writer
    put("UNDX", "W", [(WK, moved)])
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "undo")
    out = run()
    assert (out["tonight"]["written"], out["tonight"]["raced"]) == (1, 1)
    assert held("UNDX", "W") == {**before, WK: moved}


def test_a_long_weekly_series_is_written_and_announced_in_one_transaction(wbs, monkeypatch):
    """AA has 2,857 wrong weeks, more than one batch: a restart between two parts must not leave the older part unannounced."""
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "1")
    monkeypatch.setattr(wb, "BATCH", 1)
    seed("AAX")
    before = held("AAX", "W")
    told = []
    real = bs.bump_series_revs
    monkeypatch.setattr(bs, "bump_series_revs", lambda c, keys, **kw: told.append((list(keys), kw)) or real(c, keys, **kw))
    monkeypatch.setattr(bs, "bump_history_once", lambda acc: pytest.fail("announced after the write"))
    assert run()["tonight"]["written"] == 2
    assert told == [([("AAX", "W")], {"history": True, "changed_from": WK})]
    told.clear()
    assert wb.undo() == 2 and held("AAX", "W") == before
    assert told == [([("AAX", "W")], {"history": True, "changed_from": WK})]
    assert [len(x) for x in wb._parts("D", [1, 2, 3])] == [1, 1, 1]


def test_a_row_another_repair_holds_carries_its_post_image(wbs):
    """BAM's worker W rows may be a wm_rewrite's: after this write its undo must still find its row."""
    rs = seed("HOLD")
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute(bf._WM_UNDO_DDL)
        c.execute("INSERT INTO wm_rewrite_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
                  ("HOLD", "W", 1, WK, 1.0, 2.0, 0.5, 1.5, 7, *held("HOLD", "W")[WK]))
        c.commit()
    plan, _ = wb.plan_basis("HOLD", vendor_of())
    assert wb.apply_series("HOLD", "W", plan["W"], "basis")[2] == 1
    post = c.execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo WHERE ticker='HOLD'").fetchone()
    assert tuple(post) == rs[WK]
    assert bf.wm_undo("HOLD", "W")["restored"] == 1 and held("HOLD", "W")[WK] == (1.0, 2.0, 0.5, 1.5, 7)


def test_mode_values():
    for v, want in (("0", "off"), ("1", "on"), ("dry", "dry"), ("undo", "undo"), ("junk", "dry")):
        import os
        os.environ["BARS_WM_BASIS_REPAIR"] = v
        try:
            assert wb.mode() == want
        finally:
            del os.environ["BARS_WM_BASIS_REPAIR"]


# ---- the held re-grain ----------------------------------------------------------------------------------------------

def hold(sym, tf, ts, pre, post):
    c = bs._conn()
    with bs._WRITE_LOCK:
        c.execute(bf._WM_UNDO_DDL)
        c.execute("INSERT INTO wm_rewrite_undo VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)", (sym, tf, 5, ts, *pre, *post))
        c.commit()


ALLY = (37.1, 37.560326, 36.9, 37.4, 1000)
ALLY_PRE = (37.0, 37.5, 36.8, 37.3, 900)


def test_a_held_row_past_the_grain_is_re_grained_and_its_holder_still_undoes(wbs, monkeypatch):
    monkeypatch.setenv("BARS_REGRAIN_HELD", "1")
    put("ALLY", "W", [(20261211, ALLY)])
    hold("ALLY", "W", 20261211, ALLY_PRE, ALLY)
    assert rg.plan_series("ALLY", "W")[1]["repair_held"] == 1          # what bars_regrain leaves
    out = run("held", symbols=["ALLY"])
    assert held("ALLY", "W")[20261211] == (37.1, 37.5603, 36.9, 37.4, 1000)
    assert out["tonight"]["held_moved"] == 1
    assert bf.wm_undo("ALLY", "W")["restored"] == 1 and held("ALLY", "W")[20261211] == ALLY_PRE


def test_an_unheld_row_past_the_grain_is_left_to_bars_regrain(wbs):
    put("FFR", "W", [(20261211, ALLY)])
    assert wb.plan_held("FFR")[0] == {}


def test_a_held_subpenny_row_keeps_its_digits(wbs):
    row = (0.00035, 0.0004, 0.0003, 0.00035, 10)
    put("AAGC", "W", [(20261211, row)])
    hold("AAGC", "W", 20261211, row, row)
    plan, counts = wb.plan_held("AAGC")
    assert plan == {} and counts["subpenny"] == 1


def test_undo_of_a_held_re_grain_puts_back_the_row_and_the_holders_post_image(wbs, monkeypatch):
    monkeypatch.setenv("BARS_REGRAIN_HELD", "1")
    put("ALLY", "W", [(20261211, ALLY)])
    hold("ALLY", "W", 20261211, ALLY_PRE, ALLY)
    run("held", symbols=["ALLY"])
    monkeypatch.setenv("BARS_REGRAIN_HELD", "undo")
    run("held", symbols=["ALLY"])
    assert held("ALLY", "W")[20261211] == ALLY
    post = bs._conn().execute("SELECT o2, h2, l2, c2, v2 FROM wm_rewrite_undo WHERE ticker='ALLY'").fetchone()
    assert tuple(post) == ALLY


def test_dry_held_writes_nothing(wbs, monkeypatch):
    monkeypatch.delenv("BARS_REGRAIN_HELD", raising=False)
    put("ALLY", "W", [(20261211, ALLY)])
    hold("ALLY", "W", 20261211, ALLY_PRE, ALLY)
    out = run("held", symbols=["ALLY"])
    assert held("ALLY", "W")[20261211] == ALLY and out["tonight"]["rows"] == 1 and out["tonight"]["held_moved"] == 1


# ---- where it runs --------------------------------------------------------------------------------------------------

def _build(caplog, now):
    caplog.clear()
    out = wb.before_build(date(2026, 12, 28), now=now, clock=lambda: now)
    return out, [r.getMessage() for r in caplog.records if "not run before the build" in r.getMessage()]


def test_an_armed_job_that_does_not_run_says_why(wbs, monkeypatch, caplog):
    """12-28: the build began at 20:29:46 ET, 14 s before the quiet hours; every pass was skipped and no line said so."""
    monkeypatch.setattr(vc, "_must_stop", MUST_STOP)
    monkeypatch.setattr(bls, "SETTLE_AFTER_CLOSE_MIN", 30)
    monkeypatch.setattr(bls, "SETTLE_ENABLED", True)
    monkeypatch.setattr(bls, "enabled", lambda: False)
    early, late = datetime(2026, 12, 28, 20, 29, 46, tzinfo=ET), datetime(2026, 12, 28, 20, 30, 1, tzinfo=ET)
    out, said = _build(caplog, early)
    assert out == {} and said == [f"[{t}] (dry) not run before the build of 20261228: 20:29:46 ET is outside the quiet hours"
                                  for t in ("wm-basis", "regrain-held")]
    monkeypatch.setattr(bls, "enabled", lambda: True)              # (a process that takes itself for the settling one)
    assert [s.split(": ", 1)[1] for s in _build(caplog, late)[1]] == ["the day's settle is due and not done in this process"] * 2
    monkeypatch.setattr(bls, "enabled", lambda: False)
    out, said = _build(caplog, late)
    assert set(out) == {"basis", "held"} and said == []
    out, said = _build(caplog, late)                               # the same night again
    assert out == {} and len(said) == 2 and all("nothing is owed" in s for s in said)
    monkeypatch.setattr(wb, "second_source", lambda: None)
    assert "the reviewed list cannot be read" in _build(caplog, late)[1][0]
    monkeypatch.setenv("BARS_WM_BASIS_REPAIR", "0")
    monkeypatch.setenv("BARS_REGRAIN_HELD", "0")
    assert _build(caplog, early) == ({}, [])


def test_the_worker_runs_both_jobs_before_its_packs():
    src = inspect.getsource(ffseed._nightly)
    assert src.index("wm_basis_repair.before_build(asof)") < src.index("import ffseed_intraday as intraday")


def test_bars_api_runs_both_jobs_in_the_leaders_settle_loop():
    from api.services import bars_live_store as bls
    src = inspect.getsource(bls)
    assert "_wmb.due(datetime.now(_ET), _wmb_job)" in src and "_wmb.run(_ymd_due, job=_wmb_job)" in src
    assert wb.JOBS == ("basis", "held")


def test_a_follower_never_runs_it(wbs, monkeypatch):
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    with pytest.raises(bars_api_roles.LeaderOnly):
        run()

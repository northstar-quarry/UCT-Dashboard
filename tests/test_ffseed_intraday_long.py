"""THE LONG ASK (api/services/ffseed_intraday.py, 2026-12-29): a thin ticker's 15m, once, from as far back as the server
reads.

The defect (packs of 2026-12-28): a device paints a ticker at once when its copy covers the first view (600 regular rows)
or when the pack names the copy the whole series. The 15m depth request reaches 400 days where the server reads 3,200, so
an older thin ticker's 15m / 30m / 60m copy could never be named: 810 / 903 / 1,079 copies were short and unnamed, and
every switch to one waited on the network.

What is pinned:
  * `whole`: a ticker that trades too little to fill a view is asked from the day the server itself reads back to; the depth
    record says so at 15m / 30m / 60m and the pack names the copy (end to end: the real store, pass and build);
  * `fill`: one that traded often enough is asked only as far as a full pack needs, and earns no name;
  * never an earlier company's rows (dropped, never stored) and never a name beside one, whether the vendor's answer or
    this store shows it; never a name for a series whose rows were not all read back;
  * a refused answer (another price basis, a declared split unapplied, sessions that close away from the daily) and a failed
    or incomplete one leave the night exactly as it would have been without the long ask;
  * a series that grew past a pack's depth keeps its quiet weeks proven, and no later record shortens the long one;
  * bounded by count and by time, only after the ordinary depth request, never in the pre-open re-read;
  * off (the default) and dry: the requests, the writes, the records and the stats exactly as before.
"""
import json
import random
import re
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest

from api.services import bars_fetch, bars_sqlite as bs, ffseed, ffseed_format as fmt
from api.services import ffseed_intraday as intraday
from tests.test_ffseed_intraday import (  # noqa: F401 -- the autouse offline fixture, the real-store fixture, helpers
    AFTER, ET, FRI, THU, _private_and_offline, bar, et, store,
)
from tests.test_ffseed_intraday_spans import SpanStore, _day0, _hi, thin, thin_provider

THIN_TFS = ("15", "30", "60")
FAR = FRI - timedelta(days=3200)                       # the day the server reads a 15m / 30m / 60m series back to
DEPTH = {"5": 365, "15": 400}
GIVEN = FRI - timedelta(days=400)                      # the day the ordinary 15m depth request began
LISTED = date(2023, 3, 1)


def _sessions(a: date, b: date, every: int = 1) -> tuple:
    """Every `every`-th trading day of [a, b], always `a`, the Thursday and the Friday of the tests."""
    out, d, i = [], a, 0
    while d <= b:
        if ffseed.is_trading_day(d):
            if i % every == 0 or d in (THU, FRI):
                out.append(d)
            i += 1
        d += timedelta(days=1)
    return tuple(out)


#: One day in ten since 2023: 3 bars a day at every timeframe, 120 of them in the 400 days, 290 in all: never 600.
SPARSE = _sessions(LISTED, FRI, 10)
#: Every second day since 2020: 414 bars in the 400 days, and a full pack's worth of older ones.
STEADY = _sessions(date(2020, 1, 2), FRI, 2)


def _rth(days) -> int:
    """The regular-session rows `days` hold, at each of the three timeframes (one of the bars of a half day is after its close)."""
    n = {sum(1 for b in rows if ffseed.is_rth_bar(b["t"])) for rows in (
        thin(days, "15"), *(bars_fetch._resample_derived(tf, thin(days, "15")) for tf in ("30", "60")))}
    assert len(n) == 1
    return n.pop()


class LongStore(SpanStore):
    """SpanStore with the long ask's reads: `days_of` = {symbol: the days its served daily holds}."""

    def __init__(self, days_of, *, alone=True, judged=date.max, drop=()):
        super().__init__(drop=drop)
        self.days_of, self.alone, self.judged = days_of, alone, judged
        self.daily = {s: list(d) for s, d in days_of.items()}
        for tf_days in days_of.items():
            self.given(*tf_days)
        intraday.save_depth({tf: {s: GIVEN.isoformat() for s in days_of} for tf in ffseed.GATED_TFS})
        self.closes = {s: {d: thin((d,), "15")[-1]["c"] for d in days} for s, days in days_of.items()}

    def given(self, sym, days):
        """What the ordinary requests left: every row of the last 400 days through Thursday, at every timeframe."""
        held = [d for d in days if GIVEN <= d <= THU]
        for tf in ("5", "15"):
            self.put(sym, tf, thin(held, tf))
        for tf in ("30", "60"):
            self.put(sym, tf, bars_fetch._resample_derived(tf, thin(held, "15")))
        for tf in ffseed.GATED_TFS:
            self.note(sym, tf, _day0(GIVEN), _hi(THU))
        self.notes.clear()

    def facts(self, sym):
        c = self.closes.get(sym)
        return None if not c else intraday.LongFacts(min(c), dict(c), self.alone, self.judged)

    def rth(self, sym, tf):
        return sum(1 for t in self.rows.get((sym, tf), {}) if ffseed.is_rth_bar(t))

    def oldest(self, sym, tf, lo):
        held = self.rows.get((sym, tf), {})
        return [{"t": t, "o": held[t]["o"]} for t in sorted(t for t in held if t >= lo)[:intraday.SEAM_BARS]] or None

    def long_kw(self, fetch, **more):
        for k, v in dict(floor=GIVEN, long="1", depth=DEPTH, facts_of=self.facts, view_rows=self.rth,
                         oldest_bars=self.oldest, named=lambda s, t: False, unapplied=lambda s, rows: []).items():
            more.setdefault(k, v)
        return self.span_kw(fetch, **more)


def _run(st, fetch, syms=("THN",), asof=FRI, **more) -> dict:
    return intraday.complete_session(asof, list(syms), **dict(st.long_kw(fetch, **more), now=float(et(asof, 20, 30))))


def _named(sym, *, asof=FRI, listed=LISTED):
    """Does the depth record name the series whole, by the pack's own rule?"""
    proved = intraday.whole_series(asof, asked=intraday.load_depth(), first_daily=lambda s: int(listed.strftime("%Y%m%d")),
                                   daily_count=lambda s: 500)
    return [tf for tf in THIN_TFS if proved(sym, tf)]


def _first_day(st, sym, tf) -> date:
    return datetime.fromtimestamp(min(st.rows[(sym, tf)]), ET).date()


# ---- what is asked, what is stored, what is claimed ------------------------------------------------------------------

def test_a_ticker_too_thin_to_fill_a_view_is_asked_from_the_servers_reach_and_its_copies_are_named():
    st, calls = LongStore({"THN": SPARSE}), []
    assert max(st.rth("THN", tf) for tf in THIN_TFS) < intraday.LONG_VIEW_ROWS and _named("THN") == []
    stats = _run(st, thin_provider(calls, {"THN": SPARSE}))
    # the night's ONE 15m request starts at the server's own reach; the 5m one is untouched
    assert sorted(calls) == [("THN", "15", FAR, FRI), ("THN", "5", THU, FRI)] and stats["requests"] == 2
    for tf in THIN_TFS:
        assert _first_day(st, "THN", tf) == LISTED and st.rth("THN", tf) == _rth(SPARSE)
        assert (_day0(LISTED), _hi()) in [(n[2], n[3]) for n in st.notes if n[1] == tf]      # proven from its first day
    assert _named("THN") == list(THIN_TFS)
    led = intraday.load_depth()
    assert led[intraday.LONG] == {"THN": FAR.isoformat()} and led["5"] == {"THN": GIVEN.isoformat()}
    assert (stats["long"]["whole"], stats["long"]["written"], stats["long"]["names"]["whole"]) == (1, 1, ["THN"])
    # and never again: the next night asks from the stored tail's day
    calls.clear()
    MON = date(2026, 11, 23)
    _run(st, thin_provider(calls, {"THN": SPARSE + (MON,)}), asof=MON,
         named=lambda s, t: t in _named(s, asof=MON))
    assert sorted(calls) == [("THN", "15", FRI, MON), ("THN", "5", FRI, MON)]


def test_a_ticker_that_fills_a_pack_is_asked_only_that_far_and_earns_no_name():
    listed = STEADY[0]
    st, calls = LongStore({"STD": STEADY}), []
    stats = _run(st, thin_provider(calls, {"STD": STEADY}), syms=("STD",))
    (ask,) = [c for c in calls if c[1] == "15"]
    assert FAR < listed < ask[2] < GIVEN - timedelta(days=365) and ask[2] in STEADY      # part of its history, not all
    assert all(intraday.LONG_VIEW_ROWS <= st.rth("STD", tf) for tf in THIN_TFS)
    assert all(st.rth("STD", tf) == pytest.approx(ffseed.depth_for(tf) * intraday.LONG_MARGIN, rel=0.05) for tf in THIN_TFS)
    assert _named("STD", listed=listed) == [] and intraday.load_depth()["60"]["STD"] == ask[2].isoformat()
    assert (stats["long"]["fill"], stats["long"]["written"]) == (1, 1) and "whole" not in stats["long"]


def test_a_derived_series_that_lost_rows_is_not_taken_for_one_that_thin():
    daily = _sessions(date(2019, 1, 2), FRI)                                     # three bars every day: 15m / 30m cover the view
    st, calls = LongStore({"LOS": daily}), []
    for t in sorted(st.rows[("LOS", "60")])[:-10]:
        del st.rows[("LOS", "60")][t]                                            # ten of its 60m buckets are left
    stats = _run(st, thin_provider(calls, {"LOS": daily}), syms=("LOS",))
    (ask,) = [c for c in calls if c[1] == "15"]
    # its 15m rows make a quarter as many buckets at the least: some 1,665 days, where ten rows ask for all there are
    assert stats["long"].get("fill") == 1 and daily[0] < ask[2] < date(2021, 1, 1)


def test_an_earlier_companys_rows_are_never_stored_and_beside_them_no_name_is_earned():
    old = _sessions(date(2019, 2, 1), date(2019, 6, 3), 5)
    st, calls = LongStore({"REU": SPARSE}), []
    stats = _run(st, thin_provider(calls, {"REU": old + SPARSE}), syms=("REU",))
    assert ("REU", "15", FAR, FRI) in calls                                   # asked from before the listing on purpose
    assert all(_first_day(st, "REU", tf) == LISTED for tf in THIN_TFS)       # and none of the 2019 rows kept
    assert _named("REU") == [] and stats["long"]["earlier"] == 1
    # the years that pass do not name it either, and it is not asked again
    assert all(date.fromisoformat(intraday.load_depth()[tf]["REU"]) > FAR + timedelta(days=360) for tf in THIN_TFS)
    calls.clear()
    MON = date(2026, 11, 23)
    stats = _run(st, thin_provider(calls, {"REU": old + SPARSE + (MON,)}), syms=("REU",), asof=MON)
    assert ("REU", "15", FRI, MON) in calls and stats["long"]["asked_before"] == 1


@pytest.mark.parametrize("kind, alone", [("fill", False), ("whole", True)])
def test_a_copy_that_earned_no_name_is_recorded_a_year_inside_the_servers_reach(kind, alone):
    # it traded from the first days the server still reads: a fill of all of it, and a whole one beside an older row
    days = _sessions(FAR + timedelta(days=8), FRI, 7)
    older = () if kind == "fill" else _sessions(FAR, FAR + timedelta(days=5))[:1]
    st, calls = LongStore({"FST": days}, alone=alone), []
    stats = _run(st, thin_provider(calls, {"FST": older + days}), syms=("FST",))
    assert stats["long"][kind] == stats["long"]["written"] == 1 and _first_day(st, "FST", "60") == days[0]
    line = FAR + timedelta(days=intraday.LONG_NO_CLAIM_DAYS)
    assert all(intraday.load_depth()[tf]["FST"] == line.isoformat() for tf in THIN_TFS)
    # recorded from its first day, the next weeks alone would have made a name of it
    assert all(_named("FST", asof=FRI + timedelta(days=n), listed=days[0]) == [] for n in (0, 30, 364))


@pytest.mark.parametrize("tf", THIN_TFS)
def test_an_older_row_already_in_this_store_costs_the_name(tf):
    st, calls = LongStore({"OLD": SPARSE}), []
    st.put("OLD", tf, thin((date(2019, 2, 1),), tf))
    stats = _run(st, thin_provider(calls, {"OLD": SPARSE}), syms=("OLD",))
    assert _named("OLD") == [] and stats["long"]["earlier"] == 1 and stats["long"]["written"] == 1


def test_a_row_the_store_did_not_take_costs_that_series_and_its_derived_ones_the_name():
    st, calls = LongStore({"LST": SPARSE}, drop={("LST", "60", et(SPARSE[3], 10, 30))}), []
    stats = _run(st, thin_provider(calls, {"LST": SPARSE}), syms=("LST",))
    assert _named("LST") == ["15", "30"] and stats["long"]["unproven"] == 1
    st, calls = LongStore({"LST": SPARSE}, drop={("LST", "15", et(SPARSE[3], 11, 0))}), []
    stats = _run(st, thin_provider(calls, {"LST": SPARSE}), syms=("LST",))
    assert _named("LST") == [] and stats["long"]["unproven"] == 3


def test_a_hole_in_the_vendors_intraday_is_counted_and_the_span_starts_after_it():
    hole = tuple(d for d in SPARSE if not date(2024, 6, 1) <= d <= date(2024, 8, 1))
    st, calls = LongStore({"HOL": SPARSE}), []                                   # the daily traded through those weeks
    stats = _run(st, thin_provider(calls, {"HOL": hole}), syms=("HOL",))
    after = min(d for d in hole if d > date(2024, 8, 1))
    assert {n[2] for n in st.notes if n[1] in THIN_TFS} == {et(after, 10, 0)}    # the first bar after the hole
    assert stats["long"]["hole"] == 3 and stats["long"]["written"] == 1


# ---- an answer that cannot be used leaves the night as it was --------------------------------------------------------

def _night_without(days):
    """The same night with the long ask off: (its rows, its spans, its depth record)."""
    st, calls = LongStore({"THN": days}), []
    _run(st, thin_provider(calls, {"THN": days}), long="0")
    return st.rows, st.spans, intraday.load_depth()


@pytest.mark.parametrize("why", ["basis", "split", "price", "unreadable"])
def test_a_refused_answer_is_cut_back_to_the_nights_own_days(why):
    want = _night_without(SPARSE)
    st, calls = LongStore({"THN": SPARSE}), []
    more = {}
    if why == "basis":                                        # the oldest stored bars are on another price basis
        more["oldest_bars"] = lambda s, t, lo: [dict(b, o=b["o"] * 10) for b in st.oldest(s, t, lo)]
    elif why == "split":
        more["unapplied"] = lambda s, rows: [("2024-06-03", 2.0)]
    elif why == "price":
        st.closes["THN"] = {d: c * 2 for d, c in st.closes["THN"].items()}
    else:
        more["oldest_bars"] = lambda s, t, lo: (_ for _ in ()).throw(RuntimeError("store down"))
    stats = _run(st, thin_provider(calls, {"THN": SPARSE}), **more)
    assert sorted(calls) == [("THN", "15", FAR, FRI), ("THN", "5", THU, FRI)]            # one request, as every night
    assert (st.rows, st.spans, intraday.load_depth()) == want                         # nothing older taken, or recorded
    assert stats["long"][why] == 1 and "written" not in stats["long"]
    assert all(stats["tfs"][tf]["done"] == 1 for tf in ffseed.GATED_TFS)                 # and the night's proof stands
    calls.clear()
    _run(st, thin_provider(calls, {"THN": SPARSE}))
    assert ("THN", "15", FAR, FRI) in calls                                           # asked again, never given up


@pytest.mark.parametrize("why", ["failed", "incomplete"])
def test_an_ask_that_failed_or_was_not_read_to_its_end_is_followed_by_the_nights_own(why):
    want = _night_without(SPARSE)
    st, calls = LongStore({"THN": SPARSE}), []
    whole = thin_provider(calls, {"THN": SPARSE})

    def fetch(sym, tf, frm, to):
        rows = whole(sym, tf, frm, to)
        if frm == FAR and why == "failed":
            raise RuntimeError("provider down")
        return list(rows) if frm == FAR else rows
    stats = _run(st, fetch)
    assert sorted(calls) == [("THN", "15", FAR, FRI), ("THN", "15", THU, FRI), ("THN", "5", THU, FRI)]
    assert (st.rows, st.spans, intraday.load_depth()) == want
    assert stats["long"][why] == 1 and stats["requests"] == 3 and stats["tfs"]["15"]["failed"] == 0


# ---- after it --------------------------------------------------------------------------------------------------------

def test_a_series_grown_past_a_packs_depth_keeps_its_quiet_weeks_proven(monkeypatch):
    for tf in ffseed.GATED_TFS:
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "200")            # 120 rows before the long ask, 290 after
    later = date(2026, 12, 8)                                                    # its next trade: 18 days on
    for keep in (True, False):
        st, calls = LongStore({"THN": SPARSE}), []
        _run(st, thin_provider(calls, {"THN": SPARSE}))
        assert all(st.count("THN", tf) > 200 for tf in THIN_TFS)
        if not keep:                                                             # control: without the record's own entry
            led = intraday.load_depth()
            del led[intraday.LONG]
            intraday.save_depth(led)
        st.daily["THN"].append(later)
        st.notes.clear()
        _run(st, thin_provider(calls, {"THN": SPARSE + (later,)}), asof=later, long="0")     # (off again: still kept)
        quiet = [intraday.covered(st.proven("THN", tf), et(FRI, 14, 0), et(later, 10, 0)) for tf in THIN_TFS]
        assert quiet == [keep] * 3


def test_a_later_nights_record_never_shortens_the_long_one():
    st, calls = LongStore({"THN": SPARSE}), []
    _run(st, thin_provider(calls, {"THN": SPARSE}))
    st.spans.clear()                                                             # a repair voided its spans
    calls.clear()
    MON, floor = date(2026, 11, 23), date(2024, 6, 3)
    st.daily["THN"].append(MON)
    _run(st, thin_provider(calls, {"THN": SPARSE + (MON,)}), asof=MON, floor=floor, named=lambda s, t: True)
    (ask,) = [c for c in calls if c[1] == "15"]
    assert floor <= ask[2] < MON - timedelta(days=400)                           # the span re-ask, from inside the years held
    assert all(intraday.load_depth()[tf]["THN"] == FAR.isoformat() for tf in THIN_TFS)


# ---- when it is not made ---------------------------------------------------------------------------------------------

def test_off_and_dry_the_requests_the_writes_and_the_records_are_exactly_as_before(monkeypatch):
    monkeypatch.delenv("FFSEED_INTRADAY_LONG", raising=False)
    assert intraday.long_mode() == "0"
    got = {}
    for mode in ("0", "dry", None):
        st, calls = LongStore({"THN": SPARSE}), []
        kw = st.long_kw(thin_provider(calls, {"THN": SPARSE}))
        kw.pop("long") if mode is None else kw.update(long=mode)                 # None: the switch decides
        stats = intraday.complete_session(FRI, ["THN"], **kw)
        got[mode] = (sorted(calls), st.rows, st.spans, intraday.load_depth())
        assert ("THN", "15", THU, FRI) in calls and len(calls) == 2
        long = stats.pop("long", None)
        assert (long is None) if mode != "dry" else (long["whole"], long["mode"], long["names"]) == (1, "dry", {"whole": ["THN"]})
    assert got["0"] == got["dry"] == got[None]
    monkeypatch.setenv("FFSEED_INTRADAY_LONG", "1")
    assert intraday.long_mode() == "1"
    st, calls = LongStore({"THN": SPARSE}), []
    kw = st.long_kw(thin_provider(calls, {"THN": SPARSE}))
    kw.pop("long")
    intraday.complete_session(FRI, ["THN"], **kw)
    assert ("THN", "15", FAR, FRI) in calls


@pytest.mark.parametrize("case", ["no-depth-yet", "pre-open", "no-15m-depth", "no-spans", "named", "covered", "no-daily",
                                  "first-day-later"])
def test_only_a_short_unnamed_series_given_its_depth_request_is_asked(case):
    st, calls = LongStore({"THN": SPARSE}), []
    more = {}
    if case == "no-depth-yet":                                                   # its ordinary depth request comes first
        led = intraday.load_depth()
        del led["60"]["THN"]
        intraday.save_depth(led)
    elif case == "pre-open":
        more["depth"] = {"5": 0, "15": 0}
    elif case == "no-15m-depth":                                                 # the 5m one keeps the record loaded
        more["depth"] = {"5": 365, "15": 0}
    elif case == "named":
        more["named"] = lambda s, t: True
    elif case == "covered":
        more["view_rows"] = lambda s, t: intraday.LONG_VIEW_ROWS
    elif case == "no-daily":
        more["facts_of"] = lambda s: None
    elif case == "first-day-later":                                              # its 60m tail is another company's
        st.closes["THN"] = {FRI: st.closes["THN"][FRI]}
        st.put("THN", "15", thin((FRI,), "15"))
        st.put("THN", "30", bars_fetch._resample_derived("30", thin((FRI,), "15")))
        for tf in THIN_TFS:
            st.note("THN", tf, _day0(GIVEN), _hi())                              # (proven: no span re-ask either)
    kw = st.long_kw(thin_provider(calls, {"THN": SPARSE}), **more)
    if case == "no-spans":
        kw["spans"] = False
    intraday.complete_session(FRI, ["THN"], **kw)
    assert FAR not in [c[2] for c in calls]
    assert ("THN", "15", GIVEN if case == "no-depth-yet" else THU, FRI) in calls


def test_under_one_rule_for_a_derived_bar_there_is_no_15m_request_to_lengthen(monkeypatch):
    monkeypatch.setattr(bars_fetch, "derive_mode", lambda: "on")
    st, calls = LongStore({"THN": SPARSE}), []
    intraday.complete_session(FRI, ["THN"], **dict(st.long_kw(thin_provider(calls, {"THN": SPARSE})), derive=lambda s, tf, t: []))
    assert {c[1] for c in calls} == {"5"} and FAR not in [c[2] for c in calls]


def test_the_nights_long_asks_are_bounded_by_count_and_by_time(monkeypatch):
    days = {"AAA": SPARSE, "BBB": SPARSE}
    monkeypatch.setenv("FFSEED_INTRADAY_LONG_ASKS", "1")
    st, calls = LongStore(days), []
    stats = _run(st, thin_provider(calls, days), syms=("AAA", "BBB"))
    assert sorted(c for c in calls if c[1] == "15") == [("AAA", "15", FAR, FRI), ("BBB", "15", THU, FRI)]
    assert (stats["long"]["whole"], stats["long"]["budget"]) == (1, 1)
    monkeypatch.delenv("FFSEED_INTRADAY_LONG_ASKS")
    assert intraday.long_asks_per_night() == 1500
    monkeypatch.setattr(intraday, "SPAN_ASK_SHARE", 0.0)                         # the first part of the pass is over
    ticks = iter(range(100000))
    st, calls = LongStore(days), []
    stats = _run(st, thin_provider(calls, days), syms=("AAA", "BBB"), clock=lambda: float(next(ticks)) / 100)
    assert FAR not in [c[2] for c in calls] and stats["long"]["budget"] == 2


def test_a_session_already_proven_is_asked_again_only_for_a_long_ask():
    st, calls = LongStore({"THN": SPARSE}), []
    _run(st, thin_provider(calls, {"THN": SPARSE}), long="0")
    calls.clear()
    stats = _run(st, thin_provider(calls, {"THN": SPARSE}))                      # a rebuild of the session, now armed
    assert calls == [("THN", "15", FAR, FRI)] and stats["tfs"]["5"]["current"] == 1
    assert _named("THN") == list(THIN_TFS) and all(stats["tfs"][tf]["done"] == 1 for tf in THIN_TFS)


# ---- the plan --------------------------------------------------------------------------------------------------------

def _facts(days, alone=True, judged=date.max):
    return intraday.LongFacts(min(days), {d: 1.0 for d in days}, alone, judged)


def _plan(days, held, **facts):
    return intraday.plan_long(FRI, held, max(GIVEN, min(days)), _facts(days, **facts), 3200)


def test_the_slowest_series_decides_how_far_a_fill_reaches():
    seen = sum(1 for d in STEADY if d >= GIVEN)
    for held, n in (({"15": 500, "60": 400}, 400), ({"15": 400}, 400), ({"30": 500}, 500)):
        plan, why = _plan(STEADY, held)
        back = sum(1 for d in STEADY if d >= plan.start)
        assert why == plan.kind == "fill" and plan.start == plan.first
        assert back == -(-1250 * seen // n)                                      # a pack and a quarter at that rate


@pytest.mark.parametrize("days, held, facts, want", [
    (SPARSE, {"15": 120}, {}, ("whole", FAR, LISTED)),
    (SPARSE, {"15": 120}, {"alone": False}, "earlier_company"),                  # no name to earn and no view to fill
    (_sessions(date(2010, 1, 4), FRI, 20), {"15": 60}, {}, "older_listing"),     # listed before the server's own reach
    (_sessions(FAR + timedelta(days=6), FRI, 10), {"15": 90}, {}, "older_listing"),
    (_sessions(FAR + timedelta(days=8), FRI, 10), {"15": 90}, {}, "whole"),
    (SPARSE, {"15": 0, "30": 3}, {}, "no_rows"),                                 # no rate to plan from
])
def test_a_whole_history_is_asked_only_where_a_name_can_be_earned(days, held, facts, want):
    plan, why = _plan(days, held, **facts)
    assert (tuple(plan) == want if isinstance(want, tuple) else why == want)
    assert (plan is None) == (want in ("earlier_company", "older_listing", "no_rows"))


def test_where_no_name_can_be_earned_the_whole_history_is_asked_only_if_it_covers_a_view():
    days = _sessions(date(2021, 1, 4), FRI, 3)
    seen, n = sum(1 for d in days if d >= GIVEN), 230
    assert n * len(days) / seen >= 750 and 1250 * seen / n > len(days)           # a view, and not a full pack
    plan, why = _plan(days, {"60": n}, alone=False)
    assert (why, plan.start, plan.first) == ("fill", days[0], days[0])
    assert _plan(days, {"60": 140}, alone=False) == (None, "earlier_company")


def test_a_silent_stretch_newer_than_every_record_of_the_company_is_not_asked_across():
    gap = tuple(d for d in SPARSE if not date(2025, 3, 3) <= d <= date(2025, 4, 10))
    after = min(d for d in gap if d > date(2025, 4, 10))
    assert _plan(gap, {"15": 120}, judged=after)[1] == "whole"                   # judged since it ended
    assert _plan(gap, {"15": 120}, judged=after - timedelta(days=1)) == (None, "listing_unknown")
    assert _plan(gap, {"15": 120}, judged=None) == (None, "listing_unknown")
    assert _plan(SPARSE, {"15": 120}, judged=None)[1] == "whole"                 # no such stretch: nothing to judge
    # a fill that stays on this side of the stretch does not cross it
    steady = tuple(d for d in STEADY if not date(2020, 3, 2) <= d <= date(2020, 5, 1))
    plan, why = _plan(steady, {"15": 414}, judged=None)
    assert why == "fill" and plan.start > date(2020, 5, 1)


def test_the_price_check():
    rows, closes = thin(SPARSE, "15"), {d: thin((d,), "15")[-1]["c"] for d in SPARSE}
    assert intraday.closes_agree(rows, closes) and intraday.closes_agree(list(reversed(rows)), closes)
    assert intraday.closes_agree(rows, {d: c * 1.05 for d, c in closes.items()})           # a closing auction's distance
    assert not intraday.closes_agree(rows, {d: c * 2 for d, c in closes.items()})
    # a split applied on one side only: every session before it is off, whether most of the series or its oldest few
    for cut in (SPARSE[len(SPARSE) // 2], SPARSE[intraday.LONG_OLDEST]):
        assert not intraday.closes_agree(rows, {d: c * (2 if d < cut else 1) for d, c in closes.items()}), cut
    assert not intraday.closes_agree(rows, {}) and not intraday.closes_agree([], closes)    # nothing to compare
    # only the regular session's last bar is the close
    assert intraday.closes_agree(rows + [bar(et(d, 17, 0), 99.0) for d in SPARSE], closes)


def test_the_hole_check_answers_as_it_did_before_it_was_made_faster():
    def before(lo, hi, held, traded):
        pts, out = [lo - 1] + sorted(t for t in held if lo <= t <= hi) + [hi + 1], None
        for a, b in zip(pts, pts[1:]):
            if b - a > bars_fetch._SPLICE_GAP_S and any(
                    intraday.day_bounds(d)[0] > a and intraday.day_bounds(d)[1] <= b for d in traded):
                out = b
        return out
    rnd, seen = random.Random(1229), set()
    for _ in range(300):
        days = [FRI - timedelta(days=rnd.randrange(0, 200)) for _ in range(rnd.randrange(0, 12))]
        held = [et(d, rnd.randrange(4, 20), 0) for d in days]
        traded = [FRI - timedelta(days=rnd.randrange(-3, 203)) for _ in range(rnd.randrange(0, 6))]
        lo, hi = _day0(FRI - timedelta(days=200)), _hi()
        got = intraday.traded_gap_end(lo, hi, held, traded)
        assert got == before(lo, hi, held, traded)
        seen.add("none" if got is None else "end" if got == hi + 1 else "row")
    assert seen == {"none", "end", "row"}


def test_the_view_is_the_apps_own_number():
    src = (Path(__file__).resolve().parents[1] / "app/src/data/barStore/coverRows.js").read_text(encoding="utf-8")
    assert int(re.search(r"export const COVER_ROWS = (\d+)", src).group(1)) == intraday.LONG_VIEW_ROWS
    assert min(intraday.serve_reach_days(tf) for tf in THIN_TFS) == 3200
    assert intraday.LONG_DAILY_READ > sum(1 for i in range(3200) if ffseed.is_trading_day(FRI - timedelta(days=i)))


# ---- end to end: the real store, the real pass, the real build --------------------------------------------------------

def _daily(days) -> list:
    return [{"t": d.isoformat(), "o": 10.0, "h": 10.5, "l": 9.5, "c": thin((d,), "15")[-1]["c"], "v": 50000} for d in days]


OTHER = _sessions(date(2019, 2, 1), date(2019, 6, 3), 5)                        # an earlier company's days


@pytest.fixture
def real(store, monkeypatch):
    """The real store as the earlier passes left it: ZZLNG and ZZREU, listed in 2023 and thin, their 400 days given and
    proven; under ZZREU the vendor still answers another company's 2019 bars."""
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    bars_fetch._proven_cache.clear()
    intraday.save_depth({tf: {s: GIVEN.isoformat() for s in ("ZZLNG", "ZZREU")} for tf in ffseed.GATED_TFS})
    held = [d for d in SPARSE if GIVEN <= d <= THU]
    for sym in ("ZZLNG", "ZZREU"):
        bs.put_bars(sym, "D", _daily(SPARSE), date_tf=True)
        for tf in ffseed.GATED_TFS:
            rows = thin(held, tf) if tf in ("5", "15") else bars_fetch._resample_derived(tf, thin(held, "15"))
            bs.put_bars(sym, tf, rows)
            bars_fetch.note_provider_span(sym, tf, _day0(GIVEN), _hi(THU))
    yield
    bars_fetch._proven_cache.clear()


def _pack(tf: str, sym: str):
    """(named whole, its first day, its bars) of `sym` in the pack the build makes of the store."""
    tr = fmt.read_trailer(ffseed.build_tf(tf, [sym], FRI, "BLONG")[0])
    e = tr["symbols"][sym]
    return sym in set(tr.get("rth_whole") or ()), datetime.fromtimestamp(e[3], ET).date(), e[2]


def _real_pass(calls, long):
    days = {"ZZLNG": SPARSE, "ZZREU": OTHER + SPARSE}
    return intraday.complete_session(FRI, sorted(days), fetch=thin_provider(calls, days), n_workers=1, now=AFTER,
                                     depth=DEPTH, spans=True, long=long)


def test_end_to_end_the_pack_names_the_thin_ticker_and_never_the_reused_one(real):
    calls = []
    _real_pass(calls, "0")
    first = min(d for d in SPARSE if d >= GIVEN)
    for tf in THIN_TFS:                                                         # the defect: short and unnamed
        assert _pack(tf, "ZZLNG") == (False, first, _rth([d for d in SPARSE if d >= GIVEN])), tf
    stats = _real_pass(calls, "1")
    assert (stats["long"]["whole"], stats["long"]["written"], stats["long"]["earlier"]) == (2, 2, 1), json.dumps(stats["long"])
    for tf in THIN_TFS:
        assert _pack(tf, "ZZLNG") == (True, LISTED, _rth(SPARSE)), tf
        assert _pack(tf, "ZZREU") == (False, LISTED, _rth(SPARSE)), tf         # the current company's rows, and no claim
        served, read = ffseed.store_read("ZZLNG", tf, 1200)                    # the serve path draws the same series
        assert read == len(served) == 3 * len(SPARSE), tf
    assert _pack("5", "ZZLNG")[1] == first                                     # 5m: not asked further than before


def test_the_facts_come_from_the_served_daily_and_the_symbol_tables(real, monkeypatch):
    from api.services import bars_series_start, bars_symbol_since
    f = intraday.long_facts("ZZLNG")
    made = date.fromisoformat(bars_series_start._doc()["generated"][:10])
    assert (f.first, len(f.closes), f.alone, f.judged) == (LISTED, len(SPARSE), True, made)
    assert f.closes[FRI] == pytest.approx(thin((FRI,), "15")[-1]["c"])
    # an earlier company's daily in this store: the served daily leaves it out, and the ticker is not alone
    bs.put_bars("ZZREU", "D", _daily(OTHER), date_tf=True)
    g = intraday.long_facts("ZZREU")
    assert (g.first, g.alone) == (LISTED, False)
    # the tables: a later first day of the current run or company
    late = SPARSE[40]
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: late.isoformat())
    f = intraday.long_facts("ZZLNG")
    assert (f.first, min(f.closes), f.alone) == (late, late, False)
    monkeypatch.setattr(bars_symbol_since, "since_of", lambda s: None)
    monkeypatch.setattr(bars_series_start, "start_of", lambda s: (LISTED.isoformat(), _day0(LISTED)))
    assert intraday.long_facts("ZZLNG").alone is False                          # the table names it: never alone
    assert intraday.long_facts("ZZNONE") is None


def test_a_silent_stretch_is_judged_by_the_table_and_by_a_listing_answer_taken_since(monkeypatch):
    """`bars_series_start.judged_by`: the later of the day the reused-symbol table was made and the day of the saved
    listing answer, while the daily's cutoff reads a listing day."""
    from api.services import bars_sanitize, bars_series_start, split_known
    assert bars_series_start.SILENT_DAYS == bars_sanitize._GAP_MIN_DAYS
    made = date.fromisoformat(bars_series_start._doc()["generated"][:10])
    later, early = made + timedelta(days=40), made - timedelta(days=40)
    answers = {"ZZJA": ("2023-03-01", later), "ZZJB": ("2023-03-01", early), "ZZJC": (None, later), "ZZJE": ("2023-03-01", later)}

    def known(s):
        if s not in answers:
            return {"listed": [], "meta": None, "at": 0.0}
        ipo, day = answers[s]
        return {"listed": [], "meta": {"ipo": ipo, "splits": [], "spinoffs": []}, "at": float(et(day, 12, 0))}
    monkeypatch.setattr(split_known, "known", known)
    # a failed ask leaves the cutoff without the listing day for a while, whatever the file holds
    bars_sanitize._META_CACHE.set(bars_sanitize._META_KEY.format("ZZJE"), {"ipo": None, "splits": []}, ttl=600)
    want = {"ZZJA": later, "ZZJB": made, "ZZJC": made, "ZZJD": made, "ZZJE": made}
    assert {s: bars_series_start.judged_by(s) for s in want} == want
    monkeypatch.setattr(bars_series_start, "_doc", lambda: {})
    assert bars_series_start.judged_by("ZZJD") is None and bars_series_start.judged_by("ZZJA") == later

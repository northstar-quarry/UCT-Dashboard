"""SPANS (api/services/ffseed_intraday.py, 2026-12-23): the intraday pass notes the provider's no-trade stretches it
proved, so a thin series' pack copy is no longer cut at one.

The defect (measured 2026-12-23 on the worker's store, build 20261222T0754Z): a pack's intraday copy is the serve path's
read of the store, CUT at the newest gap of over 7 days nothing proves empty (`bars_fetch._contiguous_tail`). The pass
never noted a span, so 1,802 of the 1,803 short, unnamed ext copies at 5m (1,694 of 1,916 at 60m) were cut while the store
held the series whole behind the gap (IDACU 60m: 1 row packed, 142 stored). A cut copy proves nothing, so it was never
named whole and every typed switch to it waited on the network.

What is pinned:
  * end to end on the real store, pass and build: a young series' copy is packed WHOLE (every stored row) and named
    `rth_whole` by the existing depth proof once the pass proved its gap; the same series without SPANS stays cut and
    unnamed; a series with older history (listed before its depth request began) is uncut but NOT named; an earlier
    company's rows behind the series' current-company floor never reach the copy;
  * the span: only from an answer read to its end (`CompleteAnswer`), only once every row of it inside the span is read
    back from the store, never before the floor (no floor: no span), only for a series short of a pack's depth; the
    derived 30m / 60m carry the base's span only when this pass noted it;
  * the re-ask: a short series not yet inside one standing span is asked once from its first stored day, never across
    a listed split (an unreadable list counts as one), bounded per night by count and by time; once proven, the next
    night asks from the stored tail's day again; a vendor fault notes nothing;
  * off (the default): requests, writes and stats exactly as before;
  * the range read says `complete` only when every page said OK and none was left (never at the page cap);
  * the build reads the store's spans while SPANS is armed (`ffseed_parallel.take_state`).
"""
import json
import time
from datetime import date, datetime, timedelta

import pytest

from api.services import bars_fetch, bars_sqlite as bs, ffseed, ffseed_format as fmt
from api.services import ffseed_intraday as intraday
from tests.test_ffseed_intraday import (  # noqa: F401 -- the autouse offline fixture, the real-store fixture, helpers
    AFTER, ET, FRI, THU, FakeStore, _Body, _private_and_offline, bar, et, store,
)

D1, D2 = date(2026, 10, 1), date(2026, 10, 2)          # the series' first sessions; then 48 days without a trade
FLOOR = date(2026, 9, 1)
TIMES = ((10, 0), (11, 0), (14, 0))                    # three regular-session prints a trading day (on every grid)


def thin(days, tf: str) -> list:
    """Three prints on each of `days`, priced by the day alone (a later answer opens every stored bar at its stored open)."""
    return [bar(et(d, h, m), 10.0 + (d.toordinal() % 10) / 100) for d in days for h, m in TIMES]


def thin_provider(calls: list, days_of: dict, *, complete=True, fail=()):
    """The vendor's aggregates of a thin series: three prints on each of its days in the range, read to the end
    (`CompleteAnswer`) unless `complete` is False (a plain list: rows, and no statement about the rest)."""
    def fetch(sym, tf, frm, to):
        calls.append((sym, tf, frm, to))
        if sym in fail:
            raise RuntimeError("provider down")
        rows = thin([d for d in days_of[sym] if frm <= d <= to], tf)
        return intraday.CompleteAnswer(rows) if complete else rows
    return fetch


class SpanStore(FakeStore):
    """FakeStore with the span reads and write: first rows, the read-back, and a span list per series."""

    def __init__(self, drop=()):
        super().__init__()
        self.spans, self.notes, self.drop = {}, [], set(drop)
        self.daily = {}                                  # {sym: [ET days the vendor's daily shows traded]}

    def daily_traded(self, sym, a, b):
        return [d for d in self.daily.get(sym, DAYS) if a <= d <= b]

    def put(self, sym, tf, rows, checked_at=0.0):
        rows = [b for b in rows if (sym, tf, int(b["t"])) not in self.drop]      # a row the store refuses
        return super().put(sym, tf, rows, checked_at)

    def first_ts(self, sym, tf):
        held = self.rows.get((sym, tf))
        return min(held) if held else None

    def held_keys(self, sym, tf, lo, hi):
        return {t for t in self.rows.get((sym, tf), {}) if lo <= t <= hi}

    def proven(self, sym, tf):
        return list(self.spans.get((sym, tf), []))

    def note(self, sym, tf, lo, hi):
        self.notes.append((sym, tf, lo, hi))
        got = sorted(self.spans.get((sym, tf), []) + [(lo, hi)])
        merged = []
        for a, b in got:
            if merged and a <= merged[-1][1] + 1:
                merged[-1] = (merged[-1][0], max(merged[-1][1], b))
            else:
                merged.append((a, b))
        self.spans[(sym, tf)] = merged

    def span_kw(self, fetch, floor=FLOOR, split=False, **more):
        return self.kw(fetch, spans=True, span_floor=lambda s: None if floor is None else intraday.day_bounds(floor)[0],
                       held_keys=self.held_keys, first_ts=self.first_ts, proven=self.proven, note_span=self.note,
                       split_listed=lambda s, a, b: split, daily_traded=self.daily_traded, **more)


def seed(st: SpanStore, sym: str, days) -> None:
    """What earlier passes left: the thin series' rows through Thursday, at every timeframe."""
    for tf in ("5", "15"):
        st.put(sym, tf, thin(days, tf))
    for tf in ("30", "60"):
        st.put(sym, tf, bars_fetch._resample_derived(tf, thin(days, "15")))


DAYS = (D1, D2, THU, FRI)


def _day0(d: date) -> int:
    return intraday.day_bounds(d)[0]


def _hi(d: date = FRI) -> int:
    return intraday.day_bounds(d)[1] - 1


# ---- the span and the re-ask (an in-memory store) ------------------------------------------------------------------

def test_a_short_series_cut_by_an_old_gap_is_asked_once_from_its_first_row_and_every_timeframe_is_spanned():
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["THN"], **st.span_kw(thin_provider(calls, {"THN": DAYS})))
    # the ONE request a night per provider timeframe, from the first stored day instead of the tail's
    assert sorted(calls) == [("THN", "15", D1, FRI), ("THN", "5", D1, FRI)]
    assert all(stats["tfs"][tf]["span_ask"] == 1 for tf in ("5", "15"))
    # the provider's stretch, from 00:00 of the first day asked to the as-of day's end, at every timeframe
    assert sorted(st.notes) == sorted(("THN", tf, _day0(D1), _hi()) for tf in ("5", "15", "30", "60"))
    assert all(stats["tfs"][tf]["spanned"] == 1 and stats["tfs"][tf]["done"] == 1 for tf in ffseed.GATED_TFS)
    # proven once: the next session's request begins on the stored tail's day again, and its span extends the one held
    MON = date(2026, 11, 23)
    calls.clear()
    stats = intraday.complete_session(MON, ["THN"], **dict(st.span_kw(thin_provider(calls, {"THN": DAYS + (MON,)})),
                                                           now=float(et(MON, 20, 30))))
    assert sorted(calls) == [("THN", "15", FRI, MON), ("THN", "5", FRI, MON)]
    assert all(stats["tfs"][tf]["span_ask"] == 0 for tf in ("5", "15"))
    assert all(st.spans[("THN", tf)] == [(_day0(D1), _hi(MON))] for tf in ffseed.GATED_TFS)


def test_off_the_pass_asks_writes_and_counts_exactly_as_before():
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    kw = st.span_kw(thin_provider(calls, {"THN": DAYS}))
    kw["spans"] = False
    stats = intraday.complete_session(FRI, ["THN"], **kw)
    assert sorted(calls) == [("THN", "15", THU, FRI), ("THN", "5", THU, FRI)]
    assert st.notes == [] and "spanned" not in stats["tfs"]["5"] and "span_ask" not in stats["tfs"]["15"]


def test_the_default_is_off_and_the_switch_arms_it(monkeypatch):
    monkeypatch.delenv("FFSEED_INTRADAY_SPANS", raising=False)
    assert intraday.spans_enabled() is False
    monkeypatch.setenv("FFSEED_INTRADAY_SPANS", "1")
    assert intraday.spans_enabled() is True
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    kw = st.span_kw(thin_provider(calls, {"THN": DAYS}))
    kw.pop("spans")                                  # the switch decides
    intraday.complete_session(FRI, ["THN"], **kw)
    assert ("THN", "5", D1, FRI) in calls and st.notes


def test_an_answer_not_read_to_its_end_proves_no_span():
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["THN"], **st.span_kw(thin_provider(calls, {"THN": DAYS}, complete=False)))
    assert st.notes == []
    assert all(stats["tfs"][tf]["done"] == 1 for tf in ffseed.GATED_TFS)       # the rows are still written and proven
    assert all(stats["tfs"][tf]["span_unproven"] == 1 for tf in ("5", "15"))
    assert all(stats["tfs"][tf]["span_incomplete"] == 1 for tf in ("5", "15"))      # counted as such: the arming probe


def test_a_row_the_store_did_not_take_leaves_that_series_unspanned_and_its_derived_ones_too():
    st, calls = SpanStore(drop={("THN", "15", et(D2, 11, 0))}), []
    seed(st, "THN", (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["THN"], **st.span_kw(thin_provider(calls, {"THN": DAYS})))
    assert sorted(n[1] for n in st.notes) == ["5"]
    assert stats["tfs"]["15"]["span_unproven"] == 1 and stats["tfs"]["60"]["spanned"] == 0


def test_no_floor_no_span_and_no_wider_request():
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["THN"], **st.span_kw(thin_provider(calls, {"THN": DAYS}), floor=None))
    assert sorted(calls) == [("THN", "15", THU, FRI), ("THN", "5", THU, FRI)]
    assert st.notes == [] and stats["tfs"]["5"]["span_unproven"] == 1


def test_a_span_never_begins_before_the_floor_and_the_rows_behind_it_stay_unproven():
    st, calls = SpanStore(), []
    seed(st, "REU", (D1, D2, THU))                   # D1 / D2: an earlier company's rows under the symbol
    intraday.complete_session(FRI, ["REU"], **st.span_kw(thin_provider(calls, {"REU": DAYS}), floor=THU))
    assert sorted(calls) == [("REU", "15", THU, FRI), ("REU", "5", THU, FRI)]      # nothing asked before the floor
    assert {(n[2], n[3]) for n in st.notes} == {(_day0(THU), _hi())}
    # the gap between the earlier rows and the floor is in no span: the serve read stays cut there
    assert not any(intraday.covered(st.proven("REU", tf), et(D2, 14, 0), et(THU, 10, 0)) for tf in ffseed.GATED_TFS)


def test_a_depth_request_reaching_before_the_floor_is_spanned_from_the_floor():
    st, calls = SpanStore(), []
    seed(st, "DEP", (D1, D2, THU))                   # D1: before the floor (an earlier company's rows)
    kw = st.span_kw(thin_provider(calls, {"DEP": DAYS}), floor=D2)
    kw["depth"] = {"5": 60, "15": 60}                # the depth request asks from before the floor
    intraday.complete_session(FRI, ["DEP"], **kw)
    start = FRI - timedelta(days=60)
    assert sorted(calls) == [("DEP", "15", start, FRI), ("DEP", "5", start, FRI)]
    assert {(n[2], n[3]) for n in st.notes} == {(_day0(D2), _hi())}
    assert not any(intraday.covered(st.proven("DEP", tf), et(D1, 14, 0), et(D2, 10, 0)) for tf in ffseed.GATED_TFS)


def _all_sessions(a: date, b: date) -> list:
    out, d = [], a
    while d <= b:
        if ffseed.is_trading_day(d):
            out.append(d)
        d += timedelta(days=1)
    return out


def test_a_long_gap_the_daily_shows_traded_is_a_vendor_hole_and_the_span_starts_after_it():
    # the vendor's DAILY has bars on every session of the 48 days the intraday answer has none: a hole in its intraday
    # aggregates, not a no-trade stretch. The span starts at the first row after the hole; the copy stays cut there.
    st, calls = SpanStore(), []
    st.daily["HOL"] = _all_sessions(D1, FRI)
    seed(st, "HOL", (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["HOL"], **st.span_kw(thin_provider(calls, {"HOL": DAYS})))
    assert ("HOL", "5", D1, FRI) in calls                                   # asked, as without the daily
    assert {(n[2], n[3]) for n in st.notes} == {(et(THU, 10, 0), _hi())}     # never over the hole
    # found at the provider timeframes; the derived 30m / 60m carry the base's span, which already starts after it
    assert [stats["tfs"][tf]["span_hole"] for tf in ffseed.GATED_TFS] == [1, 1, 0, 0]
    assert not any(intraday.covered(st.proven("HOL", tf), et(D2, 14, 0), et(THU, 10, 0)) for tf in ffseed.GATED_TFS)


def test_one_traded_day_inside_the_gap_is_enough_and_a_daily_read_that_fails_notes_nothing():
    st, calls = SpanStore(), []
    st.daily["HOL"] = list(DAYS) + [date(2026, 10, 28)]
    seed(st, "HOL", (D1, D2, THU))
    intraday.complete_session(FRI, ["HOL"], **st.span_kw(thin_provider(calls, {"HOL": DAYS})))
    assert {(n[2], n[3]) for n in st.notes} == {(et(THU, 10, 0), _hi())}
    st2, calls = SpanStore(), []
    seed(st2, "HOL", (D1, D2, THU))
    kw = st2.span_kw(thin_provider(calls, {"HOL": DAYS}))
    kw["daily_traded"] = lambda s, a, b: (_ for _ in ()).throw(RuntimeError("daily unreadable"))
    stats = intraday.complete_session(FRI, ["HOL"], **kw)
    assert st2.notes == [] and stats["tfs"]["5"]["span_unproven"] == 1


@pytest.mark.parametrize("traded, want", [
    ((), None),                                                    # no daily: nothing to contradict
    ((D1, D2, THU, FRI), None),                                    # traded only on the rows' own days
    ((date(2026, 10, 28),), "thu"),                                # a whole traded day inside the long gap
    ((date(2026, 11, 18),), "thu"),                                # the day before the first row after it
    ((date(2026, 10, 5), date(2026, 11, 10)), "thu"),              # two in the one gap: the same cut
    ((FRI + timedelta(days=3),), None),                            # outside the span
])
def test_the_hole_check_reads_only_whole_traded_days_inside_a_long_gap(traded, want):
    lo, hi = _day0(D1), _hi()
    held = [et(d, h, m) for d in (D1, D2, THU, FRI) for h, m in TIMES]
    got = intraday.traded_gap_end(lo, hi, held, traded)
    assert got == ({"thu": et(THU, 10, 0)}[want] if want else None)


def test_the_hole_check_ignores_gaps_the_serve_path_never_cuts_at_and_a_hole_at_the_end_leaves_no_span():
    day = lambda d: [et(d, 10, 0)]                                  # noqa: E731
    lo, hi = _day0(date(2026, 11, 2)), _hi(date(2026, 11, 20))
    # a 4-day gap holding a traded day: shorter than the splice gap, never cut at, never asked about
    assert intraday.traded_gap_end(lo, hi, day(date(2026, 11, 2)) + day(date(2026, 11, 6)) + day(date(2026, 11, 20)),
                                   [date(2026, 11, 4)]) is None
    # the stored rows end 12 days before the span does and the daily traded in between: no span at all
    assert intraday.traded_gap_end(lo, hi, day(date(2026, 11, 2)) + day(date(2026, 11, 6)),
                                   [date(2026, 11, 12)]) == hi + 1
    # two holes: the span starts after the NEWER one
    assert intraday.traded_gap_end(lo, hi, day(date(2026, 11, 2)) + day(date(2026, 11, 11)) + day(date(2026, 11, 20)),
                                   [date(2026, 11, 5), date(2026, 11, 16)]) == et(date(2026, 11, 20), 10, 0)
    # before the first row: the span's own first day counts, the first row's day does not
    assert intraday.traded_gap_end(lo, hi, day(date(2026, 11, 13)) + day(date(2026, 11, 20)),
                                   [date(2026, 11, 2)]) == et(date(2026, 11, 13), 10, 0)
    assert intraday.traded_gap_end(lo, hi, day(date(2026, 11, 13)) + day(date(2026, 11, 20)),
                                   [date(2026, 11, 13)]) is None


def test_a_listed_split_in_the_range_holds_the_re_ask_back_and_an_unreadable_list_counts_as_one(monkeypatch):
    st, calls = SpanStore(), []
    seed(st, "SPL", (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["SPL"], **st.span_kw(thin_provider(calls, {"SPL": DAYS}), split=True))
    assert sorted(calls) == [("SPL", "15", THU, FRI), ("SPL", "5", THU, FRI)]
    assert stats["tfs"]["5"]["span_basis"] == 1 and stats["tfs"]["5"]["span_ask"] == 0
    # tonight's own answer still proves its own stretch
    assert {(n[2], n[3]) for n in st.notes} == {(_day0(THU), _hi())}
    from api.services import split_known
    monkeypatch.setattr(split_known, "known", lambda sym: (_ for _ in ()).throw(RuntimeError("unreadable")))
    assert intraday.split_in_window("SPL", D1, FRI, on_error=True) is True
    assert intraday.split_in_window("SPL", D1, FRI) is False                  # every other caller: as before


def test_the_nights_re_asks_are_bounded_by_count(monkeypatch):
    monkeypatch.setenv("FFSEED_INTRADAY_SPAN_ASKS", "1")
    st, calls = SpanStore(), []
    for s in ("AAA", "BBB"):
        seed(st, s, (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["AAA", "BBB"], **st.span_kw(thin_provider(calls, {"AAA": DAYS, "BBB": DAYS})))
    assert sorted(c for c in calls if c[1] == "5") == [("AAA", "5", D1, FRI), ("BBB", "5", THU, FRI)]
    assert stats["tfs"]["5"]["span_ask"] == 1 and stats["tfs"]["5"]["span_budget"] == 1


def test_the_nights_re_asks_start_only_in_the_first_part_of_the_pass(monkeypatch):
    monkeypatch.setattr(intraday, "SPAN_ASK_SHARE", 0.0)
    ticks = iter(range(1000))
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["THN"], **st.span_kw(thin_provider(calls, {"THN": DAYS}),
                                                                  clock=lambda: float(next(ticks))))
    assert sorted(calls) == [("THN", "15", THU, FRI), ("THN", "5", THU, FRI)]
    assert stats["tfs"]["5"]["span_budget"] == 1


def test_a_series_deep_enough_is_neither_re_asked_nor_spanned(monkeypatch):
    for tf in ffseed.GATED_TFS:
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "3")               # 9 stored rows: deep enough
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    intraday.complete_session(FRI, ["THN"], **st.span_kw(thin_provider(calls, {"THN": DAYS})))
    assert sorted(calls) == [("THN", "15", THU, FRI), ("THN", "5", THU, FRI)]
    assert st.notes == []


def test_a_vendor_fault_notes_nothing():
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    stats = intraday.complete_session(FRI, ["THN"], **st.span_kw(thin_provider(calls, {"THN": DAYS}, fail={"THN"})))
    assert st.notes == [] and stats["tfs"]["5"]["failed"] == 1 and stats["tfs"]["5"]["spanned"] == 0


def test_a_derived_series_is_spanned_only_from_its_bases_span_of_this_pass():
    st, calls = SpanStore(), []
    seed(st, "THN", (D1, D2, THU))
    # the 15m answer is not read to its end: 30m / 60m have no base span to carry, whatever the 5m proved
    def fetch(sym, tf, frm, to):
        got = thin_provider(calls, {"THN": DAYS})(sym, tf, frm, to)
        return list(got) if tf == "15" else got
    stats = intraday.complete_session(FRI, ["THN"], **st.span_kw(fetch))
    assert sorted(n[1] for n in st.notes) == ["5"]
    assert stats["tfs"]["30"]["spanned"] == 0 and stats["tfs"]["60"]["spanned"] == 0


# ---- the range read says when it was read to its end ---------------------------------------------------------------

_ROW = {"t": et(FRI, 10, 0) * 1000, "o": 1, "h": 1, "l": 1, "c": 1, "v": 5}


@pytest.mark.parametrize("bodies, complete", [
    ([{"status": "OK", "resultsCount": 1, "results": [_ROW]}], True),
    ([{"status": "OK", "results": [_ROW], "next_url": "https://x/n?c=1"}, {"status": "OK", "results": [_ROW]}], True),
    ([{"status": "DELAYED", "results": [_ROW]}], False),
    ([{"status": "OK", "results": [_ROW], "next_url": "https://x/n?c=1"}, {"status": "ERROR", "results": [_ROW]}], False),
    ([{"results": [_ROW]}], False),
    ([{"status": "OK", "results": [_ROW], "next_url": "https://x/n?c=1"}] * 60, False),      # the page cap: more left
])
def test_only_an_answer_read_to_its_end_is_a_complete_one(monkeypatch, bodies, complete):
    from tests.test_ffseed_intraday import _REAL_FETCH as real
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: _Body(*bodies))
    got = real("ZZ", "5", THU, FRI)
    assert len(got) == len(bodies) and isinstance(got, intraday.CompleteAnswer) is complete
    facts = {}
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: _Body(*bodies))
    bars_fetch._fetch_intraday_range("ZZ", "5", "2026-11-19", "2026-11-20", raise_errors=True, facts=facts)
    assert facts["complete"] is complete
    facts = {}
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: _Body(bodies[0], RuntimeError("429")))
    if len(bodies) > 1:
        with pytest.raises(RuntimeError):
            bars_fetch._fetch_intraday_range("ZZ", "5", "2026-11-19", "2026-11-20", raise_errors=True, facts=facts)
        assert facts["complete"] is False


# ---- the build reads the store's spans while SPANS is armed ---------------------------------------------------------

def test_the_build_reads_the_stores_spans_while_spans_are_armed(monkeypatch):
    from api.services import ffseed_onemin_depth, ffseed_parallel, proven_span_store
    monkeypatch.setattr(ffseed_onemin_depth, "enabled", lambda: False)
    monkeypatch.setattr(proven_span_store, "snapshot", lambda: {"vspan_ZZ_15": [(1, 2)]})
    monkeypatch.delenv("FFSEED_INTRADAY_SPANS", raising=False)
    assert "vspan_ZZ_15" not in ffseed_parallel.take_state([])["proofs"]
    monkeypatch.setenv("FFSEED_INTRADAY_SPANS", "1")
    assert ffseed_parallel.take_state([])["proofs"]["vspan_ZZ_15"] == [(1, 2)]


def _stored_span(sym: str, tf: str, days) -> None:
    bs.put_bars(sym, tf, thin(days, tf))
    bars_fetch.note_provider_span(sym, tf, _day0(days[0]), _hi(days[-1]))      # memory AND store, as the pass does


def test_while_spans_are_armed_the_build_takes_the_stores_spans_as_the_authority(store, monkeypatch):
    # R2 of the #6116 review: a row deleted inside a span between the pass and the build voids the store's copy (its
    # `n`); the memory copy, never voided, must not let the build splice across the hole
    from api.services import ffseed_onemin_depth, ffseed_parallel
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    monkeypatch.setenv("FFSEED_INTRADAY_SPANS", "1")
    monkeypatch.setattr(ffseed_onemin_depth, "enabled", lambda: False)
    bars_fetch._proven_cache.clear()
    try:
        _stored_span("KEEP", "15", DAYS)
        _stored_span("LOST", "15", DAYS)
        bars_fetch._proven_cache.set("vspan_MEMO_15", [(_day0(D1), _hi())], ttl=3600)   # a span the store never took
        bs._conn().execute("DELETE FROM ohlcv WHERE ticker='LOST' AND tf='15' AND ts=?", (et(D2, 11, 0),))
        bs._conn().commit()
        assert bars_fetch._proven_cache.get("vspan_LOST_15")                 # memory still holds it
        proofs = ffseed_parallel.take_state([])["proofs"]
        assert proofs.get("vspan_KEEP_15") == [(_day0(D1), _hi())]             # control: a standing span is read
        assert "vspan_LOST_15" not in proofs and "vspan_MEMO_15" not in proofs
        # frozen in a build, the deleted row's series is cut at its gap again: no splice
        from api.services import bars_sanitize
        tok = bars_sanitize.frozen.set({"meta": {}, "proofs": proofs, "at": time.time()})
        try:
            assert bars_fetch.proven_spans("LOST", "15") == []
            assert bars_fetch.proven_spans("KEEP", "15") == [(_day0(D1), _hi())]
        finally:
            bars_sanitize.frozen.reset(tok)
        # SPANS off (the 1m top-up armed alone): the merge stands exactly as #5984 shipped it
        monkeypatch.setenv("FFSEED_INTRADAY_SPANS", "0")
        monkeypatch.setattr(ffseed_onemin_depth, "enabled", lambda: True)
        assert "vspan_MEMO_15" in ffseed_parallel.take_state([])["proofs"]
    finally:
        bars_fetch._proven_cache.clear()


def test_the_targeted_rollback_passes_over_the_intraday_spans_and_keeps_the_1m_ones(store, monkeypatch):
    from api.services import proven_span_store
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    bars_fetch._proven_cache.clear()
    try:
        for tf in ("1", "5", "60"):
            proven_span_store.record("RBK", tf, _day0(D1), _hi())
        monkeypatch.delenv("BARS_PROVEN_SPAN_IGNORE_TFS", raising=False)
        assert {k for k in proven_span_store.snapshot() if k.startswith("vspan_RBK")} == {
            "vspan_RBK_1", "vspan_RBK_5", "vspan_RBK_60"}
        monkeypatch.setenv("BARS_PROVEN_SPAN_IGNORE_TFS", "5,15,30,60")
        assert {k for k in proven_span_store.snapshot() if k.startswith("vspan_RBK")} == {"vspan_RBK_1"}
        assert proven_span_store.spans("RBK", "5") == [] and proven_span_store.spans("RBK", "1") == [(_day0(D1), _hi())]
        n = bs._conn().execute("SELECT COUNT(*) FROM proven_span WHERE ticker='RBK'").fetchone()[0]
        assert n == 3                                                          # nothing deleted: unset it to read them
    finally:
        bars_fetch._proven_cache.clear()


# ---- end to end: the real store, the real pass, the real build ------------------------------------------------------

def _daily(days) -> list:
    return [{"t": d.isoformat(), "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.25, "v": 50000} for d in days]


def _sessions(a: date, b: date) -> list:
    out, d = [], a
    while d <= b:
        if ffseed.is_trading_day(d):
            out.append(d)
        d += timedelta(days=1)
    return out


@pytest.fixture
def real(store, monkeypatch):
    """The real store with persisted spans, a depth record a year back for every series (the earlier depth requests),
    and four symbols as the earlier passes left them: through Thursday, cut by 48 days without an intraday bar (for
    ZZHOLE the vendor's daily traded through them: a hole in its intraday aggregates)."""
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    bars_fetch._proven_cache.clear()
    began = (FRI - timedelta(days=400)).isoformat()
    intraday.save_depth({tf: {s: began for s in ("ZZON", "ZZOFF", "ZZOLD", "ZZHOLE")} for tf in ffseed.GATED_TFS})
    for sym, days in (("ZZON", DAYS), ("ZZOFF", DAYS), ("ZZOLD", (date(2020, 3, 2),) + DAYS),
                      ("ZZHOLE", _sessions(D1, FRI))):        # ZZHOLE: the vendor's daily traded through the gap
        bs.put_bars(sym, "D", _daily(days), date_tf=True)
        for tf in ("5", "15"):
            bs.put_bars(sym, tf, thin((D1, D2, THU), tf))
        for tf in ("30", "60"):
            bs.put_bars(sym, tf, bars_fetch._resample_derived(tf, thin((D1, D2, THU), "15")))
    yield
    bars_fetch._proven_cache.clear()


def _pack(tf: str, syms) -> dict:
    data, st = ffseed.build_tf(tf, list(syms), FRI, "BSPAN")
    tr = fmt.read_trailer(data)
    return {"stats": st, "rth_whole": set(tr.get("rth_whole") or ()),
            "first": {s: datetime.fromtimestamp(e[3], ET).date() for s, e in tr["symbols"].items()},
            "bars": {s: e[2] for s, e in tr["symbols"].items()}}


def test_end_to_end_a_young_series_is_packed_whole_and_named_while_the_same_series_without_spans_stays_cut(real):
    calls = []
    fetch = thin_provider(calls, {s: DAYS for s in ("ZZON", "ZZOFF", "ZZOLD", "ZZHOLE")})
    intraday.complete_session(FRI, ["ZZOFF"], fetch=fetch, n_workers=1, now=AFTER, depth={}, spans=False)
    stats = intraday.complete_session(FRI, ["ZZON", "ZZOLD", "ZZHOLE"], fetch=fetch, n_workers=1, now=AFTER, depth={},
                                      spans=True)
    assert ("ZZON", "15", D1, FRI) in calls and ("ZZOFF", "15", THU, FRI) in calls
    assert ("ZZHOLE", "15", D1, FRI) in calls and stats["tfs"]["15"]["span_hole"] == 1
    for tf in ffseed.GATED_TFS:
        p = _pack(tf, ("ZZON", "ZZOFF", "ZZOLD", "ZZHOLE"))
        # the same answer over a stretch the vendor's daily shows traded (a hole): cut there and unnamed, as without SPANS
        assert p["first"]["ZZHOLE"] == THU and "ZZHOLE" not in p["rth_whole"], tf
        # without SPANS: cut at the 48 days without a trade, a copy of Thursday on, no name
        assert p["first"]["ZZOFF"] == THU and "ZZOFF" not in p["rth_whole"], tf
        # with SPANS: every stored row, from the listing, and the depth record's LISTING proof names it whole
        assert p["first"]["ZZON"] == D1 and p["bars"]["ZZON"] == p["bars"]["ZZOFF"] + 6, tf
        assert "ZZON" in p["rth_whole"], tf
        # older history than the depth request reached (listed 2020): uncut, and NOT named, but at 5m, where the depth
        # request began before the serve path's own reach (REACH: the server serves no older 5m either)
        assert p["first"]["ZZOLD"] == D1 and ("ZZOLD" in p["rth_whole"]) is (tf == "5"), tf
    # the spans are in the store: a restart between the pass and the build keeps them
    from api.services import proven_span_store
    assert intraday.covered(proven_span_store.spans("ZZON", "60"), et(D2, 14, 0), et(THU, 10, 0))


def test_end_to_end_an_earlier_companys_rows_behind_the_floor_never_reach_the_copy(real, monkeypatch):
    from api.services import bars_series_start
    start = bars_series_start.start_of
    monkeypatch.setattr(bars_series_start, "start_of",
                        lambda s: (THU.isoformat(), _day0(THU)) if str(s).upper() == "ZZON" else start(s))
    calls = []
    intraday.complete_session(FRI, ["ZZON"], fetch=thin_provider(calls, {"ZZON": DAYS}), n_workers=1, now=AFTER,
                              depth={}, spans=True)
    assert ("ZZON", "15", THU, FRI) in calls                       # never asked before its current company
    for tf in ffseed.GATED_TFS:
        p = _pack(tf, ("ZZON",))
        assert p["first"]["ZZON"] == THU and "ZZON" not in p["rth_whole"], tf

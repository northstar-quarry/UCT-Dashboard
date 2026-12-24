"""THIN HOLES (api/services/ffseed_intraday.py, 2026-12-24, FFSEED_SPAN_THIN_HOLES): a long gap in a thin series' intraday
whose only traded days are under the thin-day limit (`thin_day_shares`, 1,000 shares) is not a vendor hole, so the span
the pass notes is not cut there and the pack copy is not cut either.

The defect (measured 2026-12-24 on the worker's store, build 20261224T0754Z, the first night of SPANS): 1,168 of the 1,175
short unnamed ext copies at 5m were still cut, nearly all at a span that starts AT the cut (span_hole). In a sample of 129,
97 had no gap but ones whose traded days were all under 1,000 shares (AAEQ 5m: 9-, 10-, 12-share days with no 5m bar).

What is pinned:
  * armed, a gap whose daily days are all under the limit is spanned whole (`span_thin` counts it); a gap holding one day
    at or over the limit is a hole exactly as before; with two long gaps, the span starts after the newest HEAVY one;
  * off (the default), the thin-day limit at 0, or SPANS off: spans and stats exactly as before;
  * the heavy-days read is the store's daily at or over the limit (the real store);
  * end to end (real store, pass, build): armed, the thin series' copy holds EVERY stored row and the existing LISTING
    proof names it whole; a named copy is never short of the store's rows; off, it stays cut and unnamed; a heavy hole stays
    cut and unnamed armed.
"""
from datetime import date, datetime, timedelta

import pytest

from api.services import bars_fetch, bars_sqlite as bs, ffseed, ffseed_format as fmt
from api.services import ffseed_intraday as intraday
from tests.test_ffseed_intraday import (  # noqa: F401 -- the autouse offline fixture, the real-store fixture, helpers
    AFTER, ET, FRI, THU, _private_and_offline, et, store,
)
from tests.test_ffseed_intraday_spans import (
    D1, D2, DAYS, SpanStore, _all_sessions, _hi, seed, thin, thin_provider,
)


def _pass(st: SpanStore, sym: str, *, thin_holes, heavy, days=DAYS, **more):
    calls = []
    kw = st.span_kw(thin_provider(calls, {sym: days}))
    kw.update(more)
    kw["daily_heavy"] = lambda s, a, b: [d for d in heavy if a <= d <= b]
    return intraday.complete_session(FRI, [sym], thin_holes=thin_holes, **kw), calls


def _thin_gap_store(sym: str = "THN") -> SpanStore:
    st = SpanStore()
    st.daily[sym] = _all_sessions(D1, FRI)          # the daily printed every session of the 48-day gap...
    seed(st, sym, (D1, D2, THU))
    return st


def test_armed_a_gap_traded_only_under_the_limit_is_spanned_whole():
    st = _thin_gap_store()
    stats, calls = _pass(st, "THN", thin_holes=True, heavy=list(DAYS))       # ...but only the rows' own days were heavy
    assert ("THN", "5", D1, FRI) in calls
    assert {(n[2], n[3]) for n in st.notes} == {(intraday.day_bounds(D1)[0], _hi())}
    for tf in ffseed.GATED_TFS:
        assert intraday.covered(st.proven("THN", tf), et(D2, 14, 0), et(THU, 10, 0)), tf
    # counted per series where the rule let a span stand further back: the derived 30m / 60m carry the base's span,
    # whose own read-back meets the same thin gap
    assert [stats["tfs"][tf]["span_thin"] for tf in ffseed.GATED_TFS] == [1, 1, 1, 1]
    assert [stats["tfs"][tf]["span_hole"] for tf in ffseed.GATED_TFS] == [0, 0, 0, 0]       # no hole is left


def test_armed_one_heavy_day_inside_the_gap_is_still_a_hole():
    st = _thin_gap_store()
    stats, _ = _pass(st, "THN", thin_holes=True, heavy=list(DAYS) + [date(2026, 10, 28)])
    assert {(n[2], n[3]) for n in st.notes} == {(et(THU, 10, 0), _hi())}
    assert stats["tfs"]["5"]["span_thin"] == 0 and stats["tfs"]["5"]["span_hole"] == 1
    assert not any(intraday.covered(st.proven("THN", tf), et(D2, 14, 0), et(THU, 10, 0)) for tf in ffseed.GATED_TFS)


def test_armed_with_two_long_gaps_the_span_starts_after_the_newest_heavy_one():
    mid = date(2026, 10, 26)                         # D2 -> mid: 24 days, mid -> THU: 24 days
    days = (D1, D2, mid, THU, FRI)
    st = SpanStore()
    st.daily["TWO"] = _all_sessions(D1, FRI)
    seed(st, "TWO", (D1, D2, mid, THU))
    stats, _ = _pass(st, "TWO", thin_holes=True, heavy=list(days) + [date(2026, 10, 12)], days=days)
    # the newer gap traded only thin: no hole there; the older one traded heavy on 10-12: the span starts after it
    assert {(n[2], n[3]) for n in st.notes} == {(et(mid, 10, 0), _hi())}
    assert stats["tfs"]["5"]["span_thin"] == 1
    # off: the newest gap (thin) cuts, as before
    st2 = SpanStore()
    st2.daily["TWO"] = _all_sessions(D1, FRI)
    seed(st2, "TWO", (D1, D2, mid, THU))
    _pass(st2, "TWO", thin_holes=False, heavy=list(days) + [date(2026, 10, 12)], days=days)
    assert {(n[2], n[3]) for n in st2.notes} == {(et(THU, 10, 0), _hi())}


@pytest.mark.parametrize("how", ["off", "default", "limit0", "no-spans"])
def test_off_spans_and_stats_exactly_as_before(how, monkeypatch):
    monkeypatch.delenv("FFSEED_SPAN_THIN_HOLES", raising=False)
    ref = _thin_gap_store()
    ref_stats, ref_calls = _pass(ref, "THN", thin_holes=False, heavy=list(DAYS))
    st = _thin_gap_store()
    flag = {"off": False, "default": None, "limit0": True, "no-spans": True}[how]
    if how == "limit0":
        monkeypatch.setenv("FFSEED_THIN_DAY_SHARES", "0")
    more = {"spans": False} if how == "no-spans" else {}
    stats, calls = _pass(st, "THN", thin_holes=flag, heavy=list(DAYS), **more)
    if how == "no-spans":
        assert st.notes == [] and "span_thin" not in stats["tfs"]["5"]
        return
    assert st.notes == ref.notes and calls == ref_calls
    for tf in stats["tfs"]:
        assert "span_thin" not in stats["tfs"][tf], tf
        assert {k: v for k, v in stats["tfs"][tf].items()} == ref_stats["tfs"][tf], tf


def test_the_switch_arms_it_and_only_1_does(monkeypatch):
    monkeypatch.delenv("FFSEED_SPAN_THIN_HOLES", raising=False)
    assert intraday.span_thin_holes_enabled() is False
    for v, want in (("1", True), ("0", False), ("true", False), (" 1 ", True)):
        monkeypatch.setenv("FFSEED_SPAN_THIN_HOLES", v)
        assert intraday.span_thin_holes_enabled() is want, v
    monkeypatch.setenv("FFSEED_SPAN_THIN_HOLES", "1")
    st = _thin_gap_store()
    stats, _ = _pass(st, "THN", thin_holes=None, heavy=list(DAYS))
    assert stats["tfs"]["5"]["span_thin"] == 1


def _daily_rows(vol_of) -> list:
    return [{"t": d.isoformat(), "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.25, "v": vol_of(d)} for d in _all_sessions(D1, FRI)]


def test_the_heavy_days_read_is_the_stores_daily_at_or_over_the_limit(store):
    vols = {date(2026, 10, 5): 999, date(2026, 10, 6): 1000, date(2026, 10, 7): 0}
    bs.put_bars("ZZV", "D", _daily_rows(lambda d: vols.get(d, 12)), date_tf=True)
    a, b = date(2026, 10, 1), date(2026, 10, 9)
    assert intraday._daily_traded("ZZV", a, b, min_shares=1000) == [date(2026, 10, 6)]
    assert date(2026, 10, 7) not in intraday._daily_traded("ZZV", a, b)            # no volume: never traded
    assert intraday._daily_traded("ZZV", a, b) == [d for d in _all_sessions(a, b) if vols.get(d, 12) > 0]


# ---- end to end: the real store, the real pass, the real build ------------------------------------------------------

@pytest.fixture
def real(store, monkeypatch):
    """The real store with persisted spans and a depth record 400 days back. ZZTHIN: its daily printed odd lots (12
    shares) on every session of the 48-day gap, heavy (50,000) on the rows' own days. ZZHEAVY: the same, but one
    session inside the gap printed 5,000 shares."""
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    bars_fetch._proven_cache.clear()
    began = (FRI - timedelta(days=400)).isoformat()
    intraday.save_depth({tf: {s: began for s in ("ZZTHIN", "ZZHEAVY")} for tf in ffseed.GATED_TFS})
    for sym, extra in (("ZZTHIN", {}), ("ZZHEAVY", {date(2026, 10, 28): 5000})):
        bs.put_bars(sym, "D", _daily_rows(lambda d, extra=extra: 50000 if d in DAYS else extra.get(d, 12)),
                    date_tf=True)
        for tf in ("5", "15"):
            bs.put_bars(sym, tf, thin((D1, D2, THU), tf))
        for tf in ("30", "60"):
            bs.put_bars(sym, tf, bars_fetch._resample_derived(tf, thin((D1, D2, THU), "15")))
    yield
    bars_fetch._proven_cache.clear()


def _pack(tf: str, syms) -> dict:
    data, _ = ffseed.build_tf(tf, list(syms), FRI, "BTHIN")
    tr = fmt.read_trailer(data)
    return {"rth_whole": set(tr.get("rth_whole") or ()),
            "first": {s: datetime.fromtimestamp(e[3], ET).date() for s, e in tr["symbols"].items()},
            "bars": {s: e[2] for s, e in tr["symbols"].items()}}


def _rth_rows(sym: str, tf: str) -> int:
    return sum(1 for (t,) in bs._conn().execute("SELECT ts FROM ohlcv WHERE ticker=? AND tf=?", (sym, tf))
               if ffseed.is_rth_bar(int(t)))


@pytest.mark.parametrize("armed", [True, False])
def test_end_to_end_armed_the_thin_series_is_packed_whole_and_named_and_a_heavy_hole_stays_cut(real, monkeypatch, armed):
    monkeypatch.setenv("FFSEED_SPAN_THIN_HOLES", "1" if armed else "0")
    calls = []
    fetch = thin_provider(calls, {s: DAYS for s in ("ZZTHIN", "ZZHEAVY")})
    stats = intraday.complete_session(FRI, ["ZZTHIN", "ZZHEAVY"], fetch=fetch, n_workers=1, now=AFTER, depth={},
                                      spans=True)
    assert stats["tfs"]["15"]["span_hole"] == (1 if armed else 2)               # armed: ZZHEAVY's alone
    assert stats["tfs"]["15"].get("span_thin", 0) == (1 if armed else 0)
    for tf in ffseed.GATED_TFS:
        p = _pack(tf, ("ZZTHIN", "ZZHEAVY"))
        # a heavy day inside the gap: a hole either way, cut at Thursday and unnamed
        assert p["first"]["ZZHEAVY"] == THU and "ZZHEAVY" not in p["rth_whole"], tf
        if armed:
            # every stored regular-session row, from the listing, named whole by the depth record's LISTING proof
            assert p["first"]["ZZTHIN"] == D1 and "ZZTHIN" in p["rth_whole"], tf
        else:
            assert p["first"]["ZZTHIN"] == THU and "ZZTHIN" not in p["rth_whole"], tf
        # ⛔ A COPY NAMED WHOLE IS NEVER SHORT: it holds every regular-session row the store has of the series
        for s in p["rth_whole"]:
            assert p["bars"][s] == _rth_rows(s, tf), (tf, s)



# ---- review of #6404 (F1-F3): the gap that runs to the window's end, the limit's exact boundary at the pass ---------

def _end_store() -> SpanStore:
    """The series' rows stop on D2: from there to the window's end (Friday) the store holds nothing, and the daily printed
    every session of it (`traded_gap_end` returns hi + 1: under the old rule, no span at all)."""
    st = SpanStore()
    st.daily["END"] = _all_sessions(D1, FRI)
    seed(st, "END", (D1, D2))
    return st


def test_f1_a_thin_gap_running_to_the_windows_end_is_spanned_armed_and_left_unspanned_off():
    st = _end_store()
    stats, _ = _pass(st, "END", thin_holes=False, heavy=[D1, D2], days=(D1, D2))
    assert st.notes == [] and stats["tfs"]["5"]["span_hole"] == 1 and stats["tfs"]["5"]["span_unproven"] == 1
    st = _end_store()
    stats, _ = _pass(st, "END", thin_holes=True, heavy=[D1, D2], days=(D1, D2))
    assert {(n[1], n[2], n[3]) for n in st.notes if n[1] in ("5", "15")} == {
        (tf, intraday.day_bounds(D1)[0], _hi()) for tf in ("5", "15")}
    assert stats["tfs"]["5"]["span_thin"] == 1 and stats["tfs"]["5"]["span_hole"] == 0
    assert intraday.covered(st.proven("END", "5"), et(D2, 14, 0), _hi())


def test_f3_a_heavy_day_on_the_windows_last_day_still_cuts_a_gap_running_to_the_end():
    st = _end_store()
    stats, _ = _pass(st, "END", thin_holes=True, heavy=[D1, D2, FRI], days=(D1, D2))
    assert st.notes == []                                                  # no span, exactly as before
    assert stats["tfs"]["5"]["span_hole"] == 1 and stats["tfs"]["5"]["span_thin"] == 0


@pytest.mark.parametrize("shares, hole", [(999, False), (1000, True)])
def test_f2_at_the_pass_a_day_of_exactly_the_limit_is_heavy_and_one_share_under_is_thin(store, monkeypatch, shares, hole):
    # the pass's own heavy read (the real store's daily, `_daily_traded` at the thin-day limit): no injected reads
    monkeypatch.setenv("BARS_PROVEN_SPAN_PERSIST", "1")
    monkeypatch.delenv("FFSEED_THIN_DAY_SHARES", raising=False)
    bars_fetch._proven_cache.clear()
    try:
        intraday.save_depth({tf: {"ZZEDGE": (FRI - timedelta(days=400)).isoformat()} for tf in ffseed.GATED_TFS})
        gap_day = date(2026, 10, 28)
        bs.put_bars("ZZEDGE", "D", _daily_rows(lambda d: 50000 if d in DAYS else (shares if d == gap_day else 12)),
                    date_tf=True)
        for tf in ("5", "15"):
            bs.put_bars("ZZEDGE", tf, thin((D1, D2, THU), tf))
        for tf in ("30", "60"):
            bs.put_bars("ZZEDGE", tf, bars_fetch._resample_derived(tf, thin((D1, D2, THU), "15")))
        stats = intraday.complete_session(FRI, ["ZZEDGE"], fetch=thin_provider([], {"ZZEDGE": DAYS}), n_workers=1,
                                          now=AFTER, depth={}, spans=True, thin_holes=True)
        assert stats["tfs"]["5"]["span_hole"] == (1 if hole else 0)
        assert stats["tfs"]["5"]["span_thin"] == (0 if hole else 1)
        p = _pack("5", ("ZZEDGE",))
        assert p["first"]["ZZEDGE"] == (THU if hole else D1)
        assert ("ZZEDGE" in p["rth_whole"]) is (not hole)
    finally:
        bars_fetch._proven_cache.clear()

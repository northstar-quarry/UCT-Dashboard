"""The daily bars BEHIND the as-of session (api/services/ffseed_preopen.py, THE DAILY BARS BEHIND THE SESSION).

The defect this pins (device packs of build 20261219T0241Z against `/api/bars`): daily volumes bars-api had served final
for days were still the first, pre-final read in the worker's store, so in every pack built from it: HYG D 11-25
53,403,693 where bars-api served 54,243,694 (its row last changed 11-26 01:53Z), XOM D 12-09 11.77M against 12.21M,
AKAM D 12-09 6.49M against 6.62M. The pre-open pass read the daily bar of the as-of session alone, and the pack
reconcile never publishes D, so a session behind it kept its first read for good.

What is pinned:
  * a past session's daily bar the vendor now answers other than the store holds is read again (one read per symbol over
    the span of its differing sessions), written, and the main build is published again: the next D pack carries it;
  * the vendor decides: a session whose whole-market answer equals our row is neither read nor written, even when the
    span read around it answers another value for it;
  * never another price basis (open / close beyond 0.5%), never a session the store holds no bar of;
  * at most `d_back_max()` symbols a night, the most traded first; off with FFSEED_PREOPEN_D_BACK=0.
Synthetic data; the real bars.db (a private file), a stand-in bucket, no vendor.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

import pytest

from api.services import bars_sqlite as bs, ffseed, massive
from api.services import ffseed_format as fmt
from api.services import ffseed_preopen as pre
from tests.test_ffseed_intraday import FRI, SAT, THU, WED, et, _private_and_offline, store  # noqa: F401
from tests.test_ffseed_preopen import SYM, _loop_at, world  # noqa: F401

TUE = date(2026, 11, 17)
FIRST_READ = {TUE: 400_000, WED: 500_000, THU: 600_000}      # each session's daily volume as the night read it


def _bar(d: date, v: int, k: float = 1.0) -> dict:
    return {"t": d.isoformat(), "o": 100.0 * k, "h": 101.0 * k, "l": 99.0 * k, "c": 100.5 * k, "v": v}


def _seed(sym: str = SYM, first=FIRST_READ, k: float = 1.0) -> None:
    bs.put_bars(sym, "D", [_bar(d, v, k) for d, v in sorted(first.items())], date_tf=True)


def _stored_v(d: date, sym: str = SYM):
    ymd = int(d.strftime("%Y%m%d"))
    rows = bs.get_bars_before(sym, "D", 1, ymd)
    return int(rows[-1][5]) if rows and int(rows[-1][0]) == ymd else None


def _vendor(monkeypatch, grouped: dict, span: dict, calls: list, fri_v=None):
    """The vendor: `grouped` {date: {sym: volume}} (the whole-market read), `span` {sym: {date: volume}} (a symbol's
    daily read over a span; a date it does not name answers the grouped volume). Friday answers the world's bar."""
    def whole(day_iso, adjusted=False):
        d = date.fromisoformat(day_iso)
        calls.append(("grouped", d))
        if d == FRI:
            return {SYM: {"o": 100.0, "h": 101.0, "l": 99.0, "c": 100.5, "v": float(fri_v or 200_000)}}
        return {s: {"o": 100.0, "h": 101.0, "l": 99.0, "c": 100.5, "v": float(v)} for s, v in grouped.get(d, {}).items()}

    def daily(sym, frm_iso, to_iso):
        lo, hi = date.fromisoformat(frm_iso), date.fromisoformat(to_iso)
        calls.append(("span", sym, lo, hi))
        out, d = [], lo
        while d <= hi:
            v = span.get(sym, {}).get(d, grouped.get(d, {}).get(sym))
            if v is not None and ffseed.is_trading_day(d):
                ms = int(datetime(d.year, d.month, d.day, tzinfo=ffseed.ET).timestamp()) * 1000
                out.append({"t": ms, "o": 100.0, "h": 101.0, "l": 99.0, "c": 100.5, "v": v})
            d += timedelta(days=1)
        return out
    monkeypatch.setattr(massive, "get_grouped_daily_ohlcv", whole)
    monkeypatch.setattr(massive, "get_agg_bars", daily)


def _run(symbols, max_n=None):
    notes = []
    st = pre.daily_back(FRI, symbols, take=lambda: None, stop_at=float("inf"),
                        note=lambda sym, tf, diff: notes.append((sym, tf, [str(b["t"]) for b, _r in diff])))
    return st, notes


def test_a_daily_volume_finalised_after_the_nights_read_reaches_the_store_and_the_next_d_pack(world, monkeypatch):
    """HYG D 11-25: bars-api serves the final volume, the worker's store (and so every pack) held the first read."""
    w = world
    monkeypatch.setenv("FFSEED_PREOPEN_D_BACK", "3")
    monkeypatch.setenv("FFSEED_ETH_ENABLED", "0")           # the main packs alone
    _seed()
    data, _st = ffseed.build_tf("D", [SYM], FRI, "B0")
    assert next(b for b in fmt.read_served(data, SYM) if b["t"] == WED.isoformat())["v"] == 500_000, \
        "the night's pack holds the first read"
    calls = []
    _vendor(monkeypatch, {TUE: {SYM: 400_000}, WED: {SYM: 540_000}, THU: {SYM: 600_000}}, {}, calls)
    _loop_at(monkeypatch, w, float(et(SAT, 2, 5)))
    assert _stored_v(WED) == 540_000, "the finalised daily volume reached the worker's store"
    assert (_stored_v(TUE), _stored_v(THU)) == (400_000, 600_000), "the sessions the vendor agrees with are as they were"
    assert ("span", SYM, WED, WED) in calls and sum(1 for c in calls if c[0] == "span") == 1, \
        "one daily read, over the differing session alone"
    assert w["main"] == [FRI], "a daily bar changed: the main build is published again"
    data, _st = ffseed.build_tf("D", [SYM], FRI, "B1")
    assert next(b for b in fmt.read_served(data, SYM) if b["t"] == WED.isoformat())["v"] == 540_000, \
        "the next D pack carries the final volume"


def test_a_session_the_vendor_sides_with_the_store_on_is_never_copied(store, monkeypatch):
    """The vendor's whole-market answer for Wednesday equals our row: whatever another read answers for it (here the span
    read around the two sessions that DO differ), Wednesday stays ours."""
    monkeypatch.setenv("FFSEED_PREOPEN_D_BACK", "3")
    _seed()
    calls = []
    _vendor(monkeypatch, {TUE: {SYM: 410_000}, WED: {SYM: 500_000}, THU: {SYM: 620_000}},
            {SYM: {WED: 777_777}}, calls)
    st, notes = _run([SYM])
    assert _stored_v(WED) == 500_000, "the vendor ruled for our row: it is not replaced"
    assert (_stored_v(TUE), _stored_v(THU)) == (410_000, 620_000), "the sessions it ruled against ours are written"
    assert ("span", SYM, TUE, THU) in calls
    assert notes == [(SYM, "D", [TUE.isoformat(), THU.isoformat()])]
    assert (st["d_back_differ"], st["d_back_asked"], st["d_back_written"]) == (1, 1, 2)


def test_no_read_and_no_write_where_the_vendor_agrees_with_every_stored_bar(store, monkeypatch):
    monkeypatch.setenv("FFSEED_PREOPEN_D_BACK", "3")
    _seed()
    calls = []
    _vendor(monkeypatch, {d: {SYM: v} for d, v in FIRST_READ.items()}, {}, calls)
    rev = bs.series_meta(SYM, "D").get("rev")
    st, notes = _run([SYM])
    assert [c for c in calls if c[0] == "span"] == [] and notes == [] and st["d_back_sessions"] == 3
    assert bs.series_meta(SYM, "D").get("rev") == rev, "nothing written"


def test_never_another_price_basis_nor_a_session_the_store_lacks(store, monkeypatch):
    monkeypatch.setenv("FFSEED_PREOPEN_D_BACK", "3")
    _seed("SPLT", {WED: 500_000}, k=2.0)                    # a 2:1 split the store has not re-based
    _seed("HOLE", {THU: 600_000})                           # no Wednesday bar stored
    calls = []
    _vendor(monkeypatch, {WED: {"SPLT": 1_000_000, "HOLE": 450_000}, THU: {"HOLE": 600_000}}, {}, calls)
    st, notes = _run(["SPLT", "HOLE"])
    assert _stored_v(WED, "SPLT") == 500_000, "another basis: left for the split repair"
    assert st["d_back_basis"] == 1 and notes == []
    assert _stored_v(WED, "HOLE") is None, "a session the store lacks is never added here"
    assert not any(c[0] == "span" and c[1] == "HOLE" for c in calls)


def test_at_most_d_back_max_symbols_a_night_the_most_traded_first(store, monkeypatch):
    monkeypatch.setenv("FFSEED_PREOPEN_D_BACK", "3")
    monkeypatch.setenv("FFSEED_PREOPEN_D_BACK_MAX", "1")
    for s in ("AAA", "BBB"):
        _seed(s)
    calls = []
    _vendor(monkeypatch, {WED: {"AAA": 510_000, "BBB": 520_000}}, {}, calls)
    st, _notes = _run(["BBB", "AAA"])                       # BBB the more traded
    assert (_stored_v(WED, "BBB"), _stored_v(WED, "AAA")) == (520_000, 500_000)
    assert (st["d_back_differ"], st["d_back_asked"], st["d_back_capped"]) == (2, 1, 1)


def test_off_by_its_switch(store, monkeypatch):
    monkeypatch.setenv("FFSEED_PREOPEN_D_BACK", "0")
    _seed()
    calls = []
    _vendor(monkeypatch, {WED: {SYM: 540_000}}, {}, calls)
    st, _notes = _run([SYM])
    assert calls == [] and _stored_v(WED) == 500_000 and st["d_back_sessions"] == 0


def test_the_sessions_behind_are_the_trading_days_before_the_as_of_one(monkeypatch):
    assert pre.back_sessions(FRI, 3) == [THU, WED, TUE]
    assert pre.back_sessions(date(2026, 11, 23), 2) == [FRI, THU], "a Monday's are the Friday and Thursday before it"
    monkeypatch.delenv("FFSEED_PREOPEN_D_BACK", raising=False)
    assert pre.d_back() == 40, "on by default: two months of daily bars"


@pytest.mark.parametrize("v, c, differs", [(500_000, 100.5, False), (500_001, 100.5, True), (500_000, 100.51, True)])
def test_a_stored_row_differs_by_its_whole_share_volume_or_its_close(v, c, differs):
    assert pre._row_differs((20261118, 100.0, 101.0, 99.0, 100.5, 500_000), c, v) is differs

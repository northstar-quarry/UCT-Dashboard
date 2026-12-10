"""The first-frame seed's intraday completeness: the post-close pass (api/services/ffseed_intraday.py)
and, in api/services/ffseed.py, the proof a 5m / 15m / 30m / 60m symbol is packed by, the measure of a
pack's tails and the per-timeframe refusal.

The defect these pin (measured 2026-11-21, build 20261121T0137Z as of 2026-11-20): the worker's store held
intraday rows that stopped mid-session, the last one a bucket caught while forming, and the builder packed
them because their date was the as-of day's.

What is pinned:
  * a store holding a forming bucket is never packed as complete: without the pass's proof nothing is
    packed; after the pass the pack holds the provider's whole session and the forming values are gone;
    a write after the proof voids it;
  * the pass asks the provider for 5m and 15m only, derives 30m / 60m from the STORED 15m with the serve
    path's own derivation over exactly the days it refetched, runs only in the quiet gap between its
    session's extended close and the next session's open, stops at its deadline and at the gap's end,
    leaves a series it cannot join alone, and costs nothing the second time;
  * an answer is WHOLE only when it holds bars of the as-of day and no other record of that day (the
    stored 1m, 5m, 15m, 30m, 60m, the other timeframe's answer) shows a trade in a later bucket; an empty
    answer never proves anything; a wholesale store change voids every proof;
  * a re-derived 30m / 60m write carries its 15m base's own check instant, never the wall clock;
  * a refused gated timeframe is retried on later ticks, bounded (in the process too, and an unreadable
    count is spent), only while the quiet gap is open (its rebuild too), and only when a refused
    timeframe (or the 15m it derives from) proved more; a force runs only in its session's quiet gap
    and gives its refusals fresh retries;
  * a rebuild of a session already published keeps the delta from the build devices held before that
    session (and keeps that build on R2), and keeps the published split list when its own read fails;
  * the measure (symbols whose last bar is the session's last regular bucket) on full, short and
    early-close fixtures;
  * the refusal: a gated timeframe under either floor is not published and not named, the others are;
  * D and 1m are not gated and not refused with them.
"""
import json
import logging
import os
import threading
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.services import bars_fetch, bars_sqlite as bs, ffseed, ffseed_format as fmt
from api.services import ffseed_intraday as intraday
from api.services import ffseed_onemin as onemin

ET = ZoneInfo("America/New_York")
WED, THU, FRI = date(2026, 11, 18), date(2026, 11, 19), date(2026, 11, 20)
SAT, SUN, MON = date(2026, 11, 21), date(2026, 11, 22), date(2026, 11, 23)
HALF = date(2026, 11, 27)                      # the day after Thanksgiving: the regular session ends 13:00
RTH_BARS = {"5": 78, "15": 26, "30": 13, "60": 7}


def et(d: date, h: int, m: int) -> int:
    return int(datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp())


AFTER = float(et(FRI, 20, 30))                 # Friday's extended session has ended
_REAL_FETCH = intraday._fetch                  # the autouse fixture below replaces the module's with a tripwire


@pytest.fixture(autouse=True)
def _private_and_offline(monkeypatch, tmp_path):
    """The ledger goes to a private directory, and no test reaches a vendor or R2."""
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    for name in ("FFSEED_MIN_TAIL_PCT", "FFSEED_INTRADAY_BACKFILL", "FFSEED_1M_BACKFILL"):
        monkeypatch.delenv(name, raising=False)
    for tf in ("5", "15"):                       # the depth request is off unless a test asks for it (`depth=`)
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_DAYS_{tf}", "0")
    for tf in ffseed.SEED_TFS:
        monkeypatch.delenv(f"FFSEED_MIN_TAIL_PCT_{tf}", raising=False)
        monkeypatch.delenv(f"FFSEED_MIN_SYMBOLS_{tf}", raising=False)

    def _offline(session_iso):
        raise RuntimeError("offline in tests")
    monkeypatch.setattr(ffseed, "_massive_split_rows", _offline)
    monkeypatch.setattr(ffseed, "_fmp_cached_splits", lambda sym: [])
    monkeypatch.setattr(intraday, "_fetch", lambda *a, **k: (_ for _ in ()).throw(AssertionError("vendor call")))
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "get_bytes", lambda key: None)


def bar(t: int, px: float = 100.0, v: int = 1000) -> dict:
    return {"t": t, "o": round(px, 4), "h": round(px + 0.5, 4), "l": round(px - 0.5, 4),
            "c": round(px + 0.25, 4), "v": v}


def day_bars(d: date, step: int, first: int = 4 * 60, last: int = 20 * 60, v: int = 1000) -> list:
    """Every `step`-minute bucket of [first, last) ET minutes of `d`, as the provider answers a timespan."""
    return [bar(et(d, m // 60, m % 60), 100 + m / 1000, v) for m in range(first, last, step)]


def provider(calls: list, fail=(), empty=(), cut=None, quiet=(), fail_tf=(), soft=()):
    """The vendor's aggregates at a timespan for whole ET days: every bucket of 04:00-20:00. `cut` =
    {(symbol, tf): ET minute}: that answer's last day stops BEFORE that minute (a truncated answer).
    `empty`: the provider's clean "I hold nothing"; `soft`: no rows, without that statement (a plain list)."""
    cut = cut or {}

    def fetch(sym, tf, frm, to):
        calls.append((sym, tf, frm, to))
        if sym in fail or (sym, tf) in fail_tf:
            raise RuntimeError("provider down")
        if sym in soft:
            return []
        if sym in empty:
            return intraday.CleanEmpty()
        out, d = [], frm
        while d <= to:
            if ffseed.is_trading_day(d) and not (d == to and sym in quiet):   # `quiet`: no trade on the last day
                out += day_bars(d, int(tf), last=cut.get((sym, tf), 20 * 60) if d == to else 20 * 60)
            d += timedelta(days=1)
        return out
    return fetch


class FakeStore:
    """An in-memory series store with the facts the pass reads: rows, tails and a revision that changes
    on every write."""

    def __init__(self):
        self.rows, self.revs, self.writes, self.checked = {}, {}, 0, {}
        self._lock = threading.Lock()

    def put(self, sym, tf, rows, checked_at=0.0):
        with self._lock:
            held = self.rows.setdefault((sym, tf), {})
            for b in rows:
                held[int(b["t"])] = dict(b)
            self.writes += 1
            self.revs[(sym, tf)] = self.writes
            self.checked.setdefault((sym, tf), []).append(checked_at)     # each write's check instant
        return len(rows)

    def rev(self, sym, tf):
        return self.revs.get((sym, tf), 0)

    def count(self, sym, tf):
        return len(self.rows.get((sym, tf), {}))

    def rth_count(self, sym, tf, newest):
        held = sorted(self.rows.get((sym, tf), {}))[-int(newest):] if newest else []
        return sum(1 for t in held if ffseed.is_rth_bar(t))

    def last_ts(self, sym, tf):
        held = self.rows.get((sym, tf))
        return max(held) if held else None

    def day_tail(self, sym, tf, d):
        lo, hi = intraday.day_bounds(d)
        ts = [t for t in self.rows.get((sym, tf), {}) if lo <= t < hi]
        return max(ts) if ts else None

    def day_volume(self, sym, tf, d):
        lo, hi = intraday.day_bounds(d)
        return float(sum(b.get("v") or 0 for t, b in self.rows.get((sym, tf), {}).items() if lo <= t < hi))

    def derive(self, sym, tf, from_ts):
        """`bars_fetch._derive_from_stored_base` over this store: its bucket start, resampler and filter."""
        fb = bars_fetch._derived_bucket_start(tf, from_ts)
        base = [b for t, b in sorted(self.rows.get((sym, "15"), {}).items()) if t > fb - 1]
        return [b for b in bars_fetch._resample_derived(tf, base) if b["t"] >= fb]

    def read(self, sym, tf, count):
        rows = [b for _, b in sorted(self.rows.get((sym, tf), {}).items())][-count:]
        return rows, len(rows)

    def seal_checked(self, sym, tf):
        return None                                  # nothing seals this store (the real store's: a test there)

    def stored_bar(self, sym, tf, ts):
        held = self.rows.get((sym, tf), {})
        ts_ = sorted(t for t in held if t <= ts)[-intraday.SEAM_BARS:]
        return [{"t": t, "o": held[t]["o"]} for t in ts_] or None

    def kw(self, fetch, **more):
        more.setdefault("daily_ymd", lambda sym: None)
        more.setdefault("day_shares", lambda sym, d: None)   # no daily volume known: the thin-day rule names nothing
        more.setdefault("day_volume", self.day_volume)
        more.setdefault("depth", {})                 # the depth request is off unless a test asks for it
        more.setdefault("count", self.count)
        more.setdefault("rth_count", self.rth_count)
        return dict(fetch=fetch, derive=self.derive, store=self.put, rev=self.rev, last_ts=self.last_ts,
                    day_tail=self.day_tail, seal_checked=self.seal_checked, stored_bar=self.stored_bar,
                    n_workers=1, now=AFTER, **more)


def forming(d: date, at_h: int, at_m: int) -> dict:
    """What one mid-session fetch at `at_h:at_m` ET left in a store: 5m and 15m up to the bucket that was
    forming (partial values), 30m and 60m the resample of that 15m."""
    cut = at_h * 60 + at_m
    out = {}
    for tf in ("5", "15"):
        step = int(tf)
        rows = day_bars(d, step, last=cut // step * step)
        rows.append({"t": et(d, 0, 0) + (cut // step * step) * 60, "o": 99.0, "h": 99.1, "l": 98.9,
                     "c": 99.0, "v": 7})                    # the forming bucket: a sliver of its volume
        out[tf] = rows
    for tf in ("30", "60"):
        out[tf] = bars_fetch._resample_derived(tf, out["15"])
    return out


# ---- the grid, the roles and the settle point are the serve path's ------------------------------

@pytest.mark.parametrize("tf, full, half", [
    ("1", "15:59", "12:59"), ("5", "15:55", "12:55"), ("15", "15:45", "12:45"),
    ("30", "15:30", "12:30"), ("60", "15:30", "12:30"),
])
def test_the_last_regular_bucket_follows_the_stored_grid_and_early_closes(tf, full, half):
    def hm(ts):
        return datetime.fromtimestamp(ts, ET).strftime("%Y-%m-%d %H:%M")
    assert hm(ffseed.last_rth_bucket_ts(tf, FRI)) == f"2026-11-20 {full}"
    assert hm(ffseed.last_rth_bucket_ts(tf, HALF)) == f"2026-11-27 {half}"
    # and it is the bucket the serve path calls a complete regular session's tail
    assert bars_fetch.session_complete(tf, ffseed.last_rth_bucket_ts(tf, FRI), "rth") is True
    assert bars_fetch.session_complete(tf, ffseed.last_rth_bucket_ts(tf, FRI) - 60, "rth") is False


def test_the_gated_timeframes_and_their_roles_come_from_the_serve_path():
    assert ffseed.GATED_TFS == ("5", "15", "30", "60")
    assert intraday.tf_roles() == (("5", "15"), ("30", "60"), "15")
    assert intraday.settled_at(FRI) == et(FRI, 20, 0) + intraday.SETTLE_S
    assert intraday.settled_at(HALF) == et(HALF, 17, 0) + intraday.SETTLE_S


def test_first_day_keeps_a_series_contiguous_or_leaves_it_alone():
    assert intraday.first_day(FRI, None, 5) == FRI                       # nothing stored: this starts it
    assert intraday.first_day(FRI, et(FRI, 10, 0), 5) == FRI             # part of the session held
    assert intraday.first_day(FRI, et(date(2026, 11, 23), 9, 30), 5) == FRI   # a later session held too
    assert intraday.first_day(FRI, et(THU, 10, 15), 5) == THU            # stops yesterday: from there
    assert intraday.first_day(FRI, et(date(2026, 11, 13), 15, 55), 5) is None  # 7 days back, reach 5: alone
    assert intraday.first_day(FRI, et(date(2026, 11, 13), 15, 55), 14) == date(2026, 11, 13)
    # the long tail's 5m as the worker's store held it on 2026-12-04: two and eleven months back are joined
    assert intraday.first_day(FRI, et(date(2026, 9, 25), 15, 55), intraday.reach_days()) == date(2026, 9, 25)
    assert intraday.first_day(FRI, et(date(2025, 12, 29), 15, 55), intraday.reach_days()) == date(2025, 12, 29)
    assert intraday.first_day(FRI, et(date(2025, 6, 20), 15, 55), intraday.reach_days()) is None
    assert intraday.reach_days() == 400            # 13 months: the long tail's 5m sat 31 to 365 days back


# ---- the pass ------------------------------------------------------------------------------------

def test_the_pass_fetches_5m_and_15m_and_derives_30m_and_60m_from_the_stored_15m():
    st, calls = FakeStore(), []
    month_back = [bar(et(date(2025, 6, 20), 10, 0))]      # 17 months back: beyond the reach (400 days)
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("CUR", tf, rows)                      # holds part of the session, a forming bucket last
        st.put("BAD", tf, rows)
        st.put("GONE", tf, rows)                     # held rows, then an EMPTY answer
        st.put("LAG", tf, forming(THU, 10, 16)[tf] if tf == "30" else rows)   # its 30m stopped a day earlier
        st.put("FAR30", tf, month_back if tf == "30" else rows)                # its 30m is beyond every reach
    for tf, rows in forming(THU, 10, 16).items():
        st.put("YDAY", tf, rows)                     # stopped yesterday
        st.put("OLD", tf, month_back)                # a month back: beyond every reach
    syms = ["CUR", "YDAY", "OLD", "BAD", "EMPTY", "NEW", "GONE", "LAG", "FAR30"]
    stats = intraday.complete_session(FRI, syms, **st.kw(provider(calls, fail={"BAD"}, empty={"EMPTY", "GONE"})))
    # the provider is asked at 5m and at 15m, never for a derived timeframe; from the stored tail's day;
    # and the 15m from the OLDEST of the 15m / 30m / 60m tails, because those days are re-derived
    assert sorted(calls) == sorted(
        [(s, tf, FRI, FRI) for s in ("CUR", "BAD", "EMPTY", "NEW", "GONE", "FAR30") for tf in ("5", "15")]
        + [("YDAY", tf, THU, FRI) for tf in ("5", "15")] + [("LAG", "5", FRI, FRI), ("LAG", "15", THU, FRI)])
    assert stats["requests"] == 16
    for tf in ("5", "15"):
        t = stats["tfs"][tf]
        got = (t["done"], t["failed"], t["empty"], t["behind"], t["short_answer"], t["current"])
        assert got == (5, 1, 2, 1, 0, 0), tf
    t30, t60 = stats["tfs"]["30"], stats["tfs"]["60"]
    assert (t30["done"], t30["no_base"], t30["behind"], t30["empty"]) == (4, 4, 1, 0)      # FAR30: behind
    assert (t60["done"], t60["no_base"], t60["behind"], t60["empty"]) == (5, 4, 0, 0)
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert all(proven(s, tf) for s in ("CUR", "YDAY", "NEW", "LAG") for tf in ffseed.GATED_TFS)
    # an EMPTY answer never proves anything: not with nothing stored, not with rows held
    assert not any(proven(s, tf) for s in ("OLD", "BAD", "EMPTY", "GONE") for tf in ffseed.GATED_TFS)
    assert st.rows[("GONE", "15")] == {b["t"]: b for b in forming(FRI, 10, 16)["15"]}
    assert ("EMPTY", "5") not in st.rows
    assert proven("FAR30", "15") and proven("FAR30", "60") and not proven("FAR30", "30")
    assert st.rows[("FAR30", "30")] == {b["t"]: b for b in month_back}                     # left alone
    # the stored derived buckets ARE the resample of the stored 15m over the refetched days, forming
    # buckets replaced: LAG's 30m from THURSDAY, the day its own tail was on
    for sym, days in (("CUR", (FRI,)), ("YDAY", (THU, FRI)), ("NEW", (FRI,)), ("LAG", (THU, FRI))):
        whole15 = [b for d in days for b in day_bars(d, 15)]
        assert [b for _, b in sorted(st.rows[(sym, "15")].items())] == whole15, sym
        for tf in ("30", "60"):
            want = {b["t"]: b for b in bars_fetch._resample_derived(tf, whole15)}
            got = {t: b for t, b in st.rows[(sym, tf)].items() if t >= et(days[0], 4, 0)}
            assert got == want, (sym, tf)
        assert st.rows[(sym, "30")][et(FRI, 10, 0)]["v"] == 2000        # two whole 15m bars, not 1000 + 7
        assert st.last_ts(sym, "5") == et(FRI, 19, 55)


def test_an_answer_is_whole_only_when_no_other_record_of_the_day_shows_a_later_trade():
    st, calls = FakeStore(), []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("BEHIND", tf, rows)                    # held to 10:15
    st.put("MIN", "1", day_bars(FRI, 1, last=16 * 60))   # its stored minutes run to 15:59
    stops = {("BEHIND", "5"): 9 * 60 + 50,            # NOT empty, and stops before the held 10:15
             ("FIVE", "5"): 13 * 60,                  # nothing held: the 5m answer stops at 12:55, the 15m is whole
             ("FIFT", "15"): 13 * 60,                 # the 15m answer stops at 12:45, the 5m is whole
             ("MIN", "5"): 13 * 60, ("MIN", "15"): 13 * 60,     # both stop together; the stored 1m says 15:59
             ("THIN", "5"): 13 * 60, ("THIN", "15"): 13 * 60}   # both stop together and nothing says otherwise
    stats = intraday.complete_session(FRI, ["BEHIND", "FIVE", "FIFT", "MIN", "THIN"],
                                      **st.kw(provider(calls, cut=stops)))
    t5, t15, t30 = stats["tfs"]["5"], stats["tfs"]["15"], stats["tfs"]["30"]
    assert (t5["done"], t5["short_answer"]) == (2, 3)         # FIFT, THIN | BEHIND, FIVE, MIN
    assert (t15["done"], t15["short_answer"]) == (3, 2)       # BEHIND, FIVE, THIN | FIFT, MIN
    assert (t30["done"], t30["no_base"]) == (3, 2) and stats["tfs"]["60"]["done"] == 3
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert [tf for tf in ffseed.GATED_TFS if proven("BEHIND", tf)] == ["15", "30", "60"]
    assert [tf for tf in ffseed.GATED_TFS if proven("FIVE", tf)] == ["15", "30", "60"]
    assert [tf for tf in ffseed.GATED_TFS if proven("FIFT", tf)] == ["5"]
    assert [tf for tf in ffseed.GATED_TFS if proven("MIN", tf)] == []
    # a symbol that simply stopped trading at 12:55 is complete: every record agrees on where it ended
    assert [tf for tf in ffseed.GATED_TFS if proven("THIN", tf)] == ["5", "15", "30", "60"]
    assert st.last_ts("THIN", "5") == et(FRI, 12, 55) and st.last_ts("THIN", "60") == et(FRI, 12, 30)
    # a short answer writes nothing: the held rows stay, a new series is not started
    assert st.rows[("BEHIND", "5")] == {b["t"]: b for b in forming(FRI, 10, 16)["5"]}
    assert ("FIVE", "5") not in st.rows and ("FIFT", "15") not in st.rows and ("MIN", "5") not in st.rows
    # the rule itself, on each grid (60m: the 09:30-anchored session hour)
    assert intraday.later_trade("5", et(FRI, 15, 55), [("a", et(FRI, 15, 59))]) is None
    assert intraday.later_trade("5", et(FRI, 15, 50), [("a", et(FRI, 15, 59))]) == ("a", et(FRI, 15, 59))
    assert intraday.later_trade("15", et(FRI, 15, 45), [("a", et(FRI, 15, 55)), ("b", et(FRI, 16, 0))]) == \
        ("b", et(FRI, 16, 0))
    assert intraday.later_trade("60", et(FRI, 15, 30), [("a", et(FRI, 15, 59))]) is None
    assert intraday.later_trade("60", et(FRI, 14, 30), [("a", et(FRI, 15, 30))]) == ("a", et(FRI, 15, 30))
    assert intraday.last_bar_of_day(day_bars(THU, 5) + day_bars(FRI, 5, last=600), FRI) == et(FRI, 9, 55)
    assert intraday.last_bar_of_day(day_bars(THU, 5), FRI) is None and intraday.last_bar_of_day([], FRI) is None


def test_the_stored_thirty_and_sixty_minute_bars_of_the_day_are_records_too():
    """Both answers stop at 12:55 / 12:45 and agree with each other, but the store already holds a later
    30m (S30) or 60m (S60) bar of that day: a trade the provider's 5m and 15m must hold. Nothing else in
    the store contradicts the answers, so only the stored 30m / 60m tail can refuse them."""
    st, calls = FakeStore(), []
    st.put("S30", "30", [bar(et(FRI, 15, 30))])
    st.put("S60", "60", [bar(et(FRI, 14, 30))])                  # the 14:30 hour of the session grid
    stops = {(s, tf): 13 * 60 for s in ("S30", "S60", "THIN") for tf in ("5", "15")}
    stats = intraday.complete_session(FRI, ["S30", "S60", "THIN"], **st.kw(provider(calls, cut=stops)))
    assert (stats["tfs"]["5"]["short_answer"], stats["tfs"]["15"]["short_answer"]) == (2, 2)
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert [tf for tf in ffseed.GATED_TFS if proven("S30", tf)] == []
    assert [tf for tf in ffseed.GATED_TFS if proven("S60", tf)] == []
    assert [tf for tf in ffseed.GATED_TFS if proven("THIN", tf)] == ["5", "15", "30", "60"]   # the control
    assert ("S30", "5") not in st.rows and st.rows[("S30", "30")] == {et(FRI, 15, 30): bar(et(FRI, 15, 30))}


class _Wall:
    """`ffseed_intraday`'s wall clock (`time.time`), set by the test; its monotonic clock is the real one."""

    def __init__(self, t: float):
        self.t = t

    def time(self) -> float:
        return self.t

    @staticmethod
    def monotonic() -> float:
        import time as _time
        return _time.monotonic()


def _void_the_thirty(st: FakeStore, sym: str) -> None:
    st.put(sym, "30", [dict(bar(et(FRI, 15, 30)), v=5)])          # any later write voids the 30m proof only


def test_a_rederived_series_carries_its_base_check_instant_not_the_wall_clock(monkeypatch):
    """A 30m / 60m write is the resample of the stored 15m, so it is as old as the 15m's provider check:
    when the 15m is `current` (proven by an earlier pass), the re-derived write carries the instant that
    earlier pass checked the 15m at, never the time of the re-derivation (a newer check's seal wins)."""
    wall = _Wall(1000.0)
    monkeypatch.setattr(intraday, "time", wall)
    st, calls = FakeStore(), []
    intraday.complete_session(FRI, ["AAA"], **st.kw(provider(calls)))
    assert st.checked[("AAA", "15")] == [1000.0] and st.checked[("AAA", "30")] == [1000.0]
    _void_the_thirty(st, "AAA")
    wall.t = 5000.0                                              # the next pass, an hour later
    again = intraday.complete_session(FRI, ["AAA"], **st.kw(provider(calls)))
    assert again["requests"] == 0 and again["tfs"]["15"]["current"] == 1 and again["tfs"]["30"]["done"] == 1
    assert st.checked[("AAA", "30")][-1] == 1000.0               # the 15m's own check, not 5000
    assert intraday.known_complete(FRI, rev=st.rev)("AAA", "30")


def test_a_rederived_series_whose_base_entry_names_no_instant_takes_the_settle_instant(monkeypatch):
    """A ledger entry written before the check instant was recorded: the derived write claims the
    session's settle instant, which no check of the pass can predate, never the wall clock."""
    wall = _Wall(intraday.settled_at(FRI) + 600.0)
    monkeypatch.setattr(intraday, "time", wall)
    st, calls = FakeStore(), []
    intraday.complete_session(FRI, ["AAA"], **st.kw(provider(calls)))
    with open(intraday._ledger_path(), encoding="ascii") as f:
        led = json.load(f)
    for entries in led["tfs"].values():
        for sym in entries:
            entries[sym] = entries[sym][:2]                      # [revision, first day]: no instant
    with open(intraday._ledger_path(), "w", encoding="ascii") as f:
        json.dump(led, f)
    _void_the_thirty(st, "AAA")
    wall.t += 3600.0
    again = intraday.complete_session(FRI, ["AAA"], **st.kw(provider(calls)))
    assert again["requests"] == 0 and again["tfs"]["30"]["done"] == 1
    assert st.checked[("AAA", "30")][-1] == float(intraday.settled_at(FRI))


def test_a_late_run_is_held_to_the_as_of_days_own_rows_and_an_empty_answer_never_proves():
    """The store already holds a LATER day (the pass ran late): the stored tail is not of the as-of day,
    and the answer is still held to the as-of day's own stored rows."""
    st, calls = FakeStore(), []
    for sym in ("LATE0", "LATE1", "LATE2"):
        for tf, rows in forming(FRI, 10, 16).items():
            st.put(sym, tf, rows)
        for tf in ("5", "15"):
            st.put(sym, tf, day_bars(MON, int(tf), last=9 * 60 + 45))
    assert st.last_ts("LATE0", "5") == et(MON, 9, 40) and st.day_tail("LATE0", "5", FRI) == et(FRI, 10, 15)
    stops = {("LATE1", "5"): 9 * 60 + 50, ("LATE1", "15"): 9 * 60 + 45}      # non-empty, short of 10:15
    stats = intraday.complete_session(FRI, ["LATE0", "LATE1", "LATE2"],
                                      **st.kw(provider(calls, empty={"LATE0"}, cut=stops)))
    assert sorted(calls) == [(s, tf, FRI, FRI) for s in ("LATE0", "LATE1", "LATE2") for tf in ("15", "5")]
    for tf in ("5", "15"):
        t = stats["tfs"][tf]
        assert (t["done"], t["empty"], t["short_answer"]) == (1, 1, 1), tf
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert not any(proven(s, tf) for s in ("LATE0", "LATE1") for tf in ffseed.GATED_TFS)
    assert all(proven("LATE2", tf) for tf in ffseed.GATED_TFS)
    assert st.day_tail("LATE2", "5", FRI) == et(FRI, 19, 55) and st.day_tail("LATE2", "30", FRI) == et(FRI, 19, 30)
    # nothing after the as-of day was resampled from 15m rows the pass did not read
    assert st.day_tail("LATE2", "30", MON) is None and st.day_tail("LATE2", "60", MON) is None
    assert st.day_tail("LATE2", "15", MON) == et(MON, 9, 30)


def test_the_pass_runs_only_in_the_quiet_gap_between_its_session_and_the_next():
    assert intraday.cannot_run(FRI, et(FRI, 16, 30)) == "session not settled"
    assert intraday.cannot_run(FRI, et(FRI, 20, 0) + intraday.SETTLE_S - 1) == "session not settled"
    for ok in (et(FRI, 20, 1), et(SAT, 12, 0), et(SUN, 23, 0), et(MON, 3, 59)):
        assert intraday.cannot_run(FRI, ok) is None
    for late in (et(MON, 4, 0), et(MON, 10, 0), et(MON, 21, 0), et(date(2026, 11, 24), 2, 0)):
        assert intraday.cannot_run(FRI, late) == "a later session has begun (2026-11-23)"
    # a holiday is not a session: Wednesday's gap runs through Thanksgiving to Friday 04:00
    wed = date(2026, 11, 25)
    assert intraday.cannot_run(wed, et(date(2026, 11, 26), 12, 0)) is None
    assert intraday.cannot_run(wed, et(HALF, 4, 0)) == "a later session has begun (2026-11-27)"
    st, calls = FakeStore(), []
    stats = intraday.complete_session(FRI, ["AAA"], **{**st.kw(provider(calls)), "now": float(et(MON, 10, 0))})
    assert stats["skipped"] == "a later session has begun (2026-11-23)" and calls == [] and stats["requests"] == 0
    assert not intraday.known_complete(FRI, rev=st.rev)("AAA", "5")


def test_a_pass_still_running_when_the_gap_closes_stops_there():
    st, calls, t = FakeStore(), [], [0.0]
    inner = provider(calls)

    def slow(sym, tf, frm, to):
        t[0] += 10.0                               # every provider call takes 10 s
        return inner(sym, tf, frm, to)

    # 15 s before Monday's extended open, the default 90-minute deadline
    stats = intraday.complete_session(FRI, ["AAA", "BBB"], **{**st.kw(slow, clock=lambda: t[0]),
                                                              "now": float(et(MON, 4, 0) - 15)})
    assert [c[:2] for c in calls] == [("AAA", "5"), ("AAA", "15")]
    assert stats["tfs"]["5"]["not_reached"] == 1 and stats["tfs"]["15"]["not_reached"] == 1
    assert not intraday.known_complete(FRI, rev=st.rev)("BBB", "5")


def test_two_workers_prove_every_symbol_once(monkeypatch):
    monkeypatch.setattr(intraday, "_SAVE_EVERY", 7)             # the ledger is saved while both threads mark
    st, calls = FakeStore(), []
    syms = [f"S{i:02d}" for i in range(40)]
    for sym in syms[::2]:
        for tf, rows in forming(FRI, 10, 16).items():
            st.put(sym, tf, rows)
    stats = intraday.complete_session(FRI, syms, **{**st.kw(provider(calls)), "n_workers": 2})
    assert stats["requests"] == 80 and len(calls) == 80 and len(set(calls)) == 80
    assert [stats["tfs"][tf]["done"] for tf in ffseed.GATED_TFS] == [40, 40, 40, 40]
    assert sum(sum(v for k, v in t.items() if k not in ("done", "rows")) for t in stats["tfs"].values()) == 0
    proven = intraday.known_complete(FRI, rev=st.rev)             # read back from the file on disk
    assert all(proven(s, tf) for s in syms for tf in ffseed.GATED_TFS)
    assert all(st.last_ts(s, "30") == et(FRI, 19, 30) for s in syms)


def test_the_pass_never_runs_before_the_extended_session_has_ended():
    st, calls = FakeStore(), []
    stats = intraday.complete_session(FRI, ["AAA"], **{**st.kw(provider(calls)), "now": float(et(FRI, 16, 30))})
    assert stats["skipped"] == "session not settled" and calls == [] and stats["requests"] == 0
    assert not intraday.known_complete(FRI, rev=st.rev)("AAA", "5")
    stats = intraday.complete_session(FRI, ["AAA"], **{**st.kw(provider(calls)), "now": float(et(FRI, 20, 2))})
    assert "skipped" not in stats and len(calls) == 2


def test_the_pass_stops_at_its_deadline_and_proves_nothing_it_did_not_reach():
    st, calls, t = FakeStore(), [], [0.0]
    inner = provider(calls)

    def slow(sym, tf, frm, to):
        t[0] += 10.0                               # every provider call takes 10 s
        return inner(sym, tf, frm, to)

    stats = intraday.complete_session(FRI, ["AAA", "BBB"], **st.kw(slow, deadline=15.0, clock=lambda: t[0]))
    assert [c[:2] for c in calls] == [("AAA", "5"), ("AAA", "15")]
    assert stats["tfs"]["5"]["not_reached"] == 1 and stats["tfs"]["15"]["not_reached"] == 1
    assert stats["tfs"]["30"]["no_base"] == 1 and stats["tfs"]["60"]["no_base"] == 1
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert all(proven("AAA", tf) for tf in ffseed.GATED_TFS)
    assert not any(proven("BBB", tf) for tf in ffseed.GATED_TFS)


def test_a_second_pass_costs_nothing_and_a_later_write_voids_the_proof():
    st, calls = FakeStore(), []
    intraday.complete_session(FRI, ["AAA"], **st.kw(provider(calls)))
    assert len(calls) == 2
    again = intraday.complete_session(FRI, ["AAA"], **st.kw(provider(calls)))
    assert len(calls) == 2 and again["requests"] == 0
    assert [again["tfs"][tf]["current"] for tf in ffseed.GATED_TFS] == [1, 1, 1, 1]
    # a write to the 15m after the proof (any writer): its proof is void, and so the pass asks again
    # and derives 30m / 60m again from the rows now stored
    st.put("AAA", "15", [dict(bar(et(FRI, 15, 45)), v=5)])
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert not proven("AAA", "15") and proven("AAA", "5")
    third = intraday.complete_session(FRI, ["AAA"], **st.kw(provider(calls)))
    assert [c[:2] for c in calls[2:]] == [("AAA", "15")] and third["requests"] == 1
    assert third["tfs"]["30"]["done"] == 1 and third["tfs"]["60"]["done"] == 1
    assert st.rows[("AAA", "15")][et(FRI, 15, 45)]["v"] == 1000
    assert all(intraday.known_complete(FRI, rev=st.rev)("AAA", tf) for tf in ffseed.GATED_TFS)
    # the ledger is one session's: another as-of day reads nothing from it
    assert not intraday.known_complete(THU, rev=st.rev)("AAA", "5")


def test_a_provider_answer_that_never_reached_the_store_proves_nothing():
    st, calls = FakeStore(), []
    stats = intraday.complete_session(FRI, ["AAA"], **{**st.kw(provider(calls)), "store": lambda *a: 0})
    assert stats["tfs"]["5"]["failed"] == 1 and stats["tfs"]["15"]["failed"] == 1
    assert stats["tfs"]["30"]["no_base"] == 1
    assert not any(intraday.known_complete(FRI, rev=st.rev)("AAA", tf) for tf in ffseed.GATED_TFS)


def test_the_default_read_is_the_range_read_and_never_a_derived_timeframe(monkeypatch):
    seen = []
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range",
                        lambda sym, tf, frm, to, raise_errors=False, facts=None:
                        seen.append((sym, tf, frm, to, raise_errors)) or [])
    assert _REAL_FETCH("ZZ", "15", THU, FRI) == []
    assert seen == [("ZZ", "15", "2026-11-19", "2026-11-20", True)]
    for tf in ("30", "60"):
        with pytest.raises(ValueError, match="derived"):
            _REAL_FETCH("ZZ", tf, FRI, FRI)
    assert len(seen) == 1


def test_the_default_write_is_the_range_repair_write(monkeypatch):
    seen = {}

    class _Check:
        def __init__(self, t):
            seen["checked"] = t

        def __enter__(self):
            seen["inside"] = True

        def __exit__(self, *a):
            seen["inside"] = False

    monkeypatch.setattr(bars_fetch, "_provider_write", _Check)
    monkeypatch.setattr(bs, "put_bars", lambda sym, tf, rows, **k: seen.update(put=(sym, tf, len(rows), seen.get("inside"))) or len(rows))
    assert intraday._store("ZZ", "15", [{"t": 1}], 123.0) == 1
    assert seen["checked"] == 123.0 and seen["put"] == ("ZZ", "15", 1, True)


# ---- a store holding a forming bucket is never packed as complete (the real store) ---------------

@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(bs, "_DB_PATH", str(tmp_path / "bars.db"))
    bs.bump_db_epoch()
    bs.init_db()
    yield tmp_path
    bs.bump_db_epoch()


def _seed_the_defect(sym: str) -> None:
    """Thursday whole, Friday as ONE mid-morning fetch left it (the measured shape)."""
    whole15 = day_bars(THU, 15)
    bs.put_bars(sym, "5", day_bars(THU, 5))
    bs.put_bars(sym, "15", whole15)
    for tf in ("30", "60"):
        bs.put_bars(sym, tf, bars_fetch._resample_derived(tf, whole15))
    for tf, rows in forming(FRI, 10, 16).items():
        bs.put_bars(sym, tf, rows)


def test_a_store_holding_a_forming_bucket_is_never_packed_as_complete(store):
    sym = "ZZFORM"
    _seed_the_defect(sym)
    # the defect's shape: every series' newest row IS of the as-of day (the old check), and stops mid-morning
    for tf, hm in (("5", (10, 15)), ("15", (10, 15)), ("30", (10, 0)), ("60", (9, 30))):
        assert bs.get_last_ts(sym, tf) == et(FRI, *hm)
    # 1. nobody proved the session complete: nothing of it is packed
    for tf in ffseed.GATED_TFS:
        data, st = ffseed.build_tf(tf, [sym], FRI, "B0")
        assert (st["symbols"], st["incomplete"], st["reach_last"]) == (0, 1, 0), tf
        assert fmt.read_trailer(data)["symbols"] == {}
    # 2. the pass (the provider's whole session, the real write, the real derivation, the store's own revision)
    calls = []
    stats = intraday.complete_session(FRI, [sym], fetch=provider(calls), n_workers=1, now=AFTER)
    assert sorted(calls) == [(sym, "15", FRI, FRI), (sym, "5", FRI, FRI)]
    assert all(stats["tfs"][tf]["done"] == 1 for tf in ffseed.GATED_TFS)
    stored15 = [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
                for r in bs.get_bars_since(sym, "15", et(FRI, 4, 0) - 1)]
    assert stored15 == day_bars(FRI, 15)
    for tf in ffseed.GATED_TFS:
        data, st = ffseed.build_tf(tf, [sym], FRI, "B1")
        assert (st["symbols"], st["incomplete"], st["reach_last"], st["tail_share"]) == (1, 0, 1, 1.0), tf
        seed = fmt.read_served(data, sym)
        fri = [b for b in seed if b["t"] >= et(FRI, 0, 0)]
        assert len(fri) == RTH_BARS[tf] and fri[-1]["t"] == ffseed.last_rth_bucket_ts(tf, FRI)
        # the session's rows are the provider's (5m, 15m) or the resample of the stored 15m (30m, 60m):
        # the forming bucket's sliver (v 7, prices near 99) is gone
        want = day_bars(FRI, int(tf)) if tf in ("5", "15") else bars_fetch._resample_derived(tf, stored15)
        want = [b for b in want if ffseed.is_rth_bar(b["t"])]
        assert [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in fri] == \
               [(b["t"], b["o"], b["h"], b["l"], b["c"], b["v"]) for b in want], tf
    # 3. a later write to a series (here: another mid-session style row) voids its proof
    bs.put_bars(sym, "30", [dict(bar(et(FRI, 15, 30)), v=3)])
    data, st = ffseed.build_tf("30", [sym], FRI, "B2")
    assert (st["symbols"], st["incomplete"]) == (0, 1)
    data, st = ffseed.build_tf("60", [sym], FRI, "B2")
    assert (st["symbols"], st["incomplete"]) == (1, 0)


def test_the_real_derivation_rebuilds_exactly_the_refetched_days(store):
    """`bars_fetch._derive_from_stored_base` over more than one day, on the real store: Wednesday (not
    refetched) is untouched, Thursday and Friday are the resample of the provider's whole 15m."""
    w15 = day_bars(WED, 15)
    for sym in ("ZZYDAY", "ZZLAG"):
        bs.put_bars(sym, "5", day_bars(WED, 5))
        bs.put_bars(sym, "15", w15)
        for tf in ("30", "60"):
            bs.put_bars(sym, tf, bars_fetch._resample_derived(tf, w15))
    for tf, rows in forming(THU, 10, 16).items():
        bs.put_bars("ZZYDAY", tf, rows)              # every series stopped Thursday mid-morning
    t15 = day_bars(THU, 15)
    bs.put_bars("ZZLAG", "5", day_bars(THU, 5))      # Thursday whole at 5m, 15m and 60m ...
    bs.put_bars("ZZLAG", "15", t15)
    bs.put_bars("ZZLAG", "60", bars_fetch._resample_derived("60", t15))
    bs.put_bars("ZZLAG", "30", forming(THU, 10, 16)["30"])          # ... but its 30m stopped mid-morning
    for tf in ("5", "15", "60"):
        bs.put_bars("ZZLAG", tf, forming(FRI, 10, 16)[tf])          # and Friday as one fetch left it
    wed_before = {(s, tf): bs.get_bars_before(s, tf, 1000, et(THU, 0, 0) - 1)
                  for s in ("ZZYDAY", "ZZLAG") for tf in ("30", "60")}
    calls = []
    stats = intraday.complete_session(FRI, ["ZZYDAY", "ZZLAG"], fetch=provider(calls), n_workers=2, now=AFTER)
    assert sorted(calls) == [("ZZLAG", "15", THU, FRI), ("ZZLAG", "5", FRI, FRI),
                             ("ZZYDAY", "15", THU, FRI), ("ZZYDAY", "5", THU, FRI)]
    assert [stats["tfs"][tf]["done"] for tf in ffseed.GATED_TFS] == [2, 2, 2, 2]
    whole15 = day_bars(THU, 15) + day_bars(FRI, 15)
    for sym in ("ZZYDAY", "ZZLAG"):
        for tf in ("30", "60"):
            got = [{"t": r[0], "o": r[1], "h": r[2], "l": r[3], "c": r[4], "v": r[5]}
                   for r in bs.get_bars_since(sym, tf, et(THU, 0, 0) - 1)]
            assert got == bars_fetch._resample_derived(tf, whole15), (sym, tf)
            assert bs.get_bars_before(sym, tf, 1000, et(THU, 0, 0) - 1) == wed_before[(sym, tf)], (sym, tf)
            data, st = ffseed.build_tf(tf, [sym], FRI, "B")
            assert (st["symbols"], st["incomplete"], st["reach_last"]) == (1, 0, 1), (sym, tf)
            seed = fmt.read_served(data, sym)
            assert len([b for b in seed if b["t"] >= et(THU, 0, 0)]) == 2 * RTH_BARS[tf]


def test_the_stored_tail_of_a_day_is_read_under_a_later_day(store):
    sym = "ZZLATE"
    bs.put_bars(sym, "5", forming(FRI, 10, 16)["5"])
    assert intraday._stored_day_tail(sym, "5", FRI) == et(FRI, 10, 15)
    bs.put_bars(sym, "5", day_bars(MON, 5, last=9 * 60 + 45))       # a later session is stored too
    assert bs.get_last_ts(sym, "5") == et(MON, 9, 40)
    assert intraday._stored_day_tail(sym, "5", FRI) == et(FRI, 10, 15)
    assert intraday._stored_day_tail(sym, "5", MON) == et(MON, 9, 40)
    assert intraday._stored_day_tail(sym, "5", THU) is None and intraday._stored_day_tail(sym, "5", SAT) is None
    assert intraday._stored_day_tail("ZZNONE", "5", FRI) is None


def test_the_thin_day_reads_of_the_real_store(store):
    sym = "ZZTHIN"
    bs.put_bars(sym, "5", day_bars(THU, 5, first=10 * 60, last=10 * 60 + 15, v=7)
                + day_bars(FRI, 5, first=10 * 60, last=10 * 60 + 10, v=0))
    assert intraday._stored_day_volume(sym, "5", THU) == 21.0 and intraday._stored_day_volume(sym, "5", FRI) == 0.0
    assert intraday._stored_day_volume("ZZNONE", "5", FRI) == 0.0
    assert intraday._daily_shares(sym, FRI) is None                   # no daily of the symbol at all
    bs.put_bars(sym, "D", [dict(bar(0, 10.0, 55), t="2026-11-19")], date_tf=True)
    assert intraday._daily_shares(sym, THU) == 55.0 and intraday._daily_shares(sym, FRI) == 0.0
    bs.put_bars(sym, "D", [dict(bar(0, 10.0, 40), t="2026-11-20")], date_tf=True)
    assert intraday._daily_shares(sym, FRI) == 40.0 and intraday.thin_day(FRI)(sym) is True
    assert intraday.thin_day(FRI, limit=40)(sym) is False


def test_a_store_replaced_wholesale_voids_every_proof(store):
    sym = "ZZFLOOR"
    _seed_the_defect(sym)
    intraday.complete_session(FRI, [sym], fetch=provider([]), n_workers=1, now=AFTER)
    assert all(intraday.known_complete(FRI)(sym, tf) for tf in ffseed.GATED_TFS)
    bs.bump_store_floor("test: a snapshot was installed")
    assert not any(intraday.known_complete(FRI)(sym, tf) for tf in ffseed.GATED_TFS)
    for tf in ffseed.GATED_TFS:
        data, st = ffseed.build_tf(tf, [sym], FRI, "B")
        assert (st["symbols"], st["incomplete"]) == (0, 1), tf
    # and the next pass asks again
    calls = []
    intraday.complete_session(FRI, [sym], fetch=provider(calls), n_workers=1, now=AFTER)
    assert len(calls) == 2 and all(intraday.known_complete(FRI)(sym, tf) for tf in ffseed.GATED_TFS)


def test_a_rederived_series_sealed_after_its_bases_recorded_check_is_rewritten_and_proven(store, monkeypatch):
    """The real store. After the nightly pass (15m checked at t1), a request-path check of the 15m at t2
    finds nothing new and SEALS it (a seal is not a write: the 15m proof stands); the 30m read path then
    rebuilds the 30m from that 15m (a write: the 30m proof is void) and seals it at the 15m seal's own
    check, t2 (bars_fetch._local_tail_repair). The retry pass re-derives the 30m from the same 15m: a
    write claiming t1 would lose to the t2 seal (bars_sqlite._drop_stale_sealed drops every row, put_bars
    returns 0) and the 30m would stay unproven. The rows it resamples were checked at t2."""
    sym = "ZZSEAL"
    wall = _Wall(float(intraday.settled_at(FRI) + 300))           # the nightly pass asks at 20:06
    monkeypatch.setattr(intraday, "time", wall)
    intraday.complete_session(FRI, [sym], fetch=provider([]), n_workers=1, now=AFTER)
    assert all(intraday.known_complete(FRI)(sym, tf) for tf in ffseed.GATED_TFS)
    t1, t2 = wall.t, wall.t + 1800.0
    lo, _hi = intraday.day_bounds(FRI)
    end = float(et(FRI, 20, 0))
    bs.record_sealed(sym, "15", end, float(lo), t2)
    bs.put_bars(sym, "30", bars_fetch._derive_from_stored_base(sym, "30", lo))
    bs.record_sealed(sym, "30", end, float(lo), t2)
    proven = intraday.known_complete(FRI)
    assert proven(sym, "15") and not proven(sym, "30") and proven(sym, "60")
    assert bs.series_meta(sym, "15")["sealed_checked_at"] == t2 == bs.series_meta(sym, "30")["sealed_checked_at"]
    wrote = []
    real_store = intraday._store

    def spy(s, tf, rows, ck):
        n = real_store(s, tf, rows, ck)
        wrote.append((tf, ck, n))
        return n
    monkeypatch.setattr(intraday, "_store", spy)
    wall.t = t2 + 1800.0                                           # the retry pass, an hour after t1
    again = intraday.complete_session(FRI, [sym], fetch=provider([]), n_workers=1, now=AFTER)
    assert again["requests"] == 0 and again["tfs"]["15"]["current"] == 1 and again["tfs"]["60"]["current"] == 1
    assert len(wrote) == 1 and wrote[0][2] > 0, wrote              # put_bars wrote the re-derived rows
    assert wrote[0][:2] == ("30", t2) and t1 < t2                  # at the newest check of the rows it resamples
    assert (again["tfs"]["30"]["done"], again["tfs"]["30"]["failed"]) == (1, 0)
    assert intraday.known_complete(FRI)(sym, "30")


# ---- the measure: full, short and early-close fixtures -------------------------------------------

def _table(asof: date, tf: str, tails: dict) -> dict:
    """symbol -> its last regular bucket's ET minute (None = the whole session) on `asof`, after a whole
    prior session."""
    step, out = int(tf), {}
    prior = onemin.prev_session(asof)
    for sym, upto in tails.items():
        rows = day_bars(prior, step)
        rows += day_bars(asof, step) if upto is None else day_bars(asof, step, last=upto + step)
        out[(sym, tf)] = rows
    return out


def _read(table):
    def read(sym, tf, count):
        rows = table.get((sym, tf), [])
        return rows[-count:], len(rows[-count:])
    return read


def _yes(sym, tf):
    return True


def test_the_measure_counts_the_symbols_whose_last_bar_is_the_last_regular_bucket():
    table = _table(FRI, "5", {"FULL": None, "FULL2": None, "THIN": 15 * 60 + 40, "CUT": 10 * 60 + 15})
    data, st = ffseed.build_tf("5", ["FULL", "FULL2", "THIN", "CUT"], FRI, "B", read=_read(table), complete=_yes)
    assert st["last_bucket"] == et(FRI, 15, 55)
    assert (st["symbols"], st["reach_last"], st["tail_share"]) == (4, 2, 0.5)
    assert ffseed.completeness_of("5", st) == {"last_bucket": et(FRI, 15, 55), "reach_last": 2, "share": 0.5,
                                               "floor": 0.9, "proven": True}
    # 15:55 on a full day is not the last bucket's neighbour: one bucket short does not count
    table = _table(FRI, "5", {"NEAR": 15 * 60 + 50})
    assert ffseed.build_tf("5", ["NEAR"], FRI, "B", read=_read(table), complete=_yes)[1]["reach_last"] == 0


@pytest.mark.parametrize("tf, last_min", [("5", 12 * 60 + 55), ("15", 12 * 60 + 45), ("30", 12 * 60 + 30)])
def test_the_measure_on_an_early_close_day(tf, last_min):
    # the provider's day runs past 13:00 (post-market): the regular session's last bucket is still 12:5x
    table = _table(HALF, tf, {"FULL": None, "SHORT": 11 * 60})
    data, st = ffseed.build_tf(tf, ["FULL", "SHORT"], HALF, "B", read=_read(table), complete=_yes)
    assert st["last_bucket"] == et(HALF, 0, 0) + last_min * 60
    assert (st["symbols"], st["reach_last"], st["tail_share"]) == (2, 1, 0.5)
    assert fmt.read_served(data, "FULL")[-1]["t"] == st["last_bucket"]     # nothing from 13:00 on is packed
    assert fmt.read_served(data, "SHORT")[-1]["t"] == et(HALF, 11, 0)


def test_the_sixty_minute_measure_uses_the_session_grid():
    whole15 = day_bars(THU, 15) + day_bars(FRI, 15)
    cut15 = day_bars(THU, 15) + day_bars(FRI, 15, last=14 * 60 + 30)
    table = {("FULL", "60"): bars_fetch._resample_derived("60", whole15),
             ("CUT", "60"): bars_fetch._resample_derived("60", cut15)}
    data, st = ffseed.build_tf("60", ["FULL", "CUT"], FRI, "B", read=_read(table), complete=_yes)
    assert st["last_bucket"] == et(FRI, 15, 30) and (st["symbols"], st["reach_last"]) == (2, 1)


# ---- the refusal -----------------------------------------------------------------------------------

def _daily(asof: date, syms) -> dict:
    days, d = [], asof - timedelta(days=40)
    while d <= asof:
        if ffseed.is_trading_day(d):
            days.append(d)
        d += timedelta(days=1)
    return {(s, "D"): [{"t": x.isoformat(), "o": 10.0, "h": 11.0, "l": 9.5, "c": 10.5, "v": 7} for x in days]
            for s in syms}


NOW = datetime(2026, 11, 21, 1, 37, tzinfo=ZoneInfo("UTC"))
SYMS = ["AAA", "BBB", "CCC"]


def _short_table() -> dict:
    """5m: one symbol whole, two cut mid-session (33% reach the last bucket). 1m and D whole."""
    table = _table(FRI, "5", {"AAA": None, "BBB": 10 * 60 + 15, "CCC": 13 * 60})
    table.update(_table(FRI, "1", {s: None for s in SYMS}))
    table.update(_daily(FRI, SYMS))
    return table


def test_a_timeframe_under_the_completeness_floor_is_refused_alone(monkeypatch):
    table, handed = _short_table(), []
    built = ffseed.build(tfs=["1", "5", "D"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW,
                         min_symbols=1, complete=_yes, on_pack=lambda tf, data, entry: handed.append(tf))
    m = built["manifest"]
    assert set(m["tfs"]) == {"1", "D"} and handed == ["1", "D"]        # 5m: never handed over, never named
    r = m["refused"]["5"]
    assert r["reason"] == "1 of 3 symbols reach the session's last bucket (33.3%), floor 90%"
    assert r["complete"] == {"last_bucket": et(FRI, 15, 55), "reach_last": 1, "share": 0.3333, "floor": 0.9,
                             "proven": True}
    assert (m["tfs"]["1"]["symbols"], m["tfs"]["D"]["symbols"]) == (3, 3)
    # the floor is the timeframe's own variable, read at build time
    monkeypatch.setenv("FFSEED_MIN_TAIL_PCT_5", "30")
    m = ffseed.build(tfs=["1", "5", "D"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, min_symbols=1,
                     complete=_yes)["manifest"]
    assert set(m["tfs"]) == {"1", "5", "D"} and "refused" not in m
    assert m["tfs"]["5"]["complete"]["share"] == 0.3333 and m["tfs"]["5"]["complete"]["floor"] == 0.3
    monkeypatch.setenv("FFSEED_MIN_TAIL_PCT_5", "34")
    m = ffseed.build(tfs=["1", "5", "D"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, min_symbols=1,
                     complete=_yes)["manifest"]
    assert set(m["tfs"]) == {"1", "D"}


def test_a_whole_timeframe_is_published_and_records_its_completeness():
    table = _table(FRI, "5", {"AAA": None, "BBB": None, "CCC": None})
    table.update(_daily(FRI, SYMS))
    m = ffseed.build(tfs=["5", "D"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, min_symbols=1,
                     complete=_yes)["manifest"]
    assert set(m["tfs"]) == {"5", "D"} and "refused" not in m
    assert m["tfs"]["5"]["complete"] == {"last_bucket": et(FRI, 15, 55), "reach_last": 3, "share": 1.0,
                                         "floor": 0.9, "proven": True}
    assert m["tfs"]["5"]["skipped"]["incomplete"] == 0
    assert "complete" not in m["tfs"]["D"]                               # a daily pack has no intraday tail


def test_unproven_symbols_are_left_out_and_the_symbol_floor_then_refuses_the_timeframe_alone(monkeypatch):
    table = _table(FRI, "5", {"AAA": None, "BBB": None, "CCC": None})
    table.update(_daily(FRI, SYMS))
    monkeypatch.setattr(ffseed, "MIN_SYMBOLS", 2)
    only_aaa = lambda sym, tf: sym == "AAA"                               # noqa: E731
    m = ffseed.build(tfs=["5", "D"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, complete=only_aaa)["manifest"]
    assert set(m["tfs"]) == {"D"}
    assert m["refused"]["5"]["reason"] == "1 symbols, floor 2" and m["refused"]["5"]["incomplete"] == 2
    # nothing fit at all: nothing is published
    with pytest.raises(ffseed.SeedBuildError, match="no timeframe is fit to publish: tf 5: 1 symbols, floor 2"):
        ffseed.build(tfs=["5"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, complete=only_aaa)
    # and a floor on D still refuses the whole build, a gated timeframe before it or not
    monkeypatch.setenv("FFSEED_MIN_SYMBOLS_D", "4")
    with pytest.raises(ffseed.SeedBuildError, match="tf D: 3 symbols, floor 4: refusing to publish"):
        ffseed.build(tfs=["5", "D"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, complete=_yes)


def test_a_refused_timeframe_is_never_uploaded_and_the_manifest_says_so(monkeypatch):
    from api.services import data_sync
    table, puts = _short_table(), {}
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", lambda k, b, ct: puts.update({k: b}) or True)
    monkeypatch.setattr(ffseed, "prune", lambda *a: [])
    m = ffseed.build_and_publish(tfs=["1", "5", "D"], symbols=SYMS, asof=FRI, read=_read(table), min_symbols=1,
                                 complete=_yes)
    assert list(puts) == [m["tfs"]["1"]["key"], m["tfs"]["D"]["key"], "ffseed/latest.json"]
    published = json.loads(puts["ffseed/latest.json"])
    assert set(published["tfs"]) == {"1", "D"} and set(published["refused"]) == {"5"}
    assert not any("/5.ffs" in k for k in puts)


# ---- D and 1m are not gated ----------------------------------------------------------------------

def test_daily_and_one_minute_are_built_without_the_proof_and_never_refused_with_the_others():
    table = _short_table()
    asked = []

    def nobody(sym, tf):
        asked.append(tf)
        return False                                 # no intraday series is proven complete

    built = ffseed.build(tfs=["1", "5", "D"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW,
                         min_symbols=1, complete=nobody)
    m = built["manifest"]
    assert set(asked) == {"5"}                       # the proof is never asked about 1m or D
    assert set(m["tfs"]) == {"1", "D"} and set(m["refused"]) == {"5"}
    assert m["refused"]["5"]["reason"] == "0 symbols, floor 1" and m["refused"]["5"]["incomplete"] == 3
    # their packs are exactly what the builder made before the gate existed: every symbol, same bytes
    for tf in ("1", "D"):
        # (D is the full-depth pack since zero-network PR 3.1: every symbol's whole series, so the trailer says `whole`)
        pb = fmt.PackBuilder(tf, asof=FRI.isoformat(), build=m["build"], depth=ffseed.depth_for(tf),
                             whole=tf == "D" and ffseed.daily_is_full(ffseed.depth_for(tf)))
        for sym in SYMS:
            pb.add_served(sym, ffseed.select_window(table[(sym, tf)], tf, ffseed.depth_for(tf), 20261120))
        assert built["packs"][tf] == pb.finish(), tf
        assert m["tfs"][tf]["skipped"]["incomplete"] == 0
    # 1m is measured (no floor, no proof); D is not an intraday pack
    assert m["tfs"]["1"]["complete"] == {"last_bucket": et(FRI, 15, 59), "reach_last": 3, "share": 1.0,
                                         "floor": None, "proven": False}
    assert "complete" not in m["tfs"]["D"]
    # the default proof is the pass's ledger: with none written (this test's private DATA_DIR) nothing
    # intraday is packed, and 1m and D still are
    m = ffseed.build(tfs=["1", "5", "15", "30", "60", "D"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW,
                     min_symbols=1)["manifest"]
    assert set(m["tfs"]) == {"1", "D"} and set(m["refused"]) == set(ffseed.GATED_TFS)


def test_a_short_one_minute_pack_is_measured_and_still_published(monkeypatch):
    # (2026-12-05) a 1m symbol that does not end on the closing minute is packed only on the 1m pass's proof
    # (ffseed_onemin THE PROOF): a device hands such a copy out as whole only when the manifest says `proven`.
    table = _table(FRI, "1", {"AAA": None, "BBB": 10 * 60 + 15, "CCC": 13 * 60})
    m = ffseed.build(tfs=["1"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, min_symbols=1)["manifest"]
    assert set(m["tfs"]) == {"1"} and "refused" not in m               # no proof at all: still published, never refused
    e = m["tfs"]["1"]
    assert (e["symbols"], e["skipped"]["incomplete"]) == (1, 2)
    assert e["complete"] == {"last_bucket": et(FRI, 15, 59), "reach_last": 1, "share": 1.0, "floor": None, "proven": True}
    # BBB proven by the pass, CCC not
    monkeypatch.setattr(onemin, "_store_rev", lambda sym: 7)
    monkeypatch.setattr(onemin, "_day_tail", lambda sym, tf, d: et(FRI, 10, 15) if tf == "1" else et(FRI, 10, 15))
    monkeypatch.setattr(onemin, "_bucket_vol", lambda sym, t5: (100.0, 100.0))
    onemin.save_complete({"v": 1, "asof": FRI.isoformat(), "symbols": {"BBB": [7, 1.0], "CCC": [6, 1.0]}})
    e = ffseed.build(tfs=["1"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, min_symbols=1)["manifest"]["tfs"]["1"]
    assert (e["symbols"], e["skipped"]["incomplete"]) == (2, 1)
    assert (e["complete"]["reach_last"], e["complete"]["share"], e["complete"]["proven"]) == (1, 0.5, True)
    # a caller's own proof for the gated timeframes brings no 1m proof with it: every symbol packed, not `proven`
    e = ffseed.build(tfs=["1"], symbols=SYMS, asof=FRI, read=_read(table), now=NOW, min_symbols=1,
                     complete=_yes)["manifest"]["tfs"]["1"]
    assert (e["symbols"], e["complete"]["share"], e["complete"]["proven"]) == (3, 0.3333, False)


# ---- the nightly sequence ------------------------------------------------------------------------

@pytest.fixture
def seq(monkeypatch):
    log = []
    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: log.append(("1m", asof)) or {"not_reached": 0})
    monkeypatch.setattr(onemin, "retention", lambda asof: log.append(("retention", asof)))
    monkeypatch.setattr(intraday, "complete_session", lambda asof, **kw: log.append(("intraday", asof)) or {})

    def bp(asof):
        log.append(("publish", asof))
        return {"build": "B", "asof": asof.isoformat(), "tfs": {}, "refused": {"30": {"reason": "x"}}}
    monkeypatch.setattr(ffseed, "build_and_publish", bp)
    return log


def test_nightly_completes_the_intraday_session_after_the_1m_pass_and_before_the_build(seq, monkeypatch):
    ffseed.nightly(FRI)
    assert seq == [("1m", FRI), ("intraday", FRI), ("publish", FRI), ("retention", FRI)]
    assert ffseed._read_marker() == 20261120
    seq.clear()
    monkeypatch.setenv("FFSEED_INTRADAY_BACKFILL", "0")          # off: the build then refuses what is unproven
    ffseed.nightly(FRI)
    assert seq == [("1m", FRI), ("publish", FRI), ("retention", FRI)]


def test_a_failed_intraday_pass_never_stops_the_publish(seq, monkeypatch):
    def boom(asof, **kw):
        raise RuntimeError("x")
    monkeypatch.setattr(intraday, "complete_session", boom)
    assert ffseed.nightly(FRI)["asof"] == "2026-11-20"
    assert seq == [("1m", FRI), ("publish", FRI), ("retention", FRI)]


# ---- a refused gated timeframe is not final for the night ----------------------------------------

@pytest.fixture
def night(monkeypatch):
    """The builder loop with the provider-facing parts stubbed. `script["passes"]` is what each intraday
    pass returns and `script["refusals"]` the timeframes each build refuses, in order (the last repeats;
    an exception in either list is raised)."""
    from api.services import data_sync
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(ffseed, "_force_spent_said", "")
    # the process-level state a test must not inherit from another (a fresh worker process)
    monkeypatch.setattr(ffseed, "_force_gap_said", "", raising=False)
    monkeypatch.setattr(ffseed, "_retry_runs", {}, raising=False)
    monkeypatch.delenv("FFSEED_GATED_RETRIES", raising=False)
    monkeypatch.delenv("FFSEED_FORCE_ASOF", raising=False)
    log, script, builds = [], {"passes": [], "refusals": []}, [0]

    def take(key, default):
        q = script[key]
        item = q.pop(0) if len(q) > 1 else (q[0] if q else default)
        if isinstance(item, Exception):
            raise item
        return item

    def the_pass(asof, **kw):
        log.append(("pass", asof))
        return take("passes", {"tfs": {"5": {"done": 0}}})

    def bp(asof):
        refused = list(take("refusals", []))
        builds[0] += 1
        log.append(("publish", asof, tuple(refused)))
        m = {"build": f"B{builds[0]}", "asof": asof.isoformat(),
             "tfs": {tf: {"symbols": 1, "bytes": 1} for tf in ffseed.SEED_TFS if tf not in refused}}
        if refused:
            m["refused"] = {tf: {"reason": "x"} for tf in refused}
        return m

    monkeypatch.setattr(onemin, "backfill", lambda asof, **kw: {"not_reached": 0})
    monkeypatch.setattr(onemin, "retention", lambda asof: None)
    monkeypatch.setattr(intraday, "complete_session", the_pass)
    monkeypatch.setattr(ffseed, "build_and_publish", bp)
    return log, script


def at(d: date, h: int, m: int) -> datetime:
    return datetime(d.year, d.month, d.day, h, m, tzinfo=ET)


def test_a_refused_gated_timeframe_is_retried_on_a_later_tick_until_it_is_published(night):
    log, script = night
    script["passes"] = [{"tfs": {"30": {"done": 0}}}, {"tfs": {"30": {"done": 12}, "60": {"done": 12}}}]
    script["refusals"] = [["30", "60"], []]
    ffseed._write_marker(20261119)
    m1 = ffseed.tick(at(FRI, 20, 20))
    assert sorted(m1["refused"]) == ["30", "60"] and ffseed._read_marker() == 20261120
    assert ffseed._read_retry() == {"asof": "2026-11-20", "tries": 0, "tfs": ["30", "60"]}
    assert ffseed.gated_retry_due(at(FRI, 20, 50)) == FRI
    m2 = ffseed.tick(at(FRI, 20, 50))                       # the next tick: the pass again, then the build
    assert m2["build"] == "B2" and "refused" not in m2 and set(m2["tfs"]) == set(ffseed.SEED_TFS)
    assert log == [("pass", FRI), ("publish", FRI, ("30", "60")), ("pass", FRI), ("publish", FRI, ())]
    assert ffseed._read_retry() == {} and ffseed.gated_retry_due(at(FRI, 21, 20)) is None
    assert ffseed.tick(at(FRI, 21, 20)) is None and len(log) == 4


def test_the_gated_retry_is_bounded_and_does_not_republish_when_the_pass_proved_nothing_new(night, monkeypatch):
    log, script = night
    script["passes"] = [{"tfs": {"30": {"done": 0}}}, {"tfs": {"30": {"done": 0, "current": 9}}},
                        {"tfs": {"30": {"done": 5}}}]
    script["refusals"] = [["30"]]                           # every build refuses it
    ffseed._write_marker(20261119)
    ffseed.tick(at(FRI, 20, 20))
    assert ffseed.tick(at(FRI, 20, 50)) is None            # retry 1: nothing new proved, nothing published
    assert log == [("pass", FRI), ("publish", FRI, ("30",)), ("pass", FRI)]
    assert ffseed._read_retry()["tries"] == 1
    m = ffseed.tick(at(FRI, 21, 20))                        # retry 2: 5 more series, a rebuild, still refused
    assert m["build"] == "B2" and sorted(m["refused"]) == ["30"]
    assert ffseed._read_retry() == {"asof": "2026-11-20", "tries": 2, "tfs": ["30"]}
    for later in (at(FRI, 21, 50), at(SAT, 9, 0), at(SUN, 9, 0)):
        assert ffseed.gated_retry_due(later) is None and ffseed.tick(later) is None     # the bound: 2
    assert log == [("pass", FRI), ("publish", FRI, ("30",)), ("pass", FRI), ("pass", FRI), ("publish", FRI, ("30",))]
    monkeypatch.setenv("FFSEED_GATED_RETRIES", "3")         # read at tick time
    assert ffseed.gated_retry_due(at(SAT, 9, 30)) == FRI
    monkeypatch.setenv("FFSEED_INTRADAY_BACKFILL", "0")     # no pass, no retry
    assert ffseed.gated_retry_due(at(SAT, 9, 30)) is None


def test_a_retry_is_counted_before_its_work_so_a_failure_inside_it_cannot_loop(night):
    log, script = night
    script["passes"] = [{"tfs": {"30": {"done": 0}}}, RuntimeError("the provider client died"),
                        {"tfs": {"30": {"done": 4}}}]
    script["refusals"] = [["30"], ffseed.SeedBuildError("tf D: 3 symbols, floor 1500: refusing to publish")]
    ffseed._write_marker(20261119)
    ffseed.tick(at(FRI, 20, 20))
    assert ffseed.tick(at(FRI, 20, 50)) is None            # retry 1: the pass raised
    assert ffseed._read_retry()["tries"] == 1
    with pytest.raises(ffseed.SeedBuildError):             # retry 2: the rebuild was unfit to publish
        ffseed.tick(at(FRI, 21, 20))
    assert ffseed._read_retry()["tries"] == 2
    assert ffseed.tick(at(FRI, 21, 50)) is None and ffseed.gated_retry_due(at(FRI, 21, 50)) is None
    assert log == [("pass", FRI), ("publish", FRI, ("30",)), ("pass", FRI), ("pass", FRI)]


def test_the_retry_waits_for_the_quiet_gap_and_never_runs_in_a_later_session(night, monkeypatch):
    log, script = night
    # FFSEED_BUILD_AFTER_MIN below the extended close: the build runs at 16:35, the pass cannot yet
    monkeypatch.setattr(ffseed, "BUILD_AFTER_MIN", 16 * 60 + 30)
    script["passes"] = [{"skipped": "session not settled", "tfs": {}}, {"tfs": {"5": {"done": 9}}}]
    script["refusals"] = [list(ffseed.GATED_TFS), []]
    ffseed._write_marker(20261119)
    m1 = ffseed.tick(at(FRI, 16, 35))
    assert sorted(m1["tfs"]) == ["1", "D"] and ffseed._read_marker() == 20261120     # D and 1m are out
    for early in (at(FRI, 17, 5), at(FRI, 19, 35), at(FRI, 20, 0)):
        assert ffseed.tick(early) is None                  # not settled: no pass, no try spent
    assert len(log) == 2 and ffseed._read_retry()["tries"] == 0
    m2 = ffseed.tick(at(FRI, 20, 5))
    assert "refused" not in m2 and set(m2["tfs"]) == set(ffseed.SEED_TFS) and ffseed._read_retry() == {}
    # a refusal still pending when the next session opens is left to that session's own build
    monkeypatch.setattr(ffseed, "BUILD_AFTER_MIN", 20 * 60 + 15)
    ffseed._write_retry({"asof": "2026-11-20", "tries": 0, "tfs": ["30"]})
    n = len(log)
    assert ffseed.gated_retry_due(at(SUN, 12, 0)) == FRI   # the weekend is the gap
    for later in (at(MON, 4, 0), at(MON, 10, 0), at(MON, 16, 30), at(MON, 20, 5)):
        assert ffseed.gated_retry_due(later) is None, later
        assert ffseed.tick(later) is None and len(log) == n and ffseed._read_retry()["tries"] == 0
    script["passes"], script["refusals"] = [{"tfs": {"5": {"done": 1}}}], [[]]
    m3 = ffseed.tick(at(MON, 20, 20))                       # Monday's own build
    assert m3["asof"] == "2026-11-23" and ffseed._read_retry() == {}


def _force_friday(script, monkeypatch):
    script["passes"] = [{"tfs": {"60": {"done": 0}}}, {"tfs": {"60": {"done": 3}}}]
    script["refusals"] = [["60"], []]
    ffseed._write_marker(20261120)                          # Friday is already published
    monkeypatch.setenv("FFSEED_FORCE_ASOF", "2026-11-20")


def test_a_forced_rebuild_that_refused_is_retried_without_touching_the_forced_marker(night, monkeypatch):
    log, script = night
    _force_friday(script, monkeypatch)
    m1 = ffseed.tick(at(SAT, 10, 0))
    assert sorted(m1["refused"]) == ["60"] and ffseed._read_forced() == "2026-11-20"
    m2 = ffseed.tick(at(SAT, 10, 30))                       # not the force again: the gated retry
    assert m2["build"] == "B2" and "refused" not in m2 and ffseed._read_forced() == "2026-11-20"
    assert log == [("pass", FRI), ("publish", FRI, ("60",)), ("pass", FRI), ("publish", FRI, ())]
    assert ffseed.tick(at(SAT, 11, 0)) is None and ffseed.tick(at(SAT, 11, 30)) is None and len(log) == 4


def test_a_forced_rebuild_that_refuses_says_so(night, monkeypatch, caplog):
    log, script = night
    _force_friday(script, monkeypatch)
    caplog.set_level(logging.WARNING, logger="api.services.ffseed")
    ffseed.tick(at(SAT, 10, 0))
    said = [r.getMessage() for r in caplog.records if "forced rebuild of 2026-11-20 REFUSED" in r.getMessage()]
    assert len(said) == 1 and "['60']" in said[0] and ".last_ffseed_forced" in said[0]


def test_a_spent_force_says_so_once_and_names_the_file(night, monkeypatch, caplog):
    log, script = night
    _force_friday(script, monkeypatch)
    caplog.set_level(logging.WARNING, logger="api.services.ffseed")
    for minute in (0, 30):
        ffseed.tick(at(SAT, 10, minute))
    ffseed.tick(at(SAT, 11, 0))
    ffseed.tick(at(SAT, 11, 30))
    spent = [r.getMessage() for r in caplog.records if "already force-built" in r.getMessage()]
    assert len(spent) == 1 and ".last_ffseed_forced" in spent[0] and "FFSEED_FORCE_ASOF=2026-11-20" in spent[0]


def test_a_force_after_its_sessions_quiet_gap_closed_is_refused_and_not_spent(night, monkeypatch, caplog):
    """Friday is still the newest closed session on Monday until 20:15, but its quiet gap closed at 04:00:
    a force then could only publish every gated timeframe refused, and would burn the force."""
    log, script = night
    _force_friday(script, monkeypatch)
    caplog.set_level(logging.WARNING, logger="api.services.ffseed")
    for minute in (0, 30):
        assert ffseed.tick(at(MON, 10, minute)) is None
    assert log == [] and ffseed._read_forced() == ""
    said = [r.getMessage() for r in caplog.records if "FFSEED_FORCE_ASOF=2026-11-20" in r.getMessage()]
    assert len(said) == 1 and "a later session has begun (2026-11-23)" in said[0] and "not spent" in said[0]


def test_a_force_before_its_sessions_quiet_gap_waits_for_it(night, monkeypatch, caplog):
    log, script = night
    monkeypatch.setattr(ffseed, "BUILD_AFTER_MIN", 16 * 60 + 30)      # Friday is the newest closed at 16:30
    _force_friday(script, monkeypatch)
    caplog.set_level(logging.WARNING, logger="api.services.ffseed")
    for early in (at(FRI, 16, 45), at(FRI, 19, 45)):
        assert ffseed.tick(early) is None
    assert log == [] and ffseed._read_forced() == ""
    said = [r.getMessage() for r in caplog.records if "FFSEED_FORCE_ASOF=2026-11-20" in r.getMessage()]
    assert len(said) == 1 and "session not settled" in said[0]
    m = ffseed.tick(at(FRI, 20, 5))                                   # the gap is open: the force runs
    assert m["asof"] == "2026-11-20" and ffseed._read_forced() == "2026-11-20"
    assert log == [("pass", FRI), ("publish", FRI, ("60",))]


def test_a_force_gives_its_refusals_fresh_retries_and_says_how_many(night, monkeypatch, caplog):
    log, script = night
    script["passes"] = [{"tfs": {"60": {"done": 0}}}] * 4 + [{"tfs": {"60": {"done": 3}}}]
    script["refusals"] = [["60"], ["60"], []]
    ffseed._write_marker(20261119)
    for t in (at(FRI, 20, 20), at(FRI, 20, 50), at(FRI, 21, 20)):     # the nightly and both retries
        ffseed.tick(t)
    assert ffseed._read_retry()["tries"] == 2 and ffseed.gated_retry_due(at(SAT, 9, 0)) is None
    monkeypatch.setenv("FFSEED_FORCE_ASOF", "2026-11-20")
    caplog.set_level(logging.WARNING, logger="api.services.ffseed")
    m = ffseed.tick(at(SAT, 10, 0))
    assert sorted(m["refused"]) == ["60"] and ffseed._read_retry()["tries"] == 0
    said = [r.getMessage() for r in caplog.records if "forced rebuild of 2026-11-20 REFUSED" in r.getMessage()]
    assert len(said) == 1 and "2 gated retries" in said[0]
    m = ffseed.tick(at(SAT, 10, 30))                                  # the retry the line promised
    assert m is not None and "refused" not in m and log[-2:] == [("pass", FRI), ("publish", FRI, ())]


@pytest.mark.parametrize("env", ["FFSEED_GATED_RETRIES", "FFSEED_INTRADAY_BACKFILL"])
def test_a_forced_rebuild_whose_refusal_cannot_be_retried_says_so(night, monkeypatch, caplog, env):
    log, script = night
    _force_friday(script, monkeypatch)
    monkeypatch.setenv(env, "0")
    caplog.set_level(logging.WARNING, logger="api.services.ffseed")
    ffseed.tick(at(SAT, 10, 0))
    said = [r.getMessage() for r in caplog.records if "forced rebuild of 2026-11-20 REFUSED" in r.getMessage()]
    assert len(said) == 1 and "will NOT be retried" in said[0] and f"{env}=0" in said[0]
    assert ffseed.tick(at(SAT, 10, 30)) is None


# ---- the retry's own bounds: what it counts, when it rebuilds -------------------------------------

def test_a_retry_whose_count_cannot_be_written_is_still_bounded_in_process(night, tmp_path):
    log, script = night
    script["passes"] = [{"tfs": {"30": {"done": 0}}}]                 # no pass ever proves anything
    script["refusals"] = [["30"]]
    ffseed._write_marker(20261119)
    ffseed.tick(at(FRI, 20, 20))
    assert ffseed._read_retry()["tries"] == 0
    (tmp_path / ".ffseed_gated_retry.tmp").mkdir()                   # from here on the state cannot be written
    for h in range(1, 6):
        ffseed.tick(at(SAT, h, 0))
    assert log == [("pass", FRI), ("publish", FRI, ("30",)), ("pass", FRI), ("pass", FRI)]
    assert ffseed._read_retry()["tries"] == 0                         # the file never moved: the process counted


@pytest.mark.parametrize("tries", ["two", 1.5, True, -1, None])
def test_a_retry_count_that_is_not_a_whole_number_is_spent_never_zero(night, tmp_path, tries):
    (tmp_path / ".ffseed_gated_retry").write_text(
        json.dumps({"asof": "2026-11-20", "tries": tries, "tfs": ["30"]}), encoding="ascii")
    assert ffseed.gated_retry_due(at(SAT, 9, 0)) is None
    ffseed.note_refused(FRI, {"refused": {"30": {"reason": "x"}}})    # a rebuild of that session refused it again
    assert ffseed.gated_retry_due(at(SAT, 9, 0)) is None
    ffseed.note_refused(MON, {"refused": {"30": {"reason": "x"}}})    # another session starts its own count
    assert ffseed._read_retry()["tries"] == 0 and ffseed.gated_retry_due(at(MON, 21, 0)) == MON


def test_a_retry_whose_pass_ends_after_the_quiet_gap_closed_does_not_rebuild(night, monkeypatch, caplog):
    log, script = night
    t = [0.0]
    monkeypatch.setattr(ffseed, "_mono", lambda: t[0], raising=False)
    inner = intraday.complete_session

    def half_an_hour(asof, **kw):
        t[0] += 1800.0
        return inner(asof, **kw)
    monkeypatch.setattr(intraday, "complete_session", half_an_hour)
    script["passes"] = [{"tfs": {"30": {"done": 0}}}, {"tfs": {"30": {"done": 5}}}]
    script["refusals"] = [["30"]]
    ffseed._write_marker(20261119)
    ffseed.tick(at(FRI, 20, 20))
    m = ffseed.tick(at(SUN, 12, 0))                                   # ends 12:30 Sunday: rebuilt
    assert m is not None and log[-1] == ("publish", FRI, ("30",))
    caplog.set_level(logging.WARNING, logger="api.services.ffseed")
    n = len(log)
    assert ffseed.tick(at(MON, 3, 40)) is None                        # ends 04:10 Monday: the gap has closed
    assert log[n:] == [("pass", FRI)] and ffseed._read_retry()["tries"] == 2
    assert any("after the quiet gap closed" in r.getMessage() for r in caplog.records)


def test_a_retry_rebuilds_only_when_a_refused_timeframe_or_its_base_proved_more(night):
    log, script = night
    script["refusals"] = [["30"]]
    script["passes"] = [{"tfs": {"30": {"done": 0}}},
                        {"tfs": {"5": {"done": 40}, "60": {"done": 40}, "30": {"done": 0}}},   # only the others
                        {"tfs": {"15": {"done": 2}, "30": {"done": 0}}}]                     # 30m's own base
    ffseed._write_marker(20261119)
    ffseed.tick(at(FRI, 20, 20))
    assert ffseed.tick(at(FRI, 20, 50)) is None and log[-1] == ("pass", FRI)
    m = ffseed.tick(at(FRI, 21, 20))
    assert m["build"] == "B2" and log[-1] == ("publish", FRI, ("30",))


def test_what_a_retry_counts_as_new_for_the_refused_timeframes():
    s = {"tfs": {"5": {"done": 7}, "15": {"done": 3}, "30": {"done": 1}, "60": {"done": 0}}}
    assert ffseed._proved_for_refused(s, ["30"]) == 4                 # its own and its 15m base's
    assert ffseed._proved_for_refused(s, ["60"]) == 3
    assert ffseed._proved_for_refused(s, ["5"]) == 7                  # 5m derives from nothing
    assert ffseed._proved_for_refused(s, ["15"]) == 3
    assert ffseed._proved_for_refused(s, ["5", "60"]) == 10
    assert ffseed._proved_for_refused(s, []) == 11                    # none named: every timeframe counts
    assert ffseed._proved_for_refused({"tfs": {}}, ["30"]) == 0


# ---- what a rebuild of a session already published republishes ---------------------------------

class FakeR2:
    """The bucket as build_and_publish and prune see it: objects by key, listed by prefix, deleted by key."""

    def __init__(self):
        self.objs = {}

    def put(self, key, data, content_type):
        self.objs[key] = bytes(data)
        return True

    def get(self, key):
        return self.objs.get(key)

    def builds(self):
        return sorted({k.split("/")[1] for k in self.objs if k.count("/") == 2})

    def get_paginator(self, _name):
        return self

    def paginate(self, Bucket, Prefix):                               # noqa: N803 - boto's names
        return [{"Contents": [{"Key": k} for k in sorted(self.objs) if k.startswith(Prefix)]}]

    def delete_object(self, Bucket, Key):                             # noqa: N803
        self.objs.pop(Key, None)


@pytest.fixture
def r2(monkeypatch):
    from api.services import data_sync
    b = FakeR2()
    monkeypatch.setattr(data_sync, "credentials_ok", lambda: True)
    monkeypatch.setattr(data_sync, "put_bytes", b.put)
    monkeypatch.setattr(data_sync, "get_bytes", b.get)
    monkeypatch.setattr(data_sync, "_client", lambda: b)
    monkeypatch.setattr(data_sync, "_bucket", lambda: "bucket")
    monkeypatch.delenv("FFSEED_KEEP", raising=False)
    return b


def _utc(d: date, h: int, m: int) -> datetime:
    return datetime(d.year, d.month, d.day, h, m, tzinfo=ZoneInfo("UTC"))


TUE = date(2026, 11, 24)


def test_a_same_session_rebuild_keeps_the_delta_from_the_previous_session_and_keeps_that_build(r2):
    """Devices hold Thursday's build overnight. Friday's first build diffs against it; a retry that
    republishes Friday must still give them a delta (not every full pack), and must not prune it."""
    from api.services import ffseed_delta as dl
    table = _table(FRI, "5", {s: None for s in SYMS})
    table.update(_daily(MON, SYMS))
    kw = dict(symbols=SYMS, read=_read(table), min_symbols=1, complete=_yes)
    b0 = ffseed.build_and_publish(tfs=["D"], asof=THU, now=_utc(FRI, 1, 31), **kw)       # no 5m on Thursday
    b1 = ffseed.build_and_publish(tfs=["5", "D"], asof=FRI, now=_utc(SAT, 1, 37), **kw)  # Friday's first
    b2 = ffseed.build_and_publish(tfs=["5", "D"], asof=FRI, now=_utc(SAT, 2, 7), **kw)   # Friday's retry
    assert b1["tfs"]["D"]["delta"]["base"] == b0["build"] and "delta" not in b1["tfs"]["5"]
    assert b2["tfs"]["D"]["delta"]["base"] == b0["build"]
    # a timeframe Thursday's build did not have: from the build that has it
    assert b2["tfs"]["5"]["delta"]["base"] == b1["build"]
    assert r2.builds() == sorted([b0["build"], b1["build"], b2["build"]])
    b3 = ffseed.build_and_publish(tfs=["5", "D"], asof=FRI, now=_utc(SAT, 2, 37), **kw)  # a second retry
    assert b3["tfs"]["D"]["delta"]["base"] == b0["build"] and b3["tfs"]["5"]["delta"]["base"] == b2["build"]
    assert r2.builds() == sorted([b0["build"], b2["build"], b3["build"]])      # the night's first goes, not b0
    # a device on Thursday's build applies the retry's delta and holds exactly the retry's pack
    held, new, d = r2.get(b0["tfs"]["D"]["key"]), r2.get(b3["tfs"]["D"]["key"]), b3["tfs"]["D"]["delta"]
    got = dl.apply_delta(held, r2.get(d["key"]))
    for sym in SYMS:
        want = fmt.decode_symbol(new, fmt.read_trailer(new), sym)
        assert all(list(got[sym][k]) == list(want[k]) for k in fmt.COLUMNS), sym
    # the next session's first build diffs against the newest build, and the older ones go
    b4 = ffseed.build_and_publish(tfs=["D"], asof=MON, now=_utc(TUE, 1, 31), **kw)
    assert b4["tfs"]["D"]["delta"]["base"] == b3["build"]
    assert r2.builds() == sorted([b3["build"], b4["build"]])


def test_a_same_session_rebuild_whose_split_read_failed_keeps_the_published_list(r2):
    kw = dict(tfs=["D"], symbols=SYMS, read=_read(_daily(MON, SYMS)), min_symbols=1)
    held = {"session": "2026-11-23", "symbols": {"BBB": 2.0}}
    b1 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 1, 37), splits=lambda a, s: held, **kw)
    assert b1["splits"] == held
    b2 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 2, 7), **kw)          # the read fails (offline)
    assert b2["splits"] == held and json.loads(r2.get("ffseed/latest.json"))["splits"] == held
    fresh = {"session": "2026-11-23", "symbols": {}}
    b3 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 2, 37), splits=lambda a, s: fresh, **kw)
    assert b3["splits"] == fresh                                              # an answer wins over the held list
    # another session's list is never carried over: the next session without an answer has none
    b4 = ffseed.build_and_publish(asof=MON, now=_utc(TUE, 1, 31), **kw)
    assert "splits" not in b4


def _d_only():
    return dict(tfs=["D"], symbols=SYMS, read=_read(_daily(MON, SYMS)), min_symbols=1)


def _applies(r2: FakeR2, held_key: str, delta_key: str, new_key: str) -> bool:
    """A device holding `held_key`'s pack that applies the delta holds exactly `new_key`'s pack."""
    from api.services import ffseed_delta as dl
    got, new = dl.apply_delta(r2.get(held_key), r2.get(delta_key)), r2.get(new_key)
    return all(list(got[s][k]) == list(fmt.decode_symbol(new, fmt.read_trailer(new), s)[k])
               for s in SYMS for k in fmt.COLUMNS)


def test_a_rebuild_whose_recorded_base_is_gone_diffs_against_the_published_build(r2):
    b0 = ffseed.build_and_publish(asof=THU, now=_utc(FRI, 1, 31), **_d_only())
    b1 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 1, 37), **_d_only())
    for key in [k for k in r2.objs if k.startswith(f"ffseed/{b0['build']}/")]:
        del r2.objs[key]                                       # the recorded base is gone from R2
    b2 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 2, 7), **_d_only())
    d = b2["tfs"]["D"]["delta"]                                # a delta all the same, from the published build
    assert d["base"] == b1["build"]
    assert _applies(r2, b1["tfs"]["D"]["key"], d["key"], b2["tfs"]["D"]["key"])


@pytest.mark.parametrize("tfs", [7, "D", ["D"]])
def test_a_malformed_recorded_base_reads_as_no_record_and_never_stops_a_rebuild(r2, tmp_path, tfs):
    ffseed.build_and_publish(asof=THU, now=_utc(FRI, 1, 31), **_d_only())
    b1 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 1, 37), **_d_only())
    path = tmp_path / ".ffseed_delta_base.json"
    rec = json.loads(path.read_text(encoding="ascii"))
    rec["manifest"]["tfs"] = tfs                               # still kind ffseed, still a build id
    path.write_text(json.dumps(rec), encoding="ascii")
    b2 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 2, 7), **_d_only())
    assert b2["tfs"]["D"]["delta"]["base"] == b1["build"]     # as with no record: the published build


def test_a_malformed_published_manifest_reads_as_none_and_never_stops_a_build(r2):
    r2.objs["ffseed/latest.json"] = json.dumps({"kind": fmt.KIND, "build": "20261120T0131Z",
                                                "asof": "2026-11-19", "tfs": 7}).encode()
    b1 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 1, 37), **_d_only())
    assert set(b1["tfs"]) == {"D"} and "delta" not in b1["tfs"]["D"]


# ---- a quiet session: the symbol did not trade on the as-of day ----------------------------------
# Measured on the 2026-12-04 pass (13,413 symbols): 1,598 symbols' 5m and 1,659 symbols' 15m answers held no bar of
# the as-of day, were counted `empty`, never proven, and so were in no pack.

def _held_through(st, sym, d, tfs=("5", "15", "30", "60")):
    whole15 = day_bars(d, 15)
    for tf in tfs:
        st.put(sym, tf, day_bars(d, 5) if tf == "5" else whole15 if tf == "15" else bars_fetch._resample_derived(tf, whole15))


def test_a_quiet_session_is_proven_when_the_answer_starts_on_the_stored_tails_day_and_nothing_shows_a_trade():
    st, calls = FakeStore(), []
    for sym in ("QUIET", "MIN1", "ONEFAIL", "SPLIT"):
        _held_through(st, sym, THU)
    st.put("MIN1", "1", day_bars(FRI, 1, first=11 * 60, last=11 * 60 + 3))      # its stored minutes show a Friday trade
    fetch = provider(calls, quiet={"QUIET", "MIN1", "ONEFAIL", "NOTHING"}, fail_tf={("ONEFAIL", "15")})

    def split(sym, tf, frm, to):                     # SPLIT: the 5m answer has no Friday bar, the 15m answer has
        rows = fetch(sym, tf, frm, to)
        return [b for b in rows if b["t"] < et(FRI, 0, 0)] if (sym, tf) == ("SPLIT", "5") else rows
    stats = intraday.complete_session(FRI, ["QUIET", "MIN1", "ONEFAIL", "SPLIT", "NOTHING"], **st.kw(split))
    proven = intraday.known_complete(FRI, rev=st.rev)
    # QUIET: asked from Thursday (the tail's day), answered with Thursday only: proven at every gated timeframe
    assert ("QUIET", "5", THU, FRI) in calls and ("QUIET", "15", THU, FRI) in calls
    assert all(proven("QUIET", tf) for tf in ffseed.GATED_TFS)
    assert st.last_ts("QUIET", "5") == et(THU, 19, 55)                         # nothing of Friday was invented
    for tf in ffseed.GATED_TFS:
        assert stats["tfs"][tf]["quiet"] == 1, tf
    # MIN1: another record (the stored 1m) shows a Friday trade, so the answers are short of it: nothing proven
    # ONEFAIL: its 15m read failed, and a failed read is no record: the 5m answer alone proves nothing
    # SPLIT: the 15m answer holds Friday, so the 5m answer without it is cut short (15m itself is whole)
    # NOTHING: no stored tail, so the request is for the as-of day alone, and its empty answer proves nothing
    assert not any(proven(s, tf) for s in ("MIN1", "ONEFAIL", "NOTHING") for tf in ffseed.GATED_TFS)
    assert not proven("SPLIT", "5") and proven("SPLIT", "15")
    assert stats["tfs"]["5"]["empty"] == 4 and stats["tfs"]["15"]["empty"] == 2
    assert stats["tfs"]["15"]["failed"] == 1
    # which day a proven-quiet symbol last traded; None for a symbol that traded, or is not proven
    day = intraday.quiet_day(FRI, complete=proven, last_ts=st.last_ts, daily_ymd=lambda s: 20261119)
    assert intraday.quiet_day(FRI, complete=proven, last_ts=st.last_ts, daily_ymd=lambda s: 20261120)("QUIET") is None
    assert day("QUIET") == THU and day("quiet") == THU
    assert day("SPLIT") is None and day("MIN1") is None and day("NOTHING") is None
    # the second run costs nothing and keeps the proof
    n = len(calls)
    again = intraday.complete_session(FRI, ["QUIET"], **st.kw(fetch))
    assert len(calls) == n and all(again["tfs"][tf]["current"] == 1 for tf in ffseed.GATED_TFS)


def test_the_builder_packs_a_proven_quiet_symbol_and_no_other_symbol_that_stops_before_the_asof_session():
    step = 5
    table = {("FULL", "5"): day_bars(THU, step) + day_bars(FRI, step),
             ("QUIET", "5"): day_bars(WED, step) + day_bars(THU, step),
             ("STALE", "5"): day_bars(WED, step) + day_bars(THU, step),
             ("LATER", "5"): day_bars(WED, step) + day_bars(THU, step)}
    quiet = {"QUIET": THU, "LATER": WED}.get          # LATER: its rows run PAST the day it is said to be quiet from
    data, st = ffseed.build_tf("5", ["FULL", "QUIET", "STALE", "LATER"], FRI, "B", read=_read(table), complete=_yes,
                               quiet=quiet)
    assert sorted(fmt.read_trailer(data)["symbols"]) == ["FULL", "QUIET"]
    assert (st["symbols"], st["quiet"], st["stale"], st["reach_last"]) == (2, 1, 2, 1)
    assert st["tail_share"] == 1.0                    # the share measures the symbols that traded
    assert ffseed.manifest_entry("5", "B", data, st)["quiet"] == 1
    assert ffseed.session_ymd_of(fmt.read_served(data, "QUIET")[-1], "5") == 20261119
    # without the proof (and for a caller's own `complete` with no `quiet`): stale, as it always was
    data, st = ffseed.build_tf("5", ["FULL", "QUIET"], FRI, "B", read=_read(table), complete=_yes)
    assert sorted(fmt.read_trailer(data)["symbols"]) == ["FULL"] and (st["stale"], st["quiet"]) == (1, 0)
    assert "quiet" not in ffseed.manifest_entry("5", "B", data, st)
    # 1m is not a proven timeframe: never
    table1 = {("QUIET", "1"): day_bars(THU, 1, first=9 * 60 + 30, last=16 * 60)}
    data, st = ffseed.build_tf("1", ["QUIET"], FRI, "B", read=_read(table1), quiet=quiet)
    assert (st["symbols"], st["stale"], st["quiet"]) == (0, 1, 0)


# ---- A THIN DAY (2026-12-07) ---------------------------------------------------------------------
def test_a_thin_day_is_proven_complete_and_a_day_with_real_volume_or_a_traded_intraday_bar_is_not(monkeypatch):
    names = ("THIN", "BUSY", "NODAILY", "ZERO15", "VOL15", "MIN0", "MIN1")
    st, calls = FakeStore(), []
    for sym in names:
        _held_through(st, sym, THU)
    st.put("MIN0", "1", day_bars(FRI, 1, first=11 * 60, last=11 * 60 + 3, v=0))   # stored minutes of under a share
    st.put("MIN1", "1", day_bars(FRI, 1, first=11 * 60, last=11 * 60 + 3, v=50))  # stored minutes that traded
    fetch = provider(calls, quiet=set(names))

    def answer(sym, tf, frm, to):                    # the 15m answer alone holds a Friday bar: of no volume / of 300
        rows = fetch(sym, tf, frm, to)
        if tf == "15" and sym in ("ZERO15", "VOL15"):
            rows = rows + day_bars(FRI, 15, first=10 * 60, last=10 * 60 + 15, v=0 if sym == "ZERO15" else 300)
        return rows
    shares = {"THIN": 40.0, "BUSY": 5000.0, "ZERO15": 8.0, "VOL15": 8.0, "MIN0": 3.0, "MIN1": 3.0}
    kw = dict(daily_ymd=lambda sym: 20261120, day_shares=lambda sym, d: shares.get(sym))
    stats = intraday.complete_session(FRI, list(names), **st.kw(answer, **kw))
    proven = intraday.known_complete(FRI, rev=st.rev)
    for sym in ("THIN", "ZERO15", "MIN0"):
        assert all(proven(sym, tf) for tf in ffseed.GATED_TFS), sym
    assert not any(proven(s, tf) for s in ("BUSY", "NODAILY", "MIN1") for tf in ffseed.GATED_TFS)
    assert not proven("VOL15", "5") and proven("VOL15", "15")        # its 15m traded: the 5m answer is cut short
    assert max(st.rows[("THIN", "5")]) < intraday.day_bounds(FRI)[0]   # nothing of Friday was written
    assert (stats["tfs"]["5"]["thin"], stats["tfs"]["5"]["quiet"], stats["tfs"]["5"]["empty"]) == (3, 3, 4)
    assert stats["tfs"]["15"]["thin"] == 2                            # THIN and MIN0; ZERO15's 15m holds the day
    # the limit is the daily's shares, and 0 turns the rule off
    assert intraday.thin_day(FRI, day_shares=lambda s, d: 999.0)("X") is True
    assert intraday.thin_day(FRI, day_shares=lambda s, d: 1000.0)("X") is False
    assert intraday.thin_day(FRI, day_shares=lambda s, d: None)("X") is False

    def broken(sym, d):
        raise RuntimeError("store down")
    assert intraday.thin_day(FRI, day_shares=broken)("X") is False
    monkeypatch.setenv("FFSEED_THIN_DAY_SHARES", "0")
    st2 = FakeStore()
    _held_through(st2, "THIN", THU)
    intraday.complete_session(FRI, ["THIN"], **st2.kw(provider([], quiet={"THIN"}), **kw))
    assert not any(intraday.known_complete(FRI, rev=st2.rev)("THIN", tf) for tf in ffseed.GATED_TFS)


def test_why_empty_names_the_clause_each_left_out_symbol_failed_and_decides_nothing():
    """WHY EMPTY (2026-12-08, diagnostics): every provider timeframe counted `empty` is counted once more under the
    first clause of the quiet / thin rules it failed (`empty_why`), with its name (`empty_samples`). The proof is
    the rules' own: the same symbols are proven as without the diagnostics."""
    names = ("THIN", "BUSY", "MIN1", "VOL15", "NOSEAM", "GONE", "NOTHING", "ONEFAIL")
    st, calls = FakeStore(), []
    for sym in ("THIN", "BUSY", "MIN1", "VOL15", "GONE", "ONEFAIL"):
        _held_through(st, sym, THU)
    _held_through(st, "NOSEAM", WED)                 # its stored tail is Wednesday's
    st.put("MIN1", "1", day_bars(FRI, 1, first=11 * 60, last=11 * 60 + 3, v=50))   # stored minutes that traded
    fetch = provider(calls, quiet=set(names), soft={"GONE"}, fail_tf={("ONEFAIL", "15")})

    def answer(sym, tf, frm, to):
        rows = fetch(sym, tf, frm, to)
        if tf == "15" and sym == "VOL15":            # the 15m answer alone holds a Friday bar of 300 shares
            rows = rows + day_bars(FRI, 15, first=10 * 60, last=10 * 60 + 15, v=300)
        if sym == "NOSEAM":                          # the answer holds Thursday, not the stored tail's Wednesday
            rows = [b for b in rows if b["t"] >= et(THU, 0, 0)]
        return rows
    shares = {"THIN": 40.0, "BUSY": 5000.0, "MIN1": 3.0, "VOL15": 8.0, "NOSEAM": 40.0, "GONE": 40.0,
              "NOTHING": 40.0, "ONEFAIL": 40.0}
    kw = dict(daily_ymd=lambda sym: 20261120, day_shares=lambda sym, d: shares.get(sym))
    stats = intraday.complete_session(FRI, list(names), **st.kw(answer, **kw))
    assert stats["empty_why"]["5"] == {
        "daily-not-thin": 1, "stored-volume-1m": 1, "answer-volume-15m": 1, "no-bar-of-the-stored-tails-day": 1,
        "no-rows": 1, "no-rows-nothing-stored": 1, "other-timeframe-unanswered": 1}
    assert stats["empty_why"]["15"] == {
        "daily-not-thin": 1, "stored-volume-1m": 1, "no-bar-of-the-stored-tails-day": 1, "no-rows": 1,
        "no-rows-nothing-stored": 1}
    samples = stats["empty_samples"]["5"]
    assert samples["daily-not-thin"] == ["BUSY"] and samples["stored-volume-1m"] == ["MIN1"]
    assert samples["answer-volume-15m"] == ["VOL15"] and samples["no-bar-of-the-stored-tails-day"] == ["NOSEAM"]
    assert samples["no-rows"] == ["GONE"] and samples["no-rows-nothing-stored"] == ["NOTHING"]
    assert samples["other-timeframe-unanswered"] == ["ONEFAIL"]
    # every empty is named once, and nothing else is
    for tf in ("5", "15"):
        assert sum(stats["empty_why"][tf].values()) == stats["tfs"][tf]["empty"], tf
    # the proof is the rules' own
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert all(proven("THIN", tf) for tf in ffseed.GATED_TFS)
    assert proven("VOL15", "15") and not proven("VOL15", "5")
    assert not any(proven(s, tf) for s in names if s not in ("THIN", "VOL15") for tf in ffseed.GATED_TFS)
    # the names kept are bounded
    st2 = FakeStore()
    many = [f"B{i:02d}" for i in range(intraday.EMPTY_SAMPLES + 3)]
    for sym in many:
        _held_through(st2, sym, THU)
    s2 = intraday.complete_session(FRI, many, **st2.kw(provider([], quiet=set(many)), daily_ymd=lambda s: 20261120,
                                                        day_shares=lambda s, d: 5000.0))
    assert s2["empty_why"]["5"] == {"daily-not-thin": len(many)}
    assert s2["empty_samples"]["5"]["daily-not-thin"] == many[:intraday.EMPTY_SAMPLES]


def test_the_other_timeframes_clean_nothing_is_a_record_and_a_plain_empty_or_a_trade_elsewhere_is_not():
    """(2026-12-09, `answered`) The provider's clean and complete "nothing" (`CleanEmpty`) at one timeframe says no bar
    of it lies in the range asked, the as-of day included: a record. So the OTHER timeframe's answer, holding the stored
    tail's day and no bar of the as-of day, proves its quiet (or thin) session, as it would beside an answer with rows.
    A plain empty list (no statement) is still no record (review of #3950), the empty timeframe itself is never proven,
    and every other record of the day still counts. Measured: the 2026-12-08 pass turned down 231 symbols' 5m and 70
    symbols' 15m for this one clause (`other-timeframe-unanswered`).
    (review of #4345) The clean nothing counts only when its range starts AFTER the other answer's last bar day (C15X:
    the vendor's 5m holds Thursday, its 15m says nothing from Thursday on: it contradicts itself, no evidence) and only
    with a stored daily (NODAILY)."""
    fam = ("C15", "C15X", "NODAILY", "S15", "C15MIN1", "C15THIN", "C15BUSY")
    names = fam + ("C5",)
    st, calls = FakeStore(), []
    for sym in fam:                                  # the vendor's 5m ends Wednesday; junk keeps the 15m tail Thursday
        _held_through(st, sym, WED, tfs=("5",))
        _held_through(st, sym, THU, tfs=("15", "30", "60"))
    _held_through(st, "C5", WED, tfs=("15", "30", "60"))      # C5: the other way round
    _held_through(st, "C5", THU, tfs=("5",))
    st.put("C15MIN1", "1", day_bars(FRI, 1, first=11 * 60, last=11 * 60 + 3, v=50))   # stored minutes that traded
    st.put("C15THIN", "1", day_bars(FRI, 1, first=11 * 60, last=11 * 60 + 3, v=0))    # minutes of under a share
    fetch = provider(calls, quiet=set(names))
    clean = {(s, "15") for s in fam if s != "S15"} | {("C5", "5")}
    cut = {(s, "5") for s in fam if s != "C15X"} | {("C5", "15")}     # those answers end on Wednesday

    def answer(sym, tf, frm, to):
        rows = fetch(sym, tf, frm, to)
        if (sym, tf) in clean:
            return intraday.CleanEmpty()             # the provider's clean "I hold nothing" for that range
        if (sym, tf) == ("S15", "15"):
            return []                                # no rows, and no statement
        return [b for b in rows if b["t"] < et(THU, 0, 0)] if (sym, tf) in cut else rows
    daily = {"C15THIN": 20261120, "C15BUSY": 20261120, "NODAILY": None}   # Friday dailies: 40 / 5,000 shares
    shares = {"C15THIN": 40.0, "C15BUSY": 5000.0}
    kw = dict(daily_ymd=lambda sym: daily.get(sym, 20261118), day_shares=lambda sym, d: shares.get(sym))
    stats = intraday.complete_session(FRI, list(names), **st.kw(answer, **kw))
    proven = intraday.known_complete(FRI, rev=st.rev)
    # C15 / C15THIN: the 5m answer holds Wednesday (the tail's day) and nothing later; the 15m's clean nothing from
    # Thursday on is a record: 5m proven (quiet / thin); the 15m, with no rows of its own, is not, nor its 30m / 60m
    for sym in ("C15", "C15THIN"):
        assert proven(sym, "5") and not any(proven(sym, tf) for tf in ("15", "30", "60")), sym
        assert st.last_ts(sym, "5") == et(WED, 19, 55)               # nothing later was invented
    # C5: the other way round; the derived series follow their proven 15m
    assert not proven("C5", "5") and all(proven("C5", tf) for tf in ("15", "30", "60"))
    # C15X: a clean nothing over a day the other answer has bars on; NODAILY: no stored daily; S15: a plain empty list;
    # C15MIN1: the stored minutes traded on Friday; C15BUSY: the daily shows a real Friday: nothing proven
    assert not any(proven(s, tf) for s in ("C15X", "NODAILY", "S15", "C15MIN1", "C15BUSY") for tf in ffseed.GATED_TFS)
    assert (stats["tfs"]["5"]["quiet"], stats["tfs"]["5"]["thin"], stats["tfs"]["15"]["quiet"]) == (2, 1, 1)
    assert stats["tfs"]["30"]["quiet"] == 1 and stats["tfs"]["60"]["quiet"] == 1
    assert stats["empty_why"]["5"] == {"other-timeframe-unanswered": 3, "daily-not-thin": 2, "no-rows": 1}
    assert stats["empty_samples"]["5"]["other-timeframe-unanswered"] == ["C15X", "NODAILY", "S15"]
    assert stats["empty_why"]["15"] == {"no-rows": 7}


def test_empty_tails_name_the_stored_tail_the_answer_does_not_hold_and_decide_nothing(monkeypatch):
    """(2026-12-09, EMPTY TAILS, diagnostics) For `no-rows` and `no-bar-of-the-stored-tails-day` the pass records, for a
    few names, the stored tail bar the provider's answer does not hold (ET time, inside the extended session or not, the
    source recorded for it) and the window asked, so the next nightly log says what wrote it. Nothing is decided."""
    st, calls = FakeStore(), []
    for sym in ("OFFSESS", "SEAM", "THIN"):
        _held_through(st, sym, WED if sym == "SEAM" else THU)
    for tf in ("5", "15"):                           # OFFSESS: an overnight print stored at 03:55 ET of the as-of day
        st.put("OFFSESS", tf, [bar(et(FRI, 3, 55))])
    fetch = provider(calls, quiet={"OFFSESS", "SEAM", "THIN"})

    def answer(sym, tf, frm, to):
        rows = fetch(sym, tf, frm, to)
        return [b for b in rows if b["t"] >= et(THU, 0, 0)] if sym == "SEAM" else rows   # SEAM: not Wednesday
    src = {"OFFSESS": "yfinance"}
    kw = dict(daily_ymd=lambda sym: 20261119, tail_source=lambda s, tf, t: src.get(s))
    stats = intraday.complete_session(FRI, ["OFFSESS", "SEAM", "THIN"], **st.kw(answer, **kw))
    tails = stats["empty_tails"]
    assert tails["5"]["no-rows"] == [{
        "sym": "OFFSESS", "tail": "2026-11-20 03:55", "tail_in_session": False, "tail_source": "yfinance",
        "asked": ["2026-11-20", "2026-11-20"], "deep": False, "rows": 0, "clean": False, "answer_last": None}]
    assert tails["5"]["no-bar-of-the-stored-tails-day"] == [{
        "sym": "SEAM", "tail": "2026-11-18 19:55", "tail_in_session": True, "tail_source": None,
        "asked": ["2026-11-18", "2026-11-20"], "deep": False, "rows": 16 * 12, "clean": False,
        "answer_last": "2026-11-19 19:55"}]
    # OFFSESS's 15m was asked from Thursday (its stored 30m / 60m tails), so it has rows: another clause, no tail
    assert sorted(tails["15"]) == ["no-bar-of-the-stored-tails-day"]
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert all(proven("THIN", tf) for tf in ffseed.GATED_TFS)          # THIN: quiet, proven, no tail recorded
    assert not any(proven(s, tf) for s in ("OFFSESS", "SEAM") for tf in ffseed.GATED_TFS)
    # decides nothing: a source read that throws leaves the proofs (and the counts) as they were; the names are capped
    st2 = FakeStore()
    for sym in ("OFFSESS", "SEAM", "THIN"):
        _held_through(st2, sym, WED if sym == "SEAM" else THU)
    for tf in ("5", "15"):
        st2.put("OFFSESS", tf, [bar(et(FRI, 3, 55))])

    def boom(s, tf, t):
        raise RuntimeError("provenance store down")
    monkeypatch.setattr(intraday, "EMPTY_TAILS", 1)
    s2 = intraday.complete_session(FRI, ["OFFSESS", "SEAM", "THIN"],
                                   **st2.kw(answer, daily_ymd=lambda sym: 20261119, tail_source=boom))
    assert s2["empty_why"] == stats["empty_why"] and s2["tfs"] == stats["tfs"]
    assert s2["empty_tails"]["5"]["no-rows"] == [{"sym": "OFFSESS", "error": "RuntimeError"}]
    assert intraday.known_complete(FRI, rev=st2.rev)("THIN", "5")
    # the real source read is read-only and answers None without a provenance store
    monkeypatch.setattr("api.services.bar_provenance._DB_PATH", os.path.join(os.environ["DATA_DIR"], "none.db"))
    assert intraday._tail_source("X", "5", 1) is None


def test_the_builder_packs_a_proven_thin_day_symbol_that_stops_before_the_asof_session():
    step = 5
    table = {("FULL", "5"): day_bars(THU, step) + day_bars(FRI, step),
             ("THIN", "5"): day_bars(WED, step) + day_bars(THU, step),
             ("BUSY", "5"): day_bars(WED, step) + day_bars(THU, step)}
    thin = {"THIN": True}.get
    data, st = ffseed.build_tf("5", ["FULL", "THIN", "BUSY"], FRI, "B", read=_read(table), complete=_yes, thin=thin)
    assert sorted(fmt.read_trailer(data)["symbols"]) == ["FULL", "THIN"]
    assert (st["symbols"], st["quiet"], st["thin"], st["stale"]) == (2, 1, 1, 1)
    # never without the gate's proof, whatever the daily says
    data, st = ffseed.build_tf("5", ["FULL", "THIN"], FRI, "B", read=_read(table),
                               complete=lambda sym, tf: sym == "FULL", thin=thin)
    assert sorted(fmt.read_trailer(data)["symbols"]) == ["FULL"] and (st["incomplete"], st["thin"]) == (1, 0)
    # 1m and the daily are not gated: never
    table1 = {("THIN", "1"): day_bars(THU, 1, first=9 * 60 + 30, last=16 * 60)}
    data, st = ffseed.build_tf("1", ["THIN"], FRI, "B", read=_read(table1), thin=thin)
    assert (st["symbols"], st["stale"]) == (0, 1) and "thin" not in st


# ---- review of #3948 / #3950 ---------------------------------------------------------------------

def test_an_answer_on_another_price_basis_is_never_joined_to_the_rows_stored_before_it():
    # the stored tail is two months back; since then the provider applied a 1-for-10 reverse split: its answer for
    # those same buckets opens ten times higher. Joined, the series would hold a tenfold cliff and be "complete".
    st, calls = FakeStore(), []
    old = date(2026, 9, 21)
    for sym in ("SPLIT", "SAME", "ONEFIX"):
        _held_through(st, sym, old)
    held5 = dict(st.rows[("ONEFIX", "5")])
    last = max(held5)
    st.rows[("ONEFIX", "5")][last] = dict(held5[last], o=held5[last]["o"] * 1.2)   # one bucket the provider corrected
    fetch = provider(calls)

    def answer(sym, tf, frm, to):
        rows = fetch(sym, tf, frm, to)
        return [dict(b, **{k: b[k] * 10 for k in "ohlc"}) for b in rows] if sym == "SPLIT" else rows
    before = dict(st.rows[("SPLIT", "5")])
    stats = intraday.complete_session(FRI, ["SPLIT", "SAME", "ONEFIX"], **st.kw(answer))
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert ("SPLIT", "5", old, FRI) in calls                          # asked from the tail's day (within the reach)
    assert not any(proven("SPLIT", tf) for tf in ffseed.GATED_TFS)
    assert st.rows[("SPLIT", "5")] == before                          # nothing of the other basis was written
    assert stats["tfs"]["5"]["basis"] == 1 and stats["tfs"]["15"]["basis"] == 1
    assert all(proven(s, tf) for s in ("SAME", "ONEFIX") for tf in ffseed.GATED_TFS)   # one moved bucket is not a basis
    # ...and the pass log names it with its ratio, the split factor, for the store's one basis authority (the heal)
    for tf in ("5", "15"):
        assert [(e["sym"], e["ratio"]) for e in stats["basis_samples"][tf]] == [("SPLIT", 10.0)], tf
        assert stats["basis_samples"][tf][0]["tail"].startswith("2026-09-21")
    assert intraday.basis_ratio([{"t": 10, "o": 4.0}, {"t": 20, "o": 5.0}], [{"t": 10, "o": 2.0}, {"t": 20, "o": 2.5}]) == 0.5
    assert intraday.basis_ratio([{"t": 10, "o": 4.0}], [{"t": 30, "o": 2.0}]) is None
    stored, answer = [{"t": 20, "o": 5.0}, {"t": 10, "o": 4.0}], [{"t": 10, "o": 2.0}, {"t": 20, "o": 50.0}]
    assert intraday.basis_ratio(stored, answer) == 10.0             # the NEWEST bucket both hold
    # the rule itself
    tail = [{"t": 10, "o": 5.0}, {"t": 20, "o": 5.0}]
    assert intraday.same_basis(tail, [{"t": 20, "o": 5.02}]) is True
    assert intraday.same_basis(tail, [{"t": 10, "o": 50.0}, {"t": 20, "o": 50.0}]) is False
    assert intraday.same_basis(tail, [{"t": 30, "o": 50.0}]) is None and intraday.same_basis(None, []) is None


def test_a_daily_bar_of_the_asof_day_or_an_empty_answer_is_never_a_quiet_session():
    st, calls = FakeStore(), []
    for sym in ("DAILY", "HALF", "QUIET"):
        _held_through(st, sym, THU)
    del st.rows[("HALF", "5")]                        # no stored 5m: its 5m request is for Friday alone, answered EMPTY
    fetch = provider(calls, quiet={"DAILY", "HALF", "QUIET"})
    daily = {"DAILY": 20261120, "QUIET": 20261119}.get            # DAILY: the stored daily HAS a bar of the as-of day
    stats = intraday.complete_session(FRI, ["DAILY", "HALF", "QUIET"], **st.kw(fetch, daily_ymd=daily))
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert all(proven("QUIET", tf) for tf in ffseed.GATED_TFS)
    assert not any(proven(s, tf) for s in ("DAILY", "HALF") for tf in ffseed.GATED_TFS)
    assert ("HALF", "5", FRI, FRI) in calls and stats["tfs"]["15"]["quiet"] == 1

    def broken(sym):
        raise RuntimeError("store down")
    st2 = FakeStore()
    _held_through(st2, "QUIET", THU)
    intraday.complete_session(FRI, ["QUIET"], **st2.kw(provider([], quiet={"QUIET"}), daily_ymd=broken))
    assert not any(intraday.known_complete(FRI, rev=st2.rev)("QUIET", tf) for tf in ffseed.GATED_TFS)


# --------------------------------------------------------------------------------------------
# DEPTH: a series short of a pack's depth is asked for once from further back
# --------------------------------------------------------------------------------------------

DEEP = {"5": 20, "15": 40}
#: A serve reach inside the depth window (the tests' windows are days, the serve path's are a year and more), so an entry
#: over DEEP proves its claim; `test_an_absent_proof_spans_what_the_chart_can_ask_for` holds the real reach.
_IN_WINDOW = lambda tf: 1  # noqa: E731


def test_a_series_short_of_a_packs_depth_is_asked_from_further_back_and_its_derived_series_rebuilt(monkeypatch):
    # (2026-12-09) a pack depth deeper than the whole answer holds in the regular session (20 days of 5m: 1,092 rows;
    # 40 days of 15m: 728), so every row of it is needed and written (see `keep_from` for an answer that holds more)
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_ROWS_5", "2000")
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_ROWS_15", "2000")
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_ROWS_30", "1000")
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_ROWS_60", "500")
    st, calls = FakeStore(), []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("THIN", tf, rows)                     # one morning's rows: short at every timeframe
    stats = intraday.complete_session(FRI, ["THIN"], **st.kw(provider(calls), depth=DEEP))
    assert sorted(calls) == [("THIN", "15", FRI - timedelta(days=40), FRI), ("THIN", "5", FRI - timedelta(days=20), FRI)]
    assert stats["tfs"]["5"]["deepened"] == 1 and stats["tfs"]["15"]["deepened"] == 1
    proven = intraday.known_complete(FRI, rev=st.rev)
    assert all(proven("THIN", tf) for tf in ffseed.GATED_TFS)
    # the store now reaches back the asked range at every timeframe, the derived ones rebuilt from the refetched 15m
    first = {tf: min(st.rows[("THIN", tf)]) for tf in ffseed.GATED_TFS}
    lo5, _ = intraday.day_bounds(FRI - timedelta(days=20))
    lo15, _ = intraday.day_bounds(FRI - timedelta(days=40))
    assert first["5"] < lo5 + 5 * 86400 and first["15"] < lo15 + 5 * 86400
    assert first["30"] < lo15 + 5 * 86400 and first["60"] < lo15 + 5 * 86400
    assert st.count("THIN", "60") >= 50
    # what was asked is recorded, and a second pass asks nothing: the series is proven and deep
    assert intraday.load_depth() == {"5": {"THIN": (FRI - timedelta(days=20)).isoformat()},
                                     "15": {"THIN": (FRI - timedelta(days=40)).isoformat()}}
    calls.clear()
    again = intraday.complete_session(FRI, ["THIN"], **st.kw(provider(calls), depth=DEEP))
    assert calls == [] and again["tfs"]["5"]["current"] == 1 and again["tfs"]["5"]["deepened"] == 0


def test_a_symbol_that_simply_trades_little_is_asked_that_far_back_only_once(monkeypatch):
    for tf in ffseed.GATED_TFS:
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "100000")       # never deep: it trades little
    st, calls = FakeStore(), []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("SLOW", tf, rows)
    intraday.complete_session(FRI, ["SLOW"], **st.kw(provider(calls), depth=DEEP))
    assert len(calls) == 2
    # a write voids the proof (the next night's fetch): the series is still short, and is NOT asked that far back again
    st.put("SLOW", "5", [bar(et(FRI, 19, 55))])
    st.put("SLOW", "15", [bar(et(FRI, 19, 45))])
    calls.clear()
    intraday.complete_session(FRI, ["SLOW"], **st.kw(provider(calls), depth=DEEP))
    assert sorted(calls) == [("SLOW", "15", FRI, FRI), ("SLOW", "5", FRI, FRI)]


def test_a_series_already_proven_for_the_session_and_still_short_is_asked_again_from_further_back(monkeypatch):
    for tf in ffseed.GATED_TFS:
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "400")
    st, calls = FakeStore(), []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("SHRT", tf, rows)
    intraday.complete_session(FRI, ["SHRT"], **st.kw(provider(calls)))            # proven, the depth request off
    assert all(intraday.known_complete(FRI, rev=st.rev)("SHRT", tf) for tf in ffseed.GATED_TFS)
    calls.clear()
    stats = intraday.complete_session(FRI, ["SHRT"], **st.kw(provider(calls), depth=DEEP))   # a rebuild of the session
    assert sorted(calls) == [("SHRT", "15", FRI - timedelta(days=40), FRI), ("SHRT", "5", FRI - timedelta(days=20), FRI)]
    assert stats["tfs"]["5"]["done"] == 1 and stats["tfs"]["60"]["done"] == 1
    assert all(intraday.known_complete(FRI, rev=st.rev)("SHRT", tf) for tf in ffseed.GATED_TFS)


def test_a_deep_series_is_never_asked_further_back(monkeypatch):
    for tf in ffseed.GATED_TFS:     # the morning's rows hold one regular-session row at every timeframe (60m: 09:30)
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "1")
    st, calls = FakeStore(), []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("DEEP", tf, rows)
    stats = intraday.complete_session(FRI, ["DEEP"], **st.kw(provider(calls), depth=DEEP))
    assert sorted(calls) == [("DEEP", "15", FRI, FRI), ("DEEP", "5", FRI, FRI)]
    assert stats["tfs"]["5"]["deepened"] == 0 and intraday.load_depth() == {}


def test_a_symbol_with_nothing_stored_that_did_not_trade_is_proven_quiet_by_a_depth_answer_and_an_empty_one_proves_nothing():
    st, calls = FakeStore(), []
    stats = intraday.complete_session(
        FRI, ["NEWQ", "NONE"], **st.kw(provider(calls, quiet={"NEWQ"}, empty={"NONE"}), depth=DEEP))
    proven = intraday.known_complete(FRI, rev=st.rev)
    # NEWQ: nothing stored, the answer holds earlier sessions and no bar of Friday, nothing shows a Friday trade
    assert all(proven("NEWQ", tf) for tf in ffseed.GATED_TFS)
    assert stats["tfs"]["5"]["quiet"] == 1
    assert max(st.rows[("NEWQ", "5")]) < intraday.day_bounds(FRI)[0]
    # NONE: an empty answer is not an answer, however far back it was asked
    assert not any(proven("NONE", tf) for tf in ffseed.GATED_TFS) and ("NONE", "5") not in st.rows
    # ...and with the depth request off, the same quiet symbol is never proven (a request for the as-of day alone)
    st2, calls2 = FakeStore(), []
    intraday.complete_session(FRI, ["NEWQ"], **st2.kw(provider(calls2, quiet={"NEWQ"})))
    assert not any(intraday.known_complete(FRI, rev=st2.rev)("NEWQ", tf) for tf in ffseed.GATED_TFS)


def test_the_depth_request_defaults():
    import os
    for tf in ("5", "15"):
        os.environ.pop(f"FFSEED_INTRADAY_DEPTH_DAYS_{tf}", None)
    try:
        assert intraday.depth_days("5") == 365 and intraday.depth_days("15") == 3200
        # 5m reaches exactly what the serve path reaches for a 5m chart; never further (nothing older is ever served)
        import inspect
        from api.services import bars_fetch
        assert "5: 365" in inspect.getsource(bars_fetch)
        # (2026-12-09) 15m reaches what the serve path reads for every chart it feeds (15m, 30m, 60m), derived
        assert intraday.depth_days("15") == max(intraday.serve_reach_days(t) for t in ("15", "30", "60"))
        assert intraday.depth_budget_s() == 900 and intraday.DEPTH_SHARE == 0.25
        assert intraday.depth_days("30") == 0 and intraday.depth_days("60") == 0
        # (2026-12-09) short = fewer REGULAR-SESSION rows than a pack holds (was 2.5x that in all rows)
        assert intraday.depth_rows("60") == ffseed.depth_for("60") == 1000 and intraday.ETH_PER_RTH == 2.5
        assert intraday.depth_row_budget() == 1_500_000 and intraday.depth_rows_total() == 10_000_000
    finally:
        for tf in ("5", "15"):
            os.environ[f"FFSEED_INTRADAY_DEPTH_DAYS_{tf}"] = "0"


# --------------------------------------------------------------------------------------------
# ABSENT (2026-12-06): the symbols the provider holds no intraday bars of, and the proof of it
# --------------------------------------------------------------------------------------------

WED25 = date(2026, 11, 25)


def _night(st, d: date, fetch, **more) -> dict:
    """The pass for `d`, run after that day's extended session."""
    kw = st.kw(fetch, **more)
    kw["now"] = float(et(d, 20, 30))
    return intraday.complete_session(d, ["NONE"], **kw)


def _span(tf: str, d: date = FRI) -> date:
    return d - timedelta(days=DEEP[tf])


def test_an_empty_answer_over_a_full_depth_window_is_recorded_and_proves_the_symbol_absent():
    # the depth request was already made once (a symbol that had simply answered nothing): the absent proof asks
    # that far back all the same, because only an answer over the whole window says the provider holds nothing
    intraday.save_depth({tf: {"NONE": _span(tf, THU).isoformat()} for tf in DEEP})
    st, calls = FakeStore(), []
    stats = _night(st, FRI, provider(calls, empty={"NONE"}), depth=DEEP)
    assert sorted(calls) == [("NONE", "15", _span("15"), FRI), ("NONE", "5", _span("5"), FRI)]
    assert intraday.load_absent() == {"5": {"NONE": [_span("5").isoformat(), FRI.isoformat()]},
                                      "15": {"NONE": [_span("15").isoformat(), FRI.isoformat()]}}
    assert stats["tfs"]["5"]["absent"] == 1 and stats["tfs"]["15"]["absent"] == 1 and stats["tfs"]["5"]["empty"] == 1
    assert intraday.proved_absent(FRI, ["NONE", "OTHER"], last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) == ["NONE"]
    assert not any(intraday.known_complete(FRI, rev=st.rev)("NONE", tf) for tf in ffseed.GATED_TFS)


def test_an_empty_answer_for_the_as_of_day_alone_records_nothing():
    st, calls = FakeStore(), []
    _night(st, FRI, provider(calls, empty={"NONE"}))                     # the depth request off: one day asked
    assert sorted(calls) == [("NONE", "15", FRI, FRI), ("NONE", "5", FRI, FRI)]
    assert intraday.load_absent() is None
    assert intraday.proved_absent(FRI, ["NONE"], last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) is None


class _Body:
    """The vendor client as `_fetch_intraday_range` uses it: one JSON body a request."""
    _api_key = "k"

    def __init__(self, *bodies):
        self.bodies, self.urls = list(bodies), []

    def _get(self, url):
        self.urls.append(url)
        b = self.bodies.pop(0)
        if isinstance(b, Exception):
            raise b
        return b


_NOTHING = {"ticker": "ZZ", "queryCount": 0, "resultsCount": 0, "adjusted": True, "status": "OK"}


@pytest.mark.parametrize("body, clean", [
    (_NOTHING, True),
    (dict(_NOTHING, results=[]), True),
    (dict(_NOTHING, status="ERROR", error="something went wrong"), False),     # a 200 body that is an error
    (dict(_NOTHING, status="DELAYED"), False),
    ({"ticker": "ZZ", "adjusted": True}, False),                              # no status, no count
    ({"status": "OK"}, False),                                                # no count: not a statement of zero
    (dict(_NOTHING, resultsCount=3), False),                                  # says it has rows and sends none
    (dict(_NOTHING, next_url="https://x/next?cursor=1"), False),              # more to read (and the next page empty)
    ({}, False),
])
def test_only_a_clean_complete_empty_answer_from_the_real_read_is_marked_as_one(monkeypatch, body, clean):
    client = _Body(body, _NOTHING)
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: client)
    rows = _REAL_FETCH("ZZ", "5", THU, FRI)
    assert rows == [] and isinstance(rows, intraday.CleanEmpty) is clean
    # rows are rows, and a fault raises (a non-200 raises inside the client: `resp.raise_for_status()`)
    bars = _Body({"status": "OK", "resultsCount": 1, "results": [{"t": et(FRI, 10, 0) * 1000, "o": 1, "h": 1, "l": 1,
                                                                   "c": 1, "v": 5}]})
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: bars)
    got = _REAL_FETCH("ZZ", "5", THU, FRI)
    assert len(got) == 1 and not isinstance(got, intraday.CleanEmpty)
    down = _Body(RuntimeError("429"))
    monkeypatch.setattr(bars_fetch, "_get_client", lambda: down)
    with pytest.raises(RuntimeError):
        _REAL_FETCH("ZZ", "5", THU, FRI)


def test_an_empty_list_that_is_not_the_providers_clean_nothing_records_nothing_and_leaves_an_entry():
    st = FakeStore()
    stats = _night(st, FRI, provider([], soft={"NONE"}), depth=DEEP)       # asked the whole window; no rows; no statement
    assert intraday.load_absent() is None and stats["tfs"]["5"]["absent"] == 0 and stats["tfs"]["5"]["empty"] == 1
    _night(st, FRI, provider([], empty={"NONE"}), depth=DEEP)
    held = intraday.load_absent()
    assert held["5"]["NONE"][1] == FRI.isoformat()
    calls = []
    _night(st, MON, provider(calls, soft={"NONE"}), depth=DEEP)           # the chain's request, answered softly
    assert intraday.load_absent() == held                                  # neither extended nor deleted
    _night(st, TUE, provider(calls, empty={"NONE"}), depth=DEEP)
    assert ("NONE", "5", SAT, TUE) in calls                                # ...so the next night still covers Monday
    assert intraday.load_absent()["5"]["NONE"][1] == TUE.isoformat()


def test_a_failed_read_records_nothing_and_leaves_an_entry_as_it_was():
    st = FakeStore()
    stats = _night(st, FRI, provider([], fail={"NONE"}), depth=DEEP)
    assert stats["tfs"]["5"]["failed"] == 1 and intraday.load_absent() is None
    _night(st, FRI, provider([], empty={"NONE"}), depth=DEEP)
    held = intraday.load_absent()
    _night(st, MON, provider([], fail={"NONE"}), depth=DEEP)             # the next night's read fails
    assert intraday.load_absent() == held
    assert intraday.proved_absent(MON, ["NONE"], last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) == []    # Friday's entry stops short


def test_a_series_the_store_holds_is_never_recorded_absent_and_loses_its_entry():
    st = FakeStore()
    intraday.save_absent({"5": {"NONE": [_span("5").isoformat(), THU.isoformat()]}})
    st.put("NONE", "5", day_bars(THU, 5))                                # rows reached the store since
    _night(st, FRI, provider([], empty={"NONE"}), depth=DEEP)            # ...and the provider answers nothing tonight
    led = intraday.load_absent()
    assert "NONE" not in led["5"]
    assert led["15"] == {"NONE": [_span("15").isoformat(), FRI.isoformat()]}     # 15m: nothing stored, recorded
    assert intraday.proved_absent(FRI, ["NONE"], last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) == []


def test_the_nightly_chain_extends_an_entry_without_a_gap_and_any_row_deletes_it():
    st, calls = FakeStore(), []
    _night(st, FRI, provider(calls, empty={"NONE"}), depth=DEEP)
    _night(st, MON, provider(calls, fail={"NONE"}), depth=DEEP)          # a night the pass did not get an answer
    calls.clear()
    stats = _night(st, TUE, provider(calls, empty={"NONE"}), depth=DEEP)
    # one request a timeframe, from the day after the entry ends: the missed night is inside it
    assert sorted(calls) == [("NONE", "15", SAT, TUE), ("NONE", "5", SAT, TUE)]
    assert intraday.load_absent() == {"5": {"NONE": [_span("5").isoformat(), TUE.isoformat()]},
                                      "15": {"NONE": [_span("15").isoformat(), TUE.isoformat()]}}
    assert stats["tfs"]["5"]["absent"] == 1 and stats["tfs"]["5"]["deepened"] == 0
    assert intraday.proved_absent(TUE, ["NONE"], last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) == ["NONE"]
    assert intraday.proved_absent(WED25, ["NONE"], last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) == []   # not yet asked for Wednesday
    # the symbol starts trading: the answer has rows, and the entries go
    calls.clear()
    _night(st, WED25, provider(calls), depth=DEEP)
    assert sorted(calls) == [("NONE", "15", WED25, WED25), ("NONE", "5", WED25, WED25)]
    assert intraday.load_absent() == {"5": {}, "15": {}}
    assert intraday.proved_absent(WED25, ["NONE"], last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) == []


def test_proved_absent_needs_both_timeframes_reaching_the_session_from_a_full_window_and_an_empty_store(monkeypatch):
    def e(tf, frm_back=0, to=FRI):
        return [(_span(tf) + timedelta(days=frm_back)).isoformat(), to.isoformat()]
    led = {"5": {}, "15": {}}
    for sym in ("BOTH", "ONLY5", "SHORT15", "LATE5", "HELD", "OUT", "BAD"):
        led["5"][sym], led["15"][sym] = e("5"), e("15")
    del led["15"]["ONLY5"]                               # 5m alone proves nothing
    led["15"]["SHORT15"] = e("15", to=THU)               # its 15m entry stops a session short
    led["5"]["LATE5"] = e("5", frm_back=1)               # its 5m entry began a day inside the window
    led["15"]["BAD"] = ["2026-11-20"]                    # not an entry
    intraday.save_absent(led)
    st = FakeStore()
    st.put("HELD", "60", day_bars(THU, 60))              # the store holds a series of it: never absent
    uni = ["BOTH", "ONLY5", "SHORT15", "LATE5", "HELD", "BAD", "both"]
    assert intraday.proved_absent(FRI, uni, last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) == ["BOTH"]   # OUT: not in the universe

    def down(sym, tf):
        raise RuntimeError("store down")
    assert intraday.proved_absent(FRI, uni, last_ts=down, days=DEEP, reach=_IN_WINDOW) == []
    assert intraday.proved_absent(FRI, uni, last_ts=st.last_ts, days={}, reach=_IN_WINDOW) == []           # no window: no claim
    # off, or a ledger that cannot be read: None (no list at all), never an empty list
    monkeypatch.setenv("FFSEED_ABSENT", "0")
    assert intraday.proved_absent(FRI, uni, last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) is None
    monkeypatch.delenv("FFSEED_ABSENT")
    with open(intraday._absent_path(), "w", encoding="ascii") as f:
        f.write("{not json")
    assert intraday.load_absent() is None
    assert intraday.proved_absent(FRI, uni, last_ts=st.last_ts, days=DEEP, reach=_IN_WINDOW) is None


def test_the_absent_record_is_off_with_its_switch(monkeypatch):
    monkeypatch.setenv("FFSEED_ABSENT", "0")
    st, calls = FakeStore(), []
    intraday.save_depth({tf: {"NONE": _span(tf, THU).isoformat()} for tf in DEEP})
    _night(st, FRI, provider(calls, empty={"NONE"}), depth=DEEP)
    assert sorted(calls) == [("NONE", "15", FRI, FRI), ("NONE", "5", FRI, FRI)]     # the requests as they were
    assert intraday.load_absent() is None


def test_a_same_session_rebuild_whose_absent_ledger_cannot_be_read_publishes_no_list(r2, monkeypatch):
    # (2026-12-09) never the list the session published: it may rest on a withdrawn rule (the 400-day 15m proof)
    kw = dict(tfs=["D"], symbols=SYMS + ["GONE"], read=_read(_daily(MON, SYMS)), min_symbols=1)
    b1 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 1, 37), absent=lambda a, s: ["GONE"], **kw)
    want = {"asof": "2026-11-20", "tfs": ["5", "15", "30", "60"], "symbols": ["GONE"]}
    assert b1["absent"] == want
    b2 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 2, 7), **kw)            # no ledger to read
    assert "absent" not in b2 and "absent" not in json.loads(r2.get("ffseed/latest.json"))
    b3 = ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 2, 37), absent=lambda a, s: [], **kw)
    assert b3["absent"] == dict(want, symbols=[])                                 # an answer wins over the held list
    ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 2, 47), absent=lambda a, s: ["GONE"], **kw)
    monkeypatch.setenv("FFSEED_ABSENT", "0")                                      # off: never the held list either
    assert "absent" not in ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 3, 7), **kw)
    monkeypatch.delenv("FFSEED_ABSENT")
    ffseed.build_and_publish(asof=FRI, now=_utc(SAT, 3, 17), absent=lambda a, s: ["GONE"], **kw)
    # another session's list is never carried over
    b6 = ffseed.build_and_publish(asof=MON, now=_utc(TUE, 1, 31), **kw)
    assert "absent" not in b6


# --------------------------------------------------------------------------------------------
# (2026-12-09) the 15m depth request reaches the serve path's 30m / 60m reach, under a nightly time budget
# --------------------------------------------------------------------------------------------

def test_a_short_15m_series_is_asked_back_as_far_as_the_serve_path_reads_its_60m_and_is_then_named_whole(monkeypatch):
    # 42 typed 60m charts of the 2026-12-08 runs held a short copy the pack could not name whole: their 15m was asked
    # back 400 days, and a 60m copy is named whole (REACH) only from a request that began 3,200 days back
    for tf in ("5", "15"):
        monkeypatch.delenv(f"FFSEED_INTRADAY_DEPTH_DAYS_{tf}", raising=False)
    st, calls = FakeStore(), []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("THIN", tf, rows)

    def young(sym, tf, frm, to):                    # a symbol that only traded on the as-of day: one day of rows
        calls.append((sym, tf, frm, to))
        return day_bars(to, int(tf))
    stats = intraday.complete_session(FRI, ["THIN"], **st.kw(young, depth=None))
    assert sorted(calls) == [("THIN", "15", FRI - timedelta(days=3200), FRI), ("THIN", "5", FRI - timedelta(days=365), FRI)]
    assert stats["tfs"]["15"]["deepened"] == 1 and stats["tfs"]["15"]["depth_deferred"] == 0
    whole = intraday.whole_series(FRI, first_daily=lambda s: None, daily_count=lambda s: 0)
    assert all(whole("THIN", tf) for tf in ("5", "15", "30", "60"))
    # the 400-day request of before proves 5m and 15m-as-asked, never 30m / 60m
    intraday.save_depth({"5": {"THIN": (FRI - timedelta(days=365)).isoformat()},
                         "15": {"THIN": (FRI - timedelta(days=400)).isoformat()}})
    whole = intraday.whole_series(FRI, first_daily=lambda s: None, daily_count=lambda s: 0)
    assert whole("THIN", "5") and not any(whole("THIN", tf) for tf in ("15", "30", "60"))


def _thin_symbols(st, names):
    for sym in names:
        for tf, rows in forming(FRI, 10, 16).items():
            st.put(sym, tf, rows)


def test_the_depth_requests_stop_at_the_nights_budget_and_the_rest_are_asked_another_night(monkeypatch):
    for tf in ffseed.GATED_TFS:
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "100000")       # every series short
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_BUDGET_S", "25")
    st, calls, t = FakeStore(), [], [0.0]
    _thin_symbols(st, ("AAA", "BBB", "CCC"))
    inner = provider(calls)

    def slow(sym, tf, frm, to):
        t[0] += 10.0                                 # every provider call takes 10 s
        return inner(sym, tf, frm, to)
    stats = intraday.complete_session(FRI, ["AAA", "BBB", "CCC"], **st.kw(slow, depth=DEEP, clock=lambda: t[0]))
    # 0 s, 10 s, 20 s spent: three depth requests start; from 30 s on, none (the budget is 25 s)
    assert [(c[0], c[1], c[2] < FRI) for c in calls] == [("AAA", "5", True), ("AAA", "15", True), ("BBB", "5", True),
                                                          ("BBB", "15", False), ("CCC", "5", False), ("CCC", "15", False)]
    assert stats["tfs"]["5"]["deepened"] == 2 and stats["tfs"]["15"]["deepened"] == 1
    assert stats["tfs"]["5"]["depth_deferred"] == 1 and stats["tfs"]["15"]["depth_deferred"] == 2
    assert sum(stats["tfs"][tf]["not_reached"] for tf in ffseed.GATED_TFS) == 0     # the session's own work all done
    # a deferred series is not recorded as asked: the next night asks it
    assert intraday.load_depth() == {"5": {"AAA": _span("5").isoformat(), "BBB": _span("5").isoformat()},
                                     "15": {"AAA": _span("15").isoformat()}}
    calls.clear()
    for sym in ("AAA", "BBB", "CCC"):                # a write voids the proof: the next night's fetch
        st.put(sym, "5", [bar(et(FRI, 19, 55))])
        st.put(sym, "15", [bar(et(FRI, 19, 45))])
    intraday.complete_session(FRI, ["AAA", "BBB", "CCC"], **st.kw(slow, depth=DEEP, clock=lambda: t[0]))
    assert [(c[0], c[1]) for c in calls if c[2] < FRI] == [("BBB", "15"), ("CCC", "5"), ("CCC", "15")]


def test_the_depth_requests_never_take_more_than_their_share_of_the_passs_window(monkeypatch):
    for tf in ffseed.GATED_TFS:
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "100000")
    st, calls, t = FakeStore(), [], [0.0]
    _thin_symbols(st, ("AAA", "BBB", "CCC"))
    inner = provider(calls)

    def slow(sym, tf, frm, to):
        t[0] += 1.0
        return inner(sym, tf, frm, to)
    # an 8 s window: a quarter of it (2 s) for depth requests, whatever the budget says (900 s)
    stats = intraday.complete_session(FRI, ["AAA", "BBB", "CCC"],
                                      **st.kw(slow, depth=DEEP, deadline=8.0, clock=lambda: t[0]))
    assert [(c[0], c[1]) for c in calls if c[2] < FRI] == [("AAA", "5"), ("AAA", "15")]
    assert len(calls) == 6 and sum(stats["tfs"][tf]["not_reached"] for tf in ffseed.GATED_TFS) == 0
    # and a budget of 0: no depth request at all
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_BUDGET_S", "0")
    calls.clear()
    st2 = FakeStore()
    _thin_symbols(st2, ("DDD",))
    stats = intraday.complete_session(FRI, ["DDD"], **st2.kw(slow, depth=DEEP, clock=lambda: t[0]))
    assert [c[2] for c in calls] == [FRI, FRI] and "DDD" not in intraday.load_depth().get("5", {})
    assert stats["tfs"]["5"]["depth_deferred"] == 1 and stats["tfs"]["15"]["depth_deferred"] == 1


def test_an_absent_entry_asked_over_a_narrower_window_is_asked_again_over_the_whole_one(monkeypatch):
    # a serve reach inside the test's windows, so the proof below reads the same with or without the reach rule of #4365
    monkeypatch.setattr(intraday, "serve_reach_days", lambda tf: 1)
    # the 15m entries of the 400-day window: never extended under the 3,200-day one (they prove nothing a claim may
    # rest on), the whole window is asked again and the entry starts over from its answer
    inside = [(_span("15") + timedelta(days=10)).isoformat(), THU.isoformat()]
    intraday.save_depth({tf: {"NONE": _span(tf, THU).isoformat()} for tf in DEEP})     # the depth request made once
    intraday.save_absent({"5": {"NONE": [_span("5").isoformat(), THU.isoformat()]}, "15": {"NONE": inside}})
    st, calls = FakeStore(), []
    _night(st, FRI, provider(calls, empty={"NONE"}), depth=DEEP)
    assert sorted(calls) == [("NONE", "15", _span("15"), FRI), ("NONE", "5", FRI, FRI)]   # 5m: extended as before
    assert intraday.load_absent() == {"5": {"NONE": [_span("5").isoformat(), FRI.isoformat()]},
                                      "15": {"NONE": [_span("15").isoformat(), FRI.isoformat()]}}
    assert intraday.proved_absent(FRI, ["NONE"], last_ts=st.last_ts, days=DEEP) == ["NONE"]


# --------------------------------------------------------------------------------------------
# (2026-12-09, review of #4364) a depth request PROVES a short series whole; it never fills the store with history
# --------------------------------------------------------------------------------------------

def _two_days_deep(monkeypatch):
    """A pack depth of two full regular sessions at every timeframe."""
    for tf, rows in (("5", 156), ("15", 52), ("30", 26), ("60", 14)):
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", str(rows))


def test_a_depth_answer_holding_more_than_a_pack_needs_writes_only_that_and_is_never_named_whole(monkeypatch):
    _two_days_deep(monkeypatch)
    st, calls = FakeStore(), []
    for tf, rows in forming(FRI, 10, 16).items():
        st.put("LONG", tf, rows)
    stats = intraday.complete_session(FRI, ["LONG"], **st.kw(provider(calls), depth=DEEP))
    assert sorted(calls) == [("LONG", "15", FRI - timedelta(days=40), FRI), ("LONG", "5", FRI - timedelta(days=20), FRI)]
    # walking back from Friday, Thursday completes two sessions at every timeframe: nothing older is written
    thu = intraday.day_bounds(THU)[0]
    for tf in ffseed.GATED_TFS:
        assert thu <= min(st.rows[("LONG", tf)]) <= et(THU, 4, 0), tf
    assert stats["tfs"]["5"]["depth_trimmed"] == 1 and stats["tfs"]["15"]["depth_trimmed"] == 1
    assert intraday.load_depth() == {"5": {"LONG": "more:" + _span("5").isoformat()},
                                     "15": {"LONG": "more:" + _span("15").isoformat()}}
    whole = intraday.whole_series(FRI, reach=lambda tf: 1, first_daily=lambda s: None, daily_count=lambda s: 0)
    assert not any(whole("LONG", tf) for tf in ffseed.GATED_TFS)              # never whole: older history exists
    assert all(intraday.known_complete(FRI, rev=st.rev)("LONG", tf) for tf in ffseed.GATED_TFS)
    # and never asked again, though the store is "short" of nothing
    calls.clear()
    st.put("LONG", "5", [bar(et(FRI, 19, 55))])
    st.put("LONG", "15", [bar(et(FRI, 19, 45))])
    intraday.complete_session(FRI, ["LONG"], **st.kw(provider(calls), depth=DEEP))
    assert all(c[2] == FRI for c in calls)
    # rows written are counted into the depth record
    assert intraday.load_depth_rows() == stats["depth_rows"] > 0


def test_keep_from_stops_at_the_pack_depth_of_every_fed_timeframe_or_the_row_cap():
    rows = [r for d in (WED, THU, FRI) for r in day_bars(d, 15)]
    need = {"15": 52, "30": 26, "60": 14}
    assert intraday.keep_from(rows, ("15", "30", "60"), need, 10_000) == intraday.day_bounds(THU)[0]
    assert intraday.keep_from(rows, ("15", "30", "60"), dict(need, **{"60": 21}), 10_000) == intraday.day_bounds(WED)[0]
    assert intraday.keep_from(rows, ("15", "30", "60"), dict(need, **{"60": 22}), 10_000) is None   # all of it needed
    # the cap: whole days only (Thursday does not fit in 100 rows after Friday's 64)
    assert intraday.keep_from(rows, ("15",), {"15": 10_000}, 100) == intraday.day_bounds(FRI)[0]


def test_the_extended_session_does_not_make_a_series_deep(monkeypatch):
    for tf, n in (("5", "100"), ("15", "0"), ("30", "0"), ("60", "0")):
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", n)
    st, calls = FakeStore(), []
    eth = day_bars(THU, 5, 4 * 60, 9 * 60 + 30) + day_bars(THU, 5, 16 * 60, 20 * 60)   # 114 rows, none regular
    st.put("PRE", "5", eth)
    st.put("PRE", "15", day_bars(THU, 15))
    full = [r for d in (WED, THU) for r in day_bars(d, 5)]                              # 384 rows, 156 regular
    st.put("FULL", "5", full)
    st.put("FULL", "15", day_bars(THU, 15))
    intraday.complete_session(FRI, ["FULL", "PRE"], **st.kw(provider(calls), depth=DEEP))
    deep = sorted((c[0], c[1]) for c in calls if c[2] < THU)
    assert deep == [("PRE", "5")]                    # 114 stored rows, 0 of them in the regular session: short


def test_the_depth_rows_stop_at_the_nights_budget_and_at_the_stores_total(monkeypatch):
    for tf in ffseed.GATED_TFS:
        monkeypatch.setenv(f"FFSEED_INTRADAY_DEPTH_ROWS_{tf}", "100000")
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_ROW_BUDGET", "1")
    st, calls = FakeStore(), []
    _thin_symbols(st, ("AAA", "BBB"))
    stats = intraday.complete_session(FRI, ["AAA", "BBB"], **st.kw(provider(calls), depth=DEEP))
    assert [(c[0], c[1]) for c in calls if c[2] < FRI] == [("AAA", "5")]          # one request, then the budget is out
    assert stats["tfs"]["15"]["depth_deferred"] == 2 and stats["tfs"]["5"]["depth_deferred"] == 1
    wrote = intraday.load_depth_rows()
    assert wrote == stats["depth_rows"] > 0
    # the store's total: what was written already counts against it, pass after pass
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_ROW_BUDGET", "100000000")
    monkeypatch.setenv("FFSEED_INTRADAY_DEPTH_ROWS_TOTAL", str(wrote))
    calls.clear()
    for sym in ("AAA", "BBB"):
        st.put(sym, "5", [bar(et(FRI, 19, 55))])
        st.put(sym, "15", [bar(et(FRI, 19, 45))])
    again = intraday.complete_session(FRI, ["AAA", "BBB"], **st.kw(provider(calls), depth=DEEP))
    assert all(c[2] == FRI for c in calls) and again["tfs"]["15"]["depth_deferred"] == 2


def test_a_serve_reach_that_cannot_be_read_turns_the_depth_request_off_and_the_pass_runs(monkeypatch):
    for tf in ("5", "15"):
        monkeypatch.delenv(f"FFSEED_INTRADAY_DEPTH_DAYS_{tf}", raising=False)

    def broken(tf):
        raise AttributeError("max_lookback moved")
    monkeypatch.setattr(intraday, "serve_reach_days", broken)
    assert intraday.depth_days("5") == 0 and intraday.depth_days("15") == 0
    st, calls = FakeStore(), []
    _thin_symbols(st, ("AAA",))
    stats = intraday.complete_session(FRI, ["AAA"], **st.kw(provider(calls), depth=None))
    assert sorted(calls) == [("AAA", "15", FRI, FRI), ("AAA", "5", FRI, FRI)]
    assert stats["tfs"]["5"]["done"] == 1 and stats["tfs"]["15"]["deepened"] == 0


def test_a_series_marked_more_is_asked_again_when_its_store_is_short_of_a_packs_depth(monkeypatch):
    # (review of #4364) a `more:` series cut at the row cap before every timeframe reached the pack's depth, or whose
    # rows the store lost, would never be asked again: it is, once a month at most, while its store is short
    _two_days_deep(monkeypatch)
    old = (_span("15") - timedelta(days=intraday.MORE_REASK_DAYS + 1)).isoformat()
    fresh = (_span("15") - timedelta(days=intraday.MORE_REASK_DAYS - 1)).isoformat()
    intraday.save_depth({"15": {"OLD": "more:" + old, "NEW": "more:" + fresh, "FULL": "more:" + old}})
    st, calls = FakeStore(), []
    _thin_symbols(st, ("OLD", "NEW"))                                     # one morning: short of two sessions
    st.put("FULL", "15", [r for d in (WED, THU) for r in day_bars(d, 15)])   # two whole sessions at every timeframe
    st.put("FULL", "5", [r for d in (WED, THU) for r in day_bars(d, 5)])
    for tf in ("30", "60"):
        st.put("FULL", tf, bars_fetch._resample_derived(tf, [st.rows[("FULL", "15")][t] for t in sorted(st.rows[("FULL", "15")])]))
    intraday.complete_session(FRI, ["FULL", "NEW", "OLD"],
                              **st.kw(provider(calls), depth={"15": DEEP["15"]}))
    assert [(c[0], c[1]) for c in calls if c[2] < THU] == [("OLD", "15")]


def test_an_absent_proof_spans_what_the_chart_can_ask_for():
    # (2026-12-09) SJW: named absent on 2026-12-07 from a 15m entry over the 400-day depth window, while its 60m ask
    # answered rows. The claim speaks for 5m / 15m / 30m / 60m, and the serve path reads 15m / 30m / 60m back 3,200
    # days (`bars_fetch` max_lookback): a 15m entry over less than that proves nothing about the 60m chart.
    reach = {t: intraday.serve_reach_days(t) for t in ("5", "15", "30", "60")}
    assert reach == {"5": 365, "15": 3200, "30": 3200, "60": 3200}
    days = {"5": 365, "15": 400}                                         # the depth windows the pass asked over
    def e(back):
        return [(FRI - timedelta(days=back)).isoformat(), FRI.isoformat()]
    intraday.save_absent({"5": {"SJW": e(365), "OLD": e(365), "NEW": e(365)},
                          "15": {"SJW": e(400), "OLD": e(3200), "NEW": e(3199)}})
    st = FakeStore()
    assert intraday.proved_absent(FRI, ["SJW", "OLD", "NEW"], last_ts=st.last_ts, days=days) == ["OLD"]
    # the 5m entry is held to the 5m reach the same way
    intraday.save_absent({"5": {"OLD": e(364)}, "15": {"OLD": e(3200)}})
    assert intraday.proved_absent(FRI, ["OLD"], last_ts=st.last_ts, days=days) == []
    # a reach that cannot be read: no claim
    def boom(tf):
        raise RuntimeError("no source")
    intraday.save_absent({"5": {"OLD": e(365)}, "15": {"OLD": e(3200)}})
    assert intraday.proved_absent(FRI, ["OLD"], last_ts=st.last_ts, days=days) == ["OLD"]
    assert intraday.proved_absent(FRI, ["OLD"], last_ts=st.last_ts, days=days, reach=boom) == []

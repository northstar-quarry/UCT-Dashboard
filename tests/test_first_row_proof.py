"""WHERE A SHORT INTRADAY SERIES STARTS, PROVED BY THE VENDOR (api/services/first_row_proof.py; BARS_FIRST_ROW_PROOF, off).

  A  the case: a young ticker's first row is stated (`series_from`) once the vendor held nothing before it, on every
     timeframe; before the job, with the switch off and in `dry` an answer is what it was, byte for byte
  B  the word is gone the moment the store starts elsewhere (a wipe and a shallow refill), or holds an older bar in any
     timeframe, when the proof is old, in a seed build, and for a ticker the lake stitches
  C  what is never stated: an older bar at the vendor, a first row the vendor does not hold, no clear answer
  D  what counts as an older bar of another timeframe (the store's 60m rows hold both sessions, the 09:00 one half an hour)
  E  which series are asked about, in what order, and when again
  F  the job: its two windows, the leader alone, it waits for the settle, stops at the hour and goes on where it stopped,
     ends after five faults in a row, one try more in the window
  G  the switch: off starts nothing; the write leaves no open transaction behind a failure
  H  the older window (`to=`) the page asks next, and a REUSED symbol's: LEDR and SONN (2026-12-30: 4,038 and 4,042 ms
     without a picture), before and after, regular and extended
  I  a company that only changed its ticker (TXCP was TCBI, CASK was MGPI): never a start, by the shipped list, by the
     vendor's daily series, by its record of the company's tickers, by the stored daily
The vendor is a stand-in behind the REAL questions (`bars_fetch._vendor_intraday_before`, `frp.traded_before`); prices are
invented.
"""
import json
import re
from bisect import bisect_left
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from api.routers import bars as br
from api.services import bars_api_roles, bars_fetch, bars_live_store, bars_sanitize, bars_series_start, massive
from api.services import bars_sqlite as bs
from api.services import first_row_proof as frp
from api.services.cache import cache
from tests.test_intraday_split_heal_basis import store  # noqa: F401 -- fixture

ET = ZoneInfo("America/New_York")
UTC = ZoneInfo("UTC")
TUE, WED = (2026, 12, 29), (2026, 12, 30)
T = "YNGA"


def at(day, hh, mm):
    return int(datetime(*day, hh, mm, tzinfo=ET).timestamp())


#: the minutes a new ticker traded: pre-market on its first day, then in the session, thin
TRADED = [at(TUE, 8, 7), at(TUE, 8, 21), at(TUE, 9, 12), at(TUE, 9, 31), at(TUE, 11, 2), at(TUE, 15, 44), at(TUE, 16, 40),
          at(WED, 8, 40), at(WED, 9, 30), at(WED, 12, 5)]


def iso(t):
    return datetime.fromtimestamp(t, ET).date().isoformat()


def buckets(tf, minutes):
    """The keys of the `tf` rows these traded minutes make (60m: the store's own grid, both sessions)."""
    return sorted({bars_fetch.bucket_60_et_unix_seconds(t) if tf == "60" else t - t % (int(tf) * 60) for t in minutes})


def rows(keys):
    return [{"t": t, "o": 5.0, "h": 5.2, "l": 4.9, "c": 5.1, "v": 1000} for t in keys]


def fill(ticker, minutes, tfs=frp.TFS):
    for tf in tfs:
        bs.put_bars(ticker, tf, rows(buckets(tf, minutes)))


def daily(ticker, *days):
    """The store's daily rows of these days."""
    bs.put_bars(ticker, "D", [{"t": d, "o": 5.0, "h": 5.2, "l": 4.9, "c": 5.1, "v": 1000} for d in days], date_tf=True)


class Vendor:
    """The vendor's client: the newest of a ticker's traded minutes at or before the asked moment; its daily series (the
    days of those minutes, and `days`: the ones it carries over from another ticker); its record of the company's
    tickers (its listing, or `tickers`: [(day, ticker)]; None = it answers 404)."""
    _api_key = "k"

    def __init__(self):
        self.bars, self.asked, self.answer = {}, [], None
        self.days, self.tickers, self.about = {}, {}, []

    def _get(self, url):
        if "/range/1/day/" in url:
            tk, lo, hi = re.search(r"/ticker/([^/]+)/range/1/day/([0-9-]{10})/([0-9-]{10})\?", url).groups()
            self.about.append((tk, "daily", hi))
            old = self.days.get(tk, [])
            days = sorted({*(old() if callable(old) else old), *(iso(t) for t in self.bars.get(tk, []))})
            return {"status": "OK", "results": [{"t": at(tuple(map(int, d.split("-"))), 0, 0) * 1000}
                                                for d in days if lo <= d <= hi]}
        tk, to = re.search(r"/ticker/([^/]+)/range/\d+/minute/2003-09-01/(\d+)\?.*sort=desc&limit=1&", url).groups()
        self.asked.append((tk, int(to) // 1000))
        if self.answer is not None:
            return self.answer()
        got = [t for t in self.bars.get(tk, []) if t * 1000 <= int(to)]
        return {"status": "OK", "resultsCount": len(got[-1:]), "results": [{"t": t * 1000} for t in sorted(got)[-1:]]}

    def _typed_get(self, path, timeout=None):
        tk = re.fullmatch(r"/vX/reference/tickers/([^/]+)/events\?apiKey=k", path).group(1)
        self.about.append((tk, "tickers", timeout))
        first = self.bars.get(tk)
        got = self.tickers.get(tk, [(iso(min(first)), tk)] if first else None)
        if got is None:
            raise massive._ERR.not_found("no record")
        return got() if callable(got) else {"status": "OK", "results": {"events": [
            {"type": "ticker_change", "date": d, "ticker_change": {"ticker": x}} for d, x in got]}}

    def names(self):
        return list(dict.fromkeys(tk for tk, _to in self.asked))


class Clock:
    def __init__(self, *when):
        self.now = datetime(*when, tzinfo=ET)

    def __call__(self):
        return self.now

    def sleep(self, s):
        self.now += timedelta(seconds=s)

    def ts(self):
        return self.now.timestamp()


@pytest.fixture
def world(store, monkeypatch):
    """(the vendor, the clock): bars-api's leader, an evening, an empty store, the switch on."""
    v, clock = Vendor(), Clock(2026, 12, 30, 17, 0)
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setenv(frp.ENV, "1")
    monkeypatch.setattr(bars_api_roles, "_role", "leader")
    monkeypatch.setattr(massive, "_get_client", lambda: v)
    monkeypatch.setattr(frp, "_wall", clock.ts)
    monkeypatch.setattr(frp, "_done", {})
    monkeypatch.setattr(bars_series_start, "_stitched", lambda: {})
    return v, clock


def turn(clock, **kw):
    kw.setdefault("wait", lambda: None)
    return frp.run_once(clock=clock, sleep=clock.sleep, **kw)


def answer(ticker, tf, session="rth", asked=960):
    """The stamped payload of a full read of what the store holds."""
    src = "15" if (tf, session) == ("60", "eth") else tf
    p = {"bars": [{"t": r[0]} for r in bs.get_bars(ticker, src, 5000)]}
    br._stamp_series_from(p, ticker, tf, session, asked)
    return p


def said(ticker, tf, session="rth"):
    return answer(ticker, tf, session).get("series_from")


# ---- A: the case --------------------------------------------------------------------------------------------------

def test_A1_a_young_tickers_first_row_is_stated_on_every_timeframe(world):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    assert [said(T, tf) for tf in frp.TFS] == [None] * 5, "NON-VACUITY: before the job nothing is stated"
    st = turn(clock)
    assert {tf: said(T, tf) for tf in frp.TFS} == {tf: buckets(tf, TRADED)[0] for tf in frp.TFS}
    assert said(T, "60", "eth") == buckets("15", TRADED)[0], "the extended 60m is read from the 15m series"
    assert (st["names"], st["asked"], st["failed"], st["reused"], st["too_new"], st["ended"]) == (1, 1, 0, 0, 0, "all asked")
    assert st["starts"] == {tf: 1 for tf in frp.TFS} and st["older"] == st["not_own"] == st["renamed"] == {}


@pytest.mark.parametrize("switch", [None, "0", "dry", "yes", "true"])
def test_A2_with_any_other_switch_an_answer_is_what_it_was(world, monkeypatch, switch):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    before = [answer(T, tf) for tf in frp.TFS]
    turn(clock)                                               # (the answers are held: only the switch keeps them back)
    assert said(T, "15") is not None, "NON-VACUITY"
    monkeypatch.delenv(frp.ENV) if switch is None else monkeypatch.setenv(frp.ENV, switch)
    assert [answer(T, tf) for tf in frp.TFS] == before


def test_A3_dry_asks_keeps_and_logs_what_1_would_state(world, monkeypatch, caplog):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    monkeypatch.setenv(frp.ENV, "dry")
    with caplog.at_level("WARNING"):
        st = turn(clock)
    assert st["starts"] == {tf: 1 for tf in frp.TFS} and said(T, "15") is None
    lines = [r.getMessage() for r in caplog.records if "[first-row]" in r.getMessage()]
    assert len(lines) == 2 and lines[0].startswith("[first-row] (dry) 2026-12-30 evening {")
    assert lines[1] == "[first-row] (dry) starts 1 of 1: YNGA 2026-12-29"
    n = len(v.asked)
    monkeypatch.setenv(frp.ENV, "1")
    assert said(T, "15") == buckets("15", TRADED)[0] and len(v.asked) == n, "1 states at once what dry kept"


def named(caplog):
    """The starts the job's lines name."""
    got = [r.getMessage() for r in caplog.records if r.getMessage().startswith("[first-row] (dry) starts")]
    return [m.split("(dry) ", 1)[1] for m in got]


def test_A4_the_next_turn_names_what_a_turn_cut_by_a_restart_has_kept(world, monkeypatch, caplog):
    v, clock = world
    for tk in ("CUTA", "CUTB", "OLDR", "YNGA"):
        fill(tk, TRADED, tfs=("15",))
        v.bars[tk] = TRADED
    v.bars["OLDR"] = [TRADED[0] - 40 * 86400, *TRADED]           # an older bar at the vendor: no start, in no line
    monkeypatch.setenv(frp.ENV, "dry")
    done = []

    def killed(s):
        clock.sleep(s)
        done.extend([s] if s >= 1 else [])                       # (the pause after a ticker, not the plan's)
        if len(done) == 3:
            raise SystemExit
    with caplog.at_level("WARNING"):
        with pytest.raises(SystemExit):
            frp.run_once(clock=clock, sleep=killed, wait=lambda: None)
        assert named(caplog) == [] and [tk for tk in ("CUTA", "CUTB", "OLDR", "YNGA") if frp.rows_of(tk)] == [
            "CUTA", "CUTB", "OLDR"], "kept, and in no line"
        assert turn(clock)["asked"] == 1
        assert named(caplog) == ["starts 1 of 1: YNGA 2026-12-29",
                                 "starts kept earlier 2 of 2: CUTA 2026-12-29, CUTB 2026-12-29"]
        caplog.clear()
        assert turn(clock)["asked"] == 0
        assert named(caplog) == ["starts kept earlier 3 of 3: CUTA 2026-12-29, CUTB 2026-12-29, YNGA 2026-12-29"]


@pytest.mark.parametrize("gone", ["an older row", "an older day", "a renamed company", "ten days"])
def test_A5_only_what_1_would_state_now_is_named(world, monkeypatch, gone):
    v, clock = world
    for tk in ("CUTA", "YNGA"):
        fill(tk, TRADED, tfs=("15",))
        v.bars[tk] = TRADED
    turn(clock)
    pauses = []
    assert frp.kept_earlier(clock.ts(), set(), rest=pauses.append) == ["CUTA 2026-12-29", "YNGA 2026-12-29"]
    assert pauses == [frp.PLAN_REST_S] * 2, "a pause before each ticker it reads"
    assert frp.kept_earlier(clock.ts(), {"YNGA"}) == ["CUTA 2026-12-29"], "this turn has named it"
    if gone == "an older row":
        fill("CUTA", [TRADED[0] - 86400, *TRADED], tfs=("15",))
    elif gone == "an older day":
        daily("CUTA", "2026-10-01")
    elif gone == "a renamed company":
        monkeypatch.setattr(frp, "_renamed", lambda: frozenset({"CUTA"}))
    else:
        clock.now += timedelta(days=11)
    want = [] if gone == "ten days" else ["YNGA 2026-12-29"]
    assert frp.kept_earlier(clock.ts(), set()) == want and [said(tk, "15") is not None for tk in ("CUTA", "YNGA")] == [
        False, bool(want)], "the lines say what an answer says"


def test_A6_a_log_line_never_costs_the_turn(world, monkeypatch, caplog):
    v, clock = world
    assert frp.kept_earlier(clock.ts(), set()) == [], "no table yet"
    fill(T, TRADED, tfs=("15",))
    v.bars[T] = TRADED
    monkeypatch.setenv(frp.ENV, "dry")
    monkeypatch.setattr(frp, "kept_earlier", lambda *a, **k: 1 / 0)
    with caplog.at_level("WARNING"):
        st = frp.step(clock=clock, sleep=clock.sleep, wait=lambda: None)
        assert st["ended"] == "all asked" and named(caplog) == ["starts 1 of 1: YNGA 2026-12-29"]
        assert frp._done["window"] == "2026-12-30 evening", "the turn is over, not tried again"
        caplog.clear()
        monkeypatch.setattr(frp, "kept_earlier", lambda *a, **k: [f"N{i:03d} 2026-12-29" for i in range(130)])
        turn(clock)
    assert [x.split(":")[0] for x in named(caplog)] == ["starts kept earlier 100 of 130", "starts kept earlier 130 of 130"]


# ---- B: the word is gone --------------------------------------------------------------------------------------------

def test_B1_a_wipe_and_a_shallow_refill_void_it(world):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    turn(clock)
    assert said(T, "5") == buckets("5", TRADED)[0]
    bs.delete_bars(ticker=T, tf="5")
    assert said(T, "5") is None
    fill(T, TRADED[4:], tfs=("5",))
    assert said(T, "5") is None and said(T, "15") is not None
    bs.delete_bars(ticker=T)
    fill(T, TRADED[4:])                                       # (every timeframe refilled shallow)
    assert [said(T, tf) for tf in frp.TFS] == [None] * 5
    assert turn(clock)["asked"] == 1 and [said(T, tf) for tf in frp.TFS] == [None] * 5, "asked again: older bars"


@pytest.mark.parametrize("tf", ["1", "5", "15", "30", "60"])
def test_B2_an_older_row_in_one_timeframe_voids_them_all(world, tf):
    """The old name's bars arrive under the new one (a rename the vendor or a repair carried over), in one timeframe."""
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    turn(clock)
    assert None not in [said(T, x) for x in frp.TFS], "NON-VACUITY"
    bs.put_bars(T, tf, rows(buckets(tf, [at((2026, 12, 28), 14, 31)])))
    assert [said(T, x) for x in frp.TFS] == [None] * 5
    assert frp.short_series(bs._conn(), T, frp.firsts_of(T)) == [tf], "only that one is asked about again"


def test_B3_a_proof_stands_ten_days_and_is_asked_again_from_the_fifth(world):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    turn(clock)
    first, n = buckets("15", TRADED)[0], len(v.asked)
    clock.now = datetime(2027, 1, 4, 16, 30, tzinfo=ET)       # 4 days and 23.5 hours later
    assert turn(clock)["names"] == 0 and len(v.asked) == n and said(T, "15") == first
    clock.now = datetime(2027, 1, 9, 16, 59, tzinfo=ET)
    assert said(T, "15") == first
    clock.now = datetime(2027, 1, 9, 17, 5, tzinfo=ET)        # ten days: silent until it is asked again
    assert said(T, "15") is None
    assert turn(clock)["asked"] == 1 and said(T, "15") == first
    clock.now = datetime(2027, 1, 14, 17, 10, tzinfo=ET)      # five days on: asked again while it still stands
    assert said(T, "15") == first and turn(clock)["asked"] == 1


def test_B4_a_seed_build_and_a_stitched_ticker_state_nothing_from_it(world, monkeypatch):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    turn(clock)
    assert said(T, "15") is not None
    held = bars_sanitize.frozen.set({"at": clock.ts()})
    try:
        assert bars_fetch.series_from(T, "15", 960) is None
    finally:
        bars_sanitize.frozen.reset(held)
    assert said(T, "15") is not None
    monkeypatch.setattr(bars_series_start, "_stitched", lambda: {T: ("2020-01-02", at((2020, 1, 2), 9, 30))})
    assert said(T, "15") is None
    v.asked.clear()
    bs.put_bars(T, "15", rows([at((2026, 12, 28), 15, 0)]))
    assert turn(clock)["names"] == 0 and v.asked == [], "nor is it asked about"


# ---- C: what is never stated ----------------------------------------------------------------------------------------

def test_C1_an_older_bar_at_the_vendor_is_never_a_start_and_is_not_asked_again(world):
    v, clock = world
    old = at((2024, 3, 5), 10, 15)
    fill(T, TRADED)
    v.bars[T] = [old, *TRADED]
    st = turn(clock)
    assert [said(T, tf) for tf in frp.TFS] == [None] * 5 and st["starts"] == {}
    assert st["older"] == {tf: 1 for tf in frp.TFS} and set(frp.rows_of(T)) == set(frp.TFS)
    assert frp.rows_of(T)["15"][1] == old, "the bar itself is kept"
    n = len(v.asked)
    assert n == 1 and v.about == [], "one question tells it of all five"
    clock.now = datetime(2027, 1, 20, 17, 0, tzinfo=ET)
    assert turn(clock)["names"] == 0 and len(v.asked) == n
    clock.now = datetime(2027, 1, 30, 17, 0, tzinfo=ET)       # a month on
    assert turn(clock)["asked"] == 1


def test_C2_once_the_store_reaches_back_past_that_bar_it_is_asked_again(world):
    v, clock = world
    old = at((2026, 12, 21), 10, 15)
    fill(T, TRADED)
    v.bars[T] = [old, *TRADED]
    turn(clock)
    assert said(T, "15") is None
    fill(T, [old, *TRADED])                                   # (the older bars are fetched)
    assert turn(clock)["asked"] == 1
    assert said(T, "15") == buckets("15", [old])[0] and said(T, "60") == buckets("60", [old])[0]


def test_C3_a_first_row_the_vendor_does_not_hold_is_no_start(world):
    """The fallback vendor's rows: its answer begins where ITS window does, and the vendor knows nothing before."""
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED[7:]                                    # (the vendor's own first bar is a day later)
    st = turn(clock)
    assert [said(T, tf) for tf in frp.TFS] == [None] * 5 and st["starts"] == {}
    assert st["not_own"] == {tf: 1 for tf in frp.TFS}, st
    assert v.about == [], "its past is asked about only when it would get the word"
    n = len(v.asked)
    clock.now = datetime(2027, 1, 6, 17, 0, tzinfo=ET)
    assert turn(clock)["names"] == 0 and len(v.asked) == n
    v.bars["GONE"], w = [], at(TUE, 10, 0)                    # ...and a ticker the vendor does not know at all
    fill("GONE", [w, w + 600])
    assert turn(clock)["not_own"] == {tf: 1 for tf in frp.TFS} and said("GONE", "15") is None
    bs.delete_bars(ticker=T)
    fill(T, TRADED[7:])                                       # the vendor's own rows in their place: asked, and stated
    assert turn(clock)["asked"] == 1 and said(T, "15") == buckets("15", TRADED[7:])[0]


def test_C6_the_vendors_bar_must_lie_in_the_first_row_itself(world):
    """The store starts at 08:07, the vendor at 08:21: in the first hour, yet the finer rows before it are another's."""
    v, clock = world
    for tk, tfs, want in ((T, frp.TFS, None), ("YNGB", ("15", "60"), None), ("YNGC", ("60",), at(TUE, 8, 0))):
        fill(tk, TRADED, tfs=tfs)
        v.bars[tk] = TRADED[1:]
        st = turn(clock)
        assert (st["starts"], st["not_own"]) == (({tf: 1 for tf in tfs}, {}) if want else ({}, {tf: 1 for tf in tfs})), tk
        assert said(tk, "60") == want


@pytest.mark.parametrize("broken", [
    lambda: {"status": "ERROR"}, lambda: None, lambda: {"status": "OK"}, lambda: {"status": "NOT_AUTHORIZED", "results": []},
    lambda: (_ for _ in ()).throw(TimeoutError("vendor"))])
def test_C4_no_clear_answer_is_never_none(world, broken):
    v, clock = world
    fill(T, TRADED)
    v.bars[T], v.answer = TRADED, broken
    st = turn(clock)
    assert (st["asked"], st["failed"]) == (0, 1) and frp.rows_of(T) == {} and said(T, "15") is None
    v.answer = None
    assert turn(clock)["asked"] == 1 and said(T, "15") is not None, "it stays on the list"


def test_C5_one_empty_answer_is_not_enough(world):
    """The vendor answers empty once, then holds an older bar: the real question reads an empty twice."""
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    said_so = iter([{"status": "OK", "resultsCount": 0}])
    v.answer = lambda: next(said_so, {"status": "OK", "resultsCount": 1, "results": [{"t": at((2025, 5, 5), 10, 0) * 1000}]})
    assert turn(clock)["older"] and said(T, "15") is None


def test_C7_a_row_that_ended_before_the_vendors_first_bar_is_not_its_own():
    """The question by itself: 5m 08:05 to 08:10 and 1m 08:12, and the vendor's first bar at 08:12."""
    bars = [at(TUE, 8, 12)]
    before = lambda tk, tf, to: (bool(got := [t for t in bars if t <= to]), got[-1] if got else None)
    ask = lambda: frp.ask("X", {"5": at(TUE, 8, 5), "1": at(TUE, 8, 12)}, before, elsewhere=lambda *a: False)
    assert ask() == {"5": frp.NOT_ITS_OWN, "1": None}
    bars.insert(0, at(TUE, 8, 7))                             # (an older one, in the 5m row)
    assert ask() == {"5": None, "1": at(TUE, 8, 7)}


# ---- D: 60m and the other timeframes -------------------------------------------------------------------------------

def test_D1_a_60m_that_lacks_the_pre_market_its_15m_holds_is_not_stated():
    """A 60m written from regular hours alone: whatever its own answer, a bar the ticker traded is missing before it."""
    first, now = at(TUE, 9, 30), at(WED, 17, 0)
    r = {"60": (first, None, now), "15": (at(TUE, 8, 0), None, now)}
    assert not frp.proved("60", {"60": first, "15": at(TUE, 8, 0)}, r, now)
    assert frp.proved("60", {"60": first, "15": at(TUE, 9, 30)}, r, now), "NON-VACUITY"
    assert frp.proved("15", {"60": first, "15": at(TUE, 8, 0)}, r, now)


def test_D4_what_counts_as_an_older_bar_of_another_timeframe():
    first = at(TUE, 9, 30)
    assert frp.older_held("60", {"60": first, "15": at(TUE, 8, 0)})
    assert frp.older_held("60", {"60": first, "15": at((2026, 12, 28), 15, 45)})
    assert frp.older_held("60", {"60": first + 3600, "15": first})
    assert frp.older_held("5", {"5": at(TUE, 10, 35), "60": first}) and not frp.older_held("5", {"5": at(TUE, 10, 25), "60": first})
    same = {tf: buckets(tf, [at(TUE, 8, 7)])[0] for tf in frp.TFS}
    assert not any(frp.older_held(tf, same) for tf in same), "one trade, five buckets around it"
    assert frp.older_held("1", {**same, "1": at(TUE, 8, 10)}), "5m holds 08:05 to 08:10: a bar the 1m lacks"


@pytest.mark.parametrize("hour, ends", [((9, 0), (9, 30)), ((15, 30), (16, 0)), ((8, 0), (9, 0)), ((10, 30), (11, 30)),
                                        ((16, 0), (17, 0))])
def test_D6_the_60m_rows_beside_the_open_and_the_close_are_half_an_hour(hour, ends):
    start, end = at(TUE, *hour), at(TUE, *ends)
    assert frp._end("60", start) == end
    assert frp.older_held("5", {"5": end, "60": start}) and not frp.older_held("5", {"5": end - 300, "60": start})


def test_D7_the_first_hour_ends_at_the_open(world):
    """Its first trade at 09:12: the 60m row 09:00 to 09:30 is its own only for a bar before the open."""
    v, clock = world
    minutes = [at(TUE, 9, 12), at(TUE, 9, 40), at(WED, 10, 1)]
    fill(T, minutes, tfs=("60",))
    v.bars[T] = minutes[1:]                                   # (the vendor's first bar: 09:40, in the row after it)
    assert turn(clock)["not_own"] == {"60": 1} and said(T, "60") is None
    fill("OWN", minutes, tfs=("60",))
    v.bars["OWN"] = minutes
    turn(clock)
    assert said("OWN", "60") == at(TUE, 9, 0)


def test_D2_a_first_trade_after_the_open_needs_no_other_series(world):
    """A listing day: the opening trade at 10:52, nothing before it anywhere."""
    v, clock = world
    minutes = [at(TUE, 10, 52), at(TUE, 10, 53), at(TUE, 13, 5), at(WED, 9, 30)]
    fill(T, minutes)
    v.bars[T] = minutes
    turn(clock)
    assert {tf: said(T, tf) for tf in frp.TFS} == {tf: buckets(tf, minutes)[0] for tf in frp.TFS}
    assert len(v.asked) == 3, "none is read twice, and the first row's own bar once: one question for five timeframes"


def test_D5_two_timeframes_that_start_together(world):
    """15m and 30m both start at 08:00, traded at 08:07 and 08:21: the first row's own bar is looked for in the shorter."""
    v, clock = world
    fill(T, TRADED, tfs=("15", "30"))
    v.bars[T] = TRADED
    turn(clock)
    assert said(T, "15") == said(T, "30") == at(TUE, 8, 0)


# ---- E: which series are asked about ---------------------------------------------------------------------------------

def test_E1_a_series_cut_by_its_look_back_is_not_asked_about(world):
    v, clock = world
    old = [at((2026, 3, 2), 9, 31), at((2026, 3, 2), 15, 1)]
    fill(T, [*old, *TRADED], tfs=("15", "30", "60"))
    fill(T, TRADED, tfs=("1", "5"))                           # (1m and 5m were only ever read for the last days)
    v.bars[T] = [*old, *TRADED]
    assert frp.short_series(bs._conn(), T, frp.firsts_of(T)) == ["15", "30", "60"]
    turn(clock)
    assert said(T, "1") is None and said(T, "5") is None
    assert said(T, "15") == buckets("15", old)[0] and said(T, "60") == buckets("60", old)[0]


def test_E2_only_short_series_of_us_stocks_the_youngest_first(world, monkeypatch):
    v, clock = world
    monkeypatch.setattr(frp, "SHORT_ROWS", 6)
    older = [at((2026, 12, 22), 10, 0), at((2026, 12, 22), 11, 0)]
    fill("OLDER", older)
    fill(T, TRADED[7:])
    fill("BTC-USD", TRADED[7:])
    many = [at((2026, 12, d), hh, 0) for d in (21, 22, 23, 28, 29) for hh in (10, 11, 12, 13)]
    fill("LONG", many)
    v.bars.update({"OLDER": older, T: TRADED[7:], "LONG": many})
    got = frp.plan(bs._conn(), clock.ts(), rest=lambda s: None)
    assert [(tk, tfs, key) for tk, _firsts, tfs, key in got] == [(T, list(frp.TFS), 0), ("OLDER", list(frp.TFS), 0)]
    turn(clock)
    assert v.names() == [T, "OLDER"]


def test_E3_a_series_past_the_limit_holds_a_views_600_regular_rows():
    """Every row of both sessions, at every hour of a day: how far back do the newest 600 of the regular hours reach?"""
    most = {}
    for tf in frp.TFS:
        day = [(t - at(TUE, 0, 0)) // 60 for t in buckets(tf, range(at(TUE, 4, 0), at(TUE, 20, 0), 60))]
        every = day * 100
        drawn = [i for i, m in enumerate(every) if 570 <= m < 960]
        most[tf] = max(e - drawn[bisect_left(drawn, e) - 600] for e in range(len(every) - len(day), len(every)))
    assert most == {"1": 1740, "5": 1512, "15": 1512, "30": 1493, "60": 1460}
    assert max(most.values()) < frp.SHORT_ROWS
    assert frp.RENEW_S < frp.LIFE_S < frp.RENEW_OLDER_S


# ---- F: the job -----------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("when, want", [
    ((2026, 12, 30, 6, 59), None), ((2026, 12, 30, 7, 0), "2026-12-30 morning"), ((2026, 12, 30, 7, 54), "2026-12-30 morning"),
    ((2026, 12, 30, 7, 55), None), ((2026, 12, 30, 12, 0), None), ((2026, 12, 30, 16, 9), None),
    ((2026, 12, 30, 16, 10), "2026-12-30 evening"), ((2026, 12, 30, 19, 54), "2026-12-30 evening"),
    ((2026, 12, 30, 19, 55), None), ((2027, 1, 1, 7, 30), None), ((2027, 1, 2, 7, 30), None),
    ((2027, 1, 2, 17, 0), "2027-01-02 evening")])
def test_F1_its_two_windows(when, want):
    assert frp.window(datetime(*when, tzinfo=ET)) == want
    assert frp.window(datetime(*when, tzinfo=ET).astimezone(UTC)) == want


def test_F2_never_in_the_session_nor_beside_the_nights_reads():
    """In winter: never 13:00 to 21:10 UTC, never from 00:55 (the settle, the split check, the packs) to 12:00."""
    day = datetime(2026, 12, 30, tzinfo=UTC)
    on = {m for m in range(1440) if frp.window(day + timedelta(minutes=m))}
    assert on == set(range(0, 55)) | set(range(12 * 60, 12 * 60 + 55)) | set(range(21 * 60 + 10, 1440))


def _many(v, n):
    names = [f"N{i:03d}" for i in range(n)]
    for tk in names:
        fill(tk, TRADED[7:], tfs=("15",))
        v.bars[tk] = TRADED[7:]
    return names


def test_F3_it_stops_at_the_hour_and_goes_on_where_it_stopped(world):
    v, clock = world
    names = _many(v, 40)
    clock.now = datetime(2026, 12, 30, 19, 54, 0, tzinfo=ET)
    st = turn(clock)
    assert st["ended"] == "the hour" and 25 <= st["asked"] < 35, st
    assert clock.now < datetime(2026, 12, 30, 19, 55, 4, tzinfo=ET)
    first = v.names()
    v.asked.clear()
    clock.now = datetime(2026, 12, 31, 7, 0, tzinfo=ET)
    st = turn(clock)
    assert st["ended"] == "all asked" and first + v.names() == names, "each asked once, in the same order"


def test_F4_it_waits_while_the_settle_works_and_no_longer_than_its_hour(world):
    v, clock = world
    _many(v, 2)
    left = [3]

    def settle():
        left[0] -= 1
        return "settle" if left[0] >= 0 else None
    st = turn(clock, wait=settle)
    assert st["asked"] == 2 and clock.now >= datetime(2026, 12, 30, 17, 1, 30, tzinfo=ET)
    fill(T, TRADED)
    v.asked.clear()
    st = turn(clock, wait=lambda: "settle")
    assert (st["ended"], st["asked"], v.asked) == ("the hour", 0, [])


def test_F5_what_it_waits_for(monkeypatch):
    from api.services import split_auto
    monkeypatch.setattr(bars_live_store, "_reheal_busy", lambda: None)
    monkeypatch.setitem(split_auto._status, "running", False)
    assert frp.busy() is None
    monkeypatch.setitem(split_auto._status, "running", True)
    assert frp.busy() == "the split check"
    monkeypatch.setattr(bars_live_store, "_reheal_busy", lambda: "settle")
    assert frp.busy() == "settle"


def test_F6_five_faults_in_a_row_end_the_turn_and_it_is_tried_once_more(world):
    v, clock = world
    _many(v, 12)
    v.answer = lambda: {"status": "ERROR"}
    st = frp.step(clock, sleep=clock.sleep, wait=lambda: None)
    assert (st["ended"], st["failed"], len(v.asked)) == ("5 failures in a row", 5, 5)
    v.answer = None
    n = iter(range(100))
    good = v._get
    v._get = lambda url: good(url) if next(n) % 9 else (_ for _ in ()).throw(TimeoutError("one in nine"))
    st = frp.step(clock, sleep=clock.sleep, wait=lambda: None)
    assert st["ended"] == "all asked" and st["failed"] >= 3 and st["asked"] + st["failed"] == 12, "faults apart do not end it"
    assert frp.step(clock, sleep=clock.sleep, wait=lambda: None) is None, "the window is done"
    clock.now = datetime(2026, 12, 31, 7, 1, tzinfo=ET)
    assert frp.step(clock, sleep=clock.sleep, wait=lambda: None)["names"] == st["failed"], "the next one asks the rest"


def test_F7_a_turn_that_keeps_failing_has_two_tries_in_a_window(world):
    v, clock = world
    _many(v, 6)
    v.answer = lambda: None
    got = [frp.step(clock, sleep=clock.sleep, wait=lambda: None) for _ in range(4)]
    assert [g and g["failed"] for g in got] == [5, 5, None, None]


def test_F8_the_leader_alone_and_only_in_a_window(world, monkeypatch):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    run = lambda: frp.step(clock, sleep=clock.sleep, wait=lambda: None)
    monkeypatch.setattr(bars_api_roles, "_role", "follower")
    assert run() is None
    monkeypatch.setattr(bars_api_roles, "_role", "leader")
    monkeypatch.setenv("BARS_API_ENABLED", "0")
    assert run() is None, "the worker and web never ask"
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    clock.now = datetime(2026, 12, 30, 12, 0, tzinfo=ET)
    assert run() is None
    clock.now = datetime(2026, 12, 30, 17, 0, tzinfo=ET)
    monkeypatch.setenv(frp.ENV, "0")
    assert run() is None and v.asked == []
    monkeypatch.setenv(frp.ENV, "1")
    assert run()["asked"] == 1
    assert run() is None, "a window worked to its end is not worked again"


def test_F9_a_switch_moved_during_a_turn_ends_it(world, monkeypatch):
    v, clock = world
    _many(v, 10)
    good, n = v._get, iter(range(100))

    def get(url):
        if next(n) == 8:
            monkeypatch.setenv(frp.ENV, "0")
        return good(url)
    v._get = get
    st = turn(clock)
    assert st["ended"] == "the switch" and 0 < st["asked"] < 10
    assert len([tk for tk in v.names() if frp.rows_of(tk)]) == st["asked"], "what was asked is kept"


def test_F10_answers_are_written_in_small_batches(world, monkeypatch):
    """A restart in the middle of an evening loses at most the last few; each answer is written once."""
    v, clock = world
    names = _many(v, 30)
    good, seen = v._get, {}

    def get(url):
        seen.setdefault(url.split("/ticker/")[1].split("/")[0], len([tk for tk in names if frp.rows_of(tk)]))
        return good(url)
    v._get = get
    keep, sizes = frp.keep, []
    monkeypatch.setattr(frp, "keep", lambda answers: sizes.append(len(answers)) or keep(answers))
    turn(clock)
    assert [seen[tk] for tk in names] == [0] * frp.FLUSH + [frp.FLUSH] * (30 - frp.FLUSH)
    assert sizes == [frp.FLUSH, 30 - frp.FLUSH]


# ---- G: the switch, the write -----------------------------------------------------------------------------------------

def test_G1_off_starts_no_thread(monkeypatch):
    from api.services import bars_cpu_pin
    ran = []
    monkeypatch.setattr(frp.threading, "Thread", lambda **kw: type("Th", (), {"start": lambda self: ran.append(kw["name"])})())
    monkeypatch.setattr(bars_cpu_pin, "bg", lambda fn: fn)
    monkeypatch.setattr(frp, "_started", frp.threading.Event())
    for off in (None, "0", "on", ""):
        monkeypatch.delenv(frp.ENV, raising=False) if off is None else monkeypatch.setenv(frp.ENV, off)
        assert frp.start() is False and ran == []
    monkeypatch.setenv(frp.ENV, "dry")
    assert frp.start() is True and frp.start() is False and ran == ["bars-first-row"], "once a process"


def test_G2_bars_api_starts_it():
    import inspect
    from api import bars_api_main
    src = inspect.getsource(bars_api_main._start_background_work)
    assert "from api.services import first_row_proof" in src and "first_row_proof.start()" in src


def test_G3_a_failed_write_leaves_no_open_transaction_and_a_live_push_goes_first(world, monkeypatch):
    from api.services import rth_write_budget
    _v, clock = world
    writers, conn = [], bs._conn
    monkeypatch.setattr(bs, "_conn", lambda: writers.append(rth_write_budget.bulk_writer()) or conn())
    good = (T, "15", 1, None, clock.ts())
    with pytest.raises(Exception):
        frp.keep([good, (T, "30", None, None, clock.ts())])   # (first_ts may not be empty)
    assert not bs._conn().in_transaction and frp.rows_of(T) == {}
    writers.clear()
    frp.keep([good])
    assert "first-row" in writers, "a bulk writer: it gives way to a live push (rth_write_budget)"
    assert frp.rows_of(T) == {"15": (1, None, clock.ts())}


def test_G4_no_table_yet_is_no_word_and_no_table_is_made_by_a_read(world):
    fill(T, TRADED)
    assert said(T, "15") is None and frp.rows_of(T) == {}
    assert bs._conn().execute("SELECT name FROM sqlite_master WHERE name=?", (frp.TABLE,)).fetchone() is None
    assert date(2026, 12, 30).weekday() == 2                  # (the calendar the cases above lean on)


# ---- H: the older window the page asks next, and a reused symbol ------------------------------------------------------

NOV6, NOV9, NOV20 = (2026, 11, 6), (2026, 11, 9), (2026, 11, 20)
#: What traded under two symbols that changed hands (their days are the identity table's own): first the earlier company,
#: then the current one. LEDR's first trade came at 09:56, SONN's before its first open.
REUSED = {
    "LEDR": ([at((2008, 11, 10), 10, 0), at((2008, 11, 11), 15, 0), at((2013, 5, 2), 15, 0)],
             [at(NOV6, 9, 56), at(NOV6, 11, 3), at(NOV6, 15, 58), at(NOV6, 16, 1), at(NOV9, 7, 23), at(NOV9, 10, 0),
              at(WED, 9, 45)]),
    "SONN": ([at((2025, 11, 5), 9, 31), at((2025, 12, 2), 10, 5), at((2025, 12, 2), 19, 46)],
             [at(NOV20, 9, 28), at(NOV20, 9, 31), at(NOV20, 12, 0), at(NOV20, 18, 10), at((2026, 11, 23), 9, 30),
              at(WED, 9, 35)]),
}


@pytest.fixture
def asked(world, monkeypatch):
    """(the vendor, the clock, the history fetches the server started): bars-api's store on 2026-12-30. The earlier
    company's rows stand in the coarse series alone, LEDR's 1m reaches back to its second day, and SONN's pause is
    proved (the vendor answered for it), so the store joins the two companies."""
    v, clock = world
    fetched = []
    for tk, (old, new) in REUSED.items():
        fill(tk, [*old, *new], tfs=("15", "30", "60"))
        fill(tk, new, tfs=("5",))
        fill(tk, new if tk == "SONN" else new[4:], tfs=("1",))
        v.bars[tk] = [*old, *new]
    monkeypatch.setattr(bars_fetch, "_proven_cache", type(bars_fetch._proven_cache)(max_size=100))
    for tf in ("15", "30", "60"):
        bars_fetch.note_provider_span("SONN", tf, at((2025, 12, 1), 0, 0), at(NOV20, 23, 59))

    def fetch(tk, tf, lo, hi, **kw):
        fetched.append((tk, tf, lo, hi))
        return rows(buckets(tf, [t for t in v.bars.get(tk, [])
                                 if lo <= datetime.fromtimestamp(t, ET).date().isoformat() <= hi]))
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", fetch)
    monkeypatch.setattr(massive, "get_agg_bars", lambda *a, **k: [{"t": 1, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}])
    # (this daily says "traded" to every window's fill, so an ordinary ticker's past is group I's; a reused symbol's daily
    # must not be asked at all, its record is)
    past = frp.traded_before
    monkeypatch.setattr(frp, "traded_before", lambda tk, first, key: bool(key) and past(tk, first, key))
    monkeypatch.setattr(bars_fetch, "_get_bars_inner", lambda *a, **k: pytest.fail("a window fell to the recent bars"))
    clear = lambda: [cache.delete_prefix(p) for p in ("towin", "replayto", "tosettled", "tonone")]
    clear()
    yield v, clock, fetched
    settle()
    clear()


def settle():
    """Wait for the windows' vendor fetches under way."""
    with bars_fetch._inflight_lock:
        running = [ev for key, ev in bars_fetch._inflight.items() if key.startswith("replayto::")]
    for ev in running:
        assert ev.wait(60)


def older(ticker, tf, day, session="rth", bars=2000):
    """What the page asks next of a series too short for its view: the window that ends on `day`."""
    try:
        return br._payload_of(br.serve_bars(ticker, tf, bars, "", "%04d-%02d-%02d" % day, 0, session))
    finally:
        settle()


def keys(payload):
    return [b["t"] for b in payload["bars"]]


#: (symbol, timeframe, session, the day of its oldest row): the four asks that waited, and their neighbours
ASKS = [("LEDR", "15", "rth", NOV6), ("LEDR", "60", "rth", NOV6), ("LEDR", "5", "rth", NOV6), ("LEDR", "60", "eth", NOV6),
        ("SONN", "1", "eth", NOV20), ("SONN", "60", "eth", NOV20), ("SONN", "15", "rth", NOV20), ("SONN", "60", "rth", NOV20)]


def its_own(ticker, tf, session, day):
    """The current company's rows of its first day, on the grid that is asked."""
    minutes = [t for t in REUSED[ticker][1] if t <= at(day, 23, 59)]
    if (tf, session) == ("60", "eth"):
        return sorted({bars_fetch.bucket_60_et_unix_seconds(t, grid="eth") for t in minutes})
    return buckets(tf, minutes)


@pytest.mark.parametrize("ticker, tf, session, day", ASKS)
def test_H1_the_window_at_a_reused_symbols_first_day_is_final_at_once(asked, monkeypatch, ticker, tf, session, day):
    v, clock, fetched = asked
    monkeypatch.setenv(frp.ENV, "0")
    was = older(ticker, tf, day, session)                     # BEFORE: "filling", so the page asks again 3 seconds later
    assert was["filling"] is True and was["window_complete"] is False
    assert fetched and said(ticker, tf, session) is None
    if (ticker, tf) in (("LEDR", "15"), ("SONN", "1")):       # (and the vendor's answer does not end it: so it was live)
        again = older(ticker, tf, day, session)
        assert again["filling"] is True and again["window_complete"] is False
    monkeypatch.setenv(frp.ENV, "1")
    fetched.clear()
    turn(clock)
    got = older(ticker, tf, day, session)                     # AFTER
    assert "filling" not in got and got["window_complete"] is True and fetched == []
    assert keys(got) == its_own(ticker, tf, session, day), "its own rows alone, all of them"
    src = "15" if (tf, session) == ("60", "eth") else tf
    assert said(ticker, tf, session) == buckets(src, REUSED[ticker][1])[0], "and the full answer states the start"
    was.pop("filling")
    assert set(was) - set(got) <= {"short"}, "the same answer otherwise"


def test_H2_dry_changes_no_older_window_by_a_byte(asked, monkeypatch):
    v, clock, fetched = asked
    turn(clock)
    assert said("LEDR", "15") and said("SONN", "1"), "NON-VACUITY: the answers are held"
    got = {}
    for how in ("0", "dry", "0", "dry"):
        monkeypatch.setenv(frp.ENV, how)
        got.setdefault(how, []).append([older(*a[:2], a[3], a[2]) for a in ASKS])
    assert got["0"][1] == got["dry"][1] == got["dry"][0] and got["dry"][0][0]["filling"] is True


def test_H3_what_the_job_keeps_and_logs_of_a_reused_symbol(asked, monkeypatch, caplog):
    v, clock, _ = asked
    monkeypatch.setenv(frp.ENV, "dry")
    with caplog.at_level("WARNING"):
        st = turn(clock)
    assert (st["names"], st["asked"], st["reused"]) == (2, 2, 2) and st["older"] == st["not_own"] == {}
    assert st["starts"] == {"1": 1, "5": 2, "15": 2, "30": 2, "60": 2}, "LEDR's 1m is cut by its look-back: not asked"
    assert frp.rows_of("SONN")["15"][:2] == (at(NOV20, 9, 15), REUSED["SONN"][0][-1]), "the earlier company's last bar"
    assert v.names() == ["SONN", "LEDR"] and len(v.asked) == 4, "two questions a symbol"
    assert "[first-row] (dry) starts 2 of 2: SONN 2026-11-20, LEDR 2026-11-06" in [r.getMessage() for r in caplog.records]
    n = len(v.asked)
    clock.now = datetime(2027, 1, 4, 16, 30, tzinfo=ET)
    assert turn(clock)["names"] == 0 and len(v.asked) == n, "held: not asked every evening"
    clock.now = datetime(2027, 1, 5, 16, 30, tzinfo=ET)
    assert turn(clock)["asked"] == 2, "renewed like any other"


def test_H14_a_reused_symbols_start_is_named_again_by_a_later_turn(asked, monkeypatch, caplog):
    v, clock, _ = asked
    monkeypatch.setenv(frp.ENV, "dry")
    with caplog.at_level("WARNING"):
        turn(clock)
        caplog.clear()
        assert turn(clock)["asked"] == 0
    assert named(caplog) == ["starts kept earlier 2 of 2: LEDR 2026-11-06, SONN 2026-11-20"]


def test_H11_its_rows_are_counted_from_its_own_first_day(asked, monkeypatch):
    """A symbol whose earlier company left a long series: the current one's is short all the same."""
    key = frp.company_key("SONN")
    monkeypatch.setattr(frp, "SHORT_ROWS", 8)
    held = {tf: len(bs.get_bars("SONN", tf, 100)) for tf in frp.TFS}
    assert held["15"] == 9 and held["1"] == 6, "NON-VACUITY: with the earlier company's rows it is not short"
    assert frp.short_series(bs._conn(), "SONN", frp.firsts_of("SONN", key)) == list(frp.TFS)


def test_H12_the_proof_goes_before_the_mark_of_a_deep_fetch(asked, monkeypatch):
    """The mark's first row is the store's (another company's, of 2008): a start no chart of this company reaches."""
    from api.services import histfull_marker as hfm
    v, clock, _ = asked
    monkeypatch.setenv("BARS_HISTFULL_PERSIST", "1")
    hfm.record("LEDR", "15", 1152)
    cache.set("histfull_LEDR_15", 1152, ttl=600)
    try:
        assert said("LEDR", "15") == buckets("15", REUSED["LEDR"][0])[0], "NON-VACUITY: before the job"
        turn(clock)
        assert said("LEDR", "15") == at(NOV6, 9, 45)
    finally:
        cache.delete_prefix("histfull_LEDR_")


def test_H13_a_day_before_its_first_row_shows_its_own_first_rows(asked, monkeypatch):
    """The identity table names a day the ticker did not trade on: settled, and never with the earlier company's rows."""
    v, clock, fetched = asked
    table = dict(bars_series_start._table())
    monkeypatch.setattr(bars_series_start, "_table", lambda: {**table, "LEDR": ("2026-11-05", at((2026, 11, 5), 0, 0))})
    turn(clock)
    fetched.clear()
    got = older("LEDR", "15", (2026, 11, 5))
    assert got["reason"] == "no_intraday_history" and got["window_complete"] is True and fetched == []
    assert got["earliest"]["bars"][0]["t"] == at(NOV6, 9, 45)


def _gone(ticker="LEDR", tf="15", day=NOV6):
    """No start is stated, and its window is asked of the vendor again."""
    cache.delete_prefix("towin")
    return said(ticker, tf) is None and older(ticker, tf, day).get("filling") is True


def test_H4_each_change_ends_it(asked, monkeypatch):
    v, clock, _ = asked
    turn(clock)
    assert not _gone(), "NON-VACUITY"
    table = dict(bars_series_start._table())
    with monkeypatch.context() as m:                          # the symbol leaves the identity table
        m.setattr(bars_series_start, "_table", lambda: {k: x for k, x in table.items() if k != "LEDR"})
        assert _gone() and not _gone("SONN", "15", NOV20)
    with monkeypatch.context() as m:                          # ... another first day in it
        m.setattr(bars_series_start, "_table", lambda: {**table, "LEDR": ("2026-11-09", at(NOV9, 0, 0))})
        assert said("LEDR", "15") is None and said("LEDR", "5") is None
    with monkeypatch.context() as m:                          # the rule that reads it is switched off
        m.setenv("BARS_REUSED_PRELISTING_SETTLE_ENABLED", "0")
        assert _gone()
    with monkeypatch.context() as m:                          # the lake stitches it
        m.setattr(bars_series_start, "_stitched", lambda: {"LEDR": table["LEDR"]})
        assert _gone()
    assert not _gone(), "each of them alone"
    bs.put_bars("LEDR", "30", rows([at(NOV6, 8, 30)]))        # an older row of THIS company, in one timeframe
    assert _gone() and _gone(tf="60")
    bs.delete_bars(ticker="SONN", tf="15")                    # a wipe, and a shallow refill
    fill("SONN", REUSED["SONN"][1][1:], tfs=("15",))
    assert _gone("SONN", "15", NOV20)


@pytest.mark.parametrize("days, want", [(149, None), (151, NOV6)])
def test_H5_an_earlier_company_that_stopped_shortly_before_is_an_older_bar(asked, days, want):
    v, clock, _ = asked
    v.bars["LEDR"] = sorted([*v.bars["LEDR"], at(NOV6, 0, 0) - days * 86400])
    st = turn(clock)
    assert said("LEDR", "15") == (want and at(want, 9, 45)) and st["older"] == ({} if want else {tf: 1 for tf in frp.TFS[1:]})


def test_H6_a_young_ticker_that_was_never_anothers(asked):
    v, clock, fetched = asked
    fill(T, TRADED)
    v.bars[T] = TRADED
    assert older(T, "15", TUE)["filling"] is True and fetched, "NON-VACUITY: before"
    turn(clock)
    fetched.clear()
    got = older(T, "15", TUE)
    assert got["window_complete"] is True and "filling" not in got and keys(got) == buckets("15", TRADED[:7])
    got = older(T, "15", WED)
    assert got["window_complete"] is True and keys(got) == buckets("15", TRADED)
    before = older(T, "15", (2026, 12, 28))                   # a window that ends before it: settled, with its first rows
    assert before["bars"] == [] and before["no_data"] is True and before["window_complete"] is True
    assert before["reason"] == "no_intraday_history" and before["earliest"]["bars"][0]["t"] == at(TUE, 8, 0)
    assert fetched == []


def test_H7_what_the_start_does_not_settle_is_asked_as_before(asked):
    v, clock, fetched = asked
    fill(T, TRADED)
    v.bars[T] = TRADED
    turn(clock)
    fetched.clear()
    got = older(T, "15", WED, bars=4)                         # a full window: more stands before it
    assert keys(got) == buckets("15", TRADED)[-4:] and got["window_complete"] is False and fetched == []
    n = len(buckets("15", TRADED))
    assert older(T, "15", WED, bars=n)["window_complete"] is False, "as many as asked: never the word for `all`"
    older(T, "15", (2027, 1, 13))                             # its last row lies two weeks before the cutoff
    assert [f[:2] for f in fetched] == [(T, "15")] * len(fetched) and fetched
    fetched.clear()
    older("LEDR", "1", NOV6)                                  # its 1m starts a day late: the vendor may hold more
    assert fetched and fetched[0][:2] == ("LEDR", "1")
    fetched.clear()                                           # an unproved pause inside the series: the vendor is asked
    gap = [at((2026, 12, 7), 10, 0), *TRADED]
    fill("PAUSE", gap)
    v.bars["PAUSE"] = gap
    turn(clock)
    assert said("PAUSE", "15") == at((2026, 12, 7), 10, 0) and older("PAUSE", "15", WED).get("filling") and fetched


def test_H8_an_eras_other_symbol_is_never_settled_by_the_series_of_today(asked, monkeypatch):
    """A renamed company's window in the years of its old symbol is read under that symbol, now another company's."""
    v, clock, fetched = asked
    turn(clock)
    assert said("LEDR", "15"), "NON-VACUITY"
    fetched.clear()
    monkeypatch.setattr(bars_fetch, "_replay_effective_symbol", lambda tk, day: "LEDR" if tk == "RENMD" else tk)
    got = br._payload_of(bars_fetch._get_bars_to_response("RENMD", "15", 2000, "2008-11-11"))
    settle()
    assert keys(got) == buckets("15", REUSED["LEDR"][0][:2]) and got["ticker"] == "RENMD"
    assert got["filling"] is True and fetched and got.get("reason") is None


def test_H9_a_window_that_ends_today_is_not_kept_for_an_hour(asked):
    v, clock, _ = asked
    ahead = [t + 366 * 86400 * 9 for t in TRADED]             # (a day still to come, whenever this runs)
    day = datetime.fromtimestamp(ahead[-1], ET).date()
    fill("AHEAD", ahead)
    fill(T, TRADED)
    v.bars.update({"AHEAD": ahead, T: TRADED})
    turn(clock)
    ttl = lambda tk, d: bars_fetch._get_bars_to_response(tk, "15", 2000, d.isoformat()).headers["cache-control"]
    assert ttl("AHEAD", day) == "public, max-age=30"
    assert ttl("LEDR", date(*NOV6)) == "public, max-age=3600"


def test_H10_the_names_are_the_identity_tables_own(monkeypatch):
    """The two cases stand on the table the server ships, not on a stand-in."""
    assert bars_series_start.start_of("LEDR") == ("2026-11-06", at(NOV6, 0, 0))
    assert bars_series_start.start_of("SONN") == ("2026-11-20", at(NOV20, 0, 0))
    assert frp.company_key("LEDR") == at(NOV6, 0, 0) and frp.company_key(T) == 0
    monkeypatch.setenv("BARS_REUSED_PRELISTING_SETTLE_ENABLED", "0")
    assert frp.company_key("LEDR") is None and frp.company_key(T) == 0, "the rule is off: no word on a reused symbol"


# ---- I: a company that only changed its ticker ------------------------------------------------------------------------

def after(day):
    """The minutes a company traded under its new ticker, from the day of the change on."""
    return [at(day, 9, 31), at(day, 12, 5), *TRADED]


@pytest.mark.parametrize("ticker, day, was", [("TXCP", (2026, 11, 9), "TCBI"), ("CASK", (2026, 11, 2), "MGPI")])
def test_I1_a_company_on_the_shipped_list_is_neither_asked_about_nor_stated(world, monkeypatch, ticker, day, was):
    """TCBI trades as TXCP since 2026-11-09, MGPI as CASK since 2026-11-02 (its daily begins there too): the vendor holds
    nothing older under the new ticker, the lake shows the years before."""
    v, clock = world
    fill(ticker, after(day))
    v.bars[ticker] = after(day)
    assert json.loads(frp.RENAMED.read_text(encoding="utf-8"))["renamed"][ticker] == was
    assert turn(clock)["names"] == 0 and v.asked == v.about == []
    with monkeypatch.context() as m:
        m.setattr(frp, "_renamed", frozenset)
        assert turn(clock)["asked"] == 1 and said(ticker, "15") == buckets("15", after(day))[0], "NON-VACUITY: off the list"
    assert [said(ticker, tf) for tf in frp.TFS] == [None] * 5, "an answer kept before it joined the list says nothing"


@pytest.mark.parametrize("ticker, day, days, record", [
    ("TXCP", (2026, 11, 9), ["2003-09-10", "2026-10-30"], None),                          # its daily is carried over
    ("CASK", (2026, 11, 2), [], [("2026-11-02", "CASK"), ("2012-01-05", "MGPI")])])       # its daily is not
def test_I2_a_change_after_the_lists_day_is_found_at_the_question(world, monkeypatch, ticker, day, days, record):
    """The stored daily cannot tell: the live store began it on the day of the change."""
    v, clock = world
    monkeypatch.setattr(frp, "_renamed", frozenset)
    fill(ticker, after(day))
    daily(ticker, "%04d-%02d-%02d" % day, "2026-12-29", "2026-12-30")
    v.bars[ticker], v.days[ticker], v.tickers[ticker] = after(day), days, record
    st = turn(clock)
    assert st["renamed"] == {tf: 1 for tf in frp.TFS} and st["starts"] == st["older"] == {}, st
    assert [said(ticker, tf) for tf in frp.TFS] == [None] * 5
    n = len(v.asked), len(v.about)
    assert turn(clock)["names"] == 0
    clock.now = datetime(2027, 1, 27, 17, 0, tzinfo=ET)
    assert turn(clock)["names"] == 0 and (len(v.asked), len(v.about)) == n, "nor asked again before a month is over"
    clock.now = datetime(2027, 1, 30, 17, 0, tzinfo=ET)
    assert turn(clock)["asked"] == 1


@pytest.mark.parametrize("days, record, stated", [
    ([], [("2026-12-29", T)], True),                                   # a record that is its listing
    (["2026-12-22"], [("2026-12-29", T)], True),                       # a daily row seven days before the first minute
    (["2026-12-21"], [("2026-12-29", T)], False),                      # eight
    (["2025-12-22"], [("2026-12-29", T)], False),                      # a year: a long halt under the old ticker
    ([], [("2020-01-02", "OLDN"), ("2026-12-29", T)], False),          # the record in the other order
    ([], [("2026-12-29", T), ("2026-12-29", "ZZZZ")], False),          # both on one day
    ([], [("2020-01-02", T), ("2025-03-03", "NEWN")], True)])          # another company's, which left the symbol
def test_I3_what_counts_as_a_life_under_another_ticker(world, days, record, stated):
    v, clock = world
    fill(T, TRADED)
    v.bars[T], v.days[T], v.tickers[T] = TRADED, days, record
    st = turn(clock)
    assert (said(T, "15") is not None, st["renamed"] == {}) == (stated, stated), st


def test_I11_without_a_record_it_is_not_judged_in_its_first_week(world):
    """The first row is of 12-29, 08:07."""
    v, clock = world
    fill(T, TRADED)
    v.bars[T], v.tickers[T] = TRADED, None
    for now in (datetime(2026, 12, 30, 17, 0, tzinfo=ET), datetime(2027, 1, 5, 7, 55, tzinfo=ET)):
        clock.now = now - timedelta(minutes=1)
        st = turn(clock)
        assert (st["names"], st["asked"], st["too_new"], st["failed"]) == (1, 1, 1, 0) and st["starts"] == {}
        assert frp.rows_of(T) == {} and said(T, "15") is None
    clock.now = datetime(2027, 1, 5, 17, 0, tzinfo=ET)
    st = turn(clock)
    assert (st["asked"], st["too_new"]) == (1, 0) and said(T, "15") == at(TUE, 8, 0)
    clock.now = datetime(2027, 1, 11, 17, 0, tzinfo=ET)       # (the record came since)
    v.tickers[T] = [("2020-01-02", "OLDN"), ("2026-12-29", T)]
    assert turn(clock)["renamed"] and said(T, "15") is None


def _fault():
    raise massive._ERR.transient("the vendor is away")


@pytest.mark.parametrize("where, broken", [
    ("days", _fault), ("tickers", _fault), ("tickers", lambda: {"status": "OK"}),
    ("tickers", lambda: {"status": "OK", "results": {"events": None}})])
def test_I4_no_clear_answer_about_its_past_keeps_nothing(world, where, broken):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    getattr(v, where)[T] = broken
    st = turn(clock)
    assert (st["asked"], st["failed"]) == (0, 1) and frp.rows_of(T) == {} and said(T, "15") is None
    del getattr(v, where)[T]
    assert turn(clock)["asked"] == 1 and said(T, "15") is not None, "it stays on the list"


def test_I5_older_daily_rows_that_come_later_end_the_word_at_once(world):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    turn(clock)
    daily(T, "2026-12-22", "2026-12-29", "2026-12-30")
    assert said(T, "15") == at(TUE, 8, 0), "a week before the first row is near enough"
    daily(T, "2026-12-21")
    assert [said(T, tf) for tf in frp.TFS] == [None] * 5
    assert said(T, "60", "eth") is None


def test_I6_a_reused_symbols_daily_counts_from_its_own_first_day(asked):
    v, clock, _ = asked
    daily("LEDR", "2013-05-02", "2026-11-06", "2026-11-09")
    daily("SONN", "2025-12-02", "2026-11-20", "2026-11-23")
    late = [t for t in REUSED["SONN"][1] if t >= at(WED, 0, 0)]     # (its minutes are gone but for the last day)
    for tf in frp.TFS:
        bs.delete_bars(ticker="SONN", tf=tf)
    fill("SONN", late)
    v.bars["SONN"] = [*REUSED["SONN"][0], *late]
    st = turn(clock)
    assert said("LEDR", "15") == at(NOV6, 9, 45), "the earlier company's daily rows are not its own"
    assert [said("SONN", tf) for tf in frp.TFS] == [None] * 5 and st["reused"] == 1, "its own daily began weeks before"
    assert sum(st["starts"].values()) == 4 and st["renamed"] == {}, "the lines name what `1` states, no more"
    daily("LEDR", "2026-10-12")                               # the earlier one was long gone: this is its own, carried over
    assert [said("LEDR", tf) for tf in frp.TFS] == [None] * 5


def test_I10_a_reused_symbols_company_can_have_changed_its_ticker_too(asked):
    """AVRX, 2026-12-14: a symbol another company held, taken by one that was NXTC until then."""
    v, clock, _ = asked
    v.tickers["LEDR"] = [("2020-01-02", "OLDN"), ("2026-11-06", "LEDR")]
    v.tickers["SONN"] = [("2020-04-02", "SONN"), ("2025-12-03", "NEWN")]      # (the earlier company's own record)
    st = turn(clock)
    assert [said("LEDR", tf) for tf in frp.TFS] == [None] * 5 and st["renamed"] == {tf: 1 for tf in frp.TFS[1:]}
    assert said("SONN", "15") == at(NOV20, 9, 15) and st["reused"] == 1
    assert {what for _tk, what, _x in v.about} == {"tickers"}
    v.tickers["SONN"] = None
    clock.now = datetime(2027, 1, 6, 17, 0, tzinfo=ET)
    assert turn(clock)["too_new"] == 0 and said("SONN", "15") == at(NOV20, 9, 15), "no record, seven weeks old"


def test_I7_the_shipped_list(monkeypatch, tmp_path):
    doc = json.loads(frp.RENAMED.read_text(encoding="utf-8"))
    names = doc["renamed"]
    assert set("ZYN OPHI GLLD CRMN XGPU QUIT TXCP SAEN SUPN CASK FFTT MSGK PTIV FCDH".split()) <= set(names)
    assert set(bars_series_start._stitched()) <= frp._renamed(), "the ones the identity table knows as stitched too"
    assert not {"LEDR", "SONN"} & set(names) and all(names.values()) and len(names) > 800 and doc["events_file"] >= "2026-11-16"
    try:
        frp._renamed.cache_clear()
        (tmp_path / "l.json").write_text('{"renamed": {"YN.A": "OLDN"}}', encoding="utf-8")
        monkeypatch.setattr(frp, "RENAMED", tmp_path / "l.json")
        assert frp.company_key("YN-A") is None and frp.company_key("YN.A") is None and frp.company_key("YNA") == 0
    finally:
        frp._renamed.cache_clear()


def test_I8_a_list_that_cannot_be_read_is_no_word_about_anyone(world, monkeypatch, tmp_path):
    v, clock = world
    fill(T, TRADED)
    v.bars[T] = TRADED
    turn(clock)
    assert said(T, "15") is not None, "NON-VACUITY"
    v.asked.clear()
    try:
        frp._renamed.cache_clear()
        monkeypatch.setattr(frp, "RENAMED", tmp_path / "gone.json")
        assert said(T, "15") is None
        with pytest.raises(OSError):
            turn(clock)
        assert v.asked == []
    finally:
        frp._renamed.cache_clear()


def test_I9_the_tool_lists_every_company_the_lake_can_join_older_bars_for(monkeypatch, tmp_path):
    from tools.history_lake import identity, symbol_since
    book = {"TXCP": [("2026-11-09", "TXCP"), ("2003-09-10", "TCBI"), ("2026-11-09", "TXCP")],
            "CRMN": [("2026-11-12", "CRMN"), ("2025-01-02", "SKBL"), ("2020-01-02", "KAZR")],
            "BACK": [("2004-01-02", "BACK"), ("2010-01-04", "AWAY"), ("2015-01-02", "BACK")],
            "TIED": [("2022-10-13", "TIED"), ("2022-10-13", "UNTD")],
            "TCBI": [("2003-09-10", "TCBI"), ("2026-11-09", "TXCP")],       # (the old ticker's own record: noise)
            T: [("2026-12-29", T)]}
    f = tmp_path / "events.jsonl"
    f.write_text("".join(json.dumps({"ticker": t, "status": "ok", "cik": t.replace("TCBI", "TXCP"), "events": [
        {"date": d, "ticker": x} for d, x in ev]}) + "\n" for t, ev in book.items()), encoding="utf-8")
    monkeypatch.setattr(symbol_since, "OUT", tmp_path / "since.json")
    monkeypatch.setattr(symbol_since, "OUT_RENAMED", tmp_path / "renamed.json")
    assert symbol_since.main(["x", str(f)]) == 0
    got = json.loads((tmp_path / "renamed.json").read_text(encoding="utf-8"))["renamed"]
    assert got == {"BACK": "AWAY", "CRMN": "KAZR SKBL", "TIED": "UNTD", "TXCP": "TCBI"}
    joined = {t for t, p in identity.plan(identity.load_records(f)).items() if p["segments"]}
    assert "TXCP" in joined and joined <= set(got)
    since = json.loads((tmp_path / "since.json").read_text(encoding="utf-8"))["since"]
    assert since["2026-11-09"] == "TXCP" and since["2026-12-29"] == T
    assert b"\r" not in (tmp_path / "renamed.json").read_bytes() + (tmp_path / "since.json").read_bytes()

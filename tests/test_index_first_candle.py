"""The day's first candle of an index chart (`index_bars._first_candle`).

Production, 2026-12-31: the SPX and the NDX chart that stood open showed yesterday's last candle until the answer of 9:32:30. Yahoo had
today's first price long before, but the copy stored a moment before it came counted as fresh for its whole TTL (two to five minutes).
Now a copy that holds nothing of the session that runs is read again:
  F1 in the request, for every intraday timeframe, from memory and from disk, and only while it lacks the session;
  F2 at most once in 15 seconds, whatever came of it, and once for all who ask at the same moment;
  F3 a vendor that hangs, fails or has nothing yet: the stored copy comes back after a second at the most;
  F4 a follower reads the leader's copy again, and never asks the vendor;
  F5 not while the index's live price comes: that one draws the candle;
  F6 SPX keeps its years. Yahoo's sixty days move on with the first candle, and the stored sessions before them are joined anew, which
     happens on no request: this question is none, and what a request has read itself gets the years of the copy before it until then.
"""
import datetime as dt
import threading
import time
from concurrent.futures import Future, ThreadPoolExecutor
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api import index_bars
from api.services import bars_api_roles as roles
from api.services import fmp_client

ET = ZoneInfo("America/New_York")
WED, HALF, FRIDAY_OFF, SATURDAY = (2026, 12, 30), (2026, 12, 24), (2027, 1, 1), (2027, 1, 2)
STEP = {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 3600}
WHOLE_READ, WAIT = index_bars._fetch_full_series, index_bars.REFRESH_WAIT_S


def at(hms, day=WED):
    return dt.datetime(*day, *map(int, hms.split(":")), tzinfo=ET).timestamp()


def row(t, c=100.0):
    return {"t": int(t), "o": c, "h": c + 1, "l": c - 1, "c": c, "v": 0}


def before(tf, day=WED):
    """The last three candles of the session before `day`'s (2026-12-29 for WED: its last one ends at 16:00)."""
    last = at("15:30:00" if tf == "60" else "16:00:00", day) - 86400 - (0 if tf == "60" else STEP[tf])
    return [row(last - 2 * STEP[tf]), row(last - STEP[tf]), row(last)]


@pytest.fixture
def v(monkeypatch, tmp_path):
    from api.services.cache import cache
    clock = SimpleNamespace(now=at("9:30:40"))

    class Clock:
        time = staticmethod(lambda: clock.now)

        def __getattr__(self, name):
            return getattr(time, name)

    monkeypatch.setattr(index_bars, "time", Clock())
    monkeypatch.setattr(index_bars, "REFRESH_WAIT_S", 30.0)      # (a slow machine is no slow vendor; F3 is about the real one)
    monkeypatch.setattr(index_bars, "_DISK_DIR", str(tmp_path))
    for name in ("_opening_asks", "_refresh_failed_at", "_refresh_gave_up_at"):
        monkeypatch.setattr(index_bars, name, {})
    monkeypatch.delenv("INDEX_LIVE_PRICE_ENABLED", raising=False)
    kicked = []
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", lambda s, tf: kicked.append((s, tf)))
    w = SimpleNamespace(clock=clock, asked=[], kicked=kicked, has=at("9:30:30"), opens=at("9:30:00"), does=None, requests=[])

    def yahoo(sym, tf, info=None):
        w.asked.append((sym, tf, clock.now))
        w.requests.append(not index_bars._vendor_repair_allowed())
        if w.does:
            w.does()
        return before(tf) + ([row(w.opens, 200.0)] if clock.now >= w.has else [])

    monkeypatch.setattr(index_bars, "_fetch_full_series", yahoo)

    def put(saved, tf="5", sym="SPX", rows=None, where="memory"):
        entry = {"saved_at": saved, "series": rows or before(tf), "proxy": False}
        cache.invalidate(f"idxbars_{sym}_{tf}")
        if where == "memory":
            cache.set(f"idxbars_{sym}_{tf}", entry, ttl=3600)
        else:
            index_bars._save_disk(sym, tf, entry["series"], False, saved_at=saved)

    w.put = put
    w.get = lambda tf="5", sym="SPX": index_bars.fetch_index_bars(sym, tf, bars=50)
    w.today = lambda tf="5", sym="SPX": w.get(tf, sym)["bars"][-1]["t"] >= w.opens
    keys = [f"idxbars_{s}_{tf}" for s in ("SPX", "NDX", "RUT", "VIX") for tf in (*STEP, "D")]
    for k in keys:
        cache.invalidate(k)
    yield w
    for _when, ask in index_bars._opening_asks.values():       # nothing may still run when the store is the real one again
        if not ask.done() and not isinstance(ask, Told):
            ask.exception(timeout=20)
    for k in keys:
        cache.invalidate(k)


class Told(Future):
    """An ask that is answered when the test says so; it notes how long each request would have waited for it."""
    def __init__(self):
        super().__init__()
        self.waits = []

    def result(self, timeout=None):
        self.waits.append(timeout)
        return super().result(timeout=0)


# -- F1: what is asked, and when ---------------------------------------------------------------------------------------

@pytest.mark.parametrize("where", ["memory", "disk"])
@pytest.mark.parametrize("tf", list(STEP))
def test_F1_the_answer_holds_todays_first_candle_as_soon_as_the_vendor_has_it(v, tf, where):
    v.put(at("9:30:07"), tf, where=where)                  # stored seven seconds after the open: nothing of today in it
    got = v.get(tf)                                        # 9:30:40, well inside its TTL
    assert got["bars"][-1]["t"] == at("9:30:00"), "the chart still ends with yesterday although the vendor has today"
    assert got["bars"][-1]["c"] == 200.0 and got["refresh_state"] == "fresh" and got["refreshed_at"] == at("9:30:40")
    assert [a[:2] for a in v.asked] == [("SPX", tf)]
    v.clock.now = at("9:30:58")
    assert v.today(tf) and len(v.asked) == 1               # it holds the session now: as ever


def test_F1_the_question_is_no_requests(v):
    """`_merge_deep` builds the years before Yahoo's first day on no request: marked as one, the answer would hold sixty days of SPX."""
    v.put(at("9:30:07"))
    assert v.today() and v.requests == [False]


@pytest.mark.parametrize("where", ["memory", "disk"])
@pytest.mark.parametrize("gives", [True, False])
def test_F1_a_copy_over_an_hour_old_is_read_in_the_request_as_ever(v, monkeypatch, where, gives):
    """It waits for the vendor once, not first a second for this question and then for its own."""
    if not gives:
        monkeypatch.setattr(index_bars, "_fetch_full_series", lambda sym, tf, info=None: v.asked.append((sym, tf)) or [])
    v.put(at("9:30:30") - 3600, where=where)
    v.clock.now = at("9:31:00")
    assert v.today() is gives and len(v.asked) == 1 and index_bars._opening_asks == {}
    assert v.kicked == ([] if gives else [("SPX", "5")])   # (a read that left nothing to do is followed by none)
    v.put(at("9:31:00") - 3600, where=where)               # an hour old to the second: not yet
    assert v.today() is gives and len(v.asked) == 2 and list(index_bars._opening_asks) == ["SPX_5"]


def test_F1_a_copy_past_its_ttl_waits_for_it_too(v):
    v.put(at("9:25:30"))
    v.clock.now = at("9:31:00")
    assert v.today() and len(v.asked) == 1 and v.kicked == []


def test_F1_a_copy_past_its_ttl_for_which_the_vendor_has_nothing_is_refreshed_behind_the_answer_as_before(v, monkeypatch):
    monkeypatch.setattr(index_bars, "_fetch_full_series", lambda sym, tf, info=None: v.asked.append((sym, tf)) or [])
    v.put(at("9:25:30"))
    v.clock.now = at("9:31:00")
    got = v.get()
    assert [b["t"] for b in got["bars"]] == [b["t"] for b in before("5")] and got["refresh_state"] == "failed"
    assert v.asked == [("SPX", "5")] and v.kicked == [("SPX", "5")]


@pytest.mark.parametrize("now, saved, why", [
    ("9:29:59", "9:26:00", "the session has not begun"),
    ("9:30:20", "9:30:07", "13 seconds old"),
    ("9:33:00", "9:32:00", "stored when the vendor surely had it: it has nothing"),
    ("16:00:00", "9:31:59", "the session is over"),
])
def test_F1_not_asked(v, now, saved, why):
    v.clock.now = at(now)
    assert not index_bars._lacks_the_open("SPX", "5", before("5"), at(saved), v.clock.now), why
    if now != "16:00:00":
        v.put(at(saved))
        v.get()
        assert v.asked == [], why


@pytest.mark.parametrize("now, saved", [("9:30:22", "9:30:07"), ("9:30:00", "9:29:45"), ("9:33:00", "9:31:59"), ("15:59:59", "9:31:59")])
def test_F1_asked(v, now, saved):
    assert index_bars._lacks_the_open("SPX", "5", before("5"), at(saved), at(now))
    assert not index_bars._lacks_the_open("SPX", "5", before("5") + [row(at("9:30:00"))], at(saved), at(now))   # the session is in it
    assert not index_bars._lacks_the_open("SPX", "D", before("5"), at(saved), at(now))
    assert not index_bars._lacks_the_open("SPX", "5", [], at(saved), at(now))
    assert not index_bars._lacks_the_open("SPX", "5", before("5"), None, at(now))
    assert not index_bars._lacks_the_open("SPX", "5", before("5"), at(now) - 14, at(now))
    assert index_bars._lacks_the_open("SPX", "5", before("5"), at(now) - 14, at(now), 0) is (at(now) - 14 < at("9:32:00"))


@pytest.mark.parametrize("sym", ["RUT", "VIX"])
def test_F1_those_the_vendor_sends_a_quarter_of_an_hour_late(v, sym):
    lacks = lambda saved, now: index_bars._lacks_the_open(sym, "5", before("5"), at(saved), at(now))
    assert not lacks("9:30:07", "9:44:59")                 # it cannot be there yet
    assert lacks("9:44:07", "9:45:00") and lacks("9:46:39", "9:47:00")
    assert not lacks("9:46:40", "9:47:00")
    v.has = at("9:45:20")
    v.put(at("9:44:07"), sym=sym)
    v.clock.now = at("9:45:25")
    assert v.today(sym=sym) and len(v.asked) == 1


def test_F1_days_without_a_session_and_a_half_day(v):
    lacks = lambda day, now="9:30:40": index_bars._lacks_the_open("SPX", "5", before("5", day), at("9:30:07", day), at(now, day))
    assert not lacks(FRIDAY_OFF) and not lacks(SATURDAY)
    assert lacks(HALF) and lacks(HALF, "12:59:59") and not lacks(HALF, "13:00:00")


# -- F2: how often --------------------------------------------------------------------------------------------------------

def test_F2_once_in_fifteen_seconds_until_the_vendor_has_it(v):
    v.has = at("9:31:06")                                  # as late as it was ever seen
    v.put(at("9:29:50"))
    seen = {}
    for s in range(0, 120, 3):                             # one of many charts asks every three seconds
        v.clock.now = at("9:30:00") + s
        seen[s] = v.today()
    times = [a[2] - at("9:30:00") for a in v.asked]
    assert times == [6, 21, 36, 51, 66], times
    assert [s for s in seen if not seen[s]] == list(range(0, 66, 3))


@pytest.mark.parametrize("fails", ["empty", "raises"])
def test_F2_a_vendor_that_fails_is_asked_no_more_often_and_the_stored_chart_comes_back(v, monkeypatch, fails):
    def nothing(sym, tf, info=None):
        v.asked.append((sym, tf, v.clock.now))
        if fails == "raises":
            raise RuntimeError("no")
        return []

    monkeypatch.setattr(index_bars, "_fetch_full_series", nothing)
    v.put(at("9:29:50"))
    for s in range(6, 60, 3):
        v.clock.now = at("9:30:00") + s
        got = v.get()
        assert [b["t"] for b in got["bars"]] == [b["t"] for b in before("5")]
        assert got["refresh_state"] == "failed"
    assert [a[2] - at("9:30:00") for a in v.asked] == [6, 21, 36, 51]


def test_F2_fifty_charts_at_once_are_one_question(v):
    gate = threading.Barrier(50)
    v.does = lambda: time.sleep(0.3)
    v.put(at("9:30:07"))

    def chart(_):
        gate.wait(20)
        return v.today()

    with ThreadPoolExecutor(50) as many:
        answers = list(many.map(chart, range(50)))
    assert len(v.asked) == 1, f"{len(v.asked)} questions for one candle"
    assert answers == [True] * 50


def test_F2_a_refresh_under_way_is_the_question(v):
    v.put(at("9:30:07"))
    with index_bars._bg_lock:
        index_bars._claim_locked("SPX_5")                  # the one behind somebody's answer

    def theirs():
        time.sleep(0.3)
        index_bars._refresh("SPX", "5")
        index_bars._release("SPX_5")

    other = threading.Thread(target=theirs)
    other.start()
    assert v.today()
    other.join(10)
    assert len(v.asked) == 1                               # (counted when both are over: two reads at once cost the vendor two)


def test_F2_every_index_and_timeframe_has_its_own_question(v):
    for sym, tf in (("SPX", "5"), ("SPX", "15"), ("NDX", "5")):
        v.put(at("9:30:07"), tf, sym)
        assert v.today(tf, sym)
    assert [a[:2] for a in v.asked] == [("SPX", "5"), ("SPX", "15"), ("NDX", "5")]


# -- F3: a vendor that hangs --------------------------------------------------------------------------------------------------

def test_F3_nobody_waits_longer_than_a_second_and_later_ones_not_at_all(v, monkeypatch):
    asks = []
    monkeypatch.setattr(index_bars, "REFRESH_WAIT_S", WAIT)

    def submit(*_job):
        asks.append(Told())
        return asks[-1]

    monkeypatch.setattr(index_bars, "_opening_pool", SimpleNamespace(submit=submit))
    v.put(at("9:30:07"))
    got = v.get()                                          # 9:30:40: the ask begins, and hangs
    assert got["bars"][-1]["t"] < v.opens and got["refreshed_at"] == at("9:30:07")
    assert index_bars.REFRESH_WAIT_S == 1.0 and asks[0].waits == [1.0]
    v.clock.now = at("9:30:40") + 0.75
    v.get()
    assert asks[0].waits == [1.0, 0.25]                    # a second after the ask BEGAN
    for hms in ("9:30:42", "9:31:10", "9:33:00"):
        v.clock.now = at(hms)
        assert not v.today()
    assert asks[0].waits[2:] == [0.0, 0.0, 0.0] and len(asks) == 1      # while it runs: no wait, and no second one
    asks[0].set_result(False)                              # it gave up: the next request asks again
    v.get()
    assert len(asks) == 2 and asks[1].waits == [1.0]


def test_F3_the_real_wait_ends_while_the_vendor_still_hangs(v, monkeypatch):
    monkeypatch.setattr(index_bars, "REFRESH_WAIT_S", WAIT)
    go_on = threading.Event()
    v.does = lambda: go_on.wait(30)
    v.put(at("9:30:07"))
    try:
        began = time.monotonic()
        got = v.get()
        took = time.monotonic() - began
        assert got["bars"][-1]["t"] < v.opens and 0.5 < took < 8, took
    finally:
        go_on.set()
    index_bars._opening_asks["SPX_5"][1].result(20)        # the answer came late: it is stored, and the next chart has it
    assert v.today() and len(v.asked) == 1


# -- F4: several processes ------------------------------------------------------------------------------------------------------

def test_F4_two_who_store_the_same_copy_at_once_do_not_write_into_one_file(v, monkeypatch, tmp_path):
    """The warm loop stores without asking whether a chart's read of the same copy is under way."""
    both, real, names = threading.Barrier(2), index_bars.os.replace, []

    def replace(tmp, path):
        names.append(tmp)
        both.wait(20)                                      # both have written, neither has put its file in place
        real(tmp, path)

    monkeypatch.setattr(index_bars.os, "replace", replace)
    with ThreadPoolExecutor(2) as two:
        list(two.map(lambda n: index_bars._save_disk("SPX", "5", before("5") * n, False, saved_at=float(n)), (1, 300)))
    assert len(set(names)) == 2 and len(index_bars._load_disk("SPX", "5")["series"]) in (3, 900)
    monkeypatch.setattr(index_bars.os, "replace", lambda tmp, path: 1 / 0)
    index_bars._save_disk("SPX", "5", before("5"), False)
    assert [p.name for p in tmp_path.iterdir()] == ["SPX_5.json"], "no temp file stays behind"


def test_F4_a_follower_reads_the_leaders_copy_again_and_never_asks_itself(v, monkeypatch):
    monkeypatch.setattr(roles, "_role", "follower")
    v.put(at("9:30:07"), where="disk")
    with pytest.raises(roles.LeaderOnly):                  # the leader's has nothing of today either: the leader answers
        v.get()
    assert v.asked == [] and index_bars._opening_asks == {}
    index_bars._save_disk("SPX", "5", before("5") + [row(v.opens, 200.0)], False, saved_at=at("9:30:35"))
    got = v.get()                                          # its own memory copy is the old one
    assert got["bars"][-1]["t"] == v.opens and got["refreshed_at"] == at("9:30:35") and v.asked == []


# -- F5: with the live price -------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("carries, asked", [(True, 0), (False, 1)])
def test_F5_not_while_the_live_price_draws_it(v, monkeypatch, carries, asked):
    """(What it can carry: `tests/test_index_live.py`, L19.)"""
    seen = []
    monkeypatch.setattr(index_bars, "_live_to_now",
                        lambda sym, tf, entry, now: seen.append((sym, tf, entry["saved_at"], entry["proxy"], now)) or carries)
    v.put(at("9:30:07"))
    v.get()
    assert len(v.asked) == asked and seen[0] == ("SPX", "5", at("9:30:07"), False, at("9:30:40"))


def test_F5_an_etf_in_the_indexs_place_gets_no_live_price_so_it_is_asked_for(v, monkeypatch):
    """The prices come, but `fetch_index_bars` lays none on a copy that is an ETF's: without the question it would end with yesterday."""
    monkeypatch.setenv("INDEX_LIVE_PRICE_ENABLED", "1")
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", lambda *a: None)
    opens = at("9:30:00")
    from api.services import index_live
    monkeypatch.setattr(index_live, "time", index_bars.time)
    monkeypatch.setattr(index_live, "_proven", {"^GSPC"})
    monkeypatch.setattr(index_live, "_minutes", {})
    monkeypatch.setattr(index_live, "_waiting", {})
    monkeypatch.setattr(index_live, "_seen", {})
    for s in range(0, 41, 2):
        index_live.record("^GSPC", 200.0, int(opens) + s, int(opens) + s)
    for proxy, asked in ((False, 0), (True, 1)):
        index_bars._opening_asks.clear()
        v.asked.clear()
        v.put(at("9:30:07"))
        from api.services.cache import cache
        cache.set("idxbars_SPX_5", dict(cache.get("idxbars_SPX_5"), proxy=proxy), ttl=3600)
        assert v.today() and len(v.asked) == asked, proxy


# -- F6: SPX's years ------------------------------------------------------------------------------------------------------------------

@pytest.fixture
def years(v, monkeypatch):
    """Twelve sessions, all stored but the one that runs. Yahoo has the newest three that have a price, and the same prices."""
    from api.services.cache import cache
    days = [dt.date(2026, 12, n) for n in (14, 15, 16, 17, 18, 21, 22, 23, 24, 28, 29, 30)]
    first = {d: index_bars._expected("5", d)[0] for d in days}

    def candle(t, step, upto):
        fives = range(t, min(t + step, upto), 300)
        c = [5000.0 + (x // 300) % 97 for x in fives]
        return {"t": t, "o": c[0] - 1, "h": max(c) + 2, "l": min(c) - 2, "c": c[-1], "v": 0}

    def yahoo(sym, interval, period, divisor):
        v.asked.append((sym, interval))
        tf = {"5m": "5", "15m": "15", "30m": "30", "60m": "60"}[interval]
        has = [d for d in days if first[d] < v.clock.now and (d < days[-1] or v.clock.now >= v.has)][-3:]
        return [candle(t, STEP[tf], int(index_bars._session_close_ts(t)))       # (the day's last hour is a short one)
                for d in has for t in index_bars._expected(tf, d) if t < v.clock.now]

    monkeypatch.setattr(index_bars, "_fetch_full_series", WHOLE_READ)
    monkeypatch.setattr(index_bars, "_fetch_yf", yahoo)
    monkeypatch.setattr(index_bars, "_proxy_ratio", lambda *a: None)       # (no ETF steps in for it: that would ask the real vendor)
    monkeypatch.setattr(index_bars, "_deep_prefix", {})
    monkeypatch.setattr(index_bars, "_deep_seam_logged", {})
    monkeypatch.setattr(fmp_client, "get_index_intraday", lambda *a, **k: SimpleNamespace(value=[]))
    monkeypatch.delenv("INDEX_INTRADAY_DEEP_ENABLED", raising=False)
    index_bars._save_deep(index_bars._deep_path("^GSPC"), {"changed_at": 1, "days": {
        d.isoformat(): {"state": "complete", "asked_at": 1.0, "tries": 1,
                        "bars": [candle(t, 300, t + 300) for t in index_bars._expected("5", d)]} for d in days[:-1]}})
    v.sessions = lambda tf: [d for d in days if any(index_bars._et_date(b["t"]) == d for b in index_bars.fetch_index_bars("SPX", tf, 50000)["bars"])]
    v.all = days
    v.forget = lambda: [cache.invalidate(f"idxbars_SPX_{tf}") for tf in STEP]
    return v


@pytest.mark.parametrize("tf", ["5", "15", "30", "60"])
def test_F6_the_question_leaves_spx_its_years(years, tf):
    v = years
    for hms in ("9:25:00", "9:30:07"):
        v.clock.now = at(hms)
        index_bars._refresh("SPX", tf)                     # the warm loop, a moment before Yahoo has the session
    assert v.sessions(tf) == v.all[:-1]
    v.clock.now = at("9:30:40")
    assert v.sessions(tf) == v.all, "today is in it and the years are gone"
    assert index_bars._load_disk("SPX", tf)["repair"]["deep"]["sessions"] == 9 and v.kicked == []


def _opened(v, tf, sym="SPX", on=dt.date(2026, 12, 29)):
    """The last one to open it did so on `on`, before the open; and now it is 9:33 of the running day."""
    v.clock.now = at("9:25:00") - 86400 * (dt.date(2026, 12, 30) - on).days
    index_bars._refresh(sym, tf)
    v.clock.now = at("9:33:00")


@pytest.mark.parametrize("restarted", [False, True])
@pytest.mark.parametrize("tf", ["5", "15", "30", "60"])
def test_F6_a_mornings_first_read_in_a_request_keeps_the_years_the_copy_had(years, tf, restarted):
    """The store is parsed off the request (`_merge_deep`), when Yahoo begins a day later as in a process that has built nothing yet."""
    v = years
    _opened(v, tf)
    if restarted:
        index_bars._deep_prefix.clear()
        v.forget()
    a = index_bars.fetch_index_bars("SPX", tf, 50000)
    assert v.sessions(tf) == v.all and a["deep"]["joined"] and a["history_rev"] == 1 and v.kicked == [("SPX", tf)]
    index_bars._refresh("SPX", tf)                         # what was kicked
    b = index_bars.fetch_index_bars("SPX", tf, 50000)
    assert b["bars"] == a["bars"] and b["history_rev"] == 1 and index_bars._load_disk("SPX", tf)["repair"]["deep"]["sessions"] == 9
    assert v.kicked == [("SPX", tf)], "one refresh behind it, not one behind every answer"


def test_F6_also_when_the_copy_runs_out_while_yahoo_answers(years, monkeypatch):
    v, yahoo = years, index_bars._fetch_yf
    _opened(v, "60")
    monkeypatch.setattr(index_bars, "_fetch_yf", lambda *a: (yahoo(*a), v.forget())[0])
    assert v.sessions("60") == v.all


def test_F6_a_follower_reads_them_while_the_leader_still_joins(years, monkeypatch):
    v = years
    _opened(v, "60")
    index_bars.fetch_index_bars("SPX", "60", 50000)
    v.forget()
    monkeypatch.setattr(roles, "_role", "follower")
    v.clock.now = at("9:33:02")
    assert v.sessions("60") == v.all


@pytest.mark.parametrize("on", [dt.date(2026, 12, 22), None])
def test_F6_a_copy_that_ends_before_yahoos_days_begin_leaves_no_hole(years, on):
    """(Or none at all.) The sixty days alone, and the years with the refresh behind them."""
    v = years
    if on:
        _opened(v, "60", on=on)
    v.clock.now = at("9:33:00")
    a = index_bars.fetch_index_bars("SPX", "60", 50000)
    assert v.sessions("60") == v.all[-3:] and a["deep"]["joined"] is False and v.kicked == [("SPX", "60")]
    index_bars._refresh("SPX", "60")
    assert v.sessions("60") == v.all and v.kicked == [("SPX", "60")]


def test_F6_an_index_whose_years_do_not_join_gets_none_and_one_refresh_a_morning(years):
    v = years
    store = index_bars._load_deep(index_bars._deep_path("^GSPC"))
    for day in store["days"].values():
        for b in day["bars"]:
            b.update({k: b[k] + 50.0 for k in "ohlc"})
    index_bars._save_deep(index_bars._deep_path("^NDX"), store)
    _opened(v, "60", "NDX")
    for hms in ("9:33:00", "10:30:05", "11:30:05"):        # (an hour has ended: read in the request again)
        v.clock.now = at(hms)
        a = index_bars.fetch_index_bars("NDX", "60", 50000)
        assert {index_bars._et_date(b["t"]) for b in a["bars"]} == set(v.all[-3:]) and a["deep"]["joined"] is False
        assert v.kicked == [("NDX", "60")]
        index_bars._refresh("NDX", "60")                   # what was kicked (and then the warm loop)


def test_F6_when_the_refresh_behind_it_fails_the_years_stay(years, monkeypatch):
    v, yahoo = years, index_bars._fetch_yf
    _opened(v, "60")
    assert v.sessions("60") == v.all
    monkeypatch.setattr(index_bars, "_fetch_yf", lambda *a: [])
    index_bars._refresh("SPX", "60")
    v.clock.now = at("9:37:00")
    assert v.sessions("60") == v.all and v.kicked == [("SPX", "60")], "inside its time nobody asks again"
    monkeypatch.setattr(index_bars, "_fetch_yf", yahoo)
    v.clock.now = at("10:30:05")
    assert v.sessions("60") == v.all and v.kicked == [("SPX", "60")] * 2

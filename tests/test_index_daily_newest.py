"""An index's daily, weekly and monthly charts never stand on an old read (2026-12-10: SPX's daily showed 7108.02 at 22:10Z
for a close of 7046.57: read at 11:56 ET and kept six hours, while the 5m bars that correct it had become SPY's)."""
import json

import pytest

from api import index_bars
from api.services import bars_api_roles
from api.services.cache import cache
from tests.test_index_developing_bar import (  # noqa: F401 -- the fixture
    DAILY, IN_SESSION, TODAY, TODAY_5M, TODAY_KEY, YESTERDAY_5M, _Clock, _et, _fives, env)

SNAP = {"t": TODAY_KEY, "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 7}      # today's row, from an unfinished session
NOON = _et(f"{TODAY}T11:56:00")


def at(hhmm, day=TODAY):
    return _et(f"{day}T{hhmm}:00")


# ---- a copy read before the session settled ------------------------------------------------------------------------

@pytest.mark.parametrize("tf", ["D", "W", "M"])
@pytest.mark.parametrize("saved, now, old", [
    (at("11:56"), at("16:29"), False), (at("11:56"), at("16:30"), True), (at("16:29"), at("16:30"), True),
    (at("16:30"), at("17:59"), False), (at("16:30"), at("18:00"), True), (at("17:59"), at("18:00"), True),   # again
    (at("18:00"), at("18:59"), False), (at("21:59"), at("22:00"), True),                                     # and again
    (at("22:00"), at("23:59"), False), (at("22:00"), at("16:29", "2026-11-18"), False),
    (at("22:00"), at("16:30", "2026-11-18"), True), (at("11:56", "2026-11-20"), at("12:00", "2026-11-21"), True),
    (at("22:00", "2026-11-20"), at("09:00", "2026-11-23"), False),                          # over a weekend
    (at("18:00", "2026-11-27"), at("19:00", "2026-11-27"), True), (at("19:00", "2026-11-27"), at("23:00", "2026-11-27"), False),
    (at("13:29", "2026-11-27"), at("13:30", "2026-11-27"), True), (None, at("10:00"), True)])  # a half day; unknown
def test_a_snapshot_of_an_unfinished_session_is_old_once_it_settles(tf, saved, now, old):
    assert index_bars._settled_since_saved(tf, saved, now) is old


@pytest.mark.parametrize("hour", [19, 20, 21])
def test_the_daily_is_read_again_each_hour_of_the_evening_and_the_others_are_not(hour):
    saved, now = at(f"{hour - 1}:01"), at(f"{hour}:00")
    assert [index_bars._settled_since_saved(tf, saved, now) for tf in "DWM"] == [True, False, False]
    assert not index_bars._settled_since_saved("D", now, at(f"{hour}:59"))


def test_an_intraday_copy_is_not_judged_by_it():
    assert index_bars._settled_since_saved("5", at("11:56"), at("18:00")) is False


def test_no_calendar_no_verdict(monkeypatch):
    monkeypatch.setattr("api.services.session_calendar.close_time", lambda d: 1 / 0)
    assert index_bars._settled_since_saved("D", at("11:56"), at("18:00")) is False


@pytest.mark.parametrize("where", ["memory", "disk"])
def test_it_is_answered_as_stale_and_read_again(env, monkeypatch, where):
    for now, fresh in ((at("16:29"), True), (at("16:31"), False)):
        env.pin(now)
        env.kicked.clear()
        cache.set("idxbars_SPX_D", None, ttl=1)
        entry = {"saved_at": NOON, "series": DAILY + [SNAP], "proxy": False}
        if where == "memory":
            env.seed("SPX", "D", entry["series"], saved_at=NOON)
        else:
            monkeypatch.setattr(index_bars, "_load_disk", lambda sym, tf: entry)
        got = index_bars.fetch_index_bars("SPX", "D")
        assert got["refresh_state"] == ("fresh" if fresh else "stale")
        assert env.kicked == ([] if fresh else [("SPX", "D")])
    cache.set("idxbars_SPX_D", None, ttl=1)


def test_the_warm_loop_reads_it_once_for_each(env, monkeypatch):
    read = []

    def refresh(sym, tf):
        read.append((sym, tf))
        env.seed(sym, tf, DAILY, saved_at=index_bars.time.time())
        return DAILY
    monkeypatch.setattr(index_bars, "_refresh", refresh)
    monkeypatch.setattr(index_bars, "_WARM_PACE_S", 0)
    for sym in index_bars.INDEX_TICKERS:
        env.seed(sym, "D", DAILY + [SNAP], saved_at=NOON)
    for now, n in ((at("16:29"), 0), (at("16:33"), 7), (at("16:38"), 7), (at("17:59"), 7), (at("18:02"), 14), (at("18:30"), 14),
                   (at("19:03"), 21), (at("20:04"), 28), (at("21:05"), 35), (at("22:06"), 42), (at("23:30"), 42)):
        env.pin(now)
        index_bars.warm_indices(("D",))
        assert len(read) == n, now


def test_a_follower_reads_the_leaders_copy_again(env, monkeypatch):
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    mem = {"saved_at": NOON, "series": DAILY}
    assert index_bars._follower_fresh_or_none(mem, "W", 86400, at("16:29")) is mem
    assert index_bars._follower_fresh_or_none(mem, "W", 86400, at("16:31")) is None


# ---- the newer of the two wins ------------------------------------------------------------------------------------

def five(env, through, saved, sym="SPX", **kw):
    rows = YESTERDAY_5M + _fives(TODAY, "09:30", through)
    env.seed(sym, "5", rows, saved_at=saved, **kw)
    return rows[-1]["c"]


def last(env, *rows):
    return env.serve("SPX", DAILY + list(rows))["bars"][-1]


def test_five_minute_bars_an_hour_old_are_newer_than_a_row_from_the_morning(env):
    env.pin(IN_SESSION)                                                  # 13:04
    c = five(env, "12:00", at("12:04"))
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=NOON)
    assert last(env, SNAP)["c"] == c


def test_after_the_close_too(env):
    env.pin(at("16:20"))
    c = five(env, "14:00", at("14:04"))
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=NOON)
    assert last(env, SNAP)["c"] == c


#: Today's row as a vendor could have it: as wide as our own bars, or wider.
WIDE = {**SNAP, "h": 9000.0, "l": 7000.0}


@pytest.mark.parametrize("stopped, read, stands", [("12:00", "12:03", False), ("12:00", "12:18", False), ("12:00", "12:20", True),
                                                   ("12:00", "13:00", True), ("12:45", "13:03", False)])
def test_a_row_read_well_after_bars_that_stopped_stands(env, stopped, read, stands):
    """They reach four minutes on, when they were read; the vendor's own row may be some minutes behind its reading."""
    env.pin(IN_SESSION)
    c = five(env, stopped, at(stopped) + 240)
    env.seed("SPX", "D", DAILY + [WIDE], saved_at=at(read))
    assert (last(env, WIDE) == WIDE) is stands and (last(env, WIDE)["c"] == c) is not stands


H, L = max(b["h"] for b in TODAY_5M), min(b["l"] for b in TODAY_5M)


CH, CL = max(b["c"] for b in TODAY_5M), min(b["c"] for b in TODAY_5M)


@pytest.mark.parametrize("px, stands", [
    (dict(h=CH, l=CL), True), (dict(h=CH * 0.9999, l=CL * 1.0001), True), (dict(h=CH * 0.9997, l=CL), False),
    (dict(h=CH, l=CL * 1.0003), False), (dict(h=CH + 9, l=CL - 9), True), (dict(h=None, l=None), True)])
def test_a_row_read_in_session_that_our_own_bars_closed_past_never_stands(env, px, stands):
    """It was made before them, whenever it was asked for. By their closes: a bad print is a wick."""
    assert H > CH + 2 and L < CL - 2, "our wicks reach past every one of these"
    env.pin(at("14:00"))
    five(env, "13:00", at("13:04"))
    row = {**WIDE, **px}
    env.seed("SPX", "D", DAILY + [row], saved_at=at("13:59"))
    assert (last(env, row) == row) is stands


@pytest.mark.parametrize("off, stands", [(0.02, True), (0.03, False)])
def test_two_hundredths_of_a_point_are_allowed(env, off, stands):
    """VIX at 17: 0.02% of it is less than its quote."""
    env.pin(at("14:00"))
    env.seed("SPX", "5", [{"t": at("09:30") + i * 300, "o": 17.0, "h": 17.0, "l": 17.0, "c": 17.0, "v": 0} for i in range(43)],
             saved_at=at("13:04"))
    for px in (dict(h=17.0 - off, l=10.0), dict(h=20.0, l=17.0 + off)):
        row = {**WIDE, **px}
        env.seed("SPX", "D", DAILY + [row], saved_at=at("13:59"))
        assert (last(env, row) == row) is stands


@pytest.mark.parametrize("read, stands", [("16:29", False), ("16:30", True), ("18:05", True)])
def test_a_settled_row_always_stands(env, read, stands):
    """However narrow: one bad print of ours must not beat the official daily all evening, and VIX goes on to 16:15."""
    env.pin(at("19:00"))
    five(env, "15:55", at("16:40"))
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=at(read))
    assert (last(env, SNAP) == SNAP) is stands


def test_old_bars_are_never_todays_row_where_there_was_none(env):
    env.pin(IN_SESSION)
    five(env, "12:00", at("12:04"))
    env.seed("SPX", "D", DAILY, saved_at=NOON)
    assert env.serve("SPX")["bars"] == DAILY


# ---- the ETF's bars in the place of the index's own ---------------------------------------------------------------

@pytest.fixture
def disk(tmp_path, monkeypatch):
    monkeypatch.setattr(index_bars, "_DISK_DIR", str(tmp_path))
    monkeypatch.setattr(bars_api_roles, "leader_only", lambda *_a: None)
    cache.set("idxbars_SPX_5", None, ttl=1)
    yield tmp_path
    cache.set("idxbars_SPX_5", None, ttl=1)


OWN = YESTERDAY_5M + TODAY_5M


def refresh(monkeypatch, now, rows, proxy):
    def fetch(sym, tf, info=None):
        info["proxy"] = proxy
        return rows
    monkeypatch.setattr(index_bars, "time", _Clock(now))
    monkeypatch.setattr(index_bars, "_fetch_full_series", fetch)
    index_bars._refresh("SPX", "5")


def kept(disk):
    p = disk / "SPX_5_own.json"
    return json.loads(p.read_text()) if p.exists() else None


def test_its_own_bars_are_kept_as_they_were_read(disk, monkeypatch):
    old = [{**YESTERDAY_5M[0], "t": IN_SESSION - 40 * 3600}]
    refresh(monkeypatch, IN_SESSION, old + OWN, False)
    assert kept(disk) is None
    etf = [{**b, "c": b["c"] + 9} for b in OWN]
    refresh(monkeypatch, IN_SESSION + 300, etf, True)
    assert kept(disk) == {"saved_at": IN_SESSION, "series": OWN, "proxy": False}
    refresh(monkeypatch, IN_SESSION + 600, etf, True)
    assert kept(disk)["saved_at"] == IN_SESSION, "the ETF's never take their place"
    assert index_bars._load_disk("SPX", "5")["series"] == etf, "the 5m chart is as it was"
    cache.set("idxbars_SPX_5", None, ttl=1)
    refresh(monkeypatch, IN_SESSION + 900, OWN[:-1], False)
    refresh(monkeypatch, IN_SESSION + 1200, etf, True)
    assert kept(disk) == {"saved_at": IN_SESSION + 900, "series": OWN[:-1], "proxy": False}


def test_no_other_timeframe_keeps_any(disk, monkeypatch):
    for proxy in (False, True):
        monkeypatch.setattr(index_bars, "_fetch_full_series", lambda s, tf, info=None: (info.update(proxy=proxy), OWN)[1])
        index_bars._refresh("SPX", "60")
    assert sorted(p.name for p in disk.iterdir()) == ["SPX_60.json"]
    cache.set("idxbars_SPX_60", None, ttl=1)


def test_today_is_built_from_them(env, monkeypatch):
    env.pin(IN_SESSION)
    five(env, "13:00", IN_SESSION - 60, proxy=True)
    own = {"saved_at": IN_SESSION - 400, "series": OWN, "proxy": False}
    monkeypatch.setattr(index_bars, "_load_disk", lambda sym, tf: own if (sym, tf) == ("SPX", "5_own") else None)
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=NOON)
    assert last(env, SNAP)["c"] == TODAY_5M[-1]["c"] and last(env)["c"] == TODAY_5M[-1]["c"]
    own["proxy"] = None
    assert last(env, SNAP) == SNAP, "not known to be its own"
    own.update(proxy=False, series=YESTERDAY_5M)
    assert last(env, SNAP) == SNAP, "none of today"


def test_its_own_served_bars_are_not_looked_for_on_disk(env, monkeypatch):
    env.pin(IN_SESSION)
    five(env, "13:00", IN_SESSION - 60)
    monkeypatch.setattr(index_bars, "_load_disk", lambda sym, tf: pytest.fail(tf) if tf == "5_own" else None)
    assert last(env)["c"] == TODAY_5M[-1]["c"]


# ---- no bar can be built --------------------------------------------------------------------------------------------

@pytest.mark.parametrize("now, read, again", [
    (at("13:04"), at("12:49"), True), (at("13:04"), at("12:50"), False), (at("09:30"), at("08:00"), True),
    (at("09:29"), at("08:00"), False), (at("16:29"), at("16:00"), True),
    (at("12:00", "2026-11-21"), at("08:00", "2026-11-21"), False)])                          # a Saturday
@pytest.mark.parametrize("today", [True, False])
def test_the_vendors_daily_is_read_again(env, now, read, again, today):
    env.pin(now)
    five(env, "13:00", now - 60, proxy=True)
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=read)
    env.serve("SPX", DAILY + [SNAP] if today else DAILY)
    assert (("SPX", "D") in env.kicked) is again


def test_and_while_one_can_only_be_built_from_bars_that_stopped(env):
    env.pin(IN_SESSION)
    c = five(env, "12:00", at("12:04"))
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=NOON)
    assert last(env, SNAP)["c"] == c and ("SPX", "D") in env.kicked


def test_after_one_that_failed_it_waits_five_minutes(monkeypatch):
    ran = []
    monkeypatch.setattr(index_bars, "time", _Clock(IN_SESSION))
    monkeypatch.setattr(index_bars, "_bg_inflight", set())
    monkeypatch.setattr(index_bars, "_claim_locked", lambda key: None)
    monkeypatch.setattr(index_bars, "_bg_pool", type("P", (), {"submit": staticmethod(lambda job: ran.append(1))}))
    for ago, tf, n in ((299, "D", 0), (299, "W", 0), (299, "M", 0), (299, "5", 1), (300, "D", 2)):
        monkeypatch.setattr(index_bars, "_refresh_failed_at", {f"SPX_{tf}": IN_SESSION - ago})
        index_bars._kick_bg_refresh("SPX", tf)
        assert len(ran) == n, (ago, tf)


def test_it_is_not_while_one_can_be(env):
    env.pin(IN_SESSION)
    five(env, "13:00", IN_SESSION - 60)
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=NOON)
    last(env, SNAP)
    assert env.kicked == []


# ---- several bars-api processes -----------------------------------------------------------------------------------

@pytest.mark.parametrize("now, saved, loaded, kept", [
    (at("13:04"), at("12:50"), 0, True), (at("13:04"), at("12:49"), 0, False), (at("13:04"), at("12:49"), at("13:04") - 29, True),
    (at("13:04"), at("12:49"), at("13:04") - 30, False), (at("09:20"), at("08:00"), 0, True), (at("16:31"), NOON, at("16:31") - 5, True),
    (at("00:30", "2026-11-21"), at("22:00", "2026-11-20"), 0, True)])
def test_a_follower_does_not_hold_an_older_daily_than_the_leaders(env, monkeypatch, now, saved, loaded, kept):
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    mem = {"saved_at": saved, "series": DAILY, "loaded_at": loaded}
    assert (index_bars._follower_fresh_or_none(mem, "D", 21600, now) is mem) is kept


def test_what_it_reads_is_the_leaders_and_it_does_not_read_it_at_every_request(env, monkeypatch):
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    on_disk = {"saved_at": at("12:40"), "series": DAILY, "proxy": False}
    reads = []
    monkeypatch.setattr(index_bars, "_load_disk", lambda sym, tf: reads.append(tf) or dict(on_disk))
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=NOON)
    for s, n in ((0, 1), (10, 1), (29, 1), (30, 2)):
        env.pin(IN_SESSION + s)
        assert index_bars.fetch_index_bars("SPX", "D")["refreshed_at"] == at("12:40")
        assert len(reads) == n, s
    on_disk["saved_at"] = IN_SESSION + 60
    env.pin(IN_SESSION + 61)
    assert index_bars._peek_entry("SPX", "D", IN_SESSION + 61)["saved_at"] == IN_SESSION + 60
    env.pin(IN_SESSION + 500)
    assert index_bars.fetch_index_bars("SPX", "D")["refreshed_at"] == IN_SESSION + 60 and len(reads) == 3
    cache.set("idxbars_SPX_D", None, ttl=1)


@pytest.mark.parametrize("tf, saved, now, asks", [("D", at("12:50"), at("13:04"), False), ("D", at("12:49"), at("13:04"), True),
                                                  ("D", at("16:29"), at("16:31"), True), ("W", at("12:50"), at("13:04"), False),
                                                  ("5", at("13:03"), at("13:04"), True), ("D", None, at("13:04"), True)])
def test_the_leader_does_not_read_again_what_it_has_just_read(env, monkeypatch, tf, saved, now, asks):
    env.pin(now)
    if saved:
        env.seed("SPX", tf, DAILY, saved_at=saved)
    index_bars.refresh_for_follower("SPX", tf)
    assert env.kicked == ([("SPX", tf)] if asks else [])


def test_a_followers_request_goes_through_it():
    import inspect
    assert "index_bars.refresh_for_follower(" in inspect.getsource(bars_api_roles._LeaderHandler)


# ---- the week and the month in progress ---------------------------------------------------------------------------

def key(d):
    from tests.test_index_developing_bar import _utc_midnight
    return _utc_midnight(d)


def period(env, tf, *rows, now=IN_SESSION, read=NOON - 86400, days=DAILY):
    """The served W / M of SPX on Tuesday 2026-11-17 at 13:04 ET, where `rows` is the vendor's."""
    env.pin(now)
    env.seed("SPX", "D", list(days), saved_at=now - 60)
    env.seed("SPX", tf, list(rows), saved_at=read)
    return index_bars.with_this_period("SPX", tf, list(rows), now)


PREV = {"t": key("2026-11-09"), "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 5}
WEEK = {"t": key("2026-11-16"), "o": 90.0, "h": 104.5, "l": 80.0, "c": 103.0, "v": 9 * 10 ** 9}


def test_the_week_in_progress_is_made_from_the_daily(env):
    c = five(env, "13:00", IN_SESSION - 60)
    got = period(env, "W", PREV, WEEK)
    monday = DAILY[-1]
    assert got[:-1] == [PREV]
    assert got[-1] == {"t": WEEK["t"], "o": 90.0, "h": max(H, 104.5), "l": min(L, monday["l"], 80.0), "c": c, "v": 9 * 10 ** 9}


def test_a_week_the_vendor_has_not_begun_is_added(env):
    c = five(env, "13:00", IN_SESSION - 60)
    got = period(env, "W", PREV)
    assert got[-1]["v"] == DAILY[-1]["v"] + sum(b["v"] for b in TODAY_5M)
    assert got[0] == PREV and (got[-1]["t"], got[-1]["o"], got[-1]["c"]) == (key("2026-11-16"), DAILY[-1]["o"], c)


def test_the_vendors_volume_stands_however_small(env):
    five(env, "13:00", IN_SESSION - 60)
    assert period(env, "W", PREV, {**WEEK, "v": 3})[-1]["v"] == 3


def test_the_month(env):
    c = five(env, "13:00", IN_SESSION - 60)
    oct_, nov = ({**PREV, "t": key(d)} for d in ("2026-10-01", "2026-11-01"))
    for rows in ((oct_, nov), (oct_,)):
        got = period(env, "M", *rows)
        assert [b["t"] for b in got] == [oct_["t"], nov["t"]] and got[-1]["c"] == c
    assert got[-1]["o"] == DAILY[0]["o"]


def test_before_today_has_a_bar_it_is_the_daily_as_it_stands(env):
    five(env, "13:00", IN_SESSION - 60, proxy=True)
    assert period(env, "W", PREV, WEEK)[-1]["c"] == DAILY[-1]["c"]


@pytest.mark.parametrize("rows", [[], [{**PREV, "t": key("2026-11-02")}], [{**PREV, "t": key("2026-11-23")}], [{**PREV, "t": "x"}]])
def test_never_across_a_gap_or_over_a_later_bar(env, rows):
    five(env, "13:00", IN_SESSION - 60)
    assert period(env, "W", *rows) is None


def test_no_daily_no_change(env):
    assert period(env, "W", PREV, WEEK, days=[]) is None


@pytest.mark.parametrize("tf, row", [("W", WEEK), ("M", {**WEEK, "t": key("2026-11-01")})])
@pytest.mark.parametrize("read, stands", [("16:30", False), ("21:59", False), ("22:00", True)])
def test_the_vendors_own_stands_once_it_was_read_at_the_end_of_the_evening(env, read, stands, tf, row):
    five(env, "15:55", at("16:40"))
    before = {**PREV, "t": key("2026-10-01")} if tf == "M" else PREV
    assert (period(env, tf, before, row, now=at("22:05"), read=at(read)) is None) is stands


@pytest.mark.parametrize("side, over", [("h", {"h": 9999.0}), ("l", {"l": 0.01})])
def test_the_vendors_wider_week_stays_wide(env, side, over):
    five(env, "13:00", IN_SESSION - 60)
    assert period(env, "W", PREV, {**WEEK, **over})[-1][side] == over[side]


def test_a_copy_just_read_from_disk_is_not_read_again_at_once(env, monkeypatch):
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    reads = []
    monkeypatch.setattr(index_bars, "_load_disk", lambda sym, tf: reads.append(tf) or {"saved_at": NOON, "series": DAILY})
    cache.set("idxbars_SPX_D", None, ttl=1)
    env.pin(IN_SESSION)
    for _ in range(3):
        index_bars._peek_entry("SPX", "D", IN_SESSION)
    assert reads == ["D"]
    cache.set("idxbars_SPX_D", None, ttl=1)


def test_it_is_what_the_router_serves(env, monkeypatch):
    import orjson
    from api.routers import bars
    c = five(env, "13:00", IN_SESSION - 60)
    period(env, "W", PREV, WEEK)
    monkeypatch.setattr(bars, "fetch_index_bars", lambda t, tf, n, s: {"ticker": t, "tf": tf, "bars": [PREV, WEEK]})

    def served(tf, to=""):
        return orjson.loads(bars.serve_bars("SPX", tf=tf, bars=600, since="", to=to).body)["bars"][-1]["c"]
    assert served("W") == c
    monkeypatch.setattr(index_bars, "with_this_period", lambda *a: 1 / 0)
    assert served("W") == WEEK["c"], "never in the way of the chart"

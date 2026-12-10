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
    (at("16:30"), at("23:59"), False), (at("16:31"), at("16:29", "2026-11-18"), False),
    (at("16:31"), at("16:30", "2026-11-18"), True), (at("11:56", "2026-11-20"), at("12:00", "2026-11-21"), True),
    (at("17:00", "2026-11-20"), at("09:00", "2026-11-23"), False),                          # over a weekend
    (at("13:29", "2026-11-27"), at("13:30", "2026-11-27"), True), (None, at("10:00"), True)])  # a half day; unknown
def test_a_snapshot_of_an_unfinished_session_is_old_once_it_settles(tf, saved, now, old):
    assert index_bars._settled_since_saved(tf, saved, now) is old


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


def test_the_warm_loop_reads_it_once(env, monkeypatch):
    read = []

    def refresh(sym, tf):
        read.append((sym, tf))
        env.seed(sym, tf, DAILY, saved_at=at("16:33"))
        return DAILY
    monkeypatch.setattr(index_bars, "_refresh", refresh)
    monkeypatch.setattr(index_bars, "_WARM_PACE_S", 0)
    for sym in index_bars.INDEX_TICKERS:
        env.seed(sym, "D", DAILY + [SNAP], saved_at=NOON)
    for now, n in ((at("16:29"), 0), (at("16:33"), 7), (at("16:38"), 7), (at("21:00"), 7)):
        env.pin(now)
        index_bars.warm_indices(("D",))
        assert len(read) == n, now


def test_a_follower_reads_the_leaders_copy_again(env, monkeypatch):
    monkeypatch.setattr(bars_api_roles, "is_follower", lambda: True)
    mem = {"saved_at": NOON, "series": DAILY}
    assert index_bars._follower_fresh_or_none(mem, "D", 21600, at("16:29")) is mem
    assert index_bars._follower_fresh_or_none(mem, "D", 21600, at("16:31")) is None


def test_the_week_and_the_month_in_progress_are_read_every_15_minutes():
    assert index_bars._TTL["W"] == index_bars._TTL["M"] == 900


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


@pytest.mark.parametrize("read, snap", [("12:03", False), ("12:18", False), ("12:20", True), ("13:00", True)])
def test_a_row_read_after_those_bars_stands(env, read, snap):
    """They reach 12:04, when they were read; the vendor's own row may be some minutes behind its reading."""
    env.pin(IN_SESSION)
    c = five(env, "12:00", at("12:04"))
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=at(read))
    if read < "12:04":
        assert last(env, SNAP)["c"] == c
    else:                                                                # (34 minutes behind: not built at all now)
        assert last(env, SNAP) == SNAP


@pytest.mark.parametrize("read, snap", [("13:17", False), ("13:20", True)])
def test_a_row_read_just_now_beats_bars_that_stopped(env, read, snap):
    env.pin(at("13:25"))
    c = five(env, "13:00", at("13:04"))                                  # 25 minutes behind: still built from
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=at(read))
    assert (last(env, SNAP) == SNAP) is snap and (last(env, SNAP)["c"] == c) is not snap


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
    assert last(env, SNAP)["c"] == c and env.kicked == [("SPX", "D")]


def test_it_is_not_while_one_can_be(env):
    env.pin(IN_SESSION)
    five(env, "13:00", IN_SESSION - 60)
    env.seed("SPX", "D", DAILY + [SNAP], saved_at=NOON)
    last(env, SNAP)
    assert env.kicked == []

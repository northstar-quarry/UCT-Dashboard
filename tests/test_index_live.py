"""The live price of a cash index (api/services/index_live.py, 2026-12-31): the candles Yahoo has not finished or not sent yet.

The tests run on ONE index path, a price for every second. Yahoo sends its candles of it 40 s late, RUT's and VIX's a quarter of an
hour. FMP's quote is asked every two seconds and is one second old.

  L1  off, or any unknown value: the answer from before, nobody asks, no thread; `watch`: the same answer
  L2  what is kept of a price, and what is not: a wrong one that is read again is still one
  L3  every name and timeframe, all through a session: what Yahoo finished is Yahoo's, the rest is the index's own path, no candle is
      missing, none is ahead of its time, and the newest price is on the chart; and made-up hours with pauses, delays and silences, on
      against off
  L4  second by second over the end of a candle and a new copy from Yahoo: neither the newest candle nor its price goes back
  L5  a pause in the quotes: the chart ends where they stop covering it and goes on when Yahoo's own candles have passed the pause, but it
      never ends earlier, or with an older price, than with the switch off; and a Yahoo that sends nothing more, or the same again: the
      prices go on, unless they lack the end of its newest candle
  L6  the close, and a half day's: no candle starts after it, the last one ends as Yahoo ends it, then the answer is Yahoo's alone
  L7  the first minutes of a day follow the session before, never an older one
  L8  an ETF in the index's place gets no live price; no copy at all neither; D is not asked about
  L9  an index is shown only after its price has proven itself: prices a candle or three too old never are, and one that goes wrong is
      taken away
  L10 the file: another process answers the same, a restart goes on, a torn or missing file is the answer from before
  L11 the thread's turn: one call for five names, only in the session, slower after failures, and it survives them
  L12 `since` and `bars` cut the answer as before
  L13 the vendor call
  L14 (its review, 2027-01-01) a pause takes nothing back: the running candle keeps its price, a finished one its close, and nobody sees a
      piece of a candle in front of later ones; the day's last close is Yahoo's as soon as it has it; a wrong price inside a candle goes once
      Yahoo has its time; while prices come, if only every 15 seconds, the page keeps asking
  L15 yesterday's proof holds until the day's first finished candle, and the step over the night proves nothing
  L16 what the log says of each index (how near its closes are to Yahoo's too), and the file that takes them off the charts
  L17 a Yahoo that answers nothing is asked again after 15 seconds, not by each of the answers a chart asks for every two; where no
      live price is shown every answer asks, as before
  L18 (2027-01-02) no answer waits for Yahoo while the live price carries the stored copy up to now: no candle is missing, and Yahoo is
      read behind it, once a candle; where the price does not carry it, or the copy is older than two of its candles or ten minutes, the
      answer waits, as before. Yesterday's last candle stands in front of today's only when it is whole
  L19 a day's first candle on a copy from before the open: the live price draws it and nobody asks Yahoo; when its first price came too
      late for a whole candle, Yahoo is asked, as without the live price (`tests/test_index_first_candle.py`)
"""
import datetime as dt
import functools
import json
import logging
import math
import os
import random
import re
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api import index_bars
from api.services import fmp_client, index_live
from api.services.cache import cache

ET = ZoneInfo("America/New_York")
MON, TUE, WED = dt.date(2026, 12, 28), dt.date(2026, 12, 29), dt.date(2026, 12, 30)
EVE, HALF = dt.date(2026, 12, 23), dt.date(2026, 12, 24)
NAMES = tuple(index_bars.INDEX_MAP)
TFS = {"1": 60, "5": 300, "15": 900, "30": 1800, "60": 3600}
STEP = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "60m": 3600}
LATE = {"^RUT": 900, "^VIX": 900}
BASE = {"^GSPC": 6900.0, "^NDX": 25400.0, "^DJI": 48100.0, "^RUT": 2490.0, "^VIX": 15.2}
LIVE_FIELDS = ("live_source", "live_as_of", "provisional_from", "live_poll_ms")
KICK = index_bars._kick_bg_refresh                            # (the real one: the fixture puts a list in its place)


def at(d, hm, s=0):
    h, m = map(int, hm.split(":"))
    return int(dt.datetime(d.year, d.month, d.day, h, m, tzinfo=ET).timestamp()) + s


def closes(d):
    return at(d, "13:00" if d == HALF else "16:00")


@functools.lru_cache(maxsize=None)
def price(sym, t):
    """The index at second `t`."""
    wave = math.sin(t / 611) * 0.004 + math.sin(t / 97) * 0.0011 + ((t * 7919) % 101 - 50) * 4e-6
    return round(BASE[sym] * (1 + wave * (8 if sym == "^VIX" else 1)), 2)


@functools.lru_cache(maxsize=None)
def candle(sym, start, end):
    seconds = [price(sym, t) for t in range(start, end)]
    return seconds[0], max(seconds), min(seconds), seconds[-1]


def yahoo(sym, step, now, days):
    """What Yahoo answers at `now`: every candle of `days` up to `LATE` before it, the newest as far as it has come. VIX trades from 3:00
    to 9:25 too."""
    out, known = [], int(now) - LATE.get(sym, 40)
    for d in days:
        first, last = (at(d, "03:00"), closes(d) + 900) if sym == "^VIX" else (at(d, "09:30"), closes(d))
        night, opens = at(d, "09:25"), at(d, "09:30")
        for t in range(first, last, step):
            if t > known:
                break
            if night <= t < opens:
                continue
            until = last if t >= closes(d) else closes(d) if t >= opens else night if t + step <= opens else t + step
            end = min(t + step, until, known + 1)
            o, h, l, c = candle(sym, t, end)
            out.append({"t": t, "o": o, "h": h, "l": l, "c": c, "v": 1000})
    return out


@pytest.fixture(autouse=True)
def v(monkeypatch, tmp_path):
    """The two vendors, an empty store and one clock (`v.now`), the switch on and every index proven."""
    v = SimpleNamespace(now=float(at(WED, "11:00")), days=(TUE, WED), later=[], quote=price, silent=False)

    def fetch(yahoo_sym, interval, period, divisor):
        if v.silent:
            return []
        return [{k: x if k in "tv" else x / divisor for k, x in b.items()} for b in yahoo(yahoo_sym, STEP[interval], v.now, v.days)]

    clock = SimpleNamespace(time=lambda: v.now, monotonic=lambda: v.now, sleep=lambda s: None)
    monkeypatch.setattr(index_bars, "_fetch_yf", fetch)
    monkeypatch.setattr(index_bars, "_proxy_ratio", lambda *a: None)
    monkeypatch.setattr(fmp_client, "get_index_intraday", lambda *a, **k: SimpleNamespace(value=[]))
    monkeypatch.setattr(index_bars, "_DISK_DIR", str(tmp_path))
    monkeypatch.setattr(index_bars, "_refresh_failed_at", {})
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", lambda sym, tf: v.later.append((sym, tf)))
    monkeypatch.setattr(index_bars, "time", clock)
    monkeypatch.setattr(index_live, "time", clock)
    monkeypatch.setenv(index_live.SWITCH, "1")
    monkeypatch.setattr(index_live, "_minutes", {})
    monkeypatch.setattr(index_live, "_waiting", {})
    monkeypatch.setattr(index_live, "_seen", {})
    monkeypatch.setattr(index_live, "_proven", set(index_live.ASKED))
    monkeypatch.setattr(index_live, "_state", {"asking": True, "failed": 0, "checked": 0.0, "said": 0.0, "looked": 0.0, "read": None,
                                               "off": False})
    keys = [f"idxbars_{n}_{tf}" for n in NAMES for tf in (*TFS, "D")]
    for k in keys:
        cache.invalidate(k)
    yield v
    for k in keys:
        cache.invalidate(k)


def told(now):
    """FMP's own time of the newest price asked for by `now` (asked at every even second, one second old)."""
    return int(now) - int(now) % 2 - 1


def feed(v, sym, since, until):
    """Every quote of `sym` asked for from `since` to `until`; nobody asks from the bell on (`_turn`)."""
    until = min(int(until), closes(dt.datetime.fromtimestamp(until, ET).date()) - 1)
    for asked in range(int(since) + int(since) % 2, until + 1, 2):
        index_live.record(sym, v.quote(sym, asked - 1), asked - 1, asked)


def answer_of(name, tf, bars=5000, **k):
    """The chart's answer now. It never ends earlier than the one without live prices."""
    answer, copy = index_bars.fetch_index_bars(name, tf, bars, **k), cache.get(f"idxbars_{name}_{tf}")
    plain = index_bars._settled_partial_withheld(copy["series"], tf, copy["saved_at"], index_bars.time.time()) if copy else []
    assert not plain or not answer["bars"] or answer["bars"][-1]["t"] >= plain[-1]["t"], "the chart ends earlier than without them"
    return answer


def ask(v, name, tf, bars=5000, **k):
    """The chart's answer now, after Yahoo was read again wherever the server had put that off."""
    answer_of(name, tf, bars, **k)
    while v.later:
        index_bars._refresh(*v.later.pop())
    return answer_of(name, tf, bars, **k)


def without(v, monkeypatch, name, tf):
    with monkeypatch.context() as m:
        m.setenv(index_live.SWITCH, "0")
        return index_bars.fetch_index_bars(name, tf, 5000)


def judge(v, name, tf, answer):
    """The answer is the one L3 describes."""
    sym, divisor = index_bars.INDEX_MAP[name]
    step, day = TFS[tf], dt.datetime.fromtimestamp(v.now, ET).date()
    opens, close = at(day, "09:30"), closes(day)
    entry, bars = cache.get(f"idxbars_{name}_{tf}"), answer["bars"]
    copy = entry["series"]
    newest, said = copy[-1], told(min(v.now, close - 1))      # (the last one before the bell is asked for two seconds before it)
    where = f"{name} {tf} at {dt.datetime.fromtimestamp(v.now, ET):%H:%M:%S}"
    assert bars[:len(copy) - 1] == copy[:-1], f"{where}: what Yahoo finished is Yahoo's"
    for b in bars[len(copy) - 1:]:
        if not opens <= b["t"] < close:                       # the session before, or VIX's own before the open and after the close
            assert b == newest, where
            continue
        end = min(b["t"] + step, close)
        when = range(b["t"] | 1, min(end, said + 1), 2)
        seen = [price(sym, t) / divisor for t in when]
        assert seen, f"{where}: {b} has no price of its own"
        if b["t"] == newest["t"]:
            yahoos = min(entry["saved_at"] - LATE.get(sym, 40), end - 1) > when[-1]
            want = {**newest, "h": max(newest["h"], *seen), "l": min(newest["l"], *seen), "c": newest["c"] if yahoos else seen[-1]}
        else:
            want = {"t": b["t"], "o": seen[0], "h": max(seen), "l": min(seen), "c": seen[-1], "v": 0}
        assert b == want, where
    today = [b["t"] for b in bars if opens <= b["t"] < close]
    assert today == list(range(opens, opens + len(today) * step, step)), f"{where}: no candle is missing"
    if v.now < close:
        assert bars[-1]["t"] == opens + (said - opens) // step * step and bars[-1]["c"] == price(sym, said) / divisor, where
        assert (answer["live_as_of"], answer["live_poll_ms"], answer["live_source"]) == (said, 2000, "FMP"), where


# ── L1 ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("value, mode", [(None, "off"), ("0", "off"), ("", "off"), ("no", "off"), ("later", "off"), ("watch", "watch"),
                                         (" Watch ", "watch"), ("1", "on"), ("TRUE", "on")])
def test_L1_only_the_switch_shows_it(v, monkeypatch, value, mode):
    feed(v, "^RUT", v.now - 2400, v.now)
    lived = ask(v, "RUT", "5")
    assert "live_as_of" in lived
    monkeypatch.delenv(index_live.SWITCH) if value is None else monkeypatch.setenv(index_live.SWITCH, value)
    assert index_live.mode() == mode
    plain = index_bars.fetch_index_bars("RUT", "5", 5000)
    if mode == "on":
        assert plain == lived
    else:
        copy = cache.get("idxbars_RUT_5")
        assert plain["bars"] == copy["series"] and not set(plain) & set(LIVE_FIELDS)
    started = []
    monkeypatch.setattr(index_live.threading, "Thread", lambda **k: SimpleNamespace(start=lambda: started.append(k["name"])))
    index_live._state["asking"] = False
    index_live.start()
    index_live.start()
    assert started == ([] if mode == "off" else ["index-live"])


def test_L1_the_loop_that_keeps_the_store_warm_starts_it(monkeypatch):
    started = []
    monkeypatch.setattr(index_bars, "start_deep_backfill", lambda: started.append("deep"))
    monkeypatch.setattr(index_live, "start", lambda: started.append("live"))
    monkeypatch.setattr(index_bars.threading, "Thread", lambda **k: SimpleNamespace(start=lambda: started.append(k["name"])))
    index_bars.start_index_warm()
    assert started == ["deep", "index-bars-warm", "live"]
    monkeypatch.setattr(index_live, "start", lambda: 1 / 0)
    index_bars.start_index_warm()
    assert started[3:] == ["deep", "index-bars-warm"], "its fault costs nothing else"


# ── L2 ───────────────────────────────────────────────────────────────────────
def test_L2_what_is_kept():
    t = at(WED, "11:00", 5)

    def keep(p, when, received=None):
        return index_live.record("^GSPC", p, when, when + 1 if received is None and isinstance(when, (int, float)) else received or t)

    for p, when in ((None, t), (0, t), (-3, t), (float("nan"), t), (float("inf"), t), ("6900", t), (True, t), (6900, None), (6900, "x"),
                    (6900, float("nan")), (6900, at(WED, "09:29", 59)), (6900, at(WED, "16:00")), (6900, at(HALF, "13:00")),
                    (6900, at(dt.date(2026, 12, 25), "11:00")), (6900, at(dt.date(2026, 12, 27), "11:00"))):
        assert not keep(p, when), (p, when)
    assert not keep(6900, t, t + 21) and not keep(6900, t, t - 3), "too old, or from the future"
    assert index_live.held("^GSPC") == []
    assert keep(6900, t, t + 20) and keep(6900.129, t + 1) and not keep(6900.13, t + 1) and keep(6899, t + 1) and not keep(6905, t)
    minute = at(WED, "11:00")
    assert index_live.held("^GSPC") == [[minute, 6900.0, 6900.13, 6899.0, 6899.0, 5, 6]]
    assert keep(6901, t + 40) and keep(6902, minute + 60)
    assert index_live.held("^GSPC") == [[minute, 6900.0, 6901.0, 6899.0, 6901.0, 5, 45],
                                        [minute + 60, 6902.0, 6902.0, 6902.0, 6902.0, 0, 0]]
    assert keep(6900, at(WED, "09:30"), at(WED, "09:30")) is False, "never back in time"


def test_L2_a_price_far_from_the_last_waits_for_a_second_one():
    t = at(WED, "11:00")
    for sym, first, far, again in (("^GSPC", 6900, 6990, 6991), ("^VIX", 15.0, 18.0, 18.1)):
        def keep(p, s):
            return index_live.record(sym, p, t + s, t + s)
        assert keep(first, 0) and not keep(far, 2) and keep(first, 4) and not keep(far, 6) and not keep(first * 0.5, 8)
        assert index_live.held(sym)[-1][1:5] == [first] * 4
        assert not keep(far, 10) and keep(again, 12), "two that agree are the index"
        assert index_live.held(sym)[-1][1:5] == [first, again, first, again]
        assert keep(first, 80), "after a pause there is nothing to be far from"
    assert index_live.record("^VIX", 16.9, t + 82, t + 82) and not index_live.record("^GSPC", 6970, t + 82, t + 82)


def test_L2_a_price_that_stands_still_is_no_lost_one():
    said = at(WED, "11:00", 9)
    assert [index_live.record("^GSPC", p, said, said + late) for p, late in ((6900, 6), (6900, 8), (6900, 21), (6900, 300), (6901, 21))] == (
        [True] + [False] * 4)
    seen = index_live._seen["^GSPC"]
    assert (seen["kept"], seen["said already"], seen["too old"]) == (1, 3, 1)


def test_L2_a_wrong_quote_read_again_is_still_one_quote():
    """FMP's answer holds its newest quote until the next one comes: SPX's is read every two seconds for 15 seconds."""
    t = at(WED, "11:00", 9)
    assert index_live.record("^GSPC", 6900.0, t, t + 6)
    for late in range(6, 20, 2):
        assert not index_live.record("^GSPC", 6100.0, t + 15, t + 15 + late)
    assert index_live.record("^GSPC", 6900.5, t + 30, t + 36)
    assert index_live.held("^GSPC")[-1][2:5] == [6900.5, 6900.0, 6900.5]
    assert not index_live.record("^GSPC", 7000.0, t + 45, t + 51) and index_live.record("^GSPC", 7001.0, t + 50, t + 53), "a later one that agrees: it is so"


def test_L2_the_hour_and_a_half_before_now_is_kept():
    for m in range(120):
        index_live.record("^NDX", 25400 + m, at(WED, "10:00") + 60 * m, at(WED, "10:00") + 60 * m)
    assert [m[1] for m in index_live.held("^NDX")] == [25400.0 + m for m in range(30, 120)]


# ── L3 ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("name", NAMES)
def test_L3_all_through_a_session(v, name):
    sym = index_bars.INDEX_MAP[name][0]
    moments = sorted({*(at(WED, "09:30", s) for s in (3, 17, 59, 61, 65, 130, 299, 301, 899, 903, 1000)),
                      *(at(WED, "09:30") + 60 + i * 1213 % 23300 for i in range(1, 19)),
                      *(at(WED, "12:30", s) for s in (0, 1, 2, 58)), *(at(WED, "15:59", s) for s in (1, 58, 59))})
    fed = at(WED, "09:29")
    for v.now in moments:
        feed(v, sym, max(fed, v.now - 3700), v.now)
        fed = v.now + 1
        for tf in TFS:
            judge(v, name, tf, ask(v, name, tf))


# ── L4 ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("name, tf", [("SPX", "1"), ("SPX", "5"), ("RUT", "1"), ("VIX", "5"), ("DJX", "60")])
def test_L4_second_by_second(v, name, tf):
    sym, before = index_bars.INDEX_MAP[name][0], (0, 0)
    feed(v, sym, at(WED, "09:31"), at(WED, "10:28"))
    for v.now in range(at(WED, "10:28"), at(WED, "10:33")):
        feed(v, sym, v.now, v.now)
        answer = ask(v, name, tf)
        judge(v, name, tf, answer)
        now = (answer["bars"][-1]["t"], answer["live_as_of"])
        assert now >= before
        before = now


# ── L5 ───────────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("name", ["SPX", "RUT", "VIX"])
def test_L5_a_pause_in_the_quotes(v, name):
    """They stop at 10:20:20 and come again at 10:23:40."""
    sym = index_bars.INDEX_MAP[name][0]
    feed(v, sym, at(WED, "09:29"), at(WED, "10:20", 20))
    v.now = at(WED, "10:20", 40)
    answer = ask(v, name, "1")
    assert answer["bars"][-1]["t"] == at(WED, "10:20") and answer["live_as_of"] == at(WED, "10:20", 19)
    assert "live_poll_ms" in answer, "21 seconds old: they may go on at any moment"
    v.now = at(WED, "10:22", 30)
    answer = ask(v, name, "1")
    assert answer["bars"][-1]["t"] == at(WED, "10:21" if name == "SPX" else "10:19"), "the minute they stop in is not whole"
    assert "live_poll_ms" not in answer and (name != "SPX" or answer["bars"] == cache.get("idxbars_SPX_1")["series"])
    feed(v, sym, at(WED, "10:23", 40), at(WED, "10:24", 20))
    v.now = at(WED, "10:24", 20)
    if name != "SPX":                                         # Yahoo is at 10:09
        now = at(WED, "10:24", 19)
        for tf, last, to in (("1", "10:19", at(WED, "10:19", 59)), ("5", "10:15", at(WED, "10:19", 59)), ("15", "10:00", at(WED, "10:14", 59)),
                             ("30", "10:00", now), ("60", "09:30", now)):
            answer = ask(v, name, tf)
            b = answer["bars"][-1]
            assert (b["t"], answer["live_as_of"], answer["live_poll_ms"]) == (at(WED, last), to, 2000), tf      # (a pause of 200 seconds)
            assert b["c"] == price(sym, to), "the running candle has the price, and lacks a wick at the most"
    fed = at(WED, "10:24", 22)
    for v.now in [at(WED, "10:26", 30)] * (name == "SPX") + [at(WED, "10:41", 30), at(WED, "10:46")]:
        feed(v, sym, fed, v.now)
        fed = v.now + 1
        for tf in TFS:                                        # Yahoo is past the pause
            cache.invalidate(f"idxbars_{name}_{tf}")
            index_bars._refresh(name, tf)
            judge(v, name, tf, ask(v, name, tf))


@pytest.mark.parametrize("stop, on, last", [(5, 45, "10:22"), (35, 75, "10:19"), (45, 65, "10:22")])
def test_L5_a_pause_in_a_1m_chart(v, stop, on, last):
    """Inside a minute it costs nothing; over the end of one it does where neither side is near enough to it."""
    feed(v, "^RUT", at(WED, "09:29"), at(WED, "10:20", stop))
    feed(v, "^RUT", at(WED, "10:20", on), at(WED, "10:22", 10))
    v.now = at(WED, "10:22", 10)
    answer = ask(v, "RUT", "1")
    assert answer["bars"][-1]["t"] == at(WED, last) and answer["live_poll_ms"] == 2000, "and the page asks again at once"


@pytest.mark.parametrize("first, pause, is_it", [(20, 60, True), (0, 45, True), (21, 60, False), (20, 61, False)])
def test_L5_begun_in_time_and_without_a_long_pause(first, pause, is_it):
    """`first`: seconds from a candle's start to its first price. `pause`: the longest between two."""
    start, p = at(WED, "10:20"), (1.0, 1.0, 1.0, 1.0)
    assert index_live._covered([[start, *p, first, 50.0], [start + 60, *p, pause - 10, 59.0]], start, 20.0) is is_it
    assert not index_live._covered([], start, 20.0)


@pytest.mark.parametrize("asked, spans, shown", [
    ((24, 0), [((22, 45), (25, 20))], True),                       # Yahoo's part reaches 10:22 at the least: a pause of 45 seconds
    ((21, 0), [((20, 45), (25, 20))], False),                      # it may end with the candle's first second, and our first price is from 45 s later
    ((21, 0), [((20, 2), (21, 0)), ((24, 50), (25, 20))], False),  # nobody knows what was in between
])
def test_L5_a_candle_that_is_over_is_shown_where_nothing_of_it_is_missing(v, asked, spans, shown):
    """NDX at 10:25:20, its candle of 10:20. Yahoo has answered nothing since `asked` (the minute and second after 10)."""
    when = lambda m: at(WED, f"10:{m[0]}", m[1])
    feed(v, "^NDX", at(WED, "09:29"), at(WED, "10:20") - 1)
    v.now = when(asked)
    index_bars._refresh("NDX", "5")
    for since, until in spans:
        feed(v, "^NDX", when(since), when(until))
    v.now, v.silent = at(WED, "10:25", 20), True
    bars = index_bars.fetch_index_bars("NDX", "5", 5000)["bars"]
    assert [b["t"] for b in bars[-2:]] == ([at(WED, "10:20"), at(WED, "10:25")] if shown else [at(WED, "10:10"), at(WED, "10:15")])
    assert not shown or bars[-2]["c"] == price("^NDX", at(WED, "10:24", 59))


@pytest.mark.parametrize("sym", index_live.ASKED)
def test_L5_an_index_worked_out_every_fifteen_seconds_may_leave_out_a_turn(v, sym):
    """The prices of :10, :25, :40 and :55, without the one of 10:25:10. SPX, VIX and the Dow are known to come like that, NDX and RUT are not."""
    name = next(n for n, (s, _d) in index_bars.INDEX_MAP.items() if s == sym)
    for t in (*range(at(WED, "09:30", 10), at(WED, "10:25"), 15), at(WED, "10:25", 25)):
        assert index_live.record(sym, price(sym, t), t, t + 2)
    v.now = at(WED, "10:25", 27)
    assert ask(v, name, "5")["bars"][-1]["t"] == at(WED, "10:20" if sym in ("^NDX", "^RUT") else "10:25")


def test_L5_prices_that_stopped_before_yahoo_was_asked(v):
    feed(v, "^GSPC", at(WED, "09:31"), at(WED, "10:27"))
    v.now = at(WED, "10:27", 45)
    answer, last = ask(v, "SPX", "5"), at(WED, "10:26", 59)
    newest = cache.get("idxbars_SPX_5")["series"][-1]
    assert newest["t"] == at(WED, "10:25") and answer["live_as_of"] == last
    assert answer["bars"][-1]["c"] == newest["c"] != price("^GSPC", last), "Yahoo's last price is the newer one"


def test_L5_prices_from_before_what_yahoo_has_for_certain(v):
    """The last one is of 10:25:30, Yahoo was asked at 10:29:30: none of them belongs on its candle any more."""
    feed(v, "^GSPC", at(WED, "09:31"), at(WED, "10:25", 31))
    v.now = at(WED, "10:29", 30)
    index_bars._refresh("SPX", "5")
    copy = cache.get("idxbars_SPX_5")
    laid = index_live.fold("SPX", "5", copy["series"], copy["saved_at"], v.now)
    assert laid == {"bars": copy["series"], "says": {}}


@pytest.mark.parametrize("tf", ["1", "5"])
def test_L5_yahoo_sends_nothing_more(v, monkeypatch, tf):
    """Its copy is from ten seconds before the end of its newest candle."""
    copied = at(WED, "10:24", 50)
    feed(v, "^GSPC", at(WED, "09:31"), copied)
    v.now = copied
    ask(v, "SPX", tf)
    v.silent, v.now = True, at(WED, "10:26", 10)
    feed(v, "^GSPC", copied + 1, v.now)
    judge(v, "SPX", tf, ask(v, "SPX", tf))
    index_live._minutes.clear()
    feed(v, "^GSPC", at(WED, "09:31"), at(WED, "10:24", 20))
    feed(v, "^GSPC", at(WED, "10:25", 16), v.now)
    answer, plain = ask(v, "SPX", tf), without(v, monkeypatch, "SPX", tf)
    assert answer["bars"] == plain["bars"] and "live_as_of" not in answer, "nobody has the end of that candle"
    v.now = at(WED, "10:26", 11)
    cache.set(f"idxbars_SPX_{tf}", {**cache.get(f"idxbars_SPX_{tf}"), "saved_at": at(WED, "10:25", 10)}, ttl=300)
    answer, plain = ask(v, "SPX", tf), without(v, monkeypatch, "SPX", tf)["bars"]
    last = plain[-1]
    seen = [price("^GSPC", t) for t in range(max(last["t"], at(WED, "10:23")) + 1, at(WED, "10:24", 20), 2)]      # (from before that Yahoo's own)
    assert last["t"] == at(WED, "10:24" if tf == "1" else "10:20") and answer["live_poll_ms"] == 2000
    assert answer["bars"] == [*plain[:-1], {**last, "h": max(last["h"], *seen), "l": min(last["l"], *seen)}], (
        "nor in a copy asked for a moment after it: what is known of it stays, and nothing stands behind it")


@pytest.mark.parametrize("stop, on", [(-70, 10), (-110, -20), (-50, 12)])
@pytest.mark.parametrize("name, tf", [("SPX", "60"), ("RUT", "60"), ("VIX", "30"), ("SPX", "5")])
def test_L5_never_older_than_with_the_switch_off(v, rising, monkeypatch, name, tf, stop, on):
    """No price from `stop` to `on` seconds after 10:30. The index only rises: a lower price is an older one."""
    sym, end = index_bars.INDEX_MAP[name][0], at(WED, "10:30")
    feed(v, sym, at(WED, "09:29"), end + stop)
    fed = end + on
    for v.now in range(end + 14, end + 1500, 20):
        feed(v, sym, fed, v.now)
        fed = v.now + 1
        answer, plain = ask(v, name, tf), without(v, monkeypatch, name, tf)["bars"][-1]
        last = answer["bars"][-1]
        assert (last["t"], last["c"]) >= (plain["t"], plain["c"]), f"{v.now - end} s after 10:30"
        assert answer["live_poll_ms"] == 2000
    index_bars._refresh(name, tf)
    assert answer_of(name, tf)["bars"][-1]["c"] == rising(sym, told(v.now)), "Yahoo is past the pause: live again"


# ── L6 ───────────────────────────────────────────────────────────────────────
def test_L6_a_copy_from_before_the_close(v, monkeypatch):
    close = closes(WED)
    v.now = close - 10
    feed(v, "^GSPC", close - 3600, v.now)
    ask(v, "SPX", "5")
    feed(v, "^GSPC", close - 9, close + 2)
    v.silent, v.now = True, close + 1199
    assert ask(v, "SPX", "5")["bars"][-1]["t"] == close - 300
    v.now = close + 1200
    assert ask(v, "SPX", "5") == without(v, monkeypatch, "SPX", "5")


@pytest.mark.parametrize("day, days", [(WED, (TUE, WED)), (HALF, (EVE, HALF))])
@pytest.mark.parametrize("name", NAMES)
def test_L6_the_close(v, monkeypatch, name, day, days):
    sym, close, v.days, fed = index_bars.INDEX_MAP[name][0], closes(day), days, closes(day) - 3700
    for v.now in (close - 1, close, close + 3, close + 45, close + 600, close + 1190):
        feed(v, sym, fed, v.now)
        fed = v.now + 1
        for tf, step in TFS.items():
            answer = ask(v, name, tf)
            judge(v, name, tf, answer)
            assert not [b for b in answer["bars"] if b["t"] >= close and (sym != "^VIX" or b["v"] == 0)]
            assert ("live_poll_ms" in answer) == (v.now < close)
            assert max(b["t"] for b in answer["bars"] if b["t"] < close) == close - ((close - at(day, "09:30")) % step or step)
    for v.now in (close + 1200, close + 4000, at(day, "20:00")):
        for tf in TFS:
            assert ask(v, name, tf) == without(v, monkeypatch, name, tf)


@pytest.mark.parametrize("tf", ["1", "5"])
def test_L6_the_last_candle_of_a_day_is_there_a_minute_after_the_bell(v, monkeypatch, tf):
    """The thread itself asks, and SPX says a price every 15 seconds: the newest one it gets is from 15:59:39."""
    def newest(now):
        return (int(now - 5.3) - 9) // 15 * 15 + 9

    monkeypatch.setattr(fmp_client, "get_index_quotes", lambda *a, **k: SimpleNamespace(
        value=[{"symbol": "^GSPC", "price": price("^GSPC", newest(v.now)), "timestamp": newest(v.now)}]))
    v.now, close = at(WED, "15:50", 1), closes(WED)
    while v.now < close:
        v.now += index_live._turn(v.now)
    assert index_live.held("^GSPC")[-1][6] == 39
    for v.now in (close + 2, close + 60, close + 200):
        index_bars._refresh("SPX", tf)
        assert answer_of("SPX", tf)["bars"][-1]["t"] == close - TFS[tf]


# ── L7 ───────────────────────────────────────────────────────────────────────
def test_L7_the_first_minutes_follow_the_session_before(v, monkeypatch):
    v.now = at(WED, "09:40", 1)
    feed(v, "^RUT", at(WED, "09:29"), v.now)
    for tf in TFS:
        answer = ask(v, "RUT", tf)
        judge(v, "RUT", tf, answer)
        assert cache.get(f"idxbars_RUT_{tf}")["series"][-1]["t"] < at(TUE, "16:00") <= answer["provisional_from"]
    v.days = (MON,)                                           # Yahoo's day before today is missing
    for tf in TFS:
        cache.invalidate(f"idxbars_RUT_{tf}")
        index_bars._refresh("RUT", tf)
        assert index_bars.fetch_index_bars("RUT", tf, 5000) == without(v, monkeypatch, "RUT", tf)
    v.days, noon = (MON, TUE), v.now                          # ...or it stops at noon
    for tf in TFS:
        v.now = at(TUE, "12:15")
        index_bars._refresh("RUT", tf)
        v.now, v.silent = noon, True
        assert index_bars.fetch_index_bars("RUT", tf, 5000) == without(v, monkeypatch, "RUT", tf)
        v.silent = False


def test_L7_a_day_covered_from_its_middle_only_starts_with_yahoos(v):
    v.now = at(WED, "09:44", 30)
    feed(v, "^RUT", at(WED, "09:35", 40), v.now)
    assert ask(v, "RUT", "1")["bars"][-1]["t"] < at(TUE, "16:00"), "no candle before the prices, so none after"


def test_L7_no_hole_in_front_of_the_days_first_candle(v, monkeypatch):
    """VIX has candles from 3:00 on. Yahoo's copy is from ten seconds before the end of the last one before the open, and it sends no more."""
    v.now = at(WED, "09:29", 50)
    ask(v, "VIX", "30")
    v.silent, v.now = True, at(WED, "09:31", 10)
    feed(v, "^VIX", at(WED, "09:30"), v.now)
    answer = ask(v, "VIX", "30")
    assert answer["bars"] == without(v, monkeypatch, "VIX", "30")["bars"] and answer["bars"][-1]["t"] == at(WED, "08:30")


# ── L8 ───────────────────────────────────────────────────────────────────────
def test_L8_an_etf_in_its_place_and_the_day_are_left_alone(v, monkeypatch):
    feed(v, "^GSPC", v.now - 2400, v.now)
    assert "live_as_of" in ask(v, "SPX", "5")
    entry = cache.get("idxbars_SPX_5")
    cache.set("idxbars_SPX_5", {**entry, "proxy": True}, ttl=300)
    assert index_bars.fetch_index_bars("SPX", "5", 5000)["bars"] == entry["series"]
    cache.invalidate("idxbars_SPX_5")
    index_bars._save_disk("SPX", "5", entry["series"], True)
    assert index_bars.fetch_index_bars("SPX", "5", 5000)["bars"] == entry["series"], "read from the disk too"
    monkeypatch.setattr(index_live, "fold", lambda *a: pytest.fail("not asked about"))
    cache.set("idxbars_SPX_D", {"saved_at": v.now, "series": [{"t": 0, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]}, ttl=300)
    assert index_bars.fetch_index_bars("SPX", "D", 10)["bars"][0]["t"] == 0
    v.silent = True
    assert index_bars.fetch_index_bars("NDX", "5", 10)["bars"] == []


def test_L8_a_fault_costs_the_live_price_and_not_the_chart(v, monkeypatch, caplog):
    plain = ask(v, "SPX", "5")
    monkeypatch.setattr(index_live, "held", lambda sym: 1 / 0)
    with caplog.at_level(logging.WARNING, logger="index_bars"):
        assert index_bars.fetch_index_bars("SPX", "5", 5000) == plain
    assert "ZeroDivisionError" in caplog.text


# ── L9 ───────────────────────────────────────────────────────────────────────
def prove(v, sym, start, end, quote=price):
    """The session from `start` to `end`, asked every two seconds and checked once a minute. When it was proven, by the minute."""
    name, said = next(n for n, (s, _d) in index_bars.INDEX_MAP.items() if s == sym), []
    v.quote = quote
    for v.now in range(start, end, 60):
        feed(v, sym, v.now - 59, v.now)
        if v.now % 300 < 60:
            index_bars._refresh(name, "5")
        index_live.check(v.now)
        said.append(sym in index_live._proven)
    return said


@pytest.mark.parametrize("sym", index_live.ASKED)
def test_L9_shown_only_after_it_has_proven_itself(v, sym, caplog):
    index_live._proven.clear()
    start, name = at(WED, "09:30"), next(n for n, (s, _d) in index_bars.INDEX_MAP.items() if s == sym)
    with caplog.at_level(logging.INFO, logger=index_live.__name__):
        said = prove(v, sym, start, at(WED, "12:00"))
    first, least = said.index(True), 35 if sym in LATE else 25     # Yahoo's newest candle does not count: of a late index that is already the fifth
    assert least <= first <= least + 11 and all(said[first:]), "four whole candles, then for good"
    assert caplog.text.count("is shown live") == 1 and "NOT" not in caplog.text
    judge(v, name, "5", ask(v, name, "5"))
    index_live._proven.clear()
    assert "live_as_of" not in ask(v, name, "5")


@pytest.mark.parametrize("sym", index_live.ASKED)
@pytest.mark.parametrize("old", [300, 900])
def test_L9_prices_too_old_that_say_now_are_never_shown(v, sym, old, caplog):
    index_live._proven.clear()
    assert not any(prove(v, sym, at(WED, "09:30"), at(WED, "15:55"), lambda s, t: price(s, t - old)))
    index_live._proven.add(sym)                               # ...and one that was right until now is taken away
    with caplog.at_level(logging.WARNING, logger=index_live.__name__):
        said = prove(v, sym, at(WED, "15:55"), at(WED, "15:59"), lambda s, t: price(s, t - old))
    assert not said[0] and caplog.text.count("is NOT shown live") == 1


@pytest.mark.parametrize("old", [300, 900])
def test_L9_a_feed_that_goes_wrong_is_taken_away_within_the_half_hour(v, old):
    index_live._proven.clear()
    assert prove(v, "^GSPC", at(WED, "09:30"), at(WED, "11:30"))[-1]
    said = prove(v, "^GSPC", at(WED, "11:30"), at(WED, "12:30"), lambda s, t: price(s, t - old))
    assert said[0] and not any(said[20:]), "the newest candles decide, not the good hour before them"


def test_L9_a_candle_without_its_end_is_not_judged(v):
    assert all(prove(v, "^GSPC", at(WED, "10:00"), at(WED, "11:00"), lambda s, t: price(s, t) if t % 300 < 60 else None))


def test_L9_the_first_candles_of_a_day_that_end_where_they_began(v, monkeypatch):
    """Up ten points and back within each five minutes. The prices are 15 seconds older than they say: 1.6 points at a candle's end, and its close did
    not move at all. One or two such candles do not take the index off the charts."""
    def path(sym, t):
        return round(BASE[sym] + 10 * math.sin(math.pi * (t % 300) / 300), 2)

    monkeypatch.setitem(globals(), "price", path)
    candle.cache_clear()
    said = prove(v, "^GSPC", at(WED, "09:30"), at(WED, "09:46"), lambda sym, t: path(sym, t - 15))
    candle.cache_clear()
    assert all(said)


def test_L9_a_feed_a_candle_late_is_found_where_candles_end_near_where_they_began(v, monkeypatch):
    """Up ten points and back within each five minutes, and three points up or down from one to the next: a candle's range is ten times its
    move, and only the move tells a feed five minutes old."""
    def path(sym, t):
        return round(BASE[sym] + 3 * (t // 300 % 2) + 10 * math.sin(math.pi * (t % 300) / 300), 2)

    index_live._proven.clear()
    monkeypatch.setitem(globals(), "price", path)
    candle.cache_clear()
    said = prove(v, "^GSPC", at(WED, "09:30"), at(WED, "11:00"), lambda sym, t: path(sym, t - 300))
    candle.cache_clear()
    assert not any(said)


def test_L9_a_market_that_stands_still_and_too_little_to_judge(v, monkeypatch):
    index_live._proven.clear()
    monkeypatch.setitem(globals(), "price", lambda sym, t: BASE[sym])
    candle.cache_clear()
    assert prove(v, "^VIX", at(WED, "10:00"), at(WED, "11:00"), lambda s, t: BASE[s])[-1]
    candle.cache_clear()
    index_live._minutes.clear()
    index_live.check(v.now)
    assert "^VIX" in index_live._proven, "nothing to judge by: as it was"
    index_live._proven.clear()
    entry = cache.get("idxbars_VIX_5")
    cache.set("idxbars_VIX_5", {**entry, "proxy": True}, ttl=300)
    feed(v, "^VIX", v.now - 3500, v.now)
    index_live.check(v.now)
    assert not index_live._proven, "an ETF proves nothing"
    index_live.check(at(dt.date(2026, 12, 25), "12:00"))


# ── L10 ──────────────────────────────────────────────────────────────────────
def test_L10_who_asks_goes_by_what_it_holds_not_by_its_file(v):
    """A price that came since the file was written is not lost to it."""
    feed(v, "^RUT", v.now - 600, v.now - 60)
    index_live._save()
    feed(v, "^RUT", v.now - 59, v.now)
    v.now += 1
    assert index_live.held("^RUT")[-1][0] == at(WED, "10:59") and index_live.held("^RUT")[-1][6] == 59.0


def test_L10_another_process_and_a_restart(v, monkeypatch, tmp_path, caplog):
    feed(v, "^RUT", v.now - 2400, v.now)
    here = ask(v, "RUT", "5")
    index_live._save()
    index_live._minutes.clear()
    index_live._proven.clear()
    index_live._state["asking"] = False
    index_live._state["looked"] = 0.0
    assert index_bars.fetch_index_bars("RUT", "5", 5000) == here
    feed_file = tmp_path / "_live.json"
    said = json.loads(feed_file.read_text(encoding="utf-8"))
    assert said["proven"] == sorted(index_live.ASKED) and len(said["minutes"]["^RUT"]) == 41 and len(feed_file.read_bytes()) < 4000
    feed_file.write_text("{", encoding="utf-8")
    os.utime(feed_file, (1_900_000_000, 1_900_000_000))       # (written in the same tick of the disk's clock as the one before, it would not be a new one)
    v.now += 1
    with caplog.at_level(logging.WARNING, logger=index_live.__name__):
        for _ in range(4):
            assert index_bars.fetch_index_bars("RUT", "5", 5000)["bars"] == here["bars"], "what was read last stands"
            v.now += 0.5
    assert caplog.text.count("not read") == 1, "a torn one is said once"
    index_live._minutes.clear()
    index_live._state["read"] = None
    v.now += 1
    assert "live_as_of" not in index_bars.fetch_index_bars("RUT", "5", 5000)
    feed_file.unlink()
    v.now += 1
    assert "live_as_of" not in index_bars.fetch_index_bars("RUT", "5", 5000)
    feed_file.write_text(json.dumps({**said, "proven": ["^RUT"]}), encoding="utf-8")
    monkeypatch.setattr(index_live.threading, "Thread", lambda **k: SimpleNamespace(start=lambda: None))
    v.now += 1
    index_live.start()
    assert index_live._state["asking"] and index_live._proven == {"^RUT"} and len(index_live.held("^RUT")) == 41
    v.now = at(WED, "11:00", 8)
    feed(v, "^RUT", v.now - 2, v.now)
    assert ask(v, "RUT", "5")["live_as_of"] == told(v.now)


def test_L10_the_file_is_looked_at_twice_a_second_at_most(v, monkeypatch):
    index_live._state["asking"], looks, got = False, [], []
    monkeypatch.setattr(index_live, "_path", lambda name="_live.json": looks.append((v.now, name)) or "no/such/file")
    for v.now in (100.0, 100.2, 100.49, 100.5, 100.9, 101.0):
        got.append(index_live.held("^RUT"))
    assert got == [[]] * 6 and looks == [(now, name) for now in (100.0, 100.5, 101.0) for name in ("_live.off", "_live.json")]


def test_L10_a_disk_that_refuses_is_no_fault(v, monkeypatch, tmp_path, caplog):
    (tmp_path / "a file").write_text("")
    monkeypatch.setattr(index_bars, "_DISK_DIR", str(tmp_path / "a file"))
    with caplog.at_level(logging.WARNING, logger=index_live.__name__):
        index_live._save()
    assert "not written" in caplog.text


# ── L11 ──────────────────────────────────────────────────────────────────────
def test_L11_a_turn(v, monkeypatch, tmp_path, caplog):
    asked, sent = [], {"rows": []}

    def quotes(symbols, timeout=None):
        asked.append((tuple(symbols), timeout))
        if isinstance(sent["rows"], Exception):
            raise sent["rows"]
        return SimpleNamespace(value=sent["rows"])

    monkeypatch.setattr(fmp_client, "get_index_quotes", quotes)
    monkeypatch.setattr(index_live, "check", lambda now: asked.append("check"))
    for v.now, wait in ((at(WED, "03:00"), 60), (at(WED, "09:29", 30), 30), (at(WED, "09:29", 59.8), 0.5), (at(WED, "16:00"), 60),
                        (at(WED, "22:00"), 60), (at(dt.date(2026, 12, 25), "11:00"), 60)):
        assert index_live._turn(v.now) == pytest.approx(wait)
    assert asked == []
    v.now = float(at(WED, "11:00", 10))
    rows = [{"symbol": s, "price": BASE[s], "timestamp": int(v.now) - 1, "name": "x"} for s in index_live.ASKED]
    sent["rows"] = [*rows[:4], {"symbol": "AAPL", "price": 1, "timestamp": int(v.now)}, "?", {"price": 3}]
    with caplog.at_level(logging.INFO, logger=index_live.__name__):
        assert index_live._turn(v.now) == 2.0
    assert asked == [(("^GSPC", "^NDX", "^VIX", "^RUT", "^DJI"), 4), "check"]
    assert sorted(index_live._minutes) == sorted(r["symbol"] for r in rows[:4])
    assert sorted(json.loads((tmp_path / "_live.json").read_text())["minutes"]) == sorted(index_live._minutes)
    assert ("^GSPC 1 prices, 1.0 s old (oldest 1.0), longest pause 0 s (0 over 35), the day's first 5409 s after the open, the newest 1 s old, "
            "shown; ") in caplog.text and "^DJI 0 prices, shown" in caplog.text
    sent["rows"] = []
    waits = []
    for sent["rows"] in ([], None, RuntimeError("no"), []):
        v.now += 2
        waits.append(index_live._turn(v.now))
    assert waits == [1.0, 2.0, 4.0, 8.0]
    v.now += 2
    assert [index_live._turn(v.now), index_live._turn(v.now)] == [10.0, 10.0]
    del asked[-2:]
    sent["rows"] = [{**r, "timestamp": int(v.now) - 1} for r in rows]
    assert index_live._turn(v.now) == 2.0 and index_live._state["failed"] == 0 and len(asked) == 7
    v.now += 61
    sent["rows"] = [{**r, "timestamp": int(v.now) - 1} for r in rows]
    index_live._turn(v.now)
    assert asked[-1] == "check"


def test_L11_the_thread_survives_a_turn_that_fails(v, monkeypatch, caplog):
    turns = []

    def turn(now):
        turns.append(now)
        if len(turns) == 1:
            raise OSError("disk")
        return 2.0

    def sleep(s):
        turns.append(("slept", s))
        if len(turns) > 3:
            raise KeyboardInterrupt

    monkeypatch.setattr(index_live, "_turn", turn)
    monkeypatch.setattr(index_live, "time", SimpleNamespace(time=lambda: 5.0, sleep=sleep, monotonic=lambda: 5.0))
    with pytest.raises(KeyboardInterrupt), caplog.at_level(logging.WARNING, logger=index_live.__name__):
        index_live._loop()
    assert turns == [5.0, ("slept", 10.0), 5.0, ("slept", 2.0)] and "OSError" in caplog.text


# ── L12 ──────────────────────────────────────────────────────────────────────
def test_L12_since_and_bars_cut_it_as_before(v):
    feed(v, "^VIX", v.now - 2400, v.now)
    whole = ask(v, "VIX", "1")
    assert ask(v, "VIX", "1", bars=3)["bars"] == whole["bars"][-3:]
    since = whole["bars"][-20]["t"]
    assert ask(v, "VIX", "1", since=since)["bars"] == whole["bars"][-19:]
    late = ask(v, "VIX", "1", since=whole["bars"][-1]["t"])
    assert late["bars"] == [] and late["live_poll_ms"] == 2000
    assert whole["provisional_from"] == cache.get("idxbars_VIX_1")["series"][-1]["t"] and whole["refresh_state"] == "fresh"


# ── L13 ──────────────────────────────────────────────────────────────────────
def test_L13_one_call_names_them_all(monkeypatch):
    asked = []
    monkeypatch.setattr(fmp_client, "_get_raw", lambda path, params, **k: asked.append((path, params, k)) or [{"symbol": "^GSPC", "price": 1}])
    got = fmp_client.get_index_quotes([*index_live.ASKED, "gspc"], timeout=4)
    assert asked == [("/stable/batch-quote", {"symbols": "^GSPC,^NDX,^VIX,^RUT,^DJI"}, {"timeout": 4, "forbidden_scope": "indices"})]
    assert got.value == [{"symbol": "^GSPC", "price": 1}] and got.licensing_class == fmp_client._plc.licensing_class_for("fmp", "indices")
    monkeypatch.setattr(fmp_client, "_get_raw", lambda *a, **k: [])
    with pytest.raises(Exception, match="no data"):
        fmp_client.get_index_quotes(index_live.ASKED)


@pytest.mark.parametrize("name, tf", [("SPX", "5"), ("SPX", "60"), ("RUT", "5")])
def test_L5_yahoo_answers_and_stands_still(v, rising, monkeypatch, name, tf):
    """From 10:28 on its newest price stays the same one: SPX's of 10:28:00, RUT's of 10:13:00. Ours have no pause."""
    sym, stop, pieces = index_bars.INDEX_MAP[name][0], at(WED, "10:28"), []
    usual = LATE.get(sym, 40)
    stands = stop - (usual if usual > 100 else 0)
    feed(v, sym, at(WED, "09:29"), stop - 1)
    fed = stop
    for v.now in range(stop, stop + 1200, 10):
        monkeypatch.setitem(LATE, sym, max(usual, v.now - stands))
        feed(v, sym, fed, v.now)
        fed = v.now + 1
        bars = ask(v, name, tf)["bars"]
        pieces += [(v.now - stop, b["t"] - stop, b["c"]) for b in bars[:-1] if b["t"] >= at(WED, "09:30") and b["c"] < rising(sym, b["t"] + TFS[tf] - 3)]
        assert bars[-1]["c"] == rising(sym, told(v.now)), "and it stays live"
    assert not pieces, f"{len(pieces)} times; the first (seconds after 10:28, its candle, its close): {pieces[0]}"


@pytest.mark.parametrize("seed", range(8))
def test_L3_made_up_hours_on_against_off(v, rising, monkeypatch, seed):
    """Yahoo is as late as it was measured (1 to 66 s; RUT and VIX 900 to 930), anew at every look, and now and then it answers nothing; our
    prices pause at random. With the switch on the chart never ends earlier than with it off, its newest price is at most `BEHIND_OTHERS_S`
    older, no candle is missing, and none in front of the last one is a piece."""
    dice = random.Random(seed)
    name, tf = dice.choice(("SPX", "NDX", "RUT", "VIX")), dice.choice(list(TFS))
    sym, step, opens = index_bars.INDEX_MAP[name][0], TFS[tf], at(WED, "09:30")
    delays = (900, 930) if sym in LATE else (1, 66)
    v.now, quiet, mute = at(WED, "09:31") + dice.randrange(17000), 0, 0
    feed(v, sym, max(at(WED, "09:29"), v.now - 3700), v.now)
    ask(v, name, tf)
    fed, over = v.now + 1, v.now + 2400
    while v.now < over:
        v.now += dice.choice((1, 2, 2, 2, 5, 15, 30))
        if v.now >= quiet:
            feed(v, sym, fed, v.now)
            if dice.random() < 0.02:
                quiet = v.now + dice.randrange(10, 200)
        fed = v.now + 1
        if v.now >= mute:
            v.silent = dice.random() < 0.01
            mute = v.now + dice.randrange(30, 400) if v.silent else 0
        monkeypatch.setitem(LATE, sym, dice.randint(*delays))
        bars, off = ask(v, name, tf)["bars"], without(v, monkeypatch, name, tf)["bars"][-1]
        last, where = bars[-1], f"{name} {tf}, {v.now - opens} s after the open"
        assert last["t"] > off["t"] or (last["t"] == off["t"] and last["c"] > off["c"] - 0.405
                                        and last["h"] >= off["h"] and last["l"] <= off["l"]), f"{where}: {last} on, {off} off"
        today = [b for b in bars if b["t"] >= opens]
        assert [b["t"] for b in today] == [opens + i * step for i in range(len(today))] and last["t"] <= v.now, f"{where}: a candle is missing or early"
        pieces = [b for b in today[:-1] if b["c"] < rising(sym, b["t"] + step - 67)]
        assert not pieces, f"{where}: {pieces[0]} is a piece"
    v.silent, v.now = False, v.now + 1500
    feed(v, sym, fed, v.now)
    assert ask(v, name, tf)["bars"][-1]["c"] >= rising(sym, told(v.now)), "live again in the end"


# ── L14 ──────────────────────────────────────────────────────────────────
@pytest.fixture
def rising(v, monkeypatch):
    """From Wednesday 9:00 the index gains a cent a second: a lower price is an older one, and each tells its second."""
    def path(sym, t):
        return round(BASE[sym] + max(0, t - at(WED, "09:00")) / 100, 2)

    monkeypatch.setitem(globals(), "price", path)
    candle.cache_clear()
    v.quote = path
    yield path
    candle.cache_clear()


@pytest.mark.parametrize("tf", list(TFS))
@pytest.mark.parametrize("name", ["RUT", "VIX"])
def test_L14_no_piece_of_a_candle_in_front_of_later_ones(v, rising, name, tf):
    """No price from 10:22:10 to 10:23:14. Yahoo is read again every half minute (on production: at any moment)."""
    sym, divisor = index_bars.INDEX_MAP[name]
    gap, pieces, fed = int(index_live.GAP_S.get(sym, index_live.MAX_AGE_S)), [], at(WED, "10:23", 14)
    feed(v, sym, at(WED, "09:29"), at(WED, "10:22", 10))
    for v.now in range(at(WED, "10:24"), at(WED, "10:56"), 30):
        feed(v, sym, fed, v.now)
        fed = v.now + 1
        index_bars._refresh(name, tf)
        answer = answer_of(name, tf)
        for b in answer["bars"][:-1]:
            end = b["t"] + TFS[tf]
            if b["t"] >= at(WED, "09:30") and b["c"] < rising(sym, end - 1 - gap) / divisor:
                pieces.append((v.now - at(WED, "10:00"), b["t"] - at(WED, "10:00"), b["c"]))
    assert not pieces, f"{len(pieces)} times; the first: {pieces[0]}"
    assert answer["bars"][-1]["c"] == rising(sym, told(v.now)) / divisor, "and in the end it is live"


@pytest.mark.parametrize("stop, on", [(130, 170), (150, 196), (130, 215)])
@pytest.mark.parametrize("name, tf", [("SPX", "60"), ("SPX", "15"), ("NDX", "30"), ("RUT", "60"), ("VIX", "30")])
def test_L14_the_running_candle_never_goes_back(v, rising, name, tf, stop, on):
    """No price from `stop` to `on` seconds after 10:20, inside a minute and over the end of one; the candle ends at 10:30. A member sees what
    this compares: the page takes the answer's row for its own (data/barStore/reducer.js, lib/liveBarMerge.js)."""
    sym, before, fed = index_bars.INDEX_MAP[name][0], (0, 0.0), at(WED, "09:29")
    for v.now in range(at(WED, "10:20", 4), at(WED, "10:32"), 4):
        if not stop < v.now - at(WED, "10:20") < on:
            feed(v, sym, fed, v.now)
        fed = v.now + 1
        last = ask(v, name, tf)["bars"][-1]
        assert (last["t"], last["c"]) >= before, f"{v.now - at(WED, '10:20')} s after 10:20 it goes back from {before} to {last}"
        before = last["t"], last["c"]


@pytest.mark.parametrize("name, late, asked", [("SPX", 66, (302, 346, 602)), ("RUT", 930, (1080, 1210, 1380))])
def test_L14_a_finished_candle_keeps_its_close(v, rising, monkeypatch, name, late, asked):
    """The candle of 10:00. The second time Yahoo is asked longer after its end than `BEHIND_S`, and still lacks its last seconds."""
    sym, start, fed, seen = index_bars.INDEX_MAP[name][0], at(WED, "10:00"), at(WED, "09:31"), []
    monkeypatch.setitem(LATE, sym, late)
    for after in asked:
        v.now = start + after
        feed(v, sym, fed, v.now)
        fed = v.now + 1
        index_bars._refresh(name, "5")
        seen += [b["c"] for b in index_bars.fetch_index_bars(name, "5", 5000)["bars"] if b["t"] == start]
    assert len(seen) == 3 and seen == sorted(seen), seen


def test_L14_a_wrong_price_leaves_the_hour_when_yahoo_has_that_time(v, rising):
    """60 points too high at 9:40:01: under one percent, so nothing refuses it."""
    feed(v, "^GSPC", at(WED, "09:29"), at(WED, "09:40"))
    wrong = at(WED, "09:40", 1)
    assert index_live.record("^GSPC", rising("^GSPC", wrong) + 60, wrong, wrong + 1)
    feed(v, "^GSPC", at(WED, "09:40", 4), at(WED, "10:15"))
    v.now = at(WED, "10:15")
    last = ask(v, "SPX", "60")["bars"][-1]
    assert last["t"] == at(WED, "09:30") and last["h"] == rising("^GSPC", told(v.now)), last


@pytest.mark.parametrize("name, tf, after, late", [("SPX", "5", 70, 3), ("SPX", "5", 70, 66), ("XND", "60", 100, 40), ("RUT", "1", 910, 900)])
def test_L14_the_last_close_of_the_day_is_yahoos(v, rising, monkeypatch, name, tf, after, late):
    """The last price is 13 seconds older than the bell. Yahoo is asked when it has the whole candle."""
    sym, divisor = index_bars.INDEX_MAP[name]
    monkeypatch.setitem(LATE, sym, late)
    close = closes(WED)
    feed(v, sym, close - 3500, close - 12)
    v.now = close + after
    index_bars._refresh(name, tf)
    final = pytest.approx(rising(sym, close - 1) / divisor, abs=1e-6)
    assert cache.get(f"idxbars_{name}_{tf}")["series"][-1]["c"] == final, "the copy is whole"
    assert index_bars.fetch_index_bars(name, tf, 5000)["bars"][-1]["c"] == final


def test_L14_the_days_last_candle_is_yahoos_alone_once_it_is_final(v, rising):
    """A price 60 points too high at 15:59:45 is on it until Yahoo was asked two minutes after the bell."""
    close, wrong = closes(WED), at(WED, "15:59", 45)
    feed(v, "^GSPC", close - 3500, wrong - 1)
    assert index_live.record("^GSPC", rising("^GSPC", wrong) + 60, wrong, wrong + 1)
    feed(v, "^GSPC", wrong + 2, close)
    for v.now, its_own in ((close + 100, False), (close + 130, True)):
        index_bars._refresh("SPX", "5")
        bars = index_bars.fetch_index_bars("SPX", "5", 5000)["bars"]
        assert (bars == cache.get("idxbars_SPX_5")["series"]) is its_own, v.now - close


def test_L14_prices_with_a_gap_do_not_close_yahoos_candle(v, rising, monkeypatch):
    """The candle of 10:20. Yahoo is asked 50 seconds after its end, is later than usual and has it up to 10:24:44. Our prices stopped at
    10:24:20: they belong to its last part, and do not reach its end."""
    monkeypatch.setitem(LATE, "^GSPC", 66)
    feed(v, "^GSPC", at(WED, "09:31"), at(WED, "10:24", 20))
    v.now = at(WED, "10:25", 50)
    index_bars._refresh("SPX", "5")
    last = index_bars.fetch_index_bars("SPX", "5", 5000)["bars"][-1]
    assert (last["t"], last["c"]) == (at(WED, "10:20"), rising("^GSPC", at(WED, "10:24", 44)))


def test_L14_the_last_hour_of_the_day_ends_at_the_bell(v, rising):
    """It has 30 minutes. Yahoo was read last at 15:57 and answers nothing now, our prices stopped at 15:58:30: after the bell its candle waits,
    as with the switch off, and is not shown as if it were still running."""
    feed(v, "^GSPC", at(WED, "15:00"), at(WED, "15:56", 50))
    v.now = at(WED, "15:57")
    index_bars._refresh("SPX", "60")
    assert ask(v, "SPX", "60")["bars"][-1]["t"] == at(WED, "15:30"), "NON-VACUITY"
    feed(v, "^GSPC", at(WED, "15:56", 50), at(WED, "15:58", 30))
    v.now, v.silent = at(WED, "16:03"), True
    assert ask(v, "SPX", "60")["bars"][-1]["t"] == at(WED, "14:30")


def said_every_fifteen(now):
    """The time of SPX's newest price that can be read at `now`: one at :09, :24, :39 and :54, each readable 5.3 s later."""
    return (int(now - 5.3) - 9) // 15 * 15 + 9


@pytest.mark.parametrize("tf", ["1", "5"])
def test_L14_a_price_every_fifteen_seconds(v, rising, tf):
    """A page whose answer lacks `live_poll_ms` comes again after 30 seconds only. (12-31: SPX's price was 5 to 18 seconds old.)"""
    before, gone = 0, []
    for v.now in range(at(WED, "09:30", 15), at(WED, "10:11")):
        if v.now % 2:
            index_live.record("^GSPC", rising("^GSPC", said_every_fifteen(v.now)), said_every_fifteen(v.now), v.now)
        if v.now >= at(WED, "10:00"):
            answer = ask(v, "SPX", tf)
            if answer["bars"][-1]["t"] < before or "live_poll_ms" not in answer:
                gone.append(v.now - at(WED, "10:00"))
            before = answer["bars"][-1]["t"]
    assert not gone, f"{len(gone)} times, seconds after 10:00: {gone}"


@pytest.mark.parametrize("tf", ["1", "5", "60"])
def test_L14_yahoo_has_the_new_candle_first(v, rising, monkeypatch, tf):
    """2026-11-20 SPX's new candle was there 4 s after its start (docs/incidents/2026-11-20-index-intraday-tail-goes-back.md)."""
    monkeypatch.setitem(LATE, "^GSPC", 3)
    end, silent = at(WED, "10:30"), []
    for v.now in range(at(WED, "09:30", 15), end + 40):
        if v.now % 2:
            index_live.record("^GSPC", rising("^GSPC", said_every_fifteen(v.now)), said_every_fifteen(v.now), v.now)
        if (v.now == end - 8 or v.now >= end + 4) and "live_poll_ms" not in ask(v, "SPX", tf):
            silent.append(v.now - end)
    assert not silent, f"an answer {silent[0]} to {silent[-1]} s after 10:30 sends the page away for 30 s"


def test_L14_it_stops_asking_when_the_prices_stop(v):
    feed(v, "^NDX", at(WED, "09:31"), at(WED, "10:20"))
    for v.now, asks in ((at(WED, "10:20", 59), True), (at(WED, "10:21", 0), False)):
        for tf, laid in (("60", True), ("5", False)):         # (Yahoo has the 5-minute candle of 10:20, and no price of ours is in it)
            answer = ask(v, "NDX", tf)
            assert ("live_poll_ms" in answer, "live_as_of" in answer) == (asks, laid), (v.now, tf)


# ── L15 ──────────────────────────────────────────────────────────────────
@pytest.mark.parametrize("sym", index_live.ASKED)
def test_L15_a_feed_that_went_wrong_overnight(v, sym):
    """Right all Tuesday afternoon; on Wednesday morning FMP says "now" and means a quarter of an hour ago."""
    index_live._proven.clear()
    assert prove(v, sym, at(TUE, "15:00"), at(TUE, "15:59"))[-1]
    said = prove(v, sym, at(WED, "09:31"), at(WED, "10:31"), lambda s, t: price(s, t - 900))
    gone = said.index(False)
    assert gone <= 9 + 5 * (LATE.get(sym, 0) // 300) + 5 and not any(said[gone:]), f"shown for {gone} minutes"


@pytest.mark.parametrize("sym", index_live.ASKED)
def test_L15_a_feed_that_is_right_stays_over_the_night(v, sym):
    index_live._proven.clear()
    assert prove(v, sym, at(TUE, "15:00"), at(TUE, "15:59"))[-1]
    assert all(prove(v, sym, at(WED, "09:31"), at(WED, "10:31"), lambda s, t: price(s, t - t % 15)))


def test_L15_a_gap_at_the_open_hides_nothing(v, monkeypatch):
    """Half a percent up over the night, then a cent a second; the feed says "now" and means four minutes ago."""
    opens = at(WED, "09:30")

    def path(sym, t):
        return round(BASE[sym] * 1.005 + (t - opens) / 100, 2) if t >= opens else BASE[sym]

    monkeypatch.setitem(globals(), "price", path)
    candle.cache_clear()
    said = prove(v, "^GSPC", opens + 60, opens + 3660, lambda sym, t: path(sym, t - 240))
    candle.cache_clear()
    gone = said.index(False) if False in said else len(said)
    assert gone <= 15 and not any(said[gone:]), f"shown for {gone} minutes"


# ── L16 ──────────────────────────────────────────────────────────────────
def test_L16_watch_says_what_it_refused(v, monkeypatch, caplog):
    monkeypatch.setenv(index_live.SWITCH, "watch")
    row = {"price": 1.0, "ago": 25}
    monkeypatch.setattr(fmp_client, "get_index_quotes", lambda *a, **k: SimpleNamespace(
        value=[{"symbol": s, "price": BASE[s] * row["price"], "timestamp": int(v.now) - row["ago"]} for s in index_live.ASKED]))
    with caplog.at_level(logging.INFO, logger=index_live.__name__):
        for s, row["price"], row["ago"] in ((0, 1.0, 25), (2, 1.0, 5), (4, 1.0, 7), (6, 1.0, 9), (8, 1.3, 5), (10, 1.0, -5), (34, 1.0, 1), (40, 1.0, 1), (1804, 0, 1)):
            v.now = at(WED, "11:00", s)
            index_live._turn(v.now)
    assert [m for m in caplog.messages if "prices" in m][-1].startswith(
        "[index_live] ^GSPC 3 prices, 2.3 s old (oldest 5.0), longest pause 36 s (1 over 35), the day's first 5397 s after the open, said already 2, "
        "far from the last 1, from the future 1, without a price or a time 1, the newest 1 s old, proven; ^NDX 3 prices"), caplog.text
    assert "too old 1, the newest 25 s old, proven; ^NDX 0 prices, too old 1" in caplog.messages[0]
    caplog.clear()
    with caplog.at_level(logging.INFO, logger=index_live.__name__):
        for v.now in (closes(WED) - 3, closes(WED) - 1, closes(WED), closes(WED) + 60):
            index_live._turn(v.now)
    assert len([m for m in caplog.messages if "prices" in m]) == 2, "the day's last line is said once"
    row.update(price=1.0, ago=1)
    v.now = at(WED + dt.timedelta(1), "09:30", 5)
    with caplog.at_level(logging.INFO, logger=index_live.__name__):
        index_live._turn(v.now)
    assert "^GSPC 1 prices, 1.0 s old (oldest 1.0), longest pause 0 s (0 over 35), the day's first 4 s after the open, the newest" in caplog.text


@pytest.mark.parametrize("asking", [True, False])
def test_L16_the_file_that_takes_them_off(v, monkeypatch, tmp_path, caplog, asking):
    """Every process looks for it itself, the one that asks FMP and the others, and nobody has to write anything."""
    monkeypatch.setattr(index_live, "_save", lambda: pytest.fail("not needed"))
    feed(v, "^RUT", v.now - 2400, v.now)
    ask(v, "RUT", "5")
    index_live._state["asking"] = asking
    off = tmp_path / "_live.off"
    shown = lambda: "live_as_of" in index_bars.fetch_index_bars("RUT", "5", 5000)        # noqa: E731
    assert shown()
    for there in (True, False):
        off.write_text("") if there else off.unlink()
        v.now += 0.4
        assert shown() is there, "looked for twice a second at most"
        v.now += 0.2
        caplog.clear()
        with caplog.at_level(logging.INFO, logger=index_live.__name__):
            assert shown() is not there and shown() is not there
            index_live._say(v.now)
        told_off, line = caplog.messages
        assert told_off == "[index_live] " + ("off: the file _live.off is there" if there else "on again: the file _live.off is gone")
        assert line.startswith("[index_live] off by the file _live.off: ^GSPC") is there and line.count("shown") == (0 if there else 5)
    assert "^RUT" in index_live._proven


@pytest.mark.parametrize("there", [True, False])
def test_L16_a_restart_with_the_file_there_or_gone(v, monkeypatch, tmp_path, caplog, there):
    feed(v, "^RUT", v.now - 2400, v.now)
    ask(v, "RUT", "5")
    index_live._save()
    if there:
        (tmp_path / "_live.off").write_text("")
    index_live._minutes.clear()
    index_live._proven.clear()
    index_live._state.update(asking=False, looked=0.0, read=None, off=False)
    monkeypatch.setattr(index_live.threading, "Thread", lambda **k: SimpleNamespace(start=lambda: None))
    monkeypatch.setattr(fmp_client, "get_index_quotes", lambda *a, **k: 1 / 0)
    with caplog.at_level(logging.INFO, logger=index_live.__name__):
        index_live.start()
    index_live._turn(v.now)
    assert ("live_as_of" in index_bars.fetch_index_bars("RUT", "5", 5000)) is not there
    assert ("off: the file _live.off is there" in caplog.text) is there


def test_L16_the_turn_looks_for_the_file_when_nobody_opens_a_chart(v, monkeypatch, tmp_path, caplog):
    monkeypatch.setattr(fmp_client, "get_index_quotes", lambda *a, **k: 1 / 0)
    (tmp_path / "_live.off").write_text("")
    index_live._turn(v.now)
    assert index_live._state["off"]


@pytest.mark.parametrize("wrong", [0.0, 4.0, -4.0])
def test_L16_how_near_its_closes_are_and_how_far_a_wick_lies_outside(v, caplog, wrong):
    """One price at 10:12:31 that is `wrong` beside the candle's own high (or low): its closes say nothing of it, and the line half an hour later
    still does, when its candle is no longer among those compared."""
    high, low = candle("^GSPC", at(WED, "10:10"), at(WED, "10:15"))[1:3]
    odd = at(WED, "10:12", 31)
    prove(v, "^GSPC", at(WED, "09:30"), at(WED, "11:01"), lambda s, t: price(s, t) if t != odd or not wrong else round((high if wrong > 0 else low) + wrong, 2))
    with caplog.at_level(logging.INFO, logger=index_live.__name__):
        index_live._say(v.now)
    near, moved, over, outside = map(float, re.search(
        r"\^GSPC .*?the closes ([\d.]+) from Yahoo's, which moved ([\d.]+) \(over (\d+)\), a high or low up to ([\d.]+) outside its candle", caplog.text).groups())
    assert near < moved / 4 and over == index_live.PROOF_MOST and outside == pytest.approx(abs(wrong), abs=0.011), caplog.text


def test_L16_how_late_yahoo_is(v, caplog):
    """Its newest candle's age when it was asked: the smallest says how soon a new one is there, the largest how late one came."""
    for v.now in (at(WED, "10:59", 10), at(WED, "11:00", 42), at(WED, "11:05", 38), at(WED, "11:05", 50)):
        index_bars._refresh("SPX", "5")
        index_live.check(v.now)
    with caplog.at_level(logging.INFO, logger=index_live.__name__):
        index_live._say(v.now)
    assert "^GSPC 0 prices, Yahoo's newest 5m candle 42 to 338 s old when it was asked, shown; ^NDX 0 prices, shown" in caplog.text
    v.days = (TUE,)
    index_bars._refresh("NDX", "5")
    index_live.check(v.now)
    assert "^GSPC" in index_live._seen and "^NDX" not in index_live._seen, "yesterday's last candle tells nothing"


# ── L17 ──────────────────────────────────────────────────────────────────────
@pytest.fixture
def asks(v, monkeypatch):
    """When Yahoo was asked, in the answer or behind it (behind it means at once here). A silent one takes `v.hangs` seconds to say so,
    and the prices go on meanwhile."""
    real, asks, v.hangs = index_bars._fetch_full_series, [], 0

    def fetch(name, tf, info=None):
        asks.append(v.now)
        series = real(name, tf, info)
        if v.silent and v.hangs:
            v.now += v.hangs
            feed(v, index_bars.INDEX_MAP[name][0], v.now - v.hangs, v.now)
        return series
    monkeypatch.setattr(index_bars, "_fetch_full_series", fetch)
    monkeypatch.setattr(index_bars, "_refresh_gave_up_at", {})
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", KICK)
    monkeypatch.setattr(index_bars, "_bg_pool", SimpleNamespace(submit=lambda job: job()))
    return asks


def polls(v, name, tf, until, memory=True):
    """A chart that asks two seconds after each answer, until `until`; without `memory` the copy is read from the disk every time."""
    answers = []
    while v.now < until:
        feed(v, index_bars.INDEX_MAP[name][0], v.now - 2, v.now)
        if not memory:
            cache.invalidate(f"idxbars_{name}_{tf}")
        answers.append(index_bars.fetch_index_bars(name, tf, 5000))
        v.now += 2
    return answers


@pytest.mark.parametrize("memory", [True, False], ids=["memory", "disk"])
@pytest.mark.parametrize("hangs", [0, 12])
def test_L17_a_silent_yahoo_is_asked_every_fifteen_seconds(v, asks, hangs, memory):
    feed(v, "^GSPC", at(WED, "09:31"), at(WED, "10:24", 50))
    v.now = float(at(WED, "10:24", 50))
    index_bars.fetch_index_bars("SPX", "5", 5000)
    assert asks == [v.now], "the first answer of the day"
    v.silent, v.hangs, v.now = True, hangs, float(at(WED, "10:25", 2))
    asks.clear()
    answers = polls(v, "SPX", "5", at(WED, "10:28"), memory)
    waits = [b - a for a, b in zip(asks, asks[1:])]
    assert len(asks) >= 5 and set(waits) <= {hangs + 15, hangs + 16, hangs + 17}, f"asked at {asks}: every wait {waits}"
    assert len(answers) > 6 * len(asks) if not hangs else len(answers) > 3 * len(asks)
    for answer in answers:
        assert answer["refresh_state"] == "failed" and answer["live_poll_ms"] == 2000 and answer["bars"][-1]["t"] == at(WED, "10:25")
    assert answers[-1]["live_as_of"] > v.now - 5, "its price is the newest all the while"
    v.silent = False
    asks.clear()
    answers = polls(v, "SPX", "5", v.now + 40, memory)
    assert len(asks) == 1 and answers[-1]["refresh_state"] == "fresh", "once it answers everything is as it was"
    feed(v, "^GSPC", v.now - 2, v.now)
    judge(v, "SPX", "5", index_bars.fetch_index_bars("SPX", "5", 5000))


@pytest.mark.parametrize("value", ["0", "watch"])
def test_L17_without_the_live_price_every_answer_asks_as_before(v, asks, monkeypatch, value):
    monkeypatch.setenv(index_live.SWITCH, value)
    v.now = float(at(WED, "10:24", 50))
    index_bars.fetch_index_bars("SPX", "5", 5000)
    v.silent, v.now = True, float(at(WED, "10:25", 2))
    asks.clear()
    answers = polls(v, "SPX", "5", at(WED, "10:26"))
    assert len(asks) == 2 * len(answers), "in the answer, and once more behind it"


@pytest.mark.parametrize("why, now", [("not proven", at(WED, "15:50")), ("taken off by hand", at(WED, "15:50")), ("the bell", at(WED, "16:00")),
                                      ("no price for over a minute", at(WED, "15:50")), ("the evening", at(WED, "19:00")),
                                      ("no session that day", at(WED + dt.timedelta(3), "12:00"))])
def test_L17_a_chart_without_a_live_price_asks_every_time(v, asks, tmp_path, why, now):
    """Such a chart asks five times in 7.5 seconds when it lacks candles, then every 30: Yahoo must hear each of them, or the last hour
    and a half is missing for half a minute after one failure. That another index has its price changes nothing."""
    feed(v, "^DJI", at(WED, "14:30"), at(WED, "14:37"))
    v.now = float(at(WED, "14:37"))
    index_bars.fetch_index_bars("DJX", "15", 5000)
    v.now, v.silent = float(now), True
    feed(v, "^GSPC", now - 300, now)
    feed(v, "^DJI", now - 300, now - (70 if why.startswith("no price") else 0))
    if why == "not proven":
        index_live._proven.clear()
    if why == "taken off by hand":
        (tmp_path / "_live.off").write_text("")
    assert "live_poll_ms" not in index_bars.fetch_index_bars("DJX", "15", 5000)
    v.now, v.silent = v.now + 1.5, False
    asks.clear()
    bars = index_bars.fetch_index_bars("DJX", "15", 5000)["bars"]
    assert len(asks) == 1 and bars[-1]["t"] == at(WED, "15:45")


def test_L17_no_copy_at_all_asks_every_time_and_other_series_are_not_held_back(v, asks):
    for sym in ("^GSPC", "^NDX"):
        feed(v, sym, v.now - 60, v.now)
    v.silent = True
    assert [index_bars.fetch_index_bars("SPX", "5", 5000)["bars"] for _ in range(3)] == [[], [], []] and len(asks) == 3
    v.silent = False
    KICK("SPX", "15")
    KICK("NDX", "5")
    assert len(asks) == 5, "the same index at another timeframe, another index at the same"
    KICK("SPX", "5")
    assert len(asks) == 5
    v.now += 15
    KICK("SPX", "5")
    assert len(asks) == 6 and "SPX_5" not in index_bars._refresh_failed_at


# ── L18 ──────────────────────────────────────────────────────────────────────
@pytest.fixture
def behind(v, monkeypatch):
    """`v.waited`: the reads of Yahoo an answer waited for. `v.jobs`: those put off behind one, until `v.catch_up()`."""
    real = index_bars._refresh_in_request
    v.waited, v.jobs = [], []
    monkeypatch.setattr(index_bars, "_refresh_in_request", lambda sym, tf, *a: v.waited.append((sym, tf)) or real(sym, tf, *a))
    monkeypatch.setattr(index_bars, "_refresh_gave_up_at", {})
    monkeypatch.setattr(index_bars, "_bg_inflight", set())
    monkeypatch.setattr(index_bars, "_kick_bg_refresh", KICK)
    monkeypatch.setattr(index_bars, "_bg_pool", SimpleNamespace(submit=v.jobs.append))

    def catch_up():
        while v.jobs:
            v.jobs.pop(0)()
    v.catch_up = catch_up
    return v


def stored(v, name, tf, when, until):
    """Yahoo's copy of `when` lies in the store; the index's prices came all the while, until `until`; now it is `until`."""
    cache.invalidate(f"idxbars_{name}_{tf}")
    index_live._minutes.clear()
    v.now = float(when)
    index_bars._refresh(name, tf)
    feed(v, index_bars.INDEX_MAP[name][0], max(when - 1300, at(WED, "09:30") + 1), until)
    v.now = float(until)


@pytest.mark.parametrize("name", NAMES)
@pytest.mark.parametrize("tf", list(TFS))
def test_L18_after_a_candles_end_nobody_waits(behind, name, tf):
    v, step, dice, would = behind, TFS[tf], random.Random(f"{name}{tf}"), 0
    for _ in range(40):
        end = at(WED, "09:30") + step * dice.randint(1, 23400 // step - 1)               # (a candle's end, the day's last one's never)
        when = end - dice.randint(1, min(step - 1, 290))
        until = dice.choice([*(min(end + s, when + 3600) for s in (0, 1, 2, 3, 7, 14, 31, 62, 125, step + 4)), when + 3700, when + 4000])
        until = min(until, at(WED, "15:59", 57))
        stored(v, name, tf, when, until)
        where = f"stored {end - when} s before a candle's end, opened {until - end} s after it"
        late = index_bars._copy_behind_since_saved(cache.get(f"idxbars_{name}_{tf}")["series"], tf, when, v.now)
        wait, old = late or until - when > index_bars.COLD_STALE_S, until - when > min(2 * step, 600)
        answer = index_bars.fetch_index_bars(name, tf, 5000)
        assert v.waited == [(name, tf)] * (wait and old), where
        judge(v, name, tf, answer)
        there = v.now - LATE.get(index_bars.INDEX_MAP[name][0], 40)
        bare = [b["t"] for b in answer["bars"] if not b["v"] and b["t"] <= there]
        assert not wait or len(bare) <= (0 if old else 2), f"{where}: {len(bare)} candles without the volume Yahoo has"
        if not (wait and old):
            assert len(v.jobs) == (late or until - when > index_bars._TTL.get(tf, 300)), where
            would += wait
        v.catch_up()
        v.waited.clear()
        judge(v, name, tf, index_bars.fetch_index_bars(name, tf, 5000))
        assert v.waited == [] and v.jobs == [], where
    # (RUT's and VIX's short candles ended a quarter of an hour ago: only a copy over an hour old is waited for)
    assert would == 0 if name in ("RUT", "VIX") and step < 900 else would > 15, f"{would} of these waited until 2027-01-02"


@pytest.mark.parametrize("tf", ["1", "5", "15"])
@pytest.mark.parametrize("name", ["SPX", "VIX"])
@pytest.mark.parametrize("takes", [0, 3, 20])
def test_L18_an_open_chart_never_stands_still(behind, name, tf, takes):
    """It asks every two seconds; Yahoo takes `takes` seconds for an answer. It is read as often as ever, and nobody waits for it."""
    v, sym, start = behind, index_bars.INDEX_MAP[name][0], at(WED, "13:07", 20)
    stored(v, name, tf, start - 50, start)
    reads = []
    while v.now < start + 2000:
        feed(v, sym, v.now - 2, v.now)
        judge(v, name, tf, index_bars.fetch_index_bars(name, tf, 5000))
        if v.jobs and not reads or v.jobs and reads[-1][1]:
            reads.append([v.now, False])
        if v.jobs and v.now - reads[-1][0] >= takes:
            v.catch_up()
            reads[-1][1] = True
        v.now += 2
    assert v.waited == []
    often = index_bars._TTL.get(tf, 300) if name == "VIX" else min(TFS[tf], index_bars._TTL.get(tf, 300))
    assert 2000 / (often + takes + 4) - 1 <= len(reads) <= 2000 / often + 3, f"Yahoo was read {len(reads)} times"


NO_CARRY = {
    "the switch is off": dict(switch="0"),
    "only watched": dict(switch="watch"),
    "not proven": dict(proven=False),
    "taken off by hand": dict(off=True),
    "the prices stopped over a minute ago": dict(stop=-62),
    "they stopped in the candle now running": dict(stop=30, after=92),
    "the day is over": dict(end="16:00", stop=0),
    "a pause before the candle's end": dict(pause=(-70, -5)),
    "a pause over its end": dict(pause=(-45, 25)),
    "a pause in the candle after it": dict(pause=(20, 95), after=130),
    "the prices began too late": dict(begin=40, after=130),
    "the copy is over two candles old": dict(stored=-570),
    "an ETF in the index's place": dict(proxy=True),
    "the look itself fails": dict(fault=True),
}


@pytest.mark.parametrize("why", list(NO_CARRY))
def test_L18_where_the_price_does_not_carry_it_the_answer_waits_as_before(behind, monkeypatch, tmp_path, caplog, why):
    v, case = behind, NO_CARRY[why]
    end = at(WED, case.get("end", "11:05"))
    after, looks = case.get("after", 40), []
    monkeypatch.setattr(index_live, "_look", lambda look=index_live._look: looks.append(v.now) or look())
    v.now = float(end + case.get("stored", -100))
    index_bars._refresh("SPX", "5")
    begin, stop, (gone, back) = case.get("begin", -2000), case.get("stop", after), case.get("pause", (after, after))
    feed(v, "^GSPC", end + begin, end + min(stop, gone))
    feed(v, "^GSPC", end + back, end + stop)
    v.now = float(end + after)
    monkeypatch.setenv(index_live.SWITCH, case.get("switch", "1"))
    if case.get("proven") is False:
        index_live._proven.clear()
    if case.get("off"):
        (tmp_path / "_live.off").write_text("")
    if case.get("proxy"):
        cache.get("idxbars_SPX_5")["proxy"] = True
    if case.get("fault"):
        monkeypatch.setattr(index_live, "fold", lambda *a: 1 / 0)
    answer = index_bars.fetch_index_bars("SPX", "5", 5000)
    assert v.waited == [("SPX", "5")] and answer["refresh_state"] == "fresh" and v.jobs == []
    assert answer["bars"][-1]["t"] >= end - 300 and ("not looked at" in caplog.text) is (why == "the look itself fails")
    assert bool(looks) is (index_live.mode() == "on"), "with the switch off nobody looks at the files either"


STORED = [-120, 20, 300, 1170, 3300, "07:00", "08:31", "09:05", "09:29", "09:31", "09:40"]     # (seconds after the day before closed; today)
OPENED = [("09:31", 8), ("09:36", 2), ("10:00", 1), ("10:30", 2)]


@pytest.mark.parametrize("silent", [False, True], ids=["Yahoo answers", "Yahoo is silent"])
@pytest.mark.parametrize("tf", list(TFS))
@pytest.mark.parametrize("name", ["SPX", "RUT", "VIX"])
@pytest.mark.parametrize("before, today", [(TUE, WED), (HALF, MON)], ids=["a day", "a half day and a long weekend"])
def test_L18_a_copy_from_before_the_open(behind, monkeypatch, name, tf, silent, before, today):
    """⚰️ 2027-01-02, its reader: RUT's half hours stored at 16:05 and opened at 9:31 the next day had yesterday's last one end where RUT was
    at 15:50, in front of today's, and the page kept it. And VIX's chart lacked the night since the copy was stored. So, for copies of
    the evening before, the night and the first half hour: what was before the open is what it was while every such answer waited, and
    the last candle of the day before is whole or has none of today's behind it."""
    v, sym, step, key, seen = behind, index_bars.INDEX_MAP[name][0], TFS[tf], f"idxbars_{name}_{tf}", set()
    opens, look, copies, said = at(today, "09:30"), index_bars._live_to_now, {}, []
    v.days = (before, today)
    for when in STORED:
        cache.invalidate(key)
        v.now = float(at(today, when) if isinstance(when, str) else closes(before) + when)
        index_bars._refresh(name, tf)
        copies[v.now] = cache.get(key)
    v.silent = silent

    def opened_now(copy, carries):
        monkeypatch.setattr(index_bars, "_live_to_now", carries)
        cache.set(key, copy, ttl=86400)
        index_bars._refresh_gave_up_at.clear(), index_bars._refresh_failed_at.clear()
        index_bars._release(f"{name}_{tf}")                       # (the read behind the answer before this one never came)
        v.waited.clear(), v.jobs.clear(), said.clear()
        return index_bars.fetch_index_bars(name, tf, 5000)["bars"]

    for opened in OPENED:
        v.now = float(at(today, *opened))
        index_live._minutes.clear()
        feed(v, sym, opens + 1, v.now)
        for when, copy in copies.items():
            if when > v.now:
                continue
            new = opened_now(copy, lambda *a: said.append(look(*a)) or said[-1])
            seen.add((bool(v.waited), new[-1]["t"] >= opens))
            if said != [True]:                                    # (not asked, or no: the answer from before)
                old = new
            else:
                assert v.waited == []
                old = opened_now(copy, lambda *a: False)
            where = f"{name} {tf} stored {dt.datetime.fromtimestamp(when, ET):%d. %H:%M:%S}, opened {opened}"
            assert [b for b in new if b["t"] < opens] == [b for b in old if b["t"] < opens], where
            assert [b["t"] for b in new] == [b["t"] for b in old], where
            last = [b for b in new if at(before, "09:30") <= b["t"] < closes(before)][-1]
            if new[-1]["t"] >= opens:
                o, h, l, c = candle(sym, last["t"], closes(before))
                assert last["t"] + step >= closes(before) and (last["o"], last["h"], last["l"], last["c"]) == (o, h, l, c), where
    # {it waited, there is something of today}. With a silent Yahoo a piece of yesterday has nothing of today behind it
    assert seen == ({(False, True), (True, True), (True, False)} if silent else {(False, True), (True, True)})


@pytest.mark.parametrize("name, tf", [("SPX", "1"), ("SPX", "5"), ("NDX", "15"), ("VIX", "30")])
def test_L18_an_hour_without_yahoo(behind, name, tf):
    """Yahoo has gone silent. An open chart never waits for it, however old its copy gets, and it is asked every 15 seconds. Whoever opens
    the chart on an old copy when nobody has asked Yahoo for two minutes waits for its answer: the silence may be over."""
    v, sym, start = behind, index_bars.INDEX_MAP[name][0], at(WED, "13:01", 20)
    stored(v, name, tf, start - 50, start)
    v.silent, asked = True, 0
    while v.now < start + 3600:
        feed(v, sym, v.now - 2, v.now)
        answer = index_bars.fetch_index_bars(name, tf, 5000)
        assert answer["live_as_of"] == told(v.now) and v.waited == []
        asked += len(v.jobs)
        v.catch_up()
        v.now += 2
    assert 3600 / 17 - 20 <= asked <= 3600 / 15 + 1, asked
    feed(v, sym, v.now, v.now + 90)
    v.now += 90
    assert index_bars.fetch_index_bars(name, tf, 5000)["live_as_of"] == told(v.now) and v.waited == []
    v.catch_up()
    feed(v, sym, v.now, v.now + 130)
    v.now += 130
    for _ in range(3):
        assert index_bars.fetch_index_bars(name, tf, 5000)["live_as_of"] == told(v.now) and v.waited == [(name, tf)]
        v.catch_up()


def test_L18_no_copy_at_all(behind):
    v = behind
    cache.invalidate("idxbars_NDX_5")
    feed(v, "^NDX", at(WED, "09:30") + 1, v.now)
    v.waited.clear()
    assert index_bars.fetch_index_bars("NDX", "5", 5000)["bars"] and v.waited == []      # (it reads Yahoo by another way: nothing to lay a price on)


@pytest.mark.parametrize("value, led", [("1", False), ("0", True)])
def test_L18_a_follower_answers_itself_and_tells_the_leader(behind, monkeypatch, value, led):
    """A process that may not ask Yahoo hands a chart that needs it to the leader. Where the price carries the copy it needs nobody."""
    from api.services import bars_api_roles as roles
    v, sent = behind, []
    stored(v, "SPX", "5", at(WED, "11:03"), at(WED, "11:05", 9))
    index_live._save()
    for d in (index_live._minutes, index_live._proven):
        d.clear()
    index_live._state.update(asking=False, read=None, looked=0.0)
    cache.invalidate("idxbars_SPX_5")
    monkeypatch.setenv(index_live.SWITCH, value)
    monkeypatch.setattr(roles, "_role", "follower")
    monkeypatch.setattr(roles, "send_index_refresh", lambda sym, tf: sent.append((sym, tf)))
    if led:
        with pytest.raises(roles.LeaderOnly):
            index_bars.fetch_index_bars("SPX", "5", 5000)
        return
    for _ in range(3):
        answer = index_bars.fetch_index_bars("SPX", "5", 5000)
        judge(v, "SPX", "5", answer)
    assert sent == [("SPX", "5")] * 3 and v.jobs == []                               # (`send_index_refresh` sends one of them)


# ── L19 ──────────────────────────────────────────────
@pytest.mark.parametrize("name, tf", [("SPX", "5"), ("NDX", "15"), ("DJX", "60"), ("SPX", "1")])
@pytest.mark.parametrize("first, drawn", [(0, True), (50, False)])
def test_L19_the_first_candle_of_a_day(v, asks, monkeypatch, name, tf, first, drawn):
    """The copy is from a moment before the session. The live price draws today's first candle when it has it whole, and nobody asks
    Yahoo. When its first price came too late for that, Yahoo is asked, as without it (`index_bars._first_candle`)."""
    monkeypatch.setattr(index_bars, "_opening_asks", {})
    monkeypatch.setattr(index_bars, "REFRESH_WAIT_S", 30.0)
    v.now = float(at(WED, "09:29", 40))
    index_bars.fetch_index_bars(name, tf, 5000)
    asks.clear()
    v.now = float(at(WED, "09:31", 10))                  # Yahoo is 66 seconds late at the most: it has the first four of today
    feed(v, index_bars.INDEX_MAP[name][0], at(WED, "09:30", first), v.now)
    answer = index_bars.fetch_index_bars(name, tf, 5000)
    assert answer["bars"][-1]["t"] >= at(WED, "09:30"), "the chart ends with yesterday"
    assert len(asks) == (0 if drawn else 1) and (not drawn or "live_as_of" in answer)

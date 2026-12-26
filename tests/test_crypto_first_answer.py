"""(2026-12-23) A coin's FIRST chart is complete, and a refresh reads only the days it needs.

Measured signed in on production: a pair nobody was viewing answered from its disk copy, and the refresh landed
0.7-1.6 s later. The first daily chart had no candle for yesterday or today (6 of 6 coins), the first 1-minute chart a
hole of 4-7 minutes. The bars route now waits (on the event loop, bounded) while `catching_up` says a better answer is
about to land. And a 1-minute refresh read 4,252 rows (633 KB) every 20 s per viewed pair; it now reads from the day of
the newest held bar.
"""
import asyncio
import datetime as dt
from types import SimpleNamespace

import pytest

from api import crypto_bars
from api.routers import crypto as route
from api.services import crypto_fmp_live
from api.services import fmp_client as fc

UTC = dt.timezone.utc
PAIR = "BTCUSD"
#: a Tuesday, 15:00:30 New York (EST)
NOW = dt.datetime(2026, 11, 17, 20, 0, 30, tzinfo=UTC).timestamp()


class Clock:
    def __init__(self, now):
        self.now = now

    def __call__(self):
        return self.now


@pytest.fixture(autouse=True)
def setup(monkeypatch, tmp_path):
    from tests.market_intel_breadth_fixtures import install_loopback_only_guard
    refused = install_loopback_only_guard(monkeypatch)
    crypto_bars._reset_for_tests()
    monkeypatch.setenv("CRYPTO_BARS_ENABLED", "1")
    monkeypatch.setattr(crypto_bars, "_DISK_DIR", str(tmp_path / "c"))
    monkeypatch.setattr(crypto_bars, "_ensure_list", lambda: None)
    monkeypatch.setattr(crypto_bars, "_live_watch", lambda pair: None)
    monkeypatch.setattr(crypto_fmp_live, "first_price_due", lambda pair, now=None: False)
    yield
    crypto_bars._reset_for_tests()
    assert refused == []


@pytest.fixture
def clock(monkeypatch):
    c = Clock(NOW)
    monkeypatch.setattr(crypto_bars, "_now", c)
    return c


@pytest.fixture
def jobs(monkeypatch):
    held = []
    monkeypatch.setattr(crypto_bars, "_pool", SimpleNamespace(submit=held.append))
    return held


@pytest.fixture
def vendor(monkeypatch, clock):
    """FMP's 1-minute read: every minute of the window asked (the default depth: 3 New York days), newest first."""
    calls = []

    def read(symbol, interval, frm=None, to=None, *, timeout=None):
        calls.append((interval, frm, to))
        z = crypto_bars._zone()
        now = dt.datetime.fromtimestamp(clock(), z)
        first = dt.date.fromisoformat(frm) if frm else now.date() - dt.timedelta(days=2)
        t = dt.datetime(first.year, first.month, first.day, tzinfo=z).timestamp()
        out = []
        while t <= clock():
            out.append({"date": dt.datetime.fromtimestamp(t, z).strftime("%Y-%m-%d %H:%M:%S"),
                        "open": 10.0, "high": 12.0, "low": 9.0, "close": 11.0, "volume": 1.0})
            t += 60
        return SimpleNamespace(value=out[::-1])
    monkeypatch.setattr(fc, "get_crypto_intraday", read)
    return calls


def hold(tf, saved_at, series):
    key = PAIR if tf == "D" else crypto_bars._ikey(PAIR, tf)
    crypto_bars._istore(key, {"saved_at": saved_at, "series": series}) if tf != "D" else \
        crypto_bars._held.__setitem__(key, {"saved_at": saved_at, "full_at": saved_at, "series": series})
    return key


def minutes(n, end):
    last = int(end) // 60 * 60
    return [{"t": last - 60 * i, "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5, "v": 1.0} for i in range(n)][::-1]


def running(key):
    with crypto_bars._lock:
        crypto_bars._inflight.add(key)


# ── when a wait is worth it ─────────────────────────────────────────────────────────────

def test_an_old_copy_being_reread_is_catching_up(clock):
    running(hold("1", NOW - 600, minutes(50, NOW - 600)))
    assert crypto_bars.catching_up(PAIR, "1") is True


def test_a_daily_copy_from_before_today_is_catching_up(clock):
    running(hold("D", NOW - 86400, [{"t": 0, "o": 1, "h": 1, "l": 1, "c": 1, "v": 1}]))
    assert all(crypto_bars.catching_up(PAIR, tf) for tf in ("D", "W", "M"))


def test_nothing_held_and_the_first_build_running_is_catching_up(clock):
    running(crypto_bars._ikey(PAIR, "5"))
    assert crypto_bars.catching_up(PAIR, "5") is True


def test_the_first_live_price_on_its_way_is_catching_up(clock, monkeypatch):
    hold("1", NOW - 5, minutes(50, NOW))
    monkeypatch.setattr(crypto_fmp_live, "first_price_due", lambda pair, now=None: True)
    assert crypto_bars.catching_up(PAIR, "1") is True


@pytest.mark.parametrize("why,tf,age,run,to", [
    ("a viewed pair's routine refresh, a minute boundary crossed", "1", 40, True, None),
    ("an old copy with no refresh running (the vendor just failed)", "1", 600, False, None),
    ("today's daily copy", "D", 600, True, None),
    ("an hour copy whose hour has not ended", "60", 20, True, None),
    ("a scroll-back read", "1", 600, True, "2026-11-10"),
    ("a timeframe not served", "4h", 600, True, None),
])
def test_CONTROL_nothing_waits_for(clock, why, tf, age, run, to):
    key = hold(tf, NOW - age, minutes(50, NOW - age))
    if run:
        running(key)
    assert crypto_bars.catching_up(PAIR, tf, to) is False, why


# ── the route's wait ────────────────────────────────────────────────────────────────────

async def _run(fn, *args):
    return fn(*args), 1.0


def _answer(*args, **kw):
    return asyncio.run(route.first_answer(_run, *args, **kw))


def test_the_first_answer_is_the_one_after_the_refresh(monkeypatch):
    said = iter(["short", "complete"])
    state = iter([True, True, False])
    monkeypatch.setattr(crypto_bars, "catching_up", lambda *a: next(state))
    assert _answer(lambda *a: next(said), PAIR, "1", 300) == ("complete", 2.0)


def test_CONTROL_a_current_pair_is_answered_once(monkeypatch):
    from types import SimpleNamespace
    calls, now = [], SimpleNamespace(status_code=200)
    monkeypatch.setattr(crypto_bars, "catching_up", lambda *a: False)
    assert _answer(lambda *a: calls.append(a) or now, PAIR, "1", 300) == (now, 1.0)
    assert calls == [(PAIR, "1", 300)]


def test_a_slow_vendor_costs_a_bounded_wait(monkeypatch):
    import time
    monkeypatch.setattr(crypto_bars, "catching_up", lambda *a: True)
    monkeypatch.setattr(crypto_bars, "FIRST_ANSWER_WAIT_S", 0.12)
    t0 = time.monotonic()
    assert _answer(lambda *a: "held", PAIR, "1", 300)[0] == "held"
    assert 0.1 <= time.monotonic() - t0 < 1.0


def test_end_to_end_a_one_minute_chart_has_no_hole_on_its_first_answer(clock, jobs, vendor):
    """The disk copy is 10 minutes old; the refresh it starts lands while the route waits."""
    hold("1", NOW - 600, minutes(500, NOW - 600))

    async def go():
        async def land():
            while not jobs:
                await asyncio.sleep(0.005)
            await asyncio.sleep(0.05)
            jobs.pop()()
        task = asyncio.create_task(land())
        out = await route.first_answer(_run, crypto_bars.serve_bars, PAIR, "1", 100)
        await task
        return out[0]
    status, body = asyncio.run(go())
    ts = [b["t"] for b in body["bars"]]
    assert status == 200 and ts[-1] == int(NOW) // 60 * 60
    assert {b - a for a, b in zip(ts, ts[1:])} == {60}


# ── the first price is waited for once ──────────────────────────────────────────────────

@pytest.mark.parametrize("answer", ["error", "without the pair"])
def test_one_failed_read_ends_the_wait_and_keeps_the_pace(monkeypatch, answer):
    """(review) with FMP failing, every poll of the first 10 seconds was held 0.9 s for a price that was not coming."""
    monkeypatch.undo()
    crypto_fmp_live._reset_for_tests()
    t = Clock(NOW)
    monkeypatch.setattr(crypto_fmp_live, "_now", t)
    monkeypatch.setattr(crypto_fmp_live, "active", lambda: True)
    monkeypatch.setattr(crypto_fmp_live, "_charge", lambda *a, **k: None)
    monkeypatch.setitem(crypto_fmp_live._worker, "thread", "starting")
    crypto_fmp_live._chart[PAIR] = crypto_fmp_live._first[PAIR] = NOW

    def quotes(pairs, timeout=None):
        t.now += 0.3
        if answer == "error":
            raise TimeoutError
        return SimpleNamespace(value=[])
    monkeypatch.setattr(fc, "get_crypto_quotes", quotes)
    try:
        assert crypto_fmp_live.first_price_due(PAIR) is True
        crypto_fmp_live._poll([PAIR], NOW)
        assert crypto_fmp_live.first_price_due(PAIR) is False
        assert crypto_fmp_live.connecting(PAIR) is True                       # the chart still asks quickly
        t.now += 60
        crypto_fmp_live._chart[PAIR] = crypto_fmp_live._first[PAIR] = t.now   # viewed again later: one more try
        assert crypto_fmp_live.first_price_due(PAIR) is True
    finally:
        crypto_fmp_live._reset_for_tests()


# ── a refresh reads the days it needs ───────────────────────────────────────────────────

def test_a_refresh_of_a_held_copy_reads_from_its_newest_day(clock, vendor):
    hold("1", NOW - 600, minutes(50, NOW - 600))
    assert crypto_bars._refresh_intraday(PAIR, "1") is True
    assert vendor == [("1min", "2026-11-17", "2026-11-17")]


def test_just_after_midnight_the_day_before_is_read_again(clock, vendor):
    clock.now = dt.datetime(2026, 11, 18, 5, 3, tzinfo=UTC).timestamp()       # 00:03 New York
    key = hold("1", clock.now - 60, minutes(50, clock.now - 60))
    crypto_bars._held[key]["deep_at"] = clock.now
    crypto_bars._refresh_intraday(PAIR, "1")
    assert vendor == [("1min", "2026-11-17", "2026-11-18")]


def test_the_default_depth_is_read_with_nothing_held_and_again_every_hour(clock, vendor):
    crypto_bars._refresh_intraday(PAIR, "1")
    for _ in range(crypto_bars.DEEP_REREAD_S // 30 + 1):                      # viewed all along: a refresh every 30 s
        clock.now += 30
        crypto_bars._refresh_intraday(PAIR, "1")
    deep = [i for i, c in enumerate(vendor) if c[1] is None]
    assert deep == [0, crypto_bars.DEEP_REREAD_S // 30]


def test_a_copy_that_is_behind_reads_the_tail_first_and_the_deep_read_follows(clock, vendor):
    """(review) reopened 90 minutes later the deep read was due, and it is slower than the wait for it."""
    crypto_bars._refresh_intraday(PAIR, "1")
    clock.now += 5400
    crypto_bars._refresh_intraday(PAIR, "1")
    clock.now += 25
    crypto_bars._refresh_intraday(PAIR, "1")
    clock.now += 25
    crypto_bars._refresh_intraday(PAIR, "1")
    assert [c[1] for c in vendor] == [None, "2026-11-17", None, "2026-11-17"]


def test_the_preload_keeps_when_the_default_depth_was_read(clock, vendor):
    """(review) a preloaded coin's deep read was stamped as done by a tail read, so it never ran."""
    key = crypto_bars._ikey(PAIR, "1")
    assert crypto_bars.preload_intraday(PAIR, "1") == "done"                  # nothing held: the default depth
    assert crypto_bars._load_disk_key(key)["deep_at"] == NOW
    clock.now += 600
    assert crypto_bars.preload_intraday(PAIR, "1") == "done"                  # a top-up is not one
    held = crypto_bars._load_disk_key(key)
    assert (held["deep_at"], held["saved_at"]) == (NOW, NOW + 600)
    assert [c[1] for c in vendor] == [None, "2026-11-17"]


def test_a_copy_that_never_had_a_deep_read_gets_one_once_it_is_current(clock, vendor):
    hold("1", NOW - 600, minutes(50, NOW - 600))                              # as an older build wrote it: no deep_at
    crypto_bars._refresh_intraday(PAIR, "1")
    clock.now += 25
    crypto_bars._refresh_intraday(PAIR, "1")
    clock.now += 25
    crypto_bars._refresh_intraday(PAIR, "1")
    assert [c[1] for c in vendor] == ["2026-11-17", None, "2026-11-17"]


def test_a_copy_too_far_behind_reads_the_default_depth(clock, vendor):
    hold("1", NOW - 5 * 86400, minutes(50, NOW - 5 * 86400))
    crypto_bars._refresh_intraday(PAIR, "1")
    assert vendor == [("1min", None, None)]


def test_the_short_read_leaves_the_same_series_as_the_default_read(clock, vendor):
    crypto_bars._refresh_intraday(PAIR, "1")
    clock.now += 300
    crypto_bars._refresh_intraday(PAIR, "1")
    short = crypto_bars._held[crypto_bars._ikey(PAIR, "1")]["series"]
    crypto_bars._reset_for_tests()
    import shutil
    shutil.rmtree(crypto_bars._DISK_DIR)
    crypto_bars._refresh_intraday(PAIR, "1")
    assert vendor[1][1] and vendor[2][1] is None
    assert short == crypto_bars._held[crypto_bars._ikey(PAIR, "1")]["series"]

"""The most traded tickers of the last session are on stream-ingest's tape all day, ETFs included (2026-12-30).

A ticker's trades run only while a list or a chart holds it, so the first chart of one nobody held was a cold start: 61 of 80
well-known ETFs waited 1.2 to 4.4 s for their running candle, or had none in 4.5 s (live site, in the session). Held from the
start, a first look at one is as quick as a second one. Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio
import threading
from datetime import datetime, timezone

import pytest

from api.services import bar_stream as bs
from api.services import feed_protocol as fp
from api.services import ingest_runtime as ir
from tests.test_stream_ingest_runtime import (MIN, T0, FakeConn, Rig, _env_and_state, bars_in,  # noqa: F401 -- fixture
                                              desired, enc, hello, run_until, until)

FULL = frozenset({"AM", "A", "T"})
WED, THU = "2026-11-11", "2026-11-12"          # T0 is Thursday 09:30 in New York
AFTER_CLOSE = int(datetime(2026, 11, 12, 21, 1, tzinfo=timezone.utc).timestamp() * 1000)      # 16:01
EVENING = int(datetime(2026, 11, 13, 1, 0, tzinfo=timezone.utc).timestamp() * 1000)           # 20:00


def _row(dollars, price=10.0):
    return {"o": price, "h": price, "l": price, "c": price, "v": dollars / price}


class Days:
    """The vendor's day lists, by day; every ask is noted. A day it does not hold: nothing."""

    def __init__(self, **days):
        self.days = {d.replace("_", "-")[1:]: v for d, v in days.items()}
        self.asked: list = []
        self.fail = False

    def __call__(self, day):
        self.asked.append(day)
        assert threading.current_thread().name == "ingest-hold", "asked on the loop that routes every candle"
        if self.fail:
            raise ConnectionError("no answer")
        return self.days.get(day, {})


@pytest.fixture(autouse=True)
def _holding(monkeypatch, _env_and_state):  # noqa: F811 -- the harness's fixture, first
    monkeypatch.setattr(ir, "HOLD_TOP", 2)
    monkeypatch.setenv("STREAM_INGEST_CONNECT", "1")          # a process that opens the vendor's socket


def _rig(days, seeding=False, **kw):
    rig = Rig(seeding=seeding, **kw)
    rig.rt._day_fetcher = days
    return rig


def _tape():
    return {s for s, ch in bs._active_channels.items() if "T" in ch}


async def _start(rig, owners=None, keys=frozenset()):
    c = FakeConn([hello(), desired(1, owners or {}, keys)])
    t = await run_until(c, rig.srv, lambda: rig.rt._keep_next > 0 and not rig.rt._hold_busy)
    return c, t


async def _round(rig, to=None):
    """The clock goes on (a second, or to `to`), and one round of the holding runs, its list included."""
    rig.now[0] = to if to is not None else rig.now[0] + 1_000
    due = rig.rt._now()
    await until(lambda: rig.rt._keep_next > due)
    await until(lambda: not rig.rt._hold_busy)
    rig.now[0] += 1_000                                       # what the list brought is taken up in the round after it
    due = rig.rt._now()
    await until(lambda: rig.rt._keep_next > due)


async def _end(c, t):
    await c.close()
    await asyncio.wait_for(t, 2)


def test_the_most_dollars_come_first_and_only_names_a_chart_can_ask_for():
    day = {"ZZA": _row(5e6), "ZZB": _row(9e6, price=300.0), "ZZC": _row(7e6, price=0.5), "ZZD.B": _row(6e6),
           "ZZE.WS": _row(8e6), "ZZFpA": _row(8e6), "ZZG": {"c": None, "v": 5e9}, "ZZH": {"c": 10.0, "v": None},
           "ZZI": {"c": 0.0, "v": 5e9}, "ZZJ": {"c": -1.0, "v": -5e9}, "ZZK": {}}
    assert ir.most_traded(day, 10) == ["ZZB", "ZZC", "ZZD-B", "ZZA"]          # a class share as the app spells it
    assert ir.most_traded(day, 2) == ["ZZB", "ZZC"]
    assert ir.most_traded({"ZZB": _row(1e6), "ZZA": _row(1e6)}, 1) == ["ZZA"]  # equal: always the same one
    assert ir.most_traded(day, 0) == [] and ir.most_traded({}, 5) == []


def test_a_first_look_at_a_ticker_nobody_held_finds_its_running_candle():
    days = Days(d2026_11_11={"ZZA": _row(9e6), "ZZB": _row(8e6), "ZZC": _row(1e6)})
    vendor = threading.Event()                                # its answer to a chart's start does not come in this test
    rig = _rig(days, seeding=True, trades=lambda s, a, b: vendor.wait(3) and [])

    async def go():
        c, t = await _start(rig)
        await _round(rig)
        assert _tape() == {"ZZA", "ZZB"} and days.asked == [WED]
        assert rig.rt.status()["held"]["most_traded"] == 2 and rig.rt.status()["held"]["most_traded_day"] == WED
        for s, p in (("ZZA", 20.0), ("ZZC", 5.0)):            # the feed: ZZA is on the tape, ZZC is not
            if s in _tape():
                rig.trade(s, T0 + 20_000, p)
                rig.trade(s, T0 + MIN + 1_000, p + 1, 10)
                rig.trade(s, T0 + MIN + 2_000, p + 2, 20)
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"bars": {"ZZA": FULL, "ZZC": FULL}},
                                        keys_add=frozenset({("ZZA", "1"), ("ZZC", "1")}))))
        await until(lambda: [u for u in bars_in(c, ("ZZA", "1")) if u.bar["t"] == T0 + MIN])
        b = [u.bar for u in bars_in(c, ("ZZA", "1")) if u.bar["t"] == T0 + MIN][-1]
        assert (b["o"], b["h"], b["l"], b["c"], b["v"]) == (21.0, 22.0, 21.0, 22.0, 30)
        assert not bars_in(c, ("ZZC", "1"))                   # nobody held it: its trades begin with the chart
        vendor.set()
        await _end(c, t)
        await rig.rt.stop_reader()
    asyncio.run(go())


def test_one_list_a_session_and_a_newer_one_only_while_the_market_sleeps():
    days = Days(d2026_11_11={"ZZA": _row(9e6), "ZZB": _row(8e6)}, d2026_11_12={"ZZB": _row(9e6), "ZZD": _row(8e6)})
    rig = _rig(days)

    async def go():
        c, t = await _start(rig, {"bars": {"ZZA": FULL}}, frozenset({("ZZA", "1")}))
        for _ in range(4):
            await _round(rig)
        assert _tape() == {"ZZA", "ZZB"} and days.asked == [WED]
        await _round(rig, AFTER_CLOSE)                        # Thursday's list exists, people still trade
        assert days.asked == [WED] and _tape() == {"ZZA", "ZZB"}
        await _round(rig, EVENING)
        assert days.asked == [WED, THU]
        assert _tape() == {"ZZA", "ZZB", "ZZD"}, "a ticker on a chart left the tape with the list"
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"bars": {"ZZA": frozenset()}}, keys_remove=frozenset({("ZZA", "1")}))))
        await until(lambda: _tape() == {"ZZB", "ZZD"})        # nobody's any more, and not of the list
        await _round(rig)
        await _round(rig, rig.now[0] + int(ir.HOLD_RETRY_S * 1000))      # the night goes on: this session's list is here
        assert days.asked == [WED, THU]
        await _end(c, t)
    asyncio.run(go())


def test_without_a_list_what_is_held_stays_and_it_is_asked_for_again():
    days = Days(d2026_11_11={"ZZA": _row(9e6)})
    rig = _rig(days)

    async def go():
        days.fail = True
        c, t = await _start(rig)
        for _ in range(3):
            await _round(rig)
        assert days.asked == [WED] and _tape() == set() and rig.rt.counters["hold_errors"] == 1
        days.fail = False
        await _round(rig, rig.now[0] + int(ir.HOLD_RETRY_S * 1000))      # in the session too: there is none yet
        assert days.asked == [WED, WED] and _tape() == {"ZZA"}
        await _round(rig, EVENING)                            # Thursday's comes back empty
        assert days.asked == [WED, WED, THU] and _tape() == {"ZZA"} and rig.rt.counters["hold_empty"] == 1
        assert rig.rt.status()["held"]["most_traded_day"] == WED
        for _ in range(3):
            await _round(rig)
        assert days.asked == [WED, WED, THU]
        await _end(c, t)
    asyncio.run(go())


def test_a_list_less_than_half_its_size_is_not_taken(monkeypatch):
    """The vendor's day list while it is still being written: taken, it would let go of most of what is held until the next evening."""
    monkeypatch.setattr(ir, "HOLD_TOP", 4)
    whole = {s: _row(d) for s, d in (("ZZA", 9e6), ("ZZB", 8e6), ("ZZC", 7e6), ("ZZD", 6e6))}
    days = Days(d2026_11_11=whole, d2026_11_12={"ZZE": _row(9e6)})
    rig = _rig(days)

    async def go():
        c, t = await _start(rig)
        await _round(rig)
        assert _tape() == set(whole)
        await _round(rig, EVENING)
        assert days.asked == [WED, THU] and _tape() == set(whole) and rig.rt.counters["hold_empty"] == 1
        assert rig.rt.status()["held"]["most_traded_day"] == WED
        days.days[THU] = {"ZZE": _row(9e6), "ZZF": _row(8e6)}  # half of it is enough (a short day, a small market)
        await _round(rig, rig.now[0] + int(ir.HOLD_RETRY_S * 1000))
        assert days.asked == [WED, THU, THU] and _tape() == {"ZZE", "ZZF"}
        await _end(c, t)
    asyncio.run(go())


@pytest.mark.parametrize("at_once", ["1", "0"])
def test_after_a_break_of_the_feed_what_is_held_without_a_chart_starts_over_whatever_the_switch(monkeypatch, at_once):
    """INGEST_FIRST_CANDLE_AT_ONCE_ENABLED=0 leaves a listed name as it was before that switch; the names this process holds on its own
    did not exist then, and nothing else starts them over."""
    monkeypatch.setenv("INGEST_FIRST_CANDLE_AT_ONCE_ENABLED", at_once)
    monkeypatch.setattr(ir, "CHART_KEEP_S", 1e9)
    vendor = threading.Event()                                # its answer to a chart's start does not come in this test
    rig = _rig(Days(d2026_11_11={"ZZA": _row(9e6)}), seeding=True, trades=lambda s, a, b: vendor.wait(3) and [])

    async def go():
        c, t = await _start(rig, {"bars": {"ZZB": FULL}, "massive_price_feed": {"ZZC": FULL}}, frozenset({("ZZB", "1")}))
        await _round(rig)
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"bars": {"ZZB": frozenset()}}, keys_remove=frozenset({("ZZB", "1")}))))
        await until(lambda: ("ZZB", "1") not in rig.rt._key_routes)
        await _round(rig)
        assert _tape() == {"ZZA", "ZZB", "ZZC"}                # the list's, a chart's of a while ago, a member's list
        for s in _tape():
            rig.trade(s, rig.now[0], 10.0, 10)
        assert {s for s in _tape() if rig.rt.bc.trades_flowing(s)} == _tape()
        rig.now[0] += 8_000
        rig.rt._on_vendor_connected(2)
        over = {s for s in _tape() if not rig.rt.bc.trades_flowing(s)}      # until its next trade nothing is known of its minute
        assert over == ({"ZZA", "ZZB", "ZZC"} if at_once == "1" else {"ZZA", "ZZB"})
        vendor.set()
        await _end(c, t)
        await rig.rt.stop_reader()
    asyncio.run(go())


@pytest.mark.parametrize("why", ["INGEST_HOLD_TOP=0", "no vendor socket here"])
def test_nothing_is_held_and_nothing_asked(monkeypatch, why):
    if why == "INGEST_HOLD_TOP=0":
        monkeypatch.setattr(ir, "HOLD_TOP", 0)
    else:
        monkeypatch.delenv("STREAM_INGEST_CONNECT")
    days = Days(d2026_11_11={"ZZA": _row(9e6)})
    rig = _rig(days)

    async def go():
        c, t = await _start(rig)
        for _ in range(3):
            await _round(rig)
        assert days.asked == [] and _tape() == set() and ir.KEEP_CLIENT not in rig.srv.union.clients()
        await _end(c, t)
    asyncio.run(go())


def test_a_charted_ticker_of_the_list_keeps_its_trades_when_either_lets_go(monkeypatch):
    monkeypatch.setattr(ir, "CHART_KEEP_S", 60.0)
    days = Days(d2026_11_11={"ZZA": _row(9e6)}, d2026_11_12={"ZZD": _row(9e6)})
    rig = _rig(days)

    async def go():
        c, t = await _start(rig, {"bars": {"ZZA": FULL}}, frozenset({("ZZA", "1")}))
        await _round(rig)
        restarts = []
        real = rig.rt._restart_coverage
        rig.rt._restart_coverage = lambda sym, **kw: (restarts.append(sym), real(sym, **kw))
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"bars": {"ZZA": frozenset()}}, keys_remove=frozenset({("ZZA", "1")}))))
        await until(lambda: ("ZZA", "1") not in rig.rt._key_routes)
        await _round(rig, rig.now[0] + 61_000)                # its time after the chart is over: the list still holds it
        assert rig.rt.status()["held"]["kept_after_chart"] == 0 and _tape() == {"ZZA"} and restarts == []
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=2, owners={"bars": {"ZZA": FULL}}, keys_add=frozenset({("ZZA", "1")}))))
        await until(lambda: ("ZZA", "1") in rig.rt._key_routes)
        await _round(rig)
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=3, owners={"bars": {"ZZA": frozenset()}}, keys_remove=frozenset({("ZZA", "1")}))))
        await until(lambda: ("ZZA", "1") not in rig.rt._key_routes)
        monkeypatch.setattr(ir, "CHART_KEEP_S", 1e9)
        await _round(rig, EVENING)                            # the list lets go of it: its last chart still holds it
        assert _tape() == {"ZZA", "ZZD"} and restarts == ["ZZD"]
        await _end(c, t)
    asyncio.run(go())


class Lag:
    """bar_stream's count of the last minute: how many trades, and how late nine in ten of them were handled at most."""

    def __init__(self, monkeypatch):
        self.minute, self.n, self.p90 = 0, 50_000, 250
        monkeypatch.setattr(bs, "_ingest_status", self)

    def __call__(self):
        return {"minute_start": self.minute, "last_minute": {"trade_lag_ms": {"n": self.n, "p90": self.p90 if self.n else None}}}

    async def pass_(self, rig, p90, n=50_000):
        """One more minute, over several rounds: it counts once."""
        self.minute, self.p90, self.n = self.minute + 60, p90, n
        for _ in range(3):
            await _round(rig)


def test_when_the_feed_falls_behind_the_held_tickers_are_let_go_without_a_restart(monkeypatch):
    lag = Lag(monkeypatch)
    days = Days(d2026_11_11={"ZZA": _row(9e6), "ZZB": _row(8e6)}, d2026_11_12={"ZZB": _row(9e6)})
    rig = _rig(days)

    async def go():
        c, t = await _start(rig, {"bars": {"ZZA": FULL}}, frozenset({("ZZA", "1")}))
        await _round(rig)
        for p90, n in ((2_000, 50_000), (250, 50_000), (2_000, 50_000), (1_000, 50_000), (None, 0), (5_000, 999), (3_000, 50_000)):
            await lag.pass_(rig, p90, n)                      # never two late minutes with enough trades in a row
        assert _tape() == {"ZZA", "ZZB"} and rig.rt.counters["hold_let_go"] == 0
        await lag.pass_(rig, 2_000)                           # the second one in a row
        assert _tape() == {"ZZA"}, "only what a member looks at stays"
        assert rig.rt.counters["hold_let_go"] == 1 and rig.rt.status()["held"]["most_traded"] == 0
        for _ in range(3):
            await lag.pass_(rig, 250)
        await _round(rig, AFTER_CLOSE)
        assert _tape() == {"ZZA"} and days.asked == [WED], "taken up again in the same session"
        await _round(rig, EVENING)
        assert _tape() == {"ZZA", "ZZB"} and days.asked == [WED, THU]
        await _end(c, t)
    asyncio.run(go())

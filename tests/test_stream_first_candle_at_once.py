"""A chart's first live candle waits for nothing that stream-ingest holds already (2026-12-30).

A member: "every time i switch to new chart on intraday timeframe there is a little lag in loading the current price and correct
current candle". Measured on the live site in the session: 16 names an open watchlist held had the running candle 1,075-1,115 ms
after the connection stood on their FIRST chart, and 9-23 ms after it on the second. Two waits, both without a reason since the
broadcaster only derives a bucket it holds whole (Coverage, 2026-11-23):
  * the vendor's allowance (SEED_LAG_S) was slept from the chart's request, not from the first live trade it is for;
  * a running candle that WAS whole was withheld until the first seed landed.
What must still wait does: a bucket the name's trades began in, and one with a hole after a break of the vendor's feed.

Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio
import bisect
import random
import threading

import pytest

from api.services import feed_protocol as fp
from api.services import ingest_runtime as ir
from tests.test_stream_ingest_runtime import (MIN, T0, FakeConn, Rig, _env_and_state, bars_in,  # noqa: F401 -- fixture
                                              desired, enc, hello, run_until, until)

FULL = frozenset({"AM", "A", "T"})
LAG = 1.0       # the vendor's allowance in these tests: the real one
SOON = 0.5      # "without the allowance", with room for a slow machine


@pytest.fixture(autouse=True)
def _real_allowance(monkeypatch, _env_and_state):  # noqa: F811 -- the harness's fixture, first
    monkeypatch.setattr(ir, "SEED_LAG_S", LAG)
    monkeypatch.setattr(ir, "SEED_WAIT_T_S", 5.0)
    monkeypatch.delenv("INGEST_FIRST_CANDLE_AT_ONCE_ENABLED", raising=False)


class Vendor:
    """The vendor's tape and minute bars, by symbol. `gate`: its trades answer waits until it is set."""

    def __init__(self, open_=True):
        self.tape: dict = {}
        self.asked: list = []          # (symbol, from, to) of every trades request, and when
        self.gate = threading.Event()
        if open_:
            self.gate.set()
        self.now = None

    def add(self, sym, t, p, s=100, c=()):
        self.tape.setdefault(sym, []).append((t, p, s, list(c)))

    def bars(self, sym):
        """Its 1-minute bars of every minute that is over (what /v2/aggs answers)."""
        out, now = {}, self.now[0]
        for t, p, s, _ in sorted(self.tape.get(sym, [])):
            m = t // MIN * MIN
            if m + MIN > now:
                continue
            b = out.setdefault(m, {"t": m, "o": p, "h": p, "l": p, "c": p, "v": 0})
            b["h"], b["l"], b["c"], b["v"] = max(b["h"], p), min(b["l"], p), p, b["v"] + s
        return [out[m] for m in sorted(out)]

    def trades(self, sym, a, b):
        self.asked.append((sym, a, b))
        self.gate.wait(3)
        return sorted(r for r in self.tape.get(sym, []) if a <= r[0] < b)

    def probe(self, sym, at):
        return any(r[0] >= at for r in self.tape.get(sym, []))


def _rig(vendor):
    rig = Rig(seeding=True, fetcher=vendor.bars, trades=vendor.trades, probe=vendor.probe)
    vendor.now = rig.now

    def trade(sym, t, p, s=100):
        """One trade of the market while the feed carries `sym`: on the tape, and to the reader."""
        rig.now[0] = max(rig.now[0], t)
        vendor.add(sym, t, p, s)
        rig.rt.on_bar(sym, {"t": t, "p": p, "s": s, "c": []}, "T")
    rig.trade = trade
    return rig


LISTED = {"quotes": {"ZZA": FULL}}                     # an open watchlist holds the name's trades


def _chart(seq, *keys, sym="ZZA"):
    """A member opens `sym` on these timeframes: what the pod sends."""
    return enc(fp.Patch(gen=1, seq=seq, owners={"bars": {sym: FULL}}, keys_add=frozenset((sym, k) for k in keys)))


def _of(c, key, t, sym="ZZA"):
    return [u.bar for u in bars_in(c, (sym, key)) if u.bar["t"] == t]


def ohlcv(b):
    return (b["o"], b["h"], b["l"], b["c"], b["v"])


async def _listed(rig):
    """A pod whose member has the name in an open list; the feed's first trade of it is at 09:30:20."""
    c = FakeConn([hello(), desired(1, LISTED, frozenset())])
    t = await run_until(c, rig.srv, lambda: "ZZA" in rig.rt._interest)
    rig.trade("ZZA", T0 + 20_000, 10.0, 7)
    return c, t


async def _close(rig, c, t):
    await c.close()
    await asyncio.wait_for(t, 2)
    await rig.rt.stop_reader()


# ── a whole candle is not withheld ───────────────────────────────────────────

def test_a_listed_names_running_minute_is_there_with_its_first_chart():
    """The minute began after the name's trades did: it is whole, and no vendor answer is needed for it."""
    v = Vendor(open_=False)                            # the seed cannot land
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)
        rig.trade("ZZA", T0 + MIN + 1_000, 11.0, 100)
        rig.trade("ZZA", T0 + MIN + 9_000, 12.5, 20)
        rig.trade("ZZA", T0 + MIN + 12_000, 10.5, 30)
        c.inbox.put_nowait(_chart(1, "1"))
        await until(lambda: _of(c, "1", T0 + MIN))
        assert ohlcv(_of(c, "1", T0 + MIN)[0]) == (11.0, 12.5, 10.5, 10.5, 150)
        rig.trade("ZZA", T0 + MIN + 13_000, 13.0, 5)   # and the trades after it, live
        rig.flush_timers()
        await until(lambda: _of(c, "1", T0 + MIN)[-1]["c"] == 13.0)
        assert ohlcv(_of(c, "1", T0 + MIN)[-1]) == (11.0, 13.0, 10.5, 13.0, 155)
        assert rig.rt.counters["seeds_applied"] == 0 and rig.rt.counters["bars_held_for_seed"] == 0
        # the seed lands: the same candle
        v.gate.set()
        await until(lambda: rig.rt.counters["seeds_applied"] == 1)
        await asyncio.sleep(0.05)
        assert {ohlcv(b) for b in _of(c, "1", T0 + MIN)} == {(11.0, 12.5, 10.5, 10.5, 150), (11.0, 13.0, 10.5, 13.0, 155)}
        await _close(rig, c, t)
    asyncio.run(go())


def test_the_candle_the_names_trades_began_in_still_waits():
    """The list was opened 20 s into 09:30: that minute's first trades came before it, and so did the five minutes' own. Neither
    is sent until the vendor's trades from before the first live one are in; then it is exact."""
    v = Vendor(open_=False)
    v.add("ZZA", T0 + 3_000, 5.0, 1_000)               # before the list was open: only the vendor's tape has it
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)
        rig.trade("ZZA", T0 + 30_000, 10.2, 3)
        c.inbox.put_nowait(_chart(1, "1", "5"))
        await until(lambda: v.asked)
        rig.trade("ZZA", T0 + 31_000, 10.3, 4)
        rig.flush_timers()
        await asyncio.sleep(0.1)
        assert not bars_in(c, ("ZZA", "1")) and not bars_in(c, ("ZZA", "5")), "a candle without its first trades was sent"
        v.gate.set()
        await until(lambda: _of(c, "1", T0) and _of(c, "5", T0))
        for key in ("1", "5"):
            assert {ohlcv(b) for b in _of(c, key, T0)} == {(5.0, 10.3, 5.0, 10.3, 1_014)}, key
        await _close(rig, c, t)
    asyncio.run(go())


def test_five_minutes_with_a_cut_minute_wait_while_the_running_minute_goes_out():
    """One chart, two timeframes: 09:31 is whole, 09:30-09:34 is not. Each is judged for itself."""
    v = Vendor(open_=False)
    v.add("ZZA", T0 + 3_000, 5.0, 1_000)
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)
        rig.trade("ZZA", T0 + MIN + 1_000, 11.0, 100)
        c.inbox.put_nowait(_chart(1, "1", "5"))
        await until(lambda: _of(c, "1", T0 + MIN))
        await asyncio.sleep(0.05)
        assert not bars_in(c, ("ZZA", "5")) and not _of(c, "1", T0), "09:30 has lost its first trades"
        v.gate.set()
        await until(lambda: _of(c, "5", T0))
        assert {ohlcv(b) for b in _of(c, "5", T0)} == {(5.0, 11.0, 5.0, 11.0, 1_107)}
        assert {ohlcv(b) for b in _of(c, "1", T0 + MIN)} == {(11.0, 11.0, 11.0, 11.0, 100)}
        await _close(rig, c, t)
    asyncio.run(go())


def test_switched_off_the_whole_candle_waits_for_the_seed_as_before(monkeypatch):
    monkeypatch.setenv("INGEST_FIRST_CANDLE_AT_ONCE_ENABLED", "0")
    v = Vendor(open_=False)
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)
        rig.trade("ZZA", T0 + MIN + 1_000, 11.0, 100)
        rig.now[0] += 5_000                            # the first live trade is long ago: the allowance is slept all the same
        c.inbox.put_nowait(_chart(1, "1"))
        await until(lambda: ("ZZA", "1") in rig.rt._key_routes)
        await asyncio.sleep(SOON)
        assert not v.asked, "switched off, the allowance runs from the chart's request"
        rig.trade("ZZA", T0 + MIN + 2_000, 11.5, 1)
        rig.flush_timers()
        await asyncio.sleep(0.05)
        assert not bars_in(c, ("ZZA", "1")) and rig.rt.counters["bars_held_for_seed"] >= 1
        v.gate.set()
        await until(lambda: _of(c, "1", T0 + MIN))
        await _close(rig, c, t)
    asyncio.run(go())


# ── the vendor's allowance runs from the first live trade ────────────────────

async def _waited(rig, sym="ZZA"):
    loop = asyncio.get_running_loop()
    t0 = loop.time()
    await rig.rt._await_trades_flowing(sym, rig.rt._seed_gen.get(sym, 0))
    return loop.time() - t0


def test_a_listed_names_first_chart_asks_the_vendor_at_once():
    """An hour's candle that began before the list was opened needs the vendor: it is asked with the chart, not a second later."""
    v = Vendor()
    v.add("ZZA", T0 + 3_000, 5.0, 1_000)
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)
        rig.trade("ZZA", T0 + MIN + 1_000, 11.0, 100)
        t0 = asyncio.get_running_loop().time()
        c.inbox.put_nowait(_chart(1, "60"))
        await until(lambda: _of(c, "60", T0), timeout=5.0)
        assert asyncio.get_running_loop().time() - t0 < SOON
        assert ohlcv(_of(c, "60", T0)[0]) == (5.0, 11.0, 5.0, 11.0, 1_107)
        await _close(rig, c, t)
    asyncio.run(go())


@pytest.mark.parametrize("ago_ms, waits", [(200, 0.8), (700, 0.3), (1_000, 0.0), (90_000, 0.0)])
def test_the_allowance_is_what_is_left_of_it(ago_ms, waits):
    v = Vendor()
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)                      # the first live trade: 09:30:20
        rig.now[0] = T0 + 20_000 + ago_ms
        took = await _waited(rig)
        assert waits - 0.02 <= took < waits + 0.25
        await _close(rig, c, t)
    asyncio.run(go())


def test_a_first_trade_stamped_ahead_of_this_clock_never_waits_longer_than_the_allowance():
    v = Vendor()
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)
        rig.now[0] = T0 + 5_000                        # this clock is 15 s behind the trade's stamp
        took = await _waited(rig)
        assert LAG - 0.02 <= took < LAG + 0.25
        await _close(rig, c, t)
    asyncio.run(go())


def test_a_name_whose_trades_begin_with_its_chart_waits_the_whole_allowance():
    """Nobody held it: its first live trade is seconds newer than anything the vendor's tape is known to hold."""
    v = Vendor()
    rig = _rig(v)

    async def go():
        c = FakeConn([hello(), desired(1, {"bars": {"ZZA": FULL}}, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        await asyncio.sleep(0.05)
        rig.trade("ZZA", T0 + 30_000, 6.0, 10)
        rig.now[0] = T0 + 40_000                       # (this clock says ten seconds have passed: they have not for this wait)
        t0 = asyncio.get_running_loop().time()
        await until(lambda: v.asked, timeout=5.0)
        assert LAG - 0.1 <= asyncio.get_running_loop().time() - t0 < LAG + 0.4
        await _close(rig, c, t)
    asyncio.run(go())


def test_the_minute_before_must_be_settled_whoever_held_the_name():
    """The name's trades began 0.3 s into a minute, the chart comes 1.2 s later: the vendor's bar of the minute before is believed
    2 s after that minute ended, as ever."""
    v = Vendor()
    rig = _rig(v)

    async def go():
        c = FakeConn([hello(), desired(1, LISTED, frozenset())])
        t = await run_until(c, rig.srv, lambda: "ZZA" in rig.rt._interest)
        rig.now[0] = T0 + MIN
        rig.trade("ZZA", T0 + MIN + 300, 10.0, 7)
        rig.now[0] = T0 + MIN + 1_500
        took = await _waited(rig)
        assert 0.5 - 0.02 <= took < 0.5 + 0.25
        await _close(rig, c, t)
    asyncio.run(go())


# ── a break of the vendor's feed ─────────────────────────────────────────────

def test_after_a_break_of_the_feed_a_listed_names_minute_with_the_hole_waits():
    """The vendor's connection was away for some seconds of 09:32: the name was on a list, without a chart. Its running minute
    lacks what traded meanwhile, so its first chart gets it from the vendor's tape; the next minute is whole again."""
    v = Vendor(open_=False)
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)
        rig.trade("ZZA", T0 + 2 * MIN + 1_000, 11.0, 100)
        v.add("ZZA", T0 + 2 * MIN + 5_000, 20.0, 5_000)          # nobody heard it
        rig.now[0] = T0 + 2 * MIN + 8_000
        rig.rt._on_vendor_connected(2)
        rig.trade("ZZA", T0 + 2 * MIN + 9_000, 12.0, 10)
        rig.trade("ZZA", T0 + 2 * MIN + 11_000, 12.1, 10)
        c.inbox.put_nowait(_chart(1, "1"))
        await until(lambda: v.asked)
        await asyncio.sleep(0.05)
        assert not _of(c, "1", T0 + 2 * MIN), "a candle without the trades of the break was sent"
        v.gate.set()
        await until(lambda: _of(c, "1", T0 + 2 * MIN))
        assert {ohlcv(b) for b in _of(c, "1", T0 + 2 * MIN)} == {(11.0, 20.0, 11.0, 12.1, 5_120)}
        await _close(rig, c, t)
    asyncio.run(go())


def test_a_minute_after_the_break_is_whole_at_once():
    v = Vendor(open_=False)
    rig = _rig(v)

    async def go():
        c, t = await _listed(rig)
        rig.now[0] = T0 + 2 * MIN + 8_000
        rig.rt._on_vendor_connected(2)
        rig.trade("ZZA", T0 + 2 * MIN + 9_000, 12.0, 10)
        rig.trade("ZZA", T0 + 3 * MIN + 2_000, 12.5, 10)
        c.inbox.put_nowait(_chart(1, "1"))
        await until(lambda: _of(c, "1", T0 + 3 * MIN))
        assert rig.rt.counters["seeds_applied"] == 0 and not _of(c, "1", T0 + 2 * MIN)
        await _close(rig, c, t)
    asyncio.run(go())


def test_switched_off_a_break_of_the_feed_leaves_a_listed_name_as_it_was(monkeypatch):
    monkeypatch.setenv("INGEST_FIRST_CANDLE_AT_ONCE_ENABLED", "0")
    rig = _rig(Vendor())

    async def go():
        c, t = await _listed(rig)
        before = rig.rt.bc.gap_window("ZZA")
        rig.now[0] = T0 + 2 * MIN
        rig.rt._on_vendor_connected(2)
        assert rig.rt.bc.trades_flowing("ZZA") and rig.rt.bc.gap_window("ZZA") == before
        await _close(rig, c, t)
    asyncio.run(go())


# ── whatever goes out is whole ───────────────────────────────────────────────

def test_every_candle_of_240_names_is_the_one_an_all_day_watcher_holds():
    """240 names, each put on a list at some moment, on a chart at a later one, its trades random: every candle the chart is sent,
    before the seed or after it, equals the one built from ALL trades of its bucket up to that candle's own last trade."""
    rnd = random.Random(1230)
    v = Vendor()
    rig = _rig(v)
    names = [f"ZZ{i:03d}" for i in range(240)]
    keys = ("1", "5", "15")
    span = {"1": MIN, "5": 5 * MIN, "15": 15 * MIN}
    listed = {s: T0 + rnd.randrange(0, 12 * MIN) for s in names}
    charted = {s: listed[s] + rnd.choice((0, 300, 1_500, 20_000, 70_000, 6 * MIN)) for s in names}
    every = {s: rnd.choice((1_500, 4_000, 12_000, 40_000)) for s in names}
    end = T0 + 18 * MIN
    events = []
    for s in names:
        t = T0 + rnd.randrange(0, every[s])
        while t < end:
            events.append((t, 1, s))
            t += 1 + int(rnd.expovariate(1 / every[s]))
        events.append((listed[s], 0, s))
        events.append((charted[s], 0, s + "+"))
    events.sort()
    price = {s: 50.0 for s in names}

    async def go():
        c = FakeConn([hello(), desired(1, {"volume": {"ZZZ": frozenset({"AM"})}}, frozenset())])
        task = await run_until(c, rig.srv, lambda: rig.rt._routes)
        on, seq = set(), 0
        for i, (t, kind, s) in enumerate(events):
            rig.now[0] = max(rig.now[0], t)
            if kind == 1:
                price[s] = round(price[s] + rnd.choice((-0.03, -0.01, 0, 0.01, 0.02)), 2)
                size = rnd.choice((1, 10, 100, 300))
                v.add(s, t, price[s], size)
                if s in on:
                    rig.rt.on_bar(s, {"t": t, "p": price[s], "s": size, "c": []}, "T")
            else:
                seq += 1
                sym = s.rstrip("+")
                if s.endswith("+"):
                    c.inbox.put_nowait(_chart(seq, *keys, sym=sym))
                else:
                    c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=seq, owners={"quotes": {sym: FULL}})))
                want = seq
                await until(lambda: rig.srv.union._clients["web-1"].patch_seq == want)
                on.add(sym)
            if i % 50 == 0:
                rig.flush_timers()
                await asyncio.sleep(0)
        rig.flush_timers()
        await asyncio.sleep(LAG + 0.6)
        await _close(rig, c, task)
        return c
    c = asyncio.run(go())
    checked, before, wrong = 0, 0, []
    first = {}
    at = {s: [r[0] for r in v.tape[s]] for s in names}
    for u in (u for b in c.sent for u in b.bars):
        bar = u.bar
        if bar.get("trade_ts") is None:
            continue                                   # built from the vendor's minute bars alone
        a, z = bar["t"], min(bar["t"] + span[u.key] - 1, bar["trade_ts"])
        rows = v.tape[u.sym][bisect.bisect_left(at[u.sym], a):bisect.bisect_right(at[u.sym], z)]
        ps = [r[1] for r in rows]
        truth = (ps[0], max(ps), min(ps), ps[-1], sum(r[2] for r in rows))
        checked += 1
        if ohlcv(bar) != truth:
            wrong.append((u.sym, u.key, bar, truth))
        if not bar.get("final") and (u.sym, u.key) not in first:
            first[(u.sym, u.key)] = bar
            before += a >= (listed[u.sym] // MIN + 1) * MIN
    assert not wrong, (len(wrong), wrong[:3])
    # (not vacuous: hundreds of first candles, and most of them began after the list was opened)
    assert checked > 5_000 and len(first) > 600 and before > 200, (checked, len(first), before)

"""A name whose trades were given up and are asked for again within seconds (2026-12-31).

A chart is opened, left within a second and opened again, or kept on the tape just after it was left (CHART_KEEP_EVERY_S).
In between the vendor sends nothing. The running minute's missing trades are fetched from its tape, up to the first trade of
the new subscription (Coverage, 2026-11-23). But trades of the OLD one may still wait here, and the first of those was taken
for it: the trades of the pause were fetched by nobody, and the running candle lacked them until the minute's own bar.
So what is stamped before the second asking, or just after it, is not the new flow.

Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio

import pytest

from api.services import bar_stream as bs
from api.services import feed_protocol as fp
from api.services import ingest_runtime as ir
from tests.test_stream_first_candle_at_once import FULL, Vendor, _close, _of, _rig, ohlcv
from tests.test_stream_ingest_runtime import (MIN, T0, FakeConn, _env_and_state,  # noqa: F401 -- fixture
                                              desired, enc, hello, run_until, until)

KEY = frozenset({("ZZA", "1")})


def _chart(seq, open_):
    return enc(fp.Patch(gen=1, seq=seq, owners={"bars": {"ZZA": FULL if open_ else frozenset()}},
                        keys_add=KEY if open_ else frozenset(), keys_remove=frozenset() if open_ else KEY))


class Day:
    """The market's trades of ZZA: each on the vendor's tape, and to us only what the vendor sends."""

    def __init__(self):
        self.vendor = Vendor()
        self.rig = _rig(self.vendor)
        self.seq = 0

    def clock(self, t):
        self.rig.now[0] = max(self.rig.now[0], t)

    def unseen(self, t, p, s):
        """Traded while the vendor sends us nothing of it."""
        self.vendor.add("ZZA", t, p, s)

    def waits(self, t, p, s):
        """Arrived, but not worked off yet: call what this returns for that."""
        self.vendor.add("ZZA", t, p, s)

        return lambda: self.rig.rt.on_bar("ZZA", {"t": t, "p": p, "s": s, "c": []}, "T")

    def live(self, t, p, s, arrives=None):
        self.clock(t if arrives is None else arrives)
        self.waits(t, p, s)()

    async def connect(self):
        self.c = FakeConn([hello(), desired(1)])
        self.task = await run_until(self.c, self.rig.srv, lambda: "web-1" in self.rig.rt._routes)

    async def chart(self, open_, at):
        self.clock(at)
        n, self.seq = self.rig.rt.counters["seeds_started"], self.seq + 1
        self.c.inbox.put_nowait(_chart(self.seq, open_))
        await until(lambda: (("ZZA", "1") in self.rig.rt._keys) is open_)
        return n

    async def seeded(self, n):
        await until(lambda: self.rig.rt.counters["seeds_applied"] > n)
        self.rig.flush_timers()

    async def close(self):
        await _close(self.rig, self.c, self.task)

    def whole(self, upto):
        """The running minute as somebody who watched all day has it."""
        rows = sorted(r for r in self.vendor.tape["ZZA"] if T0 <= r[0] <= upto)
        px = [r[1] for r in rows]
        return (px[0], max(px), min(px), px[-1], sum(r[2] for r in rows))

    async def shows(self, upto):
        await until(lambda: _of(self.c, "1", T0) and _of(self.c, "1", T0)[-1]["c"] == self.whole(upto)[3])
        return ohlcv(_of(self.c, "1", T0)[-1])


async def _opened_and_left(d):
    """Opened at 09:30:10, left at 09:30:30: whole in between."""
    d.unseen(T0 + 1_000, 10.0, 7)
    await d.connect()
    await d.chart(True, T0 + 10_000)
    d.live(T0 + 20_000, 10.5, 11)
    await d.seeded(0)
    assert await d.shows(T0 + 20_000) == (10.0, 10.5, 10.0, 10.5, 18), "NON-VACUITY: the first opening is whole"
    await d.chart(False, T0 + 30_000)


@pytest.mark.parametrize("first_of_the_new", ["in order", "a late report"])
def test_the_trades_of_the_pause_are_there(first_of_the_new):
    """(red before) Two trades of the old subscription still wait when the name is asked for again."""
    d = Day()

    async def go():
        await _opened_and_left(d)
        old = [d.waits(T0 + 29_800, 10.6, 100), d.waits(T0 + 29_950, 10.4, 200)]
        for t, p, s in ((30_200, 14.0, 1_000), (30_500, 9.0, 2_000), (30_950, 11.0, 4_000)):
            d.unseen(T0 + t, p, s)
        await d.chart(True, T0 + 31_000)
        for work_off in old:
            work_off()
        d.unseen(T0 + 31_020, 11.5, 8_000)             # before the vendor has heard of it
        if first_of_the_new == "a late report":
            d.live(T0 + 29_500, 10.7, 16_000, arrives=T0 + 31_300)
        d.live(T0 + 31_400, 12.0, 32_000)
        await d.seeded(1)
        d.live(T0 + 32_000, 12.5, 64_000)
        d.rig.flush_timers()
        assert await d.shows(T0 + 32_000) == d.whole(T0 + 32_000)
        await d.close()
    asyncio.run(go())


def test_what_arrives_just_after_the_asking_is_the_old_ones_too():
    """(red before) The vendor cannot have heard of it yet."""
    d = Day()

    async def go():
        await _opened_and_left(d)
        await d.chart(True, T0 + 30_040)
        d.live(T0 + 30_050, 10.6, 100)                 # ... and the vendor had not heard yet that it was given up
        d.unseen(T0 + 30_090, 14.0, 1_000)
        d.live(T0 + 30_400, 11.0, 2_000)
        await d.seeded(1)
        d.live(T0 + 32_000, 12.5, 4_000)
        d.rig.flush_timers()
        assert await d.shows(T0 + 32_000) == d.whole(T0 + 32_000)
        await d.close()
    asyncio.run(go())


@pytest.mark.parametrize("in_a_run", [False, True])
@pytest.mark.parametrize("again,stamped,counts", [(False, -2_001, False), (False, -2_000, True), (False, -10, True), (False, 60, True),
                                                  (True, -10, False), (True, 149, False), (True, 150, True)])
def test_which_trade_is_the_first_of_the_new_flow(again, stamped, counts, in_a_run):
    """Asked for again: none stamped before the vendor can have heard of it. Else, and after the vendor's reconnect: the first one,
    be it a late report (_STRAGGLER_MS), as before: nothing of an old subscription waits for it."""
    d = Day()
    bc, t = d.rig.rt.bc, T0 + 40_000
    bc.add_interest(["ZZA"])
    d.clock(t)
    bc.trades_started("ZZA", again=again)
    if in_a_run:
        bc.push_trades("ZZA", [(t + stamped, 10.0, 5, None)])
    else:
        bc.push_aggregate("ZZA", {"t": t + stamped, "p": 10.0, "s": 5, "c": []}, "T")
    assert bc.gap_window("ZZA") == ((T0, t + stamped) if counts else None)


def test_old_ones_and_new_ones_in_one_run():
    """The first new one ends what the tape is asked for; a late report after it is on the tape as well."""
    d = Day()
    bc, t = d.rig.rt.bc, T0 + 40_000
    bc.add_interest(["ZZA"])
    d.clock(t)
    bc.trades_started("ZZA", again=True)
    bc.push_trades("ZZA", [(t - 500, 9.0, 1, None), (t + 20, 9.5, 2, None), (t + 400, 10.0, 4, None), (t + 100, 30.0, 8, None),
                           (t + 500, 11.0, 16, None)])
    assert bc.gap_window("ZZA") == (T0, t + 400)
    st = bc._minutes["ZZA"][T0]
    assert (st.o, st.h, st.l, st.c, st.v) == (11.0, 11.0, 11.0, 11.0, 16), "the feed's part: what is stamped after that one"


@pytest.mark.parametrize("case,again", [("never had", False), ("left a second ago", True), ("left 59 s ago", True), ("left 61 s ago", False),
                                        ("left, and the vendor came back", False), ("its minute bars were left", False)])
def test_who_is_asked_for_again(case, again):
    """Given up within a minute: what waits here for longer does not exist (bar_stream.LINE_MAX_S)."""
    assert bs.LINE_MAX_S < ir.T_AGAIN_S == 60.0
    d, said = Day(), []

    async def go():
        rt = d.rig.rt
        await d.connect()
        if case == "its minute bars were left":        # held for its volume all along: AM, never T
            d.c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"volume": {"ZZA": frozenset({"AM"})}})))
            d.c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=2, owners={"volume": {"ZZA": frozenset()}})))
            d.seq = 2
        elif case != "never had":
            await d.chart(True, T0 + 10_000)
            await d.chart(False, T0 + 11_000)
            d.clock(T0 + 11_000 + {"left 59 s ago": 59_000, "left 61 s ago": 61_000}.get(case, 1_000))
        start = rt.bc.trades_started
        rt.bc.trades_started = lambda sym, again=False: (said.append((sym, again)), start(sym, again))[1]
        await d.chart(True, d.rig.now[0])
        if case.endswith("came back"):
            assert said == [("ZZA", True)]
            del said[:]
            rt._on_vendor_connected(2)
        assert said == [("ZZA", again)]
        await d.close()
    asyncio.run(go())

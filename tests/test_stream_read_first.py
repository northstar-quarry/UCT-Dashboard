"""READ FIRST, WORK AFTER (bar_stream.FrameLine, 2026-12-31): both sockets are emptied into memory, and the work follows in turns.

At 09:30:05 ET that day Massive closed both sockets at once ("slow_consumer"): the reader took frames only as fast as it worked them
off, and what it had not taken grew too large at the vendor. What must hold now:

  F1  a burst never keeps the loop from its other work: TURN_S at a time, and the sockets, the 50 ms batches and the timers in between
  F2  one line for both sockets, in the order the frames arrived; a new one never overtakes one that waits
  F3  an event is applied once however long its second copy waited: the filter's clock is the arrival, not the work
  F4  a socket is down only when its last frame has been worked off: a frame from before a break never lands behind the new epoch,
      and one that has ended never hides the break from the one that comes back
  F5  the memory has an end: with LINE_MAX_BYTES waiting nothing more is taken, and it goes on when half of it is done
  F6  a frame that cannot be worked off stops nothing; a stopped reader works nothing more off
  F7  INGEST_READ_FIRST=0 is the reader as it was
  F8  how far behind it ran is in the status, and one line a minute in the log
  F9  a real connection to a vendor that hangs up on a slow reader: cut the old way, never the new way, and every trade counted once
  F10 LIGHT FRAMES: the plain frames that never see the library are the ones it would have given, in the same order; all else is its own
  C   ⛔ who concludes something from what has NOT come goes by what has been worked off, not by the clock: a minute's file, the
      no-trade statement (tests/test_stream_no_trade_watermark.py), bars-api's watermark (tests/test_bars_live_ingest.py)
Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio
import collections
import functools
import json
import logging
import os
import subprocess
import sys
import textwrap
import time

import pytest

from api.services import bar_stream as bs
from api.services import ingest_core
from api.services import massive_reconnect as mr
from tests.test_ingest_hot_standby import FakeSocket, _until, trade, world  # noqa: F401 -- fixture

T0 = 1795000000000


class Clock:
    """A clock that only moves when it is told to."""

    def __init__(self, at=1000.0):
        self.at = at

    def __call__(self):
        return self.at


@pytest.fixture(autouse=True)
def _fresh_window(monkeypatch):
    monkeypatch.setattr(bs, "_ing_cur", bs._new_ingest_window(None))
    monkeypatch.setattr(bs, "_ing_prev", None)
    monkeypatch.setattr(bs, "_ing_recv_ms", 0.0)
    monkeypatch.setattr(bs, "_ing_queue_source", "unavailable")


MS = 1 / 1024                                                     # (a made-up millisecond that adds up without rounding)


def line_of(monkeypatch, clock, seen, cost_s=MS, **kw):
    """A FrameLine on a made-up clock; each frame is noted in `seen` and takes `cost_s`."""
    def work(raw, ctx):
        seen.append(raw)
        clock.at += cost_s
        return 1
    monkeypatch.setattr(ingest_core, "apply_frame", work)
    return bs.FrameLine(asyncio.get_running_loop(), mono=clock, wall=lambda: 6000.0 + clock.at, **kw)


# ── F1, F2: the turns and the order ───────────────────────────────────────────────────────────────────

def test_work_goes_in_turns_and_the_loop_gets_one_in_between(monkeypatch):
    async def go():
        clock, seen, other = Clock(), [], []
        line = line_of(monkeypatch, clock, seen, turn_s=5 * MS)
        for i in range(23):
            line.put(f"f{i}", None)
        line.work()
        assert len(seen) == 5, "a turn of 5 ms, and a frame takes 1 ms"
        loop = asyncio.get_running_loop()
        loop.call_soon(other.append, 5)                          # what the loop has to do besides: a batch, a timer, a socket
        for turn in range(1, 6):
            await asyncio.sleep(0)
            assert len(seen) == min(23, 5 + 5 * turn), "one turn of the line for each turn of the loop"
            assert len(other) == turn
            loop.call_soon(other.append, turn)
        assert seen == [f"f{i}" for i in range(23)] and len(line) == 0 and line.bytes == 0
        await asyncio.sleep(0)
        assert not line._planned, "an empty line asks for no more turns"
    asyncio.run(go())


def test_what_arrives_while_frames_wait_takes_its_place_behind_them(monkeypatch):
    async def go():
        clock, seen = Clock(), []
        line = line_of(monkeypatch, clock, seen, turn_s=5 * MS)
        for i in range(8):
            line.put(f"a{i}", None)
        line.work()                                              # a0..a4; a5..a7 wait for the next turn
        line.put("b0", None)
        line.work()                                              # the other socket's frame: its turn comes, but not now
        assert seen == [f"a{i}" for i in range(5)]
        await asyncio.sleep(0)
        assert seen == [f"a{i}" for i in range(8)] + ["b0"]
        line.put("b1", None)
        line.work()                                              # nothing waits: at once, without a turn of the loop
        assert seen[-1] == "b1"
    asyncio.run(go())


class LibrarySocket(FakeSocket):
    """...and says how many frames it still holds, as the library does (websockets >= 14)."""

    class _Held:
        def __init__(self, q):
            self.q = q

        def __len__(self):
            return self.q.qsize()

    class _Assembler:
        paused = False

    def __init__(self, name):
        super().__init__(name)
        self.recv_messages = self._Assembler()
        self.recv_messages.frames = self._Held(self.q)


@pytest.fixture(params=["the library's queue is readable", "it is not", "its trades in runs"])
def both_ways(request, world, monkeypatch):  # noqa: F811
    monkeypatch.setattr(bs, "TRADE_RUNS", request.param.endswith("runs"))      # (tests/test_stream_trades_in_runs.py: what a run does;
    monkeypatch.setattr(bs, "RUN_BYTES", 1)                                    # here they are of one frame each, for these tests count turns)
    if request.param != "it is not":
        import websockets
        S = world["sockets"]

        def connect(*a, **k):
            S.append(LibrarySocket(f"s{len(S) + 1}"))
            return S[-1]
        monkeypatch.setattr(websockets, "connect", connect)
    monkeypatch.setenv("INGEST_HOT_STANDBY", "1")
    monkeypatch.setattr(bs, "READ_FIRST", True)
    return world


async def running(on_bar, then, timeout=5.0):
    """The real reader over the made-up sockets; `then(stop)` runs when both are live. (In runs each trade is given to `on_bar` too.)"""
    def on_trades(sym, trades):
        for t, p, s, c in trades:
            on_bar(sym, {"t": t, "p": p, "s": s, "c": c}, "T")
    task = asyncio.create_task(bs._run_websocket(on_bar, policy=mr.MaxConnLadder(min_gap_s=0.05), standby_policy=mr.MaxConnLadder(min_gap_s=0.05),
                                                 on_trades=on_trades))

    async def stop():
        task.cancel()
        try:
            await task
        except BaseException:  # noqa: BLE001
            pass
    try:
        await _until(lambda: len(bs._live_sockets) == 2, timeout)
        await then(stop)
    finally:
        await stop()


def test_a_burst_leaves_the_loop_free_and_every_trade_is_applied_once_in_order(both_ways):
    got, beats = [], []
    S = both_ways["sockets"]

    def slow(sym, b, kind):
        got.append(b["t"])
        end = time.perf_counter() + 0.0005
        while time.perf_counter() < end:
            pass

    async def then(_stop):
        async def beat():
            while len(got) < 600:
                beats.append(len(got))
                await asyncio.sleep(0)
        b = asyncio.create_task(beat())
        for i in range(600):                                     # 0.3 s of work, all of it there at once, on both sockets
            for s in S[:2]:
                s.q.put_nowait(trade(i))
        await _until(lambda: len(got) >= 600, 10)
        await b
        await asyncio.sleep(0.02)
    asyncio.run(running(slow, then))
    assert got == [T0 + i for i in range(600)]
    # a turn is 5 ms = about ten of these trades; the old way did all 600 before anything else ran
    steps = [b - a for a, b in zip(beats, beats[1:])]
    assert len(beats) > 25 and max(steps) < 60, (len(beats), max(steps))


# ── F3: the second copy ───────────────────────────────────────────────────────────────────────────────

def test_a_copy_that_waited_half_a_minute_is_still_dropped(both_ways, monkeypatch):
    """All of them arrive in one moment, and then each takes 30 s (made up): by the work's clock the filter had long forgotten an event
    when its copy comes up."""
    clock, got = Clock(), []
    monkeypatch.setattr(bs, "FrameLine", functools.partial(bs.FrameLine, mono=clock, turn_s=0.0))        # one frame a turn
    monkeypatch.setattr(ingest_core, "EventDedup", functools.partial(ingest_core.EventDedup, monotonic=clock))
    S = both_ways["sockets"]

    def slow(sym, b, kind):
        got.append(b["t"] - T0)
        if S[1].q.empty():                                       # (both sockets' frames are in the line)
            clock.at += 30.0

    async def then(_stop):
        for i in range(1, 6):
            for s in S[:2]:
                s.q.put_nowait(trade(i))
        await _until(lambda: clock.at >= 1000.0 + 4 * 30 and bs._hot["dedup"].dropped + len(got) >= 10)
        await asyncio.sleep(0.02)
    asyncio.run(running(slow, then))
    assert got == [1, 2, 3, 4, 5]
    assert bs.hot_standby_status()["dedup"]["dropped"] == 5


def test_an_event_of_long_ago_is_no_copy(both_ways, monkeypatch):
    """...and the filter still forgets, by the arrival: what comes again half a minute later is applied (as before)."""
    clock, got = Clock(), []
    monkeypatch.setattr(bs, "FrameLine", functools.partial(bs.FrameLine, mono=clock))
    S = both_ways["sockets"]

    async def then(_stop):
        S[0].q.put_nowait(trade(1))
        await _until(lambda: len(got) == 1)
        clock.at += 30.0
        S[1].q.put_nowait(trade(1))
        await _until(lambda: len(got) == 2)
    asyncio.run(running(lambda s, b, k: got.append(b["t"] - T0), then))
    assert got == [1, 1]


# ── F4: a break ───────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("end", ["DROP", None])
def test_the_new_epoch_begins_behind_the_last_frame_of_the_break(both_ways, monkeypatch, end):
    """Both sockets go with 200 frames still waiting: all of them are worked off before a socket counts as down, so before the
    connect that starts the new epoch. `end`: dropped, or closed by the server."""
    from api.services import bars_live_ingest
    said = []
    monkeypatch.setattr(bars_live_ingest, "mark_connected", lambda *a, **k: said.append("epoch"))
    S = both_ways["sockets"]

    def slow(sym, b, kind):
        said.append(b["t"] - T0)
        end_at = time.perf_counter() + 0.0005
        while time.perf_counter() < end_at:
            pass

    async def then(_stop):
        for i in range(200):
            for s in S[:2]:
                s.q.put_nowait(trade(i))
        for s in S[:2]:
            s.q.put_nowait(end)
        await _until(lambda: said.count("epoch") == 2, 10)
        S[2].q.put_nowait(trade(900))
        await _until(lambda: 900 in said)
    asyncio.run(running(slow, then))
    assert said == ["epoch", *range(200), "epoch", 900]


@pytest.mark.parametrize("second_one", ["CLOSED", "CLOSING", "CLOSING, and the line stays open", "OPEN"])
def test_a_connection_that_has_ended_hides_no_break(both_ways, monkeypatch, second_one):
    """The first one goes and is back at once. The second one has ended meanwhile, and 300 frames of it still wait: it counts as live
    until they are worked off, but nobody listened between the two. This connect starts the new epoch, behind the last of them. It
    does not wait for the end of a line that stays open after the goodbye.
    With the second one open there was no break, and nobody waits for anything."""
    from websockets.protocol import State
    from api.services import bars_live_ingest
    said = []
    monkeypatch.setattr(bars_live_ingest, "mark_connected", lambda *a, **k: said.append("epoch"))
    S, waited = both_ways["sockets"], []

    def slow(sym, b, kind):
        said.append(b["t"] - T0)
        end_at = time.perf_counter() + 0.002
        while time.perf_counter() < end_at:
            pass

    async def then(_stop):
        S[0].q.put_nowait(None)                                  # closed by the server, and nothing of it waits: back after 0.05 s
        for i in range(300):
            S[1].q.put_nowait(trade(i))
        S[1].state = State[second_one.split(",")[0]]
        if second_one in ("CLOSED", "CLOSING"):
            S[1].q.put_nowait("DROP")
        await _until(lambda: len(S) >= 3, 10)
        assert len(bs._line) > 20, "NON-VACUITY: it is back while frames wait"
        await _until(lambda: S[2] in bs._live_sockets, 10)
        waited.append(len(bs._line))
        S[2].q.put_nowait(trade(900))
        await _until(lambda: 900 in said, 10)
    asyncio.run(running(slow, then))
    if second_one == "OPEN":
        assert said == ["epoch", *range(300), 900] and waited[0] > 0, waited
    else:
        assert said == ["epoch", *range(300), "epoch", 900]


@pytest.mark.parametrize("meanwhile", ["a frame has come into the line", "the library holds one", "the other connection is back"])
def test_only_who_has_ended_and_has_nothing_left_is_taken_down(monkeypatch, meanwhile):
    from websockets.protocol import State
    held, looks = [], []

    class Connection:
        def __init__(self, state, frames):
            self.state, self.frames, self.recv_messages = state, frames, self
    gone, back = Connection(State.CLOSING, held), Connection(State.OPEN, [])
    live = {gone}
    monkeypatch.setattr(bs, "_live_sockets", live)
    monkeypatch.setattr(bs, "_running", True)
    monkeypatch.setattr(bs, "_ws_connection", gone)

    class Line:
        waiting = 0

        def __len__(self):
            return self.waiting

        async def passed(self):                                  # what happens while it waits, the first time
            looks.append(gone in live)
            now = len(looks) == 1
            self.waiting = int(now and meanwhile.startswith("a frame"))
            held[:] = ["a frame"] if now and meanwhile.startswith("the library") else []
            if meanwhile.startswith("the other"):
                live.add(back)
    asyncio.run(asyncio.wait_for(bs._behind_a_break(Line()), 5))
    other = meanwhile.startswith("the other")
    assert live == ({back} if other else set()) and bs._ws_connection is (back if other else None)
    assert looks == ([True] if other else [True, True]), "what is left of it is worked off first"


def test_one_socket_goes_while_frames_wait_and_nothing_is_lost(both_ways):
    got = []
    S = both_ways["sockets"]

    async def then(_stop):
        for i in range(300):
            S[1].q.put_nowait(trade(i))
            if i < 150:
                S[0].q.put_nowait(trade(i))
        S[0].q.put_nowait("DROP")
        await _until(lambda: len(got) >= 300, 10)
        await _until(lambda: len(S) == 3 and len(bs._live_sockets) == 2)
    asyncio.run(running(lambda s, b, k: got.append(b["t"] - T0), then))
    assert sorted(got) == list(range(300))
    assert both_ways["marks"] == [1], "the other one was live all along: no new epoch"


@pytest.mark.parametrize("end", ["DROP", None])
def test_too_many_connections_is_heard_before_the_wait_is_chosen(both_ways, end):
    """The vendor says `max_connections` and closes, and 200 frames still wait here before those words: the rule that picks the wait
    (30 s at least, or the vendor turns us away again) must have heard them."""
    waits = []

    class Policy(mr.MaxConnLadder):
        def disconnect_delay(self, *a):
            waits.append(super().disconnect_delay(*a))
            return waits[-1]

        def normal_close_delay(self):
            waits.append(super().normal_close_delay())
            return waits[-1]
    S, n = both_ways["sockets"], [0]

    def slow(sym, b, kind):
        n[0] += 1
        end_at = time.perf_counter() + 0.0005
        while time.perf_counter() < end_at:
            pass

    async def go():
        task = asyncio.create_task(bs._run_websocket(slow, policy=Policy(min_gap_s=0.05), standby_policy=mr.MaxConnLadder(min_gap_s=0.05)))
        try:
            await _until(lambda: len(bs._live_sockets) == 2, 5)
            for i in range(200):
                S[0].q.put_nowait(trade(i))
            S[0].q.put_nowait(json.dumps([{"ev": "status", "status": "max_connections", "message": "Maximum number of websocket connections exceeded."}]))
            S[0].q.put_nowait(end)
            await _until(lambda: waits, 10)
        finally:
            task.cancel()
            try:
                await task
            except BaseException:  # noqa: BLE001
                pass
    asyncio.run(go())
    assert n[0] == 200 and len(waits) == 1 and waits[0] >= 30, waits


# ── F5, F6: the end of the memory, an error, a stop ───────────────────────────────────────────────────

def test_the_memory_ends_with_seconds_too(monkeypatch):
    """The oldest frame may wait `max_s`; what is taken again only when bytes AND seconds are down to half."""
    async def go():
        clock, seen, went = Clock(), [], []
        line = line_of(monkeypatch, clock, seen, cost_s=1.0, turn_s=0.5, max_bytes=1000, max_s=30.0)        # a frame a turn, a second each
        line.put("a", None)
        clock.at += 29.0
        line.put("b", None)
        assert not line.full
        clock.at += 1.0
        line.put_all(["c", "d", "e"], None)
        assert line.full and line.behind_s() == 30
        line.when_room(lambda: went.append((len(seen), line.behind_s())))
        assert not went, "not at once"
        line._turn()                                         # "a" is done; "b" has waited 2 s: half of 30 s is enough
        assert went == [(1, 2.0)] and not line.full
        big = line_of(monkeypatch, clock, seen, cost_s=0.0, turn_s=0.0, max_bytes=100, max_s=30.0)
        big.put_all(["x" * 40, "y" * 40, "z" * 40], None)
        assert big.full
        big.when_room(lambda: went.append(big.bytes))
        big._turn()
        assert went[1:] == [], "80 of 100 bytes still wait"
        big._turn()
        assert went[1:] == [40]
        old = line_of(monkeypatch, clock, seen, cost_s=1.0, turn_s=0.5, max_bytes=1000, max_s=30.0)
        for _ in range(4):
            old.put("q", None)
            clock.at += 10.0
        old.when_room(lambda: went.append(("old", old.behind_s())))
        for _ in range(3):
            old._turn()
        assert went[2:] == [("old", 13.0)], "the bytes were down long before; the seconds were not"
    asyncio.run(go())


def test_with_enough_waiting_nothing_more_is_taken_until_half_is_done(both_ways, monkeypatch):
    one = len(trade(100))
    monkeypatch.setattr(bs, "FrameLine", functools.partial(bs.FrameLine, max_bytes=40 * one))
    got, waiting, left = [], [], []
    S = both_ways["sockets"]
    made = {}
    real = bs.FrameLine

    def make(loop):
        made["line"] = real(loop)
        return made["line"]
    monkeypatch.setattr(bs, "FrameLine", make)

    def slow(sym, b, kind):
        got.append(b["t"] - T0)
        waiting.append(made["line"].bytes)
        left.append(S[0].q.qsize())
        end = time.perf_counter() + 0.0005
        while time.perf_counter() < end:
            pass

    async def then(_stop):
        for i in range(100, 500):                                # one socket has a lot to say
            S[0].q.put_nowait(trade(i))
        await _until(lambda: len(got) == 400, 10)
    asyncio.run(running(slow, then))
    assert got == list(range(100, 500))
    assert max(waiting) <= 41 * one, "never more than the limit and the frame that reached it"
    assert left[0] >= 350, "the rest stays at the socket"
    # taken again at half (and the work of one turn, 5 ms or ten of these frames, after it): it never runs dry with more at the socket
    low = min(w for w, more in zip(waiting, left) if more)
    assert 5 * one <= low <= 21 * one, low / one


def test_a_frame_that_cannot_be_worked_off_stops_nothing(both_ways, monkeypatch, caplog):
    got = []
    S = both_ways["sockets"]
    real = ingest_core.read_frame

    def read(raw):
        if '"q":3,' in raw.replace(" ", ""):
            raise RuntimeError("made up")
        return real(raw)
    monkeypatch.setattr(ingest_core, "read_frame", read)

    async def then(_stop):
        for i in range(1, 9):
            for s in S[:2]:
                s.q.put_nowait(trade(i))
        await _until(lambda: 8 in got)
        assert len(S) == 2 and len(bs._live_sockets) == 2, "no reconnect for it"
    with caplog.at_level(logging.WARNING):
        asyncio.run(running(lambda s, b, k: got.append(b["t"] - T0), then))
    assert got == [1, 2, 4, 5, 6, 7, 8]
    assert sum("could not be worked off" in r.message for r in caplog.records) == 2


def test_a_stopped_reader_works_nothing_more_off(both_ways):
    got = []
    S = both_ways["sockets"]

    def slow(sym, b, kind):
        got.append(b["t"])
        end = time.perf_counter() + 0.001
        while time.perf_counter() < end:
            pass

    async def then(stop):
        for i in range(500):
            S[0].q.put_nowait(trade(i))
        await _until(lambda: len(got) > 5)
        await stop()
        n = len(got)
        await asyncio.sleep(0.05)
        assert len(got) == n < 500
        assert abs(bs.arrived_ms() - time.time() * 1000) < 40, "with no reader a trade arrives now, not when the last frame did"
    asyncio.run(running(slow, then))


# ── F7: the switch ────────────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("on", [True, False])
def test_the_switch(world, monkeypatch, on):  # noqa: F811
    import websockets
    monkeypatch.setenv("INGEST_HOT_STANDBY", "1")
    monkeypatch.setattr(bs, "READ_FIRST", on)
    asked, timed, got = [], [], []
    real_connect, real_timed = websockets.connect, bs._timed_frames

    def connect(*a, **k):
        asked.append(k)
        return real_connect(*a, **k)

    def timed_frames(ws):
        timed.append(1)
        return real_timed(ws)
    monkeypatch.setattr(websockets, "connect", connect)
    monkeypatch.setattr(bs, "_timed_frames", timed_frames)

    async def then(_stop):
        for s in world["sockets"][:2]:
            s.q.put_nowait(trade(1))
        await _until(lambda: got == [1])
        await asyncio.sleep(0.03)
    asyncio.run(running(lambda s, b, k: got.append(b["t"] - T0), then))
    assert got == [1]
    base = {"ping_interval": None, "ping_timeout": None}
    assert asked == [{**base, "max_queue": bs.LIBRARY_QUEUE}] * 2 if on else asked == [base] * 2
    assert bool(timed) is not on


def test_one_connection_reads_as_it_always_did(world, monkeypatch):  # noqa: F811
    monkeypatch.delenv("INGEST_HOT_STANDBY", raising=False)
    monkeypatch.setattr(bs, "READ_FIRST", True)
    monkeypatch.setattr(bs, "FrameLine", None)                    # not even made
    got = []

    async def go():
        task = asyncio.create_task(bs._run_websocket(lambda s, b, k: got.append(b["t"] - T0), policy=mr.MaxConnLadder(min_gap_s=0.05)))
        await _until(lambda: len(world["sockets"]) == 1 and bs._running)
        world["sockets"][0].q.put_nowait(trade(1))
        await _until(lambda: got == [1])
        task.cancel()
        try:
            await task
        except BaseException:  # noqa: BLE001
            pass
    asyncio.run(go())


def test_the_switch_is_read_from_the_environment():
    assert bs.READ_FIRST is (os.environ.get("INGEST_READ_FIRST") != "0"), "on unless switched off"


# ── F8: how far behind ────────────────────────────────────────────────────────────────────────────────

def test_how_far_behind_is_in_the_status_and_one_line_a_minute_in_the_log(monkeypatch, caplog):
    async def go():
        clock, seen = Clock(at=0.0), []
        line = line_of(monkeypatch, clock, seen, cost_s=0.01)     # wall = 6000 s + the clock: minute 100 begins at 0
        for i in range(60):
            line.put("x" * 1000, None)
        while len(line):
            line._turn()
        return line, clock
    with caplog.at_level(logging.WARNING):
        line, clock = asyncio.run(go())
        st = bs._ingest_status(now=6000 + clock.at)["this_minute"]
        assert st["frames"] == 60
        assert st["behind_ms"] == 590, "the last frame waited for the 59 before it"
        assert st["waiting_mb_max"] == 0.1 and st["recv_queue_max"] == 60
        assert st["busy_s"] == pytest.approx(0.6) and st["idle_s"] == 0
        assert not caplog.records, "said when the minute is over"

        def later(at, n, wait):
            clock.at = at
            for _ in range(n):
                line._q.append((clock.at - wait, "y", None))
                line.bytes += 1
            line._turn()
        monkeypatch.setattr(line, "plan", lambda: None)
        later(61.0, 1, 0.1)                                      # minute 101: a tenth of a second is nothing to say
        assert [r.getMessage() for r in caplog.records] == ["[bar_stream] 01:40 UTC: up to 0.59 s behind the vendor (60 frames, 0.1 MB waited at most)"]
        assert bs._ingest_status(now=6000 + 61)["last_minute"]["behind_ms"] == 590
        later(125.0, 1, 0.0)
        assert len(caplog.records) == 1


def test_the_lag_of_a_trade_counts_from_its_arrival_and_from_its_work(monkeypatch):
    """recv = how late it reached us, trade = how late it was worked off: their distance is our own wait."""
    now = [6000.0]
    monkeypatch.setattr(time, "time", lambda: now[0])

    async def go():
        clock = Clock(at=0.0)
        line = bs.FrameLine(asyncio.get_running_loop(), mono=clock, wall=lambda: now[0])
        ctx = ingest_core.FrameContext(on_bar=lambda *a: None, active=set(), trade_listeners=[], count_event=bs._count_event)
        line.put(json.dumps([{"ev": "T", "sym": "ZZA", "p": 1.0, "s": 1, "t": 5_999_900}]), ctx)     # 100 ms old when it comes
        clock.at += 2.0
        now[0] += 2.0
        line.work()
    asyncio.run(go())
    st = bs._ingest_status(now=6002)["this_minute"]
    assert st["recv_lag_ms"]["max"] == 100 and st["trade_lag_ms"]["max"] == 2100


# ── F9: a real connection ─────────────────────────────────────────────────────────────────────────────

VENDOR = textwrap.dedent('''
    import asyncio, json, socket, sys, time
    from websockets.asyncio.server import serve
    FRAMES, SECS, LIMIT = int(sys.argv[1]), float(sys.argv[2]), int(sys.argv[3])

    def text(f):
        return json.dumps([{"ev": "T", "sym": "ZZ" + chr(65 + (f + k) % 26), "x": 4, "i": str(f * 10 + k), "z": 3, "p": 50.25, "s": 1 + (f + k) % 7, "c": [14, 41],
                            "t": 1795000000000 + f, "q": f * 10 + k, "trfi": 202, "trft": 1795000000000 + f} for k in range(10)], separators=(",", ":"))

    async def main():
        conns, both, cut = [], asyncio.Event(), []

        async def handler(ws):
            await ws.recv()
            await ws.send('[{"ev":"status","status":"auth_success"}]')
            ws.transport.get_extra_info("socket").setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 65536)
            ws.transport.set_write_buffer_limits(1 << 30)
            conns.append(ws)
            if len(conns) == 2:
                both.set()
            try:
                async for _ in ws:
                    pass
            except Exception:
                pass
        async with serve(handler, "127.0.0.1", 0, compression=None, ping_interval=None) as server:
            print(server.sockets[0].getsockname()[1], flush=True)
            await both.wait()
            await asyncio.sleep(0.3)
            live, t0 = list(conns), time.monotonic()
            for f in range(FRAMES):
                b = text(f).encode()
                b = b"\\x81\\x7e" + len(b).to_bytes(2, "big") + b
                for ws in list(live):
                    ws.transport.write(b)
                    if ws.transport.get_write_buffer_size() > LIMIT:         # it has not taken what it was sent: hang up, as Massive does
                        cut.append(f)
                        live.remove(ws)
                        ws.transport.abort()
                ahead = (f + 1) / FRAMES * SECS - (time.monotonic() - t0)
                if ahead > 0.002 or f % 50 == 0:
                    await asyncio.sleep(max(0, ahead))
            print(json.dumps({"cut": cut}), flush=True)
            await asyncio.sleep(30)
    asyncio.run(main())
''')


@pytest.mark.parametrize("way", ["as it was", "the line", "the line and light frames", "...with little memory"])
def test_a_vendor_that_hangs_up_on_a_slow_reader(monkeypatch, tmp_path, way):
    """200,000 trades (26 MB) on each connection in 2.5 s, and 20 us of work for each trade beside the reading: twice what one loop can
    do in that time. The vendor lets 1 MB wait for a connection (and the computers' own buffers hold a few).
    Real time: 1 MB is what comes in a tenth of a second, so a computer that stands still that long (a shared one does) makes the vendor
    hang up whoever reads. The new way has to get through in one of three tries; the old one never does."""
    for last in (False, False, True):
        with monkeypatch.context() as mp:
            if not _hung_up_on(mp, tmp_path, way, last):
                return


def _hung_up_on(monkeypatch, tmp_path, way, last):
    """One try. True: the vendor hung up on the new way, and it is not the last try."""
    from api.services import bars_live_ingest
    read_first, light, little = way != "as it was", way.endswith("light frames") or way.startswith("..."), way.startswith("...")
    frames, trades = 20_000, 200_000
    vendor = tmp_path / "vendor.py"
    vendor.write_text(VENDOR, encoding="utf-8")
    p = subprocess.Popen([sys.executable, str(vendor), str(frames), "2.5", str(10 ** 9 if little else 10 ** 6)], stdout=subprocess.PIPE, text=True)
    try:
        port = int(p.stdout.readline())
        monkeypatch.setenv("INGEST_HOT_STANDBY", "1")
        monkeypatch.setattr(bs, "READ_FIRST", read_first)
        monkeypatch.setattr(bs, "LIGHT_FRAMES", light)
        full, waited = [], []
        if little:                                           # 300 KB of memory: the vendor (a patient one) has to wait for us
            real_line, real_room = bs.FrameLine, bs.FrameLine.when_room
            monkeypatch.setattr(bs, "FrameLine", lambda loop: real_line(loop, max_bytes=300_000))
            monkeypatch.setattr(real_line, "when_room", lambda self, go_on: (full.append(self.bytes), real_room(self, go_on))[1])
        monkeypatch.setattr(bs, "_WS_URL", f"ws://127.0.0.1:{port}")
        monkeypatch.setattr(bs, "_API_KEY", "k-not-real")
        monkeypatch.setattr(bs, "STANDBY_START_DELAY_S", 0.05)
        monkeypatch.setattr(bs, "_live_sockets", set())
        monkeypatch.setattr(bs, "_hot", {"enabled": False, "dedup": None, "connects": [0, 0], "gaps": 0})
        monkeypatch.setattr(bs, "_universe_stream_enabled", lambda: False)
        monkeypatch.setattr(bars_live_ingest, "mark_connected", lambda *a, **k: None)
        volume, n, down = collections.Counter(), [0], []
        monkeypatch.setattr(bs, "_ing_cur", bs._new_ingest_window(None))

        def on_bar(sym, b, kind):
            n[0] += 1
            volume[sym] += b["s"]
            if n[0] % 100 == 0 and bs._line is not None:
                waited.append(bs._line.bytes)
            end = time.perf_counter() + 0.00002
            while time.perf_counter() < end:
                pass

        class Policy(mr.MaxConnLadder):
            def disconnect_delay(self, exc, backoff):
                down.append(str(exc))
                return 60

        async def go():
            task = asyncio.create_task(bs._run_websocket(on_bar, policy=Policy(), standby_policy=Policy()))
            try:
                await _until(lambda: n[0] == trades or down, 60)
                await asyncio.sleep(0.2)
            finally:
                task.cancel()
                try:
                    await task
                except BaseException:  # noqa: BLE001
                    pass
        asyncio.run(go(), loop_factory=asyncio.SelectorEventLoop)      # as on the server (Windows' own loop reads 64 KB a look: too slow)
        if read_first:
            if down and not last:
                return True
            assert not down and json.loads(p.stdout.readline())["cut"] == []
            assert n[0] == trades
            assert volume == _expected(frames), "every trade once"
            direct = sum(w["light"] for w in (bs._ing_prev, bs._ing_cur) if w)
            assert direct > 1.9 * frames if light else direct == 0
            if little:
                assert len(full) > 3 and max(waited) < 300_000 + 2 * 262_144, (len(full), max(waited))
            else:
                assert not full and max(waited) > 300_000, "it did wait in memory"
        else:
            assert down, "the old way: this rail would prove nothing if the vendor let it pass"
    finally:
        p.kill()
        p.wait()


GOODBYE = textwrap.dedent('''
    import asyncio
    from websockets.asyncio.server import serve

    async def main():
        conns, both, bye = [], asyncio.Event(), []

        async def handler(ws):
            await ws.recv()
            if len(conns) == 2:                              # the first one is back: now the second one gets its close frame
                conns[1].transport.pause_reading()           # (our library would hear the answer, and hang up)
                conns[1].transport.write(b"\\x88\\x02\\x03\\xe8")
                bye.append(True)
                await asyncio.sleep(0.2)
            await ws.send('[{"ev":"status","status":"auth_success"}]')
            conns.append(ws)
            if len(conns) == 2:
                both.set()
            try:
                async for _ in ws:
                    pass
            except Exception:
                pass
            await asyncio.sleep(60)
        async with serve(handler, "127.0.0.1", 0, compression=None, ping_interval=None) as server:
            print(server.sockets[0].getsockname()[1], flush=True)
            await both.wait()
            await asyncio.sleep(0.2)
            for k in range(1, 10 ** 6):
                if k == 30:
                    conns[0].transport.abort()
                b = b'[{"ev":"T","sym":"ZZA","x":4,"i":"%d","z":3,"p":50.25,"s":1,"c":[],"t":%d,"q":%d}]' % (k, 1795000000000 + k, k)
                for i, ws in enumerate(conns):
                    if (i == 0 and k < 30) or (i == 1 and not bye) or i == 2:
                        ws.transport.write(b"\\x81" + bytes([len(b)]) + b)
                await asyncio.sleep(0.01)
    asyncio.run(main())
''')


@pytest.mark.parametrize("light", [True, False], ids=["light frames", "the library alone"])
def test_a_connection_that_says_goodbye_and_does_not_hang_up(monkeypatch, tmp_path, light):
    """A real connection (found by the review of #7062). The first one is down. The second one gets a close frame and its line stays
    open: the library waits for the end of the line, and only our own ping ends it, 10 s later or 97. The one that is back takes the
    stream at once, and says that nobody had listened."""
    vendor = tmp_path / "vendor.py"
    vendor.write_text(GOODBYE, encoding="utf-8")
    p = subprocess.Popen([sys.executable, str(vendor)], stdout=subprocess.PIPE, text=True)
    try:
        port = int(p.stdout.readline())
        monkeypatch.setenv("INGEST_HOT_STANDBY", "1")
        monkeypatch.setattr(bs, "READ_FIRST", True)
        monkeypatch.setattr(bs, "LIGHT_FRAMES", light)
        monkeypatch.setattr(bs, "_WS_URL", f"ws://127.0.0.1:{port}")
        monkeypatch.setattr(bs, "_API_KEY", "k-not-real")
        monkeypatch.setattr(bs, "STANDBY_START_DELAY_S", 0.05)
        monkeypatch.setattr(bs, "_PING_EVERY_S", 300.0)          # nothing of ours ends it here
        monkeypatch.setattr(bs, "_live_sockets", set())
        monkeypatch.setattr(bs, "_hot", {"enabled": False, "dedup": None, "connects": [0, 0], "gaps": 0})
        monkeypatch.setattr(bs, "_universe_stream_enabled", lambda: False)
        got = []

        async def go():
            task = asyncio.create_task(bs._run_websocket(lambda s, b, k: got.append(b["t"] - 1795000000000), policy=mr.MaxConnLadder(min_gap_s=0.05),
                                                         standby_policy=mr.MaxConnLadder(min_gap_s=0.05)))
            try:
                await _until(lambda: sum(bs._hot["connects"]) == 3, 20)
                n = len(got)
                await _until(lambda: len(got) >= n + 10, 20)
            finally:
                task.cancel()
                try:
                    await task
                except BaseException:  # noqa: BLE001
                    pass
        asyncio.run(go(), loop_factory=asyncio.SelectorEventLoop)
        assert got == sorted(set(got)) and got[:30] == list(range(1, 31)), "every trade once, in order; the first cut costs none"
        assert bs._hot["gaps"] == 2, "the start, and this one"
    finally:
        p.kill()
        p.wait()


def _expected(frames):
    c = collections.Counter()
    for f in range(frames):
        for k in range(10):
            c["ZZ" + chr(65 + (f + k) % 26)] += 1 + (f + k) % 7
    return c


# ── F10: light frames, against the library ────────────────────────────────────────────────────────────

def ws_frame(payload: bytes, first=0x81, mask=b"") -> bytes:
    n, m = len(payload), 0x80 if mask else 0
    head = bytes([first, m | n]) if n < 126 else bytes([first, m | 126]) + n.to_bytes(2, "big") if n < 65536 else bytes([first, m | 127]) + n.to_bytes(8, "big")
    return head + mask + (bytes(b ^ mask[i % 4] for i, b in enumerate(payload)) if mask else payload)


async def by_hand(stream, cuts, light, sink_from=0, wait_at=0, client=None):
    """A server that writes `stream` in the given pieces, whatever is in them, and the messages one client gets from it in order,
    how the connection ended, what the client sent back, and how many messages never saw the library. The shortcut is on once the
    client has taken `sink_from` messages; the server waits for that after `wait_at` bytes of the stream (0: after its answer to
    the handshake; None: it waits for nothing). `client`: this one connects instead."""
    import base64
    import hashlib

    import websockets
    got, direct, sent_back, on = [], [0], bytearray(), asyncio.Event()

    async def server(reader, writer):
        head = await reader.readuntil(b"\r\n\r\n")
        key = next(ln.split(b":", 1)[1].strip() for ln in head.split(b"\r\n") if ln.lower().startswith(b"sec-websocket-key:"))
        accept = base64.b64encode(hashlib.sha1(key + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest())
        whole = b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + b"\r\n\r\n" + stream
        at, stop = 0, None if wait_at is None else len(whole) - len(stream) + wait_at
        try:
            for size in [*cuts, len(whole)]:
                if stop is not None and at < stop <= at + size:
                    writer.write(whole[at:stop])
                    size -= stop - at
                    at = stop
                    await asyncio.wait_for(on.wait(), 5)
                writer.write(whole[at:at + size])
                await writer.drain()
                at += size
                await asyncio.sleep(0.001 if size > 400 or at % 3 == 0 else 0)
            while True:
                b = await asyncio.wait_for(reader.read(65536), 0.5)
                sent_back.extend(b)
                if not b or 0x88 in [f[0] for f in unmasked(bytes(sent_back))]:
                    break
        except Exception:  # noqa: BLE001 - the client went first
            pass
        writer.close()
    srv = await asyncio.start_server(server, "127.0.0.1", 0)
    port = srv.sockets[0].getsockname()[1]
    if client is not None:
        on.set()
        await client(f"ws://127.0.0.1:{port}")
        srv.close()
        return None
    how = {"create_connection": bs._light_connection()} if light else {}
    end = None
    try:
        async with websockets.connect(f"ws://127.0.0.1:{port}", compression=None, ping_interval=None, close_timeout=1, **how) as ws:
            def sink(frames):
                direct[0] += len(frames)
                got.extend(f.decode() for f in frames)
            if light:
                assert isinstance(ws, bs._light_connection())
                ws.held = ws.recv_messages.frames
                if sink_from == 0:                           # (what came with the handshake's answer is the library's already)
                    ws.sink = sink
            if sink_from == 0:
                on.set()
            async for m in ws:
                got.append(m)
                if len(got) >= sink_from and not on.is_set() and not ws.recv_messages.frames:
                    if light:
                        ws.sink = sink
                    on.set()
            end = "ended"
    except websockets.exceptions.ConnectionClosed as e:
        end = (type(e).__name__, e.rcvd.code if e.rcvd else None, e.sent.code if e.sent else None)
    srv.close()
    return got, end, unmasked(bytes(sent_back)), direct[0]


def unmasked(b):
    """What the client sent, frame by frame: (first byte, payload)."""
    out, i = [], 0
    while i + 6 <= len(b):
        n, j = b[i + 1] & 0x7F, i + 2
        if n == 126:
            n, j = int.from_bytes(b[j:j + 2], "big"), j + 2
        mask, j = b[j:j + 4], j + 4
        out.append((b[i], bytes(c ^ mask[k % 4] for k, c in enumerate(b[j:j + n]))))
        i = j + n
    return out


SIZES = (0, 1, 2, 124, 125, 126, 127, 128, 255, 256, 257, 300, 1000, 65534, 65535, 65536, 65537, 70000)


def a_stream(rnd, n, mixed):
    """n random messages: plain ones of every size, pings and pongs, and, `mixed`, those that are the library's. Returns the frames,
    how many are plain, and how many bytes the first four messages take."""
    out, plain, four, said = [], 0, None, 0
    for k in range(n):
        size = rnd.choice(SIZES) if rnd.random() < 0.25 else rnd.randrange(1, 400)
        b = f"{k}:ü".encode()
        b = b + b"x" * (size - len(b)) if size >= len(b) else b"x" * size
        kind = rnd.random()
        if kind < 0.8 or (kind < 0.92 and not mixed):
            out.append(ws_frame(b))
            plain += 1
        elif kind < 0.86:                                    # a message in pieces, a ping between them
            a, c = len(b) // 3, 2 * len(b) // 3
            out += [ws_frame(b[:a], 0x01), ws_frame(b"in", 0x89), ws_frame(b[a:c], 0x00), ws_frame(b[c:], 0x80)]
        elif kind < 0.92:
            out.append(ws_frame(b, 0x82))                    # a binary one
        elif kind < 0.97:
            out.append(ws_frame(b"p%d" % k, 0x89))           # a ping: answered
        else:
            out.append(ws_frame(b"", 0x8A))                  # a pong nobody asked for
        said += kind < 0.92
        if said == 4 and four is None:
            four = sum(map(len, out))
    return out, plain, four


def pieces(rnd, total, how):
    if how == "one by one":
        return [1] * min(total, 1500)
    out, at = [], 0
    while at < total:
        n = rnd.choice((1, 2, 3, 5, 100, 129, 300, 1000, 5000, 65536)) if how == "small" else rnd.randrange(20_000, 262_144)
        out.append(n)
        at += n
    return out


@pytest.mark.parametrize("how,n", [("one by one", 12), ("small", 60), ("large", 400)])
@pytest.mark.parametrize("mixed", [False, True])
@pytest.mark.parametrize("sink_from,seed", [(0, 1), (0, 2), (3, 3), (3, 4), (3, None)])
def test_light_frames_give_what_the_library_alone_gives(how, n, mixed, sink_from, seed):
    """The same bytes in the same pieces, once through the library alone and once with the shortcut (from the first message on, or
    from the fourth): the same messages in the same order (one in pieces and a binary one among them), the same answers to pings,
    the same end. `seed` None: nobody waits for the shortcut, it comes when it comes."""
    import random
    rnd = random.Random(f"{how}{mixed}{seed}")
    frames, plain, four = a_stream(rnd, n, mixed)
    stream = b"".join(frames) + ws_frame((1000).to_bytes(2, "big") + b"bye", 0x88)
    cuts, wait_at = pieces(rnd, len(stream) + 129, how), None if seed is None else four if sink_from else 0
    alone = asyncio.run(by_hand(stream, cuts, False, sink_from, wait_at))
    light = asyncio.run(by_hand(stream, cuts, True, sink_from, wait_at))
    texts = lambda ms: [m if isinstance(m, str) else m.hex() for m in ms]      # noqa: E731
    assert texts(light[0]) == texts(alone[0]) and len(alone[0]) > n / 2
    assert light[1] == alone[1] == "ended"
    assert light[2] == alone[2] and light[2][-1][0] == 0x88, "the pongs and the close"
    assert alone[3] == 0 and light[3] <= plain
    if seed is not None and not mixed:                       # every plain one after the shortcut came past the library
        assert light[3] == plain if sink_from == 0 else plain - 4 <= light[3] <= plain - 3
    elif seed is not None:
        assert light[3] > 0


def test_plain_frames_go_behind_a_message_the_library_still_holds():
    """Two looks at the socket and no turn for the reader between them: what the library holds comes first, and what came behind it
    stays behind it. Once the reader has taken all of it, the shortcut is on again."""
    import websockets

    async def client(url):
        async with websockets.connect(url, compression=None, ping_interval=None, create_connection=bs._light_connection()) as ws:
            got = []
            ws.held, ws.sink = ws.recv_messages.frames, got.extend
            ws.data_received(ws_frame(b"zero") + ws_frame(b"one", 0x82) + ws_frame(b"two"))
            ws.data_received(ws_frame(b"three"))
            assert got == [b"zero"]
            assert [await ws.recv() for _ in range(3)] == [b"one", "two", "three"]
            ws.data_received(ws_frame(b"four"))
            assert got == [b"zero", b"four"]
    asyncio.run(by_hand(b"", [], None, client=client))


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_the_reader_takes_the_same_frames_with_and_without_the_shortcut(monkeypatch, seed):
    """`_take_frames` over a real connection, mixed messages in small pieces: what is worked off, in which order, and what is counted
    (a socket whose frames are not counted looks dead to the liveness watch)."""
    import random

    import websockets
    rnd = random.Random(seed)
    frames, plain, four = a_stream(rnd, 300, True)
    stream = b"".join(frames) + ws_frame((1000).to_bytes(2, "big"), 0x88)
    cuts = pieces(rnd, len(stream) + 129, "small")
    text = lambda f: bytes(f) if not isinstance(f, str) else f.encode()      # noqa: E731

    def read(light):
        seen, count = [], [0]
        monkeypatch.setattr(ingest_core, "apply_frame", lambda raw, ctx: seen.append(text(raw)))
        monkeypatch.setattr(bs, "LIGHT_FRAMES", light)
        monkeypatch.setattr(bs, "_feed_bytes", 0)
        monkeypatch.setattr(bs, "_feed_frames", 0)
        monkeypatch.setattr(bs, "_ing_cur", bs._new_ingest_window(None))
        real = websockets.connect

        async def client(url, **kw):
            async with real(url, compression=None, ping_interval=None, **({"create_connection": bs._light_connection()} if light else {})) as ws:
                await bs._take_frames(ws, bs.FrameLine(asyncio.get_running_loop()), None, count)
        asyncio.run(by_hand(stream, cuts, None, client=client))
        return seen, count[0], bs._feed_frames, bs._feed_bytes, sum((w or {}).get("light", 0) for w in (bs._ing_prev, bs._ing_cur))
    alone, light = read(False), read(True)
    assert light[0] == alone[0] and len(alone[0]) > 250
    assert light[1:3] == alone[1:3] == (len(alone[0]), len(alone[0]))
    assert alone[4] == 0 < light[4] <= plain
    assert light[3] >= alone[3] > 0, "(the library counts letters, the shortcut bytes)"


def test_a_frame_as_bytes_is_the_same_frame(monkeypatch, caplog):
    """What the shortcut hands over is bytes, not text: the same events, also where orjson leaves it to json (a price of 1E400), and one
    that is no text at all is skipped (the library would have closed the connection for it)."""
    texts = [trade(1), '[{"ev":"T","sym":"ZZA","p":1E400,"s":1,"t":1795000000002}]', '[{"ev":"T","sym":"ZZA","p":1.5,"s":2,"t":1795000000003,"x":"\\ud800"}]',
             '{"ev":"T","sym":"ZZA","p":2.5,"s":3,"t":1795000000004}', "no json", trade(5)]

    def read(frames):
        got = []
        ctx = ingest_core.FrameContext(on_bar=lambda s, b, k: got.append((s, b, k)), active={"ZZA"}, trade_listeners=[])
        line = bs.FrameLine(None, turn_s=10.0)
        line.put_all(frames, ctx)
        line._turn()
        assert len(line) == 0
        return got
    want = read(texts)
    assert len(want) == 5
    with caplog.at_level(logging.WARNING, logger=bs._logger.name):
        assert read([x.encode() for x in texts[:3]] + [b'[{"ev":"T","sym":"ZZ\xff"}]'] + [x.encode() for x in texts[3:]]) == want
    assert "could not be worked off" in caplog.text


@pytest.mark.parametrize("wrong,code", [("masked", 1002), ("too large", 1009), ("cut off", None)])
def test_a_frame_that_cannot_be_right_is_the_librarys(wrong, code):
    good = [ws_frame(b"m%d" % i) for i in range(5)]
    if wrong == "masked":
        bad = ws_frame(b"abc", mask=b"\x01\x02\x03\x04")
    elif wrong == "too large":
        bad = bytes([0x81, 127]) + (3 << 20).to_bytes(8, "big") + b"y" * 1000
    else:
        bad = ws_frame(b"z" * 900)[:500]                     # and nothing more: the connection ends inside a frame
    stream = b"".join(good) + bad
    alone = asyncio.run(by_hand(stream, [50, 200], False))
    light = asyncio.run(by_hand(stream, [50, 200], True))    # (it waits for the shortcut first)
    assert light[:3] == alone[:3]
    assert light[0] == [f"m{i}" for i in range(5)] and light[3] == 5
    assert light[1][0] == "ConnectionClosedError" and light[1][2] == code, light[1]


def test_no_websocket_no_shortcut():
    """An answer that is not 101 is the library's, body and all."""
    import websockets

    async def go():
        async def server(reader, writer):
            await reader.readuntil(b"\r\n\r\n")
            for b in (b"HTTP/1.1 403 Forb", b"idden\r\nContent-Length: 9\r\n\r", b"\nnot ", b"today"):
                writer.write(b)
                await writer.drain()
                await asyncio.sleep(0.01)
            writer.close()
        srv = await asyncio.start_server(server, "127.0.0.1", 0)
        with pytest.raises(websockets.exceptions.InvalidStatus) as e:
            async with websockets.connect(f"ws://127.0.0.1:{srv.sockets[0].getsockname()[1]}", create_connection=bs._light_connection()):
                pass
        srv.close()
        return e.value.response
    r = asyncio.run(go())
    assert r.status_code == 403 and bytes(r.body) == b"not today"


def test_when_there_is_no_shortcut(monkeypatch):
    import websockets
    assert bs._light_connection() is not None and bs.LIGHT_FRAMES is (os.environ.get("INGEST_LIGHT_FRAMES") != "0")
    monkeypatch.setattr(bs, "LIGHT_FRAMES", False)
    assert bs._light_connection() is None
    monkeypatch.setattr(bs, "LIGHT_FRAMES", True)
    monkeypatch.setattr(websockets, "connect", lambda *a, **k: None)
    assert bs._light_connection() is None, "an older library's connect does not know create_connection"


# ── C: who concludes from silence asks the line, not the clock ────────────────────────────────────────

class Reader:
    """A line on a made-up clock ({"ms": ...}), in place as the running reader's. Nothing is worked off until `work`."""

    def __init__(self, monkeypatch, clock):
        def s():
            return clock["ms"] / 1000
        monkeypatch.setattr(time, "time", s)
        self.line = bs.FrameLine(None, mono=s, wall=s, turn_s=0.0)                    # one frame a turn
        monkeypatch.setattr(self.line, "plan", lambda: None)
        monkeypatch.setattr(bs, "_line", self.line)

    def work(self, n=10 ** 9):
        while n and len(self.line):
            self.line._turn()
            n -= 1


def test_the_readers_clock(monkeypatch):
    clock, seen = {"ms": 1_000_000}, []
    r = Reader(monkeypatch, clock)
    monkeypatch.setattr(ingest_core, "apply_frame", lambda raw, ctx: seen.append((raw, bs.arrived_ms())))
    assert bs.behind_s() == 0 and bs.worked_off_to_ms() == 1_000_000
    r.line.put("a", None)
    clock["ms"] += 4_000
    r.line.put_all(["b", "c"], None)
    clock["ms"] += 3_000
    assert bs.behind_s() == 7 and bs.worked_off_to_ms() == 1_000_000
    r.work(1)
    assert bs.behind_s() == 3 and bs.worked_off_to_ms() == 1_004_000
    r.work(1)
    assert bs.worked_off_to_ms() == 1_004_000, "one that came with it still waits"
    r.work(1)
    assert bs.behind_s() == 0 and bs.worked_off_to_ms() == 1_007_000, "nothing waits: the wall clock"
    assert seen == [("a", 1_000_000), ("b", 1_004_000), ("c", 1_004_000)], "arrived_ms is the arrival, not the work"
    monkeypatch.setattr(bs, "_line", None)
    assert bs.behind_s() == 0 and bs.worked_off_to_ms() == bs.arrived_ms() == 1_007_000, "no line: the wall clock"


@pytest.mark.parametrize("asks_the_line", [True, False])
@pytest.mark.parametrize("handled", [0, 5])
def test_a_minute_whose_bars_wait_is_the_frame_it_would_have_been(monkeypatch, asks_the_line, handled):
    """The bars of a busy minute arrive 1.2 s after it, as always, and wait 20 s in memory; `handled` of the ten are worked off
    after 12.5 s. By the wall clock (the control) the frame goes out complete with half of them, or never."""
    from api.services import minute_frame_publisher as mfp
    from tests import minute_frames_fixture as fx
    from tests.test_minute_frames import DAY, R2, TEN, _bpub, _busy, _unp
    m0 = fx._unix(DAY, 10, 0) // 60
    end = (m0 + 1) * 60000
    clock = {"ms": m0 * 60000}
    r = Reader(monkeypatch, clock)
    monkeypatch.setattr(bs, "_line", None)
    pub = _bpub(R2(), clock, **({"worked_off_ms": mfp._worked_off_to_ms, "arrived_ms": mfp._bar_arrived_ms} if asks_the_line else {}))
    _busy(pub, clock, m0)                                                         # the minute before, whole and on time
    monkeypatch.setattr(bs, "_line", r.line)
    monkeypatch.setattr(mfp, "_publisher", pub)
    ctx = ingest_core.FrameContext(on_bar=lambda *a: None, active=set(), trade_listeners=[], universe=True, on_universe_am=mfp.on_am)
    before = list(pub.first_lag)
    clock["ms"] = end + 1200
    for s in TEN:
        r.line.put(json.dumps([{"ev": "AM", "sym": s, "s": m0 * 60000, "e": end, "o": 1, "h": 1, "l": 1, "c": 1, "v": 5, "av": 5}]), ctx)
    built = []
    for ms in range(1500, 23_000, 250):
        clock["ms"] = end + ms
        if ms == 12_500:
            r.work(handled)
        if ms == 21_000:
            assert not (asks_the_line and built), "nothing is said while they wait"
            r.work()
        built.extend(pub.tick())
        pub.encode_pending()
    if asks_the_line:
        assert [(f["minute"], f["complete"], len(f["blocks"][0][2]), len(f["blocks"])) for f in built] == [(m0, True, 10, 1)]
        assert pub.stats["burst_missing"] == pub.stats["late"] == 0 and _unp(pub) == set()
        assert pub.stats["frames_held"] == 0, "judged as if nothing had waited"
        assert [b - a for a, b in zip(before, pub.first_lag)] == [10 * (i == mfp._edge_index(mfp.FIRST_LAG_EDGES_MS, 1200)) for i in range(len(before))], \
            "a bar's lateness is its arrival's"
    elif handled:
        assert [(f["complete"], len(f["blocks"][0][2])) for f in built] == [(True, 5)], "the control: whole, it says, with half of them"
    else:
        assert built == [] and pub.stats["burst_missing"] == 1, "the control: a hole, though no bar was lost"


def test_the_loops_sleep_and_the_day_go_by_it_too():
    """How long the publisher's loop sleeps, and which day it asks for: at 09:35:04.9 with frames that wait since 09:34:58 the next
    file is not due in 0.1 s, and at midnight the old day's last minutes come first."""
    from api.services import minute_frame_publisher as mfp
    from tests import minute_frames_fixture as fx
    from tests.test_minute_frames import DAY, R2, _bpub
    wall, behind = [fx._unix(DAY, 9, 35) * 1000 + 4_900], [0]
    pub = _bpub(R2(), {"ms": wall[0]}, worked_off_ms=lambda: wall[0] - behind[0])
    assert pub.next_wait_s() == pub.next_wait_s(wall[0]) == pytest.approx(0.105)
    behind[0] = 6_900
    assert pub.next_wait_s() == pub.next_wait_s(wall[0] - 6_900) == 1.0
    asked = []
    pub._first_minute = lambda now: asked.append(now)            # (None: no day is needed)
    assert pub.day_needed() is None and asked == [wall[0] - 6_900]
    assert mfp.Publisher(put=None, get=None, now_ms=lambda: 5)._worked_off() == 5, "nobody hands it a clock: its own"


def test_the_running_publisher_has_the_readers_clock(monkeypatch):
    from api.services import minute_frame_publisher as mfp
    monkeypatch.setattr(mfp, "_publisher", None)
    monkeypatch.setattr(mfp, "_with_daily", lambda: False)
    p = mfp.publisher()
    assert p._worked_off is mfp._worked_off_to_ms and p._arrived is mfp._bar_arrived_ms
    monkeypatch.setattr(bs, "worked_off_to_ms", lambda: 111)
    monkeypatch.setattr(bs, "arrived_ms", lambda: 222)
    assert p._worked_off() == 111 and p._arrived() == 222
    monkeypatch.setattr(mfp, "_publisher", None)

"""READ FIRST, WORK AFTER (bar_stream.FrameLine, 2026-12-31): both sockets are emptied into memory, and the work follows in turns.

At 09:30:05 ET that day Massive closed both sockets at once ("slow_consumer"): the reader took frames only as fast as it worked them
off, and what it had not taken grew too large at the vendor. What must hold now:

  F1  a burst never keeps the loop from its other work: TURN_S at a time, and the sockets, the 50 ms batches and the timers in between
  F2  one line for both sockets, in the order the frames arrived; a new one never overtakes one that waits
  F3  an event is applied once however long its second copy waited: the filter's clock is the arrival, not the work
  F4  a socket is down only when its last frame has been worked off: a frame from before a break never lands behind the new epoch
  F5  the memory has an end: with LINE_MAX_BYTES waiting nothing more is taken, and it goes on when half of it is done
  F6  a frame that cannot be worked off stops nothing; a stopped reader works nothing more off
  F7  INGEST_READ_FIRST=0 is the reader as it was
  F8  how far behind it ran is in the status, and one line a minute in the log
  F9  a real connection to a vendor that hangs up on a slow reader: cut the old way, never the new way, and every trade counted once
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


@pytest.fixture(params=["the library's queue is readable", "it is not"])
def both_ways(request, world, monkeypatch):  # noqa: F811
    if request.param.startswith("the"):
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
    """The real reader over the made-up sockets; `then(stop)` runs when both are live."""
    task = asyncio.create_task(bs._run_websocket(on_bar, policy=mr.MaxConnLadder(min_gap_s=0.05), standby_policy=mr.MaxConnLadder(min_gap_s=0.05)))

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


# ── F5, F6: the end of the memory, an error, a stop ───────────────────────────────────────────────────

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
    real = ingest_core.apply_frame

    def work(raw, ctx):
        if '"q":3,' in raw.replace(" ", ""):
            raise RuntimeError("made up")
        return real(raw, ctx)
    monkeypatch.setattr(ingest_core, "apply_frame", work)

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


@pytest.mark.parametrize("read_first", [False, True])
def test_a_vendor_that_hangs_up_on_a_slow_reader(monkeypatch, tmp_path, read_first):
    """200,000 trades (26 MB) on each connection in 2.5 s, and 20 us of work for each trade beside the reading: twice what one loop can
    do in that time. The vendor lets 1 MB wait for a connection (and the computers' own buffers hold a few)."""
    from api.services import bars_live_ingest
    frames, trades = 20_000, 200_000
    vendor = tmp_path / "vendor.py"
    vendor.write_text(VENDOR, encoding="utf-8")
    p = subprocess.Popen([sys.executable, str(vendor), str(frames), "2.5", "1000000"], stdout=subprocess.PIPE, text=True)
    try:
        port = int(p.stdout.readline())
        monkeypatch.setenv("INGEST_HOT_STANDBY", "1")
        monkeypatch.setattr(bs, "READ_FIRST", read_first)
        monkeypatch.setattr(bs, "_WS_URL", f"ws://127.0.0.1:{port}")
        monkeypatch.setattr(bs, "_API_KEY", "k-not-real")
        monkeypatch.setattr(bs, "STANDBY_START_DELAY_S", 0.05)
        monkeypatch.setattr(bs, "_live_sockets", set())
        monkeypatch.setattr(bs, "_hot", {"enabled": False, "dedup": None, "connects": [0, 0], "gaps": 0})
        monkeypatch.setattr(bs, "_universe_stream_enabled", lambda: False)
        monkeypatch.setattr(bars_live_ingest, "mark_connected", lambda *a, **k: None)
        volume, n, down = collections.Counter(), [0], []

        def on_bar(sym, b, kind):
            n[0] += 1
            volume[sym] += b["s"]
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
        asyncio.run(go())
        if read_first:
            assert not down and json.loads(p.stdout.readline())["cut"] == []
            assert n[0] == trades
            assert volume == collections.Counter({s: v for s, v in _expected(frames).items()}), "every trade once"
        else:
            assert down, "the old way: this rail would prove nothing if the vendor let it pass"
    finally:
        p.kill()
        p.wait()


def _expected(frames):
    c = collections.Counter()
    for f in range(frames):
        for k in range(10):
            c["ZZ" + chr(65 + (f + k) % 26)] += 1 + (f + k) % 7
    return c

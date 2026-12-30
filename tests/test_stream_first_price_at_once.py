"""A new ticker's first live price leaves the servers at once (2026-12-29, the owner: "need everything under 60 ms").

A member switches to a ticker nobody was watching at that timeframe. Two waits stood between the chart's connection and its
first live bar, 82-93 ms (p50) on production: stream-edge held the change for DEBOUNCE_S before it asked stream-ingest, and
stream-ingest left the ticker's candles in the buffer until its next batch tick. Both are gone for the first change; a burst
is still one message per DEBOUNCE_S, and quotes still go out on the tick.

The intervals here are 1 s, so "at once" and "on the tick" cannot be mixed up on a slow machine. Synthetic ZZ* symbols."""
from __future__ import annotations

import asyncio
import copy
import socket

import pytest

from api.services import bar_stream as bs
from api.services import feed_client as fc
from api.services import feed_protocol as fp
from api.services import ingest_feed_server as ifs
from api.services import ingest_runtime as ir
from api.services.remote_broadcaster import RemoteBroadcaster
from tests.test_stream_ingest_runtime import MIN, T0, Rig, bars_in, prices_in, until
from tests.test_stream_ingest_skeleton import FakeConn, desired, enc, hello, run_until

SECRET = "test-secret-not-real"
LONG = 1.0      # the edge's DEBOUNCE_S and the ingest's BATCH_INTERVAL_S in these tests
SOON = 0.5      # "at once", with room for a slow machine


@pytest.fixture(autouse=True)
def _slow_intervals(monkeypatch):
    monkeypatch.setattr(fc, "DEBOUNCE_S", LONG)
    monkeypatch.setattr(fc, "POLL_S", 30.0)            # never the poll: only the change itself may send
    monkeypatch.setattr(ifs, "BATCH_INTERVAL_S", LONG)
    monkeypatch.setattr(ifs, "HELLO_TIMEOUT_S", 5.0)
    for v in ("STREAM_DESIRED_AT_ONCE_ENABLED", "INGEST_SNAPSHOT_AT_ONCE_ENABLED", "STREAM_INGEST_CONNECT", "STREAM_SCOPED_CHANNELS"):
        monkeypatch.delenv(v, raising=False)
    names = ("_active", "_active_channels", "_sub_owners", "_pending_subscribe", "_pending_unsubscribe")
    saved = {n: copy.deepcopy(getattr(bs, n)) for n in names}
    yield
    for n in names:
        cur = getattr(bs, n)
        cur.clear()
        cur.update(saved[n])


# ── stream-edge: the change of a member's switch ─────────────────────────────

class Wire:
    """The feed connection: every `desired` that went out, and when."""

    def __init__(self):
        self.sent: list = []

    async def send(self, data):
        self.sent.append((asyncio.get_running_loop().time(), fp.decode(data)))

    def keys(self, i=-1):
        return set(self.sent[i][1].keys)


async def _edge(*first, side=None):
    """An edge whose connection is up and has sent its set (`first`: the pairs its charts show already)."""
    rb = RemoteBroadcaster()
    client = fc.FeedClient(rb, url="ws://test.invalid", secret=SECRET, client_id="edge-1", owners_fn=lambda: {}, side=side)
    client._loop, client._changed, client._new_key = asyncio.get_running_loop(), asyncio.Event(), asyncio.Event()
    qs = {p: rb.subscribe(*p, v2=True) for p in first}
    client._changed.clear()
    client._new_key.clear()
    wire = Wire()
    await client._send_desired(wire, force=True)        # the connection's first message, as _session sends it
    return rb, client, wire, asyncio.create_task(client._desired_loop(wire, asyncio.Event())), qs


async def _end(*tasks):
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


def test_a_switch_reaches_ingest_at_once():
    async def go():
        rb, client, wire, task, _ = await _edge(("ZZA", "5"))
        t0 = asyncio.get_running_loop().time()
        rb.subscribe("ZZB", "5", v2=True)
        rb.subscribe("ZZB", "60", v2=True)              # one connection's pairs: one message
        await until(lambda: len(wire.sent) == 2, SOON)
        assert wire.sent[1][0] - t0 < SOON
        assert wire.keys() == {("ZZA", "5"), ("ZZB", "5"), ("ZZB", "60")}
        assert client.counters["desired_at_once"] == 1
        await _end(task)
    asyncio.run(go())


def test_a_burst_is_still_one_message_per_debounce_and_loses_nothing():
    async def go():
        rb, client, wire, task, _ = await _edge()
        rb.subscribe("ZZA", "5", v2=True)
        await until(lambda: len(wire.sent) == 2, SOON)  # the first one: at once
        await asyncio.sleep(0.5 * LONG)
        for sym in ("ZZB", "ZZC", "ZZD", "ZZE"):        # a member runs down a list
            rb.subscribe(sym, "5", v2=True)
            await asyncio.sleep(0.05)
        assert len(wire.sent) == 2, "the rest of the burst waits for the debounce"
        await until(lambda: len(wire.sent) == 3, LONG + SOON)
        gap = wire.sent[2][0] - wire.sent[1][0]
        assert LONG - 0.02 <= gap < 1.4 * LONG, "one message per debounce, and only the REST of it is waited for"
        assert wire.keys() == {(s, "5") for s in ("ZZA", "ZZB", "ZZC", "ZZD", "ZZE")}
        await asyncio.sleep(0.2)
        assert len(wire.sent) == 3
        await _end(task)
    asyncio.run(go())


def test_a_chart_that_only_left_waits_as_ever():
    async def go():
        rb, client, wire, task, qs = await _edge(("ZZA", "5"), ("ZZB", "5"))
        rb.unsubscribe("ZZA", "5", qs[("ZZA", "5")])
        await asyncio.sleep(SOON)
        assert len(wire.sent) == 1
        await until(lambda: len(wire.sent) == 2, LONG)
        assert wire.keys() == {("ZZB", "5")}
        await _end(task)
    asyncio.run(go())


def test_the_last_names_connection_closing_does_not_hold_up_the_next_one():
    """While a member types, the last letter's connection closes as the next one opens, in either order."""
    async def go():
        rb, client, wire, task, qs = await _edge(("ZZA", "5"), ("ZZB", "5"))
        rb.unsubscribe("ZZA", "5", qs[("ZZA", "5")])
        await asyncio.sleep(0.1)                        # the wait for the one that left has begun
        t0 = asyncio.get_running_loop().time()
        rb.subscribe("ZZC", "5", v2=True)
        await until(lambda: len(wire.sent) == 2, SOON)
        assert wire.sent[1][0] - t0 < SOON
        assert wire.keys() == {("ZZB", "5"), ("ZZC", "5")}
        # ... and a message that only drops keys does not take the next switch's place
        await asyncio.sleep(0.1)
        rb.unsubscribe("ZZB", "5", qs[("ZZB", "5")])
        await until(lambda: len(wire.sent) == 3, LONG + SOON)
        t0 = asyncio.get_running_loop().time()
        rb.subscribe("ZZD", "5", v2=True)
        await until(lambda: len(wire.sent) == 4, SOON)
        assert wire.sent[3][0] - t0 < SOON
        await _end(task)
    asyncio.run(go())


def test_a_second_member_on_a_key_already_live_asks_for_nothing():
    async def go():
        rb, client, wire, task, _ = await _edge(("ZZA", "5"))
        rb.subscribe("ZZA", "5", v2=True)
        assert not client._new_key.is_set()
        await asyncio.sleep(LONG + 0.2)
        assert len(wire.sent) == 1
        await _end(task)
    asyncio.run(go())


def test_a_key_that_left_and_came_back_is_new_again():
    async def go():
        rb, client, wire, task, qs = await _edge(("ZZA", "5"))
        rb.unsubscribe("ZZA", "5", qs[("ZZA", "5")])
        await until(lambda: len(wire.sent) == 2, LONG + SOON)       # ingest let it go
        await until(lambda: rb._sent_keys == frozenset(), SOON)
        rb.subscribe("ZZA", "5", v2=True)
        await until(lambda: len(wire.sent) == 3, SOON)
        assert wire.keys() == {("ZZA", "5")}
        await _end(task)
    asyncio.run(go())


def test_the_edge_switch_puts_the_old_wait_back(monkeypatch):
    monkeypatch.setenv("STREAM_DESIRED_AT_ONCE_ENABLED", "0")

    async def go():
        rb, client, wire, task, _ = await _edge()
        assert client.at_once is False and client.status()["desired_at_once"] is False
        rb.subscribe("ZZA", "5", v2=True)
        await asyncio.sleep(SOON)
        assert len(wire.sent) == 1, "the change waits DEBOUNCE_S from itself, as before"
        await until(lambda: len(wire.sent) == 2, LONG)
        await _end(task)
    asyncio.run(go())


def test_only_a_bars_only_pod_sends_at_once():
    """web builds the NH/NL universe into every message: its rhythm stays."""
    class Side:
        def desired_extras(self):
            return {}, frozenset()

    async def go():
        rb, client, wire, task, _ = await _edge(side=Side())
        assert client.at_once is False
        rb.subscribe("ZZA", "5", v2=True)
        await asyncio.sleep(SOON)
        assert len(wire.sent) == 1
        await _end(task)
        rb, client, wire, task, _ = await _edge()
        assert client.at_once is True and client.status()["desired_at_once"] is True
        await _end(task)
    asyncio.run(go())


# ── stream-ingest: the new key's candles ─────────────────────────────────

OWN = {"bars": {"ZZA": frozenset({"AM", "A", "T"}), "ZZB": frozenset({"AM", "A", "T"})}}
HELD = (("ZZA", "1"), ("ZZB", "1"))


async def _live(rig):
    """An edge that shows ZZA and ZZB at 1m, both trading: their 5m candles exist before anybody asks for them."""
    conn = FakeConn([hello("edge-1"), desired(owners=OWN, keys=frozenset(HELD))])
    task = await run_until(conn, rig.srv, lambda: ("ZZB", "1") in rig.rt._key_routes, timeout=5)
    rig.trade("ZZA", T0 + 1_000, 10.5)
    rig.trade("ZZB", T0 + 1_000, 20.5)
    rig.flush_timers()
    await until(lambda: bars_in(conn, ("ZZA", "1")) and bars_in(conn, ("ZZB", "1")) and prices_in(conn, "ZZB"), 5)
    return conn, task           # (their batch went out on a tick: the next tick is LONG away)


def _want(conn, *keys):
    conn.inbox.put_nowait(desired(gen=1, owners=OWN, keys=frozenset(keys)))


def test_a_new_keys_candles_leave_before_the_batch_tick():
    async def go():
        rig = Rig()
        conn, task = await _live(rig)
        t0 = asyncio.get_running_loop().time()
        _want(conn, *HELD, ("ZZA", "5"))
        await until(lambda: bars_in(conn, ("ZZA", "5")), 5)
        assert asyncio.get_running_loop().time() - t0 < SOON
        assert bars_in(conn, ("ZZA", "5"))[-1].bar["c"] == 10.5
        assert rig.srv.counters.snapshots_at_once >= 1
        assert [b.seq for b in conn.sent] == list(range(1, len(conn.sent) + 1)), "one sequence, no gap"
        await _end(task)
    asyncio.run(go())


def test_the_ingest_switch_leaves_them_to_the_tick(monkeypatch):
    monkeypatch.setenv("INGEST_SNAPSHOT_AT_ONCE_ENABLED", "0")

    async def go():
        rig = Rig()
        conn, task = await _live(rig)
        _want(conn, *HELD, ("ZZA", "5"))
        await asyncio.sleep(SOON)
        assert not bars_in(conn, ("ZZA", "5"))
        await until(lambda: bars_in(conn, ("ZZA", "5")), 5)
        assert rig.srv.counters.snapshots_at_once == 0
        await _end(task)
    asyncio.run(go())


def test_the_quotes_keep_the_tick():
    async def go():
        rig = Rig()
        conn, task = await _live(rig)
        n = len(conn.sent)
        rig.trade("ZZB", T0 + 2_000, 21.0)                        # a held symbol's quote moves
        _want(conn, *HELD, ("ZZA", "5"))
        await until(lambda: bars_in(conn, ("ZZA", "5")), SOON)
        assert all("ZZB" not in b.prices for b in conn.sent[n:]), "a changed quote waits for its tick"
        await until(lambda: any(p["price"] == 21.0 for p in prices_in(conn, "ZZB")), 5)
        await _end(task)
    asyncio.run(go())


def test_a_message_that_adds_nothing_sends_nothing_early():
    async def go():
        rig = Rig()
        conn, task = await _live(rig)
        n = rig.srv.counters.snapshots_at_once
        _want(conn, ("ZZA", "1"))                                 # a chart left: nothing new to send
        await until(lambda: rig.srv.counters.desired_total == 2, 5)
        await asyncio.sleep(0.1)
        assert rig.srv.counters.snapshots_at_once == n
        _want(conn, ("ZZA", "1"), ("ZZA", "5"))
        await until(lambda: rig.srv.counters.snapshots_at_once == n + 1, SOON)
        await _end(task)
    asyncio.run(go())


def test_switch_after_switch_does_not_push_the_tick_back():
    """A member runs through the timeframes, one every 0.2 s: the quotes still go out once per interval, not once per
    interval AFTER the last switch."""
    async def go():
        rig = Rig()
        conn, task = await _live(rig)
        loop = asyncio.get_running_loop()
        end = loop.time() + 3.2 * LONG
        i, ticks = 0, 0
        while loop.time() < end:
            i += 1
            n = len(prices_in(conn, "ZZB"))
            rig.trade("ZZB", T0 + 2_000 + i * 1_000, 21.0 + i)
            _want(conn, *HELD, ("ZZA", ("5", "15", "30", "60")[i % 4]))
            await asyncio.sleep(0.2)
            ticks += len(prices_in(conn, "ZZB")) > n
        assert rig.srv.counters.snapshots_at_once >= 6
        assert ticks >= 2, "the quotes starved behind the early batches"
        await _end(task)
    asyncio.run(go())


# ── both, over a real connection ────────────────────────────────────────

def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.mark.parametrize("on", [True, False])
def test_from_the_charts_subscribe_to_its_first_bar_over_the_real_wire(monkeypatch, on):
    pytest.importorskip("websockets.asyncio.server")
    from api import stream_ingest_main as main
    monkeypatch.setenv("PUSH_SECRET", SECRET)
    monkeypatch.setattr(ir.IngestRuntime, "vendor_connected", property(lambda self: True))
    if not on:
        monkeypatch.setenv("STREAM_DESIRED_AT_ONCE_ENABLED", "0")
        monkeypatch.setenv("INGEST_SNAPSHOT_AT_ONCE_ENABLED", "0")
    port = _free_port()

    async def go():
        rt = ir.IngestRuntime(seed_fetcher=lambda s: [], seeding=False)
        srv = main.build_server(rt)
        stop = asyncio.Event()
        serving = asyncio.create_task(main.serve_forever(port, srv, stop))
        for _ in range(200):
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                    break
            except OSError:
                await asyncio.sleep(0.02)
        rb = RemoteBroadcaster()
        client = fc.FeedClient(rb, url=f"ws://127.0.0.1:{port}/internal/feed", secret=SECRET, client_id="edge-e2e",
                               owners_fn=lambda: {"bars": {"ZZA": frozenset({"AM", "A", "T"})}})
        cstop = asyncio.Event()
        running = asyncio.create_task(client.run(cstop))
        q1 = rb.subscribe("ZZA", "1", v2=True)
        await until(lambda: ("ZZA", "1") in rt._key_routes, 10)
        rt.on_bar("ZZA", {"t": T0 + 1000, "p": 10.5, "s": 100, "c": []}, "T")
        await until(lambda: not q1.empty(), 10)
        await asyncio.sleep(LONG + 0.1)                 # quiet
        loop = asyncio.get_running_loop()
        t0 = loop.time()
        q5 = rb.subscribe("ZZA", "5", v2=True)          # the member switches the chart to 5m
        await until(lambda: not q5.empty(), 10)
        took = loop.time() - t0
        assert q5.get_nowait()["bar"]["c"] == 10.5
        if on:
            assert took < SOON, took
        else:
            assert took >= LONG - 0.05, took            # the debounce alone
        cstop.set()
        stop.set()
        await _end(running)
        await asyncio.wait_for(serving, 15)
    asyncio.run(go())

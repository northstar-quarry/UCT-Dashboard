"""CAN A WISH GET LOST? (2026-12-31, with INGEST_WISHES_BY_CHANGE; feed_protocol.DesiredUnion `by_change`.)

The price server works out what a chart server's list changes from the list it holds of it. A ticker that got lost there would be
a chart without a live price. Both ends are the real ones here (RemoteBroadcaster and FeedClient; the price server with its
runtime; a websocket between them), and a wish counts as kept when the ticker's next trade reaches the chart.

  N1 the chart server's connection breaks and comes back
  N2 the price server restarts
  N3 the chart server restarts, under its old name or a new one
  N4 a change that builds on something the other side does not have: a chart server sends no changes, only whole lists; a
     numbered change out of its order is refused, and the next whole list puts everything right
  N5 this version and the one before it write and read the same bytes
  N6 many changes at once, and changes while the list before them is made or under way
  N7 a list that arrives twice, and one that comes late from an older connection
  N8 the work of a change fails halfway: the look once a minute puts it right
Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio
import itertools
import logging
import random
import socket
import time

import pytest

pytest.importorskip("websockets.asyncio.server")

from api import stream_ingest_main as main
from api.services import bar_broadcaster as bbm
from api.services import bar_stream as bs
from api.services import feed_client as fc
from api.services import feed_protocol as fp
from api.services import ingest_feed_server as ifs
from api.services import ingest_runtime as ir
from api.services.remote_broadcaster import RemoteBroadcaster
from tests.test_stream_ingest_runtime import MIN, _env_and_state  # noqa: F401 -- fixture (a closed chart's ticker leaves at once)
from tests.test_stream_ingest_skeleton import FakeConn, desired, enc, hello, run_until

SECRET = "test-secret-not-real"
FULL = frozenset({"AM", "A", "T"})
_price = itertools.count(1000)


@pytest.fixture(autouse=True)
def _pace(monkeypatch):
    monkeypatch.delenv("INGEST_WISHES_BY_CHANGE", raising=False)
    monkeypatch.setenv("PUSH_SECRET", SECRET)
    monkeypatch.setattr(fc, "POLL_S", 30.0)               # never the poll: what is lost stays lost, and is seen here
    monkeypatch.setattr(fc, "RECONNECT_MIN_S", 0.3)
    monkeypatch.setattr(ifs, "STATUS_INTERVAL_S", 0.02)
    monkeypatch.setattr(ifs, "EXPIRE_INTERVAL_S", 0.05)
    monkeypatch.setattr(bbm, "_session_minute_ok", lambda sym, m: True)   # a chart's wish is looked at here, not the hours: green on a closed day too


async def _until(cond, timeout=8.0):
    end = time.monotonic() + timeout
    while not cond():
        if time.monotonic() > end:
            raise AssertionError("condition not reached")
        await asyncio.sleep(0.005)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Prices:
    """The price server as the service runs it, one process after the other on one port."""

    def __init__(self):
        self.port = _free_port()

    async def start(self):
        for n in ("_active", "_active_channels", "_sub_owners", "_pending_subscribe", "_pending_unsubscribe"):
            getattr(bs, n).clear()                        # a new process has asked the vendor for nothing yet
        self.rt = ir.IngestRuntime(seed_fetcher=lambda s: [], seeding=False)
        self.srv, self.stop = main.build_server(self.rt), asyncio.Event()
        assert self.srv.union.by_change
        self.task = asyncio.create_task(main.serve_forever(self.port, self.srv, self.stop))

        def up():
            try:
                with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                    return True
            except OSError:
                return False
        while not await asyncio.to_thread(up):
            await asyncio.sleep(0.01)
        return self

    async def end(self):
        self.stop.set()
        await asyncio.wait_for(self.task, 15)

    def breaks(self, name="edge-1"):
        """The line is cut: nobody says goodbye."""
        self.srv.clients[name].conn.transport.abort()


class Edge:
    """A chart server: the browsers' charts, and the real client that asks for them."""

    def __init__(self, prices, name="edge-1"):
        self.rb, self.charts, self.building = RemoteBroadcaster(), {}, None
        self.client = fc.FeedClient(self.rb, url=f"ws://127.0.0.1:{prices.port}/internal/feed", secret=SECRET, client_id=name,
                                    owners_fn=self._owners)
        self.stop, self.task = asyncio.Event(), None

    def _owners(self):
        owners = {"bars": {s: FULL for s, _ in self.rb.desired_keys()}}
        if self.building is not None:
            self.building()                               # (on the client's own thread, between its two looks at the charts)
        return owners

    def open(self, *names, key="5"):
        for s in names:
            self.charts[(s, key)] = self.rb.subscribe(s, key, v2=True)

    def close(self, *names, key="5"):
        for s in names:
            self.rb.unsubscribe(s, key, self.charts.pop((s, key)))

    def start(self):
        self.task = asyncio.create_task(self.client.run(self.stop))
        return self

    async def end(self):
        self.stop.set()
        await asyncio.wait_for(self.task, 10)


async def every_chart_is_live(prices, *edges):
    """The price server asks for exactly what the open charts need, and each chart gets its ticker's next trade."""
    srv, rt = prices.srv, prices.rt
    want = {p for e in edges for p in e.charts}
    names = {s for s, _ in want}
    try:
        await _until(lambda: srv.union.keys() == want == rt._keys == set(rt._key_routes)
                     and {s for s, o in bs._sub_owners.items() if o.get(ir.REMOTE_OWNER)} == names == rt._interest)
    except AssertionError:
        raise AssertionError(f"lost {sorted(want - srv.union.keys())} of the list, {sorted(want - set(rt._key_routes))} of the "
                             f"routes; left over {sorted(srv.union.keys() - want)}") from None
    assert srv.union.channels() == {s: FULL for s in names} == dict(srv.union.held()) and srv.union.off_by() == {}
    p = next(_price) / 100
    for s in names:
        rt.on_bar(s, {"t": int(rt.bc._clock_ms()), "p": p, "s": 100, "c": []}, "T")
    got: set = set()

    def all_got():
        for e in edges:
            for pair, q in e.charts.items():
                while not q.empty():
                    if q.get_nowait()["bar"]["c"] == p:
                        got.add((id(e), pair))
        return len(got) == sum(len(e.charts) for e in edges)
    await _until(all_got)
    # a chart server sends its hello and whole lists, nothing else, and none was refused
    assert srv.counters.patches_total == 0 == srv.counters.protocol_closes and srv.counters.extra == {}


# ── N1 ─────────────────────────────────────────────

@pytest.mark.parametrize("lease_s", (30.0, 0.05), ids=("its list is still held", "its list was let go"))
@pytest.mark.parametrize("noticed", (False, True), ids=("before it knows", "while it is away"))
def test_n1_the_connection_breaks_and_charts_open_and_close_meanwhile(noticed, lease_s):
    async def go():
        prices = await Prices().start()
        prices.srv.union.lease_s = lease_s
        a, b = Edge(prices).start(), Edge(prices, "edge-2").start()
        a.open("ZZA", "ZZB", "ZZC")
        a.open("ZZA", key="60")
        b.open("ZZC", "ZZE")
        await every_chart_is_live(prices, a, b)
        prices.breaks()
        if noticed:
            await _until(lambda: not a.client.connected and "edge-1" not in prices.srv.clients)
            if lease_s < 1:
                await _until(lambda: "edge-1" not in prices.srv.union.clients())
        a.close("ZZA", "ZZC")                             # (the other chart server still shows ZZC, and ZZE already)
        a.open("ZZD", "ZZE")
        await _until(lambda: a.client.counters["connects"] == 2)
        await every_chart_is_live(prices, a, b)
        a.open("ZZA", "ZZC")
        await every_chart_is_live(prices, a, b)
        await asyncio.gather(a.end(), b.end())
        await prices.end()
    asyncio.run(go())


# ── N2 ─────────────────────────────────────────────

@pytest.mark.parametrize("meanwhile", ("charts open and close", "nothing changes"))
def test_n2_the_price_server_restarts(meanwhile):
    async def go():
        prices = await Prices().start()
        edges = [Edge(prices, f"edge-{i}").start() for i in range(3)]
        for i, e in enumerate(edges):
            e.open("ZZA", f"ZZB{i}", f"ZZC{i}")
        await every_chart_is_live(prices, *edges)
        epoch = prices.srv.epoch
        await prices.end()
        for i, e in enumerate(edges):
            if meanwhile != "nothing changes":
                e.close(f"ZZB{i}")
                e.open(f"ZZD{i}")
        await prices.start()                              # a new process that knows nobody
        assert prices.srv.epoch != epoch
        await _until(lambda: all(e.client.connected for e in edges) and len(prices.srv.clients) == 3)
        await every_chart_is_live(prices, *edges)
        await asyncio.gather(*(e.end() for e in edges))
        await prices.end()
    asyncio.run(go())


# ── N3 ─────────────────────────────────────────────

@pytest.mark.parametrize("how", ("the same name", "a new name", "a new name, up before the old one ends"))
def test_n3_the_chart_server_restarts(how):
    async def go():
        prices = await Prices().start()
        prices.srv.union.lease_s = 1.5
        old = Edge(prices).start()
        old.open("ZZA", "ZZB")
        await every_chart_is_live(prices, old)
        new = Edge(prices, "edge-1" if how == "the same name" else "edge-9")
        new.open("ZZB", "ZZC")                            # its browsers come back to it, with other charts
        if how.endswith("ends"):
            new.start()
            await every_chart_is_live(prices, old, new)
            await old.end()
        else:
            left = time.monotonic()
            await old.end()
            await _until(lambda: "edge-1" not in prices.srv.clients)
            await asyncio.sleep(0.2)                      # (the ended leases are looked for every 0.05 s here)
            held = ("ZZA", "5") in prices.srv.union.keys()
            assert held or time.monotonic() - left > 1.4, "held for a while: a restart leaves the tape as it is"
            new.start()
        await _until(lambda: how == "the same name" or "edge-1" not in prices.srv.union.clients())
        await every_chart_is_live(prices, new)            # what only the old one had is gone, what both had is not
        await new.end()
        await prices.end()
    asyncio.run(go())


# ── N4 ─────────────────────────────────────────────

def _server():
    now = [1000.0]
    rt = ir.IngestRuntime(seed_fetcher=lambda s: [], seeding=False)
    srv = ifs.IngestFeedServer(secret=SECRET, epoch=7, monotonic=lambda: now[0], on_delta=rt.on_delta, data=rt)
    return srv, rt


def _list(gen, *names):
    return desired(gen, {"bars": {s: FULL for s in names}}, frozenset((s, "5") for s in names))


def _patch(gen, seq, *names):
    return enc(fp.Patch(gen=gen, seq=seq, owners={"bars": {s: FULL for s in names}}, keys_add=frozenset((s, "5") for s in names)))


def _as_held(srv, rt, *names):
    keys = {(s, "5") for s in names}
    return (srv.union.keys() == keys == rt._keys and dict(srv.union.held()) == {s: FULL for s in names} == srv.union.channels())


@pytest.mark.parametrize("wrong", ("before this connection's list", "one was skipped", "the same again"))
def test_n4_a_change_on_top_of_what_the_server_does_not_have_is_refused_whole(wrong):
    async def go():
        srv, rt = _server()
        await asyncio.wait_for(srv.handle(FakeConn([hello("edge-1", 1), _list(1, "ZZA", "ZZB"), EOFError])), 3)
        assert _as_held(srv, rt, "ZZA", "ZZB")
        more = {"before this connection's list": [_patch(2, 1, "ZZC")],
                "one was skipped": [_list(2, "ZZA", "ZZB"), _patch(2, 2, "ZZC")],
                "the same again": [_list(2, "ZZA"), _patch(2, 1, "ZZB"), _patch(2, 1, "ZZC")]}[wrong]
        conn = FakeConn([hello("edge-1", 2), *more, _list(2, "ZZX")])
        await asyncio.wait_for(srv.handle(conn), 3)
        assert conn.closed[0] == ifs.CLOSE_POLICY and "PatchOutOfOrder" in conn.closed[1]
        assert _as_held(srv, rt, "ZZA", "ZZB"), "nothing of it was taken, and nothing after it"
        await asyncio.wait_for(srv.handle(FakeConn([hello("edge-1", 3), _list(3, "ZZB", "ZZC"), EOFError])), 3)
        assert _as_held(srv, rt, "ZZB", "ZZC")
    asyncio.run(go())


# ── N5 ─────────────────────────────────────────────

#: as the version before INGEST_WISHES_BY_CHANGE wrote them (55402f1502)
WIRE = {
    b'{"v":1,"k":"hello","client_id":"edge-1","gen":1798750000123}': fp.Hello(client_id="edge-1", gen=1798750000123),
    b'{"v":1,"k":"desired","gen":1798750000123,"owners":{"bars":{"ZZ.B":["AM","A","T"],"ZZA":["AM","A","T"]},"nhnl":{"ZZD":["T"]},'
    b'"volume":{"ZZC":["AM","A"]}},"keys":[["ZZ.B","1"],["ZZA","5"],["ZZA","60e"]],"nhnl_seeds":{"ZZD":{"hod":11.5,"lod":9.25,'
    b'"nh":2,"nl":0,"last":10.0,"sk":20261231}},"tas_syms":["ZZA"]}':
        fp.Desired(gen=1798750000123, owners={"bars": {"ZZA": FULL, "ZZ.B": FULL}, "volume": {"ZZC": frozenset({"AM", "A"})},
                                              "nhnl": {"ZZD": frozenset({"T"})}},
                   keys=frozenset({("ZZA", "5"), ("ZZA", "60e"), ("ZZ.B", "1")}), tas_syms=frozenset({"ZZA"}),
                   nhnl_seeds={"ZZD": {"hod": 11.5, "lod": 9.25, "nh": 2, "nl": 0, "last": 10.0, "sk": 20261231}}),
}


@pytest.mark.parametrize("wire", WIRE, ids=("hello", "a whole list"))
def test_n5_both_versions_write_and_read_the_same(wire):
    assert fp.encode(WIRE[wire]) == wire                  # this chart server to the last price server
    assert fp.decode(wire) == WIRE[wire] == fp.decode(wire)        # the last chart server to this price server (also a second time)


# ── N6 ─────────────────────────────────────────────

@pytest.mark.parametrize("seed", range(3))
def test_n6_many_charts_open_and_close_within_a_few_milliseconds(seed):
    async def go():
        rng, prices = random.Random(seed), await Prices().start()
        edges = [Edge(prices, f"edge-{i}").start() for i in range(2)]
        names = [f"ZZ{a}{b}" for a in "ABCDE" for b in "ABCDEF"]
        for e in edges:
            e.open("ZZA")
        await every_chart_is_live(prices, *edges)
        for _ in range(4):
            for _ in range(60):
                e, s, key = rng.choice(edges), rng.choice(names), rng.choice(("1", "5", "60"))
                (e.close if (s, key) in e.charts else e.open)(s, key=key)
                if rng.random() < 0.4:
                    await asyncio.sleep(rng.choice((0.0, 0.001, 0.004, 0.02)))
            await every_chart_is_live(prices, *edges)
        await asyncio.gather(*(e.end() for e in edges))
        await prices.end()
    asyncio.run(go())


@pytest.mark.parametrize("when", ("in a running connection", "in a connection's first list"))
def test_n6_a_chart_that_opens_while_the_list_before_it_is_made(when):
    async def go():
        prices = await Prices().start()
        e, loop, late = Edge(prices), asyncio.get_running_loop(), []

        def opens_another():
            """The list is read already; a browser opens one more chart before it is sent."""
            if "ZZLATE" not in late and (when.endswith("first list") or ("ZZB", "5") in e.charts):
                late.append("ZZLATE")
                asyncio.run_coroutine_threadsafe(_open(), loop).result(5)

        async def _open():
            e.open("ZZLATE")
        e.building = opens_another
        e.open("ZZA")
        e.start()
        if not when.endswith("first list"):
            await every_chart_is_live(prices, e)
            assert late == []
            e.open("ZZB")
        await _until(lambda: ("ZZLATE", "5") in e.charts)
        await every_chart_is_live(prices, e)
        await e.end()
        await prices.end()
    asyncio.run(go())


# ── N7 ─────────────────────────────────────────────

def test_n7_a_list_that_arrives_twice_changes_nothing_the_second_time(monkeypatch):
    asked = []
    monkeypatch.setattr(bs, "subscribe_symbols", lambda names, owner, channels: asked.append(("+", *names)))
    monkeypatch.setattr(bs, "unsubscribe_symbols", lambda names, owner: asked.append(("-", *names)))

    async def go():
        srv, rt = _server()
        one, two = _list(1, "ZZA", "ZZB"), _list(1, "ZZB", "ZZC")
        await asyncio.wait_for(srv.handle(FakeConn([hello("edge-1", 1), one, one, two, two, two, EOFError])), 3)
        assert _as_held(srv, rt, "ZZB", "ZZC") and srv.counters.desired_total == 5
        assert asked == [("+", "ZZA"), ("+", "ZZB"), ("+", "ZZC"), ("-", "ZZA")]
    asyncio.run(go())


class _SlowGoodbye(FakeConn):
    """The new connection is there, and what this one sent before the line broke is still read."""

    async def close(self, code=1000, reason=""):
        await _until(lambda: self.when())
        self.inbox.put_nowait(_list(1, "ZZA", "ZZX"))
        await asyncio.sleep(0.05)
        await super().close(code, reason)


def test_n7_a_list_that_comes_late_from_an_older_connection_is_not_taken():
    async def go():
        srv, rt = _server()
        old = _SlowGoodbye([hello("edge-1", 1), _list(1, "ZZA", "ZZB")])
        old.when = lambda: srv.union.keys() == {("ZZB", "5"), ("ZZC", "5")}
        t_old = await run_until(old, srv, lambda: srv.union.keys() == {("ZZA", "5"), ("ZZB", "5")})
        new = FakeConn([hello("edge-1", 2), _list(2, "ZZB", "ZZC")])
        t_new = asyncio.create_task(srv.handle(new))
        await asyncio.wait_for(t_old, 5)
        await asyncio.sleep(0.1)
        assert old.inbox.empty(), "it was read"
        assert _as_held(srv, rt, "ZZB", "ZZC") and srv.clients["edge-1"].conn is new
        assert srv.union.clients()["edge-1"]["connected"] is True, "nor does its end take the new one's list along"
        new.inbox.put_nowait(EOFError)
        await asyncio.wait_for(t_new, 3)
    asyncio.run(go())


# ── N8 ─────────────────────────────────────────────

def test_n8_the_work_of_a_change_fails_halfway_and_is_put_right_within_a_minute(monkeypatch, caplog):
    async def go():
        prices = await Prices().start()
        e, rt = Edge(prices).start(), prices.rt
        e.open("ZZA")
        await every_chart_is_live(prices, e)
        clock, ms = rt._now, [(int(time.time() * 1000) // MIN + 1) * MIN + 5_000]
        monkeypatch.setattr(rt.bc, "_clock_ms", lambda: ms[0])          # early in a minute: no look yet
        monkeypatch.setattr(rt, "_now", lambda: clock() + 100.0)
        real, failed = rt.bc.subscribe_sink, []

        def fails_once(sym, *a, **k):
            if sym == "ZZC" and not failed:
                failed.append(sym)
                raise RuntimeError("synthetic")
            return real(sym, *a, **k)
        monkeypatch.setattr(rt.bc, "subscribe_sink", fails_once)
        e.open("ZZB", "ZZC", "ZZD")
        await _until(lambda: failed and len(prices.srv.union.keys()) == 4)
        await asyncio.sleep(0.1)
        assert ("ZZC", "5") not in rt._keys and rt.counters["wish_checks_failed"] == 0
        with caplog.at_level(logging.ERROR):
            ms[0] += 30_000                               # the second half of the minute
            await every_chart_is_live(prices, e)
        assert rt.counters["wish_checks_failed"] == 1 and "put right" in caplog.text
        await e.end()
        await prices.end()
    asyncio.run(go())

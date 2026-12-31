"""stream-ingest: while trades wait, what they change is told in longer steps (ingest_runtime BURST_STEP_MS).

Every chart server is told 20 times a second which candles and prices changed. In a burst that telling was most of the work, and
the trades waited for it (2026-12-31, 14:50 and 16:00 ET: live prices up to 12.8 s old).

Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from collections import deque
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

import pytest

from api.services import bar_broadcaster as bbm
from api.services import bar_stream as bs
from api.services import feed_protocol as fp
from api.services import ingest_core as core
from api.services import ingest_feed_server as ifs
from api.services import ingest_runtime as ir

MIN = 60_000
T0 = int(datetime(2026, 12, 30, 11, 20, 10, tzinfo=ZoneInfo("America/New_York")).timestamp() * 1000)    # ten seconds into a minute


class Server:
    """A price server with its chart servers, on a made-up clock (ms). `behind`: how long the oldest frame has waited, s."""

    def __init__(self, monkeypatch, clients=1, names=("ZZTA",), keys=("5",), nhnl=(), tape=()):
        self.now, self.later, self.behind = float(T0), [], 0.0
        monkeypatch.setattr(bs, "behind_s", lambda: self.behind)
        monkeypatch.setattr(ir, "time", SimpleNamespace(monotonic=lambda: self.now / 1000.0, time=lambda: self.now / 1000.0))
        monkeypatch.setattr(ir, "CHART_KEEP_S", 0.0)
        self.rt = ir.IngestRuntime(broadcaster_kw={"clock_ms": lambda: int(self.now), "scheduler": lambda d, fn: self.later.append((self.now + d * 1000, fn))},
                                   seed_fetcher=lambda s: [], trades_fetcher=lambda *a: [], tape_probe=lambda *a: True, seeding=False, grouped_fetcher=None)
        self.srv = ifs.IngestFeedServer(secret="s", lease_s=1e9, epoch=3, monotonic=lambda: self.now / 1000.0, on_delta=self.rt.on_delta,
                                        data=self.rt, limits=ir.BUFFER_LIMITS)
        self.clients = []
        for i in range(clients):
            self.srv._apply(self.srv.union.hello(f"edge-{i}", 1, 0.0))
            c = ifs._Client(client_id=f"edge-{i}", conn=None, buffer=fp.CoalescingBuffer(3, ir.BUFFER_LIMITS), connected_at=0.0)
            self.clients.append(c)
            self.srv._data_call("client_updated", c)
            owners = {"bars": {s: frozenset({"AM", "A", "T"}) for s in names}, **({"nhnl": {s: frozenset({"T"}) for s in nhnl}} if nhnl else {})}
            seeds = {s: {"hod": 100.5, "lod": 99.5, "nh": 1, "nl": 1, "last": 100.0, "sk": 1} for s in nhnl}
            self.srv._apply(self.srv.union.set_desired(c.client_id, fp.Desired(gen=1, owners=owners, keys=frozenset((s, k) for s in names for k in keys), tas_syms=frozenset(tape),
                                                                          nhnl_seeds=seeds), 0.0))
            self.srv._data_call("client_updated", c)

    def trade(self, ms, p=100.0, sym="ZZTA"):
        """A trade `ms` after T0, taken in now."""
        self.now = max(self.now, float(T0 + ms))
        self.rt.on_bar(sym, {"t": T0 + ms, "p": p, "s": 10, "c": [14, 41]}, "T")

    def timers(self):
        while due := [x for x in self.later if x[0] <= self.now]:
            for x in due:
                self.later.remove(x)
                x[1]()

    def tick(self, i=0):
        """One chart server's 50 ms are over: what it is told, or None."""
        self.timers()
        self.srv._data_call("before_flush")
        assert self.srv.counters.extra == {}
        return self.clients[i].buffer.drain()


@pytest.mark.parametrize("waited, prices, candles", ((0.0, (50, 50), (100, 110)), (0.03, (50, 50), (100, 110)), (0.12, (120, 160), (120, 170)),
                                                     (0.18, (180, 210), (180, 210)), (9.0, (250, 260), (250, 260))))
def test_from_one_telling_to_the_next_it_is_as_long_as_the_oldest_frame_has_waited(monkeypatch, waited, prices, candles):
    """Three seconds with a trade every 10 ms and a tick every 50 ms: how far apart are the tellings of a price and of a candle?"""
    s = Server(monkeypatch)
    s.behind = waited
    at = {"prices": [], "bars": []}
    for i in range(1, 301):
        s.trade(i * 10, round(100 + i / 100, 2))
        if i % 5 == 0:
            b = s.tick()
            for what, seen in at.items():
                if b is not None and getattr(b, what):
                    seen.append(s.now - T0)
    for what, (least, most) in (("prices", prices), ("bars", candles)):
        steps = [b - a for a, b in zip(at[what][3:], at[what][4:])]
        assert least - 1 <= min(steps) and max(steps) <= most + 41, (what, steps)      # (it is looked at every 50 ms)
        assert least - 1 <= sum(steps) / len(steps) <= most + 1, (what, steps)


def test_once_nothing_waits_the_last_of_everything_is_told_within_a_moment(monkeypatch):
    s = Server(monkeypatch, names=("ZZTA", "ZZTB"), keys=("1", "5"), nhnl=("ZZTB",))
    s.behind = 9.0
    told = {"prices": {}, "bars": {}, "nhnl": {}}

    def tick():
        b = s.tick()
        if b is not None:
            told["prices"].update({k: v["price"] for k, v in b.prices.items()})
            told["bars"].update({(x.sym, x.key): x.bar["c"] for x in b.bars})
            told["nhnl"].update(b.nhnl)
    for i in range(1, 101):
        s.trade(i * 10, round(100 + i / 50, 2), "ZZTA" if i % 2 else "ZZTB")
        if i % 5 == 0:
            tick()
    assert told["prices"] != {"ZZTA": 101.98, "ZZTB": 102.0}, "it does take steps"
    s.behind = 0.0
    for _ in range(3):
        s.now += 50
        tick()
    assert told["prices"] == {"ZZTA": 101.98, "ZZTB": 102.0}
    assert told["bars"] == {("ZZTA", "1"): 101.98, ("ZZTA", "5"): 101.98, ("ZZTB", "1"): 102.0, ("ZZTB", "5"): 102.0}
    assert told["nhnl"]["ZZTB"]["last"] == 102.0 and told["nhnl"]["ZZTB"]["hod"] == 102.0
    assert s.rt._price_dirty == set() and s.rt.bc._flush_pending == set() and not any(s.rt.bc._dirty.values()) and s.later == []


def test_a_candle_that_ended_waits_for_no_step(monkeypatch):
    s = Server(monkeypatch, keys=("1",))
    s.trade(1)
    s.behind = 9.0
    s.tick()
    told = lambda: [(x.bar["v"], x.final) for x in s.clients[0].buffer.drain().bars]          # noqa: E731
    s.trade(49_890)
    assert told() == [(20, False)]
    s.trade(49_980)
    assert s.clients[0].buffer.drain() is None, "0.09 s after the last one: it waits for its step"
    s.trade(50_001, 100.5)                                       # (the next minute's first)
    assert sorted(told()) == [(10, False), (30, True)]


def test_the_tape_waits_for_no_step(monkeypatch):
    """Time and sales: every print, 50 ms after it was taken in at most."""
    s = Server(monkeypatch, names=("ZZTA", "ZZTB"), tape=("ZZTA",))
    s.behind = 9.0
    told, steps = [], 0
    for i in range(1, 101):
        s.trade(i * 10, round(100 + i / 100, 2), "ZZTA" if i % 2 else "ZZTB")
        if i % 5 == 0:
            b = s.tick()
            prints = [x[0] - T0 for x in (b.tas.get("ZZTA", []) if b is not None else [])]
            assert prints == [n * 10 for n in range(i - 4, i + 1) if n % 2], (i, prints)
            told += prints
            steps += b is not None and bool(b.prices)
    assert len(told) == 50 and steps <= 5, "the prices do take steps meanwhile"


def test_all_chart_servers_get_their_prices_in_the_same_step(monkeypatch):
    """Their ticks lie between each other: the one whose tick begins a step and the four others all have the price within 50 ms."""
    s = Server(monkeypatch, clients=5)
    s.behind = 9.0
    heard = [[] for _ in range(5)]
    for i in range(1, 201):
        s.trade(i * 10, round(100 + i / 100, 2))
        b = s.tick(i % 5)
        if b is not None and b.prices:
            heard[i % 5].append((s.now - T0, b.prices["ZZTA"]["price"]))
    assert all(len(h) >= 7 for h in heard)
    for h in zip(*heard):
        assert max(t for t, _ in h) - min(t for t, _ in h) <= 50 and len({p for _, p in h}) == 1, h


@pytest.mark.parametrize("env, base", ((None, 100), ("50", 50), ("400", 400)))
def test_never_sooner_than_the_setting_and_back_to_it(monkeypatch, env, base):
    monkeypatch.setenv("BARS_EMIT_THROTTLE_MS", env) if env else monkeypatch.delenv("BARS_EMIT_THROTTLE_MS", raising=False)
    b = bbm.BarBroadcaster()
    assert b._emit_throttle_ms == base
    for ms, want in ((0, base), (120.7, max(base, 120)), (250, max(base, 250)), (0, base)):
        b.emit_no_sooner_than(ms)
        assert b._emit_throttle_ms == want


@pytest.mark.parametrize("value, step", ((None, 250), ("250", 250), ("100", 100), ("0", 0)))
def test_the_switch(value, step):
    env = {k: v for k, v in os.environ.items() if k != "INGEST_BURST_STEP_MS"}
    if value is not None:
        env["INGEST_BURST_STEP_MS"] = value
    out = subprocess.run([sys.executable, "-c", "from api.services import ingest_runtime as ir; print(ir.BURST_STEP_MS)"], env=env,
                         cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))), capture_output=True, text=True, timeout=60)
    assert out.stdout.strip() == str(step), out.stderr[-500:]


def test_switched_off_nothing_changes_however_long_they_wait(monkeypatch):
    monkeypatch.setattr(ir, "BURST_STEP_MS", 0)
    s = Server(monkeypatch)
    s.behind = 9.0
    for i in range(1, 41):
        s.trade(i * 50, round(100 + i / 100, 2))
        assert s.tick().prices["ZZTA"]["price"] == round(100 + i / 100, 2)
    assert s.rt.bc._emit_throttle_ms == s.rt.bc._emit_base_ms


# ── what it is for ────────────────────────────────────────────

def overload(monkeypatch, step_ms, seconds=3.0, after=()):
    """The reader's own line (READ FIRST) and its loop on a made-up clock: ten trades a millisecond, each 0.07 ms of work, and five chart
    servers with a tick every 50 ms each, 5 ms of work for whatever one is told. The burst's very last trade is at 109.99; `after`: frames of
    another ticker at these ms after it. How long does a frame wait at most (s), and how long after that last trade was taken in had
    each chart server its price and its candle (ms)?"""
    monkeypatch.setattr(ir, "BURST_STEP_MS", step_ms)
    s, planned, waits = Server(monkeypatch, clients=5), [], []
    taken, heard = [None], {}
    line = bs.FrameLine(SimpleNamespace(call_soon=planned.append), mono=lambda: s.now / 1000.0, wall=lambda: s.now / 1000.0)
    monkeypatch.setattr(bs, "behind_s", line.behind_s)

    def on_bar(sym, payload, kind):
        s.now += 0.07
        s.rt.on_bar(sym, payload, kind)
        if payload["p"] == 109.99:
            taken[0] = s.now

    def tell(i):
        b = s.tick(i)
        for what, last in (("price", b.prices.get("ZZTA", {}).get("price")), ("candle", next((x.bar["c"] for x in b.bars), None))) if b is not None else ():
            if last == 109.99:
                heard.setdefault((i, what), s.now - taken[0])
        return b
    ctx = core.FrameContext(on_bar=on_bar, active={"ZZTA", "ZZTB"}, trade_listeners=[])
    frames = deque((T0 + ms, json.dumps([{"ev": "T", "sym": "ZZTA", "i": str(ms * 10 + i), "x": 4, "p": 100.0 + (ms % 7) / 10, "s": 1, "c": [], "t": T0 + ms, "q": ms * 10 + i}
                                          for i in range(10)]).encode()) for ms in range(int(seconds * 1000)))
    n, tick, end = len(frames), [T0 + i * 10.0 for i in range(5)], T0 + int(seconds * 1000)
    frames.append((end, json.dumps([{"ev": "T", "sym": "ZZTA", "i": "last", "x": 4, "p": 109.99, "s": 0, "c": [], "t": end, "q": n * 10}]).encode()))
    frames.extend((end + ms, json.dumps([{"ev": "T", "sym": "ZZTB", "i": f"b{ms}-{i}", "x": 4, "p": 50.0, "s": 1, "c": [], "t": end + ms, "q": i} for i in range(10)]).encode())
                  for ms in after)
    while frames or len(line):
        due, planned[:] = planned[:], []
        for fn in due:
            fn()
        look = []
        while frames and frames[0][0] <= s.now:
            look.append(frames.popleft()[1])
        if look:
            line.put_all(look, ctx)
            line.work()
        waits.append(line.behind_s())
        s.timers()
        for i in range(5):
            if s.now >= tick[i]:
                tick[i] = s.now + 50.0
                if tell(i) is not None:
                    s.now += 5.0
        if not due and not look:
            s.now += 0.5
    for _ in range(80):                                                         # quiet: each chart server's tick every 50 ms goes on
        s.now += 5
        for i in range(5):
            if s.now >= tick[i]:
                tick[i] = s.now + 50.0
                tell(i)
    m = s.rt.bc._minutes["ZZTA"]
    assert sum(x.v for x in m.values()) == n * 10 and s.rt._price_dirty == set()
    assert set(heard) == {(i, what) for i in range(5) for what in ("price", "candle")}, "every chart server has the last of both"
    return max(waits), max(heard.values())


def test_an_overload_that_grew_and_grew_is_carried(monkeypatch):
    before, now = overload(monkeypatch, 0)[0], overload(monkeypatch, 250)[0]
    assert before > 0.4 and now < 0.2, (before, now)


@pytest.mark.parametrize("after", ((), tuple(range(1, 1200))), ids=("then nothing comes any more", "while another ticker's go on"))
def test_the_last_price_of_a_burst_is_out_within_a_step(monkeypatch, after):
    """And its candle: with every chart server at most 250 ms (and the tick it falls on) after it was taken in."""
    assert overload(monkeypatch, 250, 1.5, after)[1] <= 250 + 50 + 5

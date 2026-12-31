"""TRADES IN RUNS (2026-12-31): of the frames that wait, one ticker's trades are applied together (ingest_core.apply_frames,
BarBroadcaster.push_trades, IngestRuntime.on_trades, SideFeeds.on_trades), and while trades wait what they change is told in longer steps.
  R1  random stretches of a day through two whole price servers, one by one and in runs: the maps, the marks, the filter, the
      counters and what every chart server holds in the end are the same, however the frames were cut and wherever a run ended
  R2  the line: whole looks, the order, what ends a run, the bytes; one frame or event that is wrong stops nothing else
  R3  longer steps while trades wait, and everything is told once they do not
  R4  the switch, and who it is for
  R5  the work: once per ticker, and nothing at all for what the other connection brought already
  R6  the sockets come before a run: what waits, waits in the line and not at the vendor
Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio
import collections
import gc
import json
import logging
import random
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
from api.services import massive_reconnect as mr
from api.services import trade_conditions
from tests.test_ingest_hot_standby import _until, world  # noqa: F401 -- fixture
from tests.test_ingest_hot_standby import trade as vendor_trade

MIN = 60_000
AMAT, TAM, VOL = frozenset({"AM", "A", "T"}), frozenset({"T", "AM"}), frozenset({"AM", "A"})
ALL_KEYS = ("1", "5", "15", "30", "60", "60e")
NAMES = ["ZZTA", "ZZTB", "ZZTC", "ZZT.B", "ZZQ"]
VENDOR = [*NAMES, "ZZUN"]                                         # (the last one: nobody holds it, it comes with the universe)


def et(hms: str, day: str = "2026-12-30") -> int:
    return int(datetime.fromisoformat(f"{day}T{hms}").replace(tzinfo=ZoneInfo("America/New_York")).timestamp() * 1000)


@pytest.fixture(autouse=True)
def _settings(monkeypatch):
    for k in ("INGEST_NO_TRADE_WATERMARK", "BARS_EMIT_THROTTLE_MS", "INGEST_CHART_KEEP_S"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setattr(ir, "CHART_KEEP_S", 0.0)
    monkeypatch.setattr(bs, "TRADE_RUNS", True)
    monkeypatch.setattr(trade_conditions, "FILTER_ENABLED", True)
    for k in ("_ing_cur", "_ing_prev", "_feed_counts", "_ing_recv_ms", "_line"):
        monkeypatch.setattr(bs, k, getattr(bs, k))


class Server:
    """A price server and its reader, driven as the two connections to the vendor and the chart servers drive them."""

    def __init__(self, runs: bool, at: int, monkeypatch):
        self.now, self.later, self.turns, self.told, self.universe, self.status = float(at), [], [], {}, [], []
        self.rt = ir.IngestRuntime(broadcaster_kw={"clock_ms": lambda: int(self.now), "scheduler": lambda d, fn: self.later.append((self.now + d * 1000, fn))},
                                   seed_fetcher=lambda s: [], trades_fetcher=lambda *a: [], tape_probe=lambda *a: True,
                                   seeding=False, grouped_fetcher=None)
        self.srv = ifs.IngestFeedServer(secret="s", lease_s=1e9, epoch=3, monotonic=lambda: self.now / 1000.0,
                                        on_delta=self.rt.on_delta, data=self.rt, limits=ir.BUFFER_LIMITS)
        self.line = bs.FrameLine(SimpleNamespace(call_soon=self.turns.append), mono=lambda: self.now / 1000.0, wall=lambda: self.now / 1000.0)
        self.filter = core.EventDedup(monotonic=lambda: self.line.at)
        self.line.runs, self.clients = runs, {}
        self.rt.side.agg_interval_s = 0.0
        monkeypatch.setattr(bs, "time", SimpleNamespace(time=lambda: self.now / 1000.0, monotonic=lambda: self.now / 1000.0,
                                                        thread_time=lambda: 0.0))
        more = {"on_trades": self.rt.on_trades, "copies": self.filter, "count_trades": bs._count_trades} if runs else {}
        self.sockets = [core.FrameContext(on_bar=self.rt.on_bar, active=set(NAMES), trade_listeners=[], universe=True,
                                          on_universe_am=lambda s, b: self.universe.append((s, dict(b))), count_event=bs._count_event,
                                          on_status=self.status.append, dedup=self.filter.first, **more) for _ in range(2)]
        self.numbers = (bs._new_ingest_window(None), None, collections.Counter())

    def want(self, cid, names, keys, nhnl=(), tas=(), volume=()):
        new = cid not in self.clients
        if new:
            self.srv._apply(self.srv.union.hello(cid, 1, 0.0))
            self.clients[cid] = ifs._Client(client_id=cid, conn=None, buffer=fp.CoalescingBuffer(3, ir.BUFFER_LIMITS), connected_at=0.0)
            self.srv._data_call("client_updated", self.clients[cid])
        owners = {"bars": {s: AMAT for s in names}, "quotes": {s: TAM for s in names}}
        if nhnl:
            owners["nhnl"] = {s: frozenset({"T"}) for s in nhnl}
        if volume:
            owners["volume"] = {s: VOL for s in volume}
        d = fp.Desired(gen=1, owners=owners, keys=frozenset((s, k) for s in names for k in keys), tas_syms=frozenset(tas),
                       nhnl_seeds={s: {"hod": 100.5, "lod": 99.5, "nh": 1, "nl": 1, "last": 100.0, "sk": 1} for s in nhnl})
        self.srv._apply(self.srv.union.set_desired(cid, d, 0.0))
        self.srv._data_call("client_updated", self.clients[cid])

    def read(self, at: float, looks) -> None:
        """`looks`: [(which connection, its frames)], a quarter of a millisecond apart; then the line is worked off."""
        bs._ing_cur, bs._ing_prev, bs._feed_counts = self.numbers
        for i, (socket, frames) in enumerate(looks):
            self.now = at + i * 0.25
            self.line.put_all(frames, self.sockets[socket])
        self.line.plan()
        while self.turns:
            self.turns.pop(0)()
        assert len(self.line) == 0 and self.line.bytes == 0
        self.numbers = bs._ing_cur, bs._ing_prev, bs._feed_counts

    def tell(self, all_of_it=False) -> None:
        """What is due goes out (`all_of_it`: what waits for its moment too), and every client's batch is made."""
        while due := [x for x in self.later if all_of_it or x[0] <= self.now]:
            for x in due:
                self.later.remove(x)
                x[1]()
        self.srv._data_call("before_flush")
        assert self.srv.counters.extra == {}
        for cid, c in self.clients.items():
            b = c.buffer.drain()
            if b is None:
                continue
            got = self.told.setdefault(cid, {"bars": {}, "prices": {}, "nhnl": {}, "rt": {}, "agg": {}, "tas": []})
            for x in b.bars:
                got["bars"][(x.sym, x.key, x.bar["t"])] = (x.bar, x.final)
            got["prices"].update(b.prices)
            got["nhnl"].update(b.nhnl)
            got["rt"].update(b.nhnl_rt)
            got["agg"].update(b.agg)
            for s, prints in b.tas.items():
                got["tas"].extend((s, p) for p in prints)

    def state(self) -> dict:
        bc, side = self.rt.bc, self.rt.side
        cur, prev, counts = self.numbers
        return {"minutes": {s: {m: [getattr(x, a) for a in x.__slots__] for m, x in mins.items()} for s, mins in bc._minutes.items()},
                "marks": bc._hwm, "looked through at": bc._pruned_at, "floors": bc._t_floor, "covered from": bc._cover_from, "gaps": bc._gap,
                "seeds": (bc._reseed_on_flow, bc._reseed_wanted), "volumes": bc._day_volume, "seen": set(bc._last_tick_wall_ms),
                "filter": (self.filter._cur, self.filter._prev, self.filter.kept, self.filter.dropped, self.filter._swap_at),
                # (how often something was told is what the steps change)
                "high / low": (side._nh, side.rt, side._agg, {k: v for k, v in side.counters.items() if k not in ("nhnl_updates", "agg_offered")}),
                "universe": self.universe, "status": self.status,
                "numbers": (counts, *({k: w[k] for k in ("minute", "events", "trade", "recv", "frames")} if w else None for w in (cur, prev)))}


def canon(x):
    """Comparable whatever the order it was made in, and 10 is not 10.0 (they are not the same on the wire)."""
    if isinstance(x, dict):
        return sorted((repr(k), canon(v)) for k, v in x.items())
    if isinstance(x, (set, frozenset)):
        return sorted(map(repr, x))
    if isinstance(x, (list, tuple)):
        return [canon(v) for v in x]
    return repr(x)


def differ(one: "Server", other: "Server") -> list:
    """What the two servers told differently: [(client, what, about, in runs, one by one)]."""
    a, b, out = one.told, other.told, []

    def same(what, k, x, y):
        if what == "bars" and k[2] < one.rt.bc._hwm.get(k[0], 0) - bbm._RETAIN_MS:
            return True                      # a trade of three hours ago: its bucket has left the map since, whoever told it before
        if what == "bars" and x and y:
            # (as it always was: a trade that comes after its minute's bar moves nothing but the minute's `trade_ts`, and is no reason
            # to send the candle; which one was sent last depends on when another reason came)
            mins, (sym, key, t) = one.rt.bc._minutes.get(k[0], {}), k
            _, end = bbm.tv_bucket_bounds(t, *bbm._KEY_SPEC[key])
            if any(st.auth for m, st in mins.items() if t <= m < end):
                x, y = (({**z[0], "trade_ts": None}, z[1]) for z in (x, y))
        return canon(x) == canon(y)
    for cid in a.keys() | b.keys():
        for what in ("bars", "prices", "nhnl", "rt", "agg"):
            x, y = a.get(cid, {}).get(what, {}), b.get(cid, {}).get(what, {})
            out += [(cid, what, k, x.get(k), y.get(k)) for k in x.keys() | y.keys() if not same(what, k, x.get(k), y.get(k))]
        x, y = a.get(cid, {}).get("tas", []), b.get(cid, {}).get("tas", [])
        for s in {s for s, _ in x + y}:                      # a ticker's own prints keep their order; between tickers there is none
            if canon([p for n, p in x if n == s]) != canon([p for n, p in y if n == s]):
                out.append((cid, "tas", s, len(x), len(y)))
    return out


def walked(bc, sym):
    """`get_last_price` as it was: the whole map in order."""
    mins = bc._minutes.get(sym) or {}
    for m in sorted(mins, reverse=True):
        st = mins[m]
        if st.c is not None:
            return {"price": st.c, "ts": m, "trade_ts": st.last_ts if st.auth else (st.c_ts if st.last_ts is not None else None),
                    "volume": bc._day_volume.get(sym)}
    return None


# ── R1: the same day both ways ────────────────────────────────────────

#: 14 regular, 37 odd lot, 41 (with 14), 12 Form T, 15 / 16 / 17 official close / open, 38 corrected close, 22 / 21 / 29 / 2 / 7 / 10 / 52
#: averages, late and derived ones, 999 unknown
CONDITIONS = ([], [], [14, 41], [37], [14, 37, 41], [12], [12, 37], [14, 12, 37, 41], [15], [16], [17], [38], [22], [21], [29], [2], [7], [10],
              [52], [53], [32], [33], [999], [0], [5, 14], [12, 22])
ODD = [{"p": None}, {"t": None}, {"t": "x"}, {"t": -5}, {"s": None}, {"c": "14"},
       {"c": [14, None]}, {"c": [[1]]}, {"c": [14.0]}, {"c": {"a": 1}}, {"c": 14}, {"c": [-1]}, {"sym": ""}, {"sym": None}, {"sym": 5}, {"x": None},
       {"q": None}, {"i": None}, "no q", "no i", "no x", "no p", "no s", "no t", "no sym", "no ev", {"ev": "Q"}, {"ev": None}]


class Tape:
    """The vendor's events of one stretch, and how two connections bring them."""

    def __init__(self, seed: int, at: int):
        self.r, self.now, self.no, self.price = random.Random(seed), at, 0, {s: 100.0 for s in VENDOR}
        self.bars, self.open_minute, self.waiting, self.seen = [], at // MIN * MIN, [[], []], collections.Counter()

    def trade(self):
        r, s = self.r, self.r.choices(VENDOR, (8, 4, 2, 2, 1, 1))[0]
        self.no += 1
        x = r.random()
        t = self.now - (r.randrange(120) if x < 0.85 else r.randrange(3000) if x < 0.95 else r.randrange(150_000) if x < 0.985
                        else r.randrange(4 * 3_600_000) if x < 0.995 else -r.randrange(1500))
        self.price[s] = p = min(110.0, max(90.0, self.price[s] * (1 + r.gauss(0, 0.0004))))
        ev = {"ev": "T", "sym": s, "x": r.choice((4, 11, 19)), "i": str(self.no), "z": 3, "p": r.choice((round(p, 2), round(p, 4), round(p))),
              "s": r.choice((1, 5, 100, 100, 200, 3000, 0, 0.5, 0.0)), "t": t, "q": self.no}
        c = r.choice(CONDITIONS) if r.random() < 0.6 else [14, 41]
        if c or r.random() < 0.5:
            ev["c"] = list(c)
        if r.random() < 0.02:
            o = r.choice(ODD)
            self.seen["odd"] += 1
            if isinstance(o, str):
                ev.pop(o[3:], None)
            else:
                ev.update(o)
        return ev

    def minute_bars(self):
        """The bars of the minutes that are over: most right after it, some late, some twice."""
        r = self.r
        while self.open_minute + MIN <= self.now:
            m, self.open_minute = self.open_minute, self.open_minute + MIN
            for s in VENDOR:
                if r.random() < 0.85:
                    p = round(self.price[s], 2)
                    bar = {"ev": "AM", "sym": s, "v": r.randrange(1, 9000), "av": 10_000 + self.no, "o": p, "h": p + 0.1, "l": p - 0.1, "c": p, "s": m, "e": m + MIN}
                    self.bars.append((self.now + r.choice((0, 50, 400, 2500, 2500, 70_000)), bar))
                    if r.random() < 0.1:
                        self.bars.append((self.now + 9000, {**bar, "v": bar["v"] + 7, "h": p + 0.2}))
        due = [b for at, b in self.bars if at <= self.now]
        self.bars = [x for x in self.bars if x[0] > self.now]
        return due

    def step(self):
        """(now, looks): the time moves on, and both connections bring what is new, each cut its own way."""
        r = self.r
        self.now += r.choice((1, 5, 50, 50, 250, 250, 1000, 5000, 21_000))
        events = [self.trade() for _ in range(r.choice((0, 1, 3, 10, 40, 120)))]
        for b in self.minute_bars():
            events.insert(r.randrange(len(events) + 1), b)
        if r.random() < 0.1:
            events.insert(r.randrange(len(events) + 1), r.choice((
                {"ev": "status", "status": "success", "message": "subscribed"}, {"ev": "status", "status": "max_connections"}, None, 5, "x", [],
                {"ev": "A", "sym": r.choice(VENDOR), "v": 5, "av": 11_000 + self.no, "o": 1, "h": 1, "l": 1, "c": 100.0, "s": self.now - 1000, "e": self.now})))
        if events and r.random() < 0.1:
            events.append(r.choice(events))                                      # the vendor says something twice
        looks = [[], []]
        for k in (0, 1):
            if r.random() < 0.04:
                self.waiting[k] = []                                             # this connection lost what it had
            self.waiting[k] += events
            late = r.choice((0, 0, 0, 2, 15)) if k else r.choice((0, 0, 0, 0, 5))
            n = max(0, len(self.waiting[k]) - late)
            mine, self.waiting[k], frames = self.waiting[k][:n], self.waiting[k][n:], []
            text = r.random() < 0.15
            while mine:
                n = r.choice((1, 1, 2, 3, 8, 27))
                f = json.dumps(mine[0] if n == 1 and isinstance(mine[0], dict) and r.random() < 0.1 else mine[:n], separators=r.choice(((",", ":"), (", ", ": "))))
                frames.append(f if text else f.encode())
                mine = mine[n:]
            if frames and r.random() < 0.05:
                bad = r.choice(('{"ev":"T"', "nothing", "[1,", "NaN", '[{"ev":"T","sym":"ZZTA","p":NaN,"s":1,"t":1,"q":1,"i":"1","x":1}]'))
                frames.insert(r.randrange(len(frames) + 1), bad if text else bad.encode())
            while frames:
                n = r.choice((1, 4, 1000))
                looks[k].append((k, frames[:n]))
                frames = frames[n:]
        both = []
        while looks[0] or looks[1]:
            both.append(looks[0 if looks[0] and (not looks[1] or r.random() < 0.6) else 1].pop(0))
        return self.now, both


STARTS = {"the open": "09:29:40", "an hour in between": "10:58:50", "the close": "15:59:20", "the end of the evening": "19:58:50", "midnight": "23:59:10"}


@pytest.mark.parametrize("block", range(4))
@pytest.mark.parametrize("start", STARTS)
def test_r1_a_stretch_of_the_day_ends_the_same_both_ways(start, block, monkeypatch):
    done = collections.Counter()
    for seed in range(block * 5, block * 5 + 5):
        tape = Tape(seed, et(STARTS[start]))
        r = random.Random(seed + 7)
        both = [Server(True, tape.now, monkeypatch), Server(False, tape.now, monkeypatch)]
        runs = []
        push = both[0].rt.bc.push_trades
        monkeypatch.setattr(both[0].rt.bc, "push_trades", lambda s, t: (runs.append(t), push(s, t)))
        monkeypatch.setattr(bs, "RUN_BYTES", r.choice((300, 5000, 2_000_000)))

        def do(fn):
            for w in both:
                monkeypatch.setattr(bs, "time", SimpleNamespace(time=lambda w=w: w.now / 1000.0, monotonic=lambda w=w: w.now / 1000.0, thread_time=lambda: 0.0))
                fn(w)
        do(lambda w: w.want("edge-1", NAMES[:4], ALL_KEYS, tas=["ZZTA", "ZZTB"]))
        do(lambda w: w.want("web-1", NAMES[1:3], ("5",), nhnl=NAMES[:3], volume=NAMES[:2]))
        # ...and the one in runs tells what they change in longer steps, as with trades that wait
        waited = [0.0]
        monkeypatch.setattr(bs, "behind_s", lambda: waited[0])
        for i in range(70):
            at, looks = tape.step()
            do(lambda w: w.read(at, looks))
            a, b = both
            sa, sb = a.state(), b.state()
            for what in sa:
                assert canon(sa[what]) == canon(sb[what]), (start, seed, i, what)
            for s in a.rt.bc._minutes:
                assert a.rt.bc.get_last_price(s) == walked(a.rt.bc, s)
            waited[0] = r.choice((0.0, 0.1, 5.0))
            a.tell()
            waited[0] = 0.0
            b.tell()
            if i % 6 == 5:
                def all_told(w):
                    w.now += 300
                    w.tell(all_of_it=True)
                do(all_told)
                tape.now += 300
                assert differ(a, b) == [] and a.rt._price_dirty == b.rt._price_dirty == set(), (start, seed, i)
                x = r.random()
                sym = r.choice(NAMES[:4])
                if x < 0.25:                                    # T is asked for again: what comes next has a gap before it
                    do(lambda w: w.rt.bc.trades_started(sym))
                elif x < 0.6:
                    m0 = tape.now // MIN * MIN
                    day = [{"t": m0 - k * MIN, "o": 100.0, "h": 100.4, "l": 99.7, "c": 100.1, "v": 500 + k} for k in range(40, 0, -1)]
                    gap = [(m0 + k * 900, 100.0 + k / 100, 10, [14, 41]) for k in range(-70, 70)]
                    do(lambda w: w.rt.bc.apply_seed(sym, day, gap_trades=gap, fetched_at=tape.now, tape_from=m0 - 5 * MIN))
                elif x < 0.7:
                    keys = r.sample(ALL_KEYS, 3)
                    do(lambda w: w.want("edge-2", NAMES[2:], keys, tas=["ZZTC"]))
        done["trades"] += sum(map(len, runs))
        done["runs"] += len(runs)
        done["long"] += sum(len(t) > 10 for t in runs)
        done["over a minute"] += sum(len({x[0] // MIN for x in t}) > 1 for t in runs)
        done["backwards"] += sum(t != sorted(t, key=lambda x: x[0]) for t in runs)
        done["dropped"] += both[0].filter.dropped
        done["odd"] += tape.seen["odd"]
        done["finals"] += sum(f for c in both[0].told.values() for _, f in c["bars"].values())
        done["prints"] += sum(len(c["tas"]) for c in both[0].told.values())
        done["highs and lows"] += both[0].rt.side.counters["nhnl_events"]
        assert both[1].filter.dropped == both[0].filter.dropped
    want = {"trades": 3000, "runs": 400, "long": 60, "over a minute": 20, "backwards": 60, "dropped": 3000, "odd": 30, "finals": 60, "prints": 500}
    assert all(done[k] > v for k, v in want.items()), dict(done)


# ── R2: the line ──────────────────────────────────────────────

T0 = et("11:20:10")


def trade(i, sym="ZZTA", p=100.0, **more) -> dict:
    return {"ev": "T", "sym": sym, "x": 4, "i": str(i), "z": 3, "p": p, "s": 10, "c": [14, 41], "t": T0 + i, "q": i, **more}


def frame(*events) -> bytes:
    return json.dumps(events).encode()


class Heard:
    """What a reader's callbacks hear, in order."""

    def __init__(self, **more):
        self.all, self.at = [], 0.0
        self.filter = core.EventDedup(monotonic=lambda: self.at)
        self.sockets = [core.FrameContext(on_bar=lambda s, b, k: self.all.append((k, s, b["t"])), active=set(NAMES), trade_listeners=[],
                                          on_status=lambda s: self.all.append(("status", s)), dedup=self.filter.first, copies=self.filter,
                                          on_trades=lambda s, t: self.all.append(("run", s, [x[0] - T0 for x in t])), **more) for _ in range(2)]

    def arrived(self, when):
        self.at = when
        return when * 1000.0


def test_r2_a_run_ends_before_its_tickers_minute_bar_and_nobody_elses():
    h = Heard()
    am = {"ev": "AM", "sym": "ZZTA", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1, "s": T0, "e": T0 + MIN}
    core.apply_frames([(1.0, frame(trade(1), trade(2, "ZZTB")), h.sockets[0]), (1.1, frame(trade(3), am, trade(4)), h.sockets[1]),
                       (1.2, frame({"ev": "status", "status": "max_connections"}, trade(5, "ZZTB")), h.sockets[0])], h.arrived)
    assert h.all == [("run", "ZZTA", [1, 3]), ("AM", "ZZTA", T0), ("status", "max_connections"), ("run", "ZZTB", [2, 5]), ("run", "ZZTA", [4])] \
        or h.all == [("run", "ZZTA", [1, 3]), ("AM", "ZZTA", T0), ("status", "max_connections"), ("run", "ZZTA", [4]), ("run", "ZZTB", [2, 5])]


def test_r2_who_waits_for_the_line_waits_for_what_came_before_and_not_for_more(monkeypatch):
    h, turns, now = Heard(), [], [5.0]
    line = bs.FrameLine(SimpleNamespace(call_soon=turns.append), turn_s=0.0, mono=lambda: now[0], wall=lambda: now[0])
    line.runs = True
    passed = SimpleNamespace(done=lambda: False, set_result=lambda _: h.all.append("passed"))
    line.put_all([frame(trade(1)), frame(trade(2))], h.sockets[0])
    line._q.append((now[0], None, passed))
    line.put(frame(trade(3)), h.sockets[1])
    n, before = [], bs._ing_cur["frames"] if bs._ing_cur["minute"] == 0 else 0
    while line._q:
        line._turn()
        n.append(len(h.all))
    assert h.all == [("run", "ZZTA", [1, 2]), "passed", ("run", "ZZTA", [3])] and line.bytes == 0
    assert n == [1, 1, 3], "a turn ends with the run in which its time was up; before the next one the sockets have a pass"
    assert bs._ing_cur["frames"] - before == 3


@pytest.mark.parametrize("room, runs", ((10 ** 9, [[1, 2, 3, 4]]), (1, [[1], [2], [3], [4]])))
def test_r2_so_much_goes_together_and_no_more(monkeypatch, room, runs):
    h, turns = Heard(), []
    monkeypatch.setattr(bs, "RUN_BYTES", room)
    line = bs.FrameLine(SimpleNamespace(call_soon=turns.append), turn_s=0.0, mono=lambda: 1.0, wall=lambda: 1.0)
    line.runs = True
    line.put_all([frame(trade(i)) for i in (1, 2, 3, 4)], h.sockets[0])
    line.plan()
    while turns:
        turns.pop(0)()
    assert [x[2] for x in h.all] == runs


def test_r2_one_that_is_wrong_stops_no_other(caplog):
    h = Heard()
    wrong = [b"{", b"nothing", b'[{"ev":"T","sym":"ZZTA"}', "[5"]
    with caplog.at_level(logging.WARNING):
        core.apply_frames([(1.0, f, h.sockets[0]) for f in (frame(trade(1)), wrong[0], frame(trade(2)), wrong[1], wrong[2], wrong[3], frame(trade(3)))]
                          # an id that is a list cannot be looked up in the filter
                          + [(1.1, frame(trade(4), {**trade(5), "i": [1]}, trade(6)), h.sockets[1]), (1.2, frame(trade(7)), h.sockets[1])], h.arrived)
    assert h.all == [("run", "ZZTA", [1, 2, 3, 4]), ("run", "ZZTA", [6, 7])]
    assert sum("could not be worked off" in r.message for r in caplog.records) == 1


def test_r2_two_that_are_wrong_do_not_make_one_that_is_right():
    """Read as one text, half a list and its other half would be one frame."""
    h = Heard()
    halves = json.dumps(trade(1)).encode(), json.dumps(trade(2)).encode()
    core.apply_frames([(1.0, f, h.sockets[0]) for f in (b"[" + halves[0], halves[1] + b"]", frame(trade(3)))], h.arrived)
    assert h.all == [("run", "ZZTA", [3])]


def test_r2_what_two_connections_say_at_the_same_moment_stays_theirs():
    h, said = Heard(), []
    for i, ctx in enumerate(h.sockets):
        ctx.on_status = lambda s, i=i: said.append((i, s))
    core.apply_frames([(1.0, frame({"ev": "status", "status": s}), ctx) for s, ctx in (("max_connections", h.sockets[0]), ("auth_failed", h.sockets[1]))], h.arrived)
    assert said == [(0, "max_connections"), (1, "auth_failed")]


def test_r2_a_run_that_fails_takes_no_other_with_it_and_then_it_is_one_at_a_time(caplog):
    counted, turns = [], []
    h = Heard(count_trades=lambda seen: counted.extend(t - T0 for _, ts in seen for t in ts))
    give = h.sockets[0].on_trades

    def on_trades(sym, trades):
        if sym == "ZZTB":
            raise RuntimeError("made up")
        give(sym, trades)
    h.sockets[0].on_trades = on_trades
    line = bs.FrameLine(SimpleNamespace(call_soon=turns.append), mono=lambda: 1.0, wall=lambda: 1.0)
    line.runs = True
    line.put(frame(trade(1), trade(2, "ZZTB"), trade(3, "ZZTC")), h.sockets[0])
    with caplog.at_level(logging.ERROR):
        line._turn()
    assert h.all == [("run", "ZZTA", [1]), ("run", "ZZTC", [3])] and counted == [1, 2, 3]
    assert "one at a time from here on" in caplog.text and "made up" in caplog.text and line.runs is False
    line.put(frame(trade(4), trade(5, "ZZTB")), h.sockets[0])
    line._turn()
    assert h.all[2:] == [("T", "ZZTA", T0 + 4), ("T", "ZZTB", T0 + 5)] and len(line) == line.bytes == 0


@pytest.mark.parametrize("odd", ({"t": 10 ** 18}, {"t": -1}, {"t": 1.5}, {"p": True}, {"p": "1"}, {"s": "7"}, {"s": None}, {"c": [1.5]}, {"c": ["1"]},
                                 {"c": [[1]]}, {"c": [-1]}, {"c": {"a": 1}}, {"c": 5}, {"q": None}))
def test_r2_an_odd_trade_goes_the_old_way_in_its_place(odd):
    h = Heard()
    ev = trade(2, **odd)
    core.apply_frames([(1.0, frame(trade(1), ev, trade(3)), h.sockets[0])], h.arrived)
    if odd == {"q": None}:                                        # (without its number it is a trade like any other)
        assert h.all == [("run", "ZZTA", [1, 2, 3])]
    else:
        assert h.all == [("run", "ZZTA", [1]), *([] if None in odd.values() else [("T", "ZZTA", ev["t"])]), ("run", "ZZTA", [3])]


def test_r2_a_copy_is_one_however_long_it_waited_and_is_none_half_a_minute_later():
    h = Heard()
    first, copy = frame(trade(1), trade(2)), frame(trade(1))
    core.apply_frames([(1.0, first, h.sockets[0]), (1.4, copy, h.sockets[1]), (1.4, frame(trade(2), trade(3)), h.sockets[1])], h.arrived)
    assert h.all == [("run", "ZZTA", [1, 2, 3])] and (h.filter.kept, h.filter.dropped) == (3, 2)
    core.apply_frames([(9.0, copy, h.sockets[1]), (40.0, copy, h.sockets[0])], h.arrived)      # (the filter goes by when it arrived)
    assert h.all[1:] == [("run", "ZZTA", [1])] and h.filter.dropped == 3


def test_r2_a_listener_hears_every_trade_as_before():
    h, heard = Heard(), []
    h.sockets[0].trade_listeners.append(lambda s, x: heard.append((s, x)))
    core.apply_frames([(1.0, frame(trade(1), {**trade(2), "c": None}), h.sockets[0])], h.arrived)
    old = []
    ctx = core.FrameContext(on_bar=lambda *a: None, active=set(), trade_listeners=[lambda s, x: old.append((s, x))])
    core.apply_frame(frame(trade(1), {**trade(2), "c": None}), ctx)
    assert heard == old and len(old) == 2 and old[0][1]["c"] == [14, 41]


# ── R3: longer steps while trades wait ───────────────────────────────────

@pytest.mark.parametrize("waited, prices, candles", ((0.0, (50, 50), (100, 110)), (0.12, (120, 160), (120, 170)), (0.18, (180, 210), (180, 210)),
                                                     (9.0, (250, 260), (250, 260))))
def test_r3_while_trades_wait_they_are_told_in_steps_and_then_all_of_it(monkeypatch, waited, prices, candles):
    """Three seconds with a trade every 10 ms, a look at what there is to tell every 50 ms: how far apart are a price's and a candle's?"""
    behind = [waited]
    s = Server(True, T0, monkeypatch)
    s.want("edge-1", NAMES[:1], ("5",))
    monkeypatch.setattr(bs, "behind_s", lambda: behind[0])
    monkeypatch.setattr(ir, "time", SimpleNamespace(monotonic=lambda: s.now / 1000.0))
    at = {"prices": [], "bars": []}

    def tell():
        s.told.clear()
        s.tell()
        for what, seen in at.items():
            if s.told.get("edge-1", {}).get(what):
                seen.append(s.now - T0)
    for i in range(1, 301):
        s.read(T0 + i * 10, [(0, [frame(trade(i * 10, p=round(100 + i / 100, 2)))])])
        if i % 5 == 0:
            tell()
    for what, (least, most) in (("prices", prices), ("bars", candles)):
        steps = [b - a for a, b in zip(at[what][3:], at[what][4:])]
        assert least - 1 <= min(steps) and max(steps) <= most + 41, (what, steps)      # (it is looked at every 50 ms)
        assert least - 1 <= sum(steps) / len(steps) <= most + 1, (what, steps)
    behind[0] = 0.0
    for _ in range(6):                                              # nothing waits any more: the last of it within a moment, none left behind
        s.now += 50
        s.told, last = {}, s.told
        s.tell()
    assert s.rt._price_dirty == set() and s.rt.bc._flush_pending == set() and not any(s.rt.bc._dirty.values())
    assert s.rt._price_sent[("edge-1", "ZZTA")]["price"] == 103.0 == s.rt.bc._last_sent[("ZZTA", "5")][T0 // (5 * MIN) * 5 * MIN]["c"]


@pytest.mark.parametrize("env, base", ((None, 100), ("50", 50), ("400", 400)))
def test_r3_never_sooner_than_the_setting_and_back_to_it(monkeypatch, env, base):
    monkeypatch.setenv("BARS_EMIT_THROTTLE_MS", env) if env else None
    b = bbm.BarBroadcaster()
    assert b._emit_throttle_ms == base
    for ms, want in ((0, base), (120.7, max(base, 120)), (250, max(base, 250)), (0, base)):
        b.emit_no_sooner_than(ms)
        assert b._emit_throttle_ms == want


def test_r3_a_closed_candle_waits_for_no_step(monkeypatch):
    s = Server(True, T0, monkeypatch)
    s.want("edge-1", NAMES[:1], ("1",))
    s.read(T0, [(0, [frame(trade(1))])])
    s.tell(all_of_it=True)
    monkeypatch.setattr(bs, "behind_s", lambda: 9.0)
    s.tell()
    drain = s.clients["edge-1"].buffer.drain
    told = lambda: [(x.bar["v"], x.final) for x in drain().bars]          # noqa: E731
    s.read(T0 + 49_900, [(0, [frame(trade(49_890))])])
    assert told() == [(20, False)]
    s.read(T0 + 49_990, [(0, [frame(trade(49_980))])])
    assert drain() is None, "0.09 s after the last one: it waits for its step"
    s.read(T0 + 50_020, [(0, [frame(trade(49_995), trade(50_001, p=100.5))])])                # (T0 is ten seconds into its minute)
    assert sorted(told()) == [(10, False), (40, True)]


# ── R4: the switch, and who it is for ─────────────────────────────────────

@pytest.mark.parametrize("on", (True, False))
def test_r4_the_switch(monkeypatch, on):
    """INGEST_TRADE_RUNS=0: nothing is told in longer steps (and the reader gives each trade to `on_bar`: the next test)."""
    s = Server(False, T0, monkeypatch)
    monkeypatch.setattr(bs, "TRADE_RUNS", on)
    monkeypatch.setattr(bs, "behind_s", lambda: 9.0)
    s.rt.before_flush()
    assert (s.rt.bc._emit_throttle_ms, s.rt._in_steps()) == ((250, True) if on else (100, False))


@pytest.mark.parametrize("on, read_first, given, runs", ((True, True, True, True), (False, True, True, False), (True, False, True, False),
                                                         (True, True, False, False)))
def test_r4_only_a_reader_with_a_line_and_somebody_who_takes_runs(world, monkeypatch, on, read_first, given, runs):  # noqa: F811
    monkeypatch.setenv("INGEST_HOT_STANDBY", "1")
    monkeypatch.setattr(bs, "TRADE_RUNS", on)
    monkeypatch.setattr(bs, "READ_FIRST", read_first)
    one, many = [], []

    async def go():
        ladder = lambda: mr.MaxConnLadder(min_gap_s=0.05)  # noqa: E731
        more = {"on_trades": lambda s, t: many.extend(x[0] for x in t)} if given else {}
        task = asyncio.create_task(bs._run_websocket(lambda s, b, k: one.append(b["t"]), policy=ladder(), standby_policy=ladder(), **more))
        await _until(lambda: len(bs._live_sockets) == 2)
        for i, ws in enumerate(world["sockets"][:2]):                # both bring the first, and each one of its own
            ws.q.put_nowait(vendor_trade(1))
            ws.q.put_nowait(vendor_trade(2 + i))
        await _until(lambda: len(one) + len(many) >= 3)
        await asyncio.sleep(0.05)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    before = bs._feed_counts["T"]
    asyncio.run(go())
    assert (len(one), len(many)) == ((0, 3) if runs else (3, 0)) and bs._feed_counts["T"] - before == 3


@pytest.mark.parametrize("value, on", ((None, True), ("1", True), ("0", False), (" 0 ", False)))
def test_r4_read_from_the_environment(value, on):
    import os
    import subprocess
    import sys
    env = {k: v for k, v in os.environ.items() if k != "INGEST_TRADE_RUNS"}
    if value is not None:
        env["INGEST_TRADE_RUNS"] = value
    r = subprocess.run([sys.executable, "-c", "from api.services import bar_stream as b; print(b.TRADE_RUNS)"], env=env, capture_output=True, text=True,
                       timeout=60, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    assert r.stdout.strip().endswith(str(on)), r.stderr[-400:]


def test_r4_a_ticker_s_first_trade_wakes_its_seed_and_one_after_a_gap_asks_for_another(monkeypatch):
    s, asked = Server(True, T0, monkeypatch), []
    s.want("edge-1", NAMES[:2], ("5",))
    monkeypatch.setattr(s.rt, "_schedule_seed", asked.append)
    woken = SimpleNamespace(n=0)
    woken.set = lambda: setattr(woken, "n", woken.n + 1)
    s.rt._flow_events["ZZTA"] = woken
    s.rt.bc._reseed_wanted.add("ZZTB")
    s.read(T0 + 50, [(0, [frame(trade(1), trade(2), trade(3, "ZZTB"))])])
    assert (woken.n, s.rt._flow_events, asked, s.rt.counters["reseeds_on_flow"]) == (1, {}, ["ZZTB"], 1)


# ── R5: the work ─────────────────────────────────────────────

def test_r5_once_for_each_ticker_and_nothing_for_the_other_connections_copies(monkeypatch):
    s = Server(True, T0, monkeypatch)
    s.want("edge-1", NAMES[:4], ("1", "5", "60"), nhnl=NAMES[:4])
    done, added = collections.Counter(), []

    def counted(owner, name):
        fn = getattr(owner, name)

        def f(*a, **k):
            done[name] += 1
            return fn(*a, **k)
        monkeypatch.setattr(owner, name, f)
    for owner, name in ((s.rt.bc, "push_trades"), (s.rt.bc, "push_aggregate"), (s.rt.bc, "_derive"), (bbm, "print_counts"), (core, "apply_events"),
                        (bbm, "_session_minute_ok"), (trade_conditions, "classify3")):
        counted(owner, name)

    class Set(set):
        def add(self, x):
            added.append(x)
            set.add(self, x)
    s.filter._cur = Set()
    events = [trade(i, NAMES[i % 4], round(100 + i / 1000, 2)) for i in range(2000)]
    first = [frame(*events[i:i + 7]) for i in range(0, 2000, 7)]
    second = [frame(*events[i:i + 3]) for i in range(0, 2000, 3)]
    s.read(T0 + 2000, [(0, first), (1, second)])
    assert done["push_trades"] == 4 and done["push_aggregate"] == done["apply_events"] == 0
    assert len(added) == 2000 and (s.filter.kept, s.filter.dropped) == (2000, 2000)
    assert done["_derive"] <= 4 * 3 * 2, done
    assert done["print_counts"] == 4 and done["classify3"] == 8 and done["_session_minute_ok"] == 4, done
    assert sum(m.v for x in s.rt.bc._minutes.values() for m in x.values()) == 20_000


def test_r5_the_frames_of_a_look_are_read_together(monkeypatch):
    read = []
    real = core.orjson.loads
    monkeypatch.setattr(core, "orjson", SimpleNamespace(loads=lambda x: (read.append(len(x)), real(x))[1]))
    h = Heard()
    for many in ([frame(trade(i)) for i in range(50)], [frame(trade(100 + i)).decode() for i in range(50)]):
        read.clear()
        core.apply_frames([(1.0, f, h.sockets[0]) for f in many], h.arrived)
        assert len(read) == 1
    assert sum(len(x[2]) for x in h.all) == 100
    read.clear()
    core.apply_frames([(2.0, f, h.sockets[0]) for f in (frame(trade(200)), "[", frame(trade(201)))], h.arrived)
    assert len(h.all[-1][2]) == 2 and len(read) == 3, "each by itself when they cannot be read together"


@pytest.mark.parametrize("on, fails", ((True, False), (True, True), (False, False)))
def test_r5_the_collector_waits_until_a_run_is_over(monkeypatch, on, fails):
    during, heard, was = [], [], (gc.isenabled(), gc.get_threshold())
    line = bs.FrameLine(SimpleNamespace(call_soon=lambda fn: None), mono=lambda: 1.0, wall=lambda: 1.0)
    line.runs = True

    def apply_frames(frames, arrived):
        n = len(heard)
        kept = [[i] for i in range(500)]                         # (fifty times what the collector waits for)
        during.append((gc.isenabled(), len(heard) - n, len(kept)))
        if fails:
            raise ZeroDivisionError
    monkeypatch.setattr(core, "apply_frames", apply_frames)
    hear = lambda phase, info: heard.append(phase)               # noqa: E731
    gc.callbacks.append(hear)
    try:
        gc.set_threshold(10)
        (gc.enable if on else gc.disable)()
        line.put_all([frame(trade(1))], None)
        line.work()
        assert during == [(False, 0, 500)] and gc.isenabled() is on
        n, kept = len(heard), [[i] for i in range(500)]
        assert (len(heard) > n) is on and len(kept) == 500, "afterwards it collects again, if it did before"
    finally:
        gc.callbacks.remove(hear)
        gc.set_threshold(*was[1])
        (gc.enable if was[0] else gc.disable)()


# ── R6: the sockets come first (review by a76c) ────────────────────────────────
class Passes:
    """bar_stream's loop and both sockets, on a made-up clock. A pass: what was planned, then one look (256 KB at most) at each socket
    that held something when the pass began. A look takes 1 ms, a new trade `cost_ms`."""

    def __init__(self, runs=True, cost_ms=0.0, light=True):
        self.now, self.planned, self.sockets, self.light = 100.0, [], [collections.deque(), collections.deque()], light
        self.h = Heard()
        self.line = bs.FrameLine(SimpleNamespace(call_soon=self.planned.append), mono=lambda: self.now, wall=lambda: self.now)
        self.h.filter = f = core.EventDedup(monotonic=lambda: self.line.at)
        self.runs, self.outside, self.heard = [], 0.0, []

        def took(sym, trades):
            self.now += len(trades) * cost_ms / 1000.0
            self.runs.append([x[0] - T0 for x in trades])
        one = lambda sym, x, kind: took(sym, [(x["t"], x["p"], x["s"], None)])       # noqa: E731
        self.ctx = [core.FrameContext(on_bar=one, active=set(NAMES), trade_listeners=[], dedup=f.first,
                                      **({"on_trades": took, "copies": f} if runs else {})) for _ in range(2)]
        self.line.runs = runs

    def look(self, k, frames):
        if self.light:
            self.line.put_all(frames, self.ctx[k])
        else:                                                    # (as `_take_frames` hands over what the library held)
            for raw in frames:
                self.line.put(raw, self.ctx[k])
        self.line.work()

    def go(self):
        """One pass."""
        due, readable = self.planned[:], [k for k in (0, 1) if self.sockets[k]]
        del self.planned[:]
        for fn in due:
            fn()
        for k in readable:
            got, size, q = [], 0, self.sockets[k]
            while q and q[0][0] <= self.now and size + len(q[0][1]) <= 256 * 1024:
                self.outside = max(self.outside, self.now - q[0][0])
                got.append(q.popleft()[1])
                size += len(got[-1])
            if got:
                self.now += 0.001
                self.look(k, got)
        self.heard.append(self.line.behind_s())                  # (what the send loops and the minute files are told in this pass)
        if not due and not readable:
            self.now += 0.001


BIG = "x" * 1200                                                  # a trade as long as ten: the sizes are real, the test is not slow


@pytest.mark.parametrize("light", (True, False))
def test_r6_after_a_full_look_both_sockets_are_looked_at_again_before_anything_is_worked_off(light):
    w = Passes(light=light)
    full = lambda *n: [frame(*(trade(i, pad=BIG) for i in range(a, a + 110))) for a in n]     # noqa: E731 - 140 KB
    w.look(0, [frame(trade(1))])
    assert w.runs == [[1]] and not w.planned, "nothing waits: a trade is worked off as it comes"
    w.now += 0.01
    w.look(0, full(1000))
    w.look(1, [frame(trade(2))])
    assert w.runs == [[1]]
    w.go()
    w.look(1, full(2000))
    w.go()
    w.look(0, [frame(trade(3))])
    assert w.runs == [[1]], "the pass before brought a full look again"
    for _ in range(3):
        w.go()
    assert w.runs == [[1], [*range(1000, 1110), 2, *range(2000, 2110), 3]] and not w.planned and len(w.line) == 0


def test_r6_the_sockets_wait_for_a_run_and_a_run_waits_for_them_a_tenth_of_a_second_at_most():
    w = Passes()
    w.look(0, [frame(trade(1))])
    at, n = w.now, 0
    while len(w.runs) < 2:
        w.now += 0.003
        n += 1
        w.look(n % 2, [frame(*(trade(n * 1000 + i, pad=BIG) for i in range(110)))])           # (it never ends)
        w.go()
    assert 0.09 < w.now - at < 0.115 and len(w.runs[1]) > 1500


def test_r6_after_a_run_that_left_something_the_sockets_come_first(monkeypatch):
    monkeypatch.setattr(bs, "RUN_BYTES", 1)
    w = Passes(cost_ms=10.0)
    w.line.put_all([frame(trade(i)) for i in (1, 2, 3)], w.ctx[0])
    w.line.work()
    order = [len(w.runs)]
    for i in range(6):
        w.go()
        order.append(len(w.runs))
        w.look(1, [frame(trade(1))])
    assert order[:5] == [1, 1, 2, 2, 3], "a run, a pass for the sockets, a run"


def test_r6_a_line_that_is_full_and_one_trade_at_a_time_wait_for_no_look(monkeypatch):
    big = [frame(*(trade(i, pad=BIG) for i in range(1000, 1110)))]
    w = Passes(runs=False)
    w.look(0, [frame(trade(1))])
    w.look(0, big)
    assert len(w.runs) == 111, "one at a time: a turn is short, the look is worked off at once"
    w = Passes()
    w.look(0, [frame(trade(1))])
    w.line._max = 100_000
    w.look(0, big)
    assert len(w.runs) == 2 and len(w.runs[1]) == 110


def test_r6_in_an_overload_it_waits_in_the_line_and_not_at_the_vendor():
    """Three times what the loop can do, for a second and a half. The vendor gives up a connection it cannot send to for about two."""
    w, per_ms = Passes(cost_ms=0.14), 22
    frames = [(100.0 + ms / 1000.0, frame(*(trade(ms * per_ms + i, NAMES[i % 4], pad=BIG[:1000]) for i in range(per_ms)))) for ms in range(1500)]
    for q in w.sockets:
        q.extend(frames)
    while any(w.sockets) or len(w.line):
        w.go()
    assert w.now > 104.0, "it was an overload"
    assert w.outside < 0.35, f"{w.outside:.2f} s before a frame was taken in"
    assert max(w.heard) > 2.0, "who asks how long frames wait is told"
    assert w.line._q.maxlen is None and w.h.filter.kept == w.h.filter.dropped == 1500 * per_ms == sum(map(len, w.runs))
    assert len(w.runs) < 200, "the more waits, the longer the runs"
    w.heard.clear()
    w.look(0, [frame(trade(10 ** 6))])
    w.go()
    assert w.heard == [0.0] and w.runs[-1] == [10 ** 6]

"""Less work a trade on stream-ingest, and the same bytes out of it (2026-12-30).

At the close one process handles thousands of trades a second, each delivered twice (the hot standby's two connections), and
hands every changed quote to every chart server that holds the ticker. Three steps of that were made cheaper: the JSON reader
(`ingest_core.read_frame`), the check of a quote (`feed_protocol._price`), and the last price of a changed ticker, looked up once
and not once for each chart server (`ingest_runtime.before_flush`). Nothing that leaves the process may change:

  R1  the quick look at a quote passes, answers and refuses exactly as the full check, in the same words, odd values included
  R2  a frame reads the same with either reader, odd ones included; a broken one is no frame; INGEST_FAST_READ=0 is json alone
  R3  half a second of a made-up close, both connections, five chart servers, charts, late and broken events among it: the batches
      are, byte for byte and in the same order, those of the three steps as they were (kept here word for word)

(That a changed ticker's price is looked up once: tests/test_stream_ingest_runtime.py.)
Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio
import heapq
import itertools
import json
import math
import os
import random

import pytest

from api.services import bar_broadcaster as bbm
from api.services import bar_stream as bs
from api.services import feed_protocol as fp
from api.services import ingest_core as ic
from api.services import ingest_runtime as ir
from tests.test_stream_ingest_runtime import MIN, T0, FakeConn, Rig, _env_and_state, desired, hello, run_until  # noqa: F401 -- fixture

FULL = frozenset({"AM", "A", "T"})


# ── R1 ────────────────────────────────────────────────────────────────────────

class WholeNumber(int):
    pass


class Fraction(float):
    pass


class Quote(dict):
    pass


GOOD = {"price": 101.25, "ts": T0, "trade_ts": T0 + 1200, "volume": 12_345}
ODD = [None, True, False, 0, 1, -1, 7, 2 ** 63 - 1, 2 ** 63, -2 ** 63, -2 ** 63 - 1, 0.0, -0.0, 1.5, -1.5, 1e308, math.nan, math.inf,
       -math.inf, "7", "", b"7", [7], {"a": 1}, WholeNumber(7), WholeNumber(-7), Fraction(1.5), Fraction(math.nan)]


def _said(check, x):
    try:
        out = check(x, "price")
    except fp.ProtocolError as e:
        return type(e).__name__, str(e)
    return [(k, type(v).__name__, repr(v)) for k, v in out.items()]


def test_the_quick_look_at_a_quote_decides_as_the_full_check():
    r = random.Random(3)
    seen = {"passed": 0, "refused": 0}
    cases = [{**GOOD, f: v} for f in GOOD for v in ODD]
    cases += [{**GOOD, f: v, g: w} for f, g in itertools.combinations(GOOD, 2) for v, w in itertools.product(ODD, ODD)]
    cases += [{f: r.choice(ODD) for f in GOOD} for _ in range(4000)]
    cases += [{k: v for k, v in GOOD.items() if k not in gone} for n in (1, 2, 3, 4) for gone in itertools.combinations(GOOD, n)]
    cases += [{**GOOD, "more": 1}, {**{k: v for k, v in GOOD.items() if k != "volume"}, "more": 1}, Quote(GOOD), {"price": 1, "ts": 1},
              None, [], "price", 5, tuple(GOOD.items())]
    for x in cases:
        quick, full = _said(fp._price, x), _said(fp._price_checked, x)
        assert quick == full, x
        seen["refused" if isinstance(quick, tuple) else "passed"] += 1
    assert min(seen.values()) > 300, f"both kinds among them: {seen}"


#: (what is unusual, the quote, does the full check decide?): each through the buffer and the encoder, with either check
CASES = [
    ("text as a price", {**GOOD, "price": "101.25"}, True), ("text as a time", {**GOOD, "ts": str(T0)}, True),
    ("text as a volume", {**GOOD, "volume": "7"}, True),
    ("null as a price", {**GOOD, "price": None}, True), ("null as a time", {**GOOD, "ts": None}, True),
    ("no trade time", {**GOOD, "trade_ts": None}, False), ("no volume", {**GOOD, "volume": None}, False),
    ("true as a price", {**GOOD, "price": True}, True), ("false as a price", {**GOOD, "price": False}, True),
    ("true as a time", {**GOOD, "ts": True}, True), ("true as a trade time", {**GOOD, "trade_ts": True}, True),
    ("false as a volume", {**GOOD, "volume": False}, True),
    ("not a number as a price", {**GOOD, "price": math.nan}, True), ("not a number as a volume", {**GOOD, "volume": math.nan}, True),
    ("infinity as a price", {**GOOD, "price": math.inf}, True), ("minus infinity as a price", {**GOOD, "price": -math.inf}, True),
    ("infinity as a volume", {**GOOD, "volume": math.inf}, True),
    ("negative zero as a price", {**GOOD, "price": -0.0}, False), ("negative zero as a volume", {**GOOD, "volume": -0.0}, False),
    ("zero everywhere", {"price": 0, "ts": 0, "trade_ts": 0, "volume": 0}, False),
    ("the largest whole price", {**GOOD, "price": 2 ** 63 - 1}, False), ("one more", {**GOOD, "price": 2 ** 63}, True),
    ("the smallest whole price", {**GOOD, "price": -2 ** 63}, False), ("one less", {**GOOD, "price": -2 ** 63 - 1}, True),
    ("a time beyond 64 bits", {**GOOD, "ts": 2 ** 63}, True), ("a trade time beyond 64 bits", {**GOOD, "trade_ts": 2 ** 63}, True),
    ("a volume beyond 64 bits", {**GOOD, "volume": 2 ** 63}, True), ("a very large fraction", {**GOOD, "price": 1.7976931348623157e308}, False),
    ("a negative price", {**GOOD, "price": -37.63}, False), ("a negative time", {**GOOD, "ts": -1}, True),
    ("a negative trade time", {**GOOD, "trade_ts": -1}, True), ("a negative volume", {**GOOD, "volume": -1}, True),
    ("a negative fraction of a volume", {**GOOD, "volume": -0.5}, True), ("a time with a fraction", {**GOOD, "ts": float(T0)}, True),
    ("a whole number of another class", {**GOOD, "price": WholeNumber(7)}, True),
    ("a fraction of another class", {**GOOD, "price": Fraction(1.5)}, True),
]


@pytest.mark.parametrize("quote, full", [c[1:] for c in CASES], ids=[c[0].replace(" ", "-") for c in CASES])
def test_an_unusual_quote_gets_the_same_verdict_and_the_same_bytes(monkeypatch, quote, full):
    asked = []

    def sent(check):
        """What a chart server is sent of it, or the refusal."""
        monkeypatch.setattr(fp, "_price", check)
        buf = fp.CoalescingBuffer(epoch=3)
        try:
            assert buf.offer_price("ZZA", quote["price"], quote["ts"], quote["trade_ts"], quote["volume"]) is fp.Offer.ACCEPTED
            return fp.encode(buf.drain())
        except fp.ProtocolError as e:
            return type(e).__name__, str(e)
    quick, checked = fp._price, fp._price_checked
    was = sent(checked)
    monkeypatch.setattr(fp, "_price_checked", lambda *a: asked.append(a) or checked(*a))
    assert sent(quick) == was
    assert bool(asked) is full, "the quick look decides only what is plain"


def test_an_ordinary_quote_never_reaches_the_full_check(monkeypatch):
    monkeypatch.setattr(fp, "_price_checked", lambda *a: pytest.fail("the full check was asked"))
    for q in (GOOD, {**GOOD, "price": 7}, {**GOOD, "trade_ts": None}, {**GOOD, "volume": None}, {**GOOD, "volume": 12.5}, {**GOOD, "volume": 0}):
        assert fp._price(q, "price") == q
        assert fp._price(q, "price") is not q, "a copy of its own, as before"


# ── R2 ────────────────────────────────────────────────────────────────────────

def _trade(sym, t, p, **more):
    return {"ev": "T", "sym": sym, "i": "71675577", "x": 4, "p": p, "s": 100, "c": [14, 37], "t": t, "q": 5_000_123, "z": 1, **more}


FRAMES = [json.dumps([_trade("ZZA", T0 + 5, 10.01), _trade("ZZB", T0 + 6, 99.9999, s=1, c=[])]), json.dumps(_trade("ZZA", T0, 4.35)),
          '[{"ev":"status","status":"success","message":"subscribed to: T.ZZA"}]', "[]", "{}", "7", "null", ' [ 1.0 , 1 , 1e3 , 1E-3 ]\n',
          '[0.1, 2.675, 0.30000000000000004, 1.7976931348623157e308, 5e-324, 2.2250738585072011e-308, 1e-400, -0, -0.0]',
          "[9223372036854775807, -9223372036854775808, 18446744073709551615]", '{"a":1,"a":2}', '["\\u20ac\\n", "\\ud83d\\ude00", "€"]',
          b'[{"ev":"T","sym":"ZZA"}]']
ODD_FRAMES = ["[NaN]", "[Infinity, -Infinity]", "[1E400]", '["\\ud800"]', '{"p": NaN, "s": 1}']
BROKEN = ["", "[", "[1,]", "{'a': 1}", "[1] 2", '["\u0001"]', "\ufeff[]", "nul", b'["\xff"]', "[" * 3000]


def _read(fn, raw):
    try:
        return repr(fn(raw))               # the values and their types: 1 is not 1.0, and nan is nan
    except (ValueError, RecursionError) as e:
        return type(e).__name__


@pytest.mark.parametrize("fast", [True, False])
def test_a_frame_reads_the_same_with_either_reader(monkeypatch, fast):
    monkeypatch.setattr(ic, "FAST_READ", fast)
    r = random.Random(9)
    many = [json.dumps([r.uniform(-1e6, 1e6), round(r.uniform(0, 5000), 4), r.randint(-10 ** 15, 10 ** 15)]) for _ in range(3000)]
    for raw in FRAMES + ODD_FRAMES + BROKEN + many:
        assert _read(ic.read_frame, raw) == _read(json.loads, raw), raw[:80]
    ctx = ic.FrameContext(on_bar=lambda *a: pytest.fail("a broken frame has no events"), active=set(), trade_listeners=[])
    assert [ic.apply_frame(raw, ctx) for raw in BROKEN if isinstance(raw, str) and len(raw) < 100] == [0] * 8
    if fast:                               # the one difference, as `read_frame` says
        assert ic.read_frame("[1180591620717411303424]") == [float(2 ** 70)]


def test_the_fast_reader_reads_the_ordinary_and_json_the_rest(monkeypatch):
    assert ic.FAST_READ is (os.environ.get("INGEST_FAST_READ") != "0"), "on unless switched off"
    asked = []

    class Json:
        JSONDecodeError = json.JSONDecodeError

        @staticmethod
        def loads(raw):
            asked.append(raw)
            return json.loads(raw)
    monkeypatch.setattr(ic, "json", Json)
    monkeypatch.setattr(ic, "FAST_READ", True)
    ctx = ic.FrameContext(on_bar=lambda *a: None, active=set(), trade_listeners=[])
    for raw in FRAMES:
        ic.read_frame(raw)
        ic.apply_frame(raw, ctx)
    assert asked == []
    for raw in ODD_FRAMES:
        ic.read_frame(raw)
    assert asked == ODD_FRAMES
    monkeypatch.setattr(ic, "FAST_READ", False)
    monkeypatch.setattr(ic, "orjson", None)            # INGEST_FAST_READ=0: not touched at all
    ic.read_frame(FRAMES[0])
    assert asked[-1] == FRAMES[0]


# ── R3 ────────────────────────────────────────────────────────────────────────

LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
SYMS = ["ZZ" + a + b for a in LETTERS[:10] for b in LETTERS]
CLOSE = T0 + 389 * MIN + 59_700                                # the last 300 ms before the turn of a minute, and 200 after it


def _tape():
    """[(now ms, [frame, ...])]: ten milliseconds a step."""
    r = random.Random(12)
    weight = [1.0 / (i + 4) for i in range(len(SYMS))]
    price = {s: round(20 + r.random() * 300, 2) for s in SYMS}
    steps, q = [], 5_000_000
    for n in range(50):
        now = CLOSE + n * 10
        evs = []
        for s in r.choices(SYMS, weight, k=30):
            q += 1
            price[s] = round(price[s] * (1 + (r.random() - 0.5) / 2000), 4)
            late = r.choice([0, 0, 0, 0, 40, 900, 61_000])     # (some are of the minute before)
            evs.append(_trade(s, now - r.randint(0, 9) - late, price[s], q=q, i=str(q), s=r.choice([1, 25, 100, 200]),
                              c=r.choice([[14, 37], [37], [], [12], [14, 41], None])))
        for s in r.choices(SYMS, weight, k=8):
            p = price[s]
            evs.append({"ev": "A", "sym": s, "v": 100, "av": 1_000_000 + q, "op": p, "vw": p, "o": p, "h": p, "l": p, "c": p, "a": p, "z": 80,
                        "s": now // 1000 * 1000 - 1000, "e": now // 1000 * 1000})
        if n == 35:                                            # the minute's own bars, one of them corrected at once
            m = CLOSE // MIN * MIN
            for s in SYMS[:60] + [SYMS[3]]:
                p = price[s] + (0.5 if s == SYMS[3] else 0)
                evs.append({"ev": "AM", "sym": s, "v": 900, "av": 1_100_000, "op": p, "vw": p, "o": p, "h": p + 1, "l": p - 1, "c": p, "a": p, "z": 80,
                            "s": m, "e": m + MIN})
        frames, i = [], 0
        while i < len(evs):
            k = r.choice([1, 1, 2, 3, 5, 8, 20])
            frames.append(json.dumps(evs[i:i + k], separators=(",", ":")))
            i += k
        if n % 10 == 4:
            frames += ["[{", '[{"ev":"status","status":"success","message":"ok"}]',
                       '[{"ev":"T","sym":"%s","p":NaN,"s":100,"t":%d,"i":"n%d"}]' % (SYMS[200 + n], now, n)]
        steps.append((now, frames))
    return steps


async def _play(steps):
    """[(client, the bytes of its batch)] in the order they are sent, and the counters."""
    rig = Rig()
    r = random.Random(5)
    waiting, n = [], itertools.count()
    rig.rt.bc._scheduler = lambda delay_s, fn: heapq.heappush(waiting, (rig.now[0] + delay_s * 1000.0, next(n), fn))
    rig.now[0] = CLOSE - 1000
    conns, tasks = [], []
    for c in range(5):
        charts = r.sample(SYMS[:80], 20)
        owners = {"quotes": {s: FULL for s in r.sample(SYMS, 130)}, "bars": {s: FULL for s in charts}}
        keys = frozenset((s, k) for s in charts for k in r.sample(["1", "5", "15", "30", "60", "60e"], 2))
        conns.append(FakeConn([hello(f"edge-{c}"), desired(1, owners, keys)]))
        tasks.append(await run_until(conns[-1], rig.srv, lambda c=c: rig.rt._client_view.get(f"edge-{c}", (0, 0))[1]))
    bc = rig.rt.bc
    for d in (bc._cover_from, bc._gap, bc._t_floor, rig.rt._seed_hold):
        d.clear()                                              # as after a morning: every ticker's minutes are whole
    for i, s in enumerate(SYMS):
        mins = bc._minutes.setdefault(s, {})
        for back in range(90, 0, -1):
            st = mins[CLOSE // MIN * MIN - back * MIN] = bbm._Minute()
            st.o = st.h = st.l = st.c = 50.0 + i
            st.v, st.auth = 1000, True
        bc._hwm[s] = CLOSE // MIN * MIN - 1
    live = [rig.rt._routes[f"edge-{c}"] for c in range(5)]
    for client in live:
        client.buffer.drain()
    ctx = ic.FrameContext(on_bar=rig.rt.on_bar, active=bs._active, trade_listeners=[], count_event=bs._count_event,
                          note_am_lag=bs._note_am_lag, dedup=ic.EventDedup().first)
    sent = []
    for step, (now, frames) in enumerate(steps):               # (no await from here on: only this loop sends)
        rig.now[0] = now
        for f in frames:
            assert ic.apply_frame(f, ctx) == ic.apply_frame(f, ctx)          # both connections deliver it
        while waiting and waiting[0][0] <= now:
            heapq.heappop(waiting)[2]()
        rig.rt.before_flush()
        batch = live[step % 5].buffer.drain()
        if batch is not None:
            sent.append((step % 5, fp.encode(batch)))
    # (2026-12-31) `wish_checks`: a look at the kept wish lists once a minute, which the `before_flush` of then did not have
    counted = {k: v for k, v in rig.rt.counters.items() if v and k != "wish_checks"}
    for conn in conns:
        await conn.close()
    await asyncio.wait_for(asyncio.gather(*tasks), 5)
    return sent, counted


def _before_flush_as_it_was(self):
    self._keep_charts()
    self.side.flush()
    if not self._price_dirty:
        return
    dirty, self._price_dirty = self._price_dirty, set()
    for sym in dirty:
        for client in self._sym_routes.get(sym, ()):
            self._offer_price(client, sym)


def test_what_leaves_the_process_is_byte_for_byte_what_it_was(monkeypatch):
    steps = _tape()
    now_sent, now_counted = asyncio.run(_play(steps))
    with monkeypatch.context() as m:
        m.setattr(ic, "read_frame", json.loads)
        m.setattr(fp, "_price", fp._price_checked)
        m.setattr(ir.IngestRuntime, "before_flush", _before_flush_as_it_was)
        was_sent, was_counted = asyncio.run(_play(steps))
    assert [c for c, _ in now_sent] == [c for c, _ in was_sent]
    for i, ((c, now), (_, was)) in enumerate(zip(now_sent, was_sent)):
        assert now == was, f"batch {i}, chart server {c}"
    assert now_counted == was_counted
    whole = [fp.decode(b) for _, b in now_sent]
    assert len(whole) >= 45 and sum(len(b.prices) for b in whole) > 1000 and sum(len(b.bars) for b in whole) > 100
    assert any(u.final for b in whole for u in b.bars), "the turn of the minute is in it"
    assert now_counted.get("prices_invalid"), "and the broken prices"

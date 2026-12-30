"""A class share has two spellings: the app's ZZA-B and the vendor's ZZA.B (2026-12-30).

Asked for as the app spells it, stream-ingest subscribed a name the vendor does not know: 14 tickers of the app's own list
(BRK-B, HEI-A, BF-B among them) had no live candle on any chart and no live price in any list, while every REST read translated
the name (live site, in the session: nothing in 7 s for BRK-B, the running candle at once for BRK.B). The vendor is asked under
its own spelling now, and what it sends goes to every spelling somebody asked for. Synthetic ZZ* symbols, never market data."""
from __future__ import annotations

import asyncio
import json

import pytest

from api.services import bar_stream as bs
from api.services import feed_protocol as fp
from api.services import ingest_core as ic
from api.services import ingest_runtime as ir
from tests.test_stream_ingest_runtime import (MIN, T0, FakeConn, Rig, _env_and_state, bars_in,  # noqa: F401 -- fixture
                                              desired, enc, hello, prices_in, run_until, until)

FULL = frozenset({"AM", "A", "T"})
AGG = frozenset({"AM", "A"})
OURS, THEIRS = "ZZA-B", "ZZA.B"


@pytest.fixture(autouse=True)
def _on(monkeypatch, _env_and_state):  # noqa: F811 -- the harness's fixture, first
    monkeypatch.setattr(ir, "CLASS_SHARES_ON", True)


def _vendor(rig, *events):
    """One frame of the vendor's feed through the real router, exactly as the reader hands it on."""
    rig.now[0] = max([rig.now[0], *(e.get("t", e.get("e", 0)) for e in events)])
    return ic.apply_frame(json.dumps(list(events)), ic.FrameContext(on_bar=rig.rt.on_bar, active=bs._active,
                                                                   trade_listeners=[], universe=True))


def _trade(t, p, s=100, sym=THEIRS):
    return {"ev": "T", "sym": sym, "p": p, "s": s, "t": t}


def _minute(m, o, h, l, c, v, sym=THEIRS):  # noqa: E741
    return {"ev": "AM", "sym": sym, "o": o, "h": h, "l": l, "c": c, "v": v, "s": m, "e": m + MIN, "av": 5_000}


def _candle(c, sym, t):
    got = [u.bar for u in bars_in(c, (sym, "1")) if u.bar["t"] == t]
    return got[-1] if got else None


def ohlcv(b):
    return (b["o"], b["h"], b["l"], b["c"], b["v"])


def _asked():
    """What the vendor is asked for: {name: channels}."""
    return {s: frozenset(ch) for s, ch in bs._active_channels.items() if ch}


async def _end(c, t):
    await c.close()
    await asyncio.wait_for(t, 2)


def test_the_vendor_is_asked_under_its_own_spelling_and_the_chart_answered_under_ours():
    rig = Rig()

    async def go():
        c = FakeConn([hello(), desired(1, {"bars": {OURS: FULL}, "quotes": {OURS: FULL}}, frozenset({(OURS, "1")}))])
        t = await run_until(c, rig.srv, lambda: (OURS, "1") in rig.rt._key_routes)
        assert _asked() == {THEIRS: FULL}, "the vendor was asked for a name it does not know"
        assert _vendor(rig, _trade(T0 + 1_000, 10.0), _trade(T0 + 2_000, 12.0, 50), _trade(T0 + 3_000, 11.0, 25)) == 3
        rig.flush_timers()
        await until(lambda: (_candle(c, OURS, T0) or {}).get("v") == 175)
        assert ohlcv(_candle(c, OURS, T0)) == (10.0, 12.0, 10.0, 11.0, 175)
        await until(lambda: any(p["price"] == 11.0 for p in prices_in(c, OURS)))      # and its row in an open list ticks
        # the vendor's own minute (the AM.* wildcard: only names that are asked for pass the router)
        _vendor(rig, _minute(T0, 10.0, 12.0, 10.0, 11.0, 180))
        rig.flush_timers()
        await until(lambda: any(u.final and u.bar["t"] == T0 for u in bars_in(c, (OURS, "1"))))
        assert ohlcv(_candle(c, OURS, T0)) == (10.0, 12.0, 10.0, 11.0, 180)
        assert not bars_in(c, (THEIRS, "1")) and not prices_in(c, THEIRS)          # nothing under a name nobody asked for
        assert rig.rt.status()["held"]["class_shares"] == 1
        await _end(c, t)
    asyncio.run(go())


def test_both_spellings_at_once_each_get_every_trade_once_and_one_may_leave():
    rig = Rig()

    async def go():
        c = FakeConn([hello(), desired(1, {"bars": {OURS: FULL, THEIRS: FULL}}, frozenset({(OURS, "1"), (THEIRS, "1")}))])
        t = await run_until(c, rig.srv, lambda: {(OURS, "1"), (THEIRS, "1")} <= set(rig.rt._key_routes))
        assert _asked() == {THEIRS: FULL}
        _vendor(rig, _trade(T0 + 1_000, 10.0), _trade(T0 + 2_000, 12.0, 50))
        rig.flush_timers()
        for s in (OURS, THEIRS):
            await until(lambda: (_candle(c, s, T0) or {}).get("v") == 150)         # not 300: each trade once a spelling
            assert ohlcv(_candle(c, s, T0)) == (10.0, 12.0, 10.0, 12.0, 150)
        # our spelling leaves: the other one's candle goes on
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"bars": {OURS: frozenset()}}, keys_remove=frozenset({(OURS, "1")}))))
        await until(lambda: (OURS, "1") not in rig.rt._key_routes)
        assert _asked() == {THEIRS: FULL}, "one spelling took the other one's trades away"
        n = len(bars_in(c, (OURS, "1")))
        _vendor(rig, _trade(T0 + 3_000, 9.0, 10))
        rig.flush_timers()
        await until(lambda: (_candle(c, THEIRS, T0) or {}).get("v") == 160)
        assert len(bars_in(c, (OURS, "1"))) == n
        # and the last one: nothing is asked of the vendor any more
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=2, owners={"bars": {THEIRS: frozenset()}}, keys_remove=frozenset({(THEIRS, "1")}))))
        await until(lambda: not _asked())
        assert rig.rt._asked_as == {}
        await _end(c, t)
    asyncio.run(go())


def test_the_channels_of_both_spellings_count_together(monkeypatch):
    """A list's volume (no trades) under one spelling, a chart under the other: the trades come and go with the chart."""
    monkeypatch.setenv("STREAM_SCOPED_CHANNELS", "1")
    rig = Rig()

    async def go():
        c = FakeConn([hello(), desired(1, {"volume": {THEIRS: AGG}}, frozenset())])
        t = await run_until(c, rig.srv, lambda: THEIRS in rig.rt._interest)
        assert _asked() == {THEIRS: AGG}
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"bars": {OURS: FULL}}, keys_add=frozenset({(OURS, "1")}))))
        await until(lambda: (OURS, "1") in rig.rt._key_routes)
        assert _asked() == {THEIRS: FULL}
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=2, owners={"bars": {OURS: frozenset()}}, keys_remove=frozenset({(OURS, "1")}))))
        await until(lambda: (OURS, "1") not in rig.rt._key_routes)
        assert _asked() == {THEIRS: AGG}, "the volume's channels went with the chart, or the chart's stayed"
        await _end(c, t)
    asyncio.run(go())


def test_a_listed_class_shares_first_chart_has_its_running_candle_at_once():
    """With the seeds on, as in production: coverage, the vendor's reads and the hold all run under the asked spelling."""
    fetched = []
    rig = Rig(seeding=True, fetcher=lambda s: fetched.append(s) or [])

    async def go():
        c = FakeConn([hello(), desired(1, {"quotes": {OURS: FULL}}, frozenset())])
        t = await run_until(c, rig.srv, lambda: OURS in rig.rt._interest)
        _vendor(rig, _trade(T0 + 20_000, 10.0, 7))                                 # its trades begin inside this minute
        _vendor(rig, _trade(T0 + MIN + 1_000, 11.0), _trade(T0 + MIN + 2_000, 12.5, 20))
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"bars": {OURS: FULL}}, keys_add=frozenset({(OURS, "1")}))))
        await until(lambda: _candle(c, OURS, T0 + MIN))
        assert ohlcv(_candle(c, OURS, T0 + MIN)) == (11.0, 12.5, 11.0, 12.5, 120)
        await until(lambda: fetched)
        assert set(fetched) == {OURS}                                              # the REST reads translate it themselves
        await _end(c, t)
        await rig.rt.stop_reader()
    asyncio.run(go())


def test_only_a_class_share_is_spelled_otherwise():
    for sym, want in (("ZZA-B", "ZZA.B"), ("Z-A", "Z.A"), ("ZZA.B", "ZZA.B"), ("ZZA", "ZZA"), ("BTC-USD", "BTC-USD"),
                      ("ZZA-WS", "ZZA-WS"), ("ZZA-B-C", "ZZA-B-C"), ("^ZZA", "^ZZA"), ("ZZABCD-A", "ZZABCD-A"), ("", "")):
        assert ir.vendor_spelling(sym) == want, sym


def test_switched_off_a_class_share_is_asked_for_as_it_came(monkeypatch):
    monkeypatch.setattr(ir, "CLASS_SHARES_ON", False)
    rig = Rig()

    async def go():
        c = FakeConn([hello(), desired(1, {"bars": {OURS: FULL}}, frozenset({(OURS, "1")}))])
        t = await run_until(c, rig.srv, lambda: (OURS, "1") in rig.rt._key_routes)
        assert _asked() == {OURS: FULL}
        _vendor(rig, _trade(T0 + 1_000, 10.0))
        rig.flush_timers()
        await asyncio.sleep(0.05)
        assert not bars_in(c, (OURS, "1"))
        assert rig.rt.status()["held"]["class_shares"] == 0
        await _end(c, t)
    asyncio.run(go())

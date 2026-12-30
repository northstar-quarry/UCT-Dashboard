"""A ticker somebody had on a chart stays on stream-ingest's tape for a while after its last chart closed (2026-12-30).

A ticker nobody else holds lost its trades with the chart, so going back to it was a cold start again: the first trade, the
vendor's allowance, the vendor's answer (45 of 80 well-known ETFs: 1.2 to 4.4 s for the running candle, live site). Kept, its
candles go on being built and the chart finds them. Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio

import pytest

from api.services import bar_stream as bs
from api.services import feed_protocol as fp
from api.services import ingest_runtime as ir
from tests.test_stream_ingest_runtime import (MIN, T0, FakeConn, Rig, _env_and_state, bars_in,  # noqa: F401 -- fixture
                                              desired, enc, hello, run_until, until)

FULL = frozenset({"AM", "A", "T"})
KEEP = 1800.0


@pytest.fixture(autouse=True)
def _keeping(monkeypatch, _env_and_state):  # noqa: F811 -- the harness's fixture, first
    monkeypatch.setattr(ir, "CHART_KEEP_S", KEEP)
    monkeypatch.setattr(ir, "CHART_KEEP_MAX", 500)


def _open(seq, sym, key="1", close=None):
    """A member's chart goes to `sym` (and leaves `close`)."""
    owners = {sym: FULL}
    if close:
        owners[close] = frozenset()
    return enc(fp.Patch(gen=1, seq=seq, owners={"bars": owners}, keys_add=frozenset({(sym, key)}),
                        keys_remove=frozenset({(close, key)}) if close else frozenset()))


def _shut(seq, sym, key="1"):
    return enc(fp.Patch(gen=1, seq=seq, owners={"bars": {sym: frozenset()}}, keys_remove=frozenset({(sym, key)})))


def _on_tape(sym):
    return "T" in bs._active_channels.get(sym, set())


def _of(c, sym, t, key="1"):
    return [u.bar for u in bars_in(c, (sym, key)) if u.bar["t"] == t]


def ohlcv(b):
    return (b["o"], b["h"], b["l"], b["c"], b["v"])


async def _start(rig, *syms):
    c = FakeConn([hello(), desired(1, {"bars": {s: FULL for s in syms}}, frozenset((s, "1") for s in syms))])
    t = await run_until(c, rig.srv, lambda: all((s, "1") in rig.rt._key_routes for s in syms))
    await until(lambda: set(rig.rt._keep_held) >= set(syms))
    return c, t


async def _tick(rig, seconds=1.0):
    """The clock goes on by `seconds`, and one round of the keeping runs."""
    rig.now[0] += int(seconds * 1000)
    due = rig.rt._now()
    await until(lambda: rig.rt._keep_next > due)


async def _end(rig, c, t):
    await c.close()
    await asyncio.wait_for(t, 2)
    await rig.rt.stop_reader()


def test_going_back_to_a_ticker_finds_its_running_candle_without_the_vendor():
    rig = Rig(seeding=True)
    rig.now[0] = T0 + 30_000

    async def go():
        c, t = await _start(rig, "ZZA")
        rig.trade("ZZA", T0 + 31_000, 6.0, 10)
        await until(lambda: rig.rt.counters["seeds_applied"] == 1)
        c.inbox.put_nowait(_shut(1, "ZZA"))
        await until(lambda: ("ZZA", "1") not in rig.rt._keys)
        await _tick(rig)
        assert _on_tape("ZZA") and "ZZA" in rig.rt._interest
        # the member is elsewhere for nine minutes; the ticker trades on
        rig.trade("ZZA", T0 + 9 * MIN + 1_000, 7.0, 100)
        rig.trade("ZZA", T0 + 9 * MIN + 2_000, 8.0, 50)
        rig.trade("ZZA", T0 + 9 * MIN + 3_000, 7.5, 25)
        seen = len(c.sent)
        c.inbox.put_nowait(_open(2, "ZZA"))
        await until(lambda: any(u.bar["t"] == T0 + 9 * MIN for b in c.sent[seen:] for u in b.bars))
        assert ohlcv(_of(c, "ZZA", T0 + 9 * MIN)[0]) == (7.0, 8.0, 7.0, 7.5, 175)
        assert rig.rt.counters["seeds_started"] == 1, "the vendor was asked again"
        await _end(rig, c, t)
    asyncio.run(go())


def test_its_time_over_the_ticker_is_dropped():
    rig = Rig(seeding=True)
    rig.now[0] = T0

    async def go():
        c, t = await _start(rig, "ZZA")
        c.inbox.put_nowait(_shut(1, "ZZA"))
        await until(lambda: ("ZZA", "1") not in rig.rt._keys)
        await _tick(rig, KEEP - 5)
        assert _on_tape("ZZA")
        await _tick(rig, 6)
        await until(lambda: not _on_tape("ZZA"))
        assert "ZZA" not in rig.rt._interest and rig.rt.counters["charts_kept_expired"] == 1
        assert rig.rt.bc.hwm_ms("ZZA") is None and not rig.rt._kept and not rig.rt._keep_held
        await _end(rig, c, t)
    asyncio.run(go())


def test_coming_back_starts_the_time_again():
    rig = Rig(seeding=True)
    rig.now[0] = T0

    async def go():
        c, t = await _start(rig, "ZZA")
        c.inbox.put_nowait(_shut(1, "ZZA"))
        await until(lambda: ("ZZA", "1") not in rig.rt._keys)
        await _tick(rig, KEEP - 5)
        c.inbox.put_nowait(_open(2, "ZZA"))
        await until(lambda: ("ZZA", "1") in rig.rt._keys)
        await _tick(rig, 3 * KEEP)                     # shown all that time: never dropped, never counted
        assert _on_tape("ZZA") and rig.rt._kept["ZZA"][1] is None
        c.inbox.put_nowait(_shut(3, "ZZA"))
        await until(lambda: ("ZZA", "1") not in rig.rt._keys)
        await _tick(rig, KEEP - 5)
        assert _on_tape("ZZA")
        await _tick(rig, 6)
        await until(lambda: not _on_tape("ZZA"))
        await _end(rig, c, t)
    asyncio.run(go())


def test_over_the_limit_the_one_closed_longest_ago_goes_first(monkeypatch):
    monkeypatch.setattr(ir, "CHART_KEEP_MAX", 2)
    rig = Rig(seeding=True)
    rig.now[0] = T0

    async def go():
        c, t = await _start(rig, "ZZA")
        for i, (sym, before) in enumerate((("ZZB", "ZZA"), ("ZZC", "ZZB"), ("ZZD", "ZZC"), ("ZZE", "ZZD")), 1):
            c.inbox.put_nowait(_open(i, sym, close=before))
            await until(lambda: (sym, "1") in rig.rt._keys and (before, "1") not in rig.rt._keys)
            await _tick(rig, 2)
        # E is shown; A, B, C, D were left in that order; two may stay
        await until(lambda: not _on_tape("ZZA") and not _on_tape("ZZB"))
        assert [_on_tape(s) for s in ("ZZC", "ZZD", "ZZE")] == [True, True, True]
        assert rig.rt.counters["charts_kept_over"] == 2 and rig.rt._kept["ZZE"][1] is None
        await _end(rig, c, t)
    asyncio.run(go())


def test_a_second_members_chart_keeps_it_open():
    rig = Rig(seeding=True)
    rig.now[0] = T0

    async def go():
        c, t = await _start(rig, "ZZA")
        d = FakeConn([hello("web-2"), desired(1, {"bars": {"ZZA": FULL}}, frozenset({("ZZA", "5")}))])
        u = await run_until(d, rig.srv, lambda: ("ZZA", "5") in rig.rt._key_routes)
        c.inbox.put_nowait(_shut(1, "ZZA"))
        await until(lambda: ("ZZA", "1") not in rig.rt._keys)
        await _tick(rig, 2 * KEEP)
        assert _on_tape("ZZA") and rig.rt._kept["ZZA"][1] is None
        await d.close()
        await asyncio.wait_for(u, 2)
        await _end(rig, c, t)
    asyncio.run(go())


def test_a_chart_shown_for_less_than_a_round_is_taken_up_again_and_never_half():
    """Opened and left before the keeping came round: the ticker was off the tape for a moment. It is put back, and since its trades
    started anew the running minute is not sent before the vendor filled it."""
    rig = Rig(seeding=True, probe=lambda s, at: True, trades=lambda s, a, b: [r for r in tape if a <= r[0] < b])
    tape = [(T0 + 2_000, 5.0, 100, []), (T0 + 31_000, 6.0, 10, [])]
    rig.now[0] = T0 + 10_000

    async def go():
        c, t = await _start(rig, "ZZB")                # (the round that took B up; the next one is due in a second)
        c.inbox.put_nowait(_open(1, "ZZA"))
        await until(lambda: ("ZZA", "1") in rig.rt._keys)
        c.inbox.put_nowait(_shut(2, "ZZA"))
        await until(lambda: ("ZZA", "1") not in rig.rt._keys)
        assert not _on_tape("ZZA")
        await _tick(rig, 2)
        await until(lambda: _on_tape("ZZA"))
        assert not rig.rt.bc.covered("ZZA") and not rig.rt.bc.trades_flowing("ZZA")
        rig.trade("ZZA", T0 + 31_000, 6.0, 10)
        c.inbox.put_nowait(_open(3, "ZZA"))
        await until(lambda: _of(c, "ZZA", T0))
        assert {ohlcv(b) for b in _of(c, "ZZA", T0)} == {(5.0, 6.0, 5.0, 6.0, 110)}
        await _end(rig, c, t)
    asyncio.run(go())


def test_keeping_asks_the_vendor_for_no_channel_the_chart_did_not():
    rig = Rig(seeding=True)
    rig.now[0] = T0
    some = frozenset({"AM", "T"})

    async def go():
        import os
        os.environ["STREAM_SCOPED_CHANNELS"] = "1"
        try:
            c = FakeConn([hello(), desired(1, {"bars": {"ZZA": some}}, frozenset({("ZZA", "1")}))])
            t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
            await until(lambda: "ZZA" in rig.rt._keep_held)
            assert bs._active_channels["ZZA"] == set(some)
            c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"bars": {"ZZA": frozenset()}},
                                            keys_remove=frozenset({("ZZA", "1")}))))
            await until(lambda: ("ZZA", "1") not in rig.rt._keys)
            await _tick(rig)
            assert bs._active_channels["ZZA"] == set(some)
            await _end(rig, c, t)
        finally:
            os.environ.pop("STREAM_SCOPED_CHANNELS", None)
    asyncio.run(go())


def test_a_watchlist_alone_is_not_kept():
    """Only a chart starts the keeping: a list of 500 names somebody closed is gone with it, as before."""
    rig = Rig(seeding=True)
    rig.now[0] = T0

    async def go():
        c, t = await _start(rig, "ZZB")
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, owners={"quotes": {"ZZA": FULL}})))
        await until(lambda: _on_tape("ZZA"))
        await _tick(rig, 2)
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=2, owners={"quotes": {"ZZA": frozenset()}})))
        await until(lambda: not _on_tape("ZZA"))
        assert "ZZA" not in rig.rt._kept
        await _end(rig, c, t)
    asyncio.run(go())


def test_switched_off_a_ticker_goes_with_its_chart(monkeypatch):
    monkeypatch.setattr(ir, "CHART_KEEP_S", 0.0)
    rig = Rig(seeding=True)
    rig.now[0] = T0

    async def go():
        c = FakeConn([hello(), desired(1, {"bars": {"ZZA": FULL}}, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        await asyncio.sleep(0.05)
        assert ir.KEEP_CLIENT not in rig.srv.union.clients()
        c.inbox.put_nowait(_shut(1, "ZZA"))
        await until(lambda: not _on_tape("ZZA"))
        assert "ZZA" not in rig.rt._interest and not rig.rt._kept
        await _end(rig, c, t)
    asyncio.run(go())


def test_the_wish_is_brought_up_to_date_once_a_second_and_only_when_it_changed():
    """One change of the union costs ~4 ms with 3,600 tickers on it: a member who flips through 20 charts in a second costs one."""
    rig = Rig(seeding=True)
    rig.now[0] = T0
    asked = []
    real = rig.srv.union.set_desired

    def counted(cid, want, now):
        if cid == ir.KEEP_CLIENT:
            asked.append(len(want.owners[ir.KEEP_OWNER]))
        return real(cid, want, now)
    rig.srv.union.set_desired = counted

    async def go():
        c, t = await _start(rig, "ZZ00")
        assert asked == [1]
        for i in range(1, 21):
            c.inbox.put_nowait(_open(i, f"ZZ{i:02d}", close=f"ZZ{i - 1:02d}"))
        await until(lambda: ("ZZ20", "1") in rig.rt._keys)
        await asyncio.sleep(0.05)                      # many batch ticks, the same second
        assert asked == [1]
        await _tick(rig)
        assert asked == [1, 21]
        for _ in range(4):
            await _tick(rig)
        assert asked == [1, 21], "nothing changed, and the union was asked again"
        await _end(rig, c, t)
    asyncio.run(go())


def test_the_status_says_how_many_are_kept():
    rig = Rig(seeding=True)
    rig.now[0] = T0

    async def go():
        c, t = await _start(rig, "ZZA", "ZZB")
        c.inbox.put_nowait(_shut(1, "ZZA"))
        await until(lambda: ("ZZA", "1") not in rig.rt._keys)
        s = rig.rt.status()
        assert s["held"]["kept_after_chart"] == 1 and s["counters"]["charts_kept"] == 2
        await _end(rig, c, t)
    asyncio.run(go())

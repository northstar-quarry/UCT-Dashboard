"""(2026-12-11) A closed bucket built only from a seed's vendor REST minutes, which ended well before a client added its
key, is not in that key's snapshot or re-offers (bar_broadcaster.snapshot_bars `skip_seeded_before_ms`, ingest_runtime
`_snapshot_for`). The market-hours sweep: 45 chart switches saw a closed bucket of today change volume 0.2-2.5 s after
their first paint (1-95%, four of them down): the client painted the live AM sum (/api/bars, the device's minute frames),
then the snapshot's seeded vendor aggregate replaced it. Synthetic symbols and prices only.

  K1 the old seeded-only closed buckets are left out; the bucket the live feed built, and the developing one, are sent
  K2 a seeded minute the live feed corrected since (an AM) is sent: it is not seeded-only any more
  K3 a seeded bucket that closed AFTER the time given (after the key joined) is still sent
  K4 the runtime: a key added late gets no old seeded-only finals; the kill switch (=0) sends them as before
"""
from __future__ import annotations

import asyncio

from api.services import bar_broadcaster as bbm
from api.services import feed_protocol as fp
from api.services import ingest_runtime as ir
from tests.test_stream_ingest_runtime import MIN, OWN, T0, Rig, bars_in, desired, hello, run_until, until, enc  # noqa: F401
from tests.test_stream_ingest_runtime import FakeConn


def _seeded(now, n=10, sym="ZZA"):
    bars = [{"t": T0 + i * MIN, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.2, "v": 1000 + i} for i in range(n)]
    b = bbm.BarBroadcaster(clock_ms=lambda: now[0], scheduler=lambda d, fn: None,
                           seed_fetcher=lambda s: bars, publisher=lambda q, loop, m: None)
    b.add_interest([sym])
    now[0] = T0 + n * MIN + 500
    b.push_aggregate(sym, {"t": now[0], "p": 11.0, "s": 5}, "T")   # the live feed: the minute after the seeded ones
    assert b.ensure_seeded(sym)
    return b


def test_k1_old_seeded_only_closed_buckets_are_left_out():
    now = [T0]
    b = _seeded(now)
    hwm = b.hwm_ms("ZZA")
    allb = b.snapshot_bars("ZZA", "1", lookback_ms=15 * MIN)
    assert [x["t"] for x in allb if x["final"]] == [T0 + i * MIN for i in range(10)], "CONTROL: without the bound, all sent"
    stats = {}
    got = b.snapshot_bars("ZZA", "1", lookback_ms=15 * MIN, skip_seeded_before_ms=hwm - 45_000, stats=stats)
    ts = [x["t"] for x in got]
    # minutes ending at or before hwm - 45 s are left out; the one ending after it is still sent
    assert all(t + MIN > hwm - 45_000 for t in ts if t < T0 + 10 * MIN)
    assert T0 + 10 * MIN in ts and not [x for x in got if x["t"] == T0 + 10 * MIN][0]["final"], "the developing bucket"
    assert stats["seeded_skipped"] == len(allb) - len(got) > 0


def test_k2_a_seeded_minute_the_live_feed_corrected_is_sent():
    now = [T0]
    b = _seeded(now)
    b.push_aggregate("ZZA", {"t": T0 + 2 * MIN, "o": 10.0, "h": 10.6, "l": 9.4, "c": 10.1, "v": 777}, "AM")
    got = b.snapshot_bars("ZZA", "1", lookback_ms=15 * MIN, skip_seeded_before_ms=b.hwm_ms("ZZA") - 45_000)
    m2 = [x for x in got if x["t"] == T0 + 2 * MIN]
    assert m2 and m2[0]["v"] == 777 and m2[0]["final"]


def test_k3_a_bucket_that_closed_after_the_bound_is_sent():
    now = [T0]
    b = _seeded(now)
    got = b.snapshot_bars("ZZA", "1", lookback_ms=15 * MIN, skip_seeded_before_ms=T0 + 3 * MIN)
    ts = [x["t"] for x in got]
    assert T0 + 2 * MIN not in ts and T0 + 3 * MIN in ts and T0 + 9 * MIN in ts


def _run_k4(monkeypatch, enabled):
    if enabled is not None:
        monkeypatch.setenv("STREAM_SNAPSHOT_SKIP_SEEDED_ENABLED", enabled)
    bars = [{"t": T0 + i * MIN, "o": 5.0, "h": 6.0, "l": 4.0, "c": 5.5, "v": 900 + i} for i in range(10)]
    rig = Rig(seeding=True, fetcher=lambda s: bars)
    out = {}

    async def go():
        c = FakeConn([hello(), desired(1, OWN)])
        t = await run_until(c, rig.srv, lambda: "ZZA" in rig.rt._sym_routes)
        rig.trade("ZZA", T0 + 10 * MIN + 500, 6.0, 10)
        rig.trade("ZZA", T0 + 14 * MIN + 500, 6.1, 10)           # the key is added minutes after the seeded buckets closed
        c.inbox.put_nowait(enc(fp.Patch(gen=1, seq=1, keys_add=frozenset({("ZZA", "1")}))))
        await until(lambda: rig.rt.counters["seeds_applied"] >= 1)
        await asyncio.sleep(0.1)
        out["finals"] = sorted({u.bar["t"] for u in bars_in(c, ("ZZA", "1")) if u.final})
        out["skipped"] = rig.rt.counters["snapshot_seeded_skipped"]
        out["all"] = [(u.bar["t"], u.final, u.bar["v"]) for u in bars_in(c, ("ZZA", "1"))]
        out["c"] = {k: v for k, v in rig.rt.counters.items() if v}
        await c.close()
        await asyncio.wait_for(t, 2)
        await rig.rt.stop_reader()
    asyncio.run(go())
    return out


def test_k4_the_runtime_leaves_old_seeded_finals_out_and_the_kill_switch_restores_them(monkeypatch):
    on = _run_k4(monkeypatch, None)
    seeded_old = [T0 + i * MIN for i in range(10)]
    assert on["skipped"] > 0, (on["all"], on["c"])
    assert not [t for t in on["finals"] if t in seeded_old], f"old seeded finals were sent: {on['finals']}"
    off = _run_k4(monkeypatch, "0")
    assert off["skipped"] == 0
    assert [t for t in off["finals"] if t in seeded_old], "the kill switch must send them as before"


# ── (2026-12-11 review) a resumed key is never skipped; a trade on a seeded minute ends "seeded-only" ──
#   K5 a pod reconnecting to a COLD ingest (its first `desired` after hello) gets every old seeded closed bucket, even
#      when another pod's trades already moved the symbol's mark minutes past them
#   K6 one connection: a key a LATER `desired` adds (a browser's new subscription) still skips them; the same pod
#      reconnecting (hello's leased set, then its first `desired`) gets them again
#   K7 a trade for a seeded authoritative minute clears `seed_only`: the bucket is sent, its bar unchanged

SEEDED_OLD = [T0 + i * MIN for i in range(10)]
CHART = frozenset({("ZZA", "1")})


def _seed_bars():
    return [{"t": T0 + i * MIN, "o": 5.0, "h": 6.0, "l": 4.0, "c": 5.5, "v": 900 + i} for i in range(10)]


def _finals(c):
    return sorted({u.bar["t"] for u in bars_in(c, ("ZZA", "1")) if u.final})


def test_k5_a_pod_reconnecting_to_a_cold_ingest_gets_the_old_seeded_buckets():
    rig = Rig(seeding=True, fetcher=lambda s: _seed_bars())
    out = {}

    async def go():
        a = FakeConn([hello("pod-a"), desired(1, OWN, CHART)])
        ta = await run_until(a, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        rig.trade("ZZA", T0 + 10 * MIN + 500, 6.0, 10)
        rig.trade("ZZA", T0 + 14 * MIN + 500, 6.1, 10)           # the mark is minutes past the seeded buckets
        await until(lambda: rig.rt.counters["seeds_applied"] >= 1)
        await asyncio.sleep(0.05)
        assert rig.rt.bc.hwm_ms("ZZA") >= T0 + 14 * MIN, "CONTROL: the second pod joins with a known mark"
        b = FakeConn([hello("pod-b"), desired(1, OWN, CHART)])   # a second pod's reconnect: its whole set at once
        tb = await run_until(b, rig.srv, lambda: [u for u in bars_in(b, ("ZZA", "1")) if not u.final])
        await asyncio.sleep(0.05)
        out["a"], out["b"] = _finals(a), _finals(b)
        out["skipped"] = rig.rt.counters["snapshot_seeded_skipped"]
        for c, t in ((a, ta), (b, tb)):
            await c.close()
            await asyncio.wait_for(t, 2)
        await rig.rt.stop_reader()
    asyncio.run(go())
    assert [t for t in SEEDED_OLD if t in out["a"]] == SEEDED_OLD, out["a"]
    assert [t for t in SEEDED_OLD if t in out["b"]] == SEEDED_OLD, f"the reconnecting pod missed buckets: {out['b']}"
    assert out["skipped"] == 0


def test_k6_a_later_desired_skips_and_the_same_pod_reconnecting_does_not():
    rig = Rig(seeding=True, fetcher=lambda s: _seed_bars())
    out = {}

    async def go():
        c = FakeConn([hello("pod-a"), desired(1, OWN)])
        t = await run_until(c, rig.srv, lambda: "ZZA" in rig.rt._sym_routes)
        rig.trade("ZZA", T0 + 10 * MIN + 500, 6.0, 10)
        rig.trade("ZZA", T0 + 14 * MIN + 500, 6.1, 10)
        c.inbox.put_nowait(desired(1, OWN, CHART))               # feed_client's own way to add a key: the whole set
        await until(lambda: rig.rt.counters["seeds_applied"] >= 1)
        await asyncio.sleep(0.1)
        out["new"] = _finals(c)
        out["skipped"] = rig.rt.counters["snapshot_seeded_skipped"]
        await c.close()
        await asyncio.wait_for(t, 2)
        again = FakeConn([hello("pod-a", 2), desired(2, OWN, CHART)])  # the same pod reconnects within its lease
        t2 = await run_until(again, rig.srv, lambda: [u for u in bars_in(again, ("ZZA", "1")) if not u.final])
        await asyncio.sleep(0.05)
        out["again"] = _finals(again)
        await again.close()
        await asyncio.wait_for(t2, 2)
        await rig.rt.stop_reader()
    asyncio.run(go())
    assert out["skipped"] > 0 and not [t for t in out["new"] if t in SEEDED_OLD], out["new"]
    assert [t for t in SEEDED_OLD if t in out["again"]] == SEEDED_OLD, f"the reconnect missed buckets: {out['again']}"


def test_k7_a_trade_for_a_seeded_minute_clears_seeded_only():
    now = [T0]
    b = _seeded(now)
    bound = b.hwm_ms("ZZA") - 45_000
    m2 = lambda: [x for x in b.snapshot_bars("ZZA", "1", lookback_ms=15 * MIN, skip_seeded_before_ms=bound) if x["t"] == T0 + 2 * MIN]
    assert not m2(), "CONTROL: the seeded minute is skipped before the trade"
    b.push_aggregate("ZZA", {"t": T0 + 2 * MIN + 100, "p": 99.0, "s": 5}, "T")   # a late print for the seeded minute
    got = m2()
    assert got and got[0]["final"] and got[0]["v"] == 1002 and got[0]["h"] == 10.5, got


# ── (2026-12-12) a symbol ingest holds nothing for yet: the add time stands in for the mark ──
#   K8 a key for a symbol no client was charting (no mark yet: hwm None) skips its old seeded-only finals too; the kill
#      switch sends them as before. The control: ingest held nothing for the symbol when the key was added.

def _run_k8(monkeypatch, enabled):
    if enabled is not None:
        monkeypatch.setenv("STREAM_SNAPSHOT_SKIP_SEEDED_ENABLED", enabled)
    rig = Rig(seeding=True, fetcher=lambda s: _seed_bars())
    out = {}

    async def go():
        c = FakeConn([hello("pod-a"), desired(1, OWN)])          # ZZA wanted upstream, no trade of it seen yet
        t = await run_until(c, rig.srv, lambda: "ZZA" in rig.rt._sym_routes)
        out["hwm_before"] = rig.rt.bc.hwm_ms("ZZA")
        rig.now[0] = T0 + 14 * MIN + 500            # a member opens ZZA minutes after its seeded buckets closed
        c.inbox.put_nowait(desired(1, OWN, CHART))
        await until(lambda: ("ZZA", "1") in rig.rt._key_routes)
        out["hwm_at_add"] = rig.rt.bc.hwm_ms("ZZA")
        rig.trade("ZZA", T0 + 14 * MIN + 600, 6.1, 10)    # its first live trade, after the key was added
        await until(lambda: sum(rig.rt.counters[k] for k in ("seeds_applied", "seed_reoffers", "snapshot_seeded_skipped")) >= 1)
        await asyncio.sleep(0.1)
        out["new"] = _finals(c)
        await c.close()
        await asyncio.wait_for(t, 2)
        await rig.rt.stop_reader()
    asyncio.run(go())
    return out


def test_k8_a_symbol_ingest_holds_nothing_for_skips_its_old_seeded_finals(monkeypatch):
    on = _run_k8(monkeypatch, None)
    assert on["hwm_before"] is None and on["hwm_at_add"] is None, "CONTROL: ingest held no mark for the symbol when its key was added"
    assert not [t for t in on["new"] if t in SEEDED_OLD], f"old seeded finals were sent: {on['new']}"
    off = _run_k8(monkeypatch, "0")
    assert [t for t in SEEDED_OLD if t in off["new"]] == SEEDED_OLD, f"the kill switch must send them: {off['new']}"

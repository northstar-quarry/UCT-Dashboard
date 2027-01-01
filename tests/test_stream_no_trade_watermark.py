"""The no-trade watermark (perf/stream-no-trade-watermark, 2026-12-08): the server's quiet-name proof on the bars stream.

stream-ingest states per client and chart key "every AM since `since` was routed to you, vendor epoch `e` unbroken,
through `m`" (ingest_runtime.watermark_ext, `ext.wm`); stream-edge turns it into `event: through` per SSE connection
(remote_broadcaster.watermark_for, api/routers/stream.py). Each guard has a rail here:
  W1  `m` is never past the market watermark's minute end, never past now - 30 s, and is a minute boundary
  W2  ingest stamps a key only once it holds a sink, the symbol is active and the client's view holds it; never earlier
  W3  a removed key loses its stamp at once; re-added, it is stamped again LATER
  W4  a new vendor epoch voids every stamp; a down socket clears them and sends none
  W5  the flag off (the default) sends nothing
  W6  the edge takes a stamp only when ingest had applied the desired send that last (re)included the key (`n`)
  W7  the edge voids on a new feed connection, a new ingest epoch, the vendor down, a malformed statement
  W8  since = the later of ingest's stamp and the SSE connection's own subscribe instant
  W9  a queue that dropped a frame is counted (the SSE connection's statement ends)
  W10 the SSE route: a named `through` event, after every pending frame; a drop sends {"void": true} and ends it; a
      broadcaster that cannot state it sends none (an old client, a new server: a named event nobody listens to)
Synthetic ZZ* symbols only."""
from __future__ import annotations

import asyncio
import os
import copy
import json
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest

from api.services import bar_stream as bs
from api.services import bars_live_ingest as bli
from api.services import feed_protocol as fp
from api.services import ingest_feed_server as ifs
from api.services import ingest_runtime as ir
from api.services.remote_broadcaster import RemoteBroadcaster, _BarQueue
from tests.test_stream_ingest_skeleton import FakeConn, desired, enc, hello, run_until

SECRET = "test-secret-not-real"
T0 = int(datetime(2026, 11, 12, 14, 30, tzinfo=timezone.utc).timestamp() * 1000)
MIN = 60_000
OWN = {"bars": {"ZZA": frozenset({"AM", "A", "T"})}}
GROUPED = ("ZZA", "ZZAW", "ZZAU", "ZZA.U", "ZZA-WS", "BRK.B", "BRK-B", "VIX", "IXIC", "ZZQ")


# ── W1: the bound ─────────────────────────────────────────────────────────────

def test_W1_m_is_never_past_the_watermark_or_now_minus_30s_and_is_a_minute_boundary():
    # the watermark is the newest AM minute's START: its end is + 1 min
    assert ir.wm_through_ms(T0, T0 + 10 * MIN) == T0 + MIN                  # the watermark binds
    assert ir.wm_through_ms(T0 + 10 * MIN, T0 + 10 * MIN + 45_000) == T0 + 10 * MIN   # now-30 s = 10:15 -> 10:00
    assert ir.wm_through_ms(T0 + 10 * MIN, T0 + 10 * MIN + 29_000) == T0 + 9 * MIN    # now-30 s before the minute
    assert ir.wm_through_ms(0, T0) is None
    for wm in range(T0, T0 + 5 * MIN, 7_000):
        for now in range(T0, T0 + 8 * MIN, 11_000):
            m = ir.wm_through_ms(wm, now)
            assert m % MIN == 0 and m <= wm + MIN and m <= now - 31_000
    assert ir.WM_LATE_S >= 30.0


def test_N1_at_the_exact_boundary_instant_m_waits_one_more_second():
    assert ir.wm_through_ms(T0 + 10 * MIN, T0 + 10 * MIN + 30_000) == T0 + 9 * MIN   # now-30 s IS 10:00: not yet
    assert ir.wm_through_ms(T0 + 10 * MIN, T0 + 10 * MIN + 31_000) == T0 + 10 * MIN


def test_W1_the_margin_is_the_servers_quiet_name_margin():
    from api.services import bars_live_store
    assert ir.WM_LATE_S == max(30.0, bars_live_store.LIVE_LATE_S)


# ── ingest: the rig ───────────────────────────────────────────────────────────

@pytest.fixture(autouse=True)
def _state(monkeypatch):
    monkeypatch.setattr(ifs, "BATCH_INTERVAL_S", 0.005)
    monkeypatch.setattr(ifs, "HELLO_TIMEOUT_S", 0.5)
    # a steady heartbeat on the server's own (real) clock, as in production: a statement rides the next batch
    monkeypatch.setattr(ifs, "STATUS_INTERVAL_S", 0.01)
    monkeypatch.setattr(ir, "WM_EVERY_S", 0.0)
    for v in ("STREAM_INGEST_CONNECT", "STREAM_SCOPED_CHANNELS"):
        monkeypatch.delenv(v, raising=False)
    monkeypatch.setenv(ir.WM_ENV, "1")
    monkeypatch.setattr(bs, "_universe_stream_enabled", lambda: True)
    monkeypatch.setattr(bli, "_epoch_ms", T0 - 30 * MIN)
    monkeypatch.setattr(bli, "_watermark_ms", T0)
    names = ("_active", "_active_channels", "_sub_owners", "_pending_subscribe", "_pending_unsubscribe")
    saved = {n: copy.deepcopy(getattr(bs, n)) for n in names}
    saved_running = bs._running
    bs._running = True
    yield
    for n in names:
        cur = getattr(bs, n)
        cur.clear()
        cur.update(saved[n])
    bs._running = saved_running


class Rig:
    def __init__(self):
        self.now = [T0 + 45_000]
        self.rt = ir.IngestRuntime(
            broadcaster_kw={"clock_ms": lambda: self.now[0], "scheduler": lambda d, fn: None,
                            "seed_fetcher": lambda s: []},
            seed_fetcher=lambda s: [], seeding=False,
            trades_fetcher=lambda s, a, b: [], tape_probe=lambda s, at: False, grouped_fetcher=None)
        # the vendor's grouped-daily list of the last closed session names the rig's symbols (B1 carry proof (b))
        self.rt._wm_grouped = (ir.last_closed_session(self.now[0]), frozenset(GROUPED))
        self.rt._reader = object()          # the vendor reader exists (vendor_connected reads it with bs._running)
        self.srv = ifs.IngestFeedServer(secret=SECRET, lease_s=30.0, epoch=3,
                                        monotonic=time.monotonic,
                                        on_delta=self.rt.on_delta, data=self.rt, limits=ir.BUFFER_LIMITS)


def wms(conn):
    return [b.ext["wm"] for b in conn.sent if isinstance(b.ext, dict) and "wm" in b.ext]


async def until(cond, timeout=2.0):
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while not cond():
        if loop.time() > end:
            raise AssertionError("condition not reached")
        await asyncio.sleep(0.005)


def test_W2_a_key_is_stamped_once_it_is_routed_and_active_and_the_statement_rides_ext_wm():
    rig = Rig()

    async def go():
        c = FakeConn([hello("w1"), desired(1, OWN, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        await until(lambda: any("ZZA|1" in w["s"] for w in wms(c)))
        w = [w for w in wms(c) if "ZZA|1" in w["s"]][-1]
        assert w == {"e": T0 - 30 * MIN, "m": T0, "n": 1, "s": {"ZZA|1": T0 + 45_000}}
        assert "ZZA" in bs._active
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_W2_no_stamp_while_the_symbol_is_not_active_upstream():
    rig = Rig()

    async def go():
        c = FakeConn([hello("w1"), desired(1, OWN, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        bs._active.discard("ZZA")           # the universe wildcard would not forward its AMs
        rig.rt._wm_since.clear()
        w = rig.rt.watermark_ext(rig.srv.clients["w1"], force=True)
        assert w is not None and "ZZA|1" not in w["s"] and ("w1", "ZZA", "1") not in rig.rt._wm_since
        bs._active.add("ZZA")
        assert "ZZA|1" in rig.rt.watermark_ext(rig.srv.clients["w1"], force=True)["s"]
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_W3_a_removed_key_loses_its_stamp_at_once_and_a_re_add_is_stamped_later():
    rig = Rig()

    async def go():
        c = FakeConn([hello("w1"), desired(1, OWN, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        await until(lambda: ("w1", "ZZA", "1") in rig.rt._wm_since)
        c.inbox.put_nowait(desired(1, OWN, frozenset()))
        await until(lambda: rig.srv.clients["w1"].desired_n == 2)
        assert ("w1", "ZZA", "1") not in rig.rt._wm_since, "a removed key kept its stamp"
        rig.now[0] += 5_000
        c.inbox.put_nowait(desired(1, OWN, frozenset({("ZZA", "1")})))
        await until(lambda: any(w["n"] == 3 and "ZZA|1" in w["s"] for w in wms(c)))
        w = [w for w in wms(c) if w["n"] == 3][-1]
        assert w["s"]["ZZA|1"] == T0 + 50_000
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_W3_a_remove_and_re_add_between_two_statements_still_restamps():
    """The eager drop: with no statement computed in between, the lazy check alone would see the key held again and keep
    the stamp from before the gap (when ingest did not route this client's AMs)."""
    rig = Rig()

    async def go():
        c = FakeConn([hello("w1"), desired(1, OWN, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        await until(lambda: ("w1", "ZZA", "1") in rig.rt._wm_since)
        client = rig.srv.clients["w1"]
        now = rig.srv._mono()
        # a second holder keeps the key in the union, so only the per-client drop can forget w1's stamp
        rig.srv._apply(rig.srv.union.hello("w2", 1, now))
        rig.srv._apply(rig.srv.union.set_desired("w2", fp.Desired(gen=1, owners=OWN, keys=frozenset({("ZZA", "1")})), now))
        # synchronously, no await: the send loop cannot compute a statement in between
        rig.srv._apply(rig.srv.union.set_desired("w1", fp.Desired(gen=1, owners=OWN, keys=frozenset()), now))
        rig.srv._data_call("client_updated", client)
        rig.now[0] += 5_000
        rig.srv._apply(rig.srv.union.set_desired("w1", fp.Desired(gen=1, owners=OWN, keys=frozenset({("ZZA", "1")})), now))
        rig.srv._data_call("client_updated", client)
        w = rig.rt.watermark_ext(client, force=True)
        assert w["s"]["ZZA|1"] == T0 + 50_000, "a stamp from before the remove vouched for the gap"
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_W4_a_new_vendor_epoch_voids_every_stamp_and_a_down_socket_clears_them():
    rig = Rig()

    async def go():
        c = FakeConn([hello("w1"), desired(1, OWN, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        await until(lambda: any("ZZA|1" in w["s"] for w in wms(c)))
        rig.now[0] += 7_000
        bli._epoch_ms = T0 + 50_000           # a gap connect: a new epoch
        await until(lambda: any(w["e"] == T0 + 50_000 for w in wms(c)))
        w = [w for w in wms(c) if w["e"] == T0 + 50_000][-1]
        assert w["s"]["ZZA|1"] == T0 + 52_000, "a stamp from the old epoch survived it"
        n0 = len(wms(c))
        bs._running = False                   # the socket is down
        await asyncio.sleep(0.1)
        assert len(wms(c)) == n0 and rig.rt._wm_since == {}
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_W5_the_flag_off_sends_no_statement(monkeypatch):
    monkeypatch.setenv(ir.WM_ENV, "0")
    rig = Rig()

    async def go():
        c = FakeConn([hello("w1"), desired(1, OWN, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        await asyncio.sleep(0.1)
        assert len(c.sent) > 3 and wms(c) == []
        client = rig.srv.clients["w1"]
        assert rig.rt.watermark_ext(client, force=True) is None
        os.environ[ir.WM_ENV] = "1"            # the same rig with the flag on states it (the test can tell)
        assert rig.rt.watermark_ext(client, force=True) is not None
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_W2_every_AM_routed_before_the_statement_rides_the_same_or_an_earlier_batch():
    rig = Rig()

    async def go():
        c = FakeConn([hello("w1"), desired(1, OWN, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        await until(lambda: any("ZZA|1" in w["s"] for w in wms(c)))
        k = len(c.sent)
        rig.rt.on_bar("ZZA", {"t": T0 - MIN, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 5}, "AM")
        rig.now[0] = T0 + 95_000            # m moves on (T0 + 1 min): a new statement goes out
        await until(lambda: len(c.sent) > k + 2)
        first_wm_after = next(i for i in range(k, len(c.sent)) if c.sent[i].ext and "wm" in c.sent[i].ext)
        bar_at = next(i for i, b in enumerate(c.sent) if any(u.bar["t"] == T0 - MIN and u.final for u in b.bars))
        assert bar_at <= first_wm_after
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


# ── review of #4354: B1 spelling, B2 withheld frames, S1 late prints ─────────

ALL = frozenset({"AM", "A", "T"})


def _rig_with(syms):
    rig = Rig()
    keys = frozenset((s, "1") for s in syms)
    return rig, FakeConn([hello("w1"), desired(1, {"bars": {s: ALL for s in syms}}, keys)]), keys


def test_B1_only_a_spelling_the_router_files_under_is_stamped():
    syms = ("BRK-B", "BRK.B", "ZZAW", "ZZAU", "ZZA.U", "ZZA-WS", "ZZA")
    rig, c, keys = _rig_with(syms)

    async def go():
        t = await run_until(c, rig.srv, lambda: all(k in rig.rt._key_routes for k in keys))
        for s in syms:
            bs._active.add(s)                 # even when the resolver's name is subscribed upstream
        w = rig.rt.watermark_ext(rig.srv.clients["w1"], force=True)
        assert set(w["s"]) == {"ZZA|1", "ZZAU|1", "ZZAW|1"}, w["s"]
        assert rig.rt.wm_counters["refused_spelling"] >= 4
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_B1_the_stamp_and_the_router_share_one_name():
    from api.services import ingest_core as ic
    for s in ("ZZA", "ZZAW", "BRK.B", "BRK-B", "A"):
        assert ic.route_name(s) == s                          # the router files the vendor's own string
        assert not ic.spelling_proven(s) or ic.route_name(s) == s
    assert ic.spelling_proven("ZZAW") and not ic.spelling_proven("BRK-B") and not ic.spelling_proven("BRK.B")
    # the router: a BRK.B AM never reaches a BRK-B subscriber (so a BRK-B stamp would vouch for nothing it saw)
    got = []
    frame = json.dumps([{"ev": "AM", "sym": "BRK.B", "o": 1, "h": 1, "l": 1, "c": 1, "v": 1, "s": T0, "e": T0 + MIN}])
    ic.apply_frame(frame, ic.FrameContext(on_bar=lambda s, p, k: got.append(s), active={"BRK-B", "ZZAW"},
                                          trade_listeners=[], universe=True))
    frame_w = frame.replace("BRK.B", "ZZAW")
    ic.apply_frame(frame_w, ic.FrameContext(on_bar=lambda s, p, k: got.append(s), active={"BRK-B", "ZZAW"},
                                            trade_listeners=[], universe=True))
    assert got == ["ZZAW"], got                                # the W name, spelled alike, is routed under its name


def test_B2_a_frame_withheld_for_the_seed_or_unsendable_voids_the_key(monkeypatch):
    # (2026-12-30) a frame is withheld for the seed only with this switch off; the test after this one has it on
    monkeypatch.setenv("INGEST_FIRST_CANDLE_AT_ONCE_ENABLED", "0")
    rig, c, keys = _rig_with(("ZZA",))

    async def go():
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        client = rig.srv.clients["w1"]
        assert "ZZA|1" in rig.rt.watermark_ext(client, force=True)["s"]
        rig.rt._seed_hold["ZZA"] = rig.rt._now()
        rig.rt._publish(rig.rt.sink, None, {"tf": "1", "sym": "ZZA", "bar": {"t": T0, "o": 1.0, "h": 1.0, "l": 1.0,
                                                                         "c": 1.0, "v": 5, "final": False}})
        assert ("w1", "ZZA", "1") not in rig.rt._wm_since and rig.rt.wm_counters["dropped_held"] == 1
        assert "ZZA|1" not in rig.rt.watermark_ext(client, force=True)["s"], "a key stamped while its frames are held"
        rig.rt._seed_hold.pop("ZZA")
        rig.now[0] += 4_000
        assert rig.rt.watermark_ext(client, force=True)["s"]["ZZA|1"] == T0 + 49_000
        rig.rt._publish(rig.rt.sink, None, {"tf": "1", "sym": "ZZA", "bar": {"t": T0, "o": float("nan"), "h": 1.0,
                                                                         "l": 1.0, "c": 1.0, "v": 5, "final": True}})
        assert rig.rt.counters["bars_invalid"] == 1
        assert ("w1", "ZZA", "1") not in rig.rt._wm_since and rig.rt.wm_counters["dropped_invalid"] == 1
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_B2_a_frame_sent_while_the_seed_is_out_is_vouched_for_only_after_it(monkeypatch):
    """(2026-12-30) A whole running candle is sent before the first seed has landed. Nothing was kept back, so nothing is voided
    for it; but no statement names the key until that seed is through, and then from that moment only."""
    monkeypatch.delenv("INGEST_FIRST_CANDLE_AT_ONCE_ENABLED", raising=False)
    rig, c, keys = _rig_with(("ZZA",))

    async def go():
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        client = rig.srv.clients["w1"]
        assert "ZZA|1" in rig.rt.watermark_ext(client, force=True)["s"]
        rig.rt._seed_hold["ZZA"] = rig.rt._now()
        routed = rig.rt.counters["bars_routed"]
        rig.rt._publish(rig.rt.sink, None, {"tf": "1", "sym": "ZZA", "bar": {"t": T0, "o": 1.0, "h": 1.0, "l": 1.0,
                                                                         "c": 1.0, "v": 5, "final": False}})
        assert rig.rt.counters["bars_routed"] == routed + 1 and rig.rt.counters["bars_held_for_seed"] == 0
        assert rig.rt.wm_counters["dropped_held"] == 0
        assert "ZZA|1" not in rig.rt.watermark_ext(client, force=True)["s"], "a key vouched for while its seed is out"
        assert ("w1", "ZZA", "1") not in rig.rt._wm_since
        rig.rt._seed_hold.pop("ZZA")
        rig.now[0] += 4_000
        assert rig.rt.watermark_ext(client, force=True)["s"]["ZZA|1"] == T0 + 49_000
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_S1_a_late_AM_for_a_stated_minute_is_counted_and_voids_the_stamp():
    rig, c, keys = _rig_with(("ZZA",))

    async def go():
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        client = rig.srv.clients["w1"]
        rig.now[0] = T0 + 95_000                                  # m = T0 + 1 min
        w = rig.rt.watermark_ext(client, force=True)
        assert w["m"] == T0 + MIN and w["s"]["ZZA|1"] <= T0 + 95_000   # (the rig's own beat may have stamped it first)
        bar = {"o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 5}
        rig.rt.on_bar("ZZA", {"t": T0 + MIN, **bar}, "AM")        # the minute after m: on time
        assert rig.rt.wm_counters["wm_late"] == 0 and ("w1", "ZZA", "1") in rig.rt._wm_since
        rig.rt.on_bar("ZZA", {"t": T0, **bar}, "AM")              # T0's minute ended AT m: late
        assert rig.rt.wm_counters["wm_late"] == 1
        assert ("w1", "ZZA", "1") not in rig.rt._wm_since, "a late print left the stamp that vouched for its minute"
        assert rig.rt.watermark_ext(client, force=True)["s"]["ZZA|1"] == T0 + 95_000   # re-stamped from now only
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())



# ── review of #4354, round 2: B1 the vendor must CARRY the name ─────────────────

def test_B1_carry_a_name_served_from_a_non_vendor_source_is_never_stamped():
    from api.routers import bars as bars_router
    for s in ("VIX", "IXIC", "^GSPC", "BTCUSD"):
        assert bars_router.serve_family(s)[0] != bars_router.PROVIDER, s
    assert bars_router.serve_family("ZZQ") == (bars_router.PROVIDER, "ZZQ")
    assert bars_router.serve_family("ZZAW") == (bars_router.PROVIDER, "ZZAW")
    # the vendor-boundary remaps never touch a spelling the stamp accepts (plain letters)
    from api.services.massive import to_polygon_symbol
    from api.services.vendor_symbols import app_symbol
    from api.services import ingest_core
    for s in ("ZZQ", "ZZAW", "BRK-B", "BRK.B", "ABC.U"):
        assert not ingest_core.spelling_proven(s) or (to_polygon_symbol(s) == s and app_symbol(s) == s), s
    rig = Rig()
    e = bli._epoch_ms
    for s in ("VIX", "IXIC"):
        rig.rt._wm_am_seen = (e, {s})                    # even an AM routed under it, even in grouped-daily
        assert not rig.rt._wm_vendor_carries(s, e, rig.now[0]), s



def test_B1_carry_a_family_added_to_the_route_table_is_refused_with_no_other_edit(monkeypatch):
    """Moving the source: a NEW serve family in routers/bars.py's table (nothing in ingest names it) and the stamp
    refuses the name at once. The control first: the same name, no family, is stamped."""
    from api.routers import bars as bars_router
    rig = Rig()
    e, now = bli._epoch_ms, rig.now[0]
    assert rig.rt._wm_vendor_carries("ZZQ", e, now)
    monkeypatch.setattr(bars_router, "_LOCAL_FAMILIES",
                        list(bars_router._LOCAL_FAMILIES) + [("some_future_source", lambda t: t == "ZZQ")])
    rig = Rig()
    assert not rig.rt._wm_vendor_carries("ZZQ", e, now), "a name the route serves from another source was stamped"
    assert rig.rt._wm_vendor_carries("ZZAW", e, now)


def test_B1_carry_a_quiet_vendor_name_in_grouped_daily_is_stamped_with_no_AM():
    syms = ("ZZQ", "VIX", "IXIC")
    rig, c, keys = _rig_with(syms)

    async def go():
        t = await run_until(c, rig.srv, lambda: all(k in rig.rt._key_routes for k in keys))
        for s in syms:
            bs._active.add(s)
        w = rig.rt.watermark_ext(rig.srv.clients["w1"], force=True)
        assert set(w["s"]) == {"ZZQ|1"}, w["s"]
        assert rig.rt.wm_counters["refused_carry"] >= 2
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())


def test_B1_carry_no_list_or_a_stale_list_proves_nothing_and_an_AM_of_this_epoch_does():
    rig = Rig()
    e, now = bli._epoch_ms, rig.now[0]
    assert rig.rt._wm_vendor_carries("ZZQ", e, now)
    rig.rt._wm_grouped = (None, frozenset())                                  # missing
    assert not rig.rt._wm_vendor_carries("ZZQ", e, now)
    rig.rt._wm_grouped = ("2026-11-10", frozenset(GROUPED))                   # older than the last session (11-11)
    assert not rig.rt._wm_vendor_carries("ZZQ", e, now)
    rig.rt._wm_am_seen = (e - 1, {"ZZQ"})                                     # an AM of an EARLIER epoch
    assert not rig.rt._wm_vendor_carries("ZZQ", e, now)
    rig.rt._wm_am_seen = (e, {"ZZQ"})                                         # this epoch routed one: (a)
    assert rig.rt._wm_vendor_carries("ZZQ", e, now)


def test_B1_carry_an_AM_routed_under_the_name_is_recorded_for_its_epoch():
    rig = Rig()
    rig.rt.on_bar("ZZQ", {"t": T0 - MIN, "o": 1.0, "h": 1.0, "l": 1.0, "c": 1.0, "v": 5}, "AM")
    assert rig.rt._wm_am_seen == (bli._epoch_ms, {"ZZQ"})


def test_B1_carry_the_list_is_the_last_CLOSED_sessions_and_is_asked_at_most_once_per_retry_window():
    ny = lambda y, mo, d, h, mi: int(datetime(y, mo, d, h, mi, tzinfo=ZoneInfo("America/New_York")).timestamp() * 1000)
    assert ir.last_closed_session(ny(2026, 11, 12, 9, 30)) == "2026-11-11"     # Thu morning: Wednesday's
    assert ir.last_closed_session(ny(2026, 11, 12, 16, 0)) == "2026-11-12"     # Thu at the close: Thursday's
    assert ir.last_closed_session(ny(2026, 11, 15, 12, 0)) == "2026-11-13"     # Sunday: Friday's
    assert ir.last_closed_session(ny(2026, 11, 27, 13, 5)) == "2026-11-27"     # the early close (13:00)
    assert ir.last_closed_session(ny(2026, 11, 27, 12, 0)) == "2026-11-25"     # before it: Wed (Thu is a holiday)
    calls = []
    rig = Rig()
    rig.rt._wm_grouped = (None, frozenset())
    rig.rt._wm_grouped_fetcher = lambda day: calls.append(day) or {}
    e = bli._epoch_ms
    for _ in range(3):
        assert not rig.rt._wm_vendor_carries("ZZQ", e, rig.now[0])
        end = time.monotonic() + 2
        while rig.rt._wm_grouped_busy and time.monotonic() < end:
            time.sleep(0.01)
    assert calls == ["2026-11-11"], calls
    assert rig.rt.wm_counters["grouped_empty"] == 1
    rig.rt._wm_grouped_tried = None
    rig.rt._wm_grouped_fetcher = lambda day: {"ZZQ": 1.0}
    rig.rt._wm_vendor_carries("ZZQ", e, rig.now[0])
    end = time.monotonic() + 2
    while rig.rt._wm_grouped[0] is None and time.monotonic() < end:
        time.sleep(0.01)
    assert rig.rt._wm_vendor_carries("ZZQ", e, rig.now[0])

# ── the edge: RemoteBroadcaster ───────────────────────────────────────────────

class Clock:
    def __init__(self):
        self.ms = T0
        self.mono = 100.0


def make_rb():
    c = Clock()
    rb = RemoteBroadcaster(clock_ms=lambda: c.ms, monotonic=lambda: c.mono)
    return rb, c


def wm_batch(seq, e=1, m=T0, n=1, s=None, status=None):
    return fp.Batch(epoch=1, seq=seq, status=status,
                    ext={"wm": {"e": e, "m": m, "n": n, "s": {"ZZA|1": T0 - 5 * MIN} if s is None else s}})


LIVE = {"epoch": 1, "connect": True, "closing": False, "clients": 1}


def test_W6_a_stamp_counts_only_once_ingest_applied_the_send_that_included_the_key():
    rb, _ = make_rb()
    rb.void_watermark(gen=7)
    rb.note_desired_sent({("ZZA", "1")}, 2, 7)
    rb.apply_batch(wm_batch(1, n=1, status=LIVE))
    assert rb.watermark_for([("ZZA", "1", 0)])["since"] == {}, "a stamp taken before ingest applied the add was used"
    rb.apply_batch(wm_batch(2, n=2))
    assert rb.watermark_for([("ZZA", "1", 0)]) == {"e": 1, "m": T0, "since": {0: T0 - 5 * MIN}}
    # removed and re-added at send 4: the stamp ingest held before it applied send 4 vouches for nothing
    rb.note_desired_sent(set(), 3, 7)
    rb.note_desired_sent({("ZZA", "1")}, 4, 7)
    rb.apply_batch(wm_batch(3, n=3))
    assert rb.watermark_for([("ZZA", "1", 0)])["since"] == {}
    rb.apply_batch(wm_batch(4, n=4, s={"ZZA|1": T0 - MIN}))
    assert rb.watermark_for([("ZZA", "1", 0)])["since"] == {0: T0 - MIN}


def test_W7_void_on_a_new_connection_a_late_note_a_new_epoch_the_vendor_down_and_a_malformed_statement():
    rb, _ = make_rb()
    rb.void_watermark(gen=1)
    rb.note_desired_sent({("ZZA", "1")}, 1, 1)
    rb.apply_batch(wm_batch(1, status=LIVE))
    assert rb.watermark_for([("ZZA", "1", 0)])["since"]
    rb.void_watermark(gen=2)                                       # a new feed connection
    assert rb.watermark_for([("ZZA", "1", 0)]) is None
    rb.note_desired_sent({("ZZA", "1")}, 1, 1)                     # the old connection's note, landing late
    rb.apply_batch(wm_batch(2))
    assert rb.watermark_for([("ZZA", "1", 0)])["since"] == {}
    rb.note_desired_sent({("ZZA", "1")}, 1, 2)
    assert rb.watermark_for([("ZZA", "1", 0)])["since"]
    rb.reset_mirror()                                             # a new ingest epoch
    assert rb.watermark_for([("ZZA", "1", 0)]) is None
    rb.apply_batch(wm_batch(3))
    rb.apply_batch(fp.Batch(epoch=1, seq=4, status={**LIVE, "connect": False}))
    assert rb.watermark_for([("ZZA", "1", 0)]) is None
    rb.apply_batch(fp.Batch(epoch=1, seq=5, status=LIVE))
    assert rb.watermark_for([("ZZA", "1", 0)]) is None, "the vendor-down void did not stand"
    rb.apply_batch(wm_batch(6))
    assert rb.watermark_for([("ZZA", "1", 0)])["since"]
    rb.apply_batch(fp.Batch(epoch=1, seq=7, ext={"wm": {"e": 1, "m": "x", "n": 1, "s": {}}}))
    assert rb.watermark_for([("ZZA", "1", 0)]) is None and rb.wm_counters["refused"] == 1


def test_W8_since_is_the_later_of_ingests_stamp_and_the_connections_own_subscribe():
    rb, _ = make_rb()
    rb.void_watermark(gen=1)
    rb.note_desired_sent({("ZZA", "1"), ("ZZA", "5")}, 1, 1)
    rb.apply_batch(wm_batch(1, s={"ZZA|1": T0 - 5 * MIN, "ZZA|5": T0 - 5 * MIN}, status=LIVE))
    st = rb.watermark_for([("ZZA", "1", T0 - 2 * MIN), ("ZZA", "5", T0 - 9 * MIN), ("ZZB", "1", 0)])
    assert st["since"] == {0: T0 - 2 * MIN, 1: T0 - 5 * MIN}


def test_W9_a_queue_that_drops_a_frame_counts_it():
    rb, _ = make_rb()
    q = _BarQueue(maxsize=1)
    rb._put(q, {"sym": "ZZA", "tf": "1", "bar": {"t": 1, "final": True}})
    assert q.drops == 0
    rb._put(q, {"sym": "ZZA", "tf": "1", "bar": {"t": 2, "final": True}})
    assert q.drops == 1


# ── W10: the SSE route ────────────────────────────────────────────────────────

from api.routers import stream  # noqa: E402


class _Req:
    def __init__(self):
        self.stop = False
        self.headers = {}

    async def is_disconnected(self):
        return self.stop


class _Mirror:
    """RemoteBroadcaster's shape for the route: queues, `feed_fresh`, `watermark_for`."""

    def __init__(self, can_state=True):
        self.queues = {}
        self.stmt = None
        self.calls = []
        if not can_state:
            self.watermark_for = None

    def subscribe(self, sym, tf):
        q = asyncio.Queue()
        self.queues[(sym, tf)] = q
        return q

    def unsubscribe(self, sym, tf, q):
        pass

    def feed_fresh(self):
        return True

    def watermark_for(self, entries):  # noqa: F811 - replaced by None on a mirror that cannot state it
        self.calls.append(list(entries))
        return self.stmt


@pytest.fixture
def route(monkeypatch):
    monkeypatch.setattr(stream, "_subscribers", {"prices": set(), "bars": set()})
    monkeypatch.setattr(stream, "_event_seq", {"prices": 0, "bars": 0})
    monkeypatch.setenv("STREAM_BARS_ENABLED", "1")
    from api.services import bar_contract
    monkeypatch.setattr(bar_contract, "stream_fields", lambda sym, tf, session: {})

    def run(fake, script, bars="ZZA:1"):
        from api.services import bar_broadcaster as bb
        monkeypatch.setattr(bb, "get_broadcaster", lambda: fake)

        async def go():
            req = _Req()
            resp = await stream.stream_bars(req, bars=bars)
            chunks = []

            async def reader():
                async for chunk in resp.body_iterator:
                    chunks.append(chunk)

            task = asyncio.ensure_future(reader())
            try:
                await script(fake, chunks)
            finally:
                req.stop = True
                await asyncio.wait_for(task, timeout=5)
            return chunks
        return asyncio.run(go())
    return run


def _events(chunks, name):
    out = []
    for c in chunks:
        for part in c.split("\n\n"):
            if f"event: {name}" in part:
                data = next(line for line in part.splitlines() if line.startswith("data: "))
                out.append(json.loads(data[len("data: "):]))
    return out


def test_W10_a_named_through_event_with_the_pairs_names_and_only_on_change(route):
    async def script(fake, chunks):
        fake.stmt = {"e": 1, "m": T0, "since": {0: T0 - MIN}}
        await asyncio.sleep(2.4)
    chunks = route(_Mirror(), script)
    got = _events(chunks, "through")
    assert got == [{"e": 1, "m": T0, "since": {"ZZA:1": T0 - MIN}}]
    assert all(("event: through" in p) for c in chunks for p in c.split("\n\n") if '"since"' in p)


def test_W10_the_statement_waits_for_every_pending_frame(route):
    async def script(fake, chunks):
        fake.stmt = {"e": 1, "m": T0, "since": {0: T0 - MIN}}
        q = fake.queues[("ZZA", "1")]
        for i in range(3):
            q.put_nowait({"sym": "ZZA", "tf": "1", "bar": {"t": T0 - MIN + i, "c": 1.0, "final": True}})
        await asyncio.sleep(1.4)
    chunks = route(_Mirror(), script)
    joined = "".join(chunks)
    assert joined.rindex("event: bar") < joined.index("event: through")


def test_W10_a_drop_voids_the_connections_statement_for_good(route):
    async def script(fake, chunks):
        fake.stmt = {"e": 1, "m": T0, "since": {0: T0 - MIN}}
        await asyncio.sleep(1.3)
        fake.queues[("ZZA", "1")].drops = 1
        fake.stmt = {"e": 1, "m": T0 + MIN, "since": {0: T0 - MIN}}
        await asyncio.sleep(2.3)
    chunks = route(_Mirror(), script)
    assert _events(chunks, "through") == [{"e": 1, "m": T0, "since": {"ZZA:1": T0 - MIN}}, {"void": True}]


def test_W10_a_broadcaster_that_cannot_state_it_sends_none(route):
    async def script(fake, chunks):
        await asyncio.sleep(1.3)
    assert _events(route(_Mirror(can_state=False), script), "through") == []


def test_W10_an_empty_statement_sends_nothing(route):
    async def script(fake, chunks):
        fake.stmt = {"e": 1, "m": T0, "since": {}}
        await asyncio.sleep(1.3)
    assert _events(route(_Mirror(), script), "through") == []


def test_a_bar_that_waits_in_the_readers_memory_is_not_silence(monkeypatch):
    """(2026-12-31, review by a76c) The first bars of a minute are worked off, ZZA's still waits: 31 s after the minute the
    statement would have said that ZZA did not trade in it. It goes by what has been worked off, not by the clock."""
    rig = Rig()

    async def go():
        c = FakeConn([hello("w1"), desired(1, OWN, frozenset({("ZZA", "1")}))])
        t = await run_until(c, rig.srv, lambda: ("ZZA", "1") in rig.rt._key_routes)
        client = rig.srv.clients["w1"]
        rig.now[0] = T0 + MIN + 31_000                  # the minute T0 closed 31 s ago, and its first bar is here (`_watermark_ms`)
        assert rig.rt.watermark_ext(client, force=True)["m"] == T0 + MIN
        for behind, m in ((0.5, T0), (29.0, T0), (95.0, T0 - MIN)):
            monkeypatch.setattr(bs, "behind_s", lambda: behind)
            assert rig.rt.watermark_ext(client, force=True)["m"] == m, behind
        monkeypatch.setattr(bs, "behind_s", lambda: 0.0)
        assert rig.rt.watermark_ext(client, force=True)["m"] == T0 + MIN
        await c.close()
        await asyncio.wait_for(t, 2)
    asyncio.run(go())

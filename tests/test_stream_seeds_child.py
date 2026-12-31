"""A TICKER OPENED FOR THE FIRST TIME IS ASKED FOR IN A PROCESS OF ITS OWN (2026-12-31, INGEST_SEED_CHILD; ingest_runtime.SeedChild).

A seed is three requests to the vendor. In threads of the process that reads the vendor's socket their Python held the GIL the
live prices are read with: 73 ms of processor for one ticker in production, all told. The child asks, reads and cuts.

  S1 the child hands over what `fetch_seed` does, for every kind of gap; `seed_rows` leaves out only what the map cannot keep
  S2 the minute map after it, and every frame a client is sent, are the same as with the vendor's rows as they come
  S3 ...for one clean-up of the map instead of one for every minute of the day
  S4 the vendor's error is that seed's error, retried as before; its text (it can hold the key) stays in the child
  S5 a child that dies: this process's threads ask at once, a new one is started, and after three within a day the threads do it
  S6 a child that leaves a ticker unanswered is ended, and the threads ask
  S7 nothing waits for a child that is not up yet
  S8 only the vendor's own readers go to a child; the switch; the reader starts it and SIGTERM ends it
  S9 it ends with its parent, whatever ended it
  S10 as many at a time as threads before it
  S11 the first candle of a chart, whole, through the child
Synthetic ZZ* symbols and prices, never market data."""
from __future__ import annotations

import asyncio
import logging
import os
import pickle
import random
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from api.services import bar_broadcaster as bbm
from api.services import ingest_runtime as ir
from tests.test_stream_ingest_runtime import (MIN, OWN, T0, FakeConn, Rig, _env_and_state, bars_in, desired, hello,  # noqa: F401
                                              run_until, until)

HOUR = 60 * MIN
REPO = Path(__file__).resolve().parents[1]


# ── the vendor, as the child sees it (these three are pickled by name) ─────────────────────

def day(first: int, last: int, step: int = MIN) -> list:
    return [{"t": m, "o": 10.0, "h": 10.5, "l": 9.5, "c": 10.0 + (m // MIN % 7) / 100, "v": 100 + m // MIN % 50} for m in range(first, last + 1, step)]


def minutes(sym: str) -> list:
    if sym == "ZZERR":
        raise ValueError("GET https://vendor.example/v2/aggs?apiKey=NOT-A-REAL-KEY failed")
    if sym == "ZZDIE":
        os._exit(9)
    if sym == "ZZHANG":
        time.sleep(600)
    if sym == "ZZSLOW":
        time.sleep(0.4)
    if sym == "ZZNONE":
        return []
    rows = day(T0 - 5 * HOUR, T0 + 3 * MIN)
    return [r for r in rows if r["t"] != T0 + 2 * MIN] if sym == "ZZHOLE" else rows


def tape(sym: str, a: int, b: int) -> list:
    return [(t, 11.0 + (t - a) / 1e6, 100, [14, 41]) for t in range(a, b, 7_000)]


def reaches(sym: str, at: int) -> bool:
    return sym != "ZZBEHIND"


VENDOR = (minutes, tape, reaches)


def not_here(*a):
    raise AssertionError("asked in this process")


async def up(child, timeout=90.0):
    await until(child.ready, timeout)
    return child


def with_child(go, fns=VENDOR, **kw):
    """Run `go(child)` with a child that is up; end it whatever happens."""
    async def run():
        child = ir.SeedChild(fns, **kw)
        try:
            return await go(await up(child))
        finally:
            child.end()
            await asyncio.sleep(0)
    return asyncio.run(run())


# ── S1: the same answer ──────────────────────────────────────

GAPS = [None, (T0 + 3 * MIN, T0 + 3 * MIN + 21_500), (T0 + 4 * MIN, T0 + 4 * MIN + 100), (T0 + 9 * MIN, T0 + 9 * MIN + 59_000)]


def test_s1_the_child_hands_over_what_the_threads_do():
    asked_at = T0 + 4 * MIN + 30_000
    cases = [(s, g) for s in ("ZZA", "ZZHOLE", "ZZNONE", "ZZBEHIND") for g in GAPS]

    async def go(child):
        return await asyncio.gather(*(child.ask(s, g, asked_at) for s, g in cases))
    for (sym, gap), got in zip(cases, with_child(go)):
        rows, trades, at, tape_from, there = ir.fetch_seed(minutes, reaches, tape, sym, gap, asked_at)
        assert got == (ir.seed_rows(sym, rows, asked_at), trades, at, tape_from, there), (sym, gap)
        assert at == asked_at and (trades is None) == (gap is None) and there is (gap is None or sym != "ZZBEHIND")
        assert {r["t"] for r in rows} - {r["t"] for r in got[0]} == {r["t"] for r in rows if r["t"] < T0 + 3 * MIN - bbm._RETAIN_MS - (
            MIN if asked_at < T0 + 4 * MIN + bbm._SEED_SETTLE_MS else 0)} or sym == "ZZNONE"


def test_s1_rows_newest_first_and_only_what_the_map_cannot_keep_is_left_out():
    rows = day(T0 - 5 * HOUR, T0)
    got = ir.seed_rows("ZZA", rows, T0 + 30_000)                    # the newest minute is still open: it is handed on, and does
    assert [r["t"] for r in got] == list(range(T0, T0 - MIN - bbm._RETAIN_MS - 1, -MIN))             # not say where the map ends
    assert ir.seed_rows("ZZA", rows, T0 - 6 * HOUR) == rows[::-1]                          # nothing is settled: nothing is cut
    assert ir.seed_rows("ZZA", [], T0) == []
    night = [{**r, "t": r["t"] + 14 * HOUR} for r in day(T0, T0 + 5 * MIN)]                # 23:30 in New York, before a session
    assert rows[-1] in ir.seed_rows("ZZA", rows + night, T0 + 20 * HOUR) or bbm._session_minute_ok("ZZA", night[-1]["t"])


# ── S2: the same map, the same frames ───────────────────────────────

def _of(st) -> dict:
    return {a: getattr(st, a) for a in (getattr(type(st), "__slots__", None) or vars(st))}


class Tape:
    """A broadcaster with a chart on every key, and everything it sent."""

    def __init__(self, now: int):
        self.now, self.sent = now, []
        self.b = bbm.BarBroadcaster(clock_ms=lambda: self.now, scheduler=lambda d, fn: None, seed_fetcher=lambda s: [],
                                    publisher=lambda q, loop, m: self.sent.append(m))
        for tf, sess in (("1", "rth"), ("5", "rth"), ("15", "rth"), ("30", "rth"), ("60", "rth"), ("60", "eth")):
            self.b.subscribe_sink("ZZA", tf, object(), sess)

    def state(self) -> tuple:
        b = self.b
        return ({m: _of(st) for m, st in (b._minutes.get("ZZA") or {}).items()}, dict(b._hwm), dict(b._cover_from), dict(b._gap),
                dict(b._t_floor), dict(b._pruned_at), {k: dict(v) for k, v in b._last_sent.items()}, dict(b._seed_failed_at))


@pytest.mark.parametrize("block", range(8))
def test_s2_the_same_map_and_the_same_frames(block):
    kinds = dict.fromkeys(("cut", "gap", "pending", "no gap", "sent"), 0)
    for seed in range(block * 60, block * 60 + 60):
        r = random.Random(seed)
        open_ms = T0 - 5 * HOUR - 30 * MIN                              # 04:00 in New York
        now = open_ms + r.choice((r.randrange(2 * HOUR), r.randrange(16 * HOUR), r.randrange(16 * HOUR), 16 * HOUR + r.randrange(7 * HOUR)))
        thin = r.choice((0.0, 0.1, 0.9))
        rows = [x for x in day(open_ms - r.choice((0, 0, 3 * HOUR)), now) if r.random() >= thin]
        if r.random() < 0.3:
            rows = [x for x in rows if x["t"] < now - r.randrange(4 * HOUR)]         # a ticker that has not traded for a while
        kind = r.choice(("gap", "gap", "pending", "no gap"))
        a, b = Tape(now), Tape(now)
        early = [("AM", {"t": m, "o": 9.0, "h": 9.5, "l": 8.5, "c": 9.1, "v": 77}) for m in
                 sorted(r.sample(range(open_ms // MIN, now // MIN), min(3, max(0, now // MIN - open_ms // MIN))))] if r.random() < 0.5 else []
        first = (now - r.randrange(5_000), round(r.uniform(9, 11), 2))
        out = []
        for x in (a, b):
            for k, p in early:
                x.b.push_aggregate("ZZA", {**p, "t": p["t"] * MIN}, k)
            if kind != "no gap":
                x.b.trades_started("ZZA")
            if kind == "gap":
                x.b.push_aggregate("ZZA", {"t": first[0], "p": first[1], "s": 10, "c": []}, "T")
            x.b.begin_seed("ZZA")
            gap = x.b.gap_window("ZZA")
            x.now += 1_500
            asked_at = x.now
            given = ir.seed_rows("ZZA", rows, asked_at) if x is b else rows
            tr = None if gap is None else [(t, 10.0 + t % 5 / 10, 5, []) for t in range(gap[0] - MIN, gap[1] + 1, 9_000)]
            x.now += r.randrange(1) + 400
            out.append(x.b.apply_seed("ZZA", given, gap_trades=tr, fetched_at=asked_at if kind != "no gap" else None,
                                      tape_from=None if gap is None else gap[0] - MIN))
        kinds["cut"] += len(ir.seed_rows("ZZA", rows, asked_at)) < len(rows)
        kinds[kind] += 1
        assert out[0] == out[1] and a.state() == b.state() and a.sent == b.sent, (seed, kind)
        for i in range(12):                                             # ...and whatever comes after
            t = now + 2_000 + i * r.choice((900, 20_000))
            ev = ("T", {"t": t, "p": round(r.uniform(9, 11), 2), "s": 7, "c": []}) if r.random() < 0.8 else \
                ("AM", {"t": t // MIN * MIN - MIN, "o": 9.9, "h": 10.6, "l": 9.4, "c": 10.0, "v": 900})
            for x in (a, b):
                x.now = max(x.now, t)
                x.b.push_aggregate("ZZA", dict(ev[1]), ev[0])
        assert a.state() == b.state() and a.sent == b.sent, (seed, kind)
        kinds["sent"] += len(a.sent)
    assert min(kinds.values()) > 5, kinds


# ── S3: the work ────────────────────────────────────────────

def test_s3_the_map_is_cleaned_up_once_not_once_a_minute():
    rows, asked_at = day(T0 - 5 * HOUR, T0 + HOUR), T0 + HOUR + 2 * MIN
    cleaned = {}
    for how, given in (("as they come", rows), ("newest first", ir.seed_rows("ZZA", rows, asked_at))):
        x = Tape(asked_at)

        class Counted(dict):
            n = 0

            def __setitem__(self, k, v):
                Counted.n += 1
                dict.__setitem__(self, k, v)
        x.b._pruned_at = Counted()
        assert x.b.apply_seed("ZZA", given)
        cleaned[how] = Counted.n
    assert cleaned == {"as they come": len(rows), "newest first": 1}


# ── S4: the vendor's error ──────────────────────────────────────

def test_s4_a_vendor_error_is_said_by_its_kind_alone_and_the_child_goes_on(caplog):
    async def go(child):
        with pytest.raises(ir.SeedAskFailed) as e:
            await child.ask("ZZERR", None, T0)
        assert e.value.kind == "ValueError" and "KEY" not in str(e.value) and "vendor" not in str(e.value)
        assert (await child.ask("ZZA", None, T0))[0]
        return dict(child.counters)
    n = with_child(go)
    assert n["errors"] == 1 and n["answers"] == 2 and n["lost"] == 0 and "KEY" not in caplog.text


def test_s4_the_seed_is_retried_as_before(caplog, monkeypatch):
    monkeypatch.setattr(ir, "SEED_RETRY_S", (0.05,))

    async def go(child):
        rig = Rig(seeding=True, fetcher=not_here, trades=not_here, probe=not_here)
        rig.rt._seeds_child = child
        conn = FakeConn([hello(), desired(1, {"bars": {"ZZERR": OWN["bars"]["ZZA"]}}, frozenset({("ZZERR", "1")}))])
        t = await run_until(conn, rig.srv, lambda: ("ZZERR", "1") in rig.rt._key_routes)
        rig.trade("ZZERR", T0 + 4 * MIN + 100, 11.0)
        await until(lambda: rig.rt.counters["seed_errors"] >= 2, 10)
        assert rig.rt.counters["seed_retries"] >= 1 and rig.rt.counters["seeds_asked_again"] == 0
        t.cancel()
    with caplog.at_level(logging.WARNING):
        with_child(go)
    assert "seed(ZZERR) failed: ValueError" in caplog.text and "KEY" not in caplog.text


# ── S5, S6: a child that dies or hangs ──────────────────────────────

def test_s5_a_child_that_dies_and_the_one_after_it(caplog):
    async def go(child):
        first = child._proc.pid
        slow = asyncio.ensure_future(child.ask("ZZSLOW", None, T0))
        await asyncio.sleep(0.05)
        with pytest.raises(ir.SeedChildLost):                          # at once, not when its own 60 seconds are over...
            await asyncio.wait_for(child.ask("ZZDIE", None, T0), 20.0)
        with pytest.raises(ir.SeedChildLost):                          # ...and whoever else was waiting is told then too
            await asyncio.wait_for(slow, 1.0)
        assert child._waiting == {} and not child.given_up()
        assert child.ready() is False                                    # nothing waits: the caller asks elsewhere meanwhile
        with pytest.raises(ir.SeedChildLost):
            await child.ask("ZZA", None, T0)
        await up(child)
        assert child._proc.pid != first and (await child.ask("ZZA", None, T0))[0]
        assert child.counters["lost"] == 1 and child.counters["started"] == 2
    with caplog.at_level(logging.WARNING):
        with_child(go)
    assert caplog.text.count("the seeds' process is lost") == 1 and "until the next one is up" in caplog.text


def test_s5_three_within_a_day_and_the_threads_do_it(caplog, monkeypatch):
    async def go(child):
        for i in range(ir.SEED_CHILD_LOSSES):
            await up(child)
            with pytest.raises(ir.SeedChildLost):
                await child.ask("ZZDIE", None, T0)
        assert child.given_up() and child.ready() is False and child._life is None
        real = time.monotonic
        monkeypatch.setattr(ir.time, "monotonic", lambda: real() + 86_500)     # the next day
        assert not child.given_up()
        await up(child)
        assert (await child.ask("ZZA", None, T0))[0]
    with caplog.at_level(logging.WARNING):
        with_child(go)
    assert "for the rest of the day" in caplog.text


@pytest.mark.parametrize("sym", ("ZZDIE", "ZZHANG"))
def test_s5_s6_the_runtime_gets_its_answer_from_its_own_threads(sym):
    async def go(child):
        child.limit_s = 1.0
        rt = ir.IngestRuntime(seed_fetcher=lambda s: [{"t": T0, "from": "here"}], trades_fetcher=tape, tape_probe=reaches, seeding=True)
        rt._seeds_child = child
        rt._pool = ir.ThreadPoolExecutor(max_workers=2)
        t0 = time.monotonic()
        beside = asyncio.ensure_future(rt._ask_vendor("ZZA", None))
        assert (await beside)[0][0]["t"] == T0 + 3 * MIN, "CONTROL: the child answers while it lives"
        got = await rt._ask_vendor(sym, None)
        assert got[0] == [{"t": T0, "from": "here"}] and time.monotonic() - t0 < 5
        assert rt.counters["seeds_asked_again"] == 1
        await until(lambda: child.counters["lost"] == 1 and child._life is None, 10)          # ...and that child is gone
        rt._pool.shutdown()
    with_child(go)


# ── S7: not up yet ──────────────────────────────────────────

def test_s7_nothing_waits_for_a_child_that_is_not_up():
    async def go():
        rt = ir.IngestRuntime(seed_fetcher=lambda s: [{"t": T0, "from": "here"}], trades_fetcher=tape, tape_probe=reaches, seeding=True)
        child = rt._seeds_child = ir.SeedChild(VENDOR)
        rt._pool = ir.ThreadPoolExecutor(max_workers=2)
        try:
            t0 = time.monotonic()
            assert (await rt._ask_vendor("ZZA", None))[0] == [{"t": T0, "from": "here"}]
            assert time.monotonic() - t0 < 0.5 and child._life is not None and rt.counters["seeds_asked_again"] == 0
            await up(child)
            assert (await rt._ask_vendor("ZZA", None))[0][0]["t"] == T0 + 3 * MIN
        finally:
            child.end()
            await asyncio.sleep(0)
            rt._pool.shutdown()
    asyncio.run(go())


def test_s7_a_child_that_cannot_start_costs_nobody_anything(caplog):
    async def go():
        child = ir.SeedChild((lambda s: [], tape, reaches))                       # a lambda cannot be pickled: its start fails
        for _ in range(ir.SEED_CHILD_LOSSES):
            assert child.ready() is False
            await until(lambda: child._life is None, 60)
        assert child.given_up() and child.ready() is False and child._life is None and child._waiting == {}
    with caplog.at_level(logging.WARNING):
        asyncio.run(go())
    assert "for the rest of the day" in caplog.text


# ── S8: who goes to a child, and when it lives ──────────────────────────

@pytest.mark.parametrize("value,on", ((None, True), ("1", True), ("0", False), ("off", False)))
def test_s8_the_vendors_own_readers_and_the_switch(value, on, monkeypatch):
    if value is None:
        monkeypatch.delenv("INGEST_SEED_CHILD", raising=False)
    else:
        monkeypatch.setenv("INGEST_SEED_CHILD", value)
    rt = ir.IngestRuntime(seeding=False)
    assert (rt._seeds_child is not None) is on
    if on:
        assert rt._seeds_child.fns == (bbm._default_seed_fetcher, bbm._default_trades_fetcher, bbm._default_tape_probe)
        assert rt._seeds_child.workers == ir.SEED_WORKERS and pickle.loads(pickle.dumps(rt._seeds_child.fns)) == rt._seeds_child.fns
    for own in ({"seed_fetcher": minutes}, {"trades_fetcher": tape}, {"tape_probe": reaches}):
        assert ir.IngestRuntime(seeding=False, **own)._seeds_child is None


def test_s8_the_reader_starts_the_real_one_and_sigterm_ends_it(monkeypatch):
    """The child as production starts it: the vendor's own readers, imported by name in a new interpreter."""
    monkeypatch.delenv("MASSIVE_API_KEY", raising=False)
    monkeypatch.setattr(ir, "connect_decision", lambda: (True, ""))

    async def nothing(*a, **k):
        await asyncio.sleep(3600)
    monkeypatch.setattr(ir.bar_stream, "_run_websocket", nothing)

    async def go():
        rt = ir.IngestRuntime(seeding=True)
        assert rt._seeds_child._life is None
        assert rt.start_reader(grace_s=0) is True
        child = rt._seeds_child
        assert child._life is not None, "started with the reader, before the first ticker needs it"
        await up(child)
        with pytest.raises(ir.SeedAskFailed) as e:                                   # no key here: the vendor's client says so
            await child.ask("ZZA", None, T0)
        assert e.value.kind == "RuntimeError"
        proc = child._proc
        await rt.stop_reader()
        await asyncio.get_running_loop().run_in_executor(None, proc.join, 15)
        assert not proc.is_alive() and child._writer is None and child.counters["lost"] == 0
        await asyncio.sleep(0)
        assert child._life is None
    asyncio.run(go())


# ── S9: it never outlives its parent ─────────────────────────────

@pytest.mark.skipif(sys.platform != "linux", reason="signals and /proc, as in production")
@pytest.mark.parametrize("how", ("SIGKILL", "SIGTERM"))
def test_s9_it_ends_with_its_parent(how, tmp_path):
    code = ("import asyncio, sys, time\n"
            "from api.services import ingest_runtime as ir\n"
            "from tests import test_stream_seeds_child as t\n"
            "async def go():\n"
            "    c = ir.SeedChild(t.VENDOR)\n"
            "    await t.up(c)\n"
            "    asyncio.ensure_future(c.ask('ZZHANG', None, 0))\n"
            "    await asyncio.sleep(0.2)\n"
            "    print(c._proc.pid, flush=True)\n"
            "    await asyncio.sleep(600)\n"
            "if __name__ == '__main__':\n"
            "    asyncio.run(go())\n")
    f = tmp_path / "parent.py"
    f.write_text(code)
    p = subprocess.Popen([sys.executable, str(f)], cwd=str(REPO), stdout=subprocess.PIPE, text=True, env={**os.environ, "PYTHONPATH": str(REPO)})
    try:
        pid = int(p.stdout.readline())
        assert Path(f"/proc/{pid}").exists()
        p.send_signal(getattr(signal, how))
        p.wait(15)
        end = time.time() + 15
        while time.time() < end:
            try:
                if "State:\tZ" in Path(f"/proc/{pid}/status").read_text():
                    return
            except OSError:
                return
            time.sleep(0.05)
        os.kill(pid, signal.SIGKILL)
        pytest.fail("the child outlived its parent")
    finally:
        if p.poll() is None:
            p.kill()


# ── S10, S11 ─────────────────────────────────────────────────

def test_s10_as_many_at_a_time_as_threads_before():
    async def go(child):
        t0 = time.monotonic()
        got = await asyncio.gather(*(child.ask("ZZSLOW", None, T0 + i) for i in range(16)))
        assert [g[2] for g in got] == [T0 + i for i in range(16)], "an answer went to somebody else"
        return time.monotonic() - t0
    assert with_child(go, workers=16) < 0.4 * 16 / 3


def test_s10_one_log_line_for_a_minute_with_first_looks(monkeypatch, caplog):
    clock = [1_000_000.0]
    monkeypatch.setattr(ir.time, "time", lambda: clock[0])

    async def go(child):
        for _ in range(3):
            await child.ask("ZZA", None, T0)
        clock[0] += 60
        await child.ask("ZZA", None, T0)
        clock[0] += 1
        await child.ask("ZZA", None, T0)
    with caplog.at_level(logging.INFO):
        with_child(go)
    lines = [r.getMessage() for r in caplog.records if "seeds asked by the child" in r.getMessage()]
    assert len(lines) == 1 and ": 3 in the minute" in lines[0]


def test_s11_the_answer_is_dated_with_the_question():
    """The time says which minutes were over when the vendor was asked: a slow answer never passes a partial minute off as whole."""
    async def go(child):
        rig = Rig(seeding=True, fetcher=not_here, trades=not_here, probe=not_here)
        rig.rt._seeds_child = child
        rig.now[0] = asked_at = T0 + 4 * MIN + 1_234
        answer = asyncio.ensure_future(rig.rt._ask_vendor("ZZSLOW", None))
        await until(lambda: child._waiting, 5)
        rig.now[0] += 5 * MIN
        assert (await answer)[2] == asked_at and rig.rt.counters["seeds_asked_again"] == 0
    with_child(go)


def test_s11_a_charts_first_candle_through_the_child():
    async def go(child):
        rig = Rig(seeding=True, fetcher=not_here, trades=not_here, probe=not_here)
        rig.rt._seeds_child = child
        conn = FakeConn([hello(), desired(1, OWN, frozenset({("ZZA", "5")}))])
        t = await run_until(conn, rig.srv, lambda: ("ZZA", "5") in rig.rt._key_routes)
        m0, b0 = T0 + 4 * MIN, T0 + 4 * MIN + 21_000
        rig.trade("ZZA", b0, 12.5, 40)
        await until(lambda: rig.rt.counters["seeds_applied"] == 1, 10)
        await until(lambda: any(u.bar["t"] == T0 for u in bars_in(conn, ("ZZA", "5"))), 5)
        bar = [u.bar for u in bars_in(conn, ("ZZA", "5")) if u.bar["t"] == T0][-1]
        want = [r for r in minutes("ZZA") if T0 <= r["t"] < m0]
        trades = tape("ZZA", m0, b0 + 1)
        assert bar["o"] == want[0]["o"] and bar["c"] == trades[-1][1] and bar["v"] == sum(r["v"] for r in want) + 100 * len(trades)
        assert rig.rt.counters["seeds_asked_again"] == 0 and child.counters["answers"] == 1
        t.cancel()
    with_child(go)

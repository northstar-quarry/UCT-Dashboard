"""THE HOOK NEVER RUNS ON THE WRITER'S THREAD (2026-12-17; bars_fetch `_derive_enqueue`, part of BARS_DERIVE_FROM_BASE).
bars-api's dry window of ~07:16Z: 599 hook calls, 40.2 s, one 5,385.7 ms, planned inside `put_bars` on the thread of
whoever wrote (a chart's tail repair a member's request waits on, the deep pan's job, the live push). The hooks now
only queue the 15m buckets touched; one background thread plans them in chunks cut on whole ET days, with the same
planner, guards and compare-and-set writes. A real bars.db; prices synthetic."""
import threading
import time
from datetime import datetime, timedelta

import pytest

from api.services import bars_fetch, bars_sqlite as bs
from tests.test_bars_derive_from_base import ENV, TFS, X, assert_the_rule, bucket, late_print, sq  # noqa: F401
from tests.test_bars_night_fill import D1, ET, env, five, seed, stored  # noqa: F401 -- fixture


@pytest.fixture
def queued(sq, monkeypatch):
    """The derive fixture with the hook queued, as in production (the fixture pins it inline)."""
    monkeypatch.delenv("BARS_DERIVE_HOOK_INLINE", raising=False)
    monkeypatch.setenv("BARS_DERIVE_PLAN_RATE", "0")              # the rates' own rails: tests/test_bars_derive_on_safe.py
    monkeypatch.setenv("BARS_DERIVE_WRITE_RATE", "0")
    bars_fetch._derive_queue_reset()
    yield sq
    bars_fetch.derive_drain(10)
    bars_fetch._derive_queue_reset()


def held_plan(monkeypatch):
    """Every plan of the rule waits for `gate` (5 s at most) and records the thread it ran on."""
    gate, seen = threading.Event(), []
    real = bars_fetch._plan_from

    def plan(*a, **k):
        seen.append(threading.current_thread().name)
        gate.wait(5)
        return real(*a, **k)
    monkeypatch.setattr(bars_fetch, "_plan_from", plan)
    return gate, seen


@pytest.mark.parametrize("write", ["put_bars", "put_bars_many"])
@pytest.mark.parametrize("how", ["1", "dry"])
def test_a_write_returns_before_the_rule_plans_and_the_rule_still_lands(queued, monkeypatch, write, how):
    late_print()
    monkeypatch.setenv(ENV, how)
    was = {tf: stored(queued, "AZO", tf) for tf in TFS}
    gate, seen = held_plan(monkeypatch)
    t0 = time.monotonic()
    row = {**five(D1)[19], "v": 5555}
    if write == "put_bars":
        bs.put_bars("AZO", "5", [row])
    else:
        bs.put_bars_many("5", {"AZO": [row]})
    took = time.monotonic() - t0
    try:
        assert took < 2.0, f"the writer waited {took:.1f} s on the rule's plan"
    finally:
        gate.set()
    assert bars_fetch.derive_drain(10)
    assert seen and all(n.startswith("bars-derive-") for n in seen), seen
    if how == "1":
        assert_the_rule()
    else:
        assert {tf: stored(queued, "AZO", tf) for tf in TFS} == was
        assert bars_fetch.derive_tally()["planned"]["15"] >= 1


def test_the_inline_switch_plans_on_the_writer_s_thread(queued, monkeypatch):
    """BARS_DERIVE_HOOK_INLINE=1 (the kill switch): as before the queue, on the writer's thread."""
    late_print()
    monkeypatch.setenv(ENV, "1")
    monkeypatch.setenv("BARS_DERIVE_HOOK_INLINE", "1")
    gate, seen = held_plan(monkeypatch)
    gate.set()
    bs.put_bars("AZO", "5", [{**five(D1)[19], "v": 5555}])
    assert seen == [threading.current_thread().name]
    assert_the_rule()


def test_a_request_path_span_is_queued_not_planned(queued, monkeypatch):
    """`rederive_span(defer=True)` (`_delta_intraday`: a member's tail repair waits on it)
    plans nothing on its caller's thread; the queue lands the same rule."""
    late_print()
    monkeypatch.setenv(ENV, "1")
    gate, seen = held_plan(monkeypatch)
    lo, hi = bucket("60") - 3600, bucket("60") + 7200
    got = bars_fetch.rederive_span("AZO", lo, hi, how="on", defer=True)
    assert got == {"mode": "on", "deferred": len(range(lo // 900 * 900, hi, 900))}, got
    assert threading.current_thread().name not in seen
    gate.set()
    assert bars_fetch.derive_drain(10)
    assert_the_rule()


def _deep(days=40):
    """`days` extended sessions (04:00-20:00 ET) of 15m, 64 a day, from D1 backward."""
    out, d, n = [], datetime(*D1), 0
    while n < days:
        if d.weekday() < 5:
            t0 = int(d.replace(hour=4, tzinfo=ET).timestamp())
            for i in range(64):
                p = round(50 + (i % 7) * 0.1 + n * 0.01, 4)
                out.append({"t": t0 + i * 900, "o": p, "h": round(p + 0.3, 4), "l": round(p - 0.3, 4),
                            "c": round(p + 0.1, 4), "v": 20_000 + i})
            n += 1
        d -= timedelta(days=1)
    return sorted(out, key=lambda b: b["t"])


def test_a_deep_write_is_planned_in_day_cut_chunks_with_the_inline_result(queued, monkeypatch):
    """A whole history of 15m in one write (the 07:16Z ICU/15 1,234 days): the queue plans it at most
    DERIVE_HOOK_CHUNK buckets a plan, never splitting an ET day, and writes what the inline hook writes."""
    monkeypatch.setattr(bars_fetch, "DERIVE_HOOK_CHUNK", 200)
    rows = _deep(40)                                                  # 2,560 15m buckets
    for sym in ("INL", "QUE"):
        bs.put_bars(sym, "15", rows)
        h60 = bars_fetch._resample_derived("60", rows)
        kept = [b for i, b in enumerate(h60) if i % 5 or i in (0, len(h60) - 1)]   # holes inside its span
        bs.put_bars(sym, "60", kept)
    monkeypatch.setenv(ENV, "1")
    monkeypatch.setenv("BARS_DERIVE_HOOK_INLINE", "1")
    bs.put_bars("INL", "15", [{**b, "v": b["v"] + 1} for b in rows])
    monkeypatch.delenv("BARS_DERIVE_HOOK_INLINE")
    plans = []
    real = bars_fetch._rederive

    def rederive(sym, how, **kw):
        plans.append(sorted(kw["fifteen"]))
        return real(sym, how, **kw)
    monkeypatch.setattr(bars_fetch, "_rederive", rederive)
    bs.put_bars("QUE", "15", [{**b, "v": b["v"] + 1} for b in rows])
    assert bars_fetch.derive_drain(30)
    assert len(plans) >= len(rows) // 200 and all(len(p) <= 200 for p in plans), [len(p) for p in plans]
    days = [{datetime.fromtimestamp(k, ET).date() for k in p} for p in plans]
    assert all(not (a & b) for i, a in enumerate(days) for b in days[i + 1:]), "an ET day split between two plans"
    assert sorted(k for p in plans for k in p) == [b["t"] for b in rows]
    for tf in ("30", "60"):
        assert stored(queued, "QUE", tf) == stored(queued, "INL", tf), tf
    assert len(stored(queued, "QUE", "60")) > len(kept), "the holes were filled (not vacuous)"


def test_the_queue_is_bounded_and_counts_what_it_drops(queued, monkeypatch):
    monkeypatch.setenv(ENV, "dry")
    monkeypatch.setattr(bars_fetch, "DERIVE_QUEUE_MAX", 3)
    gate, _seen = held_plan(monkeypatch)
    try:
        def put(rows):                                                  # a changed volume: the write is real
            bs.put_bars("AZO", "5", [{**b, "v": b["v"] + 7} for b in rows])
        put(five(D1)[0:1])                                              # taken by the thread, held in its plan
        deadline = time.monotonic() + 5
        while bars_fetch.derive_queue_state()["pending"] and time.monotonic() < deadline:
            time.sleep(0.01)
        put(five(D1)[3:9])                                              # 2 buckets: queued
        put(five(D1)[9:15])                                             # 2 more: past the bound, dropped
        q = bars_fetch.derive_queue_state()
        assert q["pending"] == 2 and q["dropped"] == 2 and q["deferred"] == 3, q
    finally:
        gate.set()
    assert bars_fetch.derive_drain(10)
    assert bars_fetch.derive_tally()["queue"]["dropped"] == 2


def test_a_bucket_still_forming_when_its_plan_runs_plans_nothing(queued, monkeypatch):
    """The queue's own forming cut (a bucket queued and planned later is judged at its plan's `now`)."""
    monkeypatch.setenv(ENV, "1")
    seen = []
    monkeypatch.setattr(bars_fetch, "_rederive_many_now", lambda tf, kb, how, now=None: seen.append((kb, now)))
    with monkeypatch.context() as m:                                    # the clock, for this one call only
        m.setattr(bars_fetch._time, "time", lambda: X + 899)
        bars_fetch._derive_run({"AZO": {X, X - 900}})
    assert seen == [({"AZO": [X - 900]}, X + 899)], seen

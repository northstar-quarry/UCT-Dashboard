"""gc_watch: a full collection is timed, named in the log, and it runs on this module's clock, never on Python's."""
from __future__ import annotations

import gc
import importlib.util
from datetime import datetime

import pytest

from api.services import gc_watch as w


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.setattr(w, "_stats", {"passes": [0, 0, 0], "ms": [0.0] * 3, "max_ms": [0.0] * 3, "freezes": 0,
                                      "deep": 0, "cycles_freed": 0})
    monkeypatch.setattr(w, "_next_full", None)
    monkeypatch.setattr(w, "_next_deep", None)
    monkeypatch.setattr(w, "_looked", (0, 0.0))
    monkeypatch.setattr(w, "_counted", (0, float("-inf")))
    monkeypatch.setattr(w, "_rss_mb", lambda: 0.0)
    monkeypatch.setattr(w, "_LOG_MS", 200.0)
    monkeypatch.setattr(w, "_market_hours", lambda: False)
    w._slow.clear()
    did = []
    for name in ("collect", "freeze", "unfreeze"):
        monkeypatch.setattr(w.gc, name, lambda name=name: did.append(name))
    yield did
    w._slow.clear()


def passed(monkeypatch, gen: int, ms: float) -> None:
    clock = iter([10.0, 10.0 + ms / 1000.0])
    monkeypatch.setattr(w.time, "thread_time", lambda: next(clock))
    w._note("start", {"generation": gen})
    w._note("stop", {"generation": gen, "collected": 0, "uncollectable": 0})


def test_a_long_pass_is_named(clean, monkeypatch):
    passed(monkeypatch, 2, 1003)
    passed(monkeypatch, 1, 40)
    lines = w._tick(1000.0)
    assert len(lines) == 1 and "generation 2 held the process 1003 ms" in lines[0] and "MainThread" in lines[0]
    assert w._tick(1002.0) == []
    assert w.stats()["max_ms"][2] == pytest.approx(1003, abs=0.2) and w.stats()["passes"] == [0, 1, 1]


def test_the_full_pass_runs_on_its_own_clock_and_sets_the_survivors_aside(clean):
    ran = []
    for t in range(0, 401, 2):
        n = len(clean)
        w._tick(1000.0 + t)
        ran += [t] if len(clean) > n else []
    assert ran == [60, 180, 300]
    assert clean == ["collect", "freeze"] * 3                      # collected first: no dead cycle is set aside
    assert w.stats()["freezes"] == 3 and w.stats()["deep"] == 0


@pytest.fixture
def heap(monkeypatch):
    """What the process holds: objects set aside, and MB in use."""
    h = {"n": 1_200_000, "mb": 4000.0}
    monkeypatch.setattr(w.gc, "get_freeze_count", lambda: h["n"])
    monkeypatch.setattr(w, "_rss_mb", lambda: h["mb"])
    return h


def looks(clean, t0: int, t1: int) -> int:
    n = clean.count("unfreeze")
    for t in range(t0, t1, 2):
        w._tick(1000.0 + t)
    return clean.count("unfreeze") - n


def test_a_heap_that_barely_grew_is_left_alone(clean, heap):
    """2026-12-25: 1.20 to 1.34 million objects in an hour, and 1.2 to 1.9 s held to look through them, every hour."""
    assert looks(clean, 0, 200) == 0
    heap.update(n=1_340_000, mb=6300.0)
    assert looks(clean, 200, 30_000) == 0
    assert w.stats()["deep"] == 0 and w.stats()["freezes"] > 200          # the short passes went on


@pytest.mark.parametrize("grown", [{"n": 1_800_000}, {"mb": 7000.0}])
def test_a_heap_that_grew_is_looked_through_once_and_measured_from_there(clean, heap, grown):
    assert looks(clean, 0, 3700) == 0                                      # not before an hour is over
    heap.update(grown)
    assert looks(clean, 3700, 30_000) == 1                                 # and not again for the same growth
    heap.update({k: v * 2 for k, v in grown.items()})
    assert looks(clean, 30_000, 60_000) == 1


def test_what_fills_in_the_first_hour_is_the_measure_and_not_growth(clean, heap):
    """(review of #6915) Measured at 60 s, before the caches are full, an ordinary morning looked like 3 GB of dead cycles."""
    heap.update(n=100_000, mb=300.0)
    looks(clean, 0, 200)
    heap.update(mb=3900.0)
    assert looks(clean, 200, 3650) == 0
    heap.update(mb=6800.0)
    assert looks(clean, 3650, 30_000) == 0
    heap.update(mb=6900.0)
    assert looks(clean, 30_000, 40_000) == 1


def test_the_numbers_anyone_can_ask_for_walk_nothing(clean, heap, monkeypatch):
    """(review of #6915) Counting what is set aside walks all of it: 13 to 15% of a full pass, on a page open to everybody."""
    looks(clean, 0, 200)
    monkeypatch.setattr(w.gc, "get_freeze_count", lambda: pytest.fail("a walk through everything for a status page"))
    assert w.stats()["set_aside"] == 1_200_000 and w.stats()["in_use_mb"] == 4000


def test_whether_a_look_is_worth_it_is_counted_every_ten_minutes_at_most(clean, heap, monkeypatch):
    counted = []
    monkeypatch.setattr(w.gc, "get_freeze_count", lambda: counted.append(1) or heap["n"])
    looks(clean, 0, 3600)
    counted.clear()
    assert looks(clean, 3600, 3600 + 6 * 3600) == 0
    assert 30 <= len(counted) <= 36


def test_the_memory_is_the_process_s_own_not_the_database_mapped_into_it(monkeypatch):
    import builtins
    import io
    monkeypatch.undo()
    monkeypatch.setattr(builtins, "open", lambda *a, **k: io.StringIO("9000 600 200 1 0 1 0\n"))
    monkeypatch.setattr(w.os, "sysconf", lambda name: 4096, raising=False)
    assert w._rss_mb() == pytest.approx(400 * 4096 / 1e6)


def test_the_memory_reading_is_this_process_s_own(monkeypatch):
    import sys
    monkeypatch.undo()
    mb = w._rss_mb()
    assert (10 < mb < 100_000) if sys.platform.startswith("linux") else mb >= 0


def test_everything_is_looked_through_again_but_never_while_the_market_is_open(clean, monkeypatch):
    monkeypatch.setenv("GC_DEEP_EVERY_S", "300")
    monkeypatch.setenv("GC_DEEP_GROWTH", "0")
    is_open = [True]
    monkeypatch.setattr(w, "_market_hours", lambda: is_open[0])
    for t in range(0, 700, 2):
        w._tick(1000.0 + t)
    assert "unfreeze" not in clean
    is_open[0], n = False, len(clean)
    for t in range(700, 1000, 2):
        w._tick(1000.0 + t)
    assert clean[n:n + 3] == ["unfreeze", "collect", "freeze"] and clean.count("unfreeze") == 1
    assert w.stats()["deep"] == 1


def test_the_market_hours_are_new_yorks():
    real = importlib.util.spec_from_file_location("gcw", w.__file__)
    m = importlib.util.module_from_spec(real)
    real.loader.exec_module(m)
    at = lambda d, h, mi: m._market_hours(datetime(2026, 12, d, h, mi))      # noqa: E731
    assert [at(23, 9, 24), at(23, 9, 25), at(23, 16, 4), at(23, 16, 5), at(26, 12, 0)] == [False, True, True, False, False]


def test_a_process_that_carries_prices_looks_only_at_night(clean, monkeypatch):
    """stream-ingest and stream-edge: at 16:05 ET, where web's may run, theirs would stop every live price."""
    monkeypatch.setenv("GC_DEEP_EVERY_S", "300")
    monkeypatch.setenv("GC_DEEP_GROWTH", "0")
    over = [False]
    monkeypatch.setattr(w, "_deep_ok", lambda: over[0])
    assert looks(clean, 0, 2000) == 0 and clean.count("collect") >= 10     # (_market_hours says closed) the short ones went on
    over[0] = True
    assert looks(clean, 2000, 2200) == 1


def test_by_day_it_looks_only_when_memory_itself_has_grown(clean, heap, monkeypatch):
    """What dead cycles can pile up from 04:00 to 20:00 ET has a bound: GC_DEEP_RSS_MB, one stop, then measured from there."""
    monkeypatch.setattr(w, "_deep_ok", lambda: False)
    heap.update(n=100_000, mb=300.0)
    looks(clean, 0, 3700)
    heap.update(n=2_000_000, mb=1400.0)                                    # a day's own rows: twenty times the objects
    assert looks(clean, 3700, 60_000) == 0
    heap.update(mb=3299.0)
    assert looks(clean, 60_000, 70_000) == 0
    heap.update(mb=3300.0)
    assert looks(clean, 70_000, 100_000) == 1                              # (what it left is the new measure)
    heap.update(mb=6300.0)
    assert looks(clean, 100_000, 130_000) == 1


def test_the_website_does_not_look_during_the_market_however_much_memory(clean, heap, monkeypatch):
    monkeypatch.setattr(w, "_market_hours", lambda: True)
    looks(clean, 0, 200)
    heap.update(n=9_000_000, mb=20_000.0)
    assert looks(clean, 200, 60_000) == 0


def test_a_deep_pass_waits_for_an_hour_in_which_no_session_trades():
    """The overnight session is live from 21:00 ET on the night before a trading day: its charts are read like any other."""
    from zoneinfo import ZoneInfo
    et = ZoneInfo("America/New_York")
    at = lambda d, h, mi: w.session_over(datetime(2026, 12, d, h, mi, tzinfo=et).timestamp())      # noqa: E731
    wednesday = [at(23, 3, 59), at(23, 4, 0), at(23, 9, 0), at(23, 16, 5), at(23, 19, 59), at(23, 20, 0), at(23, 20, 59), at(23, 21, 0)]
    assert wednesday == [False, False, False, False, False, True, True, False]
    # a half day (its late session ends at 17:00) before a holiday; the holiday; a Saturday; the Sunday night before a Monday
    assert [at(24, 16, 59), at(24, 17, 0), at(24, 23, 0), at(25, 12, 0), at(26, 12, 0), at(27, 20, 59), at(27, 21, 0)] == [
        False, True, True, True, True, True, False]


def test_an_hour_nobody_can_tell_belongs_to_prices_and_the_short_passes_go_on(clean, heap, monkeypatch):
    def broken():
        raise ValueError("no calendar")
    monkeypatch.setattr(w, "_deep_ok", broken)
    looks(clean, 0, 3700)
    heap.update(n=9_000_000)
    n = clean.count("collect")
    assert looks(clean, 3700, 10_000) == 0 and clean.count("collect") - n > 50
    heap.update(mb=9000.0)
    assert looks(clean, 10_000, 20_000) == 1


def _start(monkeypatch, **k):
    """`start` in a process where nothing runs yet: (its word, the limits it gave Python, its callbacks, its threads)."""
    limits, callbacks, threads = [], [], []

    class Thread:
        def __init__(self, target, daemon, **_):
            self.what = (target, daemon)

        def start(self):
            threads.append(self.what)
    monkeypatch.setattr(w, "_started", False)
    monkeypatch.setattr(w, "_deep_ok", None)
    monkeypatch.setattr(w.gc, "callbacks", callbacks)
    monkeypatch.setattr(w.gc, "set_threshold", lambda *a: limits.append(a))
    monkeypatch.setattr(w.threading, "Thread", Thread)
    return w.start(**k), limits, callbacks, threads


def test_start_hands_over_when_a_deep_pass_may_run(monkeypatch):
    assert _start(monkeypatch, deep_ok=w.session_over)[0] is True and w._deep_ok is w.session_over
    assert w.start() is False and w._deep_ok is w.session_over             # once per process


@pytest.mark.parametrize("relief, limits", [(None, [w.THRESHOLDS]), ("0", [])])
def test_start_takes_the_full_passes_over_from_python(monkeypatch, relief, limits):
    """Without the limits Python goes on starting its own; with them and no thread nobody runs any. Switched off, all is Python's."""
    monkeypatch.delenv("GC_RELIEF", raising=False)
    if relief is not None:
        monkeypatch.setenv("GC_RELIEF", relief)
    assert _start(monkeypatch) == (True, limits, [w._note], [(w._loop, True)])


def test_the_switch_keeps_the_timing_and_drops_the_relief(clean, monkeypatch):
    monkeypatch.setenv("GC_RELIEF", "0")
    passed(monkeypatch, 2, 1003)
    lines = [x for t in range(0, 400, 2) for x in w._tick(1000.0 + t)]
    assert len(lines) == 1 and clean == [] and w.stats()["relief"] is False


_CHURN = """
import gc, sys
seen = []
gc.collect()
gc.freeze()
gc.callbacks.append(lambda phase, info: seen.append(info["generation"]) if phase == "stop" else None)
def churn(*thresholds):
    gc.set_threshold(*thresholds)
    seen.clear()
    held = []
    for i in range(600_000):
        held.append([i])
        if len(held) > 200_000:
            held = held[100_000:]
    return seen.count(2), seen.count(1), seen.count(0)
print(*churn(700, 10, 10), *churn(*map(int, sys.argv[1:4])))
"""


def test_python_starts_no_full_pass_of_its_own():
    """What the first version got wrong: set aside, the heap looks small, and Python walks it again and again.
    In a process of its own: what decides a full pass is the whole heap and every thread, other tests' included."""
    import subprocess
    import sys
    r = subprocess.run([sys.executable, "-c", _CHURN, *map(str, w.THRESHOLDS)], capture_output=True, text=True, timeout=120)
    assert r.returncode == 0, r.stderr
    by_itself, _, _, full, middle, young = map(int, r.stdout.split())
    assert by_itself >= 1 and full == 0
    assert young >= 1 and middle >= 1                              # the young ones still run


def test_the_callback_only_notes_numbers(monkeypatch):
    """It runs inside the collection, on a thread that may hold stdout's lock: no print, no thread, no lock there."""
    import inspect
    src = inspect.getsource(w._note)
    assert not any(x in src for x in ("print(", "logging", "_lock", "open(", "gc.freeze"))


def test_it_times_a_real_collection_and_real_objects_leave_the_walk(monkeypatch):
    monkeypatch.undo()
    w._slow.clear()
    before = w._stats["passes"][2]
    gc.callbacks.append(w._note)
    keep = [{"t": i, "v": [i]} for i in range(200_000)]
    try:
        gc.collect()
        assert w._stats["passes"][2] >= before + 1             # building the rows sets off some of its own
        n0 = gc.get_freeze_count()
        gc.freeze()
        assert gc.get_freeze_count() - n0 >= 400_000
        assert len(gc.get_objects(generation=2)) < 200_000         # the next full pass does not walk them
    finally:
        gc.unfreeze()
        gc.callbacks.remove(w._note)
        w._slow.clear()
    assert len(keep) == 200_000


def test_the_website_starts_it_and_the_status_shows_it():
    from pathlib import Path
    root = Path(__file__).resolve().parents[1]
    assert "gc_watch.start()" in (root / "api" / "main.py").read_text(encoding="utf-8")
    from api import event_loop_watchdog
    assert set(event_loop_watchdog.get_status()["gc"]) >= {"passes", "max_ms", "freezes", "relief"}


@pytest.mark.parametrize("which", ["ingest", "edge"])
def test_both_live_servers_start_it_and_look_through_everything_only_at_night(monkeypatch, which):
    """(2026-12-29) stream-ingest and stream-edge carry every live price: each of Python's own full passes stopped them all.
    Read by running their `main`, with the serving itself replaced."""
    from api.services import gil_tuning
    did = []
    monkeypatch.setattr(w, "start", lambda deep_ok=None: did.append("gc" if deep_ok is w.session_over else "a deep pass by day") or True)
    monkeypatch.setattr(gil_tuning, "apply", lambda *a: did.append("gil") or {"applied": True, "ms": 0.5, "was_ms": 5.0, "raw": None})
    if which == "ingest":
        from api import stream_ingest_main as m
        from api.services import trade_conditions
        monkeypatch.setattr(trade_conditions, "start_background_load", lambda: None)
        monkeypatch.setattr(m.asyncio, "run", lambda c: (c.close(), did.append("serves")))
        assert m.main([]) == 0
    else:
        uvicorn = pytest.importorskip("uvicorn")
        from api import stream_edge_main as m
        monkeypatch.setattr(m, "build_app", lambda: object())
        monkeypatch.setattr(uvicorn, "run", lambda *a, **k: did.append("serves"))
        m.main()
    assert sorted(did[:2]) == ["gc", "gil"] and did[2:] == ["serves"]


@pytest.mark.parametrize("role", ["leader", "solo", "follower"])
def test_every_process_of_the_chart_server_starts_it_before_its_own_work(monkeypatch, role):
    """(2026-12-30) bars-api's leader takes every push and every request a follower hands over: a full pass of Python's own
    stopped it for more than a second. Read by entering the service's own lifespan, with what it starts replaced."""
    import asyncio
    pytest.importorskip("uvicorn")
    from api import bars_api_main as m
    from api.services import bars_api_roles, bars_boot_warm, bars_cpu_pin, trade_conditions
    did = []
    monkeypatch.setattr(w, "_grow_mb", 0.0)
    monkeypatch.setattr(w, "start", lambda deep_ok=None: did.append("gc" if deep_ok is m._own_turn else "a deep pass by day") or True)
    monkeypatch.setattr(m, "_tune_interpreter", lambda: None)
    monkeypatch.setattr(trade_conditions, "start_background_load", lambda: None)
    monkeypatch.setattr(bars_cpu_pin, "claim_serving", lambda d=None: bars_cpu_pin.STATE)
    monkeypatch.setattr(bars_api_roles, "elect", lambda: role)
    monkeypatch.setattr(bars_api_roles, "start_follower_services", lambda promote: did.append("work"))
    monkeypatch.setattr(bars_api_roles, "start_leader_services", lambda: did.append("the leader's port"))
    monkeypatch.setattr(bars_boot_warm, "start", lambda *a, **k: None)
    monkeypatch.setattr(m, "_start_background_work", lambda: did.append("work"))

    async def enter():
        async with m._lifespan(None):
            pass
    asyncio.run(enter())
    assert did == (["gc", "work"] if role == "follower" else ["gc", "work", "the leader's port"])
    assert w._grow_mb == (1000 if role == "follower" else 3000)     # thirteen followers share the container with it


def test_the_fourteen_processes_look_one_after_the_other_and_only_at_night(monkeypatch):
    """(review of #6915) They start together: at 20:00 ET all of them would have stopped in the same seconds."""
    from zoneinfo import ZoneInfo
    from api import bars_api_main as m
    from api.services import bars_api_roles
    monkeypatch.setattr(bars_api_roles, "workers", lambda: 14)
    pid = [0]
    monkeypatch.setattr(m.os, "getpid", lambda: pid[0])

    def turns(hour, minutes):
        t0 = datetime(2026, 12, 30, hour, tzinfo=ZoneInfo("America/New_York")).timestamp()
        out = []
        for k in range(0, minutes * 60, 30):
            got = []
            for pid[0] in range(5, 19):
                got += [pid[0]] if m._own_turn(t0 + k) else []
            out.append(got)
        return out
    night = turns(20, 60)
    assert all(len(got) == 1 for got in night)
    assert all(sum(got == [p] for got in night) >= 8 for p in range(5, 19))        # two turns of two minutes each, or more
    assert not any(got for h in (3, 9, 12, 16, 19, 21) for got in turns(h, 59))
    monkeypatch.setattr(bars_api_roles, "workers", lambda: 1)
    assert m._own_turn(datetime(2026, 12, 30, 20, 30, tzinfo=ZoneInfo("America/New_York")).timestamp())


def test_a_follower_that_takes_over_may_hold_what_a_leader_holds(monkeypatch):
    from api import bars_api_main as m
    from api.services import bars_cpu_pin
    monkeypatch.setattr(w, "_started", True)
    monkeypatch.setattr(w, "_deep_ok", w.session_over)
    monkeypatch.setattr(w, "_grow_mb", 1000.0)
    monkeypatch.setattr(bars_cpu_pin, "settle_role", lambda role: None)
    monkeypatch.setattr(bars_cpu_pin, "to_background", lambda: None)
    monkeypatch.setattr(m, "_start_background_work", lambda: None)
    m._promoted_background_work()
    assert w._grow_mb == 3000 and w._deep_ok is w.session_over


def test_how_much_a_process_may_grow_before_a_look_is_its_services_to_say(monkeypatch):
    monkeypatch.delenv("GC_DEEP_RSS_MB", raising=False)
    monkeypatch.setattr(w, "_grow_mb", w._grow_mb)
    monkeypatch.setattr(w, "_looked", (0, 500.0))
    monkeypatch.setattr(w, "_rss_mb", lambda: 1600.0)
    assert w._memory_grew() is False                               # 1.1 GB more: as on web and the live-price servers
    w.let_grow(1000)
    assert w._memory_grew() is True
    monkeypatch.setenv("GC_DEEP_RSS_MB", "2000")                   # the setting is the last word
    assert w._memory_grew() is False


def test_the_chart_server_shows_its_numbers_and_serves_without_it(monkeypatch):
    from api import bars_api_main as m
    health = next(r.endpoint for r in m._build_app().routes if getattr(r, "path", None) == "/api/health")
    assert set(health()["gc"]) >= {"passes", "max_ms", "freezes", "relief"}

    def broken(deep_ok=None):
        raise RuntimeError("no")
    monkeypatch.setattr(w, "_grow_mb", w._grow_mb)
    monkeypatch.setattr(w, "start", broken)
    m._watch_collections("leader")                                         # said in the log; the server goes on


def test_its_thread_leaves_the_serving_cpu(monkeypatch):
    from api.services import bars_cpu_pin
    wrapped = []
    monkeypatch.setattr(bars_cpu_pin, "bg", lambda fn: wrapped.append(fn) or fn)
    _start(monkeypatch)
    assert wrapped == [w._loop]


def test_waiting_in_line_is_not_holding(monkeypatch):
    """A pass that spent 9.5 s by the clock and 90 ms of its own CPU held nobody up for 9.5 s: not a line, not a number."""
    w._slow.clear()
    before = w._stats["ms"][2]
    cpu, clock = iter([5.0, 5.09]), iter([100.0, 109.5])
    monkeypatch.setattr(w.time, "thread_time", lambda: next(cpu))
    monkeypatch.setattr(w.time, "perf_counter", lambda: next(clock))
    w._note("start", {"generation": 2})
    w._note("stop", {"generation": 2, "collected": 0, "uncollectable": 0})
    assert not w._slow and round(w._stats["ms"][2] - before) == 90
    cpu, clock = iter([5.0, 5.4]), iter([100.0, 101.5])
    w._note("start", {"generation": 2})
    w._note("stop", {"generation": 2, "collected": 0, "uncollectable": 0})
    monkeypatch.setattr(w, "relief_on", lambda: False)
    (line,) = w._tick(0.0)
    assert "held the process 400 ms (by the clock 1500)" in line

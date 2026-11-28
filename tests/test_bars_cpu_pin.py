"""bars-api pins its SERVING threads to one CPU of their own and keeps background threads OFF it
(api/services/bars_cpu_pin.py; review of #3120, H1: thread-level, never the whole process). Default off; CPU 0
skipped; first hardware thread of each core first; distinct CPUs per process by flock; never raises."""
import os
import threading

import pytest

from api import bars_api_main as bam
from api.services import bars_cpu_pin as pin

#: a fake 6-CPU box: (0,1), (2,3), (4,5) are hyperthread siblings of one core each
SIB = {0: [0, 1], 1: [0, 1], 2: [2, 3], 3: [2, 3], 4: [4, 5], 5: [4, 5]}


@pytest.fixture
def box(monkeypatch, tmp_path):
    held = set()
    calls = []          # (thread name, tid argument, cpus)

    class _Fh:
        def __init__(self, path):
            self.path = path

        def close(self):
            held.discard(self.path)

    def try_lock(path):
        if path in held:
            return None
        held.add(path)
        return _Fh(path)

    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setenv("BARS_API_PIN_CPUS_ENABLED", "1")
    monkeypatch.setattr(pin, "_try_lock", try_lock)
    monkeypatch.setattr(pin, "_siblings", lambda c: SIB[c])
    monkeypatch.setattr(pin, "_serving_workers", lambda: 2)
    monkeypatch.setattr(pin.os, "sched_getaffinity", lambda pid: set(SIB), raising=False)
    monkeypatch.setattr(pin.os, "sched_setaffinity",
                        lambda tid, cpus: calls.append((threading.current_thread().name, tid, set(cpus))),
                        raising=False)
    pin._reset_for_tests()
    yield {"held": held, "calls": calls, "dir": str(tmp_path)}
    pin._reset_for_tests()


def _new_process():
    pin.STATE.update({"cpu": None, "shared": False, "reason": None, "allowed": None, "background": None})
    pin._held.clear()


def test_default_off(monkeypatch, box):
    monkeypatch.delenv("BARS_API_PIN_CPUS_ENABLED")
    st = pin.claim_serving(box["dir"])
    assert st["cpu"] is None and box["calls"] == [] and "off" in st["reason"]
    monkeypatch.setenv("BARS_API_PIN_CPUS_ENABLED", "1")
    monkeypatch.delenv("BARS_API_ENABLED")
    assert pin.claim_serving(box["dir"])["cpu"] is None and box["calls"] == []


def test_only_the_calling_loop_thread_is_pinned(box):
    st = pin.claim_serving(box["dir"])
    me = threading.current_thread().name
    assert box["calls"] == [(me, 0, {st["cpu"]})], "this thread only (tid 0): no other thread is ever moved"


def test_claims_skip_cpu_0_and_take_each_core_first_thread_first(box):
    got = []
    for _ in range(5):
        _new_process()
        got.append(pin.claim_serving(box["dir"])["cpu"])
    assert got == [2, 4, 1, 3, 5] and 0 not in got


def test_a_background_thread_is_not_on_the_serving_cpu(box):
    st = pin.claim_serving(box["dir"])
    ran = []
    t = pin.background_thread(lambda: ran.append(threading.current_thread().name), "bg-test")
    t.start()
    t.join(5)
    assert ran == ["bg-test"]
    bg = [c for c in box["calls"] if c[0] == "bg-test"]
    assert bg and bg[0][1] == 0 and st["cpu"] not in bg[0][2], "a background thread must leave the serving CPU"
    assert bg[0][2] == {0, 1, 3, 5}, "allowed minus the 2 workers' serving CPUs (2, 4)"


def test_background_spawning_moves_the_spawner_off_and_back(box):
    st = pin.claim_serving(box["dir"])
    box["calls"].clear()
    with pin.background_spawning():
        pass
    cpus = [c[2] for c in box["calls"]]
    assert cpus[0] == set(st["background"]) and st["cpu"] not in cpus[0] and cpus[-1] == {st["cpu"]}


def test_solo_background_is_the_full_set(box, monkeypatch):
    monkeypatch.setattr(pin, "_serving_workers", lambda: 1)
    st = pin.claim_serving(box["dir"])
    assert set(st["background"]) == set(SIB)


def test_more_processes_than_cpus_share_by_pid(box, monkeypatch):
    for _ in range(5):
        _new_process()
        pin.claim_serving(box["dir"])
    _new_process()
    monkeypatch.setattr(pin.os, "getpid", lambda: 7)
    st = pin.claim_serving(box["dir"])
    assert st["shared"] is True and st["cpu"] == [2, 4, 1, 3, 5][7 % 5]


def test_a_failing_pin_serves_unpinned(box, monkeypatch):
    def boom(pid):
        raise OSError("no affinity here")
    monkeypatch.setattr(pin.os, "sched_getaffinity", boom, raising=False)
    st = pin.claim_serving(box["dir"])
    assert st["cpu"] is None and "pin failed" in st["reason"]
    pin.to_background()                                     # unarmed: a no-op, never raises


def test_the_lifespan_pins_the_loop_then_starts_background_work_off_it(monkeypatch):
    import asyncio
    import contextlib
    import types
    order = []

    class _Stop(Exception):
        pass

    @contextlib.contextmanager
    def spawning():
        order.append("bg-on")
        yield
        order.append("bg-off")

    def thread(*a, **k):
        order.append("thread")
        raise _Stop()
    monkeypatch.setattr(bam, "_tune_interpreter", lambda: order.append("tune"))
    monkeypatch.setattr(pin, "claim_serving", lambda d=None: order.append("claim") or pin.STATE)
    monkeypatch.setattr(pin, "background_spawning", spawning)
    monkeypatch.setattr(pin, "background_thread", lambda *a, **k: thread())
    monkeypatch.setattr(bam, "threading", types.SimpleNamespace(Thread=thread))

    async def enter():
        async with bam._lifespan(None):
            pass
    try:
        asyncio.run(enter())
    except _Stop:
        pass
    assert order[:4] == ["tune", "claim", "bg-on", "thread"], order


def test_health_reports_the_pin_and_the_cgroup():
    health = next(r.endpoint for r in bam._build_app().routes if getattr(r, "path", None) == "/api/health")
    assert {"cpu", "background", "allowed", "cgroup_cpuset", "cgroup_cpu_max"} <= set(health()["cpu"])


@pytest.mark.skipif(not hasattr(os, "sched_setaffinity"), reason="Linux affinity")
def test_real_threads_on_linux(monkeypatch, tmp_path):
    """On a real kernel: the claiming thread ends on its one CPU, a background thread on the rest."""
    allowed = sorted(os.sched_getaffinity(0))
    if len(allowed) < 3:
        pytest.skip("needs 3+ CPUs")
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.setenv("BARS_API_PIN_CPUS_ENABLED", "1")
    monkeypatch.setattr(pin, "_serving_workers", lambda: 2)
    pin._reset_for_tests()
    seen = {}

    def serving():
        st = pin.claim_serving(str(tmp_path))
        seen["loop"] = os.sched_getaffinity(0)
        t = pin.background_thread(lambda: seen.update(bg=os.sched_getaffinity(0)), "bg-real")
        t.start()
        t.join(5)
        seen["cpu"] = st["cpu"]
    t = threading.Thread(target=serving)            # never pin the pytest thread itself
    t.start()
    t.join(10)
    pin._reset_for_tests()
    assert seen["loop"] == {seen["cpu"]} and seen["cpu"] not in seen["bg"]
    assert os.sched_getaffinity(0) == set(allowed), "the test's own thread was never moved"


@pytest.mark.skipif(not hasattr(os, "sched_setaffinity"), reason="Linux affinity")
def test_the_real_flock_refuses_a_second_holder(tmp_path):
    p = str(tmp_path / ".bars-cpu-1.lock")
    a = pin._try_lock(p)
    try:
        assert a is not None and pin._try_lock(p) is None
    finally:
        a.close()
    b = pin._try_lock(p)
    assert b is not None
    b.close()

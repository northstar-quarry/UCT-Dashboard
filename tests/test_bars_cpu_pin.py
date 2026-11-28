"""bars-api pins each serving process to one CPU of its own (api/services/bars_cpu_pin.py): distinct CPUs per process
(an flock per CPU, freed when a process dies), first hardware thread of every core first, every thread moved, more
processes than CPUs share by pid, off with BARS_API_PIN_CPUS=0, never outside the bars-api service, never raises."""
import os

import pytest

from api import bars_api_main as bam
from api.services import bars_cpu_pin as pin


@pytest.fixture
def box(monkeypatch, tmp_path):
    """A fake 4-CPU box (cpus 0/1 and 2/3 are hyperthread siblings of one core each), fake locks, recorded calls."""
    held = set()
    calls = []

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

    sib = {0: [0, 1], 1: [0, 1], 2: [2, 3], 3: [2, 3]}
    monkeypatch.setenv("BARS_API_ENABLED", "1")
    monkeypatch.delenv("BARS_API_PIN_CPUS", raising=False)
    monkeypatch.setattr(pin, "_try_lock", try_lock)
    monkeypatch.setattr(pin, "_siblings", lambda c: sib[c])
    monkeypatch.setattr(pin.os, "sched_getaffinity", lambda pid: {0, 1, 2, 3}, raising=False)
    monkeypatch.setattr(pin.os, "sched_setaffinity", lambda tid, cpus: calls.append((tid, set(cpus))), raising=False)
    real_listdir = os.listdir
    monkeypatch.setattr(pin.os, "listdir", lambda p: ["101", "102", "103"] if p == "/proc/self/task" else real_listdir(p))
    pin._reset_for_tests()
    yield {"held": held, "calls": calls, "dir": str(tmp_path)}
    pin._reset_for_tests()


def _new_process():
    """What a fresh worker process sees: no claim of its own yet (the others' locks stay held)."""
    pin.STATE.update({"cpu": None, "shared": False, "reason": None, "allowed": None})
    pin._held.clear()


def test_each_process_gets_its_own_cpu_physical_cores_first(box):
    got = []
    for _ in range(4):
        _new_process()
        got.append(pin.pin_this_process(box["dir"])["cpu"])
    assert got == [0, 2, 1, 3], "the first thread of each core (0, 2), then their siblings (1, 3)"
    assert len(set(got)) == 4 and not pin.STATE["shared"]


def test_every_thread_of_the_process_is_moved(box):
    pin.pin_this_process(box["dir"])
    assert box["calls"] == [(101, {0}), (102, {0}), (103, {0})]


def test_more_processes_than_cpus_share_by_pid_and_say_so(box, monkeypatch):
    for _ in range(4):
        _new_process()
        pin.pin_this_process(box["dir"])
    _new_process()
    monkeypatch.setattr(pin.os, "getpid", lambda: 7)
    st = pin.pin_this_process(box["dir"])
    assert st["shared"] is True and st["cpu"] == [0, 1, 2, 3][7 % 4]


def test_a_dead_process_frees_its_cpu_for_its_replacement(box):
    pin.pin_this_process(box["dir"])                       # this "process" holds cpu 0
    _new_process()
    pin.pin_this_process(box["dir"])                       # the next one takes cpu 1
    for path in list(box["held"]):                         # the first dies: the kernel drops its flock
        if path.endswith(".bars-cpu-0.lock"):
            box["held"].discard(path)
    _new_process()
    assert pin.pin_this_process(box["dir"])["cpu"] == 0


def test_off_switch_and_outside_the_service_never_pin(box, monkeypatch):
    monkeypatch.setenv("BARS_API_PIN_CPUS", "0")
    assert pin.pin_this_process(box["dir"])["cpu"] is None and box["calls"] == []
    pin._reset_for_tests()
    monkeypatch.delenv("BARS_API_PIN_CPUS")
    monkeypatch.delenv("BARS_API_ENABLED")
    assert pin.pin_this_process(box["dir"])["cpu"] is None and box["calls"] == []


def test_a_failing_pin_serves_unpinned(box, monkeypatch):
    def boom(pid):
        raise OSError("no affinity here")
    monkeypatch.setattr(pin.os, "sched_getaffinity", boom, raising=False)
    st = pin.pin_this_process(box["dir"])
    assert st["cpu"] is None and "pin failed" in st["reason"]


def test_the_serving_lifespan_pins_before_it_starts_any_thread(monkeypatch):
    import asyncio
    import types
    order = []

    class _Stop(Exception):
        pass

    def thread(*a, **k):
        order.append("thread")
        raise _Stop()
    monkeypatch.setattr(bam, "_tune_interpreter", lambda: order.append("tune"))
    monkeypatch.setattr(pin, "pin_this_process", lambda d=None: order.append("pin") or pin.STATE)
    monkeypatch.setattr(bam, "threading", types.SimpleNamespace(Thread=thread))

    async def enter():
        async with bam._lifespan(None):
            pass
    try:
        asyncio.run(enter())
    except _Stop:
        pass
    assert order[:3] == ["tune", "pin", "thread"]


def test_health_reports_the_pin():
    health = next(r.endpoint for r in bam._build_app().routes if getattr(r, "path", None) == "/api/health")
    assert set(health()["cpu"]) == {"cpu", "shared", "allowed", "reason"}


@pytest.mark.skipif(not hasattr(os, "sched_setaffinity"), reason="Linux affinity")
def test_the_real_flock_refuses_a_second_holder(tmp_path):
    p = str(tmp_path / ".bars-cpu-0.lock")
    a = pin._try_lock(p)
    try:
        assert a is not None and pin._try_lock(p) is None
    finally:
        a.close()
    b = pin._try_lock(p)
    assert b is not None
    b.close()

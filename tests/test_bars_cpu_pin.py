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
    assert bg[0][2] == {0, 1}, "allowed minus the 2 workers' serving CPUs (2, 4) AND their siblings (3, 5)"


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
    monkeypatch.setattr(bam, "_watch_collections", lambda role: None)
    monkeypatch.setattr(pin, "claim_serving", lambda d=None: order.append("claim") or pin.STATE)
    monkeypatch.setattr(pin, "settle_role", lambda role: order.append("role:" + role) or pin.STATE)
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
    assert order[:5] == ["tune", "claim", "role:solo", "bg-on", "thread"], order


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


def test_a_follower_pins_every_thread_to_its_cpu(box, monkeypatch):
    """Run 7: the thread-level split was 2-6x worse with 8-14 workers; a follower goes process-level."""
    real_listdir = os.listdir
    monkeypatch.setattr(pin.os, "listdir", lambda p: ["11", "12"] if p == "/proc/self/task" else real_listdir(p))
    st = pin.claim_serving(box["dir"])
    box["calls"].clear()
    pin.settle_role("follower")
    assert st["mode"] == "process" and st["background"] == [st["cpu"]]
    assert sorted(c[1] for c in box["calls"]) == [11, 12] and all(c[2] == {st["cpu"]} for c in box["calls"])
    box["calls"].clear()
    pin.to_background()                                     # a later background spawn stays on the serving CPU
    assert box["calls"][0][2] == {st["cpu"]}


def test_the_leader_and_solo_stay_thread_level(box):
    st = pin.claim_serving(box["dir"])
    box["calls"].clear()
    pin.settle_role("leader")
    assert st["mode"] == "thread" and set(st["background"]) == {0, 1} and box["calls"] == []


def test_a_promoted_follower_turns_thread_level(box):
    st = pin.claim_serving(box["dir"])
    pin.settle_role("follower")
    pin.settle_role("leader")
    assert st["mode"] == "thread" and st["cpu"] not in st["background"]


def test_the_mode_can_be_forced_for_a_bench_ab(box, monkeypatch):
    monkeypatch.setattr(pin, "PIN_MODE", "thread")
    st = pin.claim_serving(box["dir"])
    pin.settle_role("follower")
    assert st["mode"] == "thread"
    monkeypatch.setattr(pin, "PIN_MODE", "process")
    pin.settle_role("leader")
    assert st["mode"] == "process" and st["background"] == [st["cpu"]]


def test_unarmed_settle_role_does_nothing(box, monkeypatch):
    monkeypatch.delenv("BARS_API_PIN_CPUS_ENABLED")
    pin.claim_serving(box["dir"])
    pin.settle_role("follower")
    assert box["calls"] == [] and pin.STATE["mode"] is None


def test_too_few_cpus_off_the_serving_cores_falls_back_to_excluding_only_serving(box, monkeypatch):
    monkeypatch.setattr(pin, "_serving_workers", lambda: 3)          # serving 2, 4, 1: every core holds one
    assert pin.background_set(set(SIB)) == {0, 3, 5}


def test_a_promotion_turns_the_pin_thread_level_before_the_leaders_work(monkeypatch):
    order = []
    monkeypatch.setattr(pin, "settle_role", lambda role: order.append("role:" + role))
    monkeypatch.setattr(pin, "to_background", lambda: order.append("bg"))
    monkeypatch.setattr(bam, "_start_background_work", lambda: order.append("work"))
    monkeypatch.setattr(bam, "_watch_collections", lambda role: order.append("collections:" + role))
    bam._promoted_background_work()
    assert order == ["role:leader", "bg", "collections:leader", "work"]


def test_promotion_remasks_every_non_serving_thread(box, monkeypatch):
    """Pools started while a follower (process-level: the serving CPU's mask) must leave the serving CPU when the
    process becomes the leader; the loop thread and the anyio request workers stay."""
    real_listdir = os.listdir
    monkeypatch.setattr(pin.os, "listdir", lambda p: ["11", "12", "13"] if p == "/proc/self/task" else real_listdir(p))
    monkeypatch.setattr(pin, "_serving_tids", lambda: {11})
    st = pin.claim_serving(box["dir"])
    pin.settle_role("follower")
    box["calls"].clear()
    pin.settle_role("leader")
    moved = {c[1]: c[2] for c in box["calls"]}
    assert set(moved) == {12, 13} and all(v == set(st["background"]) for v in moved.values())
    assert st["cpu"] not in st["background"]
    box["calls"].clear()
    pin.settle_role("leader")                                # already thread-level: nothing moves again
    assert box["calls"] == []


def test_the_serving_threads_are_the_loop_and_anyio_workers():
    import threading as th
    ev = th.Event()
    t = th.Thread(target=ev.wait, name="AnyIO worker thread", daemon=True)
    other = th.Thread(target=ev.wait, name="barsan-warm_0", daemon=True)
    t.start()
    other.start()
    try:
        tids = pin._serving_tids()
        assert th.main_thread().native_id in tids and t.native_id in tids and other.native_id not in tids
    finally:
        ev.set()


def test_the_promote_watch_settles_the_pin_before_anything_else_of_the_leader():
    import ast
    import inspect
    from api.services import bars_api_roles
    src = inspect.getsource(bars_api_roles.start_follower_services)
    body = ast.dump(ast.parse(src.strip() and __import__("textwrap").dedent(src)))
    i_role = body.index("value=Constant(value='leader')")
    i_settle = body.index("attr='settle_role'")
    i_view = body.index("attr='install_view'", i_role)
    assert i_role < i_settle < i_view, "settle_role('leader') right after _role = 'leader', before the leader's steps"


def test_the_leader_port_puts_itself_on_the_serving_cpu(box, monkeypatch):
    """After a promotion start_leader_services runs from the promote watch, already on the background set: the hand-off
    port (it serves) must still run on the serving CPU, and its per-request threads inherit it."""
    st = pin.claim_serving(box["dir"])
    pin.settle_role("leader")
    box["calls"].clear()
    ran = []
    t = threading.Thread(target=pin.serving(lambda: ran.append(threading.current_thread().name)), name="port")
    t.start()
    t.join(5)
    assert ran == ["port"] and [c for c in box["calls"] if c[0] == "port"] == [("port", 0, {st["cpu"]})]
    f = lambda: None  # noqa: E731
    pin._reset_for_tests()
    assert pin.serving(f) is f, "unarmed: the callable itself"


def test_start_leader_services_wraps_the_port_as_serving():
    import ast
    import inspect
    import textwrap
    from api.services import bars_api_roles
    tree = ast.parse(textwrap.dedent(inspect.getsource(bars_api_roles.start_leader_services)))
    port = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "Thread"
            and any(k.arg == "name" and getattr(k.value, "value", "") == "bars-api-leader-port" for k in n.keywords)]
    assert port, "the leader port thread"
    tgt = next(k.value for k in port[0].keywords if k.arg == "target")
    assert isinstance(tgt, ast.Call) and getattr(tgt.func, "attr", "") == "serving"


def test_asyncio_executor_threads_count_as_serving():
    import asyncio
    import threading as th

    async def go():
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(None, lambda: (th.current_thread().name, th.current_thread().native_id))
    name, tid = asyncio.run(go())
    assert name.startswith("asyncio_")
    assert name.startswith(pin.SERVING_THREAD_PREFIXES)

"""(owner 2026-12-10, "load instantly") Positioning answers from its last build while it rebuilds."""
import threading
import time

from api.services import positioning_service as svc


def test_an_expired_answer_is_returned_at_once_and_rebuilt_behind_it():
    svc.clear_cache()
    calls = []
    gate = threading.Event()

    def build():
        calls.append(1)
        if len(calls) > 1:
            gate.wait(5)                       # the rebuild is slow
        return len(calls)

    assert svc._cached("k", build, ttl=0.01) == 1
    time.sleep(0.02)
    t0 = time.monotonic()
    assert svc._cached("k", build, ttl=0.01) == 1          # stale, at once, while the rebuild runs
    assert svc._cached("k", build, ttl=0.01) == 1          # one rebuild at a time
    assert time.monotonic() - t0 < 0.5
    gate.set()
    for _ in range(100):
        with svc._cache_lock:
            if svc._cache["k"][1] == 2:
                break
        time.sleep(0.01)
    assert svc._cached("k", build, ttl=60) == 2 and len(calls) == 2
    svc.clear_cache()


def test_a_failed_rebuild_keeps_the_last_answer():
    svc.clear_cache()
    state = {"n": 0}

    def build():
        state["n"] += 1
        if state["n"] > 1:
            raise RuntimeError("store down")
        return "good"

    assert svc._cached("k2", build, ttl=0.01) == "good"
    time.sleep(0.02)
    assert svc._cached("k2", build, ttl=0.01) == "good"
    time.sleep(0.1)
    assert svc._cached("k2", build, ttl=0.01) == "good"
    svc.clear_cache()

"""Observation-only instrumentation of the 2026-11-30 open stall (the leader completed no live push for ~60 s and
nothing logged who held it): the store write lock names its holder and logs long holds and long waits, a slow push
logs its duration and write-lock wait, and every forwarder flush failure is logged by time, not every 20th.
No behaviour change: these rails pin the log lines and that the lock still locks."""
import logging
import threading
import time

import pytest

from api.services import bars_api_roles as roles
from api.services import bars_live_ingest as bli
from api.services import bars_live_store as bls
from api.services import bars_sqlite


def _hold(lock, seconds, started, done):
    with lock:
        started.set()
        time.sleep(seconds)
    done.set()


def test_the_store_write_lock_is_watched_at_500ms_by_default():
    assert bars_sqlite._WRITE_LOCK._watch_s == pytest.approx(0.5)


def test_a_long_hold_logs_held_by_the_callers_own_frame(caplog):
    lock = roles.LeaderOnlyLock("store write", watch_ms=20)
    caplog.set_level(logging.WARNING)
    with lock:
        assert lock.holder()[0].startswith("test_bars_write_lock_observability.test_a_long_hold_logs_held_by")
        time.sleep(0.05)
    assert lock.holder() is None
    lines = [r.getMessage() for r in caplog.records if "[bars-write-lock] held" in r.getMessage()]
    assert len(lines) == 1
    assert "by test_bars_write_lock_observability.test_a_long_hold_logs_held_by" in lines[0]


def test_a_short_hold_and_an_uncontended_acquire_log_nothing(caplog):
    lock = roles.LeaderOnlyLock("store write", watch_ms=200)
    caplog.set_level(logging.WARNING)
    with lock:
        pass
    assert not [r for r in caplog.records if "[bars-write-lock]" in r.getMessage()]


def test_a_long_wait_names_the_waiter_and_the_holder_and_counts_in_this_threads_wait(caplog):
    lock = roles.LeaderOnlyLock("store write", watch_ms=20)
    caplog.set_level(logging.WARNING)
    started, done = threading.Event(), threading.Event()
    t = threading.Thread(target=_hold, args=(lock, 0.15, started, done))
    t.start()
    started.wait(2)
    w0 = lock.thread_wait_s()
    with lock:
        pass
    t.join(2)
    assert lock.thread_wait_s() - w0 >= 0.05
    waits = [r.getMessage() for r in caplog.records if "[bars-write-lock] waited" in r.getMessage()]
    assert len(waits) == 1
    assert "for test_bars_write_lock_observability.test_a_long_wait" in waits[0]
    assert "(held by test_bars_write_lock_observability._hold:" in waits[0]


def test_the_lock_still_excludes_and_a_nonblocking_miss_is_reported_not_recorded(caplog):
    lock = roles.LeaderOnlyLock("store write", watch_ms=1)
    started, done = threading.Event(), threading.Event()
    t = threading.Thread(target=_hold, args=(lock, 0.1, started, done))
    t.start()
    started.wait(2)
    assert lock.acquire(blocking=False) is False
    assert lock.holder()[0].startswith("test_bars_write_lock_observability._hold:")   # the miss did not take it
    t.join(2)
    assert lock.acquire(timeout=1) is True
    lock.release()
    assert not lock.locked()


def test_an_unwatched_lock_records_nothing():
    lock = roles.LeaderOnlyLock("other")
    with lock:
        assert lock.holder() is None
    assert lock.thread_wait_s() == 0.0


def test_a_slow_push_logs_its_duration_and_the_write_lock_wait_inside_it(monkeypatch, caplog):
    monkeypatch.setattr(bls, "INGEST_SLOW_S", 0.02)
    lock = bars_sqlite._WRITE_LOCK
    monkeypatch.setattr(lock, "_watch_s", 0.001)

    def slow(payload):
        started, done = threading.Event(), threading.Event()
        t = threading.Thread(target=_hold, args=(lock, 0.06, started, done))
        t.start()
        started.wait(2)
        with lock:                       # this thread waits ~60 ms for the store write lock
            pass
        t.join(2)
        return {"accepted": 7}

    monkeypatch.setattr(bls, "_ingest", slow)
    caplog.set_level(logging.WARNING)
    out = bls.ingest({"rows": [[1]] * 3, "m1": [[1]] * 2, "seq": 9})
    assert out == {"accepted": 7}
    lines = [r.getMessage() for r in caplog.records if "[bars-live] slow push" in r.getMessage()]
    assert len(lines) == 1
    assert "rows=3 m1=2 minutes=0 seq=9" in lines[0]
    wait_ms = int(lines[0].split("write-lock wait ")[1].split("ms")[0])
    assert wait_ms >= 30


def test_a_fast_push_logs_nothing_and_a_failing_push_still_raises(monkeypatch, caplog):
    monkeypatch.setattr(bls, "INGEST_SLOW_S", 0.0)
    caplog.set_level(logging.WARNING)

    def boom(payload):
        raise RuntimeError("x")

    monkeypatch.setattr(bls, "_ingest", boom)
    with pytest.raises(RuntimeError):
        bls.ingest({})
    assert [r for r in caplog.records if "[bars-live] slow push" in r.getMessage()]   # logged on the way out
    caplog.clear()
    monkeypatch.setattr(bls, "INGEST_SLOW_S", 5.0)
    monkeypatch.setattr(bls, "_ingest", lambda p: {"ok": 1})
    assert bls.ingest({}) == {"ok": 1}
    assert not [r for r in caplog.records if "[bars-live] slow push" in r.getMessage()]


@pytest.fixture
def fail_run(monkeypatch):
    monkeypatch.setattr(bli, "FLUSH_FAIL_LOG_S", 10.0)
    monkeypatch.setattr(bli, "_fail_run", {"n": 0, "since": None, "logged_at": None, "unlogged": 0})
    return bli


def test_every_flush_failure_is_logged_by_time_with_its_elapsed_and_count(fail_run, caplog):
    caplog.set_level(logging.WARNING)
    p = {"rows": [[1]] * 4, "m1": [[1]] * 5}
    fail_run._note_flush_failure(TimeoutError("t1"), 10.0, p, now=100.0)     # the first one is always logged
    fail_run._note_flush_failure(TimeoutError("t2"), 10.0, p, now=105.0)     # inside the window: counted, not logged
    fail_run._note_flush_failure(TimeoutError("t3"), 10.0, p, now=111.0)     # window passed: logged, counting 2
    lines = [r.getMessage() for r in caplog.records if "flush failed" in r.getMessage()]
    assert len(lines) == 2
    assert lines[0].startswith("[bars-live-ingest] flush failed after 10.0s (1 failure(s) since the last line, 1 in")
    assert "(2 failure(s) since the last line, 3 in this run over 11s; rows=4 m1=5 minutes=0): t3" in lines[1]


def test_the_first_success_after_failures_logs_the_run_once(fail_run, caplog):
    caplog.set_level(logging.WARNING)
    fail_run._note_flush_ok(0.01, {}, now=1.0)                  # no failures: nothing
    fail_run._note_flush_failure(TimeoutError("t"), 10.0, {}, now=100.0)
    fail_run._note_flush_failure(TimeoutError("t"), 10.0, {}, now=113.0)
    fail_run._note_flush_ok(4.2, {"rows": [[1]] * 56}, now=164.0)
    fail_run._note_flush_ok(0.01, {}, now=167.0)                # the run is over: nothing
    lines = [r.getMessage() for r in caplog.records if "flush recovered" in r.getMessage()]
    assert lines == ["[bars-live-ingest] flush recovered after 2 failure(s) over 64s; this push took 4.2s "
                     "(rows=56 m1=0 minutes=0)"]


class _LockStateAtEmit(logging.Handler):
    """Records, for every `[bars-write-lock]` line, whether the lock was PHYSICALLY held when the line was written."""

    def __init__(self, lock):
        super().__init__(level=logging.WARNING)
        self.target, self.seen = lock, []      # NOT `self.lock`: that is logging.Handler's own I/O lock

    def emit(self, record):
        msg = record.getMessage()
        if "[bars-write-lock]" in msg:
            self.seen.append((msg.split()[1], self.target.locked()))


def _with_handler(lock, body):
    h = _LockStateAtEmit(lock)
    roles._log.addHandler(h)
    try:
        body()
    finally:
        roles._log.removeHandler(h)
    return h.seen


def test_the_held_line_is_written_after_the_lock_is_released():
    """Review of #3453 (L1): a blocking log emit inside the lock would stall every writer exactly when it is slow.
    One thread, no contention: the lock reads held at emit time only if the line was written inside it."""
    lock = roles.LeaderOnlyLock("store write", watch_ms=20)

    def body():
        with lock:
            time.sleep(0.05)

    assert _with_handler(lock, body) == [("held", False)]


def test_the_waited_line_is_written_after_the_waiter_releases():
    lock = roles.LeaderOnlyLock("store write", watch_ms=20)

    def body():
        started, done = threading.Event(), threading.Event()
        t = threading.Thread(target=_hold, args=(lock, 0.15, started, done))
        t.start()
        started.wait(2)
        with lock:                       # waits ~150 ms; nobody else wants the lock after this
            pass
        t.join(2)

    seen = _with_handler(lock, body)
    assert ("waited", False) in seen and ("waited", True) not in seen


def test_a_timed_out_acquire_logs_gave_up_and_holds_nothing(caplog):
    lock = roles.LeaderOnlyLock("store write", watch_ms=10)
    caplog.set_level(logging.WARNING)
    started, done = threading.Event(), threading.Event()
    t = threading.Thread(target=_hold, args=(lock, 0.2, started, done))
    t.start()
    started.wait(2)
    assert lock.acquire(timeout=0.05) is False
    t.join(2)
    gave_up = [r.getMessage() for r in caplog.records if "gave up" in r.getMessage()]
    assert len(gave_up) == 1 and "(held by test_bars_write_lock_observability._hold:" in gave_up[0]
    assert getattr(lock._tl, "pending_wait", None) is None


def test_lock_lines_are_rate_limited_per_kind_with_a_suppressed_count(monkeypatch, caplog):
    clock = [1000.0]
    monkeypatch.setattr(roles, "_lock_log_clock", lambda: clock[0])
    lock = roles.LeaderOnlyLock("store write", watch_ms=1)
    caplog.set_level(logging.WARNING)
    for _ in range(3):                      # three long holds inside one second: one line
        with lock:
            time.sleep(0.005)
        clock[0] += 0.2
    clock[0] += 1.0
    with lock:                              # the next second: one line counting the two it stood for
        time.sleep(0.005)
    held = [r.getMessage() for r in caplog.records if "[bars-write-lock] held" in r.getMessage()]
    assert len(held) == 2
    assert "(+" not in held[0]
    assert held[1].endswith("(+2 suppressed)")


def test_a_failing_caller_tag_never_breaks_an_acquisition(monkeypatch):
    def boom(*a):
        raise RuntimeError("frames")

    monkeypatch.setattr(roles.sys, "_getframe", boom)
    lock = roles.LeaderOnlyLock("store write", watch_ms=1)
    with lock:
        assert lock.holder()[0] == "?"
    assert not lock.locked()

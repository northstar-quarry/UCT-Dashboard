"""Tests for the TEMPORARY natural-load contention-attribution diagnostic
(api/services/screener/contention_trace_temp.py). Mirrors the same
fail-safe/order-independence discipline used for the earlier (now
reverted) scan_trace_temp diagnostic this session."""
import threading
import time

import pytest

from api.services.screener import contention_trace_temp as ct


def test_stage_is_a_noop_when_reset_stages_was_never_called():
    ct.pop_stages()  # force a known-clean state, order-independent of other tests
    with ct.stage("whatever"):
        time.sleep(0.001)
    assert ct.pop_stages() == {}


def test_reset_then_stage_records_elapsed_ms():
    ct.reset_stages()
    with ct.stage("a"):
        time.sleep(0.001)
    with ct.stage("b"):
        time.sleep(0.001)
    stages = ct.pop_stages()
    assert set(stages.keys()) == {"a", "b"}
    assert stages["a"] > 0
    assert stages["b"] > 0


def test_pop_stages_clears_state_for_next_call():
    ct.reset_stages()
    with ct.stage("x"):
        pass
    first = ct.pop_stages()
    assert "x" in first
    assert ct.pop_stages() == {}


def test_record_never_raises_on_slow_request():
    ct.reset_stages()
    ct.record(500.0, {"run_scan_total": 480.0, "sql_execute_fetch": 400.0})


def test_record_below_threshold_and_not_a_fast_sample_logs_nothing(capsys):
    ct._last_fast_log_at = time.time()  # suppress the fast-sample path
    ct.record(50.0, {})
    out = capsys.readouterr().out
    assert out == ""


def test_record_never_includes_request_body_or_secret_looking_fields(capsys):
    ct.reset_stages()
    ct.record(999.0, {"run_scan_total": 900.0})
    out = capsys.readouterr().out
    for banned in ("password", "token", "secret", "authorization", "api_key"):
        assert banned not in out.lower()


def test_instrument_scheduler_tracks_active_job_across_execution():
    class FakeScheduler:
        def add_job(self, func, *a, **kw):
            self._fn = func
            return func

    sched = FakeScheduler()
    ct.instrument_scheduler(sched)

    seen_during = {}

    def _job():
        seen_during["snapshot"] = ct._active_jobs_snapshot()

    sched.add_job(_job, id="my_test_job")
    assert "my_test_job" not in ct._active_jobs_snapshot()
    sched._fn()
    assert "my_test_job" in seen_during["snapshot"]
    assert "my_test_job" not in ct._active_jobs_snapshot()


def test_instrument_scheduler_removes_job_on_exception():
    class FakeScheduler:
        def add_job(self, func, *a, **kw):
            self._fn = func
            return func

    sched = FakeScheduler()
    ct.instrument_scheduler(sched)

    def _boom():
        raise RuntimeError("boom")

    sched.add_job(_boom, id="boom_job")
    try:
        sched._fn()
    except RuntimeError:
        pass
    assert "boom_job" not in ct._active_jobs_snapshot()


def test_two_distinct_jobs_log_two_distinct_qualnames():
    """R73 (D-20): same fix, same reasoning as memory_probe's own test of this name —
    APScheduler's `get_callable_name` reads `func.__qualname__`, never `__name__`, so
    resetting only `__name__` (this file's prior behaviour) left every job sharing this
    wrapper's own generic qualname. Named functions, never lambdas (lambdas all share
    `__qualname__ == '<lambda>'` and would pass trivially)."""
    class FakeScheduler:
        def __init__(self):
            self.registered = []

        def add_job(self, func, *a, **kw):
            self.registered.append(func)
            return func

    def job_alpha():
        pass

    def job_beta():
        pass

    sched = FakeScheduler()
    ct.instrument_scheduler(sched)
    sched.add_job(job_alpha, id="a")
    sched.add_job(job_beta, id="b")

    wrapped_alpha, wrapped_beta = sched.registered
    assert wrapped_alpha.__qualname__ != wrapped_beta.__qualname__
    assert "job_alpha" in wrapped_alpha.__qualname__
    assert "job_beta" in wrapped_beta.__qualname__
    assert "instrument_scheduler" not in wrapped_alpha.__qualname__
    assert "instrument_scheduler" not in wrapped_beta.__qualname__


def _line(capsys, monkeypatch, counts, begin=None):
    """The line of a slow list, where the system's count for this thread goes through `counts`."""
    left = iter(counts)
    monkeypatch.setattr(ct, "_disk_bytes", lambda: next(left))
    (begin or ct.reset_stages)()
    ct.record(23118.6, {"run_scan_total": 22974.5})
    return capsys.readouterr().out


@pytest.mark.parametrize("counts, said", [((5_000_000, 43_100_000), "38.1"), ((7_000, 7_000), "0.0"), ((None,), "?"), ((7_000, None), "?")])
def test_a_slow_list_says_how_much_came_from_the_disk(capsys, monkeypatch, counts, said):
    assert f" run_scan_total_ms=22974.5 from_disk_mb={said} active_jobs=" in _line(capsys, monkeypatch, counts)


def test_another_thread_s_count_is_never_taken_for_this_list_s(capsys, monkeypatch):
    """The count is one thread's: a list begun elsewhere says "?", not a wrong number."""
    def elsewhere():
        import contextvars
        here = contextvars.copy_context()
        t = threading.Thread(target=lambda: here.run(lambda: (ct.reset_stages(), got.append(ct._disk_before.get()))))
        t.start(), t.join()
        ct._disk_before.set(got[0])
    got = []
    assert "from_disk_mb=? " in _line(capsys, monkeypatch, (5_000_000, 43_100_000), begin=elsewhere)


def test_the_count_is_the_system_s_own_or_none():
    """A whole number that never goes back where the system counts (Linux), None elsewhere; asking never raises."""
    first, second = ct._disk_bytes(), ct._disk_bytes()
    assert (first is None and second is None) or 0 <= first <= second

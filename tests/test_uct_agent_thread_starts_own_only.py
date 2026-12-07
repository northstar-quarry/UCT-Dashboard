"""The data-terminal suites (tests/test_uct_agent_data_terminal_wave4..13.py) hold that a turn starts no thread: their
`work` fixture counted EVERY Thread.start in the process while the test ran. A background loop another module started
earlier in the same pytest process (api/flow_summary.py's `flow-conviction-warmer`, a 45 s loop started on import, which
kicks `flow-conviction-refresh`) could fire inside that window: CI run 47676323396 failed
test_stock_an_old_newest_bar_is_stale_and_bars_before_the_vendor_floor_are_said on `_quiet` with
threads == ['flow-conviction-refresh'] — timing, not the date (its stale-note and pre-floor asserts passed).

tests/_thread_starts.record_thread_starts counts only the starts the TEST's own thread causes: started on that thread,
or on a thread it (transitively) started. A foreign background thread's starts are not the turn's doing."""
from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor

from tests._thread_starts import record_thread_starts


def _foreign_loop_kicks_during(window_open: threading.Event, done: threading.Event):
    """A thread that exists BEFORE the window (like the warmer) and starts a thread inside it."""
    def loop():
        window_open.wait(5)
        threading.Thread(target=lambda: None, name="flow-conviction-refresh", daemon=True).start()
        done.set()
    t = threading.Thread(target=loop, daemon=True, name="flow-conviction-warmer")
    t.start()
    return t


def test_a_foreign_background_thread_starting_a_thread_in_the_window_is_not_counted(monkeypatch):
    window_open, done = threading.Event(), threading.Event()
    _foreign_loop_kicks_during(window_open, done)
    names: list[str] = []
    record_thread_starts(monkeypatch, names)
    window_open.set()
    assert done.wait(5)
    assert names == []


def test_control_the_tests_own_starts_and_their_descendants_are_counted(monkeypatch):
    names: list[str] = []
    record_thread_starts(monkeypatch, names)
    inner_done = threading.Event()

    def outer():
        t = threading.Thread(target=inner_done.set, name="child-build", daemon=True)
        t.start()
    o = threading.Thread(target=outer, name="route-build", daemon=True)
    o.start()
    assert inner_done.wait(5)
    o.join(5)
    assert names == ["route-build", "child-build"]


def test_the_old_count_everything_hook_records_the_foreign_start(monkeypatch):
    """The failure mode, reproduced deterministically with the hook the suites used before."""
    window_open, done = threading.Event(), threading.Event()
    _foreign_loop_kicks_during(window_open, done)
    seen = {"threads": []}
    real_start = threading.Thread.start

    def start(self):
        seen["threads"].append(self.name)
        return real_start(self)
    monkeypatch.setattr(threading.Thread, "start", start)
    window_open.set()
    assert done.wait(5)
    assert seen["threads"] == ["flow-conviction-refresh"]


def test_work_the_test_hands_to_a_PRE_EXISTING_pool_worker_is_still_counted(monkeypatch):
    """AUDIT-1 / AUDIT-2 (#4109): a module-level pool whose idle worker existed before the test picks up the test's task;
    the worker is foreign, the task is the test's: what the task starts is counted (and the pool's own new workers too)."""
    pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="module-pool")
    pool.submit(lambda: None).result(5)                          # the worker exists BEFORE the window (like an import-time pool)
    names: list[str] = []
    record_thread_starts(monkeypatch, names)
    started = threading.Event()

    def task():
        threading.Thread(target=started.set, name="task-build", daemon=True).start()
    pool.submit(task).result(5)
    assert started.wait(5)
    assert names == ["task-build"]
    list(pool.map(lambda _: task(), [1]))                          # map submits too
    assert names == ["task-build", "task-build"]
    pool.shutdown(wait=True)


def test_a_foreign_thread_using_the_same_pool_for_its_own_work_is_not_counted(monkeypatch):
    pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="module-pool")
    pool.submit(lambda: None).result(5)
    window_open, done = threading.Event(), threading.Event()

    def foreign():
        window_open.wait(5)
        pool.submit(lambda: threading.Thread(target=done.set, name="flow-conviction-refresh", daemon=True).start()).result(5)
    threading.Thread(target=foreign, daemon=True, name="flow-conviction-warmer").start()
    names: list[str] = []
    record_thread_starts(monkeypatch, names)
    window_open.set()
    assert done.wait(5)
    assert names == []
    pool.shutdown(wait=True)


def _lane_started_by_a_foreign_thread():
    """A BoundedRefresh lane whose "<name>-i" workers an EARLIER, foreign thread started (as an earlier test would)."""
    from api.services.bounded_refresh import BoundedRefresh
    lane = BoundedRefresh("lane-pin", workers=1)
    ran = threading.Event()
    t = threading.Thread(target=lambda: lane.kick("warm", ran.set), daemon=True, name="earlier-test")
    t.start()
    assert ran.wait(5)
    t.join(5)
    return lane


def test_a_fn_the_test_kicks_onto_a_pre_existing_BoundedRefresh_lane_is_counted(monkeypatch):
    """AUDIT-2 (#4109): BoundedRefresh.kick queues fn for long-lived lane workers; a thread the test's kicked fn starts is
    the test's doing even when an earlier test started the workers."""
    lane = _lane_started_by_a_foreign_thread()
    names: list[str] = []
    record_thread_starts(monkeypatch, names)
    started = threading.Event()
    assert lane.kick("mine", lambda: threading.Thread(target=started.set, name="kick-build", daemon=True).start())
    assert started.wait(5)
    assert names == ["kick-build"]


def test_another_threads_kick_on_the_same_lane_is_not_counted(monkeypatch):
    lane = _lane_started_by_a_foreign_thread()
    window_open, done = threading.Event(), threading.Event()

    def foreign():
        window_open.wait(5)
        lane.kick("theirs", lambda: threading.Thread(target=done.set, name="their-build", daemon=True).start())
    threading.Thread(target=foreign, daemon=True, name="flow-conviction-warmer").start()
    names: list[str] = []
    record_thread_starts(monkeypatch, names)
    window_open.set()
    assert done.wait(5)
    assert names == []

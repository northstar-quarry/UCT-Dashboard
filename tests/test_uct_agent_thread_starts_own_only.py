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

"""Thread starts a test's own code causes (not the process's other background loops).

`record_thread_starts(monkeypatch, names)` patches threading.Thread.start for the test and appends the name of every
thread started ON the calling (test) thread, or on a thread that it, transitively, started. A thread some earlier code
started (a module's warm loop, a timer from another test) is not the test's doing: its starts are not recorded.
See tests/test_uct_agent_thread_starts_own_only.py."""
from __future__ import annotations

import threading


def record_thread_starts(monkeypatch, names: list) -> None:
    origin = threading.current_thread()
    ours: set = set()
    real_start = threading.Thread.start

    def start(self):
        cur = threading.current_thread()
        if cur is origin or cur in ours:
            names.append(self.name)
            ours.add(self)
        return real_start(self)
    monkeypatch.setattr(threading.Thread, "start", start)

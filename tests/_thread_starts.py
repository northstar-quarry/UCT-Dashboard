"""Thread starts a test's own code causes (not the process's other background loops).

`record_thread_starts(monkeypatch, names)` patches threading.Thread.start for the test and appends the name of every
thread started:
  1. ON the calling (test) thread;
  2. on a thread that the test, transitively, started;
  3. on ANY thread while it runs work the test handed to a concurrent.futures ThreadPoolExecutor (submit, and map,
     which submits) from 1-3 — including a pool created BEFORE the test (a module-level pool whose idle worker picks
     the task up: the worker is foreign, the task is the test's, so what the task starts is counted).
A thread some earlier code started, running its OWN work (a module's warm loop such as api/flow_summary.py's
`flow-conviction-warmer`, a timer from another test), is not the test's doing: its starts are not recorded.

KNOWN LIMIT: a pre-existing thread that is NOT an executor worker and takes the test's work through its own queue (a
hand-rolled consumer) is not traced. In the api modules the data-terminal suites (wave4..13) import, there is none: the
long-lived loops there are timers that act on their own schedule (bars_sqlite `bars-meta-flush`, ticker_search_index's
liquidity and refresh loops, flow_summary's warmer), never on work a caller hands them; every other thread start is a
direct Thread(...).start() on the caller's thread or an executor submit (both counted) — source grep of 2026-12-06,
listed in PR #4109. See tests/test_uct_agent_thread_starts_own_only.py."""
from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor


def record_thread_starts(monkeypatch, names: list) -> None:
    origin = threading.current_thread()
    ours: set = set()
    tagged = threading.local()                       # depth > 0 while a worker runs a task the test submitted

    def is_ours() -> bool:
        cur = threading.current_thread()
        return cur is origin or cur in ours or getattr(tagged, "depth", 0) > 0

    real_start = threading.Thread.start

    def start(self):
        if is_ours():
            names.append(self.name)
            ours.add(self)
        return real_start(self)

    real_submit = ThreadPoolExecutor.submit

    def submit(self, fn, /, *args, **kwargs):
        if not is_ours():
            return real_submit(self, fn, *args, **kwargs)

        def task(*a, **kw):
            tagged.depth = getattr(tagged, "depth", 0) + 1
            try:
                return fn(*a, **kw)
            finally:
                tagged.depth -= 1
        return real_submit(self, task, *args, **kwargs)

    monkeypatch.setattr(threading.Thread, "start", start)
    monkeypatch.setattr(ThreadPoolExecutor, "submit", submit)

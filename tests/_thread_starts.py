"""Thread starts a test's own code causes (not the process's other background loops).

`record_thread_starts(monkeypatch, names)` patches threading.Thread.start for the test and appends the name of every
thread started:
  1. ON the calling (test) thread;
  2. on a thread that the test, transitively, started;
  3. on ANY thread while it runs work the test handed over (from 1-3) to a worker that may predate the test:
     - a concurrent.futures ThreadPoolExecutor (submit, and map, which submits) — e.g. a module-level pool;
     - an api.services.bounded_refresh.BoundedRefresh lane (kick) — its long-lived "<name>-i" workers (fundamentals,
       earnings estimates / intel / table, financial statements, research snapshot, workspace doc store).
     The worker is foreign, the task is the test's, so what the task starts is counted.
A thread some earlier code started, running its OWN work (a module's warm loop such as api/flow_summary.py's
`flow-conviction-warmer`, a timer from another test, another thread's submit or kick), is not the test's doing: its
starts are not recorded.

KNOWN LIMIT: a pre-existing worker that takes the test's work through any OTHER hand-off is not traced. Scan of every
api.* module LOADED by collecting the data-terminal suites (wave4..13; 413 modules, 2026-12-06) for queue / consumer
patterns: the only work-taking consumers are BoundedRefresh (traced, above) and three that never start a thread for the
work they take — bars_api_roles `bars-api-want` (forwards wanted bars over HTTP), rth_write_budget
`rth-deferred-writes` (replays deferred store writes), snapshot_hl's answer reader (reads a child process's replies).
Every other loop is a timer on its own schedule (bars_sqlite `bars-meta-flush`, ticker_search_index's refresh loops,
the web-jobs warmers, flow_summary's warmer). Listing in PR #4109. Pins: tests/test_uct_agent_thread_starts_own_only.py."""
from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor


def record_thread_starts(monkeypatch, names: list) -> None:
    origin = threading.current_thread()
    ours: set = set()
    tagged = threading.local()                       # depth > 0 while a worker runs work the test handed over

    def is_ours() -> bool:
        cur = threading.current_thread()
        return cur is origin or cur in ours or getattr(tagged, "depth", 0) > 0

    def as_ours(fn):
        """`fn`, run on whatever worker picks it up, with that worker counted as the test's while it runs."""
        def task(*a, **kw):
            tagged.depth = getattr(tagged, "depth", 0) + 1
            try:
                return fn(*a, **kw)
            finally:
                tagged.depth -= 1
        return task

    real_start = threading.Thread.start

    def start(self):
        if is_ours():
            names.append(self.name)
            ours.add(self)
        return real_start(self)

    real_submit = ThreadPoolExecutor.submit

    def submit(self, fn, /, *args, **kwargs):
        return real_submit(self, as_ours(fn) if is_ours() else fn, *args, **kwargs)

    monkeypatch.setattr(threading.Thread, "start", start)
    monkeypatch.setattr(ThreadPoolExecutor, "submit", submit)

    from api.services.bounded_refresh import BoundedRefresh
    real_kick = BoundedRefresh.kick

    def kick(self, key, fn):
        return real_kick(self, key, as_ours(fn) if is_ours() else fn)
    monkeypatch.setattr(BoundedRefresh, "kick", kick)

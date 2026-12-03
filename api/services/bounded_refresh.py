"""A bounded, deduped background-refresh lane: N daemon workers over a bounded queue, one pending job per key.

⭐ WHY (the 500-member load test, 2026-12-01 02:55-03:07Z, web leader): the stale-while-revalidate paths of the
research snapshot (`research.snapshot._schedule_refresh`) and the chart markers
(`earnings_estimates._schedule_markers_refresh`) started ONE NEW THREAD PER SYMBOL on every stale read, deduped
only per symbol. Members flipping across a broad universe therefore started a thread per name: the leader went
from 113 to 166 threads, and ~160 full fundamentals + ratings rebuilds (yfinance / FMP JSON parsing: CPU, so GIL)
ran during the 12-minute test on a leader whose cpu-probe already read 107%, starving every request.

A refresh is never urgent: the stale answer is already being served. So this lane:
  * runs at most `workers` of them at once per process (daemon threads: a deploy's exit never waits on them);
  * holds at most `max_pending` keys queued or running; past that a kick is DROPPED (the next read of the
    still-stale key asks again), never queued without bound;
  * keeps one pending job per key (a second kick for a queued / running key is a no-op).

Per PROCESS, like every in-process guard in web.
"""
from __future__ import annotations

import logging
import queue
import threading
from typing import Callable, Optional

_log = logging.getLogger(__name__)


class BoundedRefresh:
    def __init__(self, name: str, workers: int = 2, max_pending: int = 64,
                 wrap: Optional[Callable[[Callable], Callable]] = None):
        self.name = name
        self.workers = workers
        self.max_pending = max_pending
        self._wrap = wrap                       # e.g. bars_cpu_pin.bg: applied to each worker's loop
        self._lock = threading.Lock()
        self._pending: set = set()
        self._q: Optional[queue.Queue] = None
        self.dropped = 0
        self.ran = 0

    def _start(self) -> None:
        self._q = queue.Queue()
        for i in range(self.workers):
            target = self._loop if self._wrap is None else self._wrap(self._loop)
            threading.Thread(target=target, daemon=True, name=f"{self.name}-{i}").start()

    def _loop(self) -> None:
        while True:
            key, fn = self._q.get()
            try:
                fn()
            except Exception as exc:                                     # noqa: BLE001
                _log.warning("[%s] refresh of %s failed: %s", self.name, key, exc)
            finally:
                with self._lock:
                    self._pending.discard(key)
                    self.ran += 1

    def kick(self, key, fn: Callable[[], None]) -> bool:
        """Queue `fn` for `key` unless one is already pending or the lane is full. True when queued."""
        with self._lock:
            if key in self._pending:
                return False
            if len(self._pending) >= self.max_pending:
                self.dropped += 1
                return False
            self._pending.add(key)
            if self._q is None:
                self._start()
            self._q.put((key, fn))
        return True

    def stats(self) -> dict:
        with self._lock:
            return {"pending": len(self._pending), "workers": self.workers, "max_pending": self.max_pending,
                    "dropped": self.dropped, "ran": self.ran}

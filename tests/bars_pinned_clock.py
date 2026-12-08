"""A pinned clock for bars tests whose answer depends on the HOUR (test setup only).

`bars_fetch` reads the wall clock through two seams: `_time.time()` (the module's `import time as _time`) and
`datetime.now(...)` (its `from datetime import datetime`). Overnight (8 PM to 4 AM ET) a row stamped "now" stops
completing its session and the serve path changes, so rails that are about something else went red on every run of the
merge queue after about 02:00Z (2026-12-08). `pin_bars_clock` holds both seams at one instant; everything else in
`time` (sleep, monotonic, perf_counter) stays real, so waits and budgets still run on the real clock.
"""
from __future__ import annotations

import time as _real_time
from datetime import datetime as _real_datetime
from zoneinfo import ZoneInfo

#: Wednesday 2026-12-02, 14:30 ET: a regular session, mid-afternoon, nowhere near a 15-minute boundary's edge
IN_SESSION = int(_real_datetime(2026, 12, 2, 14, 30, tzinfo=ZoneInfo("America/New_York")).timestamp())


class _PinnedTime:
    def __init__(self, epoch: float):
        self._epoch = float(epoch)

    def time(self) -> float:
        return self._epoch

    def __getattr__(self, name):                       # sleep, monotonic, perf_counter ... stay real
        return getattr(_real_time, name)


def pinned_datetime(epoch: float):
    class _Pinned(_real_datetime):
        @classmethod
        def now(cls, tz=None):
            return _real_datetime.fromtimestamp(epoch, tz)

        @classmethod
        def utcnow(cls):
            return _real_datetime.utcfromtimestamp(epoch)
    return _Pinned


def pin_bars_clock(monkeypatch, epoch: float = IN_SESSION) -> float:
    from api.services import bars_fetch
    monkeypatch.setattr(bars_fetch, "_time", _PinnedTime(epoch))
    monkeypatch.setattr(bars_fetch, "datetime", pinned_datetime(epoch))
    return epoch

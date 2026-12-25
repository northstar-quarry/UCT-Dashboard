"""A night pass's heartbeat on disk (2026-12-24), for the passes that otherwise record nothing while they work.

WHY. An operator tool runs in a process of its own (`bars_half_tick_repair.server_busy`): it cannot see a pass's
in-memory `running` flag. halfday_gap / spike_repair (the settle loop's backfill steps) and reseal_backfill /
reseal_cleanup write their bars.db marks only at their end, so nothing said "at work" while they were. Each now calls
`beat(<its BEAT_FILE>)` once per ticker: `<DATA_DIR>/pass_beat_<name>.json` ({"at", "pid"}, temp + os.replace), at most
once every EVERY_S a process. Never raises: a beat that cannot be written costs the pass nothing.
"""
from __future__ import annotations

import json
import os
import threading
import time
from typing import Optional

EVERY_S = 30.0
_last: dict = {}
_lock = threading.Lock()


def file(name: str) -> str:
    """The beat file's name of pass `name`."""
    return f"pass_beat_{name}.json"


def path(fname: str) -> str:
    return os.path.join(os.environ.get("DATA_DIR", "/data"), fname)


def beat(fname: str, now: Optional[float] = None) -> bool:
    """Record that the pass of `fname` is at work now (throttled). True when written."""
    t = time.time() if now is None else float(now)
    with _lock:
        if t - _last.get(fname, float("-inf")) < EVERY_S:
            return False
        _last[fname] = t
    try:
        p = path(fname)
        tmp = f"{p}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"at": t, "pid": os.getpid()}, f)
        os.replace(tmp, p)
        return True
    except OSError:
        return False


def _reset_for_tests() -> None:
    with _lock:
        _last.clear()

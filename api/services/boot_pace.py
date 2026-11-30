"""Boot pacing: the member-facing warmers of web's first minutes run one at a time, yielding between items.

⚰️ WHAT THIS FIXES (measured 2026-11-30 on a web pod ~3 minutes after a deploy, rig run B@1): the Breadth Monitor's
90-day window 13.3 s, /dates 12.9 s, /live 30.9 s, /api/breadth 16.9 s (a RESTORED 1.3 KB cache entry), the RS
rankings 16.8 s, and /api/maintenance failed. The leader at boot runs the cold-start-guard preload (386 module imports
on 4 threads), the dashboard warm chain (+20 s), and the scanner, hot-tier, darkpool, industry-map and RS warms
(+30..+120 s), all at once, beside every member's reconnecting tab. Imports and SQLite row-stepping hand the
interpreter lock around per step (api/services/bg_lane.py has the measurement), so the cost is set by how MANY of them
run together, and a request thread waits behind all of them.

THE RULE, inside the boot window only (`BOOT_PACE_WINDOW_S` after process start, default 180 s):
  1. ONE AT A TIME: one paced item runs at once in the process, whichever warmer submits it;
  2. YIELD: after each item the pacer sleeps `BOOT_PACE_YIELD_S` (default 0.05 s), holding no interpreter lock.
Outside the window, and with `BOOT_PACE_ENABLED=0`, `pace()` is a plain pass-through (the behaviour before this).

WHAT IS PACED: work no member is waiting on at that moment (preloads, warm chains). NEVER a request's own work: a
request that needs a resource loads it unpaced (the cold-start guard's request path is untouched).
Activated once by the web lifespan (`activate(_BOOT_T0)`); inactive in every other process.
"""
from __future__ import annotations

import os
import threading
import time
from contextlib import contextmanager

ENV_ENABLED = "BOOT_PACE_ENABLED"
ENV_WINDOW = "BOOT_PACE_WINDOW_S"
ENV_YIELD = "BOOT_PACE_YIELD_S"
ENV_WAIT = "BOOT_PACE_WAIT_MAX_S"
DEFAULT_WINDOW_S = 180.0
DEFAULT_YIELD_S = 0.05
#: (review of #3478, F3) the longest any item waits for its turn: past it the item runs UNPACED (counted), so a slow
#: or hung warmer can never hold the others back for long, nor past the window.
DEFAULT_WAIT_MAX_S = 10.0

_t0 = time.monotonic()
_active = False
_slot = threading.Lock()
_stats = {"paced": 0, "passed": 0, "waited_s": 0.0, "wait_timeouts": 0, "window_closed_while_waiting": 0}


def _num(env: str, default: float, lo: float, hi: float) -> float:
    try:
        v = float(os.environ.get(env, "") or default)
    except ValueError:
        return default
    return v if lo <= v <= hi else default


def activate(t0_monotonic: float | None = None) -> None:
    global _active, _t0
    if t0_monotonic is not None:
        _t0 = t0_monotonic
    _active = True


def enabled() -> bool:
    return os.environ.get(ENV_ENABLED, "1").strip().lower() not in ("0", "false", "no", "off")


def in_window(now: float | None = None) -> bool:
    if not (_active and enabled()):
        return False
    now = time.monotonic() if now is None else now
    return now - _t0 < _num(ENV_WINDOW, DEFAULT_WINDOW_S, 0.0, 1800.0)


@contextmanager
def pace(name: str = ""):
    """`with boot_pace.pace("dashboard-warm movers"): <one warm item>`."""
    if not in_window():
        _stats["passed"] += 1
        yield
        return
    t = time.monotonic()
    got = _slot.acquire(timeout=_num(ENV_WAIT, DEFAULT_WAIT_MAX_S, 0.1, 120.0))
    _stats["waited_s"] += time.monotonic() - t
    if not got:
        _stats["wait_timeouts"] += 1              # its turn never came: run now, unpaced
        yield
        return
    if not in_window():
        _slot.release()                           # the window closed while it waited: pass through
        _stats["window_closed_while_waiting"] += 1
        yield
        return
    _stats["paced"] += 1
    try:
        yield
    finally:
        try:
            time.sleep(_num(ENV_YIELD, DEFAULT_YIELD_S, 0.0, 1.0))
        finally:
            _slot.release()


def paced(name: str, fn):
    """`fn` wrapped so that each call runs inside `pace(name)`."""
    def _run(*a, **k):
        with pace(name):
            return fn(*a, **k)
    return _run


def stats() -> dict:
    return {"active": _active, "in_window": in_window(), **_stats}


def _reset_for_tests() -> None:
    global _active, _t0
    _active = False
    _t0 = time.monotonic()
    _stats.update(paced=0, passed=0, waited_s=0.0, wait_timeouts=0, window_closed_while_waiting=0)
    if _slot.locked():
        try:
            _slot.release()
        except RuntimeError:
            pass

"""Boot pacing: the member-facing warmers of web's first minutes run one at a time, yielding between items.

⚰️ WHAT THIS FIXES (measured 2026-11-30 on a web pod ~3 minutes after a deploy, rig run B@1): the Breadth Monitor's
90-day window 13.3 s, /dates 12.9 s, /live 30.9 s, /api/breadth 16.9 s (a RESTORED 1.3 KB cache entry), the RS
rankings 16.8 s, and /api/maintenance failed. The leader at boot runs the cold-start-guard preload (386 module imports
on 4 threads), the dashboard warm chain (+20 s), and the scanner, hot-tier, darkpool, industry-map and RS warms
(+30..+120 s), all at once, beside every member's reconnecting tab. Imports and SQLite row-stepping hand the
interpreter lock around per step (api/services/bg_lane.py has the measurement), so the cost is set by how MANY of them
run together, and a request thread waits behind all of them.

THE RULE, inside the boot window only (`BOOT_PACE_WINDOW_S` after process start, default 420 s):
  1. ONE AT A TIME: one paced item runs at once in the process, whichever warmer submits it;
  2. YIELD: after each item the pacer sleeps `BOOT_PACE_YIELD_S` (default 0.05 s), holding no interpreter lock;
  3. QUIET START (2026-12-08): a HEAVY boot warm (seconds to minutes of CPU: hot tier, RS rankings, theme index, the
     +300 s jobs) starts through `wait_quiet()`: it holds until this process's event loop has run with every lag
     sample (boot_probe, every 0.25 s) under `BOOT_PACE_QUIET_LAG_MS` (default 100 ms) for `QUIET_RUN_S` since the
     previous heavy start, capped at `BOOT_PACE_QUIET_MAX_S` (default 60 s; past it the warm starts anyway, counted).
     One heavy start at a time, so timers that fire together (five at +300 s) start seconds apart into a quiet loop.
     Measured before this on production after every web restart: the leader's worst loop lag per minute was 1.0,
     0.3, 2.4, 0.7, 7.4 s in the first five minutes, while those warms started on fixed timers whatever the load.
Outside the window, and with `BOOT_PACE_ENABLED=0`, `pace()` and `wait_quiet()` are plain pass-throughs (the
behaviour before this).

WHAT IS PACED: work no member is waiting on at that moment (preloads, warm chains). NEVER a request's own work: a
request that needs a resource loads it unpaced (the cold-start guard's request path is untouched).
Activated once by the web lifespan (`activate(_BOOT_T0)`); inactive in every other process.
"""
from __future__ import annotations

import functools
import logging
import os
import threading
import time
from contextlib import contextmanager

ENV_ENABLED = "BOOT_PACE_ENABLED"
ENV_WINDOW = "BOOT_PACE_WINDOW_S"
ENV_YIELD = "BOOT_PACE_YIELD_S"
ENV_WAIT = "BOOT_PACE_WAIT_MAX_S"
ENV_QUIET_LAG = "BOOT_PACE_QUIET_LAG_MS"
ENV_QUIET_MAX = "BOOT_PACE_QUIET_MAX_S"
#: = boot_probe.BOOT_WINDOW_S, the minutes the stalls were measured in (180 s until 2026-12-08).
DEFAULT_WINDOW_S = 420.0
DEFAULT_QUIET_LAG_MS = 100.0
DEFAULT_QUIET_MAX_S = 60.0
#: How long the loop must have been quiet, and since the previous heavy start, before the next one goes.
QUIET_RUN_S = 2.0
#: The newest lag sample older than this: the loop has not woken the sampler, so it is busy right now.
QUIET_STALE_S = 1.0
QUIET_POLL_S = 0.25
DEFAULT_YIELD_S = 0.05
#: (review of #3478, F3) the longest any item waits for its turn: past it the item runs UNPACED (counted), so a slow
#: or hung warmer can never hold the others back for long, nor past the window.
DEFAULT_WAIT_MAX_S = 10.0

_t0 = time.monotonic()
_active = False
_slot = threading.Lock()
_quiet_turn = threading.Lock()
_last_heavy_start = 0.0
_stats = {"paced": 0, "passed": 0, "waited_s": 0.0, "wait_timeouts": 0, "window_closed_while_waiting": 0,
          "quiet_starts": 0, "quiet_waited_s": 0.0, "quiet_timeouts": 0,
          "member_holds": 0, "member_held_s": 0.0, "member_hold_caps": 0}

# ⭐ MEMBER HOLD (lane Q, 2026-12-20). Measured on three production boots that day with tools/post_deploy_timing.py:
# the first ~60 s after every web swap answered 10-20 of the iOS app's 55 tab endpoints in over 2 s (leadership
# 37-39 s, calendar 25 s, Breadth brief up to 40 s), most of them CACHE HITS restored from the snapshot, because
# 3-5 boot warmers (breadth series, volume-scan references, scanner, period presets, bars reconciliation, ticker
# liquidity) were running pure Python and the request threads got a small share of the interpreter lock. After
# ~60 s every round was under 1.2 s. The hold starts those non-member warmers only once the process has served
# for `BOOT_HOLD_MIN_SERVED_S` AND no request has been waiting for `HOLD_IDLE_S`, capped at `BOOT_HOLD_CAP_S`
# after process start so each still runs within ~3 minutes. A member request never calls it.
ENV_HOLD = "BOOT_HOLD_WARMERS"
ENV_HOLD_MIN = "BOOT_HOLD_MIN_SERVED_S"
ENV_HOLD_CAP = "BOOT_HOLD_CAP_S"
DEFAULT_HOLD_MIN_S = 60.0
DEFAULT_HOLD_CAP_S = 180.0
#: No request waiting AND none answered in the last HOLD_IDLE_S: a member is not mid-burst (an app open fires
#: ~10 requests in a row).
HOLD_IDLE_S = 2.0
HOLD_POLL_S = 0.25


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


def _on_event_loop() -> bool:
    import asyncio
    try:
        asyncio.get_running_loop()
        return True
    except RuntimeError:
        return False


def _loop_quiet(now: float) -> bool | None:
    """True when every loop-lag sample of the last `QUIET_RUN_S` (and since the previous heavy start) is under the
    threshold; False while the loop is busy; None when no sampler runs in this process (nothing to judge by)."""
    from api.services import boot_probe
    samples = list(boot_probe.LAG_SAMPLES)
    if not samples:
        return None
    if now - samples[-1][0] > QUIET_STALE_S:          # the sampler has not woken: the loop is held right now
        return False
    since = now - QUIET_RUN_S
    if since < _last_heavy_start or samples[0][0] > since:
        return False                                  # too soon after the last heavy start, or too little history
    limit = _num(ENV_QUIET_LAG, DEFAULT_QUIET_LAG_MS, 1.0, 10000.0) / 1000.0
    return all(lag < limit for t, lag in samples if t >= since)


def _num_raw(raw, default: float, lo: float, hi: float) -> float:
    try:
        v = float(raw or default)
    except (TypeError, ValueError):
        return default
    return v if lo <= v <= hi else default


def hold_enabled() -> bool:
    """`BOOT_HOLD_WARMERS` (default OFF until measured on production with tools/post_deploy_timing.py)."""
    return os.environ.get(ENV_HOLD, "0").strip().lower() in ("1", "true", "yes", "on")


def _members_idle(now: float) -> bool:
    from api.services import request_timing
    return request_timing.requests_waiting() == 0 and request_timing.seconds_since_last_answer(now) >= HOLD_IDLE_S


def hold_for_members(name: str = "", sleep=time.sleep) -> float:
    """Hold the calling warmer thread until this web process has served for `BOOT_HOLD_MIN_SERVED_S` and no member
    request is waiting, never past `BOOT_HOLD_CAP_S` after process start. Returns the seconds held. A no-op when the
    knob is off, outside web (never activated), past the cap, or on the event loop. Never raises."""
    try:
        if not (_active and hold_enabled()) or _on_event_loop():
            return 0.0
        t0 = time.monotonic()
        min_s = _num_raw(os.environ.get(ENV_HOLD_MIN), DEFAULT_HOLD_MIN_S, 0.0, 900.0)
        cap = _t0 + _num_raw(os.environ.get(ENV_HOLD_CAP), DEFAULT_HOLD_CAP_S, 0.0, 1800.0)
        if t0 >= cap:
            return 0.0
        capped = False
        while True:
            now = time.monotonic()
            if now >= cap:
                capped = True
                break
            if now - _t0 >= min_s:
                try:
                    if _members_idle(now):
                        break
                except Exception:                     # noqa: BLE001 - an unreadable counter never holds a warm
                    break
            sleep(min(HOLD_POLL_S, max(0.0, cap - now)))
        held = time.monotonic() - t0
        _stats["member_holds"] += 1
        _stats["member_held_s"] += held
        if capped:
            _stats["member_hold_caps"] += 1
        logging.getLogger(__name__).info("[boot-pace] member hold %s released after %.1fs%s", name, held,
                                         " (cap reached)" if capped else "")
        return held
    except Exception:                                 # noqa: BLE001
        return 0.0


def wait_quiet(name: str = "", max_s: float | None = None) -> float:
    """Inside the boot window, hold the calling (worker) thread until the event loop is quiet, then let ONE heavy
    warm start; returns the seconds waited. Never blocks an event-loop thread, never past `max_s` (default
    `BOOT_PACE_QUIET_MAX_S`), never raises. A member's request never calls this: on a cache miss it computes as before."""
    global _last_heavy_start
    if not in_window() or _on_event_loop():
        return 0.0
    hold_for_members(name)                            # knob off = returns at once (2026-12-20)
    t0 = time.monotonic()
    deadline = t0 + (max_s if max_s is not None else _num(ENV_QUIET_MAX, DEFAULT_QUIET_MAX_S, 0.0, 600.0))
    got = _quiet_turn.acquire(timeout=max(0.0, deadline - t0))
    timed_out = not got
    try:
        while got:
            now = time.monotonic()
            try:
                quiet = _loop_quiet(now)
            except Exception:                         # noqa: BLE001 - an instrument never stops the warm
                quiet = None
            if quiet is not False or not in_window():
                break
            if now >= deadline:
                timed_out = True
                break
            time.sleep(min(QUIET_POLL_S, deadline - now))
        _last_heavy_start = time.monotonic()
    finally:
        if got:
            _quiet_turn.release()
    waited = time.monotonic() - t0
    _stats["quiet_starts"] += 1
    _stats["quiet_waited_s"] += waited
    if timed_out:
        _stats["quiet_timeouts"] += 1
    logging.getLogger(__name__).info("[boot-pace] quiet start %s after %.1fs%s", name, waited,
                                     " (cap reached, started anyway)" if timed_out else "")
    return waited


def after_quiet(name: str, fn, max_s: float | None = None):
    """`fn` wrapped so that each call first waits for `wait_quiet(name, max_s)` (a boot Timer's target). It keeps
    `fn`'s name, so a scheduler job or a census still reads the job it runs."""
    @functools.wraps(fn)
    def _run(*a, **k):
        wait_quiet(name, max_s)
        return fn(*a, **k)
    return _run


def stats() -> dict:
    return {"active": _active, "in_window": in_window(), **_stats}


def _reset_for_tests() -> None:
    global _active, _t0, _last_heavy_start
    _active = False
    _t0 = time.monotonic()
    _last_heavy_start = 0.0
    _stats.update(paced=0, passed=0, waited_s=0.0, wait_timeouts=0, window_closed_while_waiting=0,
                  quiet_starts=0, quiet_waited_s=0.0, quiet_timeouts=0)
    if _slot.locked():
        try:
            _slot.release()
        except RuntimeError:
            pass

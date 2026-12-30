"""Python's own full garbage collection, timed, and kept short.

A full collection walks every container object the process holds, with the GIL held from start to end: no request is
answered meanwhile. The website's main process holds about 2 GB of rows and snapshots (measured 2026-12-23); walking
12 million objects took 963 ms on a workstation. Its freezes that day were 1.0-1.3 s each, one thread running solid
through each of them, a different thread every time.

Two parts:

* ``gc.callbacks`` times every collection by the thread's own CPU, which is what it takes from everyone else. Counters
  are on ``/api/watchdog/status`` (``gc``); one that took ``GC_LOG_MS`` (200) or longer is a ``[gc]`` log line naming the
  thread it struck, with the clock time beside it.

  ⛔ The clock is not the hold. A pass runs the finalizers of what it frees, and one that closes a file or a database
  gives the GIL up and waits in line for it. Live 2026-12-23, 19:10-20:12Z: ten passes read 1.5 to 9.5 s by the clock
  and seven of them had no freeze of the loop beside them; young passes read 200 to 400 ms.
* Relief (``GC_RELIEF``, default on): Python no longer starts a full collection by itself. This module's thread runs
  one every ``GC_FULL_EVERY_S`` (120) seconds and sets the survivors aside with ``gc.freeze()``, so the next one walks
  only what was made since. Nothing is freed or kept by that: an object is still released the moment nothing refers to
  it, and the young collections run as before. What is given up is finding a reference CYCLE among the objects set
  aside. A deep pass takes them all back and looks: outside market hours, ``GC_DEEP_EVERY_S`` (3600) seconds or more
  after the last look, and only when there is something to win: half as many objects again as the last look left
  (``GC_DEEP_GROWTH`` 1.5), or ``GC_DEEP_RSS_MB`` (3000) more memory in use.

  ⛔ It ran every hour whatever there was to win, until 2026-12-25: 1.2 to 1.9 s held each time (05:00-12:19Z that day),
  a freeze past the 1,000 ms that pages Discord, for a heap that had grown from 1.20 to 1.34 million objects, on a
  server using 6 of its 32 GB.

  stream-ingest and stream-edge (2026-12-29) carry prices whenever a session trades, the overnight one included, so
  their deep pass waits for an hour without one (``start(deep_ok=session_over)``: 20:00 to 21:00 ET, a weekend, a
  holiday): at 16:05 ET, where web's may run, it would stop every live price of the hour in which companies report.
  While prices move theirs runs for one reason only: ``GC_DEEP_RSS_MB`` more memory in use than at the last look. That
  bounds what dead cycles can pile up in 23 hours (a normal day adds 1.1 GB of live rows to the ingest, and nothing to
  the edge; each has 32 GB). bars-api (2026-12-30) the same way in each of its processes, which share one 32 GB
  container: its followers look through everything after 1 GB more, not 3 (``let_grow``).

  ⛔ COUNTING WHAT IS SET ASIDE IS A WALK TOO (review of #6915): ``gc.get_freeze_count()`` goes through every object there
  with the GIL held, 13 to 15% of a full pass. So it is counted when everything was just looked through, and every
  ``COUNT_EVERY_S`` at most to decide whether to look; the numbers anyone may ask for (`stats`) show the last count.

  ⛔ Setting aside alone made it worse (live 2026-12-23, 17:43-17:57Z). Python starts a full collection when the objects
  that joined since the last one pass a QUARTER of those it walked then, and what is set aside no longer counts: 19 full
  collections a minute of 0.4 s each, about 8 s of every minute, where there had been about 2 of 1.3 s. On a test heap
  (3 million kept rows, 1 million replaced for ever, 18 s): Python's own 49 passes, 14.7 s; set aside only 199 passes,
  14.4 s; this schedule 4 passes, 0.6 s, and 2.7 times the work done.

The callback itself only notes numbers: it runs inside the collection, on whatever thread that struck, which may hold
any lock (stdout's too). The daemon thread does the logging and the freezing.
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import collections
import gc
import os
import threading
import time
from datetime import datetime
from zoneinfo import ZoneInfo

_lock = threading.Lock()
_started = False
_t0 = (0.0, 0.0)                         # (this thread's CPU, the clock) as the collection began
_slow: collections.deque = collections.deque(maxlen=64)      # (epoch, generation, CPU ms, clock ms, thread name)
_stats = {"passes": [0, 0, 0], "ms": [0.0, 0.0, 0.0], "max_ms": [0.0, 0.0, 0.0], "freezes": 0, "deep": 0, "cycles_freed": 0}
_ET = ZoneInfo("America/New_York")
#: (young, middle, full): the last is "never by itself"; a young pass over 10,000 objects is a millisecond or two.
THRESHOLDS = (10_000, 10, 1_000_000)
FIRST_FULL_S = 60.0                      # the boot's own objects, before they are many
_next_full: float | None = None
_next_deep: float | None = None
_looked = (0, 0.0)                       # (objects set aside, MB in use) when everything was last looked through
COUNT_EVERY_S = 600.0
_counted = (0, float("-inf"))            # (objects set aside, the clock) as last counted: the count walks them all


def _num(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name) or default)
    except ValueError:
        return default


def relief_on() -> bool:
    return os.environ.get("GC_RELIEF", "1").strip().lower() not in ("0", "false", "no", "off")


def _note(phase: str, info: dict) -> None:
    global _t0
    if phase == "start":
        _t0 = (time.thread_time(), time.perf_counter())
        return
    ms = (time.thread_time() - _t0[0]) * 1000.0
    g = info.get("generation", 2)
    _stats["passes"][g] += 1
    _stats["ms"][g] += ms
    if ms > _stats["max_ms"][g]:
        _stats["max_ms"][g] = ms
    if ms >= _LOG_MS:
        _slow.append((time.time(), g, ms, (time.perf_counter() - _t0[1]) * 1000.0, threading.current_thread().name))
    if g == 2:
        _stats["cycles_freed"] += info.get("collected", 0)


_LOG_MS = 200.0


def _market_hours(et: datetime | None = None) -> bool:
    et = et or datetime.now(_ET)
    return et.weekday() < 5 and (9, 25) <= (et.hour, et.minute) < (16, 5)


def session_over(ts: float | None = None) -> bool:
    """No US session trades at `ts` (unix seconds, default now): neither the extended one (04:00 to 20:00 ET, 17:00 on a
    half day) nor the overnight one on the tape (21:00 to 04:00 ET, the nights before a trading day)."""
    from api.services import extended_session, overnight_session
    ts = time.time() if ts is None else ts
    return not (extended_session.inside(ts) or overnight_session.on_tape(ts))


#: is this an hour for a deep pass (`start`)? None: outside market hours, as on web
_deep_ok = None
#: MB more in use than at the last look, after which everything is looked through again (GC_DEEP_RSS_MB, when set, is it)
_grow_mb = 3000.0


def let_grow(mb: float) -> None:
    """How much more memory this process may take before everything is looked through: one of several in a container, less."""
    global _grow_mb
    _grow_mb = float(mb)


def _rss_mb() -> float:
    """Memory of its own this process has in use, without the pages it shares (a database file mapped into it); 0 where the
    system does not say (a workstation)."""
    try:
        with open("/proc/self/statm", encoding="ascii") as fh:
            _, resident, shared = fh.read().split()[:3]
            return (int(resident) - int(shared)) * os.sysconf("SC_PAGE_SIZE") / 1e6
    except (OSError, ValueError, IndexError, AttributeError):
        return 0.0


def _memory_grew() -> bool:
    return _rss_mb() >= _looked[1] + _num("GC_DEEP_RSS_MB", _grow_mb)


def _count(now: float) -> int:
    global _counted
    _counted = (gc.get_freeze_count(), now)
    return _counted[0]


def _worth_a_look(now: float) -> bool:
    """Has enough been set aside, or enough memory taken, since the last look for dead cycles to matter?"""
    if _memory_grew():
        return True
    aside = _counted[0] if now < _counted[1] + COUNT_EVERY_S else _count(now)
    return aside >= _looked[0] * _num("GC_DEEP_GROWTH", 1.5)


def _may_look(now: float) -> bool:
    """May a deep pass that is due run now? Outside the hours that belong to prices when there is something to win; within
    them on a server that carries prices (`_deep_ok`) only when memory itself grew, on web never."""
    if _deep_ok is None:
        return not _market_hours() and _worth_a_look(now)
    try:
        free = _deep_ok()
    except Exception:                          # noqa: BLE001 - an hour nobody can tell belongs to prices; the short passes go on
        free = False
    return _worth_a_look(now) if free else _memory_grew()


def _full(now: float) -> list:
    """The pass that is due at `now`, if any: collect, then set the survivors aside. Runs on this module's thread."""
    global _next_full, _next_deep, _looked
    if _next_full is None:
        _next_full, _next_deep = now + FIRST_FULL_S, now + _num("GC_DEEP_EVERY_S", 3600)
        return []
    if now < _next_full:
        return []
    _next_full = now + _num("GC_FULL_EVERY_S", 120)
    settled = _stats["deep"] > 0 or now >= _next_deep       # in the first hour the caches fill: that is not growth
    deep = now >= _next_deep and _may_look(now)
    if deep:
        _next_deep = now + _num("GC_DEEP_EVERY_S", 3600)
        gc.unfreeze()
    freed = gc.collect() or 0
    gc.freeze()
    first = not _stats["freezes"]
    if first or deep:
        _looked = (_count(now), _rss_mb())
    elif not settled:
        _looked = (_looked[0], _rss_mb())
    _stats["freezes"] += 1
    _stats["deep"] += deep
    return [f"[gc] set {_counted[0]:,} long-lived objects aside"
            + (f" (all of them looked through again, {freed:,} let go)" if deep else "")] if first or deep else []


def _tick(now: float) -> list:
    """Run the full collection that is due, log the slow ones noted. Returns the lines printed (tests)."""
    lines = _full(now) if relief_on() else []
    while _slow:
        at, g, ms, clock_ms, name = _slow.popleft()
        lines.append(f"[gc] generation {g} held the process {ms:.0f} ms (by the clock {clock_ms:.0f}) at "
                     f"{time.strftime('%H:%M:%S', time.gmtime(at))}Z (struck thread {name})")
    for ln in lines:
        print(ln, flush=True)
    return lines


def _loop() -> None:
    while True:
        time.sleep(2.0)
        try:
            _tick(time.monotonic())
        except Exception:                      # noqa: BLE001 - a log line lost, never the thread
            pass


def stats() -> dict:
    return {"passes": list(_stats["passes"]), "ms": [round(x, 1) for x in _stats["ms"]],
            "max_ms": [round(x, 1) for x in _stats["max_ms"]], "freezes": _stats["freezes"], "deep": _stats["deep"], "cycles_freed": _stats["cycles_freed"],
            "set_aside": _counted[0], "in_use_mb": round(_rss_mb()), "relief": relief_on()}


def start(deep_ok=None) -> bool:
    """Once per process. False when it already runs. `deep_ok()`: is this an hour for a deep pass (`_may_look`; None: web's)."""
    global _started, _LOG_MS, _deep_ok
    with _lock:
        if _started:
            return False
        _started = True
    _deep_ok = deep_ok
    _LOG_MS = _num("GC_LOG_MS", 200)
    gc.callbacks.append(_note)
    if relief_on():
        gc.set_threshold(*THRESHOLDS)
    threading.Thread(target=_cpu_pin.bg(_loop), name="gc-watch", daemon=True).start()
    return True

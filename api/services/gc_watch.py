"""Python's own full garbage collection, timed, and kept short.

A full collection walks every container object the process holds, with the GIL held from start to end: no request is
answered meanwhile. The website's main process holds about 2 GB of rows and snapshots (measured 2026-12-23); walking
12 million objects took 963 ms on a workstation. Its freezes that day were 1.0-1.3 s each, one thread running solid
through each of them, a different thread every time.

Two parts:

* ``gc.callbacks`` times every collection. Counters are on ``/api/watchdog/status`` (``gc``); one that held the process
  for ``GC_LOG_MS`` (200) or longer is a ``[gc]`` log line naming the thread it struck.
* Relief (``GC_RELIEF``, default on): after a full collection that took ``GC_FREEZE_MS`` (200) or longer, what survived
  it is set aside with ``gc.freeze()``. Later collections then walk only what was made since. Nothing is freed or kept
  by this: an object is still released the moment nothing refers to it. The one thing given up is finding a reference
  CYCLE among the objects set aside, so it happens right after a collection (which has just removed the dead ones) and
  at most every ``GC_FREEZE_EVERY_S`` (600) seconds.

The callback itself only notes numbers: it runs inside the collection, on whatever thread that struck, which may hold
any lock (stdout's too). The daemon thread does the logging and the freezing.
"""
from __future__ import annotations

import collections
import gc
import os
import threading
import time

_lock = threading.Lock()
_started = False
_t0 = 0.0
_slow: collections.deque = collections.deque(maxlen=64)      # (epoch, generation, ms, thread name)
_stats = {"passes": [0, 0, 0], "ms": [0.0, 0.0, 0.0], "max_ms": [0.0, 0.0, 0.0], "freezes": 0}
_freeze_due = False
_frozen_at: float | None = None


def _num(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name) or default)
    except ValueError:
        return default


def relief_on() -> bool:
    return os.environ.get("GC_RELIEF", "1").strip().lower() not in ("0", "false", "no", "off")


def _note(phase: str, info: dict) -> None:
    global _t0, _freeze_due
    if phase == "start":
        _t0 = time.perf_counter()
        return
    ms = (time.perf_counter() - _t0) * 1000.0
    g = info.get("generation", 2)
    _stats["passes"][g] += 1
    _stats["ms"][g] += ms
    if ms > _stats["max_ms"][g]:
        _stats["max_ms"][g] = ms
    if ms >= _LOG_MS:
        _slow.append((time.time(), g, ms, threading.current_thread().name))
    if g == 2 and ms >= _FREEZE_MS:
        _freeze_due = True


_LOG_MS = 200.0
_FREEZE_MS = 200.0


def _tick(now: float) -> list:
    """Log what was noted, set the survivors aside when it is due. Returns the lines printed (tests)."""
    global _freeze_due, _frozen_at
    lines = []
    while _slow:
        at, g, ms, name = _slow.popleft()
        lines.append(f"[gc] generation {g} held the process {ms:.0f} ms at "
                     f"{time.strftime('%H:%M:%S', time.gmtime(at))}Z (struck thread {name})")
    if _freeze_due and relief_on() and (_frozen_at is None or now - _frozen_at >= _num("GC_FREEZE_EVERY_S", 600)):
        _freeze_due = False
        _frozen_at = now
        gc.freeze()
        _stats["freezes"] += 1
        lines.append(f"[gc] set {gc.get_freeze_count():,} long-lived objects aside")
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
            "max_ms": [round(x, 1) for x in _stats["max_ms"]], "freezes": _stats["freezes"],
            "set_aside": gc.get_freeze_count(), "relief": relief_on()}


def start() -> bool:
    """Once per process. False when it already runs."""
    global _started, _LOG_MS, _FREEZE_MS
    with _lock:
        if _started:
            return False
        _started = True
    _LOG_MS, _FREEZE_MS = _num("GC_LOG_MS", 200), _num("GC_FREEZE_MS", 200)
    gc.callbacks.append(_note)
    threading.Thread(target=_loop, name="gc-watch", daemon=True).start()
    return True

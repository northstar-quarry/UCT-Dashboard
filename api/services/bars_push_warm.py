"""bars-api: after a FRESH START, the pages the live pushes and the daily poll write are read back into the page cache, in
the background, rate-limited (2026-12-18).

⚰️ WHY. A bars-api deploy starts a new container with a cold page cache, and the live store's writes then read their
pages from the volume (capped at 3,000 IOPS and 70 MB/s) INSIDE the store write lock. 2026-12-18, two deploys in the
regular session: 6d3853d7 (live 14:24Z) and c7aa3911 (live ~14:40Z). For the next ~20 minutes, slow pushes ran at a p50
of 15.2 s and 17.6 s (max 83.6 s): `put_bars_many tf=5 rows=4513 prefetch=3000ms ... hist=18337ms`, the push's own
prefetch timing out and its judgement reading the rest one page at a time. On 2026-12-17, with one deployment through
the whole session (warm), the p50 was 1.2 s and the max 6.5 s. The existing boot warm (`bars_boot_warm`) reads the chart
windows of the ~300 tickers MEMBERS viewed; a push writes the tail of every series in the live universe (~4.5k 5m,
~2.3k 1m), and the daily poll writes today's D row of each.

NOW: once per process start (the live store's `start`, the leader only), a background thread reads exactly the pages
those writes touch: `bars_sqlite._prefetch_slice`, the pages the push's own prefetch reads (each series' tail, its
series_meta row and the leaves a split of its tail rebalances with), for the universe the coverage checkpoint named
(`covered` for 5m, `covered1` for 1m, both for D), CHUNK series at a time. It is paced so it cannot starve live I/O:
  * it reads at most READ_MB_S on average (the bytes THIS thread pulled from storage, `bars_api_roles.thread_usage`;
    where that cannot be read, it sleeps DUTY_PAUSE x the time each slice took);
  * before each slice it waits while a live push is being applied or the store write lock is held (at most
    YIELD_MAX_S a slice, so it always ends);
  * its thread runs at the lowest CPU priority (nice 19) and stops at BUDGET_S.
It never writes, never raises, and is inert outside a fresh start (one run per process; no checkpoint, no run).
One line when it ends: `[bars-push-warm] done in N s: 5=N 1=N D=N series, N rows, read=N MB, N yields N s`.
Kill switch: BARS_PUSH_WARM=0 (also off with the boot warm, BARS_API_WARMUP=0).
"""
from __future__ import annotations
from api.services import bars_cpu_pin as _cpu_pin  # spawned threads leave the serving CPU (census)

import logging
import os
import threading
import time
from typing import Optional

_log = logging.getLogger("uvicorn.error")

ENABLED = os.environ.get("BARS_PUSH_WARM", "1") != "0"
#: Series per read slice (each slice is a handful of PK seeks per series).
CHUNK = max(1, int(os.environ.get("BARS_PUSH_WARM_CHUNK", "64") or 64))
#: The average storage read rate it allows itself: a sixth of the volume's 70 MB/s.
READ_MB_S = float(os.environ.get("BARS_PUSH_WARM_MB_S", "12") or 12)
#: Where this thread's read bytes cannot be read: the pause after a slice, as a multiple of the slice's own time.
DUTY_PAUSE = 3.0
#: The shortest pause between slices.
MIN_PAUSE_S = 0.005
#: The longest it waits for a push / the write lock before one slice.
YIELD_MAX_S = 2.0
YIELD_POLL_S = 0.01
BUDGET_S = float(os.environ.get("BARS_PUSH_WARM_BUDGET_S", "900") or 900)
#: A key past any stored tail, per tf: the prefetch then also reads each tail's split neighbours (a push ADDS a key).
_PAST_TAIL = {"5": 2 ** 31 - 1, "1": 2 ** 31 - 1, "D": 99991231}

STATE: dict = {"started": False, "done": False, "series": {}, "rows": 0, "read_bytes": None, "yields": 0,
               "yield_s": 0.0, "seconds": None, "stopped": None}
_start_lock = threading.Lock()


def plan(restored: Optional[dict]) -> list:
    """[(tf, sorted tickers)] to warm, from the coverage checkpoint the live store read at boot (`_restored`):
    5m = `covered`, 1m = `covered1`, D = both. Empty when there is no checkpoint."""
    if not restored:
        return []
    c5 = {str(t).upper() for t in (restored.get("covered") or ()) if t}
    c1 = {str(t).upper() for t in (restored.get("covered1") or ()) if t}
    out = []
    for tf, syms in (("5", c5), ("1", c1), ("D", c5 | c1)):
        if syms:
            out.append((tf, sorted(syms)))
    return out


def _busy() -> bool:
    """A live push is being applied, or the store write lock is held (the writer is reading its own pages)."""
    try:
        from api.services import bars_sqlite, rth_write_budget
        return bool(rth_write_budget._push_in_flight() or bars_sqlite._WRITE_LOCK.locked())
    except Exception:  # noqa: BLE001 - an unreadable signal never stops the warm
        return False


def _read_bytes() -> Optional[int]:
    try:
        from api.services import bars_api_roles
        return bars_api_roles.thread_usage()[2]
    except Exception:  # noqa: BLE001
        return None


def _lowest_priority() -> None:
    try:
        os.setpriority(os.PRIO_PROCESS, threading.get_native_id(), 19)    # Linux: this thread only
    except Exception:  # noqa: BLE001 - not on this platform: the pacing still bounds it
        pass


def run(restored: Optional[dict], clock=time.monotonic, sleep=time.sleep, read_bytes=_read_bytes, busy=_busy) -> dict:
    """The warm (once, in the background). Never raises; logs one line when it ends."""
    t0 = clock()
    total_read = 0
    measured = False
    try:
        from api.services import bars_sqlite
        deadline = t0 + BUDGET_S
        rate = max(0.1, READ_MB_S) * 1e6
        for tf, tickers in plan(restored):
            past = _PAST_TAIL[tf]
            for i in range(0, len(tickers), CHUNK):
                if clock() >= deadline:
                    STATE["stopped"] = "budget %.0f s in tf %s after %d of %d series" % (BUDGET_S, tf, i, len(tickers))
                    return STATE
                w0 = clock()
                waited = False
                while busy() and clock() - w0 < YIELD_MAX_S:
                    waited = True
                    sleep(YIELD_POLL_S)
                if waited:
                    STATE["yields"] += 1
                    STATE["yield_s"] = round(STATE["yield_s"] + (clock() - w0), 2)
                part = tickers[i:i + CHUNK]
                r0, c0 = read_bytes(), clock()
                try:
                    STATE["rows"] += int(bars_sqlite._prefetch_slice(tf, part, {t: past for t in part}) or 0)
                except Exception:  # noqa: BLE001 - a slice that fails is simply not warm
                    pass
                spent, r1 = clock() - c0, read_bytes()
                STATE["series"][tf] = STATE["series"].get(tf, 0) + len(part)
                if r0 is not None and r1 is not None:
                    measured = True
                    got = max(0, r1 - r0)
                    total_read += got
                    pause = got / rate - spent
                else:
                    pause = spent * DUTY_PAUSE
                sleep(max(MIN_PAUSE_S, pause))
        return STATE
    except Exception as e:  # noqa: BLE001
        STATE["stopped"] = "failed: %s: %s" % (type(e).__name__, e)
        return STATE
    finally:
        STATE["read_bytes"] = total_read if measured else None
        STATE["seconds"] = round(clock() - t0, 2)
        STATE["done"] = True
        _log.info("[bars-push-warm] done in %.1f s: %s series, %d rows, read=%s, %d yields %.1f s%s",
                  STATE["seconds"], " ".join("%s=%d" % kv for kv in STATE["series"].items()) or "no",
                  STATE["rows"], "%.0f MB" % (total_read / 1e6) if measured else "?", STATE["yields"],
                  STATE["yield_s"], (" (%s)" % STATE["stopped"]) if STATE["stopped"] else "")


def _boot_warm_on() -> bool:
    """The boot warm's own switch too (BARS_API_WARMUP=0, as the suite runs: a read thread there would read whatever
    store a later test opens; tests/conftest.py)."""
    try:
        from api.services import bars_boot_warm
        return bool(bars_boot_warm.WARM_ENABLED)
    except Exception:  # noqa: BLE001
        return False


def start(restored: Optional[dict]) -> bool:
    """Once per process: the warm's thread, when there is a checkpointed universe to warm. Returns whether it started."""
    if not ENABLED or not _boot_warm_on() or not plan(restored):
        return False
    with _start_lock:
        if STATE["started"]:
            return False
        STATE["started"] = True

    def _go():
        _lowest_priority()
        run(restored)

    threading.Thread(target=_cpu_pin.bg(_go), daemon=True, name="bars-push-warm").start()
    return True


def status() -> dict:
    return {k: (dict(v) if isinstance(v, dict) else v) for k, v in STATE.items()}


def _reset_for_tests() -> None:
    STATE.clear()
    STATE.update({"started": False, "done": False, "series": {}, "rows": 0, "read_bytes": None, "yields": 0,
                  "yield_s": 0.0, "seconds": None, "stopped": None})

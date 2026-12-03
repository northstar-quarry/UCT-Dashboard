"""The calendar's earnings enrichment re-warm: one cycle body for web's leader and for web's jobs process (2026-12-01).

Keeps the CURRENT week's enrichment hot (its cache holds 300 s; this runs every 240 s, under it) and rotates one
neighbouring week (-2, -1, +1, +2) per cycle, so browsing a week either side never lands on a 33-57 s cold build.
Why each number is what it is: the docstring this body moved out of (`api/main.py::_start_calendar_enrichment_warm_
background`, measured on prod 2026-08-08: cold 17.9 s / warm 0.14 s per day, cold week 24.8 s / warm 0.22 s).

⭐ WHY ITS OWN MODULE (2026-12-01, measured on production): ~23 of 25 thread-dump samples of web's leader sat in this
cycle (`calendar._build_enrichment_for_date` -> `_one` -> the providers' response cache), sharing a GIL with every
member request. It may run in the non-serving jobs process (`jobs_split.MOVABLE["calendar_enrichment_rewarm"]`)
because both of its crossings go through the volume (`calendar_enrichment_store`):
  * what it computes: every payload is persisted per date, and the leader's request path reads it on a memory miss
    before it builds (`calendar._enrichment_cached`);
  * what it needs: the week's reporters come from the weeks the LEADER built and persisted (`calendar._days_for_date`
    reads the volume in the jobs process and never builds a week, so the jobs process makes no week vendor call).
The leader's loop keeps running and steps aside per cycle while the jobs process has the task, so a hand-back
(`jobs_split.take_over`) puts it back on the leader by itself; the hand-back registration only runs the first cycle
at once instead of up to INTERVAL_S later. ⛔ Never imports api.main.
"""
from __future__ import annotations

import logging
import os
import threading
import time

log = logging.getLogger(__name__)

JOB_NAME = "calendar_enrichment_rewarm"
#: 240 s, under the 300 s `_ENRICH_TTL`. The margin has to exceed the compute itself (~25 s) or the entry expires
#: while the warm that would have refreshed it is still running, and a member walks into the gap.
INTERVAL_S = 240
#: The jobs process waits this long after its start before the first cycle (the pod's boot storm, and the leader's
#: first week build, which the jobs process reads from the volume).
JOBS_BOOT_DELAY_S = float(os.environ.get("CALENDAR_ENRICH_WARM_JOBS_DELAY_S", "150"))
#: Rotates one NEIGHBOURING week per cycle: the surrounding weeks hold 4 h (future) / 12 h (past), so refreshing one
#: per cycle keeps all four hot at ~16-minute intervals without ever warming 25 days at once.
NEIGHBOUR_OFFSETS = (-2, -1, 1, 2)

_turn = [0]
_cycle_lock = threading.Lock()                   # never two cycles at once (the loop and a hand-back's first cycle)


def run_cycle() -> bool:
    """One re-warm cycle: the current week, then one neighbouring week. Never raises. False when another cycle is
    already running in this process (it is skipped, not queued)."""
    if not _cycle_lock.acquire(blocking=False):
        return False
    try:
        from datetime import timedelta
        from api.routers.calendar import (
            get_enrichment_batch, _week_dates, _week_dates_for, _current_week_monday, _today_et,
        )
        dates = ",".join(d.isoformat() for d in _week_dates())
        out = get_enrichment_batch(dates=dates)
        offset = NEIGHBOUR_OFFSETS[_turn[0] % len(NEIGHBOUR_OFFSETS)]
        _turn[0] += 1
        monday = _current_week_monday(_today_et()) + timedelta(weeks=offset)
        nbr = ",".join(d.isoformat() for d in _week_dates_for(monday))
        nbr_out = get_enrichment_batch(dates=nbr)
        log.info("[calendar-enrich-warm] current week %d day(s)/%d syms; week%+d %d day(s)/%d syms",
                 len(out or {}), sum(len(v or {}) for v in (out or {}).values()), offset,
                 len(nbr_out or {}), sum(len(v or {}) for v in (nbr_out or {}).values()))
    except Exception:  # noqa: BLE001
        log.exception("[calendar-enrich-warm] failed")
    finally:
        _cycle_lock.release()
    return True


def _thread(target, name: str) -> threading.Thread:
    from api.services import bars_cpu_pin as _cpu_pin
    t = threading.Thread(target=_cpu_pin.bg(target), name=name, daemon=True)
    t.start()
    return t


def leader_cycle() -> bool:
    """The leader's cycle: runs only while the leader produces the task (jobs_split.leader_runs, asked every cycle,
    so a hand-back needs no restart). True when it ran."""
    from api.services import jobs_split
    if not jobs_split.leader_runs(JOB_NAME):
        return False
    return run_cycle()


def start_on_leader(delay_seconds: float = 90) -> threading.Thread:
    """The leader's loop (api/main.py, at startup): a cycle every INTERVAL_S, each one stepping aside while the jobs
    process has the task."""
    def _loop():
        time.sleep(delay_seconds)
        while True:
            leader_cycle()
            time.sleep(INTERVAL_S)

    return _thread(_loop, "calendar-enrichment-warmer")


def start_after_handback() -> None:
    """The hand-back registration (jobs_split.on_handback): the leader's loop already resumes at its next cycle; this
    runs the first one now."""
    _thread(leader_cycle, "calendar-enrich-warm-handback")


def start_in_jobs() -> None:
    """The jobs process's starter (jobs_split.MOVABLE): one cycle every INTERVAL_S on its own thread."""
    def _loop():
        time.sleep(JOBS_BOOT_DELAY_S)
        while True:
            run_cycle()
            time.sleep(INTERVAL_S)

    _thread(_loop, "web-jobs-calendar-enrich-warm")

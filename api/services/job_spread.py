"""The web leader's repeating jobs do not all start in the same second (2026-12-23).

APScheduler starts an interval job one interval after its trigger was BUILT, and api/main.py builds them all within a
second or two of boot. So every 1-, 2- and 3-minute job of the leader fired together, minute after minute, for the
whole life of the process: about ten of them in one second, each a thread that wants the GIL, with the event loop in the
same line. Of the 165 event-loop freezes of 1 s or more after 18:00Z that day, 50 fell in the first 10 s of that shared
minute (28 would be an even share).

``spread`` moves each job's first run by its own part of a minute. The interval, the function and every other property
stay. Cron jobs keep their clock, and a job registered with an explicit first run keeps it.
"""
from __future__ import annotations

from datetime import timedelta

#: At most this much later than it would have started.
WITHIN_S = 60.0
#: Steps of the golden ratio: any subset of the jobs (the 1-minute ones, the 3-minute ones) is spread too.
_STEP = 0.6180339887498949


def spread(scheduler) -> int:
    """Move the first run of the scheduler's pending interval jobs. Call before ``start()``. Returns how many moved."""
    from apscheduler.triggers.interval import IntervalTrigger
    jobs = [j for j in scheduler.get_jobs()
            if type(j.trigger) is IntervalTrigger and getattr(j, "next_run_time", None) is None]
    for k, job in enumerate(sorted(jobs, key=lambda j: str(j.id))):
        room = min(WITHIN_S, job.trigger.interval_length)
        job.trigger.start_date += timedelta(seconds=(k * _STEP % 1.0) * room)
    return len(jobs)

"""job_spread: the leader's interval jobs stop firing in the same second, and nothing else about them changes."""
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

pytest.importorskip("apscheduler")
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from api.services import job_spread

UTC = timezone.utc


def _scheduler(n=24):
    s = BackgroundScheduler(timezone=UTC)
    for i in range(n):
        s.add_job(print, IntervalTrigger(minutes=1 + i % 3, timezone=UTC), id=f"job_{i:02d}")
    s.add_job(print, "interval", seconds=20, id="fast")
    s.add_job(print, CronTrigger(minute=5, timezone=UTC), id="cron")
    soon = datetime.now(UTC) + timedelta(seconds=7)
    s.add_job(print, "interval", minutes=5, id="explicit", next_run_time=soon)
    return s, soon


@pytest.fixture
def started():
    made = []

    def go(spread=True, n=24):
        s, soon = _scheduler(n)
        moved = job_spread.spread(s) if spread else 0
        s.start(paused=True)
        made.append(s)
        return s, soon, moved
    yield go
    for s in made:
        s.shutdown(wait=False)


def _busiest_second(s, ids):
    at = sorted(s.get_job(i).next_run_time.timestamp() % 60 for i in ids)
    return max(sum(1 for b in at if 0 <= b - a < 1.0) for a in at)


def test_the_jobs_no_longer_start_together(started):
    ids = [f"job_{i:02d}" for i in range(24)]
    before, _, _ = started(spread=False)
    assert _busiest_second(before, ids) == 24, "the control: unspread, they all fire in one second"
    after, _, moved = started()
    assert moved == 25 and _busiest_second(after, ids) <= 2
    for minutes in (1, 2, 3):                                   # and so is each interval's own set
        same = [i for i in ids if (int(i[4:]) % 3) + 1 == minutes]
        assert _busiest_second(after, same) == 1


def test_only_the_first_run_moves_and_by_less_than_a_minute(started):
    s, soon, _ = started()
    now = datetime.now(UTC)
    for i in range(24):
        j = s.get_job(f"job_{i:02d}")
        every = timedelta(minutes=1 + i % 3)
        assert j.trigger.interval == every and timedelta(0) < j.next_run_time - now <= every + timedelta(seconds=60)
        assert j.trigger.get_next_fire_time(j.next_run_time, j.next_run_time) == j.next_run_time + every
    assert s.get_job("fast").next_run_time - now <= timedelta(seconds=40)
    assert s.get_job("explicit").next_run_time == soon
    assert s.get_job("cron").next_run_time.minute == 5


def test_the_leader_spreads_them_before_it_starts():
    src = Path("api/main.py").read_text(encoding="utf-8")
    assert len(re.findall(r"job_spread\.spread\(_scheduler\)|_job_spread\(_scheduler\)", src)) == 1
    assert src.index("_job_spread(_scheduler)") < src.index("            _scheduler.start()\n")

"""Rails for api/services/bounded_refresh.py and the two stale-serve refresh paths that use it.

2026-12-01, the 500-member load test: the research snapshot and the chart markers each started one new thread per
symbol on every stale read; the web leader went from 113 to 166 threads, and ~160 fundamentals + ratings rebuilds
ran inside 12 minutes on a GIL that was already full."""
import threading
import time

import pytest

from api.services.bounded_refresh import BoundedRefresh


def _wait(pred, s=5.0):
    end = time.time() + s
    while time.time() < end and not pred():
        time.sleep(0.01)
    return pred()


def test_at_most_workers_run_at_once_and_every_kick_runs():
    lane = BoundedRefresh("t-conc", workers=2, max_pending=50)
    live, peak, done = [0], [0], []
    lock = threading.Lock()

    def job(i):
        def run():
            with lock:
                live[0] += 1
                peak[0] = max(peak[0], live[0])
            time.sleep(0.03)
            with lock:
                live[0] -= 1
                done.append(i)
        return run

    for i in range(10):
        assert lane.kick(i, job(i))
    assert _wait(lambda: len(done) == 10)
    assert peak[0] == 2


def test_one_pending_job_per_key():
    lane = BoundedRefresh("t-dedup", workers=1, max_pending=10)
    gate, runs = threading.Event(), []
    assert lane.kick("NVDA", lambda: (gate.wait(5), runs.append(1)))
    assert not lane.kick("NVDA", lambda: runs.append(2))          # already pending: no second job
    gate.set()
    assert _wait(lambda: lane.stats()["pending"] == 0)
    assert runs == [1]
    assert lane.kick("NVDA", lambda: runs.append(3))              # finished: the key is free again
    assert _wait(lambda: runs == [1, 3])


def test_past_max_pending_a_kick_is_dropped_not_queued():
    lane = BoundedRefresh("t-cap", workers=1, max_pending=3)
    gate = threading.Event()
    try:
        assert [lane.kick(i, lambda: gate.wait(5)) for i in range(5)] == [True, True, True, False, False]
        assert lane.stats()["dropped"] == 2
    finally:
        gate.set()


def test_a_failing_job_frees_its_key_and_the_worker_lives_on():
    lane = BoundedRefresh("t-fail", workers=1, max_pending=5)
    ok = []
    lane.kick("A", lambda: (_ for _ in ()).throw(RuntimeError("vendor down")))
    lane.kick("B", lambda: ok.append("B"))
    assert _wait(lambda: ok == ["B"])
    assert _wait(lambda: lane.stats()["pending"] == 0)


def test_workers_are_daemon_threads_and_start_once():
    before = {t.name for t in threading.enumerate()}
    lane = BoundedRefresh("t-daemon", workers=3, max_pending=5)
    for i in range(4):
        lane.kick(i, lambda: None)
    mine = [t for t in threading.enumerate() if t.name.startswith("t-daemon-") and t.name not in before]
    assert len(mine) == 3 and all(t.daemon for t in mine)


# ── the wiring ────────────────────────────────────────────────────────────────

def test_the_research_snapshot_refresh_rides_its_bounded_lane(monkeypatch):
    from api.services.research import snapshot
    lane = snapshot._REFRESH
    assert isinstance(lane, BoundedRefresh) and lane.workers <= 4 and lane.max_pending <= 256
    spawned = []
    monkeypatch.setattr(threading.Thread, "start", lambda self: spawned.append(self.name))
    kicked = []
    monkeypatch.setattr(lane, "kick", lambda key, fn: kicked.append(key) or True)
    for s in ("AAA", "BBB", "CCC"):
        snapshot._schedule_refresh(s)
    assert kicked == ["AAA", "BBB", "CCC"] and spawned == []        # no thread per symbol


def test_the_markers_refresh_rides_its_bounded_lane(monkeypatch):
    from api.services import earnings_estimates as ee
    lane = ee._MARKERS_REFRESH
    assert isinstance(lane, BoundedRefresh) and lane.workers <= 4 and lane.max_pending <= 256
    spawned = []
    monkeypatch.setattr(threading.Thread, "start", lambda self: spawned.append(self.name))
    kicked = []
    monkeypatch.setattr(lane, "kick", lambda key, fn: kicked.append(key) or True)
    for s in ("aaa", "BBB"):
        ee._schedule_markers_refresh(s)
    assert kicked == ["AAA", "BBB"] and spawned == []


def test_the_markers_job_never_clobbers_a_good_copy_with_an_empty_build(monkeypatch):
    from api.services import earnings_estimates as ee
    jobs, writes = [], []
    monkeypatch.setattr(ee._MARKERS_REFRESH, "kick", lambda key, fn: jobs.append(fn) or True)
    monkeypatch.setattr(ee, "_markers_disk_write", lambda t, d: writes.append(t))
    monkeypatch.setattr(ee, "_build_chart_markers", lambda t: {"earnings": [], "splits": [], "dividends": []})
    ee._schedule_markers_refresh("ZZZ")
    jobs[0]()
    assert writes == []
    monkeypatch.setattr(ee, "_build_chart_markers", lambda t: {"earnings": [{"date": "2026-01-01"}], "splits": [],
                                                               "dividends": []})
    ee._schedule_markers_refresh("ZZZ")
    jobs[1]()
    assert writes == ["ZZZ"]

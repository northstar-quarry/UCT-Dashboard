"""The nightly scan sweep runs in its own process, never beside member requests (2026-12-23).

On the leader it froze the event loop 1-2 s every 6-10 s from 05:00 ET to 09:00 ET. These rails hold: the leader steps
aside while the jobs process has it, the sweep still runs at every slot and once after every boot, one at a time, in a
child process, and a hand-back brings it to the leader."""
import datetime
import os
import subprocess
import sys
import threading

import pytest

from api.services import jobs_split as js
from api.services.screener import scan_evaluator as ev
from api.services.screener import scan_sweep_jobs as sj


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tmp_path):
    for k in (js.ENV_ON, js.ENV_MOVED, js.ENV_KEEP):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(js, "in_jobs_process", False)
    js._release_for_tests()
    yield
    js._release_for_tests()


class _Sched:
    def __init__(self):
        self.jobs = {}

    def add_job(self, fn, trigger=None, **kw):
        self.jobs[kw.get("id")] = fn


@pytest.fixture
def leader(monkeypatch):
    """The leader's two registered jobs and what they ran."""
    import api.main as main_mod
    monkeypatch.setenv("SCREENER_SNAPSHOT_ENABLED", "1")
    monkeypatch.setenv("SCAN_SWEEP_ENABLED", "1")
    monkeypatch.setattr(main_mod, "start_screener_snapshot_warm", lambda: None)
    sched, ran = _Sched(), []
    main_mod.register_screener_jobs(sched)
    monkeypatch.setattr(ev, "sweep_job", lambda: ran.append("sweep"))
    monkeypatch.setattr(ev, "sweep_catch_up", lambda: ran.append("catch-up"))

    def fire():
        ran.clear()
        sched.jobs["screener_scan_sweep"]()
        sched.jobs["screener_scan_sweep_catchup_boot"]()
        return list(ran)
    return fire


def test_with_the_jobs_process_on_the_leader_never_sweeps(leader, monkeypatch):
    assert leader() == ["sweep", "catch-up"]                 # no jobs process: as before
    monkeypatch.setenv(js.ENV_ON, "1")
    assert js.jobs_runs(sj.JOB_NAME) and leader() == []      # moved by code, no variable to set
    monkeypatch.setenv(js.ENV_KEEP, sj.JOB_NAME)             # the kill switch
    assert not js.jobs_runs(sj.JOB_NAME) and leader() == ["sweep", "catch-up"]


def test_a_hand_back_catches_up_on_the_leader_and_the_nightly_job_resumes(leader, monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    assert leader() == []
    done = threading.Event()
    monkeypatch.setattr(ev, "sweep_catch_up", done.set)
    monkeypatch.setattr(js, "_handbacks", {sj.JOB_NAME: js._handbacks[sj.JOB_NAME]})
    js.mark_gave_up("test")
    assert js.watch_once({}) is True
    assert done.wait(10)                                     # what the lost process left undone
    monkeypatch.setattr(ev, "sweep_catch_up", lambda: None)
    assert leader() == ["sweep"]


ET = ev._ET


@pytest.mark.parametrize("now,want", [
    ((2026, 12, 23, 4, 59, 0), (2026, 12, 23, 5, 0, sj.SLOT_MARGIN_S)),
    ((2026, 12, 23, 5, 0, sj.SLOT_MARGIN_S), (2026, 12, 24, 5, 0, sj.SLOT_MARGIN_S)),   # strictly after: never twice
    ((2026, 12, 23, 9, 30, 0), (2026, 12, 24, 5, 0, sj.SLOT_MARGIN_S)),
    ((2026, 3, 7, 6, 0, 0), (2026, 3, 8, 5, 0, sj.SLOT_MARGIN_S)),                      # across the DST change
])
def test_the_next_slot_is_the_evaluators_own_hour(now, want):
    assert (ev.SWEEP_HOUR_ET, ev.SWEEP_MINUTE_ET) == (5, 0)
    assert sj.next_slot(datetime.datetime(*now, tzinfo=ET)) == datetime.datetime(*want, tzinfo=ET)


def _run_loop(start, nights):
    clock = {"t": datetime.datetime(*start, tzinfo=ET).astimezone(datetime.timezone.utc)}
    ran = []

    def sleep(s):
        assert 0 < s <= max(sj.POLL_S, ev.SWEEP_CATCHUP_BOOT_DELAY_S)
        clock["t"] += datetime.timedelta(seconds=s)

    def now():
        return clock["t"].astimezone(ET)

    def attempt(kind):
        ran.append((kind, now().strftime("%m-%d %H:%M:%S")))
        clock["t"] += datetime.timedelta(hours=3)            # a long sweep
    sj.loop(now=now, sleep=sleep, attempt=attempt, nights=nights)
    return ran


def test_a_boot_catches_up_once_then_every_slot_runs_once():
    assert _run_loop((2026, 12, 23, 6, 0, 0), 2) == [
        ("catch-up", "12-23 06:05:00"), ("sweep", "12-24 05:00:05"), ("sweep", "12-25 05:00:05")]
    # a boot just before the slot: the catch-up finds nothing due and the slot still runs the same morning
    assert _run_loop((2026, 12, 23, 1, 30, 0), 1) == [("catch-up", "12-23 01:35:00"), ("sweep", "12-23 05:00:05")]


def test_one_failed_night_does_not_end_the_loop(monkeypatch, capsys):
    def boom(kind, **_):
        raise OSError("no process")
    monkeypatch.setattr(sj, "run_in_child", boom)
    sj._attempt(sj.SWEEP)
    assert "failed to run: OSError" in capsys.readouterr().out


def test_the_starter_is_dark_with_the_sweep_itself(monkeypatch):
    started = []
    monkeypatch.setattr(sj, "loop", lambda: started.append(threading.current_thread().name))
    monkeypatch.delenv("SCAN_SWEEP_ENABLED", raising=False)
    assert sj.start_in_jobs() is False and started == []
    monkeypatch.setenv("SCAN_SWEEP_ENABLED", "1")
    assert sj.start_in_jobs() is True
    for t in threading.enumerate():
        if t.name == "web-jobs-scan-sweep":
            t.join(10)
    assert started == ["web-jobs-scan-sweep"]


def test_the_sweep_really_runs_in_another_process(tmp_path, capfd):
    """The real program, end to end: it starts, imports the evaluator, runs the catch-up and exits 0."""
    assert sj.run_in_child(sj.CATCH_UP, timeout=120) == 0
    out = capfd.readouterr()
    assert "[scan] sweep catch-up" in out.out + out.err      # the evaluator's own line, printed by the child


def test_an_unknown_kind_and_a_stuck_child_are_reported(monkeypatch):
    assert sj.run_in_child("nonsense", timeout=120) == 2
    monkeypatch.setattr(sj, "command", lambda kind: [sys.executable, "-c", "import time; time.sleep(60)"])
    assert sj.run_in_child(sj.SWEEP, timeout=1) == -1        # killed: it never holds back the next night


def test_the_child_imports_no_app_and_no_vendor_socket():
    code = ("import sys; import api.services.screener.scan_sweep_jobs, api.jobs_main, "
            "api.services.screener.scan_evaluator; "
            "print([m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
            "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') "
            "if m in sys.modules])")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120, cwd=os.getcwd())
    assert out.stdout.strip() == "[]", (out.stdout, out.stderr)

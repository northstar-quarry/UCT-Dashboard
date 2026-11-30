"""Stage 1 of the jobs move-out (C:/uct-runs/zero-network-20261128/web_jobs_moveout_design.md): a third, NON-SERVING
"jobs" process in web, DARK until WEB_JOBS_PROCESS=1 names movable tasks. These rails hold the plumbing: dark by
default and byte-identical, one authority for where a task runs, the supervisor's start / restart / give-up / stop
inside the drain, and a jobs process that never imports api.main or a vendor socket."""
import inspect
import os
import subprocess
import sys
import threading
import time

import pytest

from api import jobs_main, serve_dual
from api.services import jobs_split as js


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tmp_path):
    monkeypatch.delenv(js.ENV_ON, raising=False)
    monkeypatch.delenv(js.ENV_MOVED, raising=False)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    js._release_for_tests()
    yield
    js._release_for_tests()


_STARTED = []


def _test_starter():
    _STARTED.append("started")


def _boom_starter():
    raise RuntimeError("cannot start")


@pytest.fixture
def movable(monkeypatch):
    monkeypatch.setattr(js, "MOVABLE", {
        "demo": ("tests.test_web_jobs_process:_test_starter", "a test task"),
        "boom": ("tests.test_web_jobs_process:_boom_starter", "a test task that fails to start"),
    })
    _STARTED.clear()


# ── dark by default ─────────────────────────────────────────────────────────────────────────────────────────────
def test_stage_1_moves_nothing():
    assert js.MOVABLE == {}


def test_unset_it_is_dark_and_the_leader_runs_everything(movable):
    assert js.enabled() is False and js.moved() == []
    assert js.leader_runs("demo") and not js.jobs_runs("demo")
    assert serve_dual.start_jobs_supervisor([]) is None


def test_moved_without_the_process_switch_is_still_dark(movable, monkeypatch):
    monkeypatch.setenv(js.ENV_MOVED, "demo")
    assert js.moved() == [] and js.leader_runs("demo")


def test_one_authority_a_task_runs_in_exactly_one_process(movable, monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, "demo, demo ,")
    assert js.moved() == ["demo"]
    assert js.jobs_runs("demo") and not js.leader_runs("demo")


def test_an_unknown_name_stays_on_the_leader_loudly(movable, monkeypatch, caplog):
    import logging
    caplog.set_level(logging.WARNING)
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, "nosuch,demo")
    assert js.moved() == ["demo"] and js.leader_runs("nosuch")
    js.moved()
    assert sum("names 'nosuch'" in r.getMessage() for r in caplog.records) == 1   # said once, not per call


def test_every_movable_starter_resolves(movable):
    for name in js.MOVABLE:
        assert callable(js.starter(name))


# ── the jobs process ────────────────────────────────────────────────────────────────────────────────────────────
def test_with_nothing_moved_the_jobs_process_exits(monkeypatch):
    assert jobs_main.run(threading.Event()) == 0


def test_the_jobs_process_starts_its_tasks_survives_a_failed_one_and_waits(movable, monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, "boom,demo")
    stop = threading.Event()
    out = []
    t = threading.Thread(target=lambda: out.append(jobs_main.run(stop)))
    t.start()
    for _ in range(100):
        if _STARTED:
            break
        time.sleep(0.02)
    assert _STARTED == ["started"] and t.is_alive()            # waiting for SIGTERM
    stop.set()
    t.join(5)
    assert out == [0]


def test_only_one_jobs_process_holds_the_lock(tmp_path):
    p = str(tmp_path / ".web-jobs.lock")
    assert js.take_lock(p) is True
    code = ("import sys; sys.path.insert(0, %r); from api.services import jobs_split as js; "
            "print(js.take_lock(%r))") % (os.getcwd(), p)
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert out.stdout.strip() == "False", out.stderr


def test_the_jobs_process_never_imports_the_app_or_a_vendor_socket():
    code = ("import sys; sys.path.insert(0, %r); import api.jobs_main; "
            "from api.services import jobs_split; "
            "bad = [m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
            "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') "
            "if m in sys.modules]; print(bad)") % os.getcwd()
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert out.stdout.strip() == "[]", (out.stdout, out.stderr)


# ── the supervisor in serve_dual ────────────────────────────────────────────────────────────────────────────────
class _FakeProc:
    def __init__(self, life_s, log):
        self.life_s, self.log, self._t0 = life_s, log, None
        self.terminated = self.killed = False

    def start(self):
        self._t0 = time.monotonic()
        self.log.append("start")

    def is_alive(self):
        return (not self.terminated and not self.killed
                and (self.life_s is None or time.monotonic() - self._t0 < self.life_s))

    def join(self, timeout=None):
        if timeout:
            time.sleep(min(timeout, 0.01))

    def terminate(self):
        self.terminated = True
        self.log.append("terminate")

    def kill(self):
        self.killed = True


class _FakeCtx:
    def __init__(self, life_s):
        self.life_s, self.log, self.procs = life_s, [], []

    def Process(self, target, name):
        p = _FakeProc(self.life_s, self.log)
        self.procs.append(p)
        return p


def test_the_supervisor_stops_the_child_at_the_first_shutdown_signal():
    signalled = []
    ctx = _FakeCtx(life_s=None)                              # lives until stopped
    sup = serve_dual.JobsSupervisor(signalled, ctx=ctx).start()
    time.sleep(0.1)
    assert ctx.log == ["start"]
    signalled.append(time.monotonic())                       # the first shutdown signal
    sup._thread.join(5)
    assert ctx.log == ["start", "terminate"]


def test_the_supervisor_restarts_with_backoff_and_gives_up(monkeypatch):
    monkeypatch.setattr(serve_dual, "JOBS_BACKOFF_S", (0.01, 0.01, 0.01))
    monkeypatch.setattr(serve_dual, "JOBS_MAX_QUICK_EXITS", 3)
    ctx = _FakeCtx(life_s=0.0)                               # exits at once, every time
    sup = serve_dual.JobsSupervisor([], ctx=ctx).start()
    sup._thread.join(5)
    assert sup.gave_up is True and ctx.log.count("start") == 3


def test_the_child_stop_fits_inside_the_graceful_drain():
    from api.services import web_roles
    assert serve_dual.JOBS_STOP_S <= web_roles.GRACEFUL_SHUTDOWN_S


def test_serve_dual_starts_the_supervisor_with_the_shared_signal_list():
    src = inspect.getsource(serve_dual.main)
    assert "jobs = start_jobs_supervisor(signalled)" in src
    assert src.count("jobs.stop(0.0)") == 2                  # both exits; never a wait after the server returns


def test_a_supervisor_started_after_the_shutdown_signal_starts_nothing():
    ctx = _FakeCtx(life_s=None)
    sup = serve_dual.JobsSupervisor([time.monotonic()], ctx=ctx).start()
    sup._thread.join(5)
    assert ctx.log == []


def test_a_jobs_process_that_cannot_take_the_lock_starts_nothing(movable, monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, "demo")
    monkeypatch.setattr(js, "take_lock", lambda path=None: False)
    assert jobs_main.run(threading.Event()) == jobs_main.EXIT_LOCK_HELD
    assert _STARTED == []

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
    monkeypatch.setattr(js, "in_jobs_process", False)
    # Not these tests' subject (test_screener_kept_in_memory): the real one would read a database every minute for the rest of the run.
    monkeypatch.setattr(jobs_main, "KEEPERS", {})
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
def test_movable_is_exactly_the_stage_2_and_stage_3_tasks():
    assert set(js.MOVABLE) == {"flow_conviction_refresh", "options_oi_market", "group_stats_build",
                               "company_news_percompany", "m1_seed_push",   # (2026-12-01) the 1m seed's member list
                               "member_list_publish",
                               "discord_chart_hot_warm",
                               "bars_continuous_audit",             # (2026-12-01) /chart's warm, renders on the volume
                               "calendar_enrichment_rewarm",        # (2026-12-01) payloads + weeks on the volume
                               "market_tide_rth_warm",              # (2026-12-08) each scope's answer on the volume
                               "theme_index_prewarm",               # (2026-12-08) each theme's base on the volume
                               "breadth_live_tip",                  # (2026-12-08) the tip + minute sample, reads on the volume
                               "company_news_fmp",                  # (2026-12-08) company_news.db only
                               "earnings_live",                     # (2026-12-10) fundamentals_tables.db only
                               "earnings_pack",                     # (2026-12-10) fundamentals_tables.db + R2 only
                               "scan_sweep",                        # (2026-12-23) scan_hits / scan_coverage rows only
                               "tweet_own_pages",                   # (2026-12-23) tweet store rows only, one shared spend
                               "support_digest",                    # (2026-12-23) auth.db rows + a Discord post and pushes
                               "split_read_scale",                  # (2026-12-24) one JSON file the read door looks at
                               "darkpool_flatfile",                 # (2026-12-25) darkpool.db rows only
                               "options_log_kept",                  # (2026-12-28) files on the volume named by one JSON
                               "screener_chart_prices",             # (2026-12-29) one file on the volume
                               "trade_alert_watch",                 # (2026-12-29) trade_alerts.db rows + Discord messages
                               "j2_excursion_catchup"}              # (2026-12-09) j2_trade_excursions rows only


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


def test_an_unknown_name_stays_on_the_leader_loudly(movable, monkeypatch):
    import logging
    records = []

    class _Keep(logging.Handler):                            # on the module's own logger: an earlier suite's logging
        def emit(self, record):                              # setup (propagate off) cannot hide the line
            records.append(record.getMessage())
    h = _Keep(logging.WARNING)
    js._log.addHandler(h)
    monkeypatch.setattr(js._log, "disabled", False)
    try:
        monkeypatch.setenv(js.ENV_ON, "1")
        monkeypatch.setenv(js.ENV_MOVED, "nosuch,demo")
        assert js.moved() == ["demo"] and js.leader_runs("nosuch")
        js.moved()
    finally:
        js._log.removeHandler(h)
    assert sum("names 'nosuch'" in m for m in records) == 1   # said once, not per call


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
    assert os.path.exists(js.gaveup_path())                  # the leader's watch reads it


def test_the_child_stop_fits_inside_the_graceful_drain():
    from api.services import web_roles
    # the supervisor sees the signal within its 0.5 s poll, then terminate -> JOBS_STOP_S -> kill -> JOBS_KILL_JOIN_S
    assert serve_dual.JOBS_STOP_S + serve_dual.JOBS_KILL_JOIN_S + 0.5 <= web_roles.GRACEFUL_SHUTDOWN_S


def test_serve_dual_starts_the_supervisor_with_the_shared_signal_list():
    src = inspect.getsource(serve_dual.main)
    assert "jobs = start_jobs_supervisor(signalled)" in src
    assert src.count("jobs.finish(signalled[0] if signalled else None)") == 2     # both exits, measured from the signal
    assert "jobs.stop(" not in src


def test_a_supervisor_started_after_the_shutdown_signal_starts_nothing():
    ctx = _FakeCtx(life_s=None)
    sup = serve_dual.JobsSupervisor([time.monotonic()], ctx=ctx).start()
    sup._thread.join(5)
    assert ctx.log == []


def test_a_jobs_process_that_cannot_take_the_lock_starts_nothing(movable, monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, "demo")
    monkeypatch.setattr(js, "take_lock", lambda path=None, wait_s=0.0: False)
    assert jobs_main.run(threading.Event()) == jobs_main.EXIT_LOCK_HELD
    assert _STARTED == []


# ══ stage 2 (review of #3480): S1 the hand-back, S2 the parent's death, S3 the join, the readers, the budget ═══════
def _on(monkeypatch, moved="demo"):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, moved)


def _holder(path):
    """A second process that holds the jobs lock until killed (a live jobs process)."""
    code = ("import sys, time; sys.path.insert(0, %r); from api.services import jobs_split as js; "
            "print(js.take_lock(%r), flush=True); time.sleep(60)") % (os.getcwd(), path)
    p = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
    assert p.stdout.readline().strip() == "True"
    return p


# ── S1: a moved task never stays off ────────────────────────────────────────────────────────────────────────────
def test_a_child_killed_five_times_hands_its_task_back_to_the_leader(movable, monkeypatch):
    _on(monkeypatch)
    monkeypatch.setattr(serve_dual, "JOBS_BACKOFF_S", (0.01, 0.01, 0.01))
    js.on_handback("demo", _test_starter)
    ctx = _FakeCtx(life_s=0.0)                               # dies at once, every time
    sup = serve_dual.JobsSupervisor([], ctx=ctx).start()
    sup._thread.join(5)
    assert sup.gave_up and ctx.log.count("start") == serve_dual.JOBS_MAX_QUICK_EXITS == 5
    assert _STARTED == [] and js.leader_runs("demo")          # the readers fall back at once; the start is the watch's
    assert js.watch_once({}) is True                          # the leader's next look
    assert _STARTED == ["started"]
    assert js.leader_runs("demo") and not js.jobs_runs("demo")
    assert js.watch_once({}) is True and _STARTED == ["started"]   # started once, not per look


def test_after_a_hand_back_no_jobs_process_runs_the_task_beside_the_leader(movable, monkeypatch):
    _on(monkeypatch)
    js.on_handback("demo", _test_starter)
    js.mark_gave_up("test")
    assert js.watch_once({}) is True and _STARTED == ["started"]
    # the leader HOLDS the lock now: another process cannot take it, even waiting
    code = ("import sys; sys.path.insert(0, %r); from api.services import jobs_split as js; "
            "print(js.take_lock(%r, wait_s=0.3))") % (os.getcwd(), js.lock_path())
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert out.stdout.strip() == "False", out.stderr
    # a jobs process started now names nothing to run, and the supervisor starts none
    assert jobs_main.run(threading.Event()) == jobs_main.EXIT_NOT_NEEDED and _STARTED == ["started"]
    ctx = _FakeCtx(life_s=None)
    serve_dual.JobsSupervisor([], ctx=ctx).start()._thread.join(5)
    assert ctx.log == []


def test_a_free_lock_is_taken_back_only_once_it_stayed_free(movable, monkeypatch):
    _on(monkeypatch)
    js.on_handback("demo", _test_starter)
    state: dict = {}
    assert js.watch_once(state, now=1000.0) is False                       # a boot or a restart backoff
    assert js.watch_once(state, now=1000.0 + js.HANDBACK_FREE_S - 1) is False
    assert _STARTED == []
    assert js.watch_once(state, now=1000.0 + js.HANDBACK_FREE_S) is True
    assert _STARTED == ["started"] and os.path.exists(js.handback_path())


def test_the_free_window_outlasts_every_restart_gap():
    assert js.HANDBACK_FREE_S >= max(serve_dual.JOBS_BACKOFF_S) + 30


def test_a_held_lock_is_never_taken_back(movable, monkeypatch):
    _on(monkeypatch)
    js.on_handback("demo", _test_starter)
    p = _holder(js.lock_path())
    try:
        state = {"free_since": 0.0}
        assert js.watch_once(state, now=1e9) is False and state["free_since"] is None   # held: the clock restarts
        assert js.take_over("test") is False                   # even asked directly
        assert _STARTED == [] and not js.handed_back()
    finally:
        p.kill()
        p.wait(10)


def test_a_jobs_child_that_finds_the_lock_held_is_not_restarted(movable, monkeypatch):
    class _HeldCtx(_FakeCtx):
        def Process(self, target, name):
            p = super().Process(target, name)
            p.exitcode = jobs_main.EXIT_LOCK_HELD
            return p
    ctx = _HeldCtx(life_s=0.0)
    sup = serve_dual.JobsSupervisor([], ctx=ctx).start()
    sup._thread.join(5)
    assert ctx.log.count("start") == 1 and sup.gave_up


def test_a_new_deploy_clears_the_hand_back(movable, monkeypatch):
    _on(monkeypatch)
    js.mark_gave_up("the last deploy")
    seen = []

    class _Sup:
        def __init__(self, signalled):
            seen.append(js.handed_back())

        def start(self):
            return self
    monkeypatch.setattr(serve_dual, "JobsSupervisor", _Sup)
    assert serve_dual.start_jobs_supervisor([]) is not None
    assert seen == [False] and js.jobs_runs("demo")


def test_the_watch_runs_only_when_a_task_is_moved(movable, monkeypatch):
    assert js.start_handback_watch() is False


def test_each_process_produces_only_its_own_side(movable, monkeypatch):
    _on(monkeypatch)
    assert not js.produces_here("demo") and js.produces_here("other")      # the leader / a follower
    monkeypatch.setattr(js, "in_jobs_process", True)
    assert js.produces_here("demo") and not js.produces_here("other")      # the jobs process


def test_main_wires_the_watch_and_the_oi_boot_warm_guard():
    import pathlib
    src = pathlib.Path("api/main.py").read_text(encoding="utf-8")
    assert "_js.start_handback_watch()" in src
    assert "_js.on_handback(_js_oim.JOB_NAME, _js_oim.start_on_leader)" in src
    assert "if not _js_w.leader_runs(_oim_w.JOB_NAME):" in src


# ── S2: the jobs process dies with its parent ──────────────────────────────────────────────────────────────────
def test_the_jobs_process_stops_when_its_parent_dies():
    import multiprocessing
    parent = multiprocessing.get_context("spawn").Process(target=time.sleep, args=(60,))
    parent.start()
    stop = threading.Event()
    jobs_main._watch_parent(stop, parent.sentinel)
    assert not stop.wait(0.3)
    parent.kill()
    assert stop.wait(10)
    parent.join(5)


def test_the_parent_watch_is_armed_before_any_task_starts(movable, monkeypatch):
    _on(monkeypatch)
    order = []
    monkeypatch.setattr(jobs_main, "_die_with_parent", lambda stop: order.append("armed"))
    monkeypatch.setattr(jobs_main, "_private_tmp", lambda: None)
    monkeypatch.setattr(js, "MOVABLE", {"demo": ("tests.test_web_jobs_process:_order_starter", "t")})
    _ORDER[:] = []
    stop = threading.Event()
    t = threading.Thread(target=lambda: jobs_main.run(stop))
    t.start()
    for _ in range(100):
        if _ORDER:
            break
        time.sleep(0.02)
    stop.set()
    t.join(5)
    assert order == ["armed"] and _ORDER == ["started"]
    assert js.in_jobs_process is True                         # its readers produce what it took


_ORDER: list = []


def _order_starter():
    _ORDER.append("started")


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="PR_SET_PDEATHSIG is Linux's")
def test_pdeathsig_is_set_on_linux():
    assert jobs_main._pdeathsig() is True


def test_pdeathsig_is_a_no_op_elsewhere():
    if not sys.platform.startswith("linux"):
        assert jobs_main._pdeathsig() is False


# ── S3: serve_dual's main waits for the child's stop, inside the drain ──────────────────────────────────────────
class _StubbornProc(_FakeProc):
    def terminate(self):
        self.log.append("terminate")                          # ignores SIGTERM


def test_finish_kills_a_child_that_outlives_its_stop(monkeypatch):
    monkeypatch.setattr(serve_dual, "JOBS_STOP_S", 0.3)
    monkeypatch.setattr(serve_dual, "JOBS_KILL_JOIN_S", 0.05)
    ctx = _FakeCtx(life_s=None)
    sup = serve_dual.JobsSupervisor([], ctx=ctx)
    sup.proc = _StubbornProc(None, ctx.log)
    sup.proc.start()
    t0 = time.monotonic()
    sup.finish(time.monotonic())
    assert sup.proc.killed and time.monotonic() - t0 < 2.0


def test_finish_waits_for_the_supervisor_s_stop_not_zero(monkeypatch):
    signalled = []
    ctx = _FakeCtx(life_s=None)
    sup = serve_dual.JobsSupervisor(signalled, ctx=ctx).start()
    time.sleep(0.1)
    signalled.append(time.monotonic())
    sup.finish(signalled[0])
    assert not sup._thread.is_alive()                         # joined, not abandoned
    assert ctx.log == ["start", "terminate"] and not ctx.procs[0].killed


def test_finish_after_the_budget_never_waits(monkeypatch):
    ctx = _FakeCtx(life_s=None)
    sup = serve_dual.JobsSupervisor([], ctx=ctx)
    t0 = time.monotonic()
    sup.finish(time.monotonic() - 100)                        # long past JOBS_STOP_S: the thread never started
    assert time.monotonic() - t0 < 0.5


# ── the readers: what the producer PERSISTS, never a second producer ─────────────────────────────────────────────
@pytest.fixture
def board(monkeypatch, tmp_path):
    from api import flow_summary as fs
    monkeypatch.setattr(fs, "_BOARD_FILE", str(tmp_path / "board.json"))
    monkeypatch.setattr(fs, "_BOARD", None)
    monkeypatch.setattr(fs, "_disk_seen_mtime", 0.0)
    computed = []

    def _compute():
        computed.append(1)
        return (time.time(), "2026-11-30", [{"ticker": "HERE"}])
    monkeypatch.setattr(fs, "_compute_board", _compute)
    monkeypatch.setattr(fs, "_kick_background_refresh", lambda: computed.append("kick"))
    return fs, computed


def _write_board(fs, at, ticker):
    import json
    with open(fs._BOARD_FILE, "w") as f:
        json.dump({"at": at, "date": "2026-11-30", "items": [{"ticker": ticker}]}, f)


def test_moved_the_board_request_reads_the_producer_s_file(board, monkeypatch):
    fs, computed = board
    _on(monkeypatch, "flow_conviction_refresh")
    monkeypatch.setattr(fs, "_BOARD", (time.time() - 90, "2026-11-30", [{"ticker": "OLD"}]))   # stale in memory
    _write_board(fs, time.time() - 5, "JOBS")
    assert fs.get_top_conviction(5)["items"] == [{"ticker": "JOBS"}]
    assert computed == []                                     # no compute, no background refresh here


def test_moved_a_quiet_producer_falls_back_to_computing_here(board, monkeypatch):
    fs, computed = board
    _on(monkeypatch, "flow_conviction_refresh")
    _write_board(fs, time.time() - fs.PRODUCER_STALE_S - 5, "DEAD")
    fs.get_top_conviction(5)
    assert computed == ["kick"]                               # served the old board, refreshing here: never a dead tile


def test_unmoved_the_board_request_is_unchanged(board, monkeypatch):
    fs, computed = board
    monkeypatch.setattr(fs, "_BOARD", (time.time() - 90, "2026-11-30", [{"ticker": "OLD"}]))
    _write_board(fs, time.time() - 5, "JOBS")
    assert fs.get_top_conviction(5)["items"] == [{"ticker": "OLD"}] and computed == ["kick"]


def _import_flow_summary(env_extra, tmp_path):
    env = {**os.environ, "DATA_DIR": str(tmp_path), "FLOW_DB_PATH": str(tmp_path / "none.db"),
           "FLOW_CONVICTION_CACHE_FILE": str(tmp_path / "b.json"), "FLOW_CONVICTION_WARMER": "1"}
    env.pop(js.ENV_ON, None)
    env.pop(js.ENV_MOVED, None)
    env.update(env_extra)
    code = "import sys; sys.path.insert(0, %r); from api import flow_summary as fs; print(fs._WARMER_STARTED)" % os.getcwd()
    return subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120, env=env)


def test_moved_the_leader_and_followers_do_not_start_the_warmer(tmp_path):
    out = _import_flow_summary({js.ENV_ON: "1", js.ENV_MOVED: "flow_conviction_refresh"}, tmp_path)
    assert out.stdout.strip().splitlines()[-1] == "False", out.stderr
    out = _import_flow_summary({}, tmp_path)
    assert out.stdout.strip().splitlines()[-1] == "True", out.stderr


@pytest.fixture
def oi_seed(tmp_path, monkeypatch):
    from api.services.options_analytics import oi_change as oic
    from api.services.options_analytics import oi_market as oim
    from api.services.research import options_screener as osc
    from tests.test_options_oi_change import Seed
    s = Seed(tmp_path)
    monkeypatch.setattr(osc, "_store_override", s.store)
    monkeypatch.setenv("OI_MARKET_PERSIST_DIR", str(tmp_path / "oim"))
    oic.reset()
    oim.reset()
    yield s
    oic.reset()
    oim.reset()


def test_moved_the_oic_market_request_never_scans_and_serves_the_persisted_lists(oi_seed, monkeypatch):
    from api.services.options_analytics import oi_market as oim
    from tests.test_options_oi_market import ready, two_days
    two_days(oi_seed)
    built = ready()                                         # the producer's build, persisted
    oim.reset()                                              # the leader: nothing held
    _on(monkeypatch, "options_oi_market")
    monkeypatch.setattr(oim, "build", lambda pair: pytest.fail("the leader scanned a moved task"))
    out = oim.market_change()
    assert out["status"] == "ok" and out["rows"] == built["rows"] and oim.builds_started == 0
    import shutil
    shutil.rmtree(os.environ["OI_MARKET_PERSIST_DIR"])
    oim.reset()
    assert oim.market_change()["status"] == "computing" and oim.builds_started == 0     # waits for the producer


def test_moved_the_jobs_process_builds_the_oic_market_lists(oi_seed, monkeypatch):
    from api.services.options_analytics import oi_market as oim
    from tests.test_options_oi_market import ready, two_days
    two_days(oi_seed)
    _on(monkeypatch, "options_oi_market")
    monkeypatch.setattr(js, "in_jobs_process", True)
    assert ready()["status"] == "ok" and oim.builds_started == 1


def test_every_movable_starter_s_import_closure_is_clean():
    mods = sorted({st.split(":")[0] for st, _ in js.MOVABLE.values()})
    code = ("import sys; sys.path.insert(0, %r); import api.jobs_main; " % os.getcwd()
            + "".join("import %s; " % m for m in mods)
            + "import api.services.research.options_screener; "
            "bad = [m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
            "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') "
            "if m in sys.modules]; print(bad)")
    env = {**os.environ, "FLOW_CONVICTION_WARMER": "0"}
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=180, env=env)
    assert out.stdout.strip().splitlines()[-1] == "[]", (out.stdout, out.stderr)


# ── the budget: the jobs interpreter is charged against the container while it runs ─────────────────────────────
def test_the_memory_ceiling_counts_the_jobs_process(movable, monkeypatch):
    from api.services import web_roles
    monkeypatch.setattr(web_roles, "_mem_limit_cache", [32 << 30])
    monkeypatch.setattr(web_roles, "LEADER_RESERVE_MB", 26624)
    monkeypatch.setattr(web_roles, "FOLLOWER_BUDGET_MB", 2048)
    monkeypatch.setattr(web_roles, "JOBS_BUDGET_MB", 1024)
    assert web_roles.memory_ceiling() == 4                  # dark: unchanged
    _on(monkeypatch)
    assert web_roles.jobs_budget_mb() == 1024
    assert web_roles.memory_ceiling() == 3                  # 1 + (32768 - 26624 - 1024) // 2048


# ══ review of #3484: G2 (one board, several writers), G1 (the OIC list never stays `computing`), followers ══════════
def test_each_board_writer_has_its_own_temp_name(board, monkeypatch):
    fs, _ = board
    seen = []
    real_replace = os.replace

    def _spy(src, dst):
        seen.append(src)
        return real_replace(src, dst)
    monkeypatch.setattr(fs.os, "replace", _spy)
    fs._persist_board((time.time(), "2026-11-30", [{"ticker": "A"}]))
    assert seen == [f"{fs._BOARD_FILE}.tmp-{os.getpid()}"]
    assert fs._load_board_from_disk()[2] == [{"ticker": "A"}]


def test_a_failed_board_write_leaves_no_temp_file_and_the_old_board(board, monkeypatch):
    fs, _ = board
    _write_board(fs, 123.0, "OLD")
    monkeypatch.setattr(fs.json, "dump", lambda *a, **k: (_ for _ in ()).throw(OSError("disk full")))
    fs._persist_board((time.time(), "2026-11-30", [{"ticker": "NEW"}]))
    assert not os.path.exists(f"{fs._BOARD_FILE}.tmp-{os.getpid()}")
    assert fs._load_board_from_disk()[2] == [{"ticker": "OLD"}]


def test_a_torn_board_file_reads_as_none_never_raises(board):
    fs, computed = board
    with open(fs._BOARD_FILE, "w") as f:
        f.write('{"at": 1700000000, "date": "2026-11-30", "items": [{"tick')
    assert fs._load_board_from_disk() is None
    assert fs._disk_board_if_newer(None) is None


def test_moved_a_follower_serves_its_stale_board_and_never_computes(board, monkeypatch):
    fs, computed = board
    _on(monkeypatch, "flow_conviction_refresh")
    monkeypatch.setattr(fs, "_is_follower", lambda: True)
    _write_board(fs, time.time() - fs.PRODUCER_STALE_S - 5, "DEAD")
    assert fs.get_top_conviction(5)["items"] == [{"ticker": "DEAD"}]
    assert computed == []                                     # only the leader falls back


def _oi_moved_leader(monkeypatch):
    from api.services.options_analytics import oi_market as oim
    _on(monkeypatch, "options_oi_market")
    monkeypatch.setattr(js, "in_jobs_process", False)
    return oim


def _pair_ready():
    from api.services.options_analytics import oi_change as oic
    oic.oi_change("AAA", wait_s=10)                           # the per-stock pair, held


def _wait_built(oim):
    for _ in range(200):
        out = oim.market_change()
        if out["status"] != "computing":
            return out
        time.sleep(0.02)
    raise AssertionError("never built")


def test_g1_a_producer_that_never_persists_is_taken_over_after_the_grace(oi_seed, monkeypatch):
    from tests.test_options_oi_market import two_days
    two_days(oi_seed)
    _pair_ready()
    oim = _oi_moved_leader(monkeypatch)
    clock = [1000.0]
    monkeypatch.setattr(oim.time, "monotonic", lambda: clock[0])
    assert oim.market_change()["status"] == "computing" and oim.builds_started == 0     # the pair appears
    clock[0] += oim.PRODUCER_GRACE_S - 1
    assert oim.market_change()["status"] == "computing" and oim.builds_started == 0     # still within the grace
    clock[0] += 1
    oim.market_change()
    assert oim.builds_started == 1                                                      # the leader builds it
    assert _wait_built(oim)["status"] == "ok"
    oim.market_change()
    assert oim.builds_started == 1                                                      # single-flight, once


def test_g1_a_jobs_side_failure_marker_ends_the_wait_at_once(oi_seed, monkeypatch):
    from tests.test_options_oi_market import two_days
    two_days(oi_seed)
    _pair_ready()
    oim = _oi_moved_leader(monkeypatch)
    from api.services.options_analytics import oi_change as oic
    pair = oic._pair(None, 0.0)
    oim._mark_jobs_failure(oim._key(pair), "RuntimeError")
    oim.market_change()
    assert oim.builds_started == 1
    assert _wait_built(oim)["status"] == "ok"


def test_g1_a_marker_for_another_pair_changes_nothing(oi_seed, monkeypatch):
    from tests.test_options_oi_market import two_days
    two_days(oi_seed)
    _pair_ready()
    oim = _oi_moved_leader(monkeypatch)
    oim._mark_jobs_failure(("1999-01-04", "1998-12-31"), "RuntimeError")
    assert oim.market_change()["status"] == "computing" and oim.builds_started == 0


def test_g1_the_jobs_process_marks_a_failed_build_and_clears_it_on_success(oi_seed, monkeypatch):
    from tests.test_options_oi_market import two_days
    from api.services.options_analytics import oi_change as oic
    from api.services.options_analytics import oi_market as oim
    two_days(oi_seed)
    _pair_ready()
    _on(monkeypatch, "options_oi_market")
    monkeypatch.setattr(js, "in_jobs_process", True)
    pair = oic._pair(None, 0.0)
    real_build = oim.build
    monkeypatch.setattr(oim, "build", lambda p: (_ for _ in ()).throw(RuntimeError("scan failed")))
    oim._build_bg(pair)
    assert oim._jobs_failed(oim._key(pair))
    monkeypatch.setattr(oim, "build", real_build)
    oim._build_bg(pair)
    assert not oim._jobs_failed(oim._key(pair)) and not os.path.exists(oim._failure_marker())


def test_g1_a_torn_failure_marker_is_not_a_failure(oi_seed, monkeypatch):
    from api.services.options_analytics import oi_market as oim
    p = oim._failure_marker()
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w") as f:
        f.write('{"session": "2026-11-3')
    assert oim._jobs_failed(("2026-11-30", "2026-11-27")) is False


def test_g1_the_grace_outlasts_the_producer_s_own_cadence():
    from api.services.options_analytics import oi_change as oic
    from api.services.options_analytics import oi_market as oim
    assert oim.PRODUCER_GRACE_S > max(oim.JOBS_FIRST_S + oim.JOBS_LOOP_S, oic.RECHECK_S)


# ══ stage 3 (2026-12-01): group_stats_build and company_news_percompany ═══════════════════════════════════════════
def test_movable_names_the_two_stage_3_starters():
    assert js.MOVABLE["group_stats_build"][0] == "api.services.group_stats:start_in_jobs"
    assert js.MOVABLE["company_news_percompany"][0] == "api.services.news.ingest:start_percompany_in_jobs"


@pytest.fixture
def gsm(monkeypatch, tmp_path):
    """group_stats with an empty state, its disk copy under tmp_path, and one real (invented) answer to write."""
    from api.services import group_stats as gs
    from tests import test_group_stats as tgs
    gs.reset_for_tests()
    monkeypatch.setattr(gs, "YIELD_S", 0.0)
    ans = tgs._fake_answer()
    yield gs, ans, tgs
    gs.reset_for_tests()


_NS = [1_700_000_000_000_000_000]


def _bump_mtime(path):
    _NS[0] += 10_000_000_000
    os.utime(path, ns=(_NS[0], _NS[0]))


def _jobs_writes(gs, ans, built_for, built_at=None):
    """What the jobs process's build writes: the disk copy, atomically, with a NEW mtime."""
    import copy
    import json
    a = copy.deepcopy(ans)
    a["built_for"] = built_for
    doc = {"v": gs.DISK_VERSION, "answer": a, "built_for": built_for,
           "built_at": time.time() if built_at is None else built_at, "lag": None}
    path = gs._disk_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path + ".w", "w", encoding="utf-8") as f:
        json.dump(doc, f)
    os.replace(path + ".w", path)
    _bump_mtime(path)
    return path


def _weekday_afternoon(tgs):
    from datetime import datetime
    return datetime(2031, 6, 4, 15, 0, tzinfo=tgs.ET)                    # busy: outside the quiet span


def test_moved_group_stats_the_reader_serves_the_jobs_file_and_picks_up_a_new_one_without_a_restart(gsm, monkeypatch):
    gs, ans, _ = gsm
    _on(monkeypatch, "group_stats_build")
    _jobs_writes(gs, ans, "2031-06-03")
    assert gs.get_group_stats("sector")["built_for"] == "2031-06-03"
    _jobs_writes(gs, ans, "2031-06-04")                                   # the jobs process's next evening
    assert gs.get_group_stats("sector")["built_for"] == "2031-06-04"
    assert gs.held_answer()[0]["built_for"] == "2031-06-04"              # the screener / agent read, too


def test_moved_group_stats_parses_only_on_a_change(gsm, monkeypatch):
    gs, ans, _ = gsm
    _on(monkeypatch, "group_stats_build")
    _jobs_writes(gs, ans, "2031-06-04")
    gs.get_group_stats("sector")
    loads = []
    real = gs._load_disk
    monkeypatch.setattr(gs, "_load_disk", lambda: loads.append(1) or real())
    for _ in range(5):
        gs.get_group_stats("sector")
    assert loads == []                                                     # one stat per call, no parse
    _jobs_writes(gs, ans, "2031-06-05")
    gs.get_group_stats("sector")
    gs.get_group_stats("sector")
    assert loads == [1]                                                    # parsed once per new file


def test_moved_group_stats_a_torn_or_missing_file_keeps_the_held_answer(gsm, monkeypatch):
    gs, ans, _ = gsm
    _on(monkeypatch, "group_stats_build")
    path = _jobs_writes(gs, ans, "2031-06-04")
    assert gs.get_group_stats("sector")["built_for"] == "2031-06-04"
    with open(path, "w", encoding="utf-8") as f:
        f.write('{"v": 1, "answer": {"status": "o')
    _bump_mtime(path)
    assert gs.get_group_stats("sector")["built_for"] == "2031-06-04"
    os.remove(path)
    assert gs.get_group_stats("sector")["built_for"] == "2031-06-04"


def test_moved_group_stats_an_earlier_evening_never_replaces_the_held_one(gsm, monkeypatch):
    gs, ans, _ = gsm
    _on(monkeypatch, "group_stats_build")
    _jobs_writes(gs, ans, "2031-06-04")
    gs.get_group_stats("sector")
    _jobs_writes(gs, ans, "2031-06-03")
    assert gs.get_group_stats("sector")["built_for"] == "2031-06-04"


def test_unmoved_group_stats_reads_its_file_once_as_before(gsm, monkeypatch):
    gs, ans, _ = gsm
    _jobs_writes(gs, ans, "2031-06-03")
    assert gs.get_group_stats("sector")["built_for"] == "2031-06-03"
    _jobs_writes(gs, ans, "2031-06-04")
    assert gs.get_group_stats("sector")["built_for"] == "2031-06-03"      # load once: as before


def test_group_stats_the_leader_tick_asks_where_the_build_runs_at_run_time(gsm, monkeypatch):
    gs, _, _ = gsm
    calls = []
    monkeypatch.setattr(gs, "scheduled_refresh", lambda: calls.append("build"))
    monkeypatch.setattr(gs, "fallback_if_due", lambda *a, **k: calls.append("fallback") or False)
    gs.leader_tick()
    assert calls == ["build"]                                             # unmoved: exactly as before
    _on(monkeypatch, "group_stats_build")
    calls.clear()
    gs.leader_tick()
    assert calls == ["fallback"]                                          # moved: never the build itself
    js.mark_gave_up("test")
    calls.clear()
    gs.leader_tick()
    assert calls == ["build"]                                             # handed back: the leader builds again


def test_moved_group_stats_the_leader_never_builds_while_the_producer_is_on_time(gsm, monkeypatch):
    gs, ans, tgs = gsm
    _on(monkeypatch, "group_stats_build")
    monkeypatch.setattr(gs, "build", lambda *a, **k: pytest.fail("the leader built a moved task"))
    gs.leader_tick()                                                      # the real tick, today's clock
    t0 = time.time()
    assert gs.fallback_if_due(tgs.EVENING, t0) is False                   # overdue, first seen: the wait starts
    _jobs_writes(gs, ans, "2031-06-04")                                   # the jobs process builds it
    assert gs.fallback_if_due(tgs.EVENING, t0 + gs.PRODUCER_GRACE_S + 1) is False
    assert gs._state["inflight"] is None


def test_g1_group_stats_the_leader_builds_once_after_the_grace_and_backs_off_after_a_failure(gsm, monkeypatch):
    gs, ans, tgs = gsm
    _on(monkeypatch, "group_stats_build")
    builds = []
    gate = threading.Event()

    def _failing_build(*a, **k):
        builds.append(1)
        gate.wait(10)
        raise RuntimeError("invented")
    monkeypatch.setattr(gs, "build", _failing_build)
    now = time.time()
    t0 = now - gs.PRODUCER_GRACE_S
    assert gs.fallback_if_due(tgs.EVENING, t0) is False                   # first seen overdue
    assert gs.fallback_if_due(_weekday_afternoon(tgs), now) is False      # never outside the quiet span
    assert gs.fallback_if_due(tgs.EVENING, t0 + gs.PRODUCER_GRACE_S - 1) is False
    assert gs.fallback_if_due(tgs.EVENING, now) is True                   # the grace is over: the leader builds
    assert gs.fallback_if_due(tgs.EVENING, now) is False                  # single-flight
    gate.set()
    for _ in range(500):
        if gs._state["inflight"] is None:
            break
        time.sleep(0.01)
    assert builds == [1] and gs._state["inflight"] is None
    assert gs.fallback_if_due(tgs.EVENING, time.time()) is False          # a failed fallback holds
    assert gs.fallback_if_due(tgs.EVENING, time.time() + gs.FALLBACK_FAIL_HOLD_S + 1) is True
    assert gs._state["inflight"] is None or gs._state["inflight"].wait(10)


def test_g1_group_stats_a_jobs_side_failure_ends_the_wait_at_once(gsm, monkeypatch):
    gs, _, tgs = gsm
    _on(monkeypatch, "group_stats_build")
    started = []
    monkeypatch.setattr(gs, "_start_job", lambda fallback=False: started.append(fallback))
    gs._mark_jobs_failure("2031-06-03", "RuntimeError")                   # another evening: nothing
    assert gs.fallback_if_due(tgs.EVENING, time.time()) is False
    gs._mark_jobs_failure("2031-06-04", "RuntimeError")
    assert gs.fallback_if_due(tgs.EVENING, time.time()) is True and started == [True]


def test_g1_group_stats_the_jobs_process_marks_a_raised_build_and_clears_it_on_success(gsm, monkeypatch):
    gs, ans, _ = gsm
    _on(monkeypatch, "group_stats_build")
    monkeypatch.setattr(js, "in_jobs_process", True)
    monkeypatch.setattr(gs, "build", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("invented")))
    assert gs._start_job().wait(10)
    key = gs.evening_key(gs.now_et())
    assert gs._jobs_failed(key)
    monkeypatch.setattr(gs, "build", lambda *a, **k: ans)
    assert gs._start_job().wait(10)
    assert not gs._jobs_failed(key) and not os.path.exists(gs._failure_marker())


def test_g1_group_stats_a_torn_failure_marker_is_not_a_failure(gsm):
    gs, _, _ = gsm
    p = gs._failure_marker()
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w") as f:
        f.write('{"for": "2031-06-0')
    assert gs._jobs_failed("2031-06-04") is False


def test_g1_group_stats_the_grace_outlasts_the_producer_s_own_cadence():
    from api.services import group_stats as gs
    tick = 30 * 60
    assert gs.PRODUCER_GRACE_S > gs.JOBS_BOOT_DELAY_S + 2 * tick + gs.FAIL_RETRY_S
    assert gs.FALLBACK_FAIL_HOLD_S > gs.FAIL_RETRY_S


@pytest.fixture
def other_builder():
    """A LIVE second process on this host, and a way to write its build marker."""
    import json
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])

    def write(gs, pid=None, host=None, age=0.0):
        p = gs._building_marker()
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            json.dump({"pid": proc.pid if pid is None else pid, "host": gs._host() if host is None else host,
                       "started": time.time() - age}, f)
    yield write
    proc.kill()
    proc.wait(10)


def test_moved_group_stats_another_process_s_build_reads_as_computing(gsm, monkeypatch, other_builder):
    gs, _, _ = gsm
    other_builder(gs)
    assert gs.get_group_stats("sector")["status"] == "not_built"          # unmoved: the marker is not read
    _on(monkeypatch, "group_stats_build")
    assert gs.get_group_stats("sector")["status"] == "computing"
    other_builder(gs, age=gs.BUILDING_MAX_S + 1)
    assert gs.get_group_stats("sector")["status"] == "not_built"          # a dead build's marker expires


def test_n1_the_jobs_tick_never_builds_beside_another_process_s_build(gsm, monkeypatch, other_builder):
    """Review of #3539, N1: the leader's G1 fallback is building when the jobs process comes back; the jobs process's
    own tick (start_in_jobs -> scheduled_refresh) must not start a second build beside it."""
    gs, _, tgs = gsm
    _on(monkeypatch, "group_stats_build")
    monkeypatch.setattr(js, "in_jobs_process", True)
    started = []
    monkeypatch.setattr(gs, "_start_job", lambda fallback=False: started.append(fallback))
    monkeypatch.setattr(gs, "now_et", lambda: tgs.EVENING)
    other_builder(gs)
    gs.scheduled_refresh()
    assert started == []                                                   # the other process builds this evening
    other_builder(gs, age=gs.BUILDING_MAX_S + 1)
    gs.scheduled_refresh()
    assert started == [False]                                              # its marker expired: this tick builds


def test_n1_a_marker_from_a_gone_container_or_a_dead_process_never_blocks_a_build(gsm, monkeypatch, other_builder):
    gs, _, tgs = gsm
    _on(monkeypatch, "group_stats_build")
    monkeypatch.setattr(js, "in_jobs_process", True)
    started = []
    monkeypatch.setattr(gs, "_start_job", lambda fallback=False: started.append(fallback))
    other_builder(gs, host="a-container-that-was-deployed-away")
    assert gs.refresh_if_due(tgs.EVENING) is True                          # a deploy mid-build leaves its marker
    monkeypatch.setattr(gs, "_pid_alive", lambda pid: False)
    other_builder(gs)
    assert gs.refresh_if_due(tgs.EVENING) is True and started == [False, False]   # a dead process's marker


@pytest.mark.skipif(os.name == "nt", reason="signal 0 is POSIX's (os.kill(pid, 0) terminates on Windows)")
def test_n1_pid_alive_tells_a_live_process_from_a_dead_one():
    from api.services import group_stats as gs
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait(30)
    assert gs._pid_alive(os.getpid()) is True and gs._pid_alive(proc.pid) is False


def test_group_stats_the_jobs_ticks_are_the_leader_s_cron():
    from datetime import datetime, timedelta
    from apscheduler.triggers.cron import CronTrigger
    from api.services import group_stats as gs
    trig = CronTrigger(hour="20-23", minute="20,50", timezone=gs.ET)
    t = datetime(2026, 3, 6, 0, 7, tzinfo=gs.ET)                           # across a DST change and a weekend
    for _ in range(400):
        want = trig.get_next_fire_time(None, t + timedelta(microseconds=1))
        assert gs.next_evening_tick(t) == want, t
        t += timedelta(minutes=37)
    assert gs.JOBS_BOOT_DELAY_S == 600


def test_main_wires_the_stage_3_ticks_and_hand_backs():
    import pathlib
    src = pathlib.Path("api/main.py").read_text(encoding="utf-8")
    assert "_scheduler.add_job(_group_stats.leader_tick," in src
    assert src.count("_group_stats.leader_tick") == 2 and "_group_stats.scheduled_refresh" not in src
    assert "_js.on_handback(_js_gs.JOB_NAME, _js_gs.start_on_leader)" in src
    assert "_js.on_handback(_js_news.PERCOMPANY_JOB, _js_news.start_percompany_on_leader)" in src


# ── company_news_percompany ─────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def news_jobs(monkeypatch):
    import api.main as main
    from api.services import market_rush as mr
    from api.services.news import ingest
    jobs = {}

    class FakeScheduler:
        def add_job(self, func, *a, **kw):
            jobs[kw.get("id")] = func

    monkeypatch.setenv("COMPANY_NEWS_INGEST_ENABLED", "1")
    monkeypatch.setattr(mr, "should_wait", lambda now, minutes: None)
    assert main.register_company_news_jobs(FakeScheduler()) is True
    swept = []
    monkeypatch.setattr(ingest, "_active_universe", lambda n, **kw: swept.append(n) or [])
    return jobs["company_news_percompany"], swept, ingest


def test_company_news_the_leader_s_job_is_the_one_body_and_skips_when_moved(news_jobs, monkeypatch):
    job, swept, ingest = news_jobs
    job()
    assert swept == [ingest.percompany_symbols()]                         # unmoved: it sweeps, as before
    _on(monkeypatch, "company_news_percompany")
    job()
    assert len(swept) == 1                                                # moved: the leader skips
    js.mark_gave_up("test")
    job()
    assert len(swept) == 2                                                # handed back: it sweeps again
    bodies = []
    monkeypatch.setattr(ingest, "percompany_sweep", lambda n=None: bodies.append(n) or "ok")
    job()
    assert bodies == [ingest.percompany_symbols()]                        # ONE body: ingest.percompany_sweep


def test_company_news_the_jobs_starter_respects_the_switch_and_runs_the_same_body(monkeypatch):
    from api.services.news import ingest

    def names():
        return [t.name for t in threading.enumerate() if t.name == "web-jobs-company-news"]
    before = len(names())
    monkeypatch.delenv("COMPANY_NEWS_INGEST_ENABLED", raising=False)
    monkeypatch.setattr(ingest, "percompany_sweep", lambda n=None: pytest.fail("swept with the switch off"))
    assert ingest.start_percompany_in_jobs() is False and len(names()) == before
    monkeypatch.setenv("COMPANY_NEWS_INGEST_ENABLED", "1")
    swept = threading.Event()
    monkeypatch.setattr(ingest, "percompany_sweep", lambda n=None: swept.set() or "ok")
    monkeypatch.setattr(ingest, "PERCOMPANY_FIRST_S", 0.0)
    assert ingest.start_percompany_in_jobs() is True
    assert swept.wait(10)


def test_company_news_the_sweep_skips_a_rush(monkeypatch):
    from api.services import market_rush as mr
    from api.services.news import ingest
    monkeypatch.setattr(mr, "should_wait", lambda now, minutes: "opening")
    monkeypatch.setattr(ingest, "_active_universe", lambda *a, **k: pytest.fail("swept during a rush"))
    assert ingest.percompany_sweep(5) == "skipped (opening rush)"


def test_company_news_the_cadence_is_the_leader_s_interval_job():
    from api.services.news import ingest
    assert ingest.PERCOMPANY_EVERY_S == 20 * 60 and ingest.PERCOMPANY_FIRST_S == 3 * 60
    import pathlib
    src = pathlib.Path("api/main.py").read_text(encoding="utf-8")
    assert "scheduler.add_job(_per_company, trigger=IntervalTrigger(minutes=20)," in src
    assert "next_run_time=_soon + timedelta(minutes=2))" in src
    assert "_soon = datetime.now(_ET) + timedelta(minutes=1)" in src


def test_company_news_the_jobs_loop_releases_the_sweep_s_sec_documents(monkeypatch):
    from api.services import sec_filings
    from api.services.news import ingest
    sec_filings._CACHE.set("sec::filings::0000000001", {"name": "INVENTED"}, 1800)
    sec_filings._CACHE.set("sec::cik_map", {"AAA": "1"}, 1800)
    monkeypatch.setenv("COMPANY_NEWS_INGEST_ENABLED", "1")
    monkeypatch.setattr(ingest, "PERCOMPANY_FIRST_S", 0.0)
    released = threading.Event()
    real = ingest.release_sweep_memory
    monkeypatch.setattr(ingest, "percompany_sweep", lambda n=None: "ok")
    monkeypatch.setattr(ingest, "release_sweep_memory", lambda: (real(), released.set())[0])
    assert ingest.start_percompany_in_jobs() is True
    assert released.wait(10)
    assert sec_filings._CACHE.get("sec::filings::0000000001") is None
    assert sec_filings._CACHE.get("sec::cik_map") == {"AAA": "1"}              # only the sweep's documents
    sec_filings._CACHE.invalidate("sec::cik_map")


def test_the_stage_3_producers_run_time_imports_are_clean_too():
    """The build and the sweep import their readers lazily, at run time: the jobs process imports those as well."""
    code = ("import sys; sys.path.insert(0, %r); import api.jobs_main; " % os.getcwd()
            + "from api.services import group_stats, cap_universe, universe_pit, group_positioning, session_calendar, "
            "scan_period, sec_filings, market_rush; "
            "from api.services.fundamentals_pit import catalog, publish, serving, v5_publish; "
            "from api.services.market_intel import price_reads; "
            "from api.services.news import ingest, store; "
            "from api.services.news.adapters import sec_news, x_news; "
            "bad = [m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
            "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') "
            "if m in sys.modules]; print(bad)")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=180,
                         env={**os.environ, "FLOW_CONVICTION_WARMER": "0"})
    assert out.stdout.strip().splitlines()[-1] == "[]", (out.stdout, out.stderr)


# ── moved by code (2026-12-08): MOVED_BY_DEFAULT and the WEB_JOBS_KEEP kill switch ──────────────────────────────────
def test_moved_by_default_names_only_movable_tasks():
    assert js.MOVED_BY_DEFAULT and set(js.MOVED_BY_DEFAULT) <= set(js.MOVABLE)


def test_moved_by_default_moves_with_the_process_switch_only(monkeypatch):
    monkeypatch.delenv(js.ENV_MOVED, raising=False)
    monkeypatch.delenv(js.ENV_KEEP, raising=False)
    monkeypatch.delenv(js.ENV_ON, raising=False)
    assert js.moved() == [] and js.leader_runs("company_news_fmp")         # dark: everything on the leader
    monkeypatch.setenv(js.ENV_ON, "1")
    assert js.moved() == list(js.MOVED_BY_DEFAULT)
    assert js.jobs_runs("company_news_fmp") and not js.leader_runs("company_news_fmp")


def test_moved_by_default_follows_the_listed_tasks_once(monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.delenv(js.ENV_KEEP, raising=False)
    monkeypatch.setenv(js.ENV_MOVED, "group_stats_build,company_news_fmp")
    listed = ["group_stats_build", "company_news_fmp"]
    assert js.moved() == listed + [n for n in js.MOVED_BY_DEFAULT if n not in listed]   # listed order first, never twice


def test_keep_holds_any_task_on_the_leader(monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, "group_stats_build")
    monkeypatch.setenv(js.ENV_KEEP, " , ".join(["group_stats_build", *js.MOVED_BY_DEFAULT]))
    assert js.moved() == []
    assert js.leader_runs("company_news_fmp") and js.leader_runs("group_stats_build")
    assert all(js.leader_runs(n) for n in js.MOVED_BY_DEFAULT)


# ── company_news_fmp ────────────────────────────────────────────────────────────────────────────────────────────
@pytest.fixture
def fmp_job(monkeypatch):
    import api.main as main
    from api.services.news import ingest
    jobs = {}

    class FakeScheduler:
        def add_job(self, func, *a, **kw):
            jobs[kw.get("id")] = func

    monkeypatch.setenv("COMPANY_NEWS_INGEST_ENABLED", "1")
    monkeypatch.delenv(js.ENV_ON, raising=False)
    monkeypatch.delenv(js.ENV_MOVED, raising=False)
    monkeypatch.delenv(js.ENV_KEEP, raising=False)
    assert main.register_company_news_jobs(FakeScheduler()) is True
    cycles = []
    monkeypatch.setattr(ingest, "run_fmp_cycle", lambda **kw: cycles.append(1) or {"mode": "t", "items": 0})
    return jobs["company_news_fmp"], cycles, ingest


def test_fmp_the_leader_s_job_is_the_one_body_and_skips_when_moved(fmp_job, monkeypatch):
    job, cycles, ingest = fmp_job
    job()
    assert cycles == [1]                                                  # process switch off: the leader polls
    monkeypatch.setenv(js.ENV_ON, "1")
    job()
    assert cycles == [1]                                                  # moved by code: the leader skips
    js.mark_gave_up("test")
    job()
    assert cycles == [1, 1]                                               # handed back: it polls again
    bodies = []
    monkeypatch.setattr(ingest, "fmp_poll", lambda: bodies.append(1) or "ok")
    job()
    assert bodies == [1]                                                  # ONE body: ingest.fmp_poll


def test_fmp_poll_never_raises(monkeypatch):
    from api.services.news import ingest

    def boom(**kw):
        raise RuntimeError("provider down")
    monkeypatch.setattr(ingest, "run_fmp_cycle", boom)
    assert ingest.fmp_poll() == "error (RuntimeError)"


def test_fmp_the_jobs_starter_respects_the_switch_and_runs_the_same_body(monkeypatch):
    from api.services.news import ingest

    def names():
        return [t.name for t in threading.enumerate() if t.name == "web-jobs-company-news-fmp"]
    before = len(names())
    monkeypatch.delenv("COMPANY_NEWS_INGEST_ENABLED", raising=False)
    monkeypatch.setattr(ingest, "fmp_poll", lambda: pytest.fail("polled with the switch off"))
    assert ingest.start_fmp_in_jobs() is False and len(names()) == before
    monkeypatch.setenv("COMPANY_NEWS_INGEST_ENABLED", "1")
    polled = threading.Event()
    monkeypatch.setattr(ingest, "fmp_poll", lambda: polled.set() or "ok")
    monkeypatch.setattr(ingest, "FMP_FIRST_S", 0.0)
    assert ingest.start_fmp_in_jobs() is True
    assert polled.wait(10)


def test_fmp_the_cadence_is_the_leader_s_interval_job(monkeypatch):
    from api.services.news import ingest
    monkeypatch.delenv("COMPANY_NEWS_POLL_MINUTES", raising=False)
    assert ingest.fmp_every_s() == 5 * 60 and ingest.FMP_FIRST_S == 60
    import pathlib
    src = pathlib.Path("api/main.py").read_text(encoding="utf-8")
    assert 'poll_min = int(os.environ.get("COMPANY_NEWS_POLL_MINUTES", "5"))' in src
    assert "scheduler.add_job(_poll, trigger=IntervalTrigger(minutes=poll_min)," in src
    assert "_js.on_handback(_js_news.FMP_JOB, _js_news.start_fmp_on_leader)" in src

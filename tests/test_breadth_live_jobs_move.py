"""The breadth live tip + minute sample off web's leader (jobs_split.MOVABLE["breadth_live_tip"], 2026-12-08).

Measured on production 2026-12-08: the 2-second tip was busy 56% of the leader's time and the minute sample took ~27 s
a run, beside every member request. These rails hold the move: the jobs process writes every read to the volume, the
leader serves that copy (payload, drill, the universes' snapshot) and never builds the whole-market read while the
producer is on time, falls back to computing only past the grace, the universes' state reaches the jobs process's
tip through the volume, and unmoved nothing changes."""
import os
import pathlib
import subprocess
import sys
import threading
import time

import numpy as np
import pytest

from api.services import breadth_live as live
from api.services import breadth_live_universes as blu
from api.services import breadth_tip
from api.services import jobs_split as js

REAL_COMPUTE = live._compute_fresh


@pytest.fixture(autouse=True)
def _clean(monkeypatch, tmp_path):
    monkeypatch.delenv(js.ENV_ON, raising=False)
    monkeypatch.delenv(js.ENV_MOVED, raising=False)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.setattr(js, "in_jobs_process", False)
    monkeypatch.setattr(live, "_live_cache", {})
    monkeypatch.setattr(live, "_adopted", {"key": None, "frame": False})
    monkeypatch.setattr(live, "LAST_FRAME", None)
    monkeypatch.setattr(blu, "_state", {})
    monkeypatch.setattr(blu, "_tip_adopted", {"key": None})
    js._release_for_tests()
    yield
    js._release_for_tests()


def _move(monkeypatch):
    monkeypatch.setenv(js.ENV_ON, "1")
    monkeypatch.setenv(js.ENV_MOVED, live.JOB_NAME)


def _as_jobs(monkeypatch, yes=True):
    monkeypatch.setattr(js, "in_jobs_process", yes)


@pytest.fixture
def market(monkeypatch):
    """A real `_compute_fresh` over a small synthetic universe (levels from `build_levels`, no anchor, no NH/NL)."""
    from api.services import breadth_nhnl_intraday as nhi
    monkeypatch.setattr(nhi, "active", lambda: False)
    rng = np.random.default_rng(7)
    tk = [f"T{i}" for i in range(40)]
    closes = 50 + np.cumsum(rng.normal(0, 1, (40, 260)), axis=1)
    vols = rng.uniform(1e5, 1e6, (40, 260))
    lv = live.build_levels(tk, closes, vols, live._ts_int(live._now_et().date()) - 86400)
    monkeypatch.setattr(live, "reference_levels", lambda *a, **k: lv)
    monkeypatch.setattr(live, "anchor_basis", lambda *a, **k: None)
    snap = {t: {"last_price": float(closes[i, -1]) * 1.01, "day_c": float(closes[i, -1]) * 1.01, "today_vol": 5e5,
                "day_open": float(closes[i, -1]), "day_high": float(closes[i, -1]) * 1.02,
                "day_low": float(closes[i, -1]) * 0.99}
            for i, t in enumerate(tk)}
    return snap


def _produce(monkeypatch, snap, now=None):
    """One read in the jobs process (its file on the volume); returns (payload, what the jobs process holds). The
    leader's own memory is left as it was."""
    leader_held = dict(live._live_cache)
    _move(monkeypatch)
    _as_jobs(monkeypatch)
    p = live._compute_fresh(now or time.time(), snap=snap, data_at=time.time() - 1)
    held = dict(live._live_cache)
    _as_jobs(monkeypatch, False)
    live._live_cache.clear()
    live._live_cache.update(leader_held)
    ns = time.time_ns()                                # a distinct mtime per write, whatever the clock's grain
    _produce.n = getattr(_produce, "n", 0) + 1
    os.utime(live.share_path(), ns=(ns, ns + _produce.n * 1000))
    return p, held


def _no_compute(monkeypatch):
    monkeypatch.setattr(live, "_compute_fresh", lambda *a, **k: pytest.fail("the leader built the live read"))


# ── the payload ─────────────────────────────────────────────────────────────────────────────────────────────────
def test_moved_the_leader_serves_the_jobs_read_and_never_computes(market, monkeypatch):
    p, _ = _produce(monkeypatch, market)
    _no_compute(monkeypatch)
    assert live.compute_live() == p
    assert live.compute_live(force=True) == p                   # a forced read takes the producer's too
    assert live.compute_live(cached_only=True) == p
    assert "members" not in live._live_cache                    # the payload's readers never unpickle the frame


def test_moved_the_leader_takes_each_new_read(market, monkeypatch):
    p1, _ = _produce(monkeypatch, market, now=time.time() - 5)
    assert live.compute_live() == p1
    market2 = {t: dict(d, last_price=d["last_price"] * 0.9, day_c=d["day_c"] * 0.9) for t, d in market.items()}
    p2, _ = _produce(monkeypatch, market2)
    _no_compute(monkeypatch)
    assert p2 != p1 and live.compute_live() == p2


def test_moved_a_quiet_producer_is_served_through_the_grace_then_computed_here(market, monkeypatch):
    monkeypatch.setattr(live, "_live_ttl", lambda now_et=None: 55)      # the session's TTL, whatever the hour
    # the longest gap a producer on time leaves: the minute sampler's cadence plus a slow pre-open compute of its own
    _produce(monkeypatch, market, now=time.time() - 75)
    _no_compute(monkeypatch)
    assert live.compute_live()["ok"] is True                    # past the TTL, inside the grace: the producer's
    live._live_cache.clear()
    monkeypatch.setattr(live, "_compute_fresh", REAL_COMPUTE)
    _produce(monkeypatch, market, now=time.time() - (55 + 60 + 5))
    built = []
    monkeypatch.setattr(live, "_compute_fresh", lambda now, **k: built.append(now) or {"ok": True, "here": True})
    assert live.compute_live() == {"ok": True, "here": True} and len(built) == 1


def test_moved_a_torn_file_keeps_what_the_leader_holds(market, monkeypatch):
    p, _ = _produce(monkeypatch, market)
    _no_compute(monkeypatch)
    assert live.compute_live() == p
    pathlib.Path(live.share_path()).write_bytes(b"\x80\x05torn")
    assert live.compute_live() == p


def test_moved_an_older_copy_never_replaces_the_leader_s_own_read(market, monkeypatch):
    _produce(monkeypatch, market, now=time.time() - 30)
    _move(monkeypatch)
    own = {"ok": True, "own": True}
    live._live_cache.update(payload=own, at=time.time() - 1)
    _no_compute(monkeypatch)
    assert live.compute_live() is own


# ── the frame: the drill and the universes' snapshot ────────────────────────────────────────────────────────────
def test_moved_the_drill_reads_the_jobs_frame(market, monkeypatch):
    _, held = _produce(monkeypatch, market)
    _no_compute(monkeypatch)
    got = live.live_drill("advancing_list")
    assert got["ok"] is True and len(got["items"]) == 40
    _as_jobs(monkeypatch)                                       # what the jobs process answers from its own memory
    live._live_cache.update(held)
    assert live.live_drill("advancing_list") == got


def test_moved_the_universes_snapshot_is_the_tip_s_never_a_second_pull(market, monkeypatch):
    _, held = _produce(monkeypatch, market)
    from api.services import massive
    monkeypatch.setattr(massive, "_get_client", lambda: pytest.fail("a second whole-market pull on the leader"))
    prices, vols, opens, highs, lows, data_at = blu._snapshot()
    assert prices == held["prices"] and vols == held["vols"] and highs == held["highs"] and lows == held["lows"]
    assert data_at == held["data_at"] and opens is None


# ── dark: nothing is written, nothing is read ───────────────────────────────────────────────────────────────────
def test_unmoved_nothing_is_written_and_a_file_is_never_read(market, monkeypatch):
    p = live._compute_fresh(time.time(), snap=market)
    assert not os.path.exists(live.share_path())
    held = dict(live._live_cache)
    _move(monkeypatch)
    _as_jobs(monkeypatch)
    live._compute_fresh(time.time() - 1000, snap=market)        # a copy on the volume from some earlier producer
    monkeypatch.delenv(js.ENV_ON)
    _as_jobs(monkeypatch, False)
    monkeypatch.setattr(live, "_live_cache", held)
    assert live.compute_live() is p                             # its own read, as before


def test_after_a_hand_back_the_leader_produces_again(market, monkeypatch):
    _produce(monkeypatch, market, now=time.time() - 10)
    js.mark_gave_up("test")
    built = []
    monkeypatch.setattr(live, "_compute_fresh", lambda now, **k: built.append(now) or {"ok": True})
    live.compute_live()
    assert built                                                # the leader is the producer again: no copy read


# ── where the two jobs run ──────────────────────────────────────────────────────────────────────────────────────
def test_the_leader_jobs_skip_while_moved_and_resume_after_a_hand_back(monkeypatch):
    ticks, samples = [], []
    monkeypatch.setattr(breadth_tip, "tick", lambda now=None: ticks.append(1))
    import api.routers.breadth_monitor as bm
    monkeypatch.setattr(bm, "sample_live_for_scheduler", lambda: samples.append(1))
    breadth_tip.leader_tick(), breadth_tip.leader_sample()
    assert (len(ticks), len(samples)) == (1, 1)                 # unmoved: as before
    _move(monkeypatch)
    breadth_tip.leader_tick(), breadth_tip.leader_sample()
    assert (len(ticks), len(samples)) == (1, 1)                 # moved: the leader skips both
    js.mark_gave_up("test")
    breadth_tip.leader_tick(), breadth_tip.leader_sample()
    assert (len(ticks), len(samples)) == (2, 2)                 # handed back: both run again


def test_the_jobs_cadence_is_the_leader_s_cron():
    from datetime import datetime, timedelta
    from apscheduler.triggers.cron import CronTrigger
    et = live._ET
    tip = CronTrigger(day_of_week="mon-fri", hour="9-15", minute="*", second="*/2", timezone=et)
    t = datetime(2026, 3, 6, 9, 29, 50, 250000, tzinfo=et)               # across the open; never on a whole second
    for _ in range(400):
        want = tip.get_next_fire_time(None, t)
        assert breadth_tip.next_boundary(t.timestamp(), breadth_tip.TICK_S) == want.timestamp(), t
        t += timedelta(seconds=1.5)
    sample = CronTrigger(day_of_week="mon-fri", hour="9-16", minute="*", timezone=et)
    t = datetime(2026, 3, 6, 8, 0, 7, tzinfo=et)                        # across a DST change and weekends
    for _ in range(900):
        nxt = datetime.fromtimestamp(breadth_tip.next_boundary(t.timestamp(), 60), et)
        fires = sample.get_next_fire_time(None, nxt) == nxt
        assert breadth_tip.sample_hours(nxt) == fires, nxt
        t += timedelta(minutes=37)


def test_the_jobs_starter_runs_the_tip_and_the_sample_on_their_own_threads(monkeypatch):
    ran = {"tick": threading.Event(), "sample": threading.Event()}
    monkeypatch.setattr(breadth_tip, "tick", lambda now=None: ran["tick"].set())
    monkeypatch.setattr(breadth_tip, "_jobs_sample", lambda: ran["sample"].set())
    monkeypatch.setattr(breadth_tip, "next_boundary", lambda now, period: now + 0.01)
    threads = breadth_tip.start_in_jobs()
    assert {t.name for t in threads} == {"web-jobs-breadth-tip", "web-jobs-breadth-sample"}
    assert ran["tick"].wait(5) and ran["sample"].wait(5)


def test_main_runs_both_jobs_through_the_leader_guards():
    src = pathlib.Path("api/main.py").read_text(encoding="utf-8")
    assert "breadth_tip.leader_tick()" in src and "breadth_tip.leader_sample()" in src
    assert "breadth_tip.tick()" not in src and "sample_live_for_scheduler()" not in src


def test_breadth_live_tip_is_movable_with_its_starter():
    assert js.MOVABLE[live.JOB_NAME][0] == "api.services.breadth_tip:start_in_jobs"
    assert breadth_tip.start_in_jobs is js.starter(live.JOB_NAME)


# ── the universes' state + anchor reach the jobs process's tip through the volume ───────────────────────────────
def test_moved_the_leader_shares_the_tip_context_and_the_jobs_process_takes_it(monkeypatch, tmp_path):
    state_path = tmp_path / "state.pkl"
    monkeypatch.setenv("BREADTH_LIVE_UNIVERSES_STATE_PATH", str(state_path))
    L = 1765000000
    st = {"L": L, "dates": [L], "members": {"us": ["AAA"]}, "levels_today": None}
    blu._save_state(st)
    import pickle
    rec = pickle.loads(state_path.read_bytes())
    rec["saved_at"] = time.time() - 30 * 3600                   # older than the boot restore accepts: still taken
    state_path.write_bytes(pickle.dumps(rec))
    ctx = {"L": "2025-12-06", "today": "2025-12-08", "universes": {"us": {"raw_s": {}, "c_s": {}, "window": []}}}
    blu._share_tip_ctx(L, ctx)
    assert not os.path.exists(blu.tip_ctx_path())               # unmoved: the leader writes nothing
    _move(monkeypatch)
    blu._share_tip_ctx(L, ctx)
    blu.adopt_tip_state()
    assert blu._state == {}                                     # the leader never adopts its own
    _as_jobs(monkeypatch)
    blu.adopt_tip_state()
    assert blu._state["value"]["L"] == L and blu._state["tip_ctx"] == ctx


def test_the_jobs_tip_and_custom_frame_ask_for_the_leader_s_state(monkeypatch):
    asked = []
    monkeypatch.setattr(blu, "adopt_tip_state", lambda: asked.append(1))
    monkeypatch.setattr(blu, "serving", lambda: True)
    blu.tip_rows({"AAA": 1.0}, {}, {})
    from api.services import breadth_custom as bc
    monkeypatch.setattr(bc, "wide_enabled", lambda: True)
    bc._universes_state()
    assert len(asked) == 2


def test_every_compute_shares_its_tip_context():
    import inspect
    assert '_share_tip_ctx(st["L"], _state["tip_ctx"])' in inspect.getsource(blu.compute)


def test_the_moved_tip_s_run_time_imports_are_clean():
    code = ("import sys; sys.path.insert(0, %r); import api.jobs_main; " % os.getcwd()
            + "import api.services.breadth_tip, api.routers.breadth_monitor; "
            "from api.services import breadth_live, breadth_live_universes, breadth_custom, breadth_minute_bars, "
            "breadth_intraday, breadth_daily_ohlc, breadth_nhnl_intraday, breadth_monitor, massive; "
            "bad = [m for m in ('api.main', 'api.massive_stream', 'api.services.bar_stream', "
            "'api.services.realtime_stream', 'api.services.ingest_runtime', 'api.services.live_chain_stream') "
            "if m in sys.modules]; print(bad)")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=180)
    assert out.stdout.strip().splitlines()[-1] == "[]", (out.stdout, out.stderr)


# ── the session path's store: the writer's health, and a new minute point read at once ──────────────────────────
def test_moved_the_store_health_is_the_writer_s(market, monkeypatch):
    from api.services import breadth_intraday as bi
    monkeypatch.setattr(bi, "_health", dict(bi._health, writes=7, last_write_at=1765000000))
    _produce(monkeypatch, market)
    monkeypatch.setattr(bi, "_health", dict(bi._health, writes=0, last_write_at=None))   # the leader writes nothing
    _no_compute(monkeypatch)
    live.compute_live()
    h = live.intraday_health()
    assert h["writes"] == 7 and h["last_write_at"] == 1765000000
    monkeypatch.delenv(js.ENV_ON)                                     # unmoved: this process's own, as before
    assert live.intraday_health()["writes"] == 0


def test_a_new_minute_point_is_read_at_once_wherever_it_was_written(monkeypatch):
    import api.routers.breadth_monitor as br
    from api.services import breadth_intraday as bi
    from api.services import breadth_monitor as svc
    from api.services.cache import cache
    monkeypatch.setattr(br, "cache", cache)
    monkeypatch.setattr(live, "compute_live", lambda force=False: {
        "ok": True, "session_date": "2099-01-03", "metrics": {}, "session_live": False})
    monkeypatch.setattr(svc, "get_history", lambda days=90: [])
    monkeypatch.setattr(svc, "derive_live_row", lambda row, recent: row)
    scans = []
    monkeypatch.setattr(bi, "session_path", lambda d, **k: scans.append("path") or {})
    monkeypatch.setattr(bi, "session_open", lambda d, **k: {})
    monkeypatch.setattr(bi, "latest_session", lambda: None)
    health = {"ok": True, "last_write_at": 100}
    monkeypatch.setattr(live, "intraday_health", lambda: dict(health))
    try:
        br._live_payload(force=False, persist=False)
        br._live_payload(force=False, persist=False)
        assert scans == ["path"]                                      # memoized between minute points
        health["last_write_at"] = 160                                 # the writer (here or the jobs process) recorded
        out = br._live_payload(force=False, persist=False)
        assert scans == ["path", "path"] and out["store"]["last_write_at"] == 160
    finally:
        for t in (100, 160):
            cache.invalidate(f"breadth_live_intraday::2099-01-03::{t}")

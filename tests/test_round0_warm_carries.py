"""Lane Q 2026-12-20: what a fresh web pod's first round of requests found still building after a deploy.

Measured with tools/post_deploy_timing.py on production (round 0 at ~+23 s and the next deploys' first rounds):
etf-index-symbols 5.6-32.5 s, positioning overview 22.3-41.0 s, breadth brief 7.9-45.8 s, nhnl/live 4.5-25.3 s.
Pinned here:
  * the nhnl / scan ETF exclusion set is cached as a LIST (a `set` is not encodable, so the cache snapshot never
    carried it) and its Polygon fetch is single-flighted (SCAN_ETF_SET_AS_LIST);
  * the positioning overview is carried across a restart with the life it has left, and its first build is
    single-flighted (POSITIONING_OVERVIEW_CARRY);
  * a boot thread builds etf-index-symbols, the positioning overview, the live breadth payload and the 260-day
    window from the start of the lifespan (BOOT_ROUND0_WARM).
"""
from __future__ import annotations

import json
import threading
import time

import pytest

from api.services import cache_snapshot as cs
from api.services import positioning_service as ps
from api.services import scan_volume as sv
from api.services.cache import TTLCache


# ── scan_etf_set ───────────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def etf_world(monkeypatch):
    shared = TTLCache()
    monkeypatch.setattr(sv, "cache", shared)
    monkeypatch.delenv("SCAN_ETF_SET_AS_LIST", raising=False)
    fetches = []
    gate = threading.Event()

    def fetch():
        fetches.append(1)
        gate.wait(2)
        out = {"SPY", "QQQ"}
        shared.set(sv._ETF_CACHE_KEY, sorted(out) if sv._etf_as_list() else out, ttl=sv._ETF_TTL)
        return out
    monkeypatch.setattr(sv, "_etf_fetch", fetch)
    return shared, fetches, gate


def test_the_etf_set_is_cached_as_a_list_and_survives_the_snapshot(tmp_path, monkeypatch):
    shared = TTLCache()
    monkeypatch.setattr(sv, "cache", shared)
    monkeypatch.delenv("SCAN_ETF_SET_AS_LIST", raising=False)

    class _Cli:
        _api_key = "k"

        def _get(self, url):
            return {"results": [{"ticker": "SPY"}, {"ticker": "BRK.B"}]} if "type=ETF&" in url else {}
    monkeypatch.setattr(sv.massive, "_get_client", lambda: _Cli())
    assert sv._etf_symbols() == {"SPY", "BRK-B"}
    assert isinstance(shared.get(sv._ETF_CACHE_KEY), list)
    path = str(tmp_path / "snap.json")
    cs.save(shared, path)
    pod = TTLCache()
    cs.restore(pod, path, priority=True)
    monkeypatch.setattr(sv, "cache", pod)
    monkeypatch.setattr(sv.massive, "_get_client", lambda: (_ for _ in ()).throw(AssertionError("refetched")))
    assert sv._etf_symbols() == {"SPY", "BRK-B"}, "the restored list must answer without a Polygon listing"


def test_concurrent_first_readers_share_one_fetch(etf_world):
    shared, fetches, gate = etf_world
    out = []
    readers = [threading.Thread(target=lambda: out.append(sv._etf_symbols())) for _ in range(4)]
    for r in readers:
        r.start()
    time.sleep(0.2)
    gate.set()
    for r in readers:
        r.join(5)
    assert out == [{"SPY", "QQQ"}] * 4 and len(fetches) == 1


def test_knob_off_caches_the_set_as_before(etf_world, monkeypatch):
    shared, fetches, gate = etf_world
    monkeypatch.setenv("SCAN_ETF_SET_AS_LIST", "0")
    gate.set()
    sv._etf_symbols()
    assert isinstance(shared.get(sv._ETF_CACHE_KEY), set)


# ── positioning overview ───────────────────────────────────────────────────────────────────────────

@pytest.fixture
def pos(monkeypatch, tmp_path):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("POSITIONING_OVERVIEW_CARRY", raising=False)
    builds = []

    def build():
        builds.append(1)
        return {"gauges": [{"k": "vix", "v": len(builds)}], "generated_at": f"b{len(builds)}"}
    monkeypatch.setattr(ps, "_build_overview", build)
    ps.clear_cache()
    yield tmp_path, builds
    ps.clear_cache()


def _new_process():
    with ps._cache_lock:
        ps._cache.clear()
        ps._refreshing.clear()
        ps._carry_tried["v"] = False
        ps._carry_hold["until"] = 0.0


def _wait_refresh(n, builds):
    for _ in range(200):
        if len(builds) >= n and not ps._refreshing:
            return
        time.sleep(0.01)


def test_a_restarted_process_answers_the_carried_overview_without_building(pos):
    tmp, builds = pos
    assert ps.overview()["generated_at"] == "b1"
    assert (tmp / ps.CARRY_FILE).exists()
    _new_process()
    assert ps.overview()["generated_at"] == "b1" and len(builds) == 1


def test_the_carried_overview_keeps_only_the_life_it_had_left(pos, monkeypatch):
    tmp, builds = pos
    monkeypatch.setenv("POSITIONING_CARRY_REFRESH_DELAY_S", "0")
    ps.overview()
    doc = json.loads((tmp / ps.CARRY_FILE).read_text())
    doc["built_at"] -= ps.CACHE_TTL_S + 60                     # built 11 min before the restart
    (tmp / ps.CARRY_FILE).write_text(json.dumps(doc))
    _new_process()
    assert ps.overview()["generated_at"] == "b1"               # served at once ...
    _wait_refresh(2, builds)
    assert len(builds) == 2                                    # ... and rebuilt behind the reader


def test_a_copy_past_the_carry_bound_is_not_adopted(pos):
    tmp, builds = pos
    ps.overview()
    doc = json.loads((tmp / ps.CARRY_FILE).read_text())
    doc["built_at"] -= ps.CARRY_MAX_AGE_S + 60
    (tmp / ps.CARRY_FILE).write_text(json.dumps(doc))
    _new_process()
    assert ps.overview()["generated_at"] == "b2" and len(builds) == 2


def test_a_clear_never_adopts_the_copy(pos):
    tmp, builds = pos
    ps.overview()
    _new_process()
    ps.clear_cache()
    assert ps.overview()["generated_at"] == "b2"


def test_knob_off_neither_writes_nor_adopts(pos, monkeypatch):
    tmp, builds = pos
    ps.overview()
    _new_process()
    monkeypatch.setenv("POSITIONING_OVERVIEW_CARRY", "0")
    assert ps.overview()["generated_at"] == "b2"
    (tmp / ps.CARRY_FILE).unlink()
    _new_process()
    ps.overview()
    assert not (tmp / ps.CARRY_FILE).exists()


def test_concurrent_first_readers_share_one_build(monkeypatch):
    ps.clear_cache()
    calls = []
    gate = threading.Event()

    def build():
        calls.append(1)
        gate.wait(2)
        return "V"
    out = []
    readers = [threading.Thread(target=lambda: out.append(ps._cached("k1", build))) for _ in range(4)]
    for r in readers:
        r.start()
    time.sleep(0.2)
    gate.set()
    for r in readers:
        r.join(5)
    ps.clear_cache()
    assert out == ["V"] * 4 and len(calls) == 1


# ── the round-0 boot warm ──────────────────────────────────────────────────────────────────────────

def test_every_round0_step_resolves_and_runs_in_order_each_on_its_own(monkeypatch):
    import api.main as m
    ran = []

    def step(label):
        def _f():
            ran.append(label)
            if label == "positioning-overview":
                raise RuntimeError("one step failing never stops the next")
        return _f
    for label in m.ROUND0_WARM_STEPS:
        assert callable(m._round0_warm_step(label))
    monkeypatch.setattr(m, "_round0_warm_step", step)
    monkeypatch.delenv("BOOT_ROUND0_WARM", raising=False)
    started = []
    real = threading.Thread

    class _T(real):
        def start(self):
            started.append(self.name)
            self.run()
    monkeypatch.setattr(threading, "Thread", _T)
    m._start_round0_warm_background()
    assert started == ["round0-warmer"]
    assert ran == list(m.ROUND0_WARM_STEPS)
    assert {"etf-index-symbols", "positioning-overview", "breadth-live", "breadth-260", "rs-rankings-body",
            "breadth-brief", "breadth-analogues"} == set(ran)


def test_knob_off_does_not_start_the_thread(monkeypatch):
    import api.main as m
    monkeypatch.setenv("BOOT_ROUND0_WARM", "0")
    started = []
    monkeypatch.setattr(threading, "Thread", lambda *a, **k: started.append(1))
    m._start_round0_warm_background()
    assert started == []


def test_the_lifespan_starts_it():
    import inspect
    import api.main as m
    assert "_start_round0_warm_background()" in inspect.getsource(m)
    src = inspect.getsource(m._round0_warm_step)
    assert "compute_live()" in src and "days=260" in src and "_etf_index_symbols_build()" in src


def test_the_cheap_steps_run_before_the_positioning_build():
    import api.main as m
    assert m.ROUND0_WARM_STEPS[-1] == "positioning-overview"


def test_a_stale_adopted_copy_waits_out_the_boot_window_before_refreshing(pos, monkeypatch):
    """2026-12-21 production: the adopted copy was past its TTL and its refresh ran at boot at 40-78% of the leader."""
    tmp, builds = pos
    monkeypatch.delenv("POSITIONING_CARRY_REFRESH_DELAY_S", raising=False)
    ps.overview()
    doc = json.loads((tmp / ps.CARRY_FILE).read_text())
    doc["built_at"] -= ps.CACHE_TTL_S + 60
    (tmp / ps.CARRY_FILE).write_text(json.dumps(doc))
    _new_process()
    for _ in range(3):
        assert ps.overview()["generated_at"] == "b1"
    time.sleep(0.1)
    assert len(builds) == 1 and not ps._refreshing, "the refresh ran inside the boot window"
    ps._carry_hold["until"] = 0.0                              # the window has passed
    assert ps.overview()["generated_at"] == "b1"
    _wait_refresh(2, builds)
    assert len(builds) == 2


def test_the_rs_rankings_body_is_made_at_boot(monkeypatch):
    """2026-12-21 first market-hours deploy: the bytes were first made at +660 s, so round 0 made them (12.5 s)."""
    import api.main as m
    from api.routers import rs_ranking
    called = []
    monkeypatch.setattr(rs_ranking, "warm_body", lambda: called.append(1) or "made")
    m._round0_warm_step("rs-rankings-body")()
    assert called == [1]
    assert m.ROUND0_WARM_STEPS.index("rs-rankings-body") < m.ROUND0_WARM_STEPS.index("positioning-overview")


def test_the_breadth_brief_is_made_at_boot_unless_the_summary_is_off(monkeypatch):
    """2026-12-21 first market-hours deploy: the brief took 19.4 s in round 0."""
    import api.main as m
    from api.routers import breadth_monitor
    from api.services import breadth_brief_writer as writer
    called = []
    monkeypatch.setattr(breadth_monitor, "latest_brief", lambda: called.append(1) or {})
    monkeypatch.setattr(writer, "enabled_for", lambda *a, **k: "on")
    m._round0_warm_step("breadth-brief")()
    assert called == [1]
    monkeypatch.setattr(writer, "enabled_for", lambda *a, **k: "off")
    m._round0_warm_step("breadth-brief")()
    assert called == [1]
    assert m.ROUND0_WARM_STEPS.index("breadth-260") < m.ROUND0_WARM_STEPS.index("breadth-brief")


def test_the_breadth_analogues_are_matched_at_boot(monkeypatch):
    """2026-12-21 first market-hours deploy: the deep analogue match took 12.2 s in round 0."""
    import api.main as m
    from api.services import breadth_analogues
    called = []
    monkeypatch.setattr(breadth_analogues, "find_deep_analogues", lambda top_n=5, live_row=None: called.append(top_n) or {})
    m._round0_warm_step("breadth-analogues")()
    assert called == [5]
    assert m.ROUND0_WARM_STEPS.index("breadth-analogues") < m.ROUND0_WARM_STEPS.index("positioning-overview")


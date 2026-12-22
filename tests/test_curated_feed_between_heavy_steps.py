"""The curated tape is re-warmed BETWEEN the warmer's heavy steps, not once a cycle (2026-12-22).

One thread runs every step. On a busy afternoon the whole cycle took longer than the feed may age, so members were served a
tape 339-368 s old (six WEDGED alerts on 2026-12-21/22). Runs the real loop for one cycle on a fake clock.
"""
from __future__ import annotations

import threading
import time
from types import SimpleNamespace

import pytest

from api import flow_worker_main as fw
from api.services import liveflow_monitor as mon

STEP = 60.0      # seconds each heavy step takes on the fake clock
SCAN = 20.0      # seconds one curated scan takes


class _Stop(BaseException):
    """Ends the loop at its own end-of-cycle sleep."""


def _one_cycle(monkeypatch, *, viewer: bool):
    """(largest age the curated entry reached, number of curated scans) over one mid-session cycle."""
    from api import flow_router, live_massive_router as lmr, live_recent_snapshot
    from api.services import flow_aggregate

    clock = {"t": 1_000_000.0}
    today = "12/22/2026"
    ck, nc = (today, 10000, "D", "recent", None, True), (today, 10000, "D", "recent", None, False)
    ages, scans = [], []

    def spend(sec):
        clock["t"] += sec
        if ck in lmr._recent_cache:
            ages.append(clock["t"] - lmr._recent_cache[ck][0])

    def warm(*, curated, **_k):
        if curated:
            scans.append(clock["t"])
            spend(SCAN)
        lmr._recent_cache[ck if curated else nc] = (clock["t"], {"alerts": []})

    cycles = {"n": 0}

    def sleep(sec):
        if sec == 10:                       # the loop's own interval: the end of a cycle
            cycles["n"] += 1
            if cycles["n"] == 2:
                raise _Stop
            ages.clear(); scans.clear()     # the first pass is the boot one: measure the second
            clock["t"] += 400               # past every step's floor, so each heavy step runs
            lmr._recent_cache[ck] = (clock["t"], {"alerts": []})

    monkeypatch.setattr(fw, "time", SimpleNamespace(time=lambda: clock["t"], sleep=sleep))
    monkeypatch.setattr(lmr, "_recent_cache", {})
    monkeypatch.setattr(lmr, "_day_stats_cache", {})
    monkeypatch.setattr(lmr, "_by_contract_cache", {})
    monkeypatch.setattr(lmr, "_today_mdyyyy", lambda: today)
    monkeypatch.setattr(lmr, "last_recent_view_ts", lambda: clock["t"] if viewer else 0.0)
    monkeypatch.setattr(lmr, "warm_recent", warm)
    for name in ("day_stats", "by_contract", "worker_history"):
        monkeypatch.setattr(lmr, name, lambda **_k: spend(STEP))
    monkeypatch.setattr(flow_router, "_get_cached_or_build", lambda *_a: spend(STEP))
    monkeypatch.setattr(flow_router, "build_aggregate", lambda *_a: spend(STEP))
    monkeypatch.setattr(flow_router, "_current_version", lambda: 1)
    monkeypatch.setattr(flow_aggregate, "alert_if_unavailable", lambda **_k: None)
    monkeypatch.setattr(live_recent_snapshot, "seed", lambda: None)
    monkeypatch.setattr(live_recent_snapshot, "save_due", lambda *_a: None)
    for var in ("MASSIVE_RECENT_WARM_ENABLED", "MASSIVE_RECENT_WARM_INTERVAL", "MASSIVE_RECENT_WARM_CURATED_FLOOR",
                "MASSIVE_RECENT_WARM_STALE", "MASSIVE_RECENT_WARM_VIEWER_WINDOW", "MASSIVE_FLOW_DATA_WARM_INTERVAL"):
        monkeypatch.delenv(var, raising=False)
    got = {}
    monkeypatch.setattr(fw, "threading", SimpleNamespace(
        Thread=lambda target, **_k: SimpleNamespace(start=lambda: got.update(loop=target)), Event=threading.Event))
    fw._start_recent_cache_warmer()
    with pytest.raises(_Stop):
        got["loop"]()
    return max(ages), len(scans)


def test_a_watched_tape_never_ages_past_the_wedge_limit_during_a_slow_cycle(monkeypatch):
    oldest, scans = _one_cycle(monkeypatch, viewer=True)
    assert oldest <= mon.CURATED_STALE_SEC, f"the tape reached {oldest:.0f}s old in one cycle"
    assert scans >= 3


def test_an_unwatched_tape_keeps_the_cheap_floor(monkeypatch):
    _, watched = _one_cycle(monkeypatch, viewer=True)
    _, idle = _one_cycle(monkeypatch, viewer=False)
    assert idle <= watched


def test_the_recovery_message_says_how_long_the_feed_was_down(monkeypatch):
    """The decision clears `wedged_since` as it recovers, so the loop must hand the text the value from before it."""
    import inspect
    src = inspect.getsource(mon._loop)
    before, after = src.index('wedged_since = curated_state.get("wedged_since")'), src.index("_curated_wedge_decision(")
    assert before < after
    state = {"fails": 3, "wedged": True, "wedged_since": 1000.0, "last_nag_at": 1000.0}
    held = state.get("wedged_since")
    state, event = mon._curated_wedge_decision(state, False, 1300.0)
    assert event == "curated_recovered" and state["wedged_since"] is None
    assert "5 min" in mon._curated_alert_text(event, {"age_sec": 3, "alerts": 9}, held, 1300.0)

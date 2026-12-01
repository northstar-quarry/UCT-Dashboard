"""The four other stale-serve refreshers ride their own BoundedRefresh lane, never a thread per symbol, and a full lane
frees the symbol's in-flight mark (so the next stale read asks again instead of being deduped forever).

Same defect class as the research snapshot / chart markers refreshes (2026-12-01 load test, tests/test_bounded_refresh.py)."""
import threading

import pytest

from api.services.bounded_refresh import BoundedRefresh


def _modules():
    from api.routers import fundamentals
    from api.services import earnings_intel, earnings_table, financial_statements
    return [
        (fundamentals, "_schedule_snapshot_refresh", "_snap_refresh_inflight"),
        (earnings_intel, "_schedule_refresh", "_refreshing"),
        (earnings_table, "_schedule_refresh", "_refresh_inflight"),
        (financial_statements, "_schedule_refresh", "_refreshing"),
    ]


@pytest.mark.parametrize("i", range(4))
def test_a_stale_read_kicks_the_lane_and_spawns_no_thread(i, monkeypatch):
    mod, fn, inflight = _modules()[i]
    lane = mod._REFRESH_LANE
    assert isinstance(lane, BoundedRefresh) and lane.workers <= 4 and lane.max_pending <= 256
    started, kicked = [], []
    monkeypatch.setattr(threading.Thread, "start", lambda self: started.append(self.name))
    monkeypatch.setattr(lane, "kick", lambda key, job: kicked.append(key) or True)
    getattr(mod, fn)("ZZTEST1")
    getattr(mod, fn)("ZZTEST2")
    assert kicked == ["ZZTEST1", "ZZTEST2"] and started == []
    getattr(mod, inflight).discard("ZZTEST1")
    getattr(mod, inflight).discard("ZZTEST2")


@pytest.mark.parametrize("i", range(4))
def test_a_full_lane_frees_the_symbol(i, monkeypatch):
    mod, fn, inflight = _modules()[i]
    monkeypatch.setattr(mod._REFRESH_LANE, "kick", lambda key, job: False)     # the lane is full: dropped
    getattr(mod, fn)("ZZFULL")
    assert "ZZFULL" not in getattr(mod, inflight)

"""The live tip (owner 2026-12-04): breadth every few seconds between the minute points, and a day that starts on time."""
from datetime import datetime
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from api.services import breadth_custom as bc
from api.services import breadth_live as live
from api.services import breadth_tip as tip
from tests.test_breadth_custom import AT_HIGH, TICKERS, _frame, _levels

ET = ZoneInfo("America/New_York")


@pytest.fixture(autouse=True)
def _stores(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_TIP_DB", str(tmp_path / "tip.db"))
    monkeypatch.setenv("BREADTH_CUSTOM_DB", str(tmp_path / "custom.db"))
    monkeypatch.delenv("BREADTH_TIP_ENABLED", raising=False)
    bc.reset()
    tip._read_memo.update(at=0.0, tip=None)
    tip._history_memo.update(at=0.0, rows=None)
    tip._first_point_done.clear()
    yield
    bc.reset()


def _payload(**kw):
    p = {"ok": True, "session_live": True, "anchored": True, "degraded": False, "session_date": "2026-12-04",
         "as_of": "2026-12-04T09:30:05-05:00", "data_as_of": None,
         "metrics": {"advancing": 10, "declining": 5, "pct_above_50sma": 61.25, "_measured": 15}}
    p.update(kw)
    return p


def test_a_tip_is_only_what_the_minute_path_would_record(monkeypatch):
    from api.services import breadth_monitor as svc
    monkeypatch.setattr(svc, "derive_live_row", lambda m, recent: dict(m, breadth_score=55.5, flag=True))
    recent = [{"date": "2026-12-03", "vix": 17.0}]
    t = tip.build(_payload(), recent, now=1_000)
    assert t["ok"] and t["session_date"] == "2026-12-04" and t["t"] == 1_000
    assert t["row"]["advancing"] == 10 and t["row"]["breadth_score"] == 55.5
    assert "vix" not in t["row"] and "_measured" not in t["row"] and "flag" not in t["row"]   # carried / private / not numbers
    assert tip.build(_payload(session_live=False), recent) is None
    assert tip.build(_payload(anchored=False), recent) is None
    assert tip.build(_payload(degraded=True), recent) is None
    assert tip.build(_payload(), [{"date": "2026-12-04"}]) is None                            # the collector wrote the day


def test_the_tip_is_shared_through_the_store_and_goes_stale():
    tip.write({"ok": True, "session_date": "2026-12-04", "t": 1, "row": {"advancing": 3}, "custom": {}})
    got = tip.read()
    assert got and got["row"] == {"advancing": 3}
    tip._read_memo.update(at=0.0, tip=None)
    import time
    assert tip.read(now=time.time() + tip.STALE_AFTER_S + 5) is None


def test_a_custom_metric_ticks_to_the_same_number_its_minute_will_store():
    lv = _levels()
    fr = _frame([101.0, 100.0, 99.0, 100.9], [101.0, 105.0, 100.0, 101.0])
    bc.save_metric("m1", "HOD", AT_HIGH)
    rules = bc.all_rules()
    assert list(rules.values()) == [AT_HIGH]
    ticked = bc.live_values(rules, fr, lv)
    bc.record_frame("2026-12-04", fr, lv, now=9_000)
    stored = bc.path(AT_HIGH, "2026-12-04")["last"]["value"]
    assert ticked[bc.rule_key(AT_HIGH)] == stored == 2          # AAA and DDD are within 0.25% of their high


def test_the_tip_reads_the_shared_snapshot_not_a_second_pull(monkeypatch):
    from api.services import massive
    seen = {}
    monkeypatch.setattr(live, "enabled", lambda: True)
    monkeypatch.setattr(massive, "get_full_market_snapshot_hl_cached",
                        lambda ttl=2.0: seen.setdefault("ttl", ttl) and {"AAA": {"last_price": 1.0}})
    monkeypatch.setattr(massive, "hl_snapshot_fetched_at", lambda: 123.0)
    monkeypatch.setattr(live, "_compute_fresh", lambda now, snap=None, data_at=None: {"snap": snap, "at": data_at})
    out = live.refresh_from_shared_snapshot(now=5.0)
    assert out == {"snap": {"AAA": {"last_price": 1.0}}, "at": 123.0}
    assert seen["ttl"] == live.TIP_SNAPSHOT_TTL_S


def test_a_read_from_before_the_bell_is_not_reused_after_it(monkeypatch):
    """Found live 2026-12-04: the 9:30:00 sample took the 9:29:55 pre-open read and the day began at 9:31."""
    import time
    monkeypatch.setattr(live, "enabled", lambda: True)
    monkeypatch.setattr(live, "_live_ttl", lambda *a: 55)
    calls = []
    monkeypatch.setattr(live, "_compute_fresh", lambda now, **k: calls.append(now) or {"ok": True, "fresh": True})
    with live._live_lock:
        live._live_cache.update(payload={"ok": True, "pre": True}, at=time.time() - 5, pre_open=True)
    monkeypatch.setattr(live, "_session_started", lambda *a: False)
    assert live.compute_live() == {"ok": True, "pre": True}                     # still before 9:30: reuse it
    monkeypatch.setattr(live, "_session_started", lambda *a: True)
    assert live.compute_live() == {"ok": True, "fresh": True} and len(calls) == 1
    with live._live_lock:
        live._live_cache.clear()


def test_the_job_runs_only_in_the_regular_session_and_obeys_its_switch(monkeypatch):
    at = lambda h, m, d=4: datetime(2026, 12, d, h, m, tzinfo=ET)            # noqa: E731 - Fri Dec 4 / Sat Dec 5
    assert not tip.in_session(at(9, 29)) and tip.in_session(at(9, 30)) and tip.in_session(at(15, 59))
    assert not tip.in_session(at(16, 0)) and not tip.in_session(at(10, 0, d=5))
    monkeypatch.setenv("BREADTH_TIP_ENABLED", "0")
    assert tip.tick() is None
    monkeypatch.setenv("BREADTH_TIP_ENABLED", "1")
    assert tip.enabled()


def test_a_tick_publishes_and_records_the_first_point_once(monkeypatch):
    from api.services import breadth_monitor as svc
    from api.routers import breadth_monitor as rm
    monkeypatch.setattr(tip, "in_session", lambda *a: True)
    monkeypatch.setattr(live, "refresh_from_shared_snapshot", lambda now=None: _payload())
    monkeypatch.setattr(svc, "get_history", lambda n: [{"date": "2026-12-03"}])
    monkeypatch.setattr(svc, "derive_live_row", lambda m, recent: dict(m))
    monkeypatch.setattr(tip, "_custom_values", lambda *a: {"abc": 4})
    sampled = []
    monkeypatch.setattr(rm, "sample_live_for_scheduler", lambda: sampled.append(1))
    from api.services import breadth_intraday as bi
    monkeypatch.setattr(bi, "_last_sample_at", lambda c, d: None)
    t1 = tip.tick(now=2_000)
    t2 = tip.tick(now=2_005)
    assert t1["custom"] == {"abc": 4} and t2["t"] == 2_005
    assert sampled == [1]                                    # the first point once, not every tick
    assert tip.read()["t"] == 2_005


def test_the_route_serves_the_tip_with_only_the_members_own_metrics(monkeypatch):
    from fastapi.testclient import TestClient
    import api.main as main
    from api.routers import breadth_monitor as rm
    mine = bc.save_metric("member-7", "HOD", AT_HIGH)
    other = {"measure": "count", "when": {"cmp": [{"field": "price"}, "<=", {"field": "day_low", "pct": 0.25}]}}
    bc.save_metric("member-8", "LOD", other)
    tip.write({"ok": True, "session_date": "2026-12-04", "t": 7, "row": {"advancing": 9},
               "custom": {bc.rule_key(AT_HIGH): 12, bc.rule_key(other): 40}})
    main.app.dependency_overrides[rm.require_paid] = lambda: {"id": "member-7", "plan": "pro"}
    try:
        got = TestClient(main.app).get("/api/breadth-monitor/live/tip").json()
        assert got["ok"] and got["row"] == {"advancing": 9} and got["custom"] == {mine["key"]: 12}
        tip._read_memo.update(at=0.0, tip=None)
        import sqlite3
        with sqlite3.connect(tip._db_path()) as c:
            c.execute("DELETE FROM tip")
        assert TestClient(main.app).get("/api/breadth-monitor/live/tip").json() == {"ok": False}
    finally:
        main.app.dependency_overrides.pop(rm.require_paid, None)


# ── (owner 2026-12-05) live updates for every universe ─────────────────────────────────────────────

def _tick_env(monkeypatch, payload, universes):
    from api.services import breadth_monitor as svc
    from api.services import breadth_intraday as bi
    from api.routers import breadth_monitor as rm
    monkeypatch.setattr(tip, "in_session", lambda *a: True)
    monkeypatch.setattr(live, "refresh_from_shared_snapshot", lambda now=None: payload)
    monkeypatch.setattr(svc, "get_history", lambda n: [{"date": "2026-12-03"}])
    monkeypatch.setattr(svc, "derive_live_row", lambda m, recent: dict(m))
    monkeypatch.setattr(tip, "_custom_values", lambda: {})
    monkeypatch.setattr(tip, "_universe_rows", lambda p: universes)
    monkeypatch.setattr(rm, "sample_live_for_scheduler", lambda: None)
    monkeypatch.setattr(bi, "_last_sample_at", lambda c, d: 1)


def test_the_tip_carries_every_reconciled_universe(monkeypatch):
    _tick_env(monkeypatch, _payload(), {"us": {"advancing": 7}, "nyse": {"advancing": 3}})
    t = tip.tick(now=3_000)
    assert t["universes"] == {"us": {"advancing": 7}, "nyse": {"advancing": 3}}
    assert tip.read()["universes"]["us"] == {"advancing": 7}


def test_a_universe_still_ticks_when_ucts_read_is_withheld(monkeypatch):
    _tick_env(monkeypatch, _payload(degraded=True), {"us": {"advancing": 7}})
    t = tip.tick(now=3_000)
    assert t["row"] == {} and t["universes"] == {"us": {"advancing": 7}}
    _tick_env(monkeypatch, _payload(degraded=True), {})
    assert tip.tick(now=3_002) is None                       # nothing to publish → nothing written

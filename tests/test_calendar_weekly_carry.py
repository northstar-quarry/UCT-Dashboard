"""The calendar's last good week survives a deploy (lane Q, 2026-12-20; on the volume since 2026-12-21).

`_WEEKLY_STALE` is a module dict, so a fresh pod started with an empty slot and the first `/api/calendar` (and
`/api/calendar/wire`, through the wire detector) paid the whole provider build plus the 30 s TBD-session resolver on
the request path: 5-40 s in round 0 of every post-deploy run on production. A good build is written to the volume
(DATA_DIR/calendar_weekly_carry.json) and a boot re-seeds the slot from it with its ORIGINAL build time. The first
version used the shared cache, an LRU of 1,000 entries that evicted the carry before the deploy (26.5 s in round 0 on
2026-12-21). These rails pin: the carry round-trips a deploy, it survives a full shared cache, the seeded week is
served without a build, a deploy never extends its life, a week from another Monday or a bad week is never seeded, a
torn file falls back to the build, and the knob restores the old path.
"""
from __future__ import annotations

import json
import time

import pytest

from api.routers import calendar as cal
from api.services.cache import TTLCache
from api.services.serve_stale import ServeStale


def _week(monday: str, sym: str = "AAPL") -> dict:
    return {"week_start": monday, "week_end": monday, "source": "live", "is_current_week": True,
            "days": {monday: {"bmo": [{"sym": sym}], "amc": [], "tbd": [], "econ": []}}}


@pytest.fixture
def fresh(monkeypatch, tmp_path):
    """A new pod: empty slot, empty shared cache, the volume at tmp_path, and a build that must not be called unless a
    test allows it."""
    monkeypatch.setattr(cal, "_WEEKLY_STALE", ServeStale("calendar_weekly", cal._WEEKLY_STALE_MAX_AGE))
    shared = TTLCache()
    monkeypatch.setattr(cal, "cache", shared)
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("CALENDAR_WEEKLY_CARRY", raising=False)
    calls = []

    def _build():
        calls.append(1)
        return _week(cal._week_dates()[0].isoformat(), "BUILT")
    monkeypatch.setattr(cal, "_build_current_week", _build)
    return tmp_path, calls


def _carry(vol, payload, built_at):
    (vol / cal._WEEKLY_CARRY_FILE).write_text(json.dumps({"payload": payload, "built_at": built_at}),
                                              encoding="utf-8")


def _new_pod(monkeypatch):
    monkeypatch.setattr(cal, "_WEEKLY_STALE", ServeStale("calendar_weekly", cal._WEEKLY_STALE_MAX_AGE))
    monkeypatch.setattr(cal, "cache", TTLCache())


def test_a_carried_week_is_served_without_a_build(fresh):
    vol, calls = fresh
    monday = cal._week_dates()[0].isoformat()
    _carry(vol, _week(monday, "CARRIED"), time.time() - 600)
    cal._seed_weekly_from_carry()
    _value, age = cal._WEEKLY_STALE.peek("current")
    assert age is not None and age >= 599, "the slot must count from the week's build, not the boot"
    out = cal._get_calendar_payload(None)       # served stale; the refresh runs behind the caller
    assert out["days"][monday]["bmo"][0]["sym"] == "CARRIED"


def test_a_good_build_round_trips_a_deploy_even_past_a_full_shared_cache(fresh, monkeypatch):
    """2026-12-21: the carry lived in the 1,000-entry LRU and was evicted before the deploy. On the volume it is not."""
    vol, calls = fresh
    monday = cal._week_dates()[0].isoformat()
    cal._carry_weekly(_week(monday, "SAVED"))
    for i in range(1200):                           # the pod's ordinary churn
        cal.cache.set(f"research_{i}", {"i": i}, ttl=600)
    _new_pod(monkeypatch)
    out = cal._get_calendar_payload(None)
    assert out["days"][monday]["bmo"][0]["sym"] == "SAVED", "the request must be served the carried week"


def test_a_deploy_never_extends_the_week_s_life(fresh):
    """Past the slot's bound the carried week is not served: the old synchronous build runs."""
    vol, calls = fresh
    monday = cal._week_dates()[0].isoformat()
    _carry(vol, _week(monday, "OLD"), time.time() - cal._WEEKLY_STALE_MAX_AGE - 60)
    out = cal._get_calendar_payload(None)
    assert calls == [1] and out["days"][monday]["bmo"][0]["sym"] == "BUILT"


def test_a_week_from_another_monday_is_never_seeded(fresh):
    vol, calls = fresh
    _carry(vol, _week("2020-01-06", "STALEWEEK"), time.time() - 60)
    cal._seed_weekly_from_carry()
    assert cal._WEEKLY_STALE.peek("current") == (None, None)
    out = cal._get_calendar_payload(None)
    assert calls == [1] and out["week_start"] != "2020-01-06"


def test_a_bad_week_is_never_seeded(fresh):
    vol, calls = fresh
    monday = cal._week_dates()[0].isoformat()
    _carry(vol, {"week_start": monday, "source": "error", "days": {}}, time.time() - 60)
    cal._seed_weekly_from_carry()
    assert cal._WEEKLY_STALE.peek("current") == (None, None)


def test_a_torn_or_missing_carry_falls_back_to_the_build(fresh):
    vol, calls = fresh
    (vol / cal._WEEKLY_CARRY_FILE).write_text("{torn", encoding="utf-8")
    cal._seed_weekly_from_carry()
    assert cal._WEEKLY_STALE.peek("current") == (None, None)
    (vol / cal._WEEKLY_CARRY_FILE).unlink()
    out = cal._get_calendar_payload(None)
    assert calls == [1] and out["source"] == "live"


def test_the_knob_off_is_the_old_path(fresh, monkeypatch):
    vol, calls = fresh
    monkeypatch.setenv("CALENDAR_WEEKLY_CARRY", "0")
    monday = cal._week_dates()[0].isoformat()
    _carry(vol, _week(monday, "CARRIED"), time.time() - 60)
    out = cal._get_calendar_payload(None)
    assert calls == [1] and out["days"][monday]["bmo"][0]["sym"] == "BUILT"
    (vol / cal._WEEKLY_CARRY_FILE).unlink()
    cal._carry_weekly(_week(monday))
    assert not (vol / cal._WEEKLY_CARRY_FILE).exists(), "knob off must not write the carry"


def test_every_good_build_is_carried():
    """Source rail: the carry is written where the good week is persisted, so a degraded or empty build never is."""
    import inspect
    src = inspect.getsource(cal._build_current_week)
    i = src.index("if good:\n        _persist_week(week_dates[0], result)")
    assert "_carry_weekly(result)" in src[i:i + 120]
    assert "_seed_weekly_from_carry()" in inspect.getsource(cal._get_calendar_payload)


# ── the week's coverage report survives the deploy with it (2026-12-22: one false 0% alert per deploy) ──
def _report(today: str) -> dict:
    return {"today": today, "days": {today: {"served": 9, "schedule_only": 4}}}


def test_the_coverage_report_is_read_back_after_a_deploy(fresh, monkeypatch):
    today = cal._today_et().isoformat()
    monkeypatch.setattr(cal, "_LAST_LIVE_COVERAGE", _report(today))
    cal._carry_weekly(_week(cal._week_dates()[0].isoformat()))
    monkeypatch.setattr(cal, "_LAST_LIVE_COVERAGE", {})          # the new process
    assert cal.live_coverage_report()["days"][today] == {"served": 9, "schedule_only": 4}


def test_a_build_whose_merge_never_ran_still_reads_as_no_report(fresh, monkeypatch):
    monkeypatch.setattr(cal, "_LAST_LIVE_COVERAGE", {})
    cal._carry_weekly(_week(cal._week_dates()[0].isoformat()))
    assert cal.live_coverage_report() == {}


def test_yesterdays_coverage_report_is_not_todays(fresh, monkeypatch):
    monkeypatch.setattr(cal, "_LAST_LIVE_COVERAGE", _report("2020-01-02"))
    cal._carry_weekly(_week(cal._week_dates()[0].isoformat()))
    monkeypatch.setattr(cal, "_LAST_LIVE_COVERAGE", {})
    assert cal.live_coverage_report() == {}

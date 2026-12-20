"""The calendar's last good week survives a deploy (lane Q, 2026-12-20).

`_WEEKLY_STALE` is a module dict, so a fresh pod started with an empty slot and the first `/api/calendar` (and
`/api/calendar/wire`, through the wire detector) paid the whole provider build plus the 30 s TBD-session resolver on
the request path: 5-40 s in round 0 of every post-deploy run on production. A good build is now also written to the
SHARED cache (which `cache_snapshot` carries with the life it has left) and a boot re-seeds the slot from it with its
ORIGINAL build time. These rails pin: the carry round-trips a deploy, the seeded week is served without a build, a
deploy never extends its life, a week from another Monday is never seeded, and the knob restores the old path.
"""
from __future__ import annotations

import time

import pytest

from api.routers import calendar as cal
from api.services import cache_snapshot as cs
from api.services.cache import TTLCache
from api.services.serve_stale import ServeStale


def _week(monday: str, sym: str = "AAPL") -> dict:
    return {"week_start": monday, "week_end": monday, "source": "live", "is_current_week": True,
            "days": {monday: {"bmo": [{"sym": sym}], "amc": [], "tbd": [], "econ": []}}}


@pytest.fixture
def fresh(monkeypatch):
    """A new pod: empty slot, empty shared cache, and a build that must not be called unless a test allows it."""
    monkeypatch.setattr(cal, "_WEEKLY_STALE", ServeStale("calendar_weekly", cal._WEEKLY_STALE_MAX_AGE))
    shared = TTLCache()
    monkeypatch.setattr(cal, "cache", shared)
    monkeypatch.delenv("CALENDAR_WEEKLY_CARRY", raising=False)
    calls = []

    def _build():
        calls.append(1)
        return _week(cal._week_dates()[0].isoformat(), "BUILT")
    monkeypatch.setattr(cal, "_build_current_week", _build)
    return shared, calls


def _carry(shared, payload, built_at):
    shared.set(cal._WEEKLY_CARRY_KEY, {"payload": payload, "built_at": built_at},
               ttl=max(1.0, cal._WEEKLY_STALE_MAX_AGE - (time.time() - built_at)))


def test_a_carried_week_is_served_without_a_build(fresh):
    shared, calls = fresh
    monday = cal._week_dates()[0].isoformat()
    _carry(shared, _week(monday, "CARRIED"), time.time() - 600)
    cal._seed_weekly_from_carry()
    _value, age = cal._WEEKLY_STALE.peek("current")
    assert age is not None and age >= 599, "the slot must count from the week's build, not the boot"
    out = cal._get_calendar_payload(None)       # served stale; the refresh runs behind the caller
    assert out["days"][monday]["bmo"][0]["sym"] == "CARRIED"


def test_a_deploy_never_extends_the_week_s_life(fresh):
    """Past the slot's bound the carried week is not served: the old synchronous build runs."""
    shared, calls = fresh
    monday = cal._week_dates()[0].isoformat()
    _carry(shared, _week(monday, "OLD"), time.time() - cal._WEEKLY_STALE_MAX_AGE - 60)
    out = cal._get_calendar_payload(None)
    assert calls == [1] and out["days"][monday]["bmo"][0]["sym"] == "BUILT"


def test_a_week_from_another_monday_is_never_seeded(fresh):
    shared, calls = fresh
    _carry(shared, _week("2020-01-06", "STALEWEEK"), time.time() - 60)
    cal._seed_weekly_from_carry()
    assert cal._WEEKLY_STALE.peek("current") == (None, None)
    out = cal._get_calendar_payload(None)
    assert calls == [1] and out["week_start"] != "2020-01-06"


def test_a_bad_week_is_never_seeded(fresh):
    shared, calls = fresh
    monday = cal._week_dates()[0].isoformat()
    _carry(shared, {"week_start": monday, "source": "error", "days": {}}, time.time() - 60)
    cal._seed_weekly_from_carry()
    assert cal._WEEKLY_STALE.peek("current") == (None, None)


def test_the_knob_off_is_the_old_path(fresh, monkeypatch):
    shared, calls = fresh
    monkeypatch.setenv("CALENDAR_WEEKLY_CARRY", "0")
    monday = cal._week_dates()[0].isoformat()
    _carry(shared, _week(monday, "CARRIED"), time.time() - 60)
    out = cal._get_calendar_payload(None)
    assert calls == [1] and out["days"][monday]["bmo"][0]["sym"] == "BUILT"
    shared.invalidate(cal._WEEKLY_CARRY_KEY)
    cal._carry_weekly(_week(monday))
    assert shared.get(cal._WEEKLY_CARRY_KEY) is None, "knob off must not write the carry"


def test_a_good_build_writes_the_carry_and_it_survives_the_snapshot(fresh, tmp_path):
    shared, _calls = fresh
    monday = cal._week_dates()[0].isoformat()
    cal._carry_weekly(_week(monday, "SAVED"))
    carried = shared.get(cal._WEEKLY_CARRY_KEY)
    assert carried["payload"]["days"][monday]["bmo"][0]["sym"] == "SAVED"
    (_k, _v, expires_at), = [r for r in shared.items_with_expiry() if r[0] == cal._WEEKLY_CARRY_KEY]
    assert expires_at - time.time() <= cal._WEEKLY_STALE_MAX_AGE + 1
    path = str(tmp_path / "snap.json")
    cs.save(shared, path)
    pod = TTLCache()
    cs.restore(pod, path, priority=True)
    got = pod.get(cal._WEEKLY_CARRY_KEY)
    assert got is not None and got["payload"]["week_start"] == monday, "the carry did not survive the snapshot"


def test_every_good_build_is_carried():
    """Source rail: the carry is written where the good week is persisted, so a degraded or empty build never is."""
    import inspect
    src = inspect.getsource(cal._build_current_week)
    i = src.index("if good:\n        _persist_week(week_dates[0], result)")
    assert "_carry_weekly(result)" in src[i:i + 120]
    assert "_seed_weekly_from_carry()" in inspect.getsource(cal._get_calendar_payload)

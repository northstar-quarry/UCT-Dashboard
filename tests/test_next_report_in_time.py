"""The next report day is known at once; its session is not worth a half-minute wait (33 s live, 2026-12-28)."""
from __future__ import annotations

import time

import pytest

from api.routers import calendar as C
from api.services.cache import cache

DAY = {"amc": [{"sym": "ZZZT", "date_est": True}], "bmo": [], "tbd": []}


@pytest.fixture(autouse=True)
def _world(monkeypatch):
    from api.services import earnings_table
    monkeypatch.setattr(earnings_table, "_next_report_date", lambda s, **k: "2027-01-27")
    monkeypatch.setattr(C, "_held_as_confirmed", lambda s, d: False)
    cache.invalidate("calendar_next_report_ZZZT")
    yield
    cache.invalidate("calendar_next_report_ZZZT")


def test_a_week_already_there_gives_the_session(monkeypatch):
    monkeypatch.setattr(C, "_days_for_date", lambda d: DAY)
    assert C.get_next_report("zzzt", user={}) == {"sym": "ZZZT", "date": "2027-01-27", "timing": "amc", "date_est": True}


def test_a_cold_week_is_not_waited_for_and_is_asked_again(monkeypatch):
    monkeypatch.setattr(C, "_NEXT_REPORT_SESSION_WAIT_S", 0.05)
    monkeypatch.setattr(C, "_days_for_date", lambda d: time.sleep(0.6) or DAY)
    kept = {}
    monkeypatch.setattr(C.cache, "set", lambda k, v, ttl: kept.update({k: ttl}))
    t = time.monotonic()
    got = C.get_next_report("ZZZT", user={})
    assert time.monotonic() - t < 0.5
    assert got == {"sym": "ZZZT", "date": "2027-01-27", "timing": None, "date_est": True}
    assert kept["calendar_next_report_ZZZT"] == 60

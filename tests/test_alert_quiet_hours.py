"""Quiet hours on the member's routing rule (Settings > Notifications, owner's pick B, 2026-12-06).

During the window (US/Eastern wall clock) push and email are held back; the fire is still RECORDED and the
in-app copy and webhooks still go. Every delivery path already filters through `Rule.channels_allowed()`,
so that is the one place the window is applied."""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routers import alert_outbound as rx
from api.services.alert_taxonomy import db as _db
from api.services.alert_taxonomy import routing_rule as rr

ET = ZoneInfo("America/New_York")


def at(h, m=0):
    return datetime(2026, 12, 7, h, m, tzinfo=ET).timestamp()


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(_db, "DB_PATH", str(tmp_path / "alert_taxonomy.db"))
    monkeypatch.setenv(rr.FLAG, "1")


def test_no_quiet_hours_by_default():
    r = rr.get("u1")
    assert r.quiet_start is None and r.quiet_end is None
    assert r.channels_allowed(now=at(3)) == frozenset({"email", "push", "webhook"})


def test_overnight_window_holds_push_and_email_keeps_webhook():
    r = rr.set_quiet_hours("u1", 20 * 60, 7 * 60)
    for t in (at(20), at(23, 30), at(2), at(6, 59)):
        assert r.channels_allowed(now=t) == frozenset({"webhook"}), t
    for t in (at(7), at(9, 30), at(19, 59)):
        assert r.channels_allowed(now=t) == frozenset({"email", "push", "webhook"}), t


def test_same_day_window():
    r = rr.set_quiet_hours("u1", 12 * 60, 13 * 60)
    assert r.in_quiet_hours(now=at(12, 30))
    assert not r.in_quiet_hours(now=at(13))
    assert not r.in_quiet_hours(now=at(11, 59))


def test_equal_start_and_end_is_no_window():
    assert not rr.set_quiet_hours("u1", 600, 600).in_quiet_hours(now=at(10))


def test_channels_the_member_turned_off_stay_off_outside_the_window():
    rr.set_channels("u1", email=False)
    r = rr.set_quiet_hours("u1", 20 * 60, 7 * 60)
    assert r.channels_allowed(now=at(12)) == frozenset({"push", "webhook"})


def test_persisted_and_cleared():
    rr.set_quiet_hours("u1", 1260, 420)
    assert (rr.get("u1").quiet_start, rr.get("u1").quiet_end) == (1260, 420)
    rr.set_quiet_hours("u1", None, None)
    assert rr.get("u1").quiet_start is None


def test_suspend_and_channels_keep_quiet_hours():
    rr.set_quiet_hours("u1", 1260, 420)
    rr.suspend("u1"); rr.resume("u1"); rr.set_channels("u1", push=False)
    assert (rr.get("u1").quiet_start, rr.get("u1").quiet_end) == (1260, 420)


@pytest.mark.parametrize("s,e", [(-1, 10), (10, 1440), (10, None), (None, 10)])
def test_bad_values_refused(s, e):
    with pytest.raises(ValueError):
        rr.set_quiet_hours("u1", s, e)


def test_a_table_from_before_quiet_hours_gains_the_columns(tmp_path, monkeypatch):
    import sqlite3
    p = str(tmp_path / "old.db")
    c = sqlite3.connect(p)
    c.execute("CREATE TABLE alert_routing_rule (user_id TEXT PRIMARY KEY, email INTEGER NOT NULL DEFAULT 1,"
              " push INTEGER NOT NULL DEFAULT 1, webhook INTEGER NOT NULL DEFAULT 1, suspended_at REAL,"
              " updated_at REAL NOT NULL)")
    c.execute("INSERT INTO alert_routing_rule VALUES ('u9', 1, 0, 1, NULL, 0)")
    c.commit(); c.close()
    r = rr.get("u9", db_path=p)
    assert r.push is False and r.quiet_start is None
    assert rr.set_quiet_hours("u9", 60, 120, db_path=p).quiet_end == 120


def test_route_sets_and_reports_quiet_hours(monkeypatch):
    app = FastAPI(); app.include_router(rx.router)
    app.dependency_overrides[rx.require_paid] = lambda: {"id": "u1"}
    c = TestClient(app)
    r = c.put("/api/alerts/routing/quiet", json={"start": 1260, "end": 420})
    assert r.status_code == 200 and r.json()["quiet_start"] == 1260 and "quiet_now" in r.json()
    assert c.get("/api/alerts/routing").json()["quiet_end"] == 420
    assert c.put("/api/alerts/routing/quiet", json={"start": 5000, "end": 1}).status_code == 400
    assert c.put("/api/alerts/routing/quiet", json={"start": None, "end": None}).json()["quiet_start"] is None

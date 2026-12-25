"""The header's BMO / AMC: a session weeks out that contradicts the company's own last report is not said."""
from __future__ import annotations

from datetime import date, timedelta

import pytest

from api.routers import calendar as route
from api.services.wire import store


@pytest.fixture
def held(monkeypatch, tmp_path):
    monkeypatch.setattr(store, "_DB_PATH", str(tmp_path / "wire.db"))
    monkeypatch.setattr(store, "_INITED", False)
    store._init_db()
    with store._connect() as conn:
        conn.executemany("INSERT INTO wire_prints (market_date, sym, timing, first_seen_at) VALUES (?,?,?,1.0)", [
            ("2026-07-14", "JPM", "amc"), ("2026-10-13", "JPM", "bmo"), ("2026-10-29", "AAPL", "amc"), ("2026-10-28", "TBD", "tbd")])
    this = date(2026, 12, 21)
    weeks = {}
    monkeypatch.setattr(route, "_week_dates", lambda: [this + timedelta(days=i) for i in range(5)])
    monkeypatch.setattr(route.cache, "get", weeks.get)
    return weeks


def week(ds, **buckets):
    return {"days": {ds: {k: [{"sym": s} for s in v] for k, v in buckets.items()}}}


def test_a_session_that_contradicts_the_last_report_is_not_said(held):
    held["calendar_week_2027-01-11"] = week("2027-01-14", amc=["JPM", "AAPL", "NEW", "TBD"])
    assert route.cached_report_session("JPM", "2027-01-14") is None
    assert route.cached_report_session("AAPL", "2027-01-14") == "amc"
    assert route.cached_report_session("NEW", "2027-01-14") == "amc", "nothing recorded: the calendar's word stands"
    assert route.cached_report_session("TBD", "2027-01-14") == "amc"


def test_this_weeks_session_stands(held):
    held["calendar_weekly"] = week("2026-12-23", amc=["JPM"])
    assert route.cached_report_session("JPM", "2026-12-23") == "amc"


def test_the_newest_earlier_report_answers_and_a_broken_store_costs_nothing(held, monkeypatch):
    assert store.last_timing("jpm", "2027-01-14") == "bmo"
    assert store.last_timing("JPM", "2026-10-13") == "amc"
    monkeypatch.setattr(store, "_connect", lambda: (_ for _ in ()).throw(RuntimeError("locked")))
    assert store.last_timing("JPM", "2027-01-14") is None

"""A ticker that changed hands: no return reads across the change (BNY read +1,293% on the year in PEER, 2026-12-24)."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

import pytest

from api.services import watchlist_performance as wp


def _bars(days: int, change: date, old: float, new: float) -> list[dict]:
    out, d = [], date.today() - timedelta(days=days)
    while d <= date.today():
        t = datetime(d.year, d.month, d.day, 5, tzinfo=timezone.utc).timestamp() * 1000
        out.append({"t": t, "c": new if d >= change else old})
        d += timedelta(days=1)
    return out


@pytest.fixture
def held(monkeypatch):
    change = date.today() - timedelta(days=40)
    monkeypatch.setattr(wp, "get_agg_bars", lambda *_a: _bars(400, change, 10.0, 140.0))
    monkeypatch.setattr(wp, "_starts", {"at": 0.0, "map": {}})
    from api.services import scan_period
    starts: dict = {}
    monkeypatch.setattr(scan_period, "_held_reuse_map", lambda: starts)
    return starts, int(change.strftime("%Y%m%d"))


def test_periods_before_the_present_company_are_not_known(held):
    starts, day = held
    starts["BNY"] = day
    got = wp._fetch_ticker_returns("BNY")
    assert got["1w"] == 0.0 and got["1m"] == 0.0 and got["30d"] == 0.0
    assert got["3m"] is None and got["60d"] is None and got["90d"] is None
    assert got["refs"]["30d"] == 140.0 and got["refs"]["90d"] is None
    if (date.today() - timedelta(days=40)).year == date.today().year:
        assert got["ytd"] is None


def test_a_ticker_that_never_changed_hands_reads_as_before(held):
    starts, _day = held
    before = wp._fetch_ticker_returns("AAPL")
    starts["AAPL"] = 19801212
    wp._starts["at"] = 0.0
    assert wp._fetch_ticker_returns("AAPL") == before and before["90d"] == 1300.0


def test_an_unreadable_map_changes_nothing(held, monkeypatch):
    from api.services import scan_period
    monkeypatch.setattr(scan_period, "_held_reuse_map", lambda: (_ for _ in ()).throw(OSError("gone")))
    assert wp._fetch_ticker_returns("BNY")["90d"] == 1300.0

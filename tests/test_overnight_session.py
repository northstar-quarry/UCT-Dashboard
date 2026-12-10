"""The overnight-session rule (api/services/overnight_session.py) against the case list it shares with the client
mirror, and the overnight bars tier (api/services/overnight_bars.py, GET /api/overnight-bars/{ticker})."""
from __future__ import annotations

import json
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from api.services import overnight_bars, overnight_session

ET = ZoneInfo("America/New_York")
CASES = json.loads((Path(__file__).parent / "fixtures" / "overnight_session_cases.json").read_text(encoding="utf-8"))


def _ts(wall: str) -> int:
    return int(datetime.fromisoformat(wall).replace(tzinfo=ET).timestamp())


@pytest.mark.parametrize("wall,day", CASES["inside"])
def test_inside_and_its_trading_day(wall, day):
    assert overnight_session.inside(_ts(wall)) is True
    assert overnight_session.trade_date(_ts(wall)).isoformat() == day


@pytest.mark.parametrize("wall", CASES["outside"])
def test_outside(wall):
    assert overnight_session.inside(_ts(wall)) is False
    assert overnight_session.trade_date(_ts(wall)).isoformat() == wall[:10]   # its own calendar date


def test_the_case_list_covers_both_answers_and_the_roll():
    """A list that held one answer only, or no evening case, would pass any rule."""
    assert len(CASES["inside"]) >= 10 and len(CASES["outside"]) >= 10
    assert any(w[:10] != d for w, d in CASES["inside"])       # an evening that belongs to the next day
    assert any(w[:10] == d for w, d in CASES["inside"])       # an early morning that belongs to its own


def test_bounds_and_recent_days():
    assert overnight_session.bounds(date(2026, 12, 7)) == (_ts("2026-12-06T20:00"), _ts("2026-12-07T04:00"))
    assert overnight_session.bounds(date(2026, 12, 12)) is None          # a Saturday
    assert overnight_session.bounds(date(2026, 12, 25)) is None          # a holiday
    # Wednesday 22:17: the session in progress is Thursday's and is counted; Friday's has not begun
    got = overnight_session.recent_days(_ts("2026-12-09T22:17"), 3)
    assert got == [date(2026, 12, 8), date(2026, 12, 9), date(2026, 12, 10)]
    # Saturday: the newest is Friday's (it ended Friday 04:00); the weekend adds none
    assert overnight_session.recent_days(_ts("2026-12-12T12:00"), 2) == [date(2026, 12, 10), date(2026, 12, 11)]


# ── the bars tier ─────────────────────────────────────────────────────────────────────────────

NOW = _ts("2026-12-09T22:17")


def _bar(wall, c=10.0):
    return {"t": _ts(wall), "o": c, "h": c, "l": c, "c": c, "v": 100}


@pytest.fixture
def vendor(monkeypatch):
    """A vendor that answers a trading-day range the way the real one does: from 21:00 the evening before the
    first day to 20:00 of the last, every session (regular and extended bars included)."""
    from api.services import bars_fetch
    from api.services.cache import cache
    calls = []
    rows = [_bar("2026-12-07T21:00"), _bar("2026-12-08T03:55"), _bar("2026-12-08T04:00"), _bar("2026-12-08T10:00"),
            _bar("2026-12-08T19:55"), _bar("2026-12-08T21:00"), _bar("2026-12-09T03:55"), _bar("2026-12-09T09:30"),
            _bar("2026-12-09T21:00", 11.0), _bar("2026-12-09T22:15", 12.0)]

    def fake(ticker, tf, frm, to, raise_errors=False, facts=None):
        calls.append((ticker, tf, frm, to))
        lo = _ts(f"{frm}T00:00") - 3 * 3600                 # 21:00 the evening before `frm`
        hi = _ts(f"{to}T20:00")
        return [dict(r) for r in rows if lo <= r["t"] < hi]

    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", fake)
    cache.delete_prefix("overnight_")
    yield calls
    cache.delete_prefix("overnight_")


def _walls(bars):
    return [datetime.fromtimestamp(b["t"], ET).strftime("%m-%d %H:%M") for b in bars]


def test_only_overnight_rows_come_back(vendor):
    out = overnight_bars.get("NVDA", "5", sessions=3, now=NOW)
    assert _walls(out["bars"]) == ["12-07 21:00", "12-08 03:55", "12-08 21:00", "12-09 03:55",
                                   "12-09 21:00", "12-09 22:15"]
    assert out["live"] is True and out["trade_date"] == "2026-12-10"
    assert out["sessions"] == ["2026-12-08", "2026-12-09", "2026-12-10"]
    # asked by TRADING day: the session in progress is under tomorrow's date
    assert ("NVDA", "5", "2026-12-10", "2026-12-10") in vendor


def test_a_repeat_read_asks_the_vendor_nothing(vendor):
    overnight_bars.get("NVDA", "5", sessions=3, now=NOW)
    n = len(vendor)
    overnight_bars.get("NVDA", "5", sessions=3, now=NOW)
    assert len(vendor) == n


def test_since_returns_the_tail_and_skips_the_history_read(vendor):
    out = overnight_bars.get("AAPL", "5", sessions=3, since=_ts("2026-12-09T22:00"), now=NOW)
    assert _walls(out["bars"]) == ["12-09 22:15"]
    assert [c[2:] for c in vendor] == [("2026-12-10", "2026-12-10")]


def test_no_session_before_the_tape_carried_one(vendor):
    out = overnight_bars.get("NVDA", "5", sessions=20, now=NOW)
    assert out["sessions"][0] == "2026-12-07"            # the first overnight session on the tape


@pytest.mark.parametrize("ticker,tf", [("NVDA", "15"), ("NVDA", "D"), ("BTCUSD", "5"), ("X:BTCUSD", "5"),
                                       ("^GSPC", "5"), ("SHOP.TO", "5"), ("", "5")])
def test_what_this_tier_does_not_serve_is_refused(vendor, ticker, tf):
    with pytest.raises(ValueError):
        overnight_bars.get(ticker, tf, now=NOW)
    assert vendor == []


def test_a_vendor_failure_is_not_an_empty_answer(vendor, monkeypatch):
    from api.services import bars_fetch

    def boom(*a, **k):
        raise RuntimeError("vendor down")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", boom)
    with pytest.raises(RuntimeError):
        overnight_bars.get("MSFT", "5", now=NOW)


# ── the route ────────────────────────────────────────────────────────────────────────────────

def _route_client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.bars_auth import require_bars_access
    from api.routers import overnight_bars as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    app.dependency_overrides[require_bars_access] = lambda: {"via": "test"}
    return TestClient(app), router_mod


def test_route_answers_bars_and_refuses_what_it_does_not_serve(vendor, monkeypatch):
    client, _ = _route_client()
    monkeypatch.setattr(overnight_bars._time, "time", lambda: float(NOW))
    r = client.get("/api/overnight-bars/nvda?tf=5&sessions=2")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    body = r.json()
    assert body["ticker"] == "NVDA" and body["session"] == "overnight" and len(body["bars"]) == 4
    assert client.get("/api/overnight-bars/NVDA?tf=60").status_code == 400
    assert client.get("/api/overnight-bars/BTCUSD?tf=5").status_code == 400


def test_route_answers_a_vendor_failure_as_503(vendor, monkeypatch):
    from api.services import bars_fetch
    client, _ = _route_client()

    def boom(*a, **k):
        raise RuntimeError("vendor down apiKey=SECRET")
    monkeypatch.setattr(bars_fetch, "_fetch_intraday_range", boom)
    r = client.get("/api/overnight-bars/TSLA?tf=5")
    assert r.status_code == 503 and "SECRET" not in r.text


def test_route_is_behind_the_chart_data_gate():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.routers import overnight_bars as router_mod
    app = FastAPI()
    app.include_router(router_mod.router)
    assert TestClient(app).get("/api/overnight-bars/NVDA").status_code == 401

"""A finished session's shape is history, not an estimate.

`/api/breadth-monitor/live` withholds everything once the collector writes the
day — correct for the provisional ROW, but it takes the session's PATH with it,
and the path describes what already happened. The Daily Overview hero needs
that shape after the close, so `/api/breadth-monitor/session-path/{date}`
serves it straight from the intraday store (7-day retention).
"""
from __future__ import annotations

from datetime import date, timedelta

import pytest

# Derived, never typed — see test_breadth_live_router.py: a literal date walks
# past RETENTION_DAYS and the store prunes the fixture inside the test.
SESSION = date.today().isoformat()

from tests.authclients import PAID_MEMBER, authorize


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("BREADTH_INTRADAY_DB", str(tmp_path / "intraday.db"))
    from api.routers import breadth_monitor as rt
    from api.services import breadth_intraday as bi

    monkeypatch.setattr(bi, "_schema_ready", False)
    monkeypatch.setattr(bi, "_last_prune", 0.0)
    monkeypatch.setattr(bi, "MIN_SAMPLE_SECONDS", 0)

    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    app = FastAPI()
    app.include_router(rt.router)
    authorize(app, PAID_MEMBER)
    return TestClient(app), bi


def test_a_recorded_session_comes_back_as_its_path(client):
    c, bi = client
    assert bi.record(SESSION, {"pct_above_50sma": 61.0, "up_4pct_today": 140},
                     now=1_700_000_000)
    assert bi.record(SESSION, {"pct_above_50sma": 63.4, "up_4pct_today": 178},
                     now=1_700_003_600)

    r = c.get(f"/api/breadth-monitor/session-path/{SESSION}")
    assert r.status_code == 200
    out = r.json()
    assert out["ok"] is True
    assert out["date"] == SESSION
    assert out["path"]["pct_above_50sma"] == [[1_700_000_000, 61.0],
                                              [1_700_003_600, 63.4]]
    # "Since the open" is only honest against the FIRST sample actually taken.
    assert out["open"]["pct_above_50sma"] == 61.0


def test_a_day_with_no_samples_is_ok_false_not_an_error(client):
    c, _ = client
    r = c.get(f"/api/breadth-monitor/session-path/{SESSION}")
    assert r.status_code == 200
    out = r.json()
    assert out["ok"] is False
    assert out["path"] == {}
    assert out["open"] == {}


def test_a_malformed_date_is_rejected_before_it_reaches_the_store(client):
    c, _ = client
    assert c.get("/api/breadth-monitor/session-path/not-a-date").status_code == 400
    assert c.get("/api/breadth-monitor/session-path/2026-8-1").status_code == 400


def test_new_highs_and_new_lows_both_come_back_through_the_session(client):
    """The Terminal's NHNL panel draws both counts through the day (2026-11-28): the sample row
    already holds new_52w_lows (record keeps every metric), so the path must serve it beside the highs."""
    c, bi = client
    assert "new_52w_highs" in bi.PATH_METRICS and "new_52w_lows" in bi.PATH_METRICS
    assert bi.record(SESSION, {"new_52w_highs": 41, "new_52w_lows": 12}, now=1_700_000_000)
    assert bi.record(SESSION, {"new_52w_highs": 55, "new_52w_lows": 9}, now=1_700_000_600)
    out = c.get(f"/api/breadth-monitor/session-path/{SESSION}").json()
    assert out["path"]["new_52w_highs"] == [[1_700_000_000, 41], [1_700_000_600, 55]]
    assert out["path"]["new_52w_lows"] == [[1_700_000_000, 12], [1_700_000_600, 9]]
    assert out["open"]["new_52w_lows"] == 12


def test_the_today_panels_get_a_point_a_minute_and_their_wider_metric_set(client):
    """The Today tab's intraday panels (2026-12-01) ask `?limit=` for up to a point a minute and may
    draw any of PANEL_METRICS — a superset of the lean `/live` PATH_METRICS. The default stays 60."""
    c, bi = client
    assert set(bi.PATH_METRICS) <= set(bi.PANEL_METRICS)
    assert "pct_above_200sma" in bi.PANEL_METRICS and "pct_above_200sma" not in bi.PATH_METRICS
    base = 1_700_000_000
    for i in range(150):
        assert bi.record(SESSION, {"pct_above_50sma": 50 + i * 0.1, "pct_above_200sma": 40.0},
                         now=base + i * 60)

    default = c.get(f"/api/breadth-monitor/session-path/{SESSION}").json()
    assert len(default["path"]["pct_above_50sma"]) == 60
    assert "pct_above_200sma" in default["path"]

    fine = c.get(f"/api/breadth-monitor/session-path/{SESSION}?limit=400").json()
    assert len(fine["path"]["pct_above_50sma"]) == 150
    assert fine["path"]["pct_above_50sma"][-1][0] == base + 149 * 60

    assert c.get(f"/api/breadth-monitor/session-path/{SESSION}?limit=401").status_code == 422
    assert c.get(f"/api/breadth-monitor/session-path/{SESSION}?limit=1").status_code == 422


# ── per-universe intraday (2026-12-01): US / NYSE / Nasdaq recorded beside UCT ───────────────────

def test_a_universe_session_reads_its_own_samples_and_uct_is_untouched(client, monkeypatch):
    c, bi = client
    assert bi.record(SESSION, {"pct_above_50sma": 61.0}, now=1_700_000_000)
    assert bi.record_universe("nasdaq", SESSION, {"pct_above_50sma": 41.0, "advancing": 1500},
                              now=1_700_000_000)
    assert bi.record_universe("nasdaq", SESSION, {"pct_above_50sma": 42.5, "advancing": 1650},
                              now=1_700_000_060)
    # An unknown universe is refused.
    assert not bi.record_universe("sp500", SESSION, {"pct_above_50sma": 1.0})

    from api.routers import breadth_monitor as rt
    monkeypatch.setattr(rt, "_universe_prior_close", lambda u, d, m: {"pct_above_50sma": 40.0})

    uct = c.get(f"/api/breadth-monitor/session-path/{SESSION}").json()
    assert set(uct) == {"ok", "date", "path", "open"}            # UCT's answer keeps its shape
    assert uct["path"]["pct_above_50sma"] == [[1_700_000_000, 61.0]]

    nq = c.get(f"/api/breadth-monitor/session-path/{SESSION}?universe=nasdaq&limit=400").json()
    assert nq["ok"] is True and nq["universe"] == "nasdaq"
    assert [v for _, v in nq["path"]["pct_above_50sma"]] == [41.0, 42.5]
    assert nq["open"]["pct_above_50sma"] == 41.0
    assert nq["prior"] == {"pct_above_50sma": 40.0}

    us = c.get(f"/api/breadth-monitor/session-path/{SESSION}?universe=us").json()
    assert us["ok"] is False and us["path"] == {}


def test_an_unknown_universe_is_a_400(client):
    c, _ = client
    assert c.get(f"/api/breadth-monitor/session-path/{SESSION}?universe=mars").status_code == 400


def test_the_universe_sampler_records_reconciled_live_rows_only(client, monkeypatch):
    """The refresh that already runs records today's row per universe: a degraded / not-ok universe
    and a completed provisional session record nothing; the kill switch records nothing."""
    _, bi = client
    from api.services import breadth_live as bl
    from api.services import breadth_live_universes as blu
    from datetime import datetime
    from zoneinfo import ZoneInfo
    now = datetime.now(ZoneInfo("America/New_York"))
    monkeypatch.setattr(bl, "_session_started", lambda *a, **k: True)
    monkeypatch.setattr(bl, "_market_open", lambda *a, **k: True)
    monkeypatch.setattr(bl, "_now_et", lambda: now)
    today = now.date().isoformat()
    p = {"ok": True, "universes": {
        "us": {"ok": True, "rows": [
            {"date": "2000-01-03", "final": True, "metrics": {"advancing": 1}},
            {"date": today, "final": False, "metrics": {"advancing": 3100, "pct_above_50sma": 44.2}},
        ]},
        "nasdaq": {"ok": False, "degraded": True, "reason": "population"},
        "nyse": {"ok": True, "rows": []},
    }}

    monkeypatch.setattr(blu, "serving", lambda: False)
    blu._record_intraday_samples(p)
    assert bi.session_path(today, ("advancing",), universe="us") == {}

    monkeypatch.setattr(blu, "serving", lambda: True)
    blu._record_intraday_samples(p)
    got = bi.session_path(today, ("advancing", "pct_above_50sma"), universe="us")
    assert [v for _, v in got["advancing"]] == [3100]
    assert bi.session_path(today, ("advancing",), universe="nasdaq") == {}
    assert bi.session_path(today, ("advancing",), universe="uct") == {}


def test_the_prior_close_is_the_newest_session_before_in_that_universe(monkeypatch):
    from api.routers import breadth_monitor as rt
    from api.services import breadth_live_universes as blu
    from api.services import breadth_universe_monitor as bum
    monkeypatch.setattr(blu, "rows_for", lambda u: [
        {"date": "2026-11-27", "final": True, "metrics": {"advancing": 2000, "pct_above_50sma": 39.5}},
        {"date": "2026-12-01", "final": False, "metrics": {"advancing": 9}},
    ])
    monkeypatch.setattr(bum, "dates", lambda u: ["2026-11-25", "2026-11-26"])
    monkeypatch.setattr(bum, "rows_for_dates", lambda u, want: {"2026-11-26": {"advancing": 1}})
    out = rt._universe_prior_close("us", "2026-12-01", ("advancing", "pct_above_50sma", "new_ath"))
    assert out == {"advancing": 2000, "pct_above_50sma": 39.5}
    # stored rows newer than the provisional ones win
    monkeypatch.setattr(bum, "dates", lambda u: ["2026-11-28"])
    monkeypatch.setattr(bum, "rows_for_dates", lambda u, want: {"2026-11-28": {"advancing": 1800}})
    assert rt._universe_prior_close("us", "2026-12-01", ("advancing",)) == {"advancing": 1800}

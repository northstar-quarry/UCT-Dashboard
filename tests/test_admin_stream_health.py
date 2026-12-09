"""GET /api/admin/stream-health: the no-trade watermark's (#4354) switch-on read, admin only.

The REAL `require_admin` runs (only its input, `get_current_user`, is faked: test_admin_chart_health's reason). The two
upstreams are an httpx MockTransport: bars-api `/internal/live-status` and stream-ingest `/status`.
  H1  a non-admin is refused; an admin gets both sides' aggregates, asked with the service bearer at the right URLs
  H2  one side timing out (TIMEOUT_S) or raising leaves the other side's answer whole, and the route answers in time
  H3  only aggregates: no token, no URL, no upstream field outside the named ones
  H4  an unset variable is named, never valued; the other side is still asked
"""
from __future__ import annotations

import asyncio
import json
import time

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.middleware.auth_middleware import get_current_user
from api.routers import admin_stream_health as ash

SECRET = "s3cret-not-for-the-page"
BARS = "https://bars-origin.example"

BARS_STATUS = {"enabled": True, "stream_alive": True, "epoch_ms": 1_765_000_000_000, "last_push_age_s": 2.1,
               "live_late_s": 30.0, "late_rows": 7, "late_rows_past_s": {"1": {"<=15": 5, ">300": 2}, "5": {}},
               "proof_refused_tickers": 0, "proof_unnamed_batches": 0, "m1": {"m1_alive": True, "seed": {"x": 1}},
               "checkpoint": {"path": "/data/private"}, "token_hint": SECRET}
INGEST_STATUS = {"epoch": 3, "uptime_s": 99.0, "vendor_socket": "connected", "secret_configured": True,
                 "clients": {"web-1": {}, "edge-1": {}},
                 "runtime": {"no_trade_watermark": {"enabled": False, "wm_late": 4},
                             "upstream": {"connected": True, "am_lag_ms": {"this_minute_max": 800, "last_minute_max": 1200,
                                                                         "worst": 61000},
                                          "universe": {"epoch_ms": 1_765_000_000_500, "watermark_ms": 1_765_000_060_000,
                                                       "minute_frames": {"am_first_lag_ms": {"<=1000": 40, ">60000": 1},
                                                                         "r2_key": SECRET}}}}}


def _app(user):
    app = FastAPI()
    app.include_router(ash.router)
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


ADMIN = {"id": 1, "role": "admin", "email": "admin@test"}
MEMBER = {"id": 2, "role": "user", "email": "member@test"}


@pytest.fixture
def upstream(monkeypatch):
    monkeypatch.setenv("PUSH_SECRET", SECRET)
    monkeypatch.setenv("BARS_ORIGIN_URL", BARS + "/")
    monkeypatch.delenv("STREAM_INGEST_URL", raising=False)
    monkeypatch.setattr(ash, "TIMEOUT_S", 0.3)
    seen = []
    behave = {"bars": "ok", "ingest": "ok"}

    async def handler(req: httpx.Request):
        seen.append((str(req.url), req.headers.get("authorization")))
        side = "bars" if req.url.path == "/internal/live-status" else "ingest"
        how = behave[side]
        if how == "slow":
            await asyncio.sleep(2.0)
        if how == "raise":
            raise httpx.ConnectError("refused")
        if how == "401":
            return httpx.Response(401, text="unauthorized\n")
        return httpx.Response(200, json=BARS_STATUS if side == "bars" else INGEST_STATUS)

    monkeypatch.setattr(ash, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    return seen, behave


def test_H1_a_member_is_refused_and_an_admin_reads_both_sides(upstream):
    seen, _ = upstream
    assert _app(MEMBER).get("/api/admin/stream-health").status_code == 403
    assert seen == [], "a refused caller reached an upstream"
    r = _app(ADMIN).get("/api/admin/stream-health")
    assert r.status_code == 200
    b, i = r.json()["bars_api"], r.json()["stream_ingest"]
    assert b["ok"] and b["late_rows"] == 7 and b["late_rows_past_s"]["1"] == {"<=15": 5, ">300": 2}
    assert b["live_late_s"] == 30.0 and b["stream_alive"] is True and b["m1_alive"] is True
    assert i["ok"] and i["am_first_lag_ms"] == {"<=1000": 40, ">60000": 1}
    assert i["vendor_epoch_ms"] == 1_765_000_000_500 and i["feed_epoch"] == 3 and i["vendor_socket"] == "connected"
    assert i["upstream_connected"] is True and i["clients"] == 2
    assert i["am_lag_ms"]["worst"] == 61000 and i["wm_late"] == 4
    assert sorted(u for u, _ in seen) == sorted([BARS + "/internal/live-status",
                                                 "http://stream-ingest.railway.internal:8080/status"])
    assert {a for _, a in seen} == {f"Bearer {SECRET}"}


@pytest.mark.parametrize("bad_side", ["bars", "ingest"])
@pytest.mark.parametrize("how", ["slow", "raise", "401"])
def test_H2_one_side_failing_never_fails_the_other(upstream, bad_side, how):
    _, behave = upstream
    behave[bad_side] = how
    t0 = time.perf_counter()
    r = _app(ADMIN).get("/api/admin/stream-health")
    took = time.perf_counter() - t0
    assert r.status_code == 200
    bad = r.json()["bars_api" if bad_side == "bars" else "stream_ingest"]
    good = r.json()["stream_ingest" if bad_side == "bars" else "bars_api"]
    assert bad["ok"] is False and bad["error"] == {"slow": "timeout", "raise": "ConnectError", "401": "http 401"}[how]
    assert good["ok"] is True and good["error"] is None
    assert ("late_rows" in good) if bad_side == "ingest" else ("am_first_lag_ms" in good)
    assert took < 1.5, f"the route waited {took:.2f} s on a side past its timeout"


def test_H3_only_aggregates_leave_the_route(upstream):
    r = _app(ADMIN).get("/api/admin/stream-health")
    text = r.text
    assert SECRET not in text and "bars-origin.example" not in text and "railway.internal" not in text
    assert "checkpoint" not in text and "r2_key" not in text and "secret_configured" not in text
    body = r.json()
    assert set(body["bars_api"]) == {"ok", "error", "ms", "enabled", "stream_alive", "epoch_ms", "last_push_age_s",
                                     "live_late_s", "late_rows", "late_rows_past_s", "proof_refused_tickers",
                                     "proof_unnamed_batches", "m1_alive"}
    assert set(body["stream_ingest"]) == {"ok", "error", "ms", "feed_epoch", "uptime_s", "vendor_socket",
                                          "upstream_connected", "clients", "vendor_epoch_ms", "watermark_ms",
                                          "am_first_lag_ms", "am_lag_ms", "wm_late", "no_trade_watermark"}
    assert body["configured"] == {"PUSH_SECRET": True, "BARS_ORIGIN_URL": True, "STREAM_INGEST_URL": False}


def test_H4_an_unset_variable_is_named_and_the_other_side_still_asked(upstream, monkeypatch):
    seen, _ = upstream
    monkeypatch.delenv("BARS_ORIGIN_URL")
    monkeypatch.setenv("STREAM_INGEST_URL", "wss://ingest.example:9000/internal/feed")
    body = _app(ADMIN).get("/api/admin/stream-health").json()
    assert body["bars_api"] == {"ok": False, "error": "not configured: BARS_ORIGIN_URL", "ms": None}
    assert body["stream_ingest"]["ok"] is True
    assert [u for u, _ in seen] == ["https://ingest.example:9000/status"]
    monkeypatch.delenv("PUSH_SECRET")
    body = _app(ADMIN).get("/api/admin/stream-health").json()
    assert body["stream_ingest"]["error"] == "not configured: PUSH_SECRET" and len(seen) == 1
    assert json.dumps(body).count("not configured") == 2

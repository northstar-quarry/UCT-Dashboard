"""/api/live-prices on a web FOLLOWER: answered from the shared quote store the LEADER writes when it fetches, only
when every ticker's row is within the leader's own 15 s; everything else is handed to the leader, which fetches,
publishes and runs the price-alert check. Alerts never run on a follower.

Why (the 500-member load test, 2026-12-01): every member's 5 s poll ran on the GIL-bound leader; p95 25.5 s at 50."""
from __future__ import annotations

import asyncio
import time

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from starlette.responses import Response

from api.middleware.auth_middleware import get_current_user
from api.routers import live_prices as lp
from api.services import shared_quotes, web_roles, web_follower_proxy as wfp
from api.services.cache import TTLCache

MEMBER = {"id": "u1", "email": "m@example.com", "role": "member"}
ROWS = {"AAPL": {"price": 101.5, "change_pct": 0.4, "fetched_at_ms": 1},
        "MSFT": {"price": 410.0, "change_pct": -0.2, "fetched_at_ms": 1}}


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("SHARED_QUOTES_PATH", str(tmp_path / "q.db"))
    monkeypatch.setattr(lp, "cache", TTLCache(max_size=256))
    yield
    monkeypatch.setattr(web_roles, "_role", "solo")


@pytest.fixture
def leader_fetches(monkeypatch):
    """The leader's vendor read answers ROWS for what it is asked, and every alert check is recorded."""
    alerts = []

    def fetch(client, still, session):
        lp._FETCH_STATUS.last = {"answered": True, "held_back": []}
        return {t: dict(ROWS[t]) for t in still if t in ROWS}
    monkeypatch.setattr(lp, "_get_client", lambda: object())
    monkeypatch.setattr(lp, "_fetch_snapshots", fetch)
    import api.services.watchlist_alert_service as was
    monkeypatch.setattr(was, "run_alert_check", lambda rows: alerts.append(sorted(rows)))
    return alerts


def _is_hand_off(body) -> bool:
    return isinstance(body, Response) and body.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


def _route(tickers):
    r = Response()
    return asyncio.run(lp.live_prices_route(tickers=tickers, user=MEMBER, response=r)), r


# ── the store ─────────────────────────────────────────────────────────────────

def test_the_store_answers_only_when_every_ticker_is_fresh(store):
    now = time.time()
    shared_quotes.put_many({"AAPL": ROWS["AAPL"]}, now=now - 20)
    shared_quotes.put_many({"MSFT": ROWS["MSFT"]}, now=now)
    assert shared_quotes.get_fresh(["MSFT"], 15, now=now) == {"MSFT": ROWS["MSFT"]}
    assert shared_quotes.get_fresh(["MSFT", "AAPL"], 15, now=now) is None          # AAPL is 20 s old
    assert shared_quotes.get_fresh(["MSFT", "NOPE"], 15, now=now) is None          # NOPE was never fetched
    shared_quotes.put_many({"AAPL": ROWS["AAPL"]}, now=now)
    assert list(shared_quotes.get_fresh(["MSFT", "AAPL"], 15, now=now)) == ["MSFT", "AAPL"]   # the asked order


def test_no_store_means_every_poll_is_the_leaders(monkeypatch):
    monkeypatch.delenv("SHARED_QUOTES_PATH", raising=False)
    monkeypatch.setattr(shared_quotes, "SHM_DIR", "/no/such/dir")
    assert shared_quotes.path() is None
    assert shared_quotes.put_many(ROWS) == 0 and shared_quotes.get_fresh(["AAPL"], 15) is None


# ── leader and follower ───────────────────────────────────────────────────────

def test_the_follower_answers_exactly_what_the_leader_fetched_and_never_runs_alerts(store, leader_fetches,
                                                                                      monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "leader")
    lbody, lresp = _route("aapl,MSFT,AAPL")
    assert leader_fetches == [["AAPL", "MSFT"]]                       # the leader fetched and checked alerts once
    monkeypatch.setattr(web_roles, "_role", "follower")
    monkeypatch.setattr(lp, "_fetch_snapshots", lambda *a: pytest.fail("a follower fetched"))
    fbody, fresp = _route("aapl,MSFT,AAPL")
    assert fbody == lbody and list(fbody) == list(lbody)
    assert fresp.headers.get("cache-control") == "no-store" == lresp.headers.get("cache-control")
    assert leader_fetches == [["AAPL", "MSFT"]]                       # no alert check on the follower


def test_a_solo_process_publishes_nothing(store, leader_fetches, monkeypatch):
    monkeypatch.setattr(web_roles, "_role", "solo")
    _route("AAPL")
    assert shared_quotes.get_fresh(["AAPL"], 15) is None


@pytest.mark.parametrize("tickers", ["AAPL,MSFT", " , ", ",".join(f"T{i}" for i in range(lp._MAX_TICKERS + 1))])
def test_a_miss_or_a_bad_request_is_the_leaders(store, monkeypatch, tickers):
    shared_quotes.put_many({"AAPL": ROWS["AAPL"]})                    # MSFT missing
    monkeypatch.setattr(web_roles, "_role", "follower")
    body, _ = _route(tickers)
    assert _is_hand_off(body)


def test_a_breadth_pseudo_ticker_is_the_leaders(store, monkeypatch):
    from api.services import breadth_symbols
    shared_quotes.put_many({"AAPL": ROWS["AAPL"], "UCTA50": {"price": 1}})
    monkeypatch.setattr(breadth_symbols, "is_breadth_symbol", lambda t: t == "UCTA50")
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_route("AAPL,UCTA50")[0])


def test_a_row_past_the_grace_is_the_leaders(store, monkeypatch):
    shared_quotes.put_many(ROWS, now=time.time() - lp._CACHE_TTL - lp.FOLLOWER_GRACE_S - 1)
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_route("AAPL,MSFT")[0])


# ── the grace (2026-12-01) ──────────────────────────────────────────────────────
# Measured 2026-12-01 14:00-17:40Z (request_timing, settled minutes): the leader answered 4,867 /api/live-prices polls
# (p95 2.5 s) and the followers 3,690 (p95 25 ms). A poll is a whole watchlist; the follower answers it only when EVERY
# row is within 15 s, and rows the leader fetched at different moments expire at different moments, so most polls of
# a long list found one row just past 15 s and went to the leader. Now a row up to FOLLOWER_GRACE_S older is still
# served, and the stale tickers are refreshed on the leader BEHIND the answer (one background ask, deduplicated), so the
# next poll finds them fresh. The leader still fetches every price and runs every alert check, as before.

def test_a_row_just_past_the_ttl_is_served_and_refreshed_behind_the_answer(store, monkeypatch):
    now = time.time()
    shared_quotes.put_many({"AAPL": ROWS["AAPL"]}, now=now - lp._CACHE_TTL - 2)      # just past the TTL
    shared_quotes.put_many({"MSFT": ROWS["MSFT"]}, now=now - 1)                      # fresh
    monkeypatch.setattr(web_roles, "_role", "follower")
    asked = []
    monkeypatch.setattr(lp, "_schedule_leader_refresh", lambda stale, request: asked.append((stale, request)))
    body, _ = _route("AAPL,MSFT")
    assert not _is_hand_off(body)
    assert body == {"AAPL": ROWS["AAPL"], "MSFT": ROWS["MSFT"]}
    assert asked and asked[0][0] == ["AAPL"], "the stale row was not refreshed behind the answer"


def test_a_fresh_poll_asks_no_refresh(store, monkeypatch):
    shared_quotes.put_many(ROWS)
    monkeypatch.setattr(web_roles, "_role", "follower")
    asked = []
    monkeypatch.setattr(lp, "_schedule_leader_refresh", lambda stale, request: asked.append(stale))
    assert not _is_hand_off(_route("AAPL,MSFT")[0])
    assert asked == []


def test_grace_zero_is_the_old_rule(store, monkeypatch):
    shared_quotes.put_many(ROWS, now=time.time() - lp._CACHE_TTL - 1)
    monkeypatch.setattr(lp, "FOLLOWER_GRACE_S", 0.0)
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_route("AAPL,MSFT")[0])


def test_the_grace_is_short(store):
    assert 0 < lp.FOLLOWER_GRACE_S <= 10


def test_the_background_refresh_is_deduplicated_and_bounded(monkeypatch):
    started = []
    monkeypatch.setattr(lp, "_REFRESH_RECENT", {})
    monkeypatch.setattr(lp, "_start_refresh_task", lambda tickers, headers: started.append(tickers) or True)

    class Req:
        headers = {"cookie": "uct_session=abc"}
    lp._schedule_leader_refresh(["AAPL", "MSFT"], Req())
    lp._schedule_leader_refresh(["MSFT", "AAPL"], Req())             # the same set within the dedup window
    lp._schedule_leader_refresh(["NVDA"], None)                      # no request: no identity to ask with
    assert started == [["AAPL", "MSFT"]]


def test_the_refresh_asks_the_leaders_loopback_with_the_token_and_the_members_cookie(monkeypatch):
    sent = {}

    class Client:
        async def get(self, url, headers=None, timeout=None):
            sent["url"], sent["headers"] = str(url), dict(headers)
            return Response(status_code=200)
    monkeypatch.setattr(wfp, "_client", lambda: Client())
    monkeypatch.setattr(web_roles, "leader_token", lambda: "tok")
    asyncio.run(lp._refresh_on_leader(["AAPL", "MSFT"], {"cookie": "uct_session=abc"}))
    assert sent["url"] == f"http://127.0.0.1:{web_roles.LEADER_PORT}/api/live-prices?tickers=AAPL,MSFT"
    assert sent["headers"]["cookie"] == "uct_session=abc"
    assert sent["headers"][web_roles.TOKEN_HEADER.decode()] == "tok"


def test_the_follower_carries_the_kill_cookies_like_the_leader(store, monkeypatch):
    from api.routers import auth
    shared_quotes.put_many(ROWS)
    monkeypatch.setattr(auth, "_kill_cookie_values", lambda: [("uct_chart_speed", "0")])
    monkeypatch.setattr(web_roles, "_role", "follower")
    _, resp = _route("AAPL")
    assert "uct_chart_speed=0" in resp.headers.get("set-cookie", "")


def test_the_follower_still_needs_a_member():
    """The auth dependency stays on the route: a follower answers no anonymous poll."""
    app = FastAPI()
    app.include_router(lp.router)
    with TestClient(app) as c:
        assert c.get("/api/live-prices", params={"tickers": "AAPL"}).status_code == 401


# ── review of #3542, N1: a handed GET never re-streams a body ───────────────────────────────────────────────────

async def test_N1_a_handed_get_with_a_body_does_not_wait_for_the_client(monkeypatch):
    from tests.test_web_follower_proxy import _free_port, _serve
    import httpx
    lport, fport = _free_port(), _free_port()
    monkeypatch.setattr(web_roles, "LEADER_PORT", lport)
    monkeypatch.setattr(web_roles, "_role", "follower")
    wfp._template_cached.cache_clear()
    leader_app, follower_app = FastAPI(), FastAPI()

    @leader_app.get("/api/ticker-meta/{ticker}")
    async def on_leader(ticker: str):
        return {"who": "leader"}

    @follower_app.get("/api/ticker-meta/{ticker}")
    async def on_follower(ticker: str, request: Request):
        await request.body()                    # the follower's pass already read the body: nothing is left to relay
        return wfp.hand_off_response()
    follower_app.add_middleware(wfp.WebRoleMiddleware)
    leader, lt = await _serve(leader_app, lport)
    follower, ft = await _serve(follower_app, fport)
    try:
        async with httpx.AsyncClient(timeout=5) as c:
            r = await c.request("GET", f"http://127.0.0.1:{fport}/api/ticker-meta/X", content=b"not-a-real-body")
        assert r.status_code == 200 and r.json() == {"who": "leader"}
    finally:
        for s in (follower, leader):
            s.should_exit = True
        await asyncio.wait_for(asyncio.gather(lt, ft, return_exceptions=True), 10)
        await wfp.aclose()
        wfp._template_cached.cache_clear()


# ── review of #3544, A1: an overlapping alert check is queued, never dropped ────────────────────────────────────

def _wait(pred, s=5.0):
    end = time.time() + s
    while time.time() < end and not pred():
        time.sleep(0.01)
    return pred()


def test_A1_a_price_set_arriving_during_a_check_is_checked_after_it_latest_price_wins(monkeypatch):
    import threading
    import api.services.watchlist_alert_service as was
    gate, seen = threading.Event(), []

    def check(prices, reports=None, **_k):
        seen.append(dict(prices))
        if len(seen) == 1:
            gate.wait(5)                                   # the first check is still running ...
        return []
    monkeypatch.setattr(was, "check_alerts_against_prices", check)
    was.run_alert_check({"AAPL": {"price": 100.0}})
    assert _wait(lambda: len(seen) == 1)
    was.run_alert_check({"MSFT": {"price": 400.0}})        # ... when these arrive: they used to be dropped
    was.run_alert_check({"MSFT": {"price": 401.0}, "NVDA": {"price": 150.0}})
    gate.set()
    assert _wait(lambda: len(seen) == 2)
    assert seen == [{"AAPL": 100.0}, {"MSFT": 401.0, "NVDA": 150.0}]
    assert _wait(lambda: not was._check_lock.locked()) and was._pending_prices == {}


def test_A1_a_set_queued_as_the_check_lets_go_is_not_stranded(monkeypatch):
    """The window between the last drain and the release: a set queued there is checked by re-taking the lock."""
    import api.services.watchlist_alert_service as was
    seen = []
    monkeypatch.setattr(was, "check_alerts_against_prices", lambda prices, reports=None, **_k: seen.append(dict(prices)) or [])
    real_release = was._check_lock.release
    injected = []

    class Lock:
        def acquire(self, blocking=True):
            return was_lock.acquire(blocking)

        def release(self):
            real_release()
            if not injected:                               # right after the release, before the re-check
                injected.append(1)
                with was._pending_lock:
                    was._pending_prices["LATE"] = {"price": 1.0}

        def locked(self):
            return was_lock.locked()
    was_lock = was._check_lock
    monkeypatch.setattr(was, "_check_lock", Lock())
    was.run_alert_check({"FIRST": {"price": 2.0}})
    assert _wait(lambda: len(seen) == 2)
    assert seen == [{"FIRST": 2.0}, {"LATE": 1.0}]


# ── review of #3544, S1: the shared store is never silent ─────────────────────────────────────────────────────────

def test_S1_the_writer_checkpoints_and_logs_the_wal(store, monkeypatch, caplog):
    import logging
    monkeypatch.setitem(shared_quotes._last, "checkpoint", 0.0)
    monkeypatch.setitem(shared_quotes._last, "wal_log", 0.0)
    calls = []
    real = shared_quotes._checkpoint
    monkeypatch.setattr(shared_quotes, "_checkpoint", lambda c, p, now: calls.append(p) or real(c, p, now))
    with caplog.at_level(logging.INFO, logger=shared_quotes.__name__):
        shared_quotes.put_many(ROWS)
        shared_quotes.put_many(ROWS)                       # inside the minute: no second checkpoint
    assert len(calls) == 1
    assert "[shared-quotes] wal=" in caplog.text
    assert shared_quotes._wal_bytes(shared_quotes.path()) == 0     # TRUNCATE emptied it


def test_S1_a_failed_write_is_logged(tmp_path, monkeypatch, caplog):
    import logging
    monkeypatch.setenv("SHARED_QUOTES_PATH", str(tmp_path))         # a directory: sqlite cannot open it
    monkeypatch.setitem(shared_quotes._last, "fail_log", 0.0)
    with caplog.at_level(logging.WARNING, logger=shared_quotes.__name__):
        assert shared_quotes.put_many(ROWS) == 0
    assert "[shared-quotes] write to" in caplog.text

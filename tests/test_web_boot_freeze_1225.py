"""Rails for the 2026-12-25 web freezes (16:48Z and 16:51Z on the web leader, 16 browsers opening /charts).

16:48Z: `/api/ticker-logo` held all 64 tokens of the leader's shared thread pool (379 requests in one minute, 185
tasks waiting) and the event loop stalled for 1.1 s and 2.2 s. The route was a sync `def` answering with
`FileResponse`, and almost every request was a `no-store` miss pixel retried 7 times per mounted logo per browser.
16:51Z: research snapshots past their 30-minute ttl were all handed from the followers to the leader.

These rails pin the fixes:
  * the logo route is `async def`; a held hit and a recent miss touch no thread; the one disk read runs on the
    route's own lane ("logo"), never the shared pool;
  * the miss pixel is `public, max-age=300` (the edge absorbs the retries) and a hit stays immutable;
  * a follower answers a logo HIT and hands off a miss (the resolve's dedup is the leader's);
  * a follower answers a STALE snapshot itself and kicks the leader ONCE per symbol per window.
"""
from __future__ import annotations

import asyncio
import inspect
import os
import time

import pytest
from starlette.responses import Response

from api.services import route_lanes, web_follower_proxy as wfp, web_roles


def _is_hand_off(body) -> bool:
    return isinstance(body, Response) and body.headers.get(wfp.HAND_OFF_HEADER.decode()) == "1"


@pytest.fixture(autouse=True)
def _role_reset(monkeypatch):
    yield
    monkeypatch.setattr(web_roles, "_role", "solo")


# ── logos ─────────────────────────────────────────────────────────────────────

@pytest.fixture
def logos(tmp_path, monkeypatch):
    from api.services import ticker_logos as tl
    monkeypatch.setattr(tl, "_CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(tl, "_coin_image_url", lambda s: None)
    tl._reset_serving_for_tests()
    scheduled = []
    monkeypatch.setattr(tl, "schedule_resolve", lambda s, name=None, alt=None: scheduled.append(s))
    lanes = []
    real_run = route_lanes.run

    async def spy_run(lane, fn, *a, **k):
        lanes.append(lane)
        return await real_run(lane, fn, *a, **k)
    monkeypatch.setattr(route_lanes, "run", spy_run)
    yield tl, tmp_path, scheduled, lanes
    tl._reset_serving_for_tests()


def _write_png(tmp_path, sym, data=b"\x89PNG\r\n\x1a\nREAL-LOGO-BYTES"):
    with open(os.path.join(str(tmp_path), f"{sym}.png"), "wb") as fh:
        fh.write(data)
    return data


def _ask(sym, **kw):
    from api.routers import ticker_logos as r
    return asyncio.run(r.ticker_logo(sym=sym, **kw))


def test_the_logo_route_is_a_coroutine_and_its_disk_read_is_on_its_own_lane(logos):
    from api.routers import ticker_logos as r
    tl, tmp, _sched, lanes = logos
    assert inspect.iscoroutinefunction(r.ticker_logo)
    assert route_lanes.LANES["logo"] >= 1
    data = _write_png(tmp, "NVDA")
    got = _ask("NVDA")
    assert got.body == data and got.media_type == "image/png"
    assert got.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert lanes == ["logo"]


def test_a_held_hit_is_answered_from_memory_with_no_thread_at_all(logos, monkeypatch):
    tl, tmp, _sched, lanes = logos
    data = _write_png(tmp, "AAPL")
    assert _ask("aapl").body == data
    monkeypatch.setattr(tl, "lookup", lambda s: (_ for _ in ()).throw(AssertionError("a held hit read the disk")))
    assert _ask("AAPL").body == data
    assert lanes == ["logo"]                      # the first read only


def test_a_held_hit_is_read_again_after_its_hold_and_a_write_here_drops_it_at_once(logos, monkeypatch):
    tl, tmp, _sched, _lanes = logos
    _write_png(tmp, "MSFT", b"\x89PNG-OLD")
    assert _ask("MSFT").body == b"\x89PNG-OLD"
    _write_png(tmp, "MSFT", b"\x89PNG-NEW")
    assert _ask("MSFT").body == b"\x89PNG-OLD"   # held
    tl.forget_served("MSFT")                     # what every PNG writer in this module calls
    assert _ask("MSFT").body == b"\x89PNG-NEW"
    _write_png(tmp, "MSFT", b"\x89PNG-NEWER")
    t0 = time.monotonic()
    monkeypatch.setattr(tl, "_clock", lambda: t0 + tl.HIT_HOLD_S + 1)
    assert _ask("MSFT").body == b"\x89PNG-NEWER"


def test_every_png_writer_in_the_service_drops_the_held_copy():
    """A writer that forgot `forget_served` would serve the old bytes for HIT_HOLD_S after a replace."""
    import api.services.ticker_logos as tl
    src = inspect.getsource(tl)
    assert src.count("os.replace(tmp, _png_path(s))") >= 4
    lines = src.replace("\r\n", "\n").split("\n")
    for i, ln in enumerate(lines):
        if "os.replace(tmp, _png_path(s))" in ln:
            assert "forget_served(s)" in lines[i + 1], f"line {i + 1}: a PNG write without forget_served"


def test_a_miss_is_cacheable_for_five_minutes_and_schedules_one_resolve(logos):
    from api.routers import ticker_logos as r
    tl, _tmp, scheduled, _lanes = logos
    got = _ask("ZZZZ")
    assert got.body == tl.TRANSPARENT_PNG
    assert got.headers["cache-control"] == "public, max-age=300"
    assert r.MISS_MAX_AGE_S == 300
    assert scheduled == ["ZZZZ"]


def test_a_recent_miss_is_answered_from_memory_and_a_resolve_here_clears_it(logos, monkeypatch):
    tl, tmp, scheduled, lanes = logos
    _ask("QQQQ")
    assert lanes == ["logo"]
    _ask("QQQQ")
    _ask("QQQQ")
    assert lanes == ["logo"]                      # the retries of a burst never touch the disk
    assert scheduled == ["QQQQ"] * 3              # (the resolve dedups itself: `_INFLIGHT`)
    data = _write_png(tmp, "QQQQ")
    tl.forget_served("QQQQ")                      # resolve_and_cache's write calls this
    assert _ask("QQQQ").body == data
    tl._reset_serving_for_tests()
    _ask("WWWW")
    t0 = time.monotonic()
    monkeypatch.setattr(tl, "_clock", lambda: t0 + tl.MISS_MEMO_S + 1)
    _write_png(tmp, "WWWW")
    assert _ask("WWWW").headers["cache-control"].endswith("immutable")


def test_resolve_and_cache_clears_the_miss_memo_when_it_writes(logos, monkeypatch):
    tl, _tmp, _sched, _lanes = logos
    _ask("RRRR")
    assert tl.recent_miss("RRRR")
    monkeypatch.setattr(tl, "_fetch_sources", lambda s, skip=frozenset(): (b"raw", "massive"))
    monkeypatch.setattr(tl, "_normalize_png", lambda raw: b"\x89PNG-RESOLVED")
    assert tl.resolve_and_cache("RRRR", force=True)
    assert not tl.recent_miss("RRRR")
    assert _ask("RRRR").body == b"\x89PNG-RESOLVED"


def test_a_follower_answers_a_hit_and_hands_off_a_miss_without_resolving(logos, monkeypatch):
    tl, tmp, scheduled, _lanes = logos
    data = _write_png(tmp, "AMD")
    monkeypatch.setattr(web_roles, "_role", "follower")
    got = _ask("AMD")
    assert got.body == data and got.headers["cache-control"].endswith("immutable")
    assert _is_hand_off(_ask("NOLOGO"))
    assert _is_hand_off(_ask("NOLOGO"))           # the memo'd miss hands off too
    assert scheduled == []                        # a follower never resolves: the leader's dedup holds


def test_a_coin_whose_picture_is_being_replaced_is_shown_short_cached_on_the_leader(logos, monkeypatch):
    tl, tmp, scheduled, _lanes = logos
    data = _write_png(tmp, "SUIUSD")
    monkeypatch.setattr(tl, "coin_logo_stale", lambda s: True)
    monkeypatch.setattr(tl, "coin_logo_tried", lambda s: True)
    got = _ask("SUIUSD")
    assert got.body == data and got.headers["cache-control"] == "public, max-age=300"
    monkeypatch.setattr(tl, "coin_logo_tried", lambda s: False)
    tl._reset_serving_for_tests()
    got = _ask("SUIUSD")
    assert got.body == tl.TRANSPARENT_PNG and scheduled == ["SUIUSD"]   # the resolve replaces it
    monkeypatch.setattr(web_roles, "_role", "follower")
    tl._reset_serving_for_tests()
    monkeypatch.setattr(tl, "coin_logo_tried", lambda s: True)
    assert _is_hand_off(_ask("SUIUSD"))


def test_the_logo_route_is_a_follower_route_and_not_the_leaders():
    t = "/api/ticker-logo/{sym}"
    assert t in wfp.FOLLOWER_ROUTES and t not in wfp.NOT_ON_FOLLOWER
    assert "HIT-ONLY" in wfp.FOLLOWER_ROUTES[t]


# ── research snapshot: stale-while-revalidate on a follower ───────────────────

@pytest.fixture
def kicks(monkeypatch):
    from api.services import leader_refresh_kick as k
    sent = []
    monkeypatch.setattr(k, "send", sent.append)
    k._reset_for_tests()
    yield k, sent
    k._reset_for_tests()


def _drain(k, sent, n, timeout=5.0):
    end = time.time() + timeout
    while len(sent) < n and time.time() < end:
        time.sleep(0.01)
    return sent


def test_a_kick_is_sent_once_per_key_per_window(kicks, monkeypatch):
    k, sent = kicks
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert k.kick(("research-snapshot", "NVDA"), "/api/research/snapshot/NVDA", now=1000.0)
    assert not k.kick(("research-snapshot", "NVDA"), "/api/research/snapshot/NVDA", now=1000.0 + k.KICK_EVERY_S - 1)
    assert k.kick(("research-snapshot", "AMD"), "/api/research/snapshot/AMD", now=1001.0)
    assert k.kick(("research-snapshot", "NVDA"), "/api/research/snapshot/NVDA", now=1000.0 + k.KICK_EVERY_S + 1)
    assert sorted(_drain(k, sent, 3)) == ["/api/research/snapshot/AMD", "/api/research/snapshot/NVDA",
                                          "/api/research/snapshot/NVDA"]


def test_only_a_follower_kicks(kicks, monkeypatch):
    k, sent = kicks
    for role in ("solo", "leader"):
        monkeypatch.setattr(web_roles, "_role", role)
        assert not k.kick(("research-snapshot", "X"), "/api/research/snapshot/X")
    assert sent == []


def test_a_full_queue_drops_the_kick_and_lets_the_key_ask_again(kicks, monkeypatch):
    import queue as _queue
    k, _sent = kicks
    monkeypatch.setattr(web_roles, "_role", "follower")
    full = _queue.Queue(maxsize=1)
    full.put("x")
    monkeypatch.setattr(k, "_q", full)
    monkeypatch.setattr(k, "_started", [True])
    assert not k.kick(("research-snapshot", "FULL"), "/api/research/snapshot/FULL", now=5.0)
    assert ("research-snapshot", "FULL") not in k._last
    assert k.stats()["dropped"] == 1


def test_the_kick_goes_to_the_leaders_loopback_with_its_token(monkeypatch):
    from api.services import leader_refresh_kick as k
    seen = {}

    class _R:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b"{}"

    def fake_open(req, timeout=None):
        seen["url"], seen["headers"], seen["timeout"] = req.full_url, dict(req.header_items()), timeout
        return _R()
    monkeypatch.setattr(k._opener, "open", fake_open)
    monkeypatch.setattr(web_roles, "leader_token", lambda: "tok")
    k.send("/api/research/snapshot/NVDA")
    assert seen["url"] == f"http://127.0.0.1:{web_roles.LEADER_PORT}/api/research/snapshot/NVDA"
    lowered = {a.lower(): b for a, b in seen["headers"].items()}
    assert lowered[web_roles.TOKEN_HEADER.decode()] == "tok"
    assert seen["timeout"] == k.TIMEOUT_S


@pytest.fixture
def snap(tmp_path, monkeypatch):
    from api.services.research import snapshot as s
    from api.services.cache import cache

    def _boom(*a, **k):
        raise AssertionError("a follower must never build or schedule a rebuild itself")
    monkeypatch.setenv("FUNDAMENTALS_TABLES_DB_PATH", str(tmp_path / "f.db"))
    monkeypatch.setattr(s, "_build_snapshot", _boom)
    monkeypatch.setattr(s, "_schedule_refresh", _boom)
    for t in ("OLDA", "OLDB", "NOCAP"):
        if hasattr(cache, "delete"):
            cache.delete(f"research_snapshot::{t}")
    yield s


def _payload(sym, cap=1e9):
    return {"sym": sym, "name": "Acme", "sector": "Tech", "industry": "Software", "about": None, "composite": 80,
            "components": {}, "checkup": [], "method": "x", "metrics": {"market_cap": cap}}


def test_a_follower_serves_a_stale_snapshot_at_once_and_kicks_the_leader_once(snap, kicks, monkeypatch):
    from api.routers import research as r
    from api.services import fundamentals_snapshot_store as store
    k, sent = kicks
    store.put("research_snapshot", "OLDA", _payload("OLDA"), ttl=1800, now=time.time() - 3600)
    monkeypatch.setattr(web_roles, "_role", "follower")
    for _ in range(5):                              # a burst of members on one stale symbol
        got = asyncio.run(r.research_snapshot_route(sym="OLDA"))
        assert not _is_hand_off(got) and got["sym"] == "OLDA" and got["composite"] == 80
    assert _drain(k, sent, 1) == ["/api/research/snapshot/OLDA"]
    time.sleep(0.05)
    assert sent == ["/api/research/snapshot/OLDA"]  # ONE kick for the burst


def test_a_follower_serves_a_fresh_row_missing_its_market_cap_and_kicks(snap, kicks, monkeypatch):
    from api.routers import research as r
    from api.services import fundamentals_snapshot_store as store
    k, sent = kicks
    store.put("research_snapshot", "NOCAP", _payload("NOCAP", cap=None), ttl=1800)
    monkeypatch.setattr(web_roles, "_role", "follower")
    got = asyncio.run(r.research_snapshot_route(sym="NOCAP"))
    assert not _is_hand_off(got) and got["sym"] == "NOCAP"
    assert _drain(k, sent, 1) == ["/api/research/snapshot/NOCAP"]


def test_the_leader_still_serves_stale_and_schedules_its_own_rebuild(snap, monkeypatch):
    from api.routers import research as r
    from api.services import fundamentals_snapshot_store as store
    kicked = []
    monkeypatch.setattr(snap, "_schedule_refresh", kicked.append)
    store.put("research_snapshot", "OLDB", _payload("OLDB"), ttl=1800, now=time.time() - 3600)
    monkeypatch.setattr(web_roles, "_role", "leader")
    got = asyncio.run(r.research_snapshot_route(sym="OLDB"))
    assert got["sym"] == "OLDB" and kicked == ["OLDB"]


def test_peek_stale_snapshot_respects_the_stale_serve_window(snap):
    from api.services import fundamentals_snapshot_store as store
    store.put("research_snapshot", "OLDA", _payload("OLDA"), ttl=1800, now=time.time() - (snap._STALE_SERVE_MAX - 60))
    assert snap.peek_stale_snapshot("OLDA")["sym"] == "OLDA"
    store.put("research_snapshot", "OLDB", _payload("OLDB"), ttl=1800, now=time.time() - (snap._STALE_SERVE_MAX + 60))
    assert snap.peek_stale_snapshot("OLDB") is None
    assert snap.peek_stale_snapshot("NEVER") is None


# ── review of #6486: F1 (handed + failures), F2 (no coin list on a follower), F8 (no redirects) ─────────────────

def test_f2_a_follower_never_asks_the_coin_list_and_hands_a_coin_to_the_leader(logos, monkeypatch):
    from api.services import crypto_markets
    tl, tmp, scheduled, _lanes = logos

    def _vendor(*a, **k):
        raise AssertionError("a follower asked the coin list (crypto_markets / a vendor read)")
    monkeypatch.setattr(crypto_markets, "ensure", _vendor)
    monkeypatch.setattr(crypto_markets, "info", _vendor)
    monkeypatch.setattr(tl, "_coin_image_url", _vendor)
    monkeypatch.setattr(tl, "coin_logo_stale", _vendor)
    monkeypatch.setattr(tl, "coin_logo_tried", _vendor)
    _write_png(tmp, "SUIUSD")
    data = _write_png(tmp, "INTC")
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert _is_hand_off(_ask("SUIUSD"))             # on disk, but a coin: the leader decides
    assert not tl.recent_miss("SUIUSD") and tl.held_logo("SUIUSD") is None
    got = _ask("INTC")                              # a plain symbol: read from disk, nothing else
    assert got.body == data and got.headers["cache-control"].endswith("immutable")
    assert scheduled == []


def test_f2_the_leader_still_checks_a_coin(logos, monkeypatch):
    tl, tmp, _scheduled, _lanes = logos
    asked = []
    monkeypatch.setattr(tl, "coin_logo_stale", lambda s: asked.append(s) or False)
    data = _write_png(tmp, "ETHUSD")
    monkeypatch.setattr(web_roles, "_role", "leader")
    assert _ask("ETHUSD").body == data and asked == ["ETHUSD"]


def test_f1_the_kick_says_the_request_was_already_charged(monkeypatch):
    from api.services import leader_refresh_kick as k
    seen = {}

    class _R:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self):
            return b""
    monkeypatch.setattr(k._opener, "open", lambda req, timeout=None: seen.update(h=dict(req.header_items())) or _R())
    monkeypatch.setattr(web_roles, "leader_token", lambda: "tok")
    k.send("/api/research/snapshot/NVDA")
    lowered = {a.lower(): b for a, b in seen["h"].items()}
    assert lowered[wfp.HANDED_HEADER.decode()] == "1"


def test_f1_failures_are_counted_by_kind_and_logged_at_most_once_per_window(monkeypatch, caplog):
    import logging
    import socket
    import urllib.error
    from api.services import leader_refresh_kick as k
    k._reset_for_tests()
    caplog.set_level(logging.WARNING, logger=k._log.name)
    e403 = urllib.error.HTTPError("http://x", 403, "Forbidden", {}, None)
    e429 = urllib.error.HTTPError("http://x", 429, "Too Many", {}, None)
    assert k.note_failure(e403, now=100.0) == "http_403"
    assert k.note_failure(e429, now=101.0) == "http_429"
    assert k.note_failure(urllib.error.URLError(socket.timeout("timed out")), now=102.0) == "timeout"
    assert k.note_failure(urllib.error.URLError(ConnectionRefusedError()), now=103.0) == "refused"
    assert k.note_failure(ValueError("x"), now=104.0) == "other"
    assert k.stats()["failed"] == {"http_403": 1, "http_429": 1, "timeout": 1, "refused": 1, "other": 1}
    logged = [r for r in caplog.records if "leader-refresh-kick" in r.getMessage()]
    assert len(logged) == 1                                   # once per LOG_EVERY_S, not once per failure
    k.note_failure(e403, now=100.0 + k.LOG_EVERY_S + 1)
    assert len([r for r in caplog.records if "leader-refresh-kick" in r.getMessage()]) == 2
    k._reset_for_tests()


def test_f1_a_failed_send_on_the_sender_thread_is_counted(monkeypatch):
    import urllib.error
    from api.services import leader_refresh_kick as k
    k._reset_for_tests()

    def _refused(path):
        raise urllib.error.HTTPError("http://x", 403, "Forbidden", {}, None)
    monkeypatch.setattr(k, "send", _refused)
    monkeypatch.setattr(web_roles, "_role", "follower")
    assert k.kick(("research-snapshot", "FAIL"), "/api/research/snapshot/FAIL")
    end = time.time() + 5
    while not k.stats()["failed"] and time.time() < end:
        time.sleep(0.01)
    assert k.stats()["failed"] == {"http_403": 1}
    k._reset_for_tests()


def test_f1_the_kick_stats_are_on_a_followers_leader_latency(monkeypatch):
    from api import debug_dump_router as ddr
    from api.services import leader_refresh_kick as k
    monkeypatch.setenv("PUSH_SECRET", "s")
    monkeypatch.setattr(web_roles, "role", lambda: "follower")
    monkeypatch.setattr(ddr, "_leader_round_trip_ms", lambda: {"leader_rtt_ms": 1.0, "leader_status": 200})
    out = asyncio.run(ddr.leader_latency(authorization="Bearer s"))
    assert out["refresh_kicks"] == k.stats()


def test_f8_the_kick_never_follows_a_redirect(monkeypatch):
    """A leader (or anything on its port) answering 302 must not get the token copied to the redirect target."""
    import http.server
    import threading
    import urllib.error
    from api.services import leader_refresh_kick as k
    hits = []

    class H(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append((self.path, self.headers.get(web_roles.TOKEN_HEADER.decode())))
            if self.path.startswith("/api/"):
                self.send_response(302)
                self.send_header("Location", "/elsewhere")
                self.end_headers()
            else:
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"ok")

        def log_message(self, *a):
            pass
    srv = http.server.HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        monkeypatch.setattr(web_roles, "LEADER_PORT", srv.server_address[1])
        monkeypatch.setattr(web_roles, "leader_token", lambda: "tok")
        with pytest.raises(urllib.error.HTTPError) as ei:
            k.send("/api/research/snapshot/NVDA")
        assert ei.value.code == 302
        assert [p for p, _t in hits] == ["/api/research/snapshot/NVDA"]   # /elsewhere was never asked
    finally:
        srv.shutdown()

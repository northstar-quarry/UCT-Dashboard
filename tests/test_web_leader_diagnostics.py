"""2026-11-30: web /api/health p95 1.4 s was the LEADER's GIL (~200 threads, ~1.5 cores), not the site. A follower now
answers /api/health itself (its wire_date from the volume copy the push writes); /internal/leader-latency measures the
leader from a follower; /api/admin/threads-dump names each thread's native id and, with ?cpu=S, its CPU, hottest
first. The follower allowlist audit of the next most-requested GETs is held here too."""
import json
import os
import threading
import time

import pytest
from fastapi import HTTPException

from api import debug_dump_router as ddr
from api.services import web_follower_proxy as wfp

SECRET = "test-push-secret"


def _direct_ask():
    """A request straight to this process, with no web-front build stamp (`health` reads the asker's headers since #5921)."""
    from starlette.requests import Request
    return Request({"type": "http", "method": "GET", "path": "/api/health", "headers": []})


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setenv("PUSH_SECRET", SECRET)
    return f"Bearer {SECRET}"


# ── /api/health on the follower ───────────────────────────────────────────────────────────────────────────────────
def test_health_is_answered_by_a_follower():
    assert "/api/health" in wfp.FOLLOWER_ROUTES
    assert "/api/health" not in wfp.NOT_ON_FOLLOWER


def test_a_followers_health_reads_the_wire_date_from_the_volume_copy(tmp_path, monkeypatch):
    import api.main as m
    from api.services import engine
    from api.services.cache import cache
    p = tmp_path / "wire_data.json"
    p.write_text(json.dumps({"date": "2026-11-30", "big": [1] * 10}), encoding="utf-8")
    monkeypatch.setattr(engine, "PERSISTENT_WIRE_DATA_FILE", str(p))
    monkeypatch.setattr(m, "_VOLUME_WIRE_DATE", {"mtime": None, "date": None})
    monkeypatch.setattr(cache, "get", lambda k, *a, **kw: None if k == "wire_data" else None)
    assert m.health(_direct_ask())["wire_date"] == "2026-11-30"
    p.write_text(json.dumps({"date": "2026-12-01"}), encoding="utf-8")
    os.utime(p, (time.time() + 5, time.time() + 5))
    assert m.health(_direct_ask())["wire_date"] == "2026-12-01"            # re-read when the push rewrites it


def test_the_leaders_cached_wire_wins_and_a_missing_file_is_none(tmp_path, monkeypatch):
    import api.main as m
    from api.services import engine
    from api.services.cache import cache
    monkeypatch.setattr(engine, "PERSISTENT_WIRE_DATA_FILE", str(tmp_path / "absent.json"))
    monkeypatch.setattr(m, "_VOLUME_WIRE_DATE", {"mtime": None, "date": None})
    monkeypatch.setattr(cache, "get", lambda k, *a, **kw: {"date": "2026-11-29"} if k == "wire_data" else None)
    assert m.health(_direct_ask())["wire_date"] == "2026-11-29"
    monkeypatch.setattr(cache, "get", lambda k, *a, **kw: None)
    assert m.health(_direct_ask())["wire_date"] is None


# ── the audit of the next most-requested GETs ────────────────────────────────────────────────────────────────────
def test_the_2026_11_30_audit_is_recorded():
    assert "/api/voice/insights/unspoken" in wfp.FOLLOWER_ROUTES
    for t in ("/api/r/chart-settings", "/api/bars-today-pack"):
        assert t in wfp.NOT_ON_FOLLOWER and t not in wfp.FOLLOWER_ROUTES, t
    # ⭐ (2026-12-01) /api/ticker-meta/{ticker} moved on purpose: it is a HIT-ONLY follower route now (a cache hit on
    # the follower, a miss / stale row handed to the leader), and so is /api/live-prices (tests/test_live_prices_follower.py).
    # The rail for those is tests/test_follower_reference_reads.py.
    assert "/api/ticker-meta/{ticker}" in wfp.FOLLOWER_ROUTES and "HIT-ONLY" in wfp.FOLLOWER_ROUTES["/api/ticker-meta/{ticker}"]


# ── /internal/leader-latency ─────────────────────────────────────────────────────────────────────────────────────
def test_leader_latency_needs_the_push_secret(secret):
    import asyncio
    with pytest.raises(HTTPException):
        asyncio.run(ddr.leader_latency(authorization="Bearer wrong"))


def test_leader_latency_on_the_leader_reports_loop_lag_only(secret, monkeypatch):
    import asyncio
    from api.services import web_roles
    monkeypatch.setattr(web_roles, "role", lambda: "leader")
    out = asyncio.run(ddr.leader_latency(authorization=secret))
    assert out["role"] == "leader" and out["loop_lag_ms"] >= 0 and "leader_rtt_ms" not in out


def test_leader_latency_on_a_follower_times_the_leader(secret, monkeypatch):
    import asyncio
    from api.services import web_roles
    monkeypatch.setattr(web_roles, "role", lambda: "follower")
    monkeypatch.setattr(ddr, "_leader_round_trip_ms", lambda: {"leader_rtt_ms": 12.5, "leader_status": 200})
    out = asyncio.run(ddr.leader_latency(authorization=secret))
    assert out["role"] == "follower" and out["leader_rtt_ms"] == 12.5 and out["leader_status"] == 200
    assert "/internal/leader-latency" in wfp.FOLLOWER_ROUTES     # a follower answers it, or it would time itself


def test_leader_latency_is_mounted_ahead_of_the_spa_fallback():
    import api.main as m
    paths = [getattr(r, "path", None) for r in m.app.routes]
    assert "/internal/leader-latency" in paths
    if "/{full_path:path}" in paths:          # the SPA fallback exists only when the built frontend does
        assert paths.index("/internal/leader-latency") < paths.index("/{full_path:path}")
    src = open(m.__file__, encoding="utf-8").read()
    assert src.index("_debug_dump_router.internal_router") < src.index('@app.api_route("/{full_path:path}"')


# ── /api/admin/threads-dump: native ids, and ?cpu=S hottest first ─────────────────────────────────────────────────
def test_threads_dump_names_native_ids(secret):
    out = ddr.threads_dump(authorization=secret)
    me = threading.current_thread()
    assert f"native_id={me.native_id}" in out
    assert "cpu window" not in out


@pytest.mark.skipif(not os.path.isdir("/proc/self/task"), reason="per-thread CPU is read from /proc (Linux)")
def test_threads_dump_cpu_window_sorts_the_hot_thread_first(secret):
    stop = threading.Event()

    def spin():
        while not stop.is_set():
            sum(range(1000))

    t = threading.Thread(target=spin, name="hot-spinner", daemon=True)
    t.start()
    try:
        out = ddr.threads_dump(authorization=secret, cpu=0.3)
    finally:
        stop.set()
        t.join(2)
    heads = [ln for ln in out.splitlines() if ln.startswith("--- ")]
    assert "cpu window: 0.30s" in out
    assert heads[0].startswith("--- hot-spinner ") and "cpu%=" in heads[0]


def test_threads_dump_caps_its_cpu_window(secret, monkeypatch):
    naps = []
    monkeypatch.setattr(ddr.time, "sleep", lambda s: naps.append(s))
    ddr.threads_dump(authorization=secret, cpu=60)
    assert naps == [ddr.CPU_WINDOW_MAX_S]


def test_threads_dump_still_needs_the_push_secret(secret):
    with pytest.raises(HTTPException):
        ddr.threads_dump(authorization="Bearer nope")


# ── review of #3466: the follower's health must not hide a dead leader (F1), carries the leader's values (F2) ───────
@pytest.fixture
def fresh_leader_state(monkeypatch):
    from api.services import web_follower as wf
    monkeypatch.setattr(wf, "LEADER_STATE", {"last_ok_mono": None, "rtt_ms": None, "body": None, "body_mono": None,
                                             "pings": 0, "fails": 0})
    return wf


def _serve_leader(body: dict):
    """A stand-in leader on a loopback port: answers every request 200 with `body`. Returns (port, stop)."""
    import asyncio
    import socket

    payload = json.dumps(body).encode()
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    loop = asyncio.new_event_loop()
    started = threading.Event()
    holder = {}

    async def handle(reader, writer):
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: "
                     + str(len(payload)).encode() + b"\r\nconnection: close\r\n\r\n" + payload)
        await writer.drain()
        writer.close()

    async def main():
        holder["server"] = await asyncio.start_server(handle, "127.0.0.1", port)
        started.set()
        await holder["server"].serve_forever()

    t = threading.Thread(target=lambda: loop.run_until_complete(main()) if True else None, daemon=True)
    t.start()
    started.wait(5)

    def stop():
        loop.call_soon_threadsafe(holder["server"].close)
        time.sleep(0.2)
    return port, stop


def test_f1_the_leader_going_down_turns_leader_ok_false_within_the_stale_window(fresh_leader_state, monkeypatch):
    import asyncio
    wf = fresh_leader_state
    assert wf.leader_view()["ok"] is False                       # nothing seen yet: never claimed healthy
    port, stop = _serve_leader({"status": "ok", "boot": {"phase": "up"}, "bg_lane": {"runs": 3}})
    asyncio.run(wf.leader_ping_once(port))
    v = wf.leader_view()
    assert v["ok"] is True and v["rtt_ms"] is not None and v["last_ok_age_s"] < 1
    stop()                                                       # the leader dies
    asyncio.run(wf.leader_ping_once(port))
    assert wf.LEADER_STATE["fails"] == 1
    last = wf.LEADER_STATE["last_ok_mono"]
    assert wf.leader_view(now=last + wf.LEADER_STALE_S - 0.5)["ok"] is True
    assert wf.leader_view(now=last + wf.LEADER_STALE_S + 0.5)["ok"] is False   # within N s of its last 200


def test_f2_a_follower_carries_the_leaders_boot_and_bg_lane_with_their_age(fresh_leader_state):
    import asyncio
    wf = fresh_leader_state
    port, stop = _serve_leader({"status": "ok", "boot": {"phase": "up"}, "bg_lane": {"runs": 3}, "other": 1})
    try:
        asyncio.run(wf.leader_ping_once(port))
    finally:
        stop()
    vals = wf.leader_values()
    assert vals["boot"] == {"phase": "up"} and vals["bg_lane"] == {"runs": 3} and vals["leader_values_age_s"] >= 0
    assert "other" not in vals


def test_f1_f2_n1_a_followers_health_answer(fresh_leader_state, tmp_path, monkeypatch):
    import api.main as m
    from api.services import engine, web_roles
    from api.services.cache import cache
    wf = fresh_leader_state
    monkeypatch.setattr(web_roles, "role", lambda: "follower")
    p = tmp_path / "wire_data.json"
    p.write_text(json.dumps({"date": "2026-11-30"}), encoding="utf-8")
    monkeypatch.setattr(engine, "PERSISTENT_WIRE_DATA_FILE", str(p))
    monkeypatch.setattr(m, "_VOLUME_WIRE_DATE", {"mtime": None, "date": None})
    monkeypatch.setattr(cache, "get", lambda k, *a, **kw: {"date": "2026-11-27"} if k == "wire_data" else None)
    wf.LEADER_STATE.update(last_ok_mono=time.monotonic(), rtt_ms=4.2, body={"boot": {"b": 1}, "bg_lane": {"l": 2}},
                           body_mono=time.monotonic())
    h = m.health(_direct_ask())
    assert h["wire_date"] == "2026-11-30"                        # N1: the newer of the cached and the volume dates
    assert h["leader"]["ok"] is True and h["leader"]["rtt_ms"] == 4.2
    assert h["boot"] == {"b": 1} and h["bg_lane"] == {"l": 2} and "leader_values_age_s" in h
    wf.LEADER_STATE["last_ok_mono"] = time.monotonic() - 60
    assert m.health(_direct_ask())["leader"]["ok"] is False                   # a dead leader shows, though health stays 200


def test_f1_the_leader_answers_health_with_leader_1(monkeypatch):
    from api.services import web_follower_proxy as wfp_
    assert wfp_._asks_the_leader({"path": "/api/health", "query_string": b"leader=1"})
    assert wfp_._asks_the_leader({"path": "/api/health", "query_string": b"x=2&leader=true"})
    assert not wfp_._asks_the_leader({"path": "/api/health", "query_string": b""})
    assert not wfp_._asks_the_leader({"path": "/api/health", "query_string": b"leader=0"})
    assert not wfp_._asks_the_leader({"path": "/api/auth/me", "query_string": b"leader=1"})


def test_f1_the_follower_middleware_hands_leader_1_to_the_leader(monkeypatch):
    import asyncio
    from api.services import web_follower_proxy as wfp_
    from api.services import web_roles
    handed, served = [], []

    async def proxy(scope, receive, send, port=None, is_feed=None):
        handed.append(scope["query_string"])

    async def app(scope, receive, send):
        served.append(scope["query_string"])

    monkeypatch.setattr(web_roles, "role", lambda: "follower")
    monkeypatch.setattr(wfp_, "proxy_to_leader", proxy)
    monkeypatch.setattr(wfp_, "follower_serves", lambda *a: True)
    monkeypatch.setattr(wfp_, "guard_drain", lambda a, scope, r, s, is_feed=None: a(scope, r, s))
    mw = wfp_.WebRoleMiddleware(app, route_app=object())
    for q in (b"leader=1", b""):
        asyncio.run(mw({"type": "http", "method": "GET", "path": "/api/health", "query_string": q}, None, None))
    assert handed == [b"leader=1"] and served == [b""]


def test_the_monitors_ask_the_leader():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    for rel in ("tools/live_check.py", "tools/hub_nav_smoke.py", "tools/bars_warmth_gate.py"):
        src = open(os.path.join(root, rel), encoding="utf-8").read()
        assert "/api/health?leader=1" in src, rel


def test_f1_the_follower_startup_starts_the_leader_ping():
    import inspect
    from api.services import web_follower as wf
    src = inspect.getsource(wf.startup)
    assert "leader_ping(web_roles.LEADER_PORT)" in src and "create_task" in src

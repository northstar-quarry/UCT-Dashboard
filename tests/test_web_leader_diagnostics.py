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
    assert m.health()["wire_date"] == "2026-11-30"
    p.write_text(json.dumps({"date": "2026-12-01"}), encoding="utf-8")
    os.utime(p, (time.time() + 5, time.time() + 5))
    assert m.health()["wire_date"] == "2026-12-01"            # re-read when the push rewrites it


def test_the_leaders_cached_wire_wins_and_a_missing_file_is_none(tmp_path, monkeypatch):
    import api.main as m
    from api.services import engine
    from api.services.cache import cache
    monkeypatch.setattr(engine, "PERSISTENT_WIRE_DATA_FILE", str(tmp_path / "absent.json"))
    monkeypatch.setattr(m, "_VOLUME_WIRE_DATE", {"mtime": None, "date": None})
    monkeypatch.setattr(cache, "get", lambda k, *a, **kw: {"date": "2026-11-29"} if k == "wire_data" else None)
    assert m.health()["wire_date"] == "2026-11-29"
    monkeypatch.setattr(cache, "get", lambda k, *a, **kw: None)
    assert m.health()["wire_date"] is None


# ── the audit of the next most-requested GETs ────────────────────────────────────────────────────────────────────
def test_the_2026_11_30_audit_is_recorded():
    assert "/api/voice/insights/unspoken" in wfp.FOLLOWER_ROUTES
    for t in ("/api/ticker-meta/{ticker}", "/api/r/chart-settings", "/api/bars-history/{ticker}",
              "/api/live-prices", "/api/bars-today-pack"):
        assert t in wfp.NOT_ON_FOLLOWER and t not in wfp.FOLLOWER_ROUTES, t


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

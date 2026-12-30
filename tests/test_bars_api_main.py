"""Dedicated bars-serving tier entrypoint (Path B Phase 1, 2026-09-02).

The `bars-api` service serves /api/bars + /api/bars-history from the SAME shared
serve core as the web pod, with no warmers/uploader/WS. These pin that the app
builds, exposes exactly the intended routes, and that health works — without
starting any of the background sync threads (lifespan not entered).
"""
import importlib

import api.bars_api_main as bam


def test_app_builds_and_exposes_only_the_intended_routes():
    app = bam._build_app()
    paths = {r.path for r in app.routes if hasattr(r, "path")}
    # The serving endpoints + health/ready.
    assert "/api/bars/{ticker}" in paths
    assert "/api/bars-history/{ticker}" in paths
    assert "/api/health" in paths
    assert "/api/ready" in paths
    assert "/internal/health" in paths
    # It must NOT mount warmer/admin/app surfaces — serving only.
    assert "/api/admin/warm-universe" not in paths
    assert "/api/stream/bars" not in paths
    assert "/api/live-prices" not in paths


def test_health_and_ready_return_serving_identity():
    from starlette.testclient import TestClient
    # Build the app but do NOT enter the lifespan (no background sync threads):
    app = bam._build_app()
    # Manually exercise the route handlers without lifespan by hitting them via a
    # client that skips startup — TestClient runs lifespan, so instead call the
    # underlying functions through the router is overkill; just assert the app has
    # them and the health payload shape is correct via a direct call.
    # Find the health endpoint function and call it.
    health_fn = next(r.endpoint for r in app.routes
                     if getattr(r, "path", None) == "/api/health")
    from api.services import bars_boot_warm
    bars_boot_warm._reset_for_tests(enabled=False)      # warm-up state is only reported (never a gate: test_bars_boot_warm)
    payload = health_fn()
    assert payload["service"] == "bars-api"
    assert payload["alive"] is True
    ready_fn = next(r.endpoint for r in app.routes
                    if getattr(r, "path", None) == "/api/ready")
    assert ready_fn()["ready"] is True


def test_uses_the_shared_serve_core_not_a_copy():
    # The route must delegate to bars.serve_bars / serve_bars_history — one impl.
    from api.routers import bars as bars_router
    assert hasattr(bars_router, "serve_bars")
    assert hasattr(bars_router, "serve_bars_history")
    # And the entrypoint imports them (not a re-implementation).
    src = importlib.import_module("api.bars_api_main")
    assert "from api.routers.bars import serve_bars, serve_bars_history" in \
        open(src.__file__, encoding="utf-8").read()


def test_the_bar_server_cuts_the_gil_switch_interval_like_web(monkeypatch):
    """2026-11-17 audit: web runs at 0.5 ms (gil_tuning), the bar server at the interpreter's 5 ms,
    with seven background threads beside row-by-row sqlite reads."""
    import sys
    before = sys.getswitchinterval()
    try:
        sys.setswitchinterval(0.005)
        monkeypatch.delenv("PY_SWITCH_INTERVAL_MS", raising=False)
        bam._tune_interpreter()
        assert abs(sys.getswitchinterval() - 0.0005) < 1e-9
    finally:
        sys.setswitchinterval(before)


def test_the_lifespan_tunes_the_interpreter_before_it_starts_any_thread(monkeypatch):
    """Entered with Thread stubbed: no real thread can start here, whatever the order."""
    import asyncio
    import types
    order = []

    class _Stop(Exception):
        pass

    def tune():
        order.append("tune")

    def thread(*a, **k):
        order.append("thread")
        raise _Stop()

    monkeypatch.setattr(bam, "_tune_interpreter", tune)
    monkeypatch.setattr(bam, "_watch_collections", lambda role: None)      # the test process keeps its own collections
    monkeypatch.setattr(bam, "threading", types.SimpleNamespace(Thread=thread))
    from api.services import bars_cpu_pin            # the boot threads start through its spawn helper
    monkeypatch.setattr(bars_cpu_pin, "threading", types.SimpleNamespace(Thread=thread))

    async def enter():
        async with bam._lifespan(None):
            pass

    try:
        asyncio.run(enter())
    except _Stop:
        pass
    assert order[:2] == ["tune", "thread"]

def test_the_access_log_is_off_unless_armed(monkeypatch):
    """Every process's per-request line goes from its event loop to one rate-limited stdout: off by default."""
    monkeypatch.delenv("BARS_API_ACCESS_LOG_ENABLED", raising=False)
    assert bam._access_log() is False
    monkeypatch.setenv("BARS_API_ACCESS_LOG_ENABLED", "1")
    assert bam._access_log() is True


def test_both_uvicorn_runs_pass_the_access_log_switch():
    import ast
    import inspect
    tree = ast.parse(inspect.getsource(bam.main))
    runs = [n for n in ast.walk(tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "run"]
    assert len(runs) == 2 and all(any(k.arg == "access_log" for k in r.keywords) for r in runs)
